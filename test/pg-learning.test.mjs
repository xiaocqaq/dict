import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Agent, request as httpRequest} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import pg from 'pg';
import {createPostgresStorage, hash} from '../postgres.mjs';
import {createProgressStore} from '../progress.mjs';
import {createApp} from '../server.mjs';
import {decodeSnapshot, emptySnapshot, encodeSnapshot} from '../snapshot.mjs';

const HOST = 'root-words.oss-cn-zhangjiakou.aliyuncs.com';
const NOW = 1800000000000;
const WORDS = ['native-z', 'native-a', 'native-7'].map((word_id, index) => ({word_id, word: `word${index}`, full_meaning: `释义${index}`}));
const PARTS = [
  'config', 'BookAlgorithmTable', 'LearningDataTable', 'BatchTable', 'SummaryTable',
  'TodayTaskTable', 'CleanUpRecordTable', 'learned_words', 'collect_words', 'simple_words',
].sort();

function browser(origin) {
  const agent = new Agent({keepAlive: true, maxSockets: 2}); let cookie = ''; let closed = false;
  async function request(path, body) {
    if (closed) throw new Error('Browser connection is closed');
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = httpRequest(origin + path, {method: 'POST', agent, headers: {origin, cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload)}}, res => {
        const next = res.headers['set-cookie']?.[0]; if (next) cookie = next.split(';')[0];
        const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
        res.on('end', () => {
          try { resolve({status: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString())}); }
          catch (error) { reject(error); }
        });
      });
      req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('Test HTTP request timed out')));
      req.end(payload);
    });
  }
  return {
    login: id => request('/api/login', {mode: 'password', phone: '13800000000', password: id}),
    action: (bookId, action, params = {}) => request('/api/learning', {book_id: bookId, action, ...params}),
    close() { closed = true; agent.destroy(); },
  };
}

