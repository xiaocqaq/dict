import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv, createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBookLoader, loadBookWords} from '../book.mjs';

const session = {user: {id: 42, token: 'private-account-token'}, deviceId: 'device'};
const fields = ['word_id', 'word', 'soundmark', 'full_meaning', 'classification_1', 'classification_2', 'etymology', 'etymology_trans', 'rootvariant', 'key_meaning'];
const rows = [
  ['original-z', 'learn', '/lɜːn/', '学习；学会', 'class-1', 'class-2', 'etymology', '词源', 'root-variant', '核心释义'],
  ['original-a', 'root', null, '根', '', null, 'root source', '', null, '词根'],
];
const words = rows.map(row => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
const plain = value => JSON.parse(JSON.stringify(value));
const status = expected => error => error.status === expected;

async function encryptedBook(t, data = words) {
  const directory = await mkdtemp(join(tmpdir(), 'rootwords-book-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, 'book.db');
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE word (${fields.map(field => `${field} TEXT`).join(', ')})`);
    const insert = db.prepare(`INSERT INTO word VALUES (${fields.map(() => '?').join(', ')})`);
    for (const word of data) insert.run(...fields.map(field => word[field]));
  } finally { db.close(); }
  const cipher = createCipheriv('aes-256-cbc', Buffer.from('e2449d624676514953c9d6cebe0e9e0c'), Buffer.from('e2449d6246765149'));
  const bytes = Buffer.concat([cipher.update(await readFile(path)), cipher.final()]);
  return {bytes, md5: createHash('md5').update(bytes).digest('hex'), url: 'https://static.cigendanci.cn/wordbooks/fixture.db'};
}

async function fixture(t, options = {}) {
  const file = await encryptedBook(t);
  const state = {now: 1000, file, status: 200}; const calls = []; const saved = new Map();
  const key = (bookId, md5) => JSON.stringify([bookId, md5]);
  const storage = {
    async getBook(bookId, md5) {
      calls.push({kind: 'get', bookId, md5});
      if (state.getError) throw state.getError;
      return saved.get(key(bookId, md5)) ?? null;
    },
    async putBook(bookId, md5, value) {
      calls.push({kind: 'put', bookId, md5, words: plain(value)});
      if (state.putError) throw state.putError;
      saved.set(key(bookId, md5), plain(value));
    },
  };
  const upstream = async (path, params, auth) => {
    assert.equal(path, '/app/book/getFileUrl');
    assert.deepEqual(Object.keys(params), ['book_id']);
    calls.push({kind: 'authorize', bookId: params.book_id, id: auth.user.id, token: auth.user.token});
    if (state.authorizationError) throw state.authorizationError;
    if (state.authorize) return state.authorize(params.book_id, auth);
    return {status: state.status, data: {url: state.file.url, md5: state.file.md5.toUpperCase()}};
  };
  const fetcher = async (url, init) => {
    calls.push({kind: 'download', url: String(url)});
    assert.equal(init.redirect, 'error'); assert.ok(init.signal instanceof AbortSignal);
    if (state.fetchError) throw state.fetchError;
    return new Response(state.bytes ?? state.file.bytes, {status: state.downloadStatus || 200, headers: state.headers});
  };
  const newLoader = extra => createBookLoader({storage, fetcher, clock: () => state.now, ...options, ...extra});
  const loader = newLoader();
  const load = (auth = session, bookId = 'book', target = loader) => target(bookId, auth, upstream);
  const count = kind => calls.filter(call => call.kind === kind).length;
  return {file, state, calls, saved, storage, upstream, fetcher, newLoader, load, count, key};
}

test('downloads, validates and persists every original field and word ID in SQLite row order', async t => {
  const h = await fixture(t);
  assert.deepEqual(plain(await h.load()), words);
  const put = h.calls.find(call => call.kind === 'put');
  assert.deepEqual(put, {kind: 'put', bookId: 'book', md5: h.file.md5, words});
  assert.deepEqual(put.words.map(word => word.word_id), ['original-z', 'original-a']);
  assert.ok(!JSON.stringify([...h.saved]).includes(session.user.token));
  assert.deepEqual(h.calls.map(call => call.kind), ['authorize', 'get', 'download', 'put']);
});

test('persistent hit authorizes a fresh loader and avoids download and decryption', async t => {
  const h = await fixture(t);
  await h.load();
  h.state.fetchError = new Error('must not download cached words');
  assert.deepEqual(await h.load(session, 'book', h.newLoader()), words);
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 1); assert.equal(h.count('put'), 1);
});

test('authorization is reused only before expiry and TTL never exceeds five minutes', async t => {
  const h = await fixture(t, {authorizationTtl: 600000});
  await h.load(); h.state.now += 299999; await h.load();
  assert.equal(h.count('authorize'), 1);
  h.state.now++; h.state.status = 403;
  const reads = h.count('get');
  await assert.rejects(h.load(), status(403));
  assert.equal(h.count('get'), reads);
  h.state.status = 200;
  assert.deepEqual(await h.load(), words); assert.equal(h.count('authorize'), 3);
  h.state.now += 300000; h.state.status = 1001;
  await assert.rejects(h.load(), status(401)); assert.equal(h.count('get'), reads + 1);
});

test('account IDs, tokens and books have separate authorizations despite shared persistent words', async t => {
  const h = await fixture(t);
  await h.load();
  const reads = h.count('get');
  h.state.status = 403;
  for (const auth of [
    {user: {id: 43, token: session.user.token}},
    {user: {id: 42, token: 'replacement-token'}},
  ]) await assert.rejects(h.load(auth), status(403));
  await assert.rejects(h.load(session, 'other-book'), status(403));
  assert.equal(h.count('get'), reads); assert.equal(h.count('download'), 1);
  assert.deepEqual(await h.load(), words);
  assert.equal(h.count('authorize'), 4);
  await assert.rejects(h.load({user: null}), status(401));
  assert.equal(h.count('authorize'), 4);
});

test('renewed authorization selects new MD5 and leaves previous version intact', async t => {
  const h = await fixture(t, {authorizationTtl: 50});
  await h.load();
  const updated = [{...words[0], word_id: 'new-original-id', word: 'updated'}];
  h.state.file = await encryptedBook(t, updated); h.state.now += 50;
  assert.deepEqual(plain(await h.load()), updated);
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 2); assert.equal(h.saved.size, 2);
  assert.deepEqual(h.saved.get(h.key('book', h.file.md5)), words);
  assert.deepEqual(h.saved.get(h.key('book', h.state.file.md5)), updated);
});

test('concurrent authorized loads share authorization and a single cache fill', async t => {
  const h = await fixture(t);
  const result = await Promise.all([h.load(), h.load(), h.load()]);
  for (const value of result) assert.deepEqual(plain(value), words);
  for (const kind of ['authorize', 'get', 'download', 'put']) assert.equal(h.count(kind), 1);
  const other = {user: {id: 43, token: 'another-token'}};
  const shared = await fixture(t);
  await Promise.all([shared.load(), shared.load(other)]);
  assert.equal(shared.count('authorize'), 2);
  for (const kind of ['get', 'download', 'put']) assert.equal(shared.count(kind), 1);
});

test('concurrent authorization failures are deduplicated but never cached', async t => {
  const h = await fixture(t); h.state.status = 403;
  const result = await Promise.allSettled([h.load(), h.load()]);
  assert.ok(result.every(item => item.status === 'rejected' && item.reason.status === 403));
  assert.equal(h.count('authorize'), 1); assert.equal(h.count('get'), 0);
  h.state.status = 200; await h.load();
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 1);
});

test('concurrent failed downloads clear in-flight work and authorization for retry', async t => {
  const h = await fixture(t); h.state.fetchError = new Error('private network details');
  const result = await Promise.allSettled([h.load(), h.load()]);
  assert.ok(result.every(item => item.status === 'rejected' && item.reason.status === 502 && !item.reason.message.includes('private')));
  assert.equal(h.count('download'), 1); assert.equal(h.count('put'), 0);
  h.state.fetchError = null; await h.load();
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 2); assert.equal(h.count('put'), 1);
});

test('MD5 mismatch never persists and forces fresh authorization on retry', async t => {
  const h = await fixture(t); h.state.bytes = Buffer.from('corrupt encrypted file');
  await assert.rejects(h.load(), error => error.status === 502 && error.message.includes('校验失败'));
  assert.equal(h.saved.size, 0);
  assert.equal(h.count('put'), 0);
  h.state.bytes = null; await h.load();
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 2);
});

test('decryptable invalid SQLite is rejected before storage writes', async t => {
  const h = await fixture(t);
  const cipher = createCipheriv('aes-256-cbc', Buffer.from('e2449d624676514953c9d6cebe0e9e0c'), Buffer.from('e2449d6246765149'));
  const bytes = Buffer.concat([cipher.update(Buffer.from('not sqlite')), cipher.final()]);
  h.state.file = {...h.file, bytes, md5: createHash('md5').update(bytes).digest('hex')};
  await assert.rejects(h.load(), status(502));
  assert.equal(h.count('put'), 0); assert.equal(h.saved.size, 0);
});

test('storage failures never become successful cache entries or retained authorizations', async t => {
  const h = await fixture(t); h.state.putError = new Error('storage unavailable');
  await assert.rejects(h.load(), /storage unavailable/);
  assert.equal(h.saved.size, 0); h.state.putError = null;
  await h.load(); assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 2);
  h.state.getError = new Error('storage read failed');
  await assert.rejects(h.load(), /storage read failed/);
  h.state.getError = null; await h.load();
  assert.equal(h.count('authorize'), 3);
});

test('unsafe download addresses never reach the fetcher or persistent cache', async t => {
  const h = await fixture(t); h.state.file = {...h.file, url: 'https://evil.example/wordbooks/file.db'};
  await assert.rejects(h.load(), status(502));
  assert.equal(h.count('download'), 0); assert.equal(h.count('put'), 0);
});

test('zero TTL reauthorizes every call and slow authorization does not extend cache lifetime', async t => {
  const h = await fixture(t, {authorizationTtl: 0});
  await h.load(); await h.load();
  assert.equal(h.count('authorize'), 2);
  const slow = h.newLoader({authorizationTtl: 50});
  h.state.authorize = () => {
    h.state.now += 50;
    return {status: 200, data: h.file};
  };
  await h.load(session, 'book', slow); await h.load(session, 'book', slow);
  assert.equal(h.count('authorize'), 4);
});

test('authorization cache evicts old accounts at its fixed memory bound', async t => {
  const h = await fixture(t); h.saved.set(h.key('book', h.file.md5), words);
  for (let id = 1; id <= 513; id++) await h.load({user: {id, token: 'test-token'}});
  await h.load({user: {id: 1, token: 'test-token'}});
  assert.equal(h.count('authorize'), 514); assert.equal(h.count('download'), 0);
});

test('legacy loader retains the old signature and reauthorizes even on an in-memory hit', async t => {
  const h = await fixture(t);
  const bookId = 'legacy-book';
  assert.deepEqual(plain(await loadBookWords(bookId, session, h.upstream, h.fetcher)), words);
  assert.deepEqual(plain(await loadBookWords(bookId, session, h.upstream, h.fetcher)), words);
  assert.equal(h.count('authorize'), 2); assert.equal(h.count('download'), 1);
  h.state.status = 403;
  await assert.rejects(loadBookWords(bookId, session, h.upstream, h.fetcher), status(403));
});

test('local accounts reuse the newest cached book in memory until the TTL expires', async () => {
  const state = {now: 1000, reads: 0, words};
  const storage = {getBook: async () => null, putBook: async () => {}, async getLatestBook(bookId) {
    state.reads++; await new Promise(resolve => setTimeout(resolve, 5));
    return bookId === 'missing' ? null : state.words;
  }};
  const loader = createBookLoader({storage, clock: () => state.now, authorizationTtl: 1000});
  const local = {user: {id: 'u', local: true}};
  const [first, second] = await Promise.all([loader('book', local), loader('book', local)]);
  assert.equal(first, words); assert.equal(second, words); assert.equal(state.reads, 1);
  assert.equal(await loader('book', local), words); assert.equal(state.reads, 1);
  state.now += 1000; state.words = [words[0]];
  assert.deepEqual(await loader('book', local), [words[0]]); assert.equal(state.reads, 2);
  await assert.rejects(loader('missing', local), status(404));
  await assert.rejects(loader('missing', local), status(404));
  assert.equal(state.reads, 4);
  const uncached = createBookLoader({storage, clock: () => state.now, authorizationTtl: 0});
  await uncached('book', local); await uncached('book', local);
  assert.equal(state.reads, 6);
});
