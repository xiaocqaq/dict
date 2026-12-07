import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {createProgressStore} from '../progress.mjs';
import {createPostgresStorage} from '../postgres.mjs';
import {createApp} from '../server.mjs';
import {createSyncWorker} from '../sync-worker.mjs';
import {emptySnapshot, encodeSnapshot, decodeSnapshot} from '../snapshot.mjs';
import {nextTask} from '../learning.mjs';

const NOW = 1800000000000;
const words = [{word_id: '1', word: 'one', full_meaning: '一'}];
const digest = value => createHash('md5').update(String(value)).digest('hex');
function deferred() { let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve}; }
async function fixture(t, backend, direction = 'upload') {
  const directory = await mkdtemp(join(tmpdir(), 'sync-concurrency-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let storage; let admin; let schema;
  if (backend === 'postgres') {
    admin = new pg.Pool({connectionString: process.env.TEST_DATABASE_URL, max: 1});
    schema = `sync_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE SCHEMA ${schema}`);
    t.after(async () => { await storage?.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); });
    storage = await createPostgresStorage({pool: new pg.Pool({connectionString: process.env.TEST_DATABASE_URL, max: 4, connectionTimeoutMillis: 1000, options: `-c search_path=${schema}`}), clock: () => NOW});
  }
  const entered = deferred(); const gate = deferred(); let uploaded; let now = NOW;
  const remote = emptySnapshot('book'); remote.learned_words = ['cloud-only'];
  let cloud = direction === 'download' ? {path: `user_book_data/${digest('A')}/book_old`, lastSyncTime: NOW - 1000, version: 1} : null;
  const upstream = async (path, params) => {
    if (path.endsWith('/login')) return {status: 200, data: {id: params.password, token: 'fixture-only'}};
    if (path.endsWith('/getBookCloudData')) return {status: 200, data: cloud};
    assert.ok(path.endsWith('/addBookData'));
    cloud = {path: params.path, lastSyncTime: NOW + 1000, version: 1};
    return {status: 200, data: {lastSyncTime: cloud.lastSyncTime}};
  };
  const fetcher = async (url, init) => {
    if (String(url) === 'https://cigendanci.cn/oss/sts') return Response.json({StatusCode: 200, AccessKeyId: 'fixture', AccessKeySecret: 'fixture', SecurityToken: 'fixture', Expiration: new Date(NOW + 60000).toISOString()});
    if (init.method === 'PUT') uploaded = decodeSnapshot(init.body, 'book');
    entered.resolve(); await gate.promise;
    return new Response(init.method === 'GET' ? encodeSnapshot(remote) : '');
  };
  const store = createProgressStore({directory, storage, upstream, fetcher, clock: () => ++now, cloudReadOnly: false});
  const snapshot = emptySnapshot('book', 1); nextTask(snapshot, words, 'new', NOW);
  await store.withLock('A', 'book', () => store.save('A', 'book', {snapshot, lastAck: 0, dirty: direction === 'upload', revision: 2}));
  const server = createApp({upstream, progressStore: store, bookLoader: async () => words, clock: () => NOW});
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function login(id) {
    const response = await fetch(`${origin}/api/login`, {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({mode: 'password', phone: '13800000000', password: id})});
    assert.equal(response.status, 200); const cookie = response.headers.get('set-cookie').split(';')[0];
    return async body => {
      const result = await fetch(`${origin}/api/learning`, {method: 'POST', headers: {origin, cookie, 'content-type': 'application/json'}, body: JSON.stringify({book_id: 'book', ...body}), signal: AbortSignal.timeout(body.action === 'sync' ? 10000 : 3000)});
      return {status: result.status, ...await result.json()};
    };
  }
  const a = await login('A'); const b = await login('B');
  async function backups() {
    if (storage) return (await admin.query(`SELECT source, record FROM ${schema}.rootwords_backups WHERE record IS NOT NULL ORDER BY id`)).rows;
    const files = await readdir(join(directory, createHash('sha256').update('A').digest('hex'), createHash('sha256').update('book').digest('hex')));
    return Promise.all(files.filter(name => name.startsWith('backup-')).map(async name => ({source: name.split('-')[1], record: JSON.parse(await readFile(join(directory, createHash('sha256').update('A').digest('hex'), createHash('sha256').update('book').digest('hex'), name), 'utf8'))})));
  }
  return {store, storage, a, b, entered: entered.promise, release: gate.resolve, uploaded: () => uploaded, backups, remote};
}