async function fixture(t, cloudReadOnly = false) {
  // Never use DATABASE_URL; each opt-in run owns only its random test schema.
  const connectionString = process.env.TEST_DATABASE_URL;
  const schema = `rootwords_learning_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({connectionString, max: 1, connectionTimeoutMillis: 5000});
  const pools = []; const storages = []; const stores = []; const servers = []; const browsers = [];
  const state = {now: NOW, failUploads: false, cloud: new Map(), objects: new Map(), uploads: [], registrations: [], apiCalls: []};
  const clock = () => state.now; const identity = (id, bookId) => JSON.stringify([id, bookId]);
  t.after(async () => {
    for (const client of browsers) client.close();
    try {
      for (const server of servers) {
        await server.syncWorker.stop();
        if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    } finally {
      try {
        await Promise.all(storages.map(storage => storage.close()));
        await Promise.all(pools.filter(pool => !pool.ended).map(pool => pool.end()));
      } finally {
        try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
        finally { await admin.end(); }
      }
    }
  });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const upstream = async (path, params, session) => {
    if (path === '/app/login/login') return {status: 200, data: {id: params.password, token: `test-token-${params.password}`}};
    const id = session.user.id; const bookId = params.book_id;
    state.apiCalls.push({path, id, bookId});
    if (path === '/app/bookShelf/getBookCloudData') {
      if (state.failCloud) throw new Error('fixture cloud unavailable');
      const cloud = state.cloud.get(identity(id, bookId));
      return cloud ? {status: 200, data: cloud} : {status: 2001, data: null};
    }
    assert.equal(path, '/app/bookShelf/addBookData');
    assert.equal(params.source, '1'); assert.equal(params.version, 1);
    assert.ok(state.objects.has(params.path));
    const lastSyncTime = Math.floor(clock() / 1000);
    state.cloud.set(identity(id, bookId), {path: params.path, lastSyncTime, version: 1});
    state.registrations.push({id, bookId, path: params.path, lastSyncTime});
    return {status: 200, data: {lastSyncTime}};
  };
  const fetcher = async (input, init) => {
    const url = new URL(input);
    assert.equal(init.redirect, 'error'); assert.ok(init.signal instanceof AbortSignal);
    if (url.href === 'https://cigendanci.cn/oss/sts') return Response.json({
      StatusCode: 200, AccessKeyId: 'test-access', AccessKeySecret: 'test-secret', SecurityToken: 'test-sts',
      Expiration: new Date(clock() + 60000).toISOString(),
    });
    assert.equal(url.protocol, 'https:'); assert.equal(url.hostname, HOST);
    const key = url.pathname.slice(1);
    if (init.method === 'GET') {
      assert.ok(state.objects.has(key)); return new Response(state.objects.get(key));
    }
    assert.equal(init.method, 'PUT');
    const bytes = Buffer.from(init.body);
    assert.equal(init.headers['Content-Type'], 'application/zip');
    assert.equal(init.headers['Content-MD5'], createHash('md5').update(bytes).digest('base64'));
    state.uploads.push({key, bytes, ok: !state.failUploads});
    if (state.failUploads) return new Response('fake OSS failure', {status: 503});
    state.objects.set(key, bytes); return new Response('');
  };
  for (let index = 0; index < 2; index++) {
    const pool = new pg.Pool({connectionString, max: 2, connectionTimeoutMillis: 5000, options: `-c search_path=${schema}`});
    pools.push(pool);
    const storage = await createPostgresStorage({pool, clock}); storages.push(storage);
    const store = createProgressStore({storage, upstream, fetcher, clock, cloudReadOnly}); stores.push(store);
    const server = createApp({upstream, progressStore: store, bookLoader: async () => WORDS, backgroundSync: true, clock, publicOrigin: '', trustProxy: false});
    servers.push(server);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    // Drive real workers explicitly; no test depends on a wall-clock interval.
    await server.syncWorker.stop();
  }
  function openBrowser(index) {
    const server = servers[index]; const client = browser(`http://127.0.0.1:${server.address().port}`);
    browsers.push(client); return client;
  }
  function seedCloud(id, bookId, snapshot) {
    const prefix = createHash('md5').update(String(id)).digest('hex');
    const path = `user_book_data/${prefix}/${bookId}_remote`;
    const metadata = {path, lastSyncTime: Math.floor(clock() / 1000) + 1, version: 1};
    const zip = encodeSnapshot(snapshot); state.cloud.set(identity(id, bookId), metadata); state.objects.set(path, zip);
    return {metadata, zip};
  }
  return {state, storages, stores, servers, pool: pools[0], openBrowser, seedCloud, advance: milliseconds => { state.now += milliseconds; }};
}

