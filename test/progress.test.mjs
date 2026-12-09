import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {mkdtemp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProgressStore} from '../progress.mjs';
import {emptySnapshot, encodeSnapshot, decodeSnapshot} from '../snapshot.mjs';

const NOW = 1800000000000;
const HOST = 'root-words.oss-cn-zhangjiakou.aliyuncs.com';
const session = {user: {id: 42, token: 'account-token'}, deviceId: 'device'};
const digest = (value, algorithm = 'sha256') => createHash(algorithm).update(String(value)).digest('hex');
const prefix = `user_book_data/${digest(42, 'md5')}/book_`;
const sts = {StatusCode: 200, AccessKeyId: 'test-access-id', AccessKeySecret: 'test-secret', SecurityToken: 'test-security-token', Expiration: new Date(NOW + 60000).toISOString()};
const record = (dirty = true) => ({snapshot: emptySnapshot('book'), lastAck: 0, dirty, revision: 2});
const cloud = (path = `${prefix}old`, lastSyncTime = 1700000000) => ({path, lastSyncTime, version: 1});
const status = expected => error => error.status === expected;

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'rootwords-progress-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const calls = []; const state = {cloud: null, ack: 1800000000, zip: encodeSnapshot(emptySnapshot('book')), ...options};
  const upstream = async (path, params, auth) => {
    calls.push({kind: 'api', path, params, auth});
    if (state.apiError) return {status: state.apiError};
    if (path.endsWith('/getBookCloudData') && state.cloudStatus) return {status: state.cloudStatus, msg: '暂无云端数据', data: null};
    if (path.endsWith('/getBookCloudData')) return {status: 200, data: calls.filter(c => c.path === path).length > 1 && Object.hasOwn(state, 'secondCloud') ? state.secondCloud : state.cloud};
    assert.equal(path, '/app/bookShelf/addBookData');
    return {status: state.addStatus || 200, data: {lastSyncTime: state.ack}};
  };
  const fetcher = async (url, init) => {
    calls.push({kind: 'fetch', url: String(url), init});
    assert.equal(init.redirect, 'error'); assert.ok(init.signal instanceof AbortSignal);
    if (String(url) === 'https://cigendanci.cn/oss/sts') return Response.json(state.sts || sts);
    if (state.fetchError) throw new Error('network failed with secret url');
    if (init.method === 'GET') return new Response(state.zip, {headers: state.downloadHeaders});
    assert.equal(init.method, 'PUT'); return new Response('', {status: state.putStatus || 200});
  };
  const store = createProgressStore({directory, upstream, fetcher, clock: () => NOW, cloudReadOnly: options.cloudReadOnly ?? false});
  const files = async (dir = directory) => {
    const result = [];
    for (const entry of await readdir(dir, {withFileTypes: true})) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) result.push(...await files(path)); else result.push(path);
    }
    return result;
  };
  return {store, state, directory, calls, files};
}

test('read-only sync keeps existing local answers even when forced to resolve cloud', async t => {
  const {store, calls} = await fixture(t, {cloudReadOnly: true, cloud: cloud()});
  const local = record(); await store.save(42, 'book', local);
  assert.deepEqual(await store.synchronize(session, 'book', {force: true, resolve: 'cloud', revision: local.revision}), local);
  assert.equal(calls.length, 0);
});

test('read-only sync imports a cloud snapshot once and then uses the saved record', async t => {
  const snapshot = emptySnapshot('book', 17); snapshot.learned_words = ['native-word'];
  const {store, calls} = await fixture(t, {cloudReadOnly: true, cloud: cloud(), zip: encodeSnapshot(snapshot)});
  const imported = await store.synchronize(session, 'book');
  assert.deepEqual(imported.snapshot, snapshot); assert.equal(imported.revision, 1);
  const count = calls.length;
  assert.deepEqual(await store.synchronize(session, 'book'), imported);
  assert.equal(calls.length, count);
  assert.ok(calls.filter(call => call.kind === 'fetch').every(call => call.init.method === 'GET'));
  assert.ok(calls.filter(call => call.kind === 'api').every(call => call.path.endsWith('/getBookCloudData')));
});

