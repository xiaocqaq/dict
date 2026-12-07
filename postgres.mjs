import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, open, readdir, realpath} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import pg from 'pg';
import {ApiError} from './api.mjs';
import {encodeSnapshot} from './snapshot.mjs';

const transactions = new AsyncLocalStorage();
const HASH = /^[a-f0-9]{64}$/;
const BOOK = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const STATES = new Set(['pending', 'syncing', 'synced', 'error', 'conflict', 'auth_required', 'permission_required']);
export const hash = value => createHash('sha256').update(String(value)).digest('hex');

function account(userId) {
  if (!['string', 'number'].includes(typeof userId) || !String(userId) ||
      (typeof userId === 'number' && !Number.isFinite(userId))) throw new ApiError('账号无效');
  return hash(userId);
}
function book(bookId) {
  if (typeof bookId !== 'string' || !BOOK.test(bookId)) throw new ApiError('词书无效');
  return bookId;
}
function checkedRecord(record, bookId) {
  const ack = record?.lastAck;
  const number = typeof ack === 'number' || (typeof ack === 'string' && ack.trim()) ? Number(ack) : NaN;
  const time = Number.isFinite(number) ? number : typeof ack === 'string' ? Date.parse(ack) : NaN;
  if (!record || record.snapshot?.config?.book_id !== bookId || typeof record.dirty !== 'boolean' ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 || !Number.isFinite(time) || time < 0 ||
      (record.cloudStamp !== undefined && (typeof record.cloudStamp !== 'string' || !HASH.test(record.cloudStamp)))) {
    throw new ApiError('本地学习进度格式错误', 500);
  }
  // Snapshot validation fills omitted nullable dates; leave the caller's object intact.
  encodeSnapshot(structuredClone(record.snapshot));
  return record;
}
function checkedSource(source) {
  if (typeof source !== 'string' || !source || source.length > 512 || /[\x00-\x1f]/.test(source)) throw new ApiError('备份来源无效');
  return source;
}
function checkedZip(zip) {
  if (!Buffer.isBuffer(zip)) throw new ApiError('原始进度必须为ZIP字节');
  return zip;
}
function checkedStatus(status) {
  if (!status || !STATES.has(status.state) || (status.message !== undefined && typeof status.message !== 'string') ||
      (status.attempts !== undefined && (!Number.isSafeInteger(status.attempts) || status.attempts < 0)) ||
      ['retryAt', 'lastAttempt', 'lastSuccess'].some(key => status[key] !== undefined && status[key] !== null &&
        (!Number.isFinite(status[key]) || status[key] < 0))) throw new ApiError('同步状态无效');
  return Object.fromEntries(['state', 'message', 'retryAt', 'attempts', 'lastAttempt', 'lastSuccess']
    .filter(key => status[key] !== undefined).map(key => [key, status[key]]));
}