test('read-only cloud imports once then validates answers and restores solely from PostgreSQL', {skip: !process.env.TEST_DATABASE_URL, timeout: 60000}, async t => {
  const h = await fixture(t, true);
  const remote = emptySnapshot('readonly', 3); remote.learned_words = ['native-a'];
  const cloud = h.seedCloud('A', 'readonly', remote);
  const left = h.openBrowser(0); await left.login('A');
  const imported = await left.action('readonly', 'state');
  assert.equal(imported.status, 200); assert.equal(imported.cloudReadOnly, true);
  assert.equal(imported.backgroundSync, false); assert.equal(imported.sync, null);
  assert.deepEqual((await h.stores[1].load('A', 'readonly')).snapshot, remote);
  const archives = (await h.pool.query('SELECT raw_zip FROM rootwords_backups WHERE account_key = $1 AND book_id = $2', [hash('A'), 'readonly'])).rows;
  assert.equal(archives.length, 1); assert.deepEqual(archives[0].raw_zip, cloud.zip);
  const next = await left.action('readonly', 'next', {revision: imported.revision, mode: 'new'});
  assert.equal(next.status, 200); assert.equal(next.learning.current.wordId, 'native-z');
  const answered = await left.action('readonly', 'answer', {revision: next.revision, wordId: 'native-z', type: next.learning.current.type, known: true});
  assert.equal(answered.status, 200); assert.equal(answered.learning.todayLearned, 1);
  assert.equal((await left.action('readonly', 'answer', {revision: next.revision, wordId: 'native-z', type: next.learning.current.type, known: true})).status, 409);
  const local = await h.stores[1].load('A', 'readonly');
  await h.stores[1].setSyncStatus('A', 'readonly', {state: 'error', message: 'old upload failed'});
  h.seedCloud('A', 'readonly', emptySnapshot('readonly', 99)); h.state.failCloud = true;
  const calls = h.state.apiCalls.length;
  left.close();
  const right = h.openBrowser(1); await right.login('A');
  const restored = await right.action('readonly', 'state');
  assert.equal(restored.status, 200); assert.equal(restored.sync, null);
  assert.deepEqual(restored.learning, answered.learning); assert.equal(restored.revision, local.revision);
  const legacySync = await right.action('readonly', 'sync', {resolve: 'cloud', revision: local.revision, force: true});
  assert.equal(legacySync.status, 200); assert.deepEqual(legacySync.learning, restored.learning);
  h.advance(600001); await h.servers[1].syncWorker.tick();
  assert.equal(h.state.apiCalls.length, calls);
  assert.equal(h.state.uploads.length, 0); assert.equal(h.state.registrations.length, 0);
  assert.deepEqual(await h.stores[0].load('A', 'readonly'), local);
  const save = h.storages[1].save; h.storages[1].save = async () => {throw new Error('fixture disk failure');};
  try { assert.equal((await right.action('readonly', 'plan', {revision: local.revision, dailyNum: 8})).status, 500); }
  finally { h.storages[1].save = save; }
  assert.deepEqual(await h.stores[0].load('A', 'readonly'), local);
  await right.login('B');
  const other = await right.action('readonly', 'state');
  assert.equal(other.status, 200); assert.equal(other.learning.todayLearned, 0);
  await right.login('A');
  assert.equal((await right.action('readonly', 'state')).learning.todayLearned, 1);
  assert.deepEqual(await h.stores[0].load('A', 'readonly'), local);
  assert.equal(h.state.uploads.length, 0); assert.equal(h.state.registrations.length, 0);
});