test('read-only empty cloud initializes local progress without an upload', async t => {
  const {store, calls} = await fixture(t, {cloudReadOnly: true, cloudStatus: 2001});
  const local = await store.synchronize(session, 'book');
  assert.equal(local.revision, 1); assert.equal(local.dirty, false);
  await store.synchronize(session, 'book');
  assert.equal(calls.length, 1);
});

test('native status 2001 reads a new book without cloud progress', async t => {
  const {store, calls} = await fixture(t, {cloudStatus: 2001}); const local = record(false);
  assert.deepEqual(await store.synchronize(session, 'book'), {...local, revision: 0});
  assert.equal((await store.syncStatus(42, 'book')).state, 'synced');
  assert.equal(calls.filter(call => call.kind === 'fetch').length, 0);
});

test('native status 2001 permits the first dirty snapshot upload', async t => {
  const {store, calls} = await fixture(t, {cloudStatus: '2001'}); const local = record();
  await store.save(42, 'book', local);
  const saved = await store.synchronize(session, 'book');
  assert.equal(saved.dirty, false); assert.equal(saved.lastAck, 1800000000);
  const put = calls.find(call => call.init?.method === 'PUT');
  assert.deepEqual(decodeSnapshot(put.init.body, 'book'), local.snapshot);
  assert.equal(calls.at(-1).path, '/app/bookShelf/addBookData');
  assert.equal((await store.syncStatus(42, 'book')).state, 'synced');
});