export async function createPostgresStorage({connectionString = process.env.DATABASE_URL, pool, clock = Date.now} = {}) {
  const database = pool || new pg.Pool({connectionString, max: 4, connectionTimeoutMillis: 5000});
  database.on?.('error', () => console.error('PostgreSQL storage connection error'));
  const owner = {}; const queues = new Map(); let closing;
  async function transaction(scope, fn) {
    if (transactions.getStore()) throw new Error('Cannot start a different storage transaction in this context');
    const client = await database.connect(); const context = {...scope, owner, client, active: true}; let broken;
    try {
      await client.query('BEGIN');
      const value = await transactions.run(context, fn);
      const result = await client.query('COMMIT');
      if (result.command && result.command !== 'COMMIT') throw new Error('Storage transaction was rolled back');
      return value;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
      throw error;
    } finally { context.active = false; client.release(broken); }
  }
  function connection(accountKey, bookId) {
    const context = transactions.getStore();
    if (!context) return database;
    if (!context.active || context.owner !== owner || context.accountKey !== accountKey ||
        (bookId !== undefined && context.bookId !== bookId)) {
      throw new Error('Storage transaction account or book does not match');
    }
    return context.client;
  }
  async function withLock(userId, bookId, fn) {
    const accountKey = account(userId); book(bookId);
    if (transactions.getStore()) { connection(accountKey, bookId); return fn(); }
    // Wait locally before checking out a connection; one hot book must not fill the pool.
    const key = `${accountKey}:${bookId}`; const previous = queues.get(key) || Promise.resolve();
    let release; const current = new Promise(done => { release = done; }); queues.set(key, current);
    await previous;
    try {
      return await transaction({accountKey, bookId}, async () => {
        const lock = createHash('sha256').update(key).digest().readBigInt64BE().toString();
        await connection(accountKey, bookId).query('SELECT pg_advisory_xact_lock($1::bigint)', [lock]);
        return fn();
      });
    } finally { release(); if (queues.get(key) === current) queues.delete(key); }
  }
  try {
    await transaction({}, async () => {
      await transactions.getStore().client.query('SELECT pg_advisory_xact_lock($1::bigint)', [createHash('sha256').update('rootwords_schema_v1').digest().readBigInt64BE().toString()]);
      await transactions.getStore().client.query(`
        CREATE TABLE IF NOT EXISTS rootwords_progress (
          account_key text NOT NULL, book_id text NOT NULL, record jsonb NOT NULL,
          updated_at bigint NOT NULL, PRIMARY KEY (account_key, book_id));
        CREATE TABLE IF NOT EXISTS rootwords_backups (
          id bigserial PRIMARY KEY, account_key text NOT NULL, book_id text NOT NULL,
          source text NOT NULL, record jsonb, raw_zip bytea, legacy_key text, created_at bigint NOT NULL,
          UNIQUE (account_key, book_id, legacy_key), CHECK (record IS NOT NULL OR raw_zip IS NOT NULL));
        CREATE TABLE IF NOT EXISTS rootwords_sync_status (
          account_key text NOT NULL, book_id text NOT NULL, status jsonb NOT NULL,
          PRIMARY KEY (account_key, book_id));
        CREATE TABLE IF NOT EXISTS rootwords_books (
          book_id text NOT NULL, md5 text NOT NULL, words jsonb NOT NULL,
          updated_at bigint NOT NULL, PRIMARY KEY (book_id, md5), CHECK (jsonb_typeof(words) = 'array'));
        CREATE TABLE IF NOT EXISTS rootwords_lookup (
          scope_key text NOT NULL, name text NOT NULL, cache_key text NOT NULL, result jsonb NOT NULL,
          expires_at bigint NOT NULL, PRIMARY KEY (scope_key, name, cache_key));
      `);
    });
  } catch (error) { await database.end().catch(() => {}); throw error; }

  async function load(userId, bookId) {
    const accountKey = account(userId); book(bookId);
    const {rows} = await connection(accountKey, bookId).query(
      'SELECT record FROM rootwords_progress WHERE account_key = $1 AND book_id = $2', [accountKey, bookId]);
    return rows.length ? checkedRecord(rows[0].record, bookId) : null;
  }
  async function save(userId, bookId, record) {
    const accountKey = account(userId); book(bookId); checkedRecord(record, bookId);
    await connection(accountKey, bookId).query(`
      INSERT INTO rootwords_progress (account_key, book_id, record, updated_at) VALUES ($1, $2, $3::jsonb, $4)
      ON CONFLICT (account_key, book_id) DO UPDATE SET record = EXCLUDED.record, updated_at = EXCLUDED.updated_at
    `, [accountKey, bookId, JSON.stringify(record), clock()]);
    return record;
  }
  async function backup(userId, bookId, record, source, {rawZip} = {}) {
    const accountKey = account(userId); book(bookId); checkedRecord(record, bookId); checkedSource(source);
    if (rawZip !== undefined) checkedZip(rawZip);
    await connection(accountKey, bookId).query(`
      INSERT INTO rootwords_backups (account_key, book_id, source, record, raw_zip, created_at)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6)
    `, [accountKey, bookId, source, JSON.stringify(record), rawZip ?? null, clock()]);
  }
  async function archive(userId, bookId, zip, source) {
    const accountKey = account(userId); book(bookId); checkedZip(zip); checkedSource(source);
    await connection(accountKey, bookId).query(`
      INSERT INTO rootwords_backups (account_key, book_id, source, raw_zip, created_at) VALUES ($1, $2, $3, $4, $5)
    `, [accountKey, bookId, source, zip, clock()]);
  }
  async function syncStatus(userId, bookId) {
    const accountKey = account(userId); book(bookId);
    const {rows} = await connection(accountKey, bookId).query(
      'SELECT status FROM rootwords_sync_status WHERE account_key = $1 AND book_id = $2', [accountKey, bookId]);
    return rows[0]?.status ?? null;
  }
  async function setSyncStatus(userId, bookId, status) {
    const accountKey = account(userId); book(bookId); const value = checkedStatus(status);
    await connection(accountKey, bookId).query(`
      INSERT INTO rootwords_sync_status (account_key, book_id, status) VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (account_key, book_id) DO UPDATE SET status = EXCLUDED.status
    `, [accountKey, bookId, JSON.stringify(value)]);
    return value;
  }
  async function listBooks(userId) {
    const accountKey = account(userId);
    const {rows} = await connection(accountKey).query(
      'SELECT book_id FROM rootwords_progress WHERE account_key = $1 ORDER BY book_id', [accountKey]);
    return rows.map(row => row.book_id);
  }
  function bookConnection(bookId, md5) {
    book(bookId);
    if (typeof md5 !== 'string' || !/^[a-fA-F0-9]{32}$/.test(md5)) throw new ApiError('词书MD5无效');
    const context = transactions.getStore();
    return context ? connection(context.accountKey, bookId) : database;
  }
  async function getBook(bookId, md5) {
    const {rows} = await bookConnection(bookId, md5).query(
      'SELECT words FROM rootwords_books WHERE book_id = $1 AND md5 = $2', [bookId, md5.toLowerCase()]);
    return rows[0]?.words ?? null;
  }
  async function putBook(bookId, md5, words) {
    const client = bookConnection(bookId, md5);
    if (!Array.isArray(words)) throw new ApiError('词书内容无效');
    // A single JSONB upsert is atomic and preserves word order and every native field.
    await client.query(`
      INSERT INTO rootwords_books (book_id, md5, words, updated_at) VALUES ($1, $2, $3::jsonb, $4)
      ON CONFLICT (book_id, md5) DO UPDATE SET words = EXCLUDED.words, updated_at = EXCLUDED.updated_at
    `, [bookId, md5.toLowerCase(), JSON.stringify(words), clock()]);
  }

  function lookupConnection(scope, name, key) {
    if (typeof scope !== 'string' || (scope !== 'public' && (!scope.startsWith('user:') || !scope.slice(5))) ||
        typeof name !== 'string' || !name || name.length > 128 || typeof key !== 'string') throw new ApiError('查询缓存标识无效');
    return connection(scope === 'public' ? transactions.getStore()?.accountKey : account(scope.slice(5)));
  }
  async function getLookup(scope, name, key) {
    const {rows} = await lookupConnection(scope, name, key).query(`
      SELECT result, expires_at FROM rootwords_lookup
      WHERE scope_key = $1 AND name = $2 AND cache_key = $3 AND expires_at > $4
    `, [hash(scope), name, hash(key), clock()]);
    return rows.length ? {result: rows[0].result, expiresAt: Number(rows[0].expires_at)} : null;
  }
  async function putLookup(scope, name, key, result, expiresAt) {
    const client = lookupConnection(scope, name, key);
    if (!Number.isSafeInteger(expiresAt) || expiresAt < 0 || result === undefined) throw new ApiError('查询缓存内容无效');
    await client.query(`
      INSERT INTO rootwords_lookup (scope_key, name, cache_key, result, expires_at) VALUES ($1, $2, $3, $4::jsonb, $5)
      ON CONFLICT (scope_key, name, cache_key) DO UPDATE SET result = EXCLUDED.result, expires_at = EXCLUDED.expires_at
    `, [hash(scope), name, hash(key), JSON.stringify(result), expiresAt]);
  }

  async function importLegacy(directory) {
    const target = resolve(directory);
    return transaction({}, async () => {
      const counts = {records: 0, backups: 0}; const client = transactions.getStore().client;
      let root; let accounts;
      try {
        root = await realpath(target);
        if (!(await lstat(root)).isDirectory()) throw new Error('Legacy storage root must be a directory');
        accounts = await readdir(root, {withFileTypes: true});
      } catch (error) { if (error.code === 'ENOENT') return counts; throw error; }
      for (const user of accounts.sort((a, b) => a.name.localeCompare(b.name))) {
        if (user.isSymbolicLink()) throw new Error('Legacy storage must not contain symbolic links');
        if (!user.isDirectory()) continue;
        if (!HASH.test(user.name)) throw new Error('Legacy account directory is not a SHA-256 hash');
        for (const volume of (await readdir(join(root, user.name), {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
          if (volume.isSymbolicLink()) throw new Error('Legacy storage must not contain symbolic links');
          if (!volume.isDirectory()) continue;
          if (!HASH.test(volume.name)) throw new Error('Legacy book directory is not a SHA-256 hash');
          const path = join(root, user.name, volume.name);
          for (const entry of (await readdir(path, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.name !== 'record.json' && !/^backup-.+\.json$/.test(entry.name)) continue;
            if (!entry.isFile()) throw new Error('Legacy record must be a regular file');
            const file = await open(join(path, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
            let record;
            try { record = JSON.parse(await file.readFile('utf8')); } finally { await file.close(); }
            const bookId = book(record?.snapshot?.config?.book_id); checkedRecord(record, bookId);
            if (hash(bookId) !== volume.name) throw new Error('Legacy book_id does not match its directory hash');
            if (entry.name === 'record.json') {
              const result = await client.query(`
                INSERT INTO rootwords_progress (account_key, book_id, record, updated_at) VALUES ($1, $2, $3::jsonb, $4)
                ON CONFLICT (account_key, book_id) DO NOTHING
              `, [user.name, bookId, JSON.stringify(record), clock()]);
              counts.records += result.rowCount;
            } else {
              const result = await client.query(`
                INSERT INTO rootwords_backups (account_key, book_id, source, record, legacy_key, created_at)
                VALUES ($1, $2, $3, $4::jsonb, $5, $6) ON CONFLICT (account_key, book_id, legacy_key) DO NOTHING
              `, [user.name, bookId, 'legacy', JSON.stringify(record), entry.name, clock()]);
              counts.backups += result.rowCount;
            }
          }
        }
      }
      return counts;
    });
  }
  return {load, save, backup, archive, withLock, syncStatus, setSyncStatus, listBooks, getBook, putBook, getLookup, putLookup, importLegacy,
    close: () => closing ||= database.end()};
}
