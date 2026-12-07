import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {createPostgresStorage, hash} from '../postgres.mjs';
import {emptySnapshot, encodeSnapshot} from '../snapshot.mjs';

const NOW = 1800000000000;
const MD5 = 'a'.repeat(32);
const record = (bookId = 'book') => ({snapshot: emptySnapshot(bookId), lastAck: 0, dirty: true, revision: 2});

function fakePool() {
  const state = {calls: [], ended: 0, releases: 0, failure: null, commitCommand: 'COMMIT'};
  async function query(channel, text, values = []) {
    const sql = text.trim(); state.calls.push({channel, sql, values});
    if (state.failure?.(sql)) throw new Error('database unavailable');
    if (sql === 'COMMIT') return {command: state.commitCommand, rows: [], rowCount: 0};
    return {rows: sql.startsWith('SELECT record') && state.record ? [{record: state.record}] : [], rowCount: 1};
  }
  const client = {query: (text, values) => query('client', text, values), release: () => state.releases++};
  const pool = {query: (text, values) => query('pool', text, values), connect: async () => client, end: async () => { state.ended++; }};
  return {pool, state};
}
async function fakeStorage(t) {
  const {pool, state} = fakePool(); const storage = await createPostgresStorage({pool, clock: () => NOW});
  state.calls.length = 0; state.releases = 0;
  t.after(() => storage.close()); return {storage, state};
}

test('PostgreSQL lock uses one client, supports same-book nesting, commits and releases', async t => {
  const {storage, state} = await fakeStorage(t); state.record = record();
  const result = await storage.withLock(42, 'book', async () => {
    const value = await storage.load('42', 'book');
    await storage.withLock(42, 'book', () => storage.save(42, 'book', value));
    await storage.setSyncStatus(42, 'book', {state: 'pending', attempts: 0});
    return value;
  });
  assert.deepEqual(result, state.record);
  assert.ok(state.calls.every(call => call.channel === 'client'));
  assert.deepEqual(state.calls.map(call => call.sql.split(/\s+/).slice(0, 2).join(' ')),
    ['BEGIN', 'SELECT pg_advisory_xact_lock($1::bigint)', 'SELECT record', 'INSERT INTO', 'INSERT INTO', 'COMMIT']);
  assert.equal(state.calls[2].values[0], hash(42));
  assert.equal(state.releases, 1);
  await storage.load(42, 'book'); assert.equal(state.calls.at(-1).channel, 'pool');
});

test('PostgreSQL transaction rejects other accounts, books and storage instances', async t => {
  const {storage, state} = await fakeStorage(t); const second = await fakeStorage(t);
  await storage.withLock(42, 'book', async () => {
    for (const operation of [
      () => storage.load(43, 'book'), () => storage.save(43, 'book', record()),
      () => storage.syncStatus(43, 'book'), () => storage.setSyncStatus(43, 'book', {state: 'pending'}),
      () => storage.listBooks(43), () => storage.load(42, 'other'),
      () => storage.withLock(43, 'book', async () => {}), () => second.storage.load(42, 'book'),
      () => storage.getLookup('user:43', 'words', '{}'),
      () => storage.putLookup('user:43', 'words', '{}', [], NOW + 1000),
    ]) await assert.rejects(operation(), /transaction account or book does not match/);
  });
  assert.equal(state.calls.at(-1).sql, 'COMMIT');
});

test('PostgreSQL rolls back callback, lock and commit failures and always releases', async t => {
  const {storage, state} = await fakeStorage(t);
  for (const mode of ['callback', 'lock', 'commit', 'aborted']) {
    state.calls.length = 0; state.releases = 0;
    state.failure = sql => (mode === 'lock' && sql.includes('pg_advisory_xact_lock')) || (mode === 'commit' && sql === 'COMMIT');
    state.commitCommand = mode === 'aborted' ? 'ROLLBACK' : 'COMMIT';
    await assert.rejects(storage.withLock(42, 'book', async () => { if (mode === 'callback') throw new Error('callback failed'); }),
      /callback failed|database unavailable|transaction was rolled back/);
    assert.equal(state.calls.at(-1).sql, 'ROLLBACK'); assert.equal(state.releases, 1);
  }
});