test('PostgreSQL learning survives browser disconnects and synchronizes across real server instances', {skip: !process.env.TEST_DATABASE_URL, timeout: 60000}, async t => {
  const h = await fixture(t);
  const left = h.openBrowser(0); const right = h.openBrowser(1);
  assert.equal((await left.login('A')).status, 200); assert.equal((await right.login('A')).status, 200);

  await t.test('two browser sessions share next and answer persisted by different storage instances', async () => {
    const initial = await left.action('shared', 'state');
    assert.equal(initial.status, 200); assert.equal(initial.revision, 0);
    assert.equal(initial.storage, 'postgres'); assert.equal(initial.backgroundSync, true);
    const next = await left.action('shared', 'next', {revision: initial.revision, mode: 'new'});
    assert.equal(next.status, 200); assert.equal(next.learning.current.wordId, 'native-z');
    const observed = await right.action('shared', 'state');
    assert.equal(observed.revision, next.revision); assert.deepEqual(observed.learning, next.learning);
    const answered = await right.action('shared', 'answer', {revision: next.revision, wordId: next.learning.current.wordId, type: next.learning.current.type, known: true});
    assert.equal(answered.status, 200); assert.equal(answered.learning.todayLearned, 1); assert.equal(answered.dirty, true);
    const onLeft = await left.action('shared', 'state');
    assert.deepEqual(onLeft.learning, answered.learning); assert.equal(onLeft.revision, answered.revision);
    const record = await h.stores[0].load('A', 'shared');
    assert.deepEqual(await h.stores[1].load('A', 'shared'), record);
    assert.equal(record.snapshot.LearningDataTable[0].wordId, 'native-z');
    assert.equal(record.revision, 2); assert.equal(record.dirty, true);
  });

  await t.test('simultaneous answers with one revision commit once across two servers', async () => {
    const next = await left.action('race', 'next', {revision: 0, mode: 'new'});
    assert.equal(next.status, 200);
    const answer = {revision: next.revision, wordId: next.learning.current.wordId, type: next.learning.current.type, known: true};
    const results = await Promise.all([left.action('race', 'answer', answer), right.action('race', 'answer', answer)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const record = await h.stores[1].load('A', 'race');
    assert.equal(record.revision, next.revision + 1); assert.equal(record.snapshot.LearningDataTable.length, 1);
    const current = await right.action('race', 'state');
    assert.equal(current.learning.todayLearned, 1); assert.equal(current.revision, record.revision);
  });

  await t.test('closing both browsers without logout still uploads the persisted ten-file ZIP', async () => {
    const before = new Map();
    for (const bookId of ['shared', 'race']) before.set(bookId, await h.stores[1].load('A', bookId));
    assert.equal(h.state.uploads.length, 0); assert.equal(h.state.registrations.length, 0);
    left.close(); right.close(); h.advance(300001);
    await h.servers[0].syncWorker.tick();
    assert.equal(h.state.uploads.length, 2); assert.equal(h.state.registrations.length, 2);
    for (const entry of h.state.registrations) {
      assert.equal(entry.id, 'A');
      const bytes = h.state.objects.get(entry.path); const decoded = decodeSnapshot(bytes, entry.bookId);
      assert.deepEqual(Object.keys(decoded).sort(), PARTS);
      assert.deepEqual(decoded, before.get(entry.bookId).snapshot);
      const saved = await h.stores[1].load('A', entry.bookId);
      assert.equal(saved.dirty, false); assert.equal(saved.lastAck, entry.lastSyncTime);
      assert.equal(saved.revision, before.get(entry.bookId).revision + 1); assert.deepEqual(saved.snapshot, decoded);
      const sync = await h.stores[1].syncStatus('A', entry.bookId);
      assert.equal(sync.state, 'synced'); assert.equal(sync.lastSuccess, h.state.now);
      const archived = (await h.pool.query('SELECT raw_zip FROM rootwords_backups WHERE account_key = $1 AND book_id = $2 AND source = $3', [hash('A'), entry.bookId, 'upload'])).rows;
      assert.equal(archived.length, 1); assert.deepEqual(archived[0].raw_zip, bytes);
    }
    const reopened = h.openBrowser(1); await reopened.login('A');
    const restored = await reopened.action('shared', 'state');
    assert.equal(restored.learning.todayLearned, 1); assert.equal(restored.dirty, false); assert.equal(restored.sync.state, 'synced');
    reopened.close();
  });

  await t.test('failed background upload preserves dirty progress and persists error for another server', async () => {
    const client = h.openBrowser(1); await client.login('A');
    const next = await client.action('upload-failure', 'next', {revision: 0, mode: 'new'});
    const answered = await client.action('upload-failure', 'answer', {revision: next.revision, wordId: next.learning.current.wordId, type: next.learning.current.type, known: false});
    assert.equal(answered.status, 200);
    const before = await h.stores[1].load('A', 'upload-failure');
    client.close(); h.state.failUploads = true; h.advance(300001);
    await h.servers[0].syncWorker.tick();
    assert.deepEqual(await h.stores[1].load('A', 'upload-failure'), before);
    assert.equal(before.dirty, true); assert.equal(before.lastAck, 0);
    const sync = await h.stores[1].syncStatus('A', 'upload-failure');
    assert.equal(sync.state, 'error'); assert.equal(sync.attempts, 1); assert.ok(sync.retryAt > h.state.now);
    const failed = h.state.uploads.filter(entry => !entry.ok && entry.key.includes('/upload-failure_'));
    assert.equal(failed.length, 1);
    assert.deepEqual(decodeSnapshot(failed[0].bytes, 'upload-failure'), before.snapshot);
    assert.ok(!h.state.registrations.some(entry => entry.bookId === 'upload-failure'));
    const reopened = h.openBrowser(1); await reopened.login('A');
    const restored = await reopened.action('upload-failure', 'state');
    assert.equal(restored.dirty, true); assert.equal(restored.sync.state, 'error');
    assert.deepEqual(restored.learning, answered.learning); reopened.close(); h.state.failUploads = false;
  });

  await t.test('newer cloud conflict keeps both record backups and raw ZIP without replacing either side', async () => {
    const client = h.openBrowser(0); await client.login('A');
    const next = await client.action('conflict', 'next', {revision: 0, mode: 'new'});
    assert.equal(next.status, 200);
    const before = await h.stores[0].load('A', 'conflict');
    const remote = emptySnapshot('conflict', 7); remote.learned_words = ['native-a'];
    const cloud = h.seedCloud('A', 'conflict', remote);
    client.close(); h.advance(300001); await h.servers[0].syncWorker.tick();
    assert.deepEqual(await h.stores[1].load('A', 'conflict'), before);
    assert.deepEqual(h.state.cloud.get(JSON.stringify(['A', 'conflict'])), cloud.metadata);
    assert.deepEqual(h.state.objects.get(cloud.metadata.path), cloud.zip);
    assert.equal((await h.stores[1].syncStatus('A', 'conflict')).state, 'conflict');
    const query = () => h.pool.query('SELECT source, record, raw_zip FROM rootwords_backups WHERE account_key = $1 AND book_id = $2 ORDER BY id', [hash('A'), 'conflict']);
    const backups = (await query()).rows;
    assert.equal(backups.filter(backup => backup.record).length, 2);
    assert.deepEqual(backups.find(backup => backup.source === 'local').record, before);
    assert.deepEqual(backups.find(backup => backup.source === 'cloud' && backup.record).record.snapshot, remote);
    assert.deepEqual(backups.find(backup => backup.raw_zip).raw_zip, cloud.zip);
    assert.deepEqual(decodeSnapshot(backups.find(backup => backup.raw_zip).raw_zip, 'conflict'), remote);
    assert.ok(!h.state.registrations.some(entry => entry.bookId === 'conflict'));
    await h.servers[1].syncWorker.tick();
    assert.equal((await query()).rows.length, backups.length);
    const reopened = h.openBrowser(1); await reopened.login('A');
    const restored = await reopened.action('conflict', 'state');
    assert.equal(restored.dirty, true); assert.equal(restored.sync.state, 'conflict'); reopened.close();
  });

  await t.test('manual HTTP synchronization uploads a new book when native cloud metadata returns 2001', async () => {
    const client = h.openBrowser(0); await client.login('A');
    const planned = await client.action('manual-first-sync', 'plan', {revision: 0, dailyNum: 3});
    assert.equal(planned.status, 200); assert.equal(planned.dirty, true);
    const result = await client.action('manual-first-sync', 'sync', {revision: planned.revision});
    assert.equal(result.status, 200); assert.equal(result.dirty, false);
    assert.equal(result.sync.state, 'synced');
    const saved = await h.stores[1].load('A', 'manual-first-sync');
    assert.equal(saved.snapshot.config.daily_num, 3); assert.equal(saved.dirty, false);
    assert.equal(h.state.registrations.filter(entry => entry.bookId === 'manual-first-sync').length, 1);
    client.close();
  });

  await t.test('switching account in one browser isolates learning and synchronization status', async () => {
    const client = h.openBrowser(1); await client.login('A');
    const original = await client.action('shared', 'state');
    const before = await h.stores[0].load('A', 'shared');
    assert.equal(original.learning.todayLearned, 1);
    await client.login('B');
    const clean = await client.action('shared', 'state');
    assert.equal(clean.revision, 0); assert.equal(clean.learning.todayLearned, 0);
    assert.equal(clean.dirty, false); assert.equal(clean.sync, null);
    const changed = await client.action('shared', 'plan', {revision: 0, dailyNum: 3});
    assert.equal(changed.status, 200); assert.equal(changed.revision, 1); assert.equal(changed.learning.dailyNum, 3);
    assert.equal((await h.stores[0].load('B', 'shared')).snapshot.config.daily_num, 3);
    assert.deepEqual(await h.stores[0].load('A', 'shared'), before);
    await client.login('A');
    const restored = await client.action('shared', 'state');
    assert.deepEqual(restored.learning, original.learning); assert.equal(restored.revision, original.revision);
    client.close();
  });
});