test('store isolates users and books with private atomic records and rejects damaged data', async t => {
  const {store, directory, files} = await fixture(t);
  assert.deepEqual(await store.load(42, 'book'), {snapshot: emptySnapshot('book'), lastAck: 0, dirty: false, revision: 0});
  const local = record(); await store.save(42, 'book', local);
  const other = record(); other.snapshot.config.daily_num = 20; await store.save(43, 'book', other);
  assert.deepEqual(await store.load(42, 'book'), local);
  assert.deepEqual(await store.load('43', 'book'), other);
  assert.equal((await store.load(42, 'other')).dirty, false);
  const paths = await files(); assert.equal(paths.length, 2);
  const target = join(directory, digest(42), digest('book'), 'record.json');
  assert.ok(paths.includes(target));
  // Windows does not implement POSIX permission bits.
  if (process.platform !== 'win32') {
    for (const path of [directory, join(directory, digest(42)), join(directory, digest(42), digest('book'))]) assert.equal((await stat(path)).mode & 0o777, 0o700);
    for (const path of paths) assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  await assert.rejects(store.load(42, '../../escape'), status(400));
  await writeFile(target, 'broken data');
  await assert.rejects(store.load(42, 'book'), status(500));
  assert.equal(await readFile(target, 'utf8'), 'broken data');
});

test('upload signs ZIP and registers only after PUT and recheck; credentials never persist', async t => {
  const {store, calls, files} = await fixture(t); const local = record();
  const next = await store.sync(session, 'book', local);
  assert.equal(next.dirty, false); assert.equal(next.lastAck, 1800000000); assert.equal(next.revision, 3);
  assert.equal(local.dirty, true); assert.deepEqual(await store.load(42, 'book'), next);
  const put = calls.find(c => c.init?.method === 'PUT'); const key = `${prefix}${NOW}`;
  assert.equal(put.url, `https://${HOST}/${key}`);
  const headers = put.init.headers; assert.equal(headers['Content-Type'], 'application/zip');
  assert.equal(headers['Content-MD5'], createHash('md5').update(put.init.body).digest('base64'));
  assert.deepEqual(decodeSnapshot(put.init.body, 'book'), local.snapshot);
  const canonical = `PUT\n${headers['Content-MD5']}\napplication/zip\n${new Date(NOW).toUTCString()}\nx-oss-security-token:${sts.SecurityToken}\n/root-words/${key}`;
  assert.equal(headers.Authorization, `OSS ${sts.AccessKeyId}:${createHmac('sha1', sts.AccessKeySecret).update(canonical).digest('base64')}`);
  assert.deepEqual(calls.map(c => c.path || c.init.method), ['/app/bookShelf/getBookCloudData', 'GET', 'PUT', '/app/bookShelf/getBookCloudData', '/app/bookShelf/addBookData']);
  assert.deepEqual(calls.at(-1).params, {book_id: 'book', path: key, source: '1', version: 1});
  const saved = (await Promise.all((await files()).map(path => readFile(path, 'utf8')))).join('');
  for (const secret of [sts.AccessKeyId, sts.AccessKeySecret, sts.SecurityToken, session.user.token, key]) assert.ok(!saved.includes(secret));
});

for (const failure of [{putStatus: 403}, {addStatus: 500}, {addStatus: 2001}, {ack: null}, {ack: ' '}, {fetchError: true}, {sts: {...sts, Expiration: new Date(NOW - 1).toISOString()}}]) {
  test(`sync failure preserves dirty and lastAck: ${JSON.stringify(failure)}`, async t => {
    const {store} = await fixture(t, failure); const local = record(); local.lastAck = 1600000000;
    await assert.rejects(store.sync(session, 'book', local), status(502));
    assert.deepEqual(await store.load(42, 'book'), local); assert.equal(local.dirty, true);
  });
}

test('newer clean cloud restores using GET signature and server time', async t => {
  const snapshot = emptySnapshot('book'); snapshot.learned_words = ['word-a'];
  const {store, calls} = await fixture(t, {cloud: {...cloud(`https://${HOST}/${prefix}old`), lastSyncTime: undefined, last_sync_time: 1700000000}, zip: encodeSnapshot(snapshot)});
  const next = await store.sync(session, 'book', record(false));
  assert.deepEqual(next.snapshot, snapshot); assert.equal(next.lastAck, 1700000000); assert.equal(next.revision, 3);
  assert.equal(next.dirty, false); assert.deepEqual(await store.load(42, 'book'), next);
  const get = calls.find(c => c.url?.startsWith(`https://${HOST}/`));
  const canonical = `GET\n\n\n${new Date(NOW).toUTCString()}\nx-oss-security-token:${sts.SecurityToken}\n/root-words/${prefix}old`;
  assert.equal(get.init.headers.Authorization, `OSS ${sts.AccessKeyId}:${createHmac('sha1', sts.AccessKeySecret).update(canonical).digest('base64')}`);
  assert.equal(get.init.headers['Content-MD5'], undefined); assert.ok(!calls.some(c => c.init?.method === 'PUT'));
});

test('dirty newer cloud conflicts even with force; explicit cloud keeps local backup', async t => {
  const {store, calls, files} = await fixture(t, {cloud: cloud()}); const local = record(); local.snapshot.learned_words = ['local-only'];
  await assert.rejects(store.sync(session, 'book', local, {force: true}), status(409));
  assert.equal(calls.filter(c => c.kind === 'fetch').length, 0);
  assert.deepEqual(await store.load(42, 'book'), local);
  const next = await store.sync(session, 'book', local, {resolve: 'cloud'});
  assert.deepEqual(next.snapshot.learned_words, []);
  const backups = (await files()).filter(path => path.includes('backup-local-')); assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(await readFile(backups[0], 'utf8')), local);
});

test('explicit local backs up cloud before upload', async t => {
  const remote = emptySnapshot('book'); remote.learned_words = ['cloud-only'];
  const {store, files, calls} = await fixture(t, {cloud: cloud(), zip: encodeSnapshot(remote)});
  const local = record(); local.snapshot.learned_words = ['local-only'];
  const next = await store.sync(session, 'book', local, {resolve: 'local'});
  assert.deepEqual(next.snapshot.learned_words, ['local-only']);
  const backups = (await files()).filter(path => path.includes('backup-cloud-')); assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(await readFile(backups[0], 'utf8')).snapshot, remote);
  assert.equal(calls.filter(c => c.url?.startsWith(`https://${HOST}/`))[0].init.method, 'GET');
});