for (const backend of ['file', 'postgres']) {
  const options = {skip: backend === 'postgres' && !process.env.TEST_DATABASE_URL, timeout: 15000};
  for (const source of ['manual', 'worker']) {
    test(`${backend}: ${source} upload leaves answer and other-account transactions free`, options, async t => {
      const h = await fixture(t, backend);
      let syncing;
      if (source === 'manual') syncing = h.a({action: 'sync'});
      else {
        const session = {user: {id: 'A', token: 'fixture-only'}, lastSeen: NOW};
        const worker = createSyncWorker({store: {...h.store, listBooks: async () => ['book']}, getSessions: () => [session], clock: () => NOW});
        syncing = worker.tick();
      }
      let completed;
      try {
        await h.entered;
        const answer = await h.a({action: 'answer', revision: 2, wordId: '1', type: 'RECOLLECT', known: false});
        assert.equal(answer.status, 200); assert.equal(answer.revision, 3);
        const other = await h.b({action: 'plan', revision: 0, dailyNum: 2});
        assert.equal(other.status, 200);
        const saved = await h.store.load('A', 'book');
        assert.equal(saved.dirty, true); assert.deepEqual(saved.snapshot.learned_words, ['1']);
        assert.equal(saved.lastAck, 0);
      } finally { h.release(); completed = await syncing; }
      if (source === 'manual') assert.equal(completed.status, 200);
      assert.deepEqual(h.uploaded().learned_words, []);
      const saved = await h.store.load('A', 'book');
      assert.deepEqual(saved.snapshot.learned_words, ['1']); assert.equal(saved.snapshot.LearningDataTable[0].learnWrong, 1);
      assert.equal(saved.dirty, true); assert.equal(saved.revision, 4);
      assert.equal(saved.lastAck, NOW + 1000); assert.match(saved.cloudStamp, /^[a-f0-9]{64}$/);
      assert.equal((await h.store.syncStatus('A', 'book')).state, 'pending');
    });
  }
  test(`${backend}: an answer during cloud download retains both snapshots and commits conflict status`, options, async t => {
    const h = await fixture(t, backend, 'download'); const syncing = h.a({action: 'sync'}); let result;
    try {
      await h.entered;
      const answer = await h.a({action: 'answer', revision: 2, wordId: '1', type: 'RECOLLECT', known: false});
      assert.equal(answer.status, 200);
    } finally { h.release(); result = await syncing; }
    assert.equal(result.status, 409); assert.equal(result.conflict, true);
    const saved = await h.store.load('A', 'book');
    assert.deepEqual(saved.snapshot.learned_words, ['1']); assert.equal(saved.revision, 3);
    assert.equal(saved.dirty, true); assert.equal(saved.lastAck, 0);
    const backups = await h.backups();
    assert.deepEqual(backups.find(item => item.source === 'local').record.snapshot.learned_words, ['1']);
    assert.deepEqual(backups.find(item => item.source === 'cloud').record.snapshot, h.remote);
    assert.equal((await h.store.syncStatus('A', 'book')).state, 'conflict');
  });
}

test('old worker credentials cannot pause a newly rotated login', async () => {
  const entered = deferred(); const gate = deferred();
  const session = {id: 'old', user: {id: 'A', token: 'old-fixture'}, lastSeen: NOW, syncPaused: false};
  let invalidated = false;
  const worker = createSyncWorker({store: {
    listBooks: async () => ['book'],
    synchronize: async (_session, _book, {assertCurrent}) => {
      entered.resolve(); await gate.promise;
      assert.throws(assertCurrent, /账号会话已结束/); invalidated = true;
      throw Object.assign(new Error('expired old credentials'), {status: 401});
    },
  }, getSessions: () => [session], clock: () => NOW});
  const syncing = worker.tick(); await entered.promise;
  session.id = 'new'; session.user = {id: 'A', token: 'new-fixture'};
  gate.resolve(); await syncing;
  assert.equal(invalidated, true); assert.equal(session.syncPaused, false);
});

test('same-book PostgreSQL waiters queue before taking pooled connections', async t => {
  let checkouts = 0;
  const client = {query: async text => ({command: text === 'COMMIT' ? 'COMMIT' : '', rows: []}), release: () => {}};
  const storage = await createPostgresStorage({pool: {connect: async () => {checkouts++; return client;}, end: async () => {}}});
  t.after(() => storage.close()); checkouts = 0;
  const entered = deferred(); const gate = deferred();
  const first = storage.withLock('A', 'book', async () => {entered.resolve(); await gate.promise;});
  await entered.promise;
  const queued = Array.from({length: 4}, () => storage.withLock('A', 'book', async () => {}));
  try {
    await storage.withLock('B', 'book', async () => {});
    assert.equal(checkouts, 2);
  } finally {gate.resolve(); await Promise.all([first, ...queued]);}
  assert.equal(checkouts, 6);
});