test('PostgreSQL validates writes before SQL and close ends its pool once', async t => {
  const {storage, state} = await fakeStorage(t);
  await assert.rejects(storage.save(42, 'book', {...record(), dirty: 'yes'}), /进度格式/);
  await assert.rejects(storage.save(42, 'book', {...record(), cloudStamp: null}), /进度格式/);
  await assert.rejects(storage.save(42, 'book', record('other')), /进度格式/);
  await assert.rejects(storage.load(null, 'book'), /账号/);
  await assert.rejects(storage.load(42, '../book'), /词书/);
  await assert.rejects(storage.putBook('book', 'bad-md5', []), /MD5/);
  await assert.rejects(storage.putBook('book', MD5, {}), /内容/);
  await assert.rejects(storage.setSyncStatus(42, 'book', {state: 'pending', attempts: -1}), /同步状态/);
  await assert.rejects(storage.archive(42, 'book', 'not bytes', 'cloud'), /ZIP/);
  await assert.rejects(storage.getLookup('unknown', 'words', '{}'), /缓存标识/);
  await assert.rejects(storage.putLookup('public', 'words', '{}', [], -1), /缓存内容/);
  assert.equal(state.calls.length, 0);
  await storage.close(); await storage.close(); assert.equal(state.ended, 1);
});

test('PostgreSQL rejects work retained by a finished transaction context', async t => {
  const {storage, state} = await fakeStorage(t); let continueDetached; let detached;
  const gate = new Promise(resolve => { continueDetached = resolve; });
  await storage.withLock(42, 'book', async () => { detached = gate.then(() => storage.load(42, 'book')); });
  const calls = state.calls.length; continueDetached();
  await assert.rejects(detached, /transaction account or book does not match/);
  assert.equal(state.calls.length, calls);
});

test('PostgreSQL initialization failure rolls back and closes pool', async () => {
  const {pool, state} = fakePool(); state.failure = sql => sql.includes('CREATE TABLE');
  await assert.rejects(createPostgresStorage({pool}), /database unavailable/);
  assert.equal(state.calls.at(-1).sql, 'ROLLBACK'); assert.equal(state.releases, 1); assert.equal(state.ended, 1);
});

