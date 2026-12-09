import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {createProgressStore} from '../progress.mjs';
import {createPostgresStorage} from '../postgres.mjs';
import {createSyncWorker} from '../sync-worker.mjs';
import {emptySnapshot, encodeSnapshot, decodeSnapshot} from '../snapshot.mjs';
import {nextTask, answerTask, updatePlan} from '../learning.mjs';

const NOW = 1800000000000;
const words = [{word_id: '1', word: 'one', full_meaning: '一'}];
const digest = value => createHash('md5').update(String(value)).digest('hex');
function deferred() { let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve}; }
async function withinTransactionDeadline(operation) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Learning transaction blocked by cloud synchronization')), 3000);
    })]);
  } finally { clearTimeout(timer); }
}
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
  // Legacy cloud sessions exercise storage only; HTTP login now creates local-only accounts.
  const session = {user: {id: 'A', token: 'fixture-cloud-only'}, lastSeen: NOW};
  async function answer() {
    return store.withLock('A', 'book', async () => {
      const record = await store.load('A', 'book');
      assert.equal(record.revision, 2);
      answerTask(record.snapshot, words, {wordId: '1', type: 'RECOLLECT', known: false}, NOW);
      return store.save('A', 'book', {...record, dirty: true, revision: record.revision + 1});
    });
  }
  async function planOtherAccount() {
    return store.withLock('B', 'book', async () => {
      const record = await store.load('B', 'book');
      updatePlan(record.snapshot, 2);
      return store.save('B', 'book', {...record, dirty: true, revision: record.revision + 1});
    });
  }
  async function backups() {
    if (storage) return (await admin.query(`SELECT source, record FROM ${schema}.rootwords_backups WHERE record IS NOT NULL ORDER BY id`)).rows;
    const files = await readdir(join(directory, createHash('sha256').update('A').digest('hex'), createHash('sha256').update('book').digest('hex')));
    return Promise.all(files.filter(name => name.startsWith('backup-')).map(async name => ({source: name.split('-')[1], record: JSON.parse(await readFile(join(directory, createHash('sha256').update('A').digest('hex'), createHash('sha256').update('book').digest('hex'), name), 'utf8'))})));
  }
  return {store, storage, session, answer, planOtherAccount, entered: entered.promise, release: gate.resolve, uploaded: () => uploaded, backups, remote};
}

for (const backend of ['file', 'postgres']) {
  const options = {skip: backend === 'postgres' && !process.env.TEST_DATABASE_URL, timeout: 15000};
  for (const source of ['manual', 'worker']) {
    test(`${backend}: ${source} storage upload leaves answer and other-account transactions free`, options, async t => {
      const h = await fixture(t, backend);
      let syncing;
      if (source === 'manual') syncing = h.store.synchronize(h.session, 'book');
      else {
        const worker = createSyncWorker({store: {...h.store, listBooks: async () => ['book']}, getSessions: () => [h.session], clock: () => NOW});
        syncing = worker.tick();
      }
      let completed;
      try {
        await h.entered;
        const answer = await withinTransactionDeadline(h.answer());
        assert.equal(answer.revision, 3);
        const other = await withinTransactionDeadline(h.planOtherAccount());
        assert.equal(other.revision, 1); assert.equal(other.snapshot.config.daily_num, 2);
        const saved = await h.store.load('A', 'book');
        assert.equal(saved.dirty, true); assert.deepEqual(saved.snapshot.learned_words, ['1']);
        assert.equal(saved.lastAck, 0);
      } finally { h.release(); completed = await syncing; }
      if (source === 'manual') assert.equal(completed.revision, 4);
      assert.deepEqual(h.uploaded().learned_words, []);
      const saved = await h.store.load('A', 'book');
      assert.deepEqual(saved.snapshot.learned_words, ['1']); assert.equal(saved.snapshot.LearningDataTable[0].learnWrong, 1);
      assert.equal(saved.dirty, true); assert.equal(saved.revision, 4);
      assert.equal(saved.lastAck, NOW + 1000); assert.match(saved.cloudStamp, /^[a-f0-9]{64}$/);
      assert.equal((await h.store.syncStatus('A', 'book')).state, 'pending');
    });
  }
  test(`${backend}: an answer during cloud download retains both snapshots and commits conflict status`, options, async t => {
    const h = await fixture(t, backend, 'download');
    const syncing = h.store.synchronize(h.session, 'book').then(() => null, error => error); let result;
    try {
      await h.entered;
      const answer = await withinTransactionDeadline(h.answer());
      assert.equal(answer.revision, 3);
    } finally { h.release(); result = await syncing; }
    assert.ok(result); assert.equal(result.status, 409); assert.equal(result.syncConflict, true);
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