test('a changed object at the same server timestamp conflicts before upload', async t => {
  const remote = cloud(`${prefix}new`, 1700000000000);
  const {store, calls} = await fixture(t, {cloud: remote}); const local = record();
  local.lastAck = remote.lastSyncTime; local.cloudStamp = digest(`${prefix}old:${remote.lastSyncTime}`);
  await assert.rejects(store.sync(session, 'book', local), status(409));
  assert.ok(!calls.some(c => c.kind === 'fetch'));
  assert.equal((await store.load(42, 'book')).dirty, true);
});

test('same object and timestamp keep the confirmed baseline without a download', async t => {
  const remote = cloud(`${prefix}old`, 1700000000000);
  const {store, calls} = await fixture(t, {cloud: remote}); const local = record(false);
  local.lastAck = remote.lastSyncTime; local.cloudStamp = digest(`${remote.path}:${remote.lastSyncTime}`);
  assert.deepEqual(await store.sync(session, 'book', local), local);
  assert.ok(!calls.some(c => c.kind === 'fetch'));
});

test('cloud changes during upload prevent registration and retain local edits', async t => {
  const {store, calls} = await fixture(t, {secondCloud: cloud()}); const local = record();
  await assert.rejects(store.sync(session, 'book', local), status(409));
  assert.ok(calls.some(c => c.init?.method === 'PUT'));
  assert.ok(!calls.some(c => c.path?.endsWith('/addBookData')));
  assert.deepEqual(await store.load(42, 'book'), local);
});

test('unsafe cloud paths never reach fetcher', async t => {
  const paths = [`https://evil.example/${prefix}old`, `http://${HOST}/${prefix}old`, `https://${HOST}/user_book_data/other/book_old`,
    `https://${HOST}/${prefix}old?secret=1`, `https://${HOST}/${prefix}old#fragment`, `https://user@${HOST}/${prefix}old`,
    `https://${HOST}/${prefix}../other`, `${prefix}../../other`, `user_book_data/${digest(42, 'md5')}/other_old`];
  for (const path of paths) {
    const {store, calls} = await fixture(t, {cloud: cloud(path)});
    await assert.rejects(store.sync(session, 'book', record(false)), status(502));
    assert.ok(!calls.some(c => c.kind === 'fetch'));
  }
});

test('bad ZIP or oversized downloads retain local progress', async t => {
  for (const options of [{zip: Buffer.from('invalid zip')}, {downloadHeaders: {'content-length': String(20 * 1024 * 1024 + 1)}}]) {
    const {store} = await fixture(t, {cloud: cloud(), ...options}); const local = record(false);
    await assert.rejects(store.sync(session, 'book', local), status(502));
    assert.deepEqual(await store.load(42, 'book'), local);
  }
});

test('upstream expired account returns 401 and retains unsynced record', async t => {
  const {store} = await fixture(t, {apiError: 1001}); const local = record();
  await assert.rejects(store.sync(session, 'book', local), status(401));
  assert.deepEqual(await store.load(42, 'book'), local);
});

test('same account/book lock serializes across sessions and releases after failure', async t => {
  const {store} = await fixture(t); const order = []; let release;
  const gate = new Promise(done => { release = done; });
  const first = store.withLock(42, 'book', async () => { order.push('first-start'); await gate; order.push('first-end'); throw new Error('expected'); });
  const rejected = assert.rejects(first, /expected/);
  const second = store.withLock('42', 'book', async () => { order.push('second'); });
  await store.withLock(43, 'book', async () => { order.push('other-account'); });
  assert.deepEqual(order, ['first-start', 'other-account']);
  release(); await rejected; await second;
  assert.deepEqual(order, ['first-start', 'other-account', 'first-end', 'second']);
});