test('real PostgreSQL storage, concurrency, rollback and atomic legacy migration', {skip: !process.env.TEST_DATABASE_URL}, async t => {
  // Only TEST_DATABASE_URL is used; each run creates and drops its own schema.
  const connectionString = process.env.TEST_DATABASE_URL;
  const schema = `rootwords_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({connectionString, max: 1}); const stores = [];
  const directory = await mkdtemp(join(tmpdir(), 'rootwords-pg-test-'));
  t.after(async () => {
    try {
      await Promise.all(stores.map(storage => storage.close()));
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally { await admin.end(); await rm(directory, {recursive: true, force: true}); }
  });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pools = [0, 1].map(() => new pg.Pool({connectionString, max: 2, options: `-c search_path=${schema}`}));
  try {
    for (const pool of pools) stores.push(await createPostgresStorage({pool, clock: () => NOW}));
  } catch (error) { await Promise.all(pools.map(pool => pool.ended ? undefined : pool.end())); throw error; }
  const [storage, other] = stores; const pool = pools[0];

  await t.test('persists complete native data, isolates accounts and books, and survives reopen', async () => {
    assert.equal(await storage.load(42, 'book'), null); assert.equal(await storage.syncStatus(42, 'book'), null);
    const local = record(); local.snapshot.learned_words = ['word-z', 'word-a'];
    local.snapshot.LearningDataTable.push({wordId:'word-z',list:1,reviewTimes:0,learnWrong:0,reviewWrong1:0,reviewWrong2:0,reviewWrong3:0,reviewWrong4:0,reviewWrong5:0});
    local.extraNativeField = {order: ['z', 'a'], meaning: '词根'};
    assert.deepEqual(await storage.save(42, 'book', local), local);
    await storage.save(43, 'book', record()); await storage.save(42, 'second', record('second'));
    assert.deepEqual(await other.load('42', 'book'), local);
    assert.deepEqual(await other.load(43, 'book'), record()); assert.equal(await storage.load(44, 'book'), null);
    assert.deepEqual(await storage.listBooks(42), ['book', 'second']);
    const status = {state: 'error', message: 'retry later', retryAt: NOW + 1000, attempts: 2, lastAttempt: NOW, lastSuccess: null};
    await storage.setSyncStatus(42, 'book', status); assert.deepEqual(await other.syncStatus(42, 'book'), status);
    assert.equal(await storage.syncStatus(43, 'book'), null);
    const rows = (await pool.query('SELECT account_key FROM rootwords_progress')).rows;
    assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.account_key)));
  });

  await t.test('cross-instance advisory lock prevents lost updates and rollback is atomic', async () => {
    await storage.save(90, 'book', {...record(), revision: 0});
    await Promise.all(Array.from({length: 12}, (_, i) => stores[i % 2].withLock(90, 'book', async () => {
      const current = await stores[i % 2].load(90, 'book');
      await stores[i % 2].save(90, 'book', {...current, revision: current.revision + 1});
    })));
    assert.equal((await storage.load(90, 'book')).revision, 12);
    await assert.rejects(storage.withLock(90, 'book', async () => {
      await storage.save(90, 'book', {...record(), revision: 99});
      await storage.setSyncStatus(90, 'book', {state: 'pending'});
      await storage.backup(90, 'book', record(), 'rollback'); throw new Error('stop transaction');
    }), /stop transaction/);
    assert.equal((await other.load(90, 'book')).revision, 12); assert.equal(await other.syncStatus(90, 'book'), null);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM rootwords_backups WHERE source = 'rollback'")).rows[0].count, 0);
  });

  await t.test('archives original ZIP bytes and caches ordered complete word JSON', async () => {
    const local = record(); const zip = encodeSnapshot(local.snapshot);
    await storage.backup(42, 'book', local, 'local', {rawZip: zip}); await storage.archive(42, 'book', zip, 'cloud');
    const {rows} = await pool.query('SELECT record, raw_zip FROM rootwords_backups ORDER BY id');
    assert.equal(rows.length, 2); assert.deepEqual(rows[0].record, local); assert.deepEqual(rows[0].raw_zip, zip);
    assert.equal(rows[1].record, null); assert.deepEqual(rows[1].raw_zip, zip);
    const words = [{id:'native-9', word:'redo', roots:[{id:7,root:'re',meaning:'再'}], extra:null}, {id:3, word:'able', seq:1}];
    assert.equal(await storage.getBook('book', MD5), null); await storage.putBook('book', MD5.toUpperCase(), words);
    assert.deepEqual(await other.getBook('book', MD5), words);
    assert.equal(await other.getBook('book', 'b'.repeat(32)), null);
    await assert.rejects(storage.withLock(42, 'book', async () => {
      await storage.putBook('book', MD5, []); throw new Error('rollback words');
    }), /rollback words/);
    assert.deepEqual(await other.getBook('book', MD5), words);
    await storage.close(); stores[0] = await createPostgresStorage({pool: new pg.Pool({connectionString, options: `-c search_path=${schema}`}), clock: () => NOW});
    assert.deepEqual(await stores[0].getBook('book', MD5), words);
  });

  await t.test('lookup cache separates public and account scopes, expires, and joins account transactions', async () => {
    const current = stores[0]; const key = JSON.stringify({word: 'redo'}); const expiresAt = NOW + 1000;
    assert.equal(await current.getLookup('public', 'searchWords', key), null);
    await current.putLookup('public', 'searchWords', key, {data: ['public']}, expiresAt);
    await current.putLookup('user:42', 'searchWords', key, {data: ['private']}, expiresAt);
    assert.deepEqual(await other.getLookup('public', 'searchWords', key), {result: {data: ['public']}, expiresAt});
    assert.deepEqual(await other.getLookup('user:42', 'searchWords', key), {result: {data: ['private']}, expiresAt});
    assert.equal(await other.getLookup('user:43', 'searchWords', key), null);
    await current.putLookup('public', 'searchWords', 'expired', [], NOW);
    assert.equal(await current.getLookup('public', 'searchWords', 'expired'), null);
    await assert.rejects(current.withLock(42, 'book', async () => {
      await current.putLookup('user:42', 'searchWords', key, {}, expiresAt); throw new Error('rollback lookup');
    }), /rollback lookup/);
    assert.deepEqual(await other.getLookup('user:42', 'searchWords', key), {result: {data: ['private']}, expiresAt});
    const {rows} = await pools[1].query('SELECT scope_key, cache_key FROM rootwords_lookup');
    assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.scope_key) && /^[a-f0-9]{64}$/.test(row.cache_key)));
  });

  await t.test('legacy import is idempotent, preserves originals and never overwrites existing records', async () => {
    const current = stores[0]; const local = record('legacy'); const path = join(directory, hash(77), hash('legacy'));
    await mkdir(path, {recursive: true}); const original = JSON.stringify(local);
    await writeFile(join(path, 'record.json'), original); await writeFile(join(path, 'backup-local-123.json'), original);
    const alias = `${directory}-link`; await symlink(directory, alias); t.after(() => rm(alias, {force: true}));
    assert.deepEqual(await current.importLegacy(join(directory, 'missing')), {records: 0, backups: 0});
    assert.deepEqual(await current.importLegacy(alias), {records: 1, backups: 1});
    assert.deepEqual(await current.load(77, 'legacy'), local);
    assert.equal(await readFile(join(path, 'record.json'), 'utf8'), original);
    await current.save(77, 'legacy', {...local, revision: 88});
    assert.deepEqual(await current.importLegacy(directory), {records: 0, backups: 0});
    assert.equal((await current.load(77, 'legacy')).revision, 88);
  });

  await t.test('a corrupt legacy file rolls back earlier imports and remains on disk', async () => {
    const current = stores[0]; const root = join(directory, 'atomic');
    const path = join(root, hash(78), hash('atomic')); await mkdir(path, {recursive: true});
    await writeFile(join(path, 'backup-a.json'), JSON.stringify(record('atomic')));
    await writeFile(join(path, 'record.json'), '{broken');
    await assert.rejects(current.importLegacy(root), SyntaxError); assert.equal(await current.load(78, 'atomic'), null);
    const {rows} = await pools[1].query('SELECT count(*)::int AS count FROM rootwords_backups WHERE account_key = $1', [hash(78)]);
    assert.equal(rows[0].count, 0); assert.equal(await readFile(join(path, 'record.json'), 'utf8'), '{broken');
    await rm(root, {recursive: true});
  });

  await t.test('legacy import rejects mismatched book hash, invalid hash directories and symlinks', async () => {
    const current = stores[0]; const root = join(directory, 'invalid');
    const path = join(root, hash(79), hash('book')); await mkdir(path, {recursive: true});
    await writeFile(join(path, 'record.json'), JSON.stringify(record('other')));
    await assert.rejects(current.importLegacy(root), /does not match its directory hash/);
    await rm(root, {recursive: true}); await mkdir(join(root, 'not-a-hash'), {recursive: true});
    await assert.rejects(current.importLegacy(root), /not a SHA-256 hash/);
    await rm(root, {recursive: true}); await mkdir(root); await symlink(join(directory, hash(77)), join(root, hash(77)));
    await assert.rejects(current.importLegacy(root), /symbolic links/);
  });
});
