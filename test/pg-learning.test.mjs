import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Agent, request as httpRequest} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import pg from 'pg';
import {createPostgresStorage, hash} from '../postgres.mjs';
import {createProgressStore} from '../progress.mjs';
import {createApp} from '../server.mjs';
import {createSyncWorker} from '../sync-worker.mjs';
import {nextTask, answerTask} from '../learning.mjs';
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
  async function request(path, body, method = 'POST') {
    if (closed) throw new Error('Browser connection is closed');
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = httpRequest(origin + path, {method, agent, headers: {origin, cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload)}}, res => {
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
    register: id => request('/api/register', {phone: `1380000000${id === 'A' ? 0 : 1}`, password: `test-password-${id}`}),
    login: id => request('/api/login', {phone: `1380000000${id === 'A' ? 0 : 1}`, password: `test-password-${id}`}),
    signIn: (username, password) => request('/api/login', {username, password}),
    updateAccount: body => request('/api/account', body, 'PATCH'),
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

test('local HTTP accounts share PostgreSQL learning across servers without cloud synchronization', {skip: !process.env.TEST_DATABASE_URL, timeout: 60000}, async t => {
  const h = await fixture(t);
  const left = h.openBrowser(0); const right = h.openBrowser(1);
  const registered = await left.register('A');
  assert.equal(registered.status, 200); assert.equal(registered.user.local, true);
  const id = registered.user.id;
  const loggedIn = await right.login('A');
  assert.equal(loggedIn.status, 200); assert.equal(loggedIn.user.id, id); assert.equal(loggedIn.user.local, true);

  await t.test('two browsers share next and answer committed by different storage instances', async () => {
    const initial = await left.action('shared', 'state');
    assert.equal(initial.status, 200); assert.equal(initial.revision, 0); assert.equal(initial.storage, 'postgres');
    const next = await left.action('shared', 'next', {revision: 0, mode: 'new'});
    assert.equal(next.status, 200); assert.equal(next.learning.current.wordId, 'native-z');
    const observed = await right.action('shared', 'state');
    assert.equal(observed.revision, next.revision); assert.deepEqual(observed.learning, next.learning);
    const answer = {revision: next.revision, wordId: next.learning.current.wordId, type: next.learning.current.type, known: true};
    const answered = await right.action('shared', 'answer', answer);
    assert.equal(answered.status, 200); assert.equal(answered.learning.todayLearned, 1); assert.equal(answered.dirty, false);
    assert.equal((await left.action('shared', 'answer', answer)).status, 409);
    const record = await h.stores[0].load(id, 'shared');
    assert.deepEqual(await h.stores[1].load(id, 'shared'), record);
    assert.equal(record.snapshot.LearningDataTable[0].wordId, 'native-z'); assert.equal(record.revision, 2);
  });

  await t.test('simultaneous answers with one revision commit once across servers', async () => {
    const next = await left.action('race', 'next', {revision: 0, mode: 'new'});
    assert.equal(next.status, 200);
    const answer = {revision: next.revision, wordId: next.learning.current.wordId, type: next.learning.current.type, known: true};
    const results = await Promise.all([left.action('race', 'answer', answer), right.action('race', 'answer', answer)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const record = await h.stores[1].load(id, 'race');
    assert.equal(record.revision, next.revision + 1); assert.equal(record.snapshot.LearningDataTable.length, 1);
  });

  await t.test('reconnect restores local progress, rejects cloud sync and retains failed writes', async () => {
    const before = await h.stores[0].load(id, 'shared');
    const original = await left.action('shared', 'state');
    left.close();
    const reopened = h.openBrowser(0); assert.equal((await reopened.login('A')).status, 200);
    const restored = await reopened.action('shared', 'state');
    assert.equal(restored.revision, before.revision); assert.deepEqual(restored.learning, original.learning);
    assert.equal((await reopened.action('shared', 'sync', {resolve: 'cloud', revision: before.revision, force: true})).status, 400);
    const save = h.storages[0].save; h.storages[0].save = async () => {throw new Error('fixture disk failure');};
    try { assert.equal((await reopened.action('shared', 'plan', {revision: before.revision, dailyNum: 8})).status, 500); }
    finally { h.storages[0].save = save; }
    assert.deepEqual(await h.stores[1].load(id, 'shared'), before); reopened.close();
  });

  await t.test('switching local accounts isolates learning records', async () => {
    const before = await h.stores[0].load(id, 'shared');
    const registeredB = await right.register('B');
    assert.equal(registeredB.status, 200); assert.equal(registeredB.user.local, true);
    assert.notEqual(registeredB.user.id, id);
    const clean = await right.action('shared', 'state');
    assert.equal(clean.revision, 0); assert.equal(clean.learning.todayLearned, 0); assert.equal(clean.dirty, false);
    const changed = await right.action('shared', 'plan', {revision: 0, dailyNum: 3});
    assert.equal(changed.status, 200); assert.equal(changed.revision, 1);
    assert.equal((await h.stores[0].load(registeredB.user.id, 'shared')).snapshot.config.daily_num, 3);
    assert.deepEqual(await h.stores[0].load(id, 'shared'), before);
    assert.equal((await right.login('A')).status, 200);
    assert.equal((await right.action('shared', 'state')).learning.todayLearned, 1);
  });
  await t.test('renaming and changing password retain legacy phone, account ID and learned words', async () => {
    const old = h.openBrowser(1);
    assert.equal((await old.login('A')).status, 200);
    const renamed = await right.updateAccount({currentPassword: 'test-password-A', username: 'Renamed_Learner'});
    assert.equal(renamed.status, 200);
    assert.equal(renamed.user.id, id);
    assert.equal(renamed.user.username, 'Renamed_Learner');
    assert.equal(renamed.user.phoneMasked, '138****0000');
    assert.equal((await old.action('shared', 'state')).learning.todayLearned, 1);
    const updated = await right.updateAccount({currentPassword: 'test-password-A', newPassword: 'new-strong-password'});
    assert.equal(updated.status, 200);
    assert.equal((await old.action('shared', 'state')).status, 401);
    assert.equal((await old.signIn('renamed_learner', 'test-password-A')).status, 401);
    assert.equal((await old.signIn('renamed_learner', 'new-strong-password')).user.id, id);
    const phoneLogin = h.openBrowser(0);
    assert.equal((await phoneLogin.signIn('13800000000', 'new-strong-password')).user.id, id);
    assert.equal((await right.action('shared', 'state')).learning.todayLearned, 1);
    assert.equal((await old.action('shared', 'state')).learning.todayLearned, 1);
    phoneLogin.close(); old.close();
  });
  right.close(); h.advance(600001);
  for (const server of h.servers) await server.syncWorker.tick();
  assert.equal(h.state.apiCalls.length, 0); assert.equal(h.state.uploads.length, 0); assert.equal(h.state.registrations.length, 0);
});

test('read-only cloud storage imports once and never replaces existing PostgreSQL learning', {skip: !process.env.TEST_DATABASE_URL, timeout: 60000}, async t => {
  const h = await fixture(t, true); const session = {user: {id: 'A', token: 'fixture-cloud-only'}};
  const remote = emptySnapshot('readonly', 3); remote.learned_words = ['native-a'];
  const cloud = h.seedCloud('A', 'readonly', remote);
  await h.stores[0].synchronize(session, 'readonly');
  assert.deepEqual((await h.stores[1].load('A', 'readonly')).snapshot, remote);
  const archives = (await h.pool.query('SELECT raw_zip FROM rootwords_backups WHERE account_key = $1 AND book_id = $2', [hash('A'), 'readonly'])).rows;
  assert.equal(archives.length, 1); assert.deepEqual(archives[0].raw_zip, cloud.zip);
  await h.stores[0].withLock('A', 'readonly', async () => {
    const record = await h.stores[0].load('A', 'readonly');
    const next = nextTask(record.snapshot, WORDS, 'new', h.state.now);
    answerTask(record.snapshot, WORDS, {wordId: next.current.wordId, type: next.current.type, known: true}, h.state.now);
    await h.stores[0].save('A', 'readonly', {...record, dirty: true, revision: record.revision + 1});
  });
  const local = await h.stores[1].load('A', 'readonly');
  await h.stores[1].setSyncStatus('A', 'readonly', {state: 'error', message: 'old upload failed'});
  h.seedCloud('A', 'readonly', emptySnapshot('readonly', 99)); h.state.failCloud = true;
  const calls = h.state.apiCalls.length;
  await h.stores[1].synchronize(session, 'readonly', {resolve: 'cloud', revision: local.revision, force: true});
  assert.deepEqual(await h.stores[0].load('A', 'readonly'), local);
  assert.equal(h.state.apiCalls.length, calls); assert.equal(h.state.uploads.length, 0); assert.equal(h.state.registrations.length, 0);
});

test('legacy cloud storage keeps PostgreSQL upload, retry and conflict guarantees without HTTP login', {skip: !process.env.TEST_DATABASE_URL, timeout: 60000}, async t => {
  const h = await fixture(t);
  const session = {user: {id: 'A', token: 'fixture-cloud-only'}, lastSeen: NOW};
  const worker = createSyncWorker({store: h.stores[0], getSessions: () => [session], clock: () => h.state.now});
  const otherWorker = createSyncWorker({store: h.stores[1], getSessions: () => [session], clock: () => h.state.now});
  async function seed(bookId, dailyNum = 3) {
    const snapshot = emptySnapshot(bookId, dailyNum);
    const next = nextTask(snapshot, WORDS, 'new', h.state.now);
    answerTask(snapshot, WORDS, {wordId: next.current.wordId, type: next.current.type, known: true}, h.state.now);
    return h.stores[0].withLock('A', bookId, () => h.stores[0].save('A', bookId, {snapshot, dirty: true, revision: 2, lastAck: 0}));
  }

  await t.test('worker uploads persisted ten-file ZIPs and shares acknowledgments across stores', async () => {
    const before = new Map();
    for (const bookId of ['shared', 'race']) before.set(bookId, await seed(bookId));
    h.advance(300001); await worker.tick();
    assert.equal(h.state.uploads.length, 2); assert.equal(h.state.registrations.length, 2);
    for (const entry of h.state.registrations) {
      assert.equal(entry.id, 'A');
      const bytes = h.state.objects.get(entry.path); const decoded = decodeSnapshot(bytes, entry.bookId);
      assert.deepEqual(Object.keys(decoded).sort(), PARTS); assert.deepEqual(decoded, before.get(entry.bookId).snapshot);
      const saved = await h.stores[1].load('A', entry.bookId);
      assert.equal(saved.dirty, false); assert.equal(saved.lastAck, entry.lastSyncTime);
      assert.equal(saved.revision, before.get(entry.bookId).revision + 1); assert.deepEqual(saved.snapshot, decoded);
      const sync = await h.stores[1].syncStatus('A', entry.bookId);
      assert.equal(sync.state, 'synced'); assert.equal(sync.lastSuccess, h.state.now);
      const archives = (await h.pool.query('SELECT raw_zip FROM rootwords_backups WHERE account_key = $1 AND book_id = $2 AND source = $3', [hash('A'), entry.bookId, 'upload'])).rows;
      assert.equal(archives.length, 1); assert.deepEqual(archives[0].raw_zip, bytes);
    }
  });

  await t.test('failed worker upload preserves dirty progress and exposes retry status to another store', async () => {
    const before = await seed('upload-failure');
    h.state.failUploads = true; h.advance(300001); await worker.tick();
    assert.deepEqual(await h.stores[1].load('A', 'upload-failure'), before);
    const sync = await h.stores[1].syncStatus('A', 'upload-failure');
    assert.equal(sync.state, 'error'); assert.equal(sync.attempts, 1); assert.ok(sync.retryAt > h.state.now);
    const failed = h.state.uploads.filter(entry => !entry.ok && entry.key.includes('/upload-failure_'));
    assert.equal(failed.length, 1); assert.deepEqual(decodeSnapshot(failed[0].bytes, 'upload-failure'), before.snapshot);
    assert.ok(!h.state.registrations.some(entry => entry.bookId === 'upload-failure')); h.state.failUploads = false;
  });

  await t.test('newer cloud conflict retains both records and raw ZIP without replacement or duplicate backups', async () => {
    const before = await seed('conflict');
    const remote = emptySnapshot('conflict', 7); remote.learned_words = ['native-a'];
    const cloud = h.seedCloud('A', 'conflict', remote);
    h.advance(300001); await worker.tick();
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
    await otherWorker.tick(); assert.equal((await query()).rows.length, backups.length);
  });

  await t.test('direct synchronization uploads a new book when native metadata returns 2001', async () => {
    await seed('manual-first-sync');
    const result = await h.stores[0].synchronize(session, 'manual-first-sync');
    assert.equal(result.dirty, false); assert.equal(result.snapshot.config.daily_num, 3);
    assert.deepEqual(await h.stores[1].load('A', 'manual-first-sync'), result);
    assert.equal((await h.stores[1].syncStatus('A', 'manual-first-sync')).state, 'synced');
    assert.equal(h.state.registrations.filter(entry => entry.bookId === 'manual-first-sync').length, 1);
  });
});
