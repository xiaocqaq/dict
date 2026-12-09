import {createHash, createHmac, randomBytes} from 'node:crypto';
import {mkdir, chmod, open, readFile, rename, unlink} from 'node:fs/promises';
import {join, resolve as resolvePath} from 'node:path';
import {ApiError} from './api.mjs';
import {emptySnapshot, encodeSnapshot, decodeSnapshot, validateSnapshot} from './snapshot.mjs';
import {syncFailure} from './sync-worker.mjs';

const HOST = 'root-words.oss-cn-zhangjiakou.aliyuncs.com';
const MAX_BYTES = 20 * 1024 * 1024;
const hash = (value, algorithm = 'sha256') => createHash(algorithm).update(String(value)).digest('hex');

function time(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return NaN;
  if (typeof value === 'string' && !value.trim()) return NaN;
  const number = Number(value);
  return Number.isFinite(number) ? (number < 1e12 ? number * 1000 : number) : Date.parse(value);
}
function checkedRecord(record, bookId) {
  if (!record || record.snapshot?.config?.book_id !== bookId || typeof record.dirty !== 'boolean' ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 || !Number.isFinite(time(record.lastAck)) || time(record.lastAck) < 0) {
    throw new ApiError('本地学习进度格式错误', 500);
  }
  validateSnapshot(record.snapshot);
  if (record.cloudStamp !== undefined && !/^[a-f0-9]{64}$/.test(record.cloudStamp)) throw new ApiError('本地云版本标记无效', 500);
  return {snapshot: record.snapshot, lastAck: record.lastAck, dirty: record.dirty, revision: record.revision, ...(record.cloudStamp ? {cloudStamp: record.cloudStamp} : {})};
}
function identity(userId, bookId) {
  if (!['string', 'number'].includes(typeof userId) || !String(userId) || (typeof userId === 'number' && !Number.isFinite(userId)) ||
      typeof bookId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(bookId)) throw new ApiError('账号或词书无效');
}
function objectKey(path, userId, bookId) {
  const prefix = `user_book_data/${hash(userId, 'md5')}/${bookId}_`;
  let key = path;
  if (typeof path !== 'string') throw new ApiError('云进度地址无效', 502);
  if (path.startsWith('https://')) {
    let url;
    try { url = new URL(path); } catch { throw new ApiError('云进度地址无效', 502); }
    key = url.pathname.slice(1);
    if (url.protocol !== 'https:' || url.host !== HOST || url.username || url.password || url.search || url.hash ||
        path !== `https://${HOST}/${key}`) throw new ApiError('云进度地址不安全', 502);
  }
  if (!key.startsWith(prefix) || !/^[A-Za-z0-9._-]+$/.test(key.slice(prefix.length))) throw new ApiError('云进度地址与账号或词书不符', 502);
  return key;
}
async function bytes(response, limit = MAX_BYTES) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel(); throw new ApiError('云进度数据过大', 502);
  }
  if (!response.body) throw new ApiError('云进度响应为空', 502);
  const reader = response.body.getReader(); const chunks = []; let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read(); if (done) break;
      length += value.length;
      if (length > limit) { await reader.cancel(); throw new ApiError('云进度数据过大', 502); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

export function createProgressStore({directory = './data/progress', storage, upstream, fetcher = fetch, clock = Date.now, cloudReadOnly = true}) {
  const root = resolvePath(directory); const locks = new Map(); const synchronizations = new Map();
  function location(userId, bookId) { identity(userId, bookId); return join(root, hash(userId), hash(bookId)); }
  async function prepare(userId, bookId) {
    const dir = location(userId, bookId);
    await mkdir(dir, {recursive: true, mode: 0o700});
    for (const path of [root, join(root, hash(userId)), dir]) await chmod(path, 0o700);
    return dir;
  }
  async function writeRecord(userId, bookId, record, name = 'record.json') {
    const value = checkedRecord(record, bookId);
    if (storage && name === 'record.json') { await storage.save(userId, bookId, value); return value; }
    const dir = await prepare(userId, bookId); const target = join(dir, name);
    const temporary = join(dir, `.tmp-${randomBytes(16).toString('hex')}`);
    let file;
    try {
      file = await open(temporary, 'wx', 0o600);
      await file.writeFile(JSON.stringify(value)); await file.sync(); await file.close(); file = null;
      await rename(temporary, target);
    } finally {
      await file?.close(); await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return value;
  }
  async function save(userId, bookId, record) { return writeRecord(userId, bookId, record); }
  async function load(userId, bookId) {
    if (storage) {
      identity(userId, bookId);
      const record = await storage.load(userId, bookId);
      return record ? checkedRecord(record, bookId) : {snapshot: emptySnapshot(bookId), lastAck: 0, dirty: false, revision: 0};
    }
    const file = join(location(userId, bookId), 'record.json');
    try { return checkedRecord(JSON.parse(await readFile(file, 'utf8')), bookId); }
    catch (error) {
      if (error.code === 'ENOENT') return {snapshot: emptySnapshot(bookId), lastAck: 0, dirty: false, revision: 0};
      if (error instanceof ApiError) throw error;
      throw new ApiError('无法读取本地学习进度，原文件已保留', 500);
    }
  }
  async function withLock(userId, bookId, fn) {
    identity(userId, bookId);
    if (storage) return storage.withLock(userId, bookId, fn);
    const key = location(userId, bookId); const previous = locks.get(key) || Promise.resolve();
    let release; const current = new Promise(done => { release = done; }); locks.set(key, current);
    await previous;
    try { return await fn(); }
    finally { release(); if (locks.get(key) === current) locks.delete(key); }
  }
  async function api(path, params, session) {
    let result;
    try { result = await upstream(path, params, session); }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError('无法同步原服务，请稍后重试', 502); }
    // APK BookCloudRepo: 2001 means NewAdded, not a failed synchronization.
    if (path === '/app/bookShelf/getBookCloudData' && Number(result?.status) === 2001) return null;
    if (Number(result?.status) !== 200) throw new ApiError(Number(result?.status) === 1001 ? '登录已过期，请重新登录' : '原服务未确认进度同步', Number(result?.status) === 1001 ? 401 : 502);
    return result.data;
  }
  async function metadata(session, bookId) {
    const data = await api('/app/bookShelf/getBookCloudData', {book_id: bookId}, session);
    if (data === null) return null;
    const lastAck = data?.last_sync_time ?? data?.lastSyncTime;
    if (Number(data?.version) !== 1 || !Number.isFinite(time(lastAck)) || time(lastAck) <= 0) throw new ApiError('原服务云进度版本或时间无效', 502);
    return {key: objectKey(data.path, session.user.id, bookId), lastAck};
  }
  async function request(url, options) {
    try {
      const response = await fetcher(url, {...options, redirect: 'error', signal: AbortSignal.timeout(30000)});
      if (!response.ok) { await response.body?.cancel(); throw new ApiError('云存储请求失败', 502); }
      return response;
    } catch { throw new ApiError('云存储请求失败或超时，请稍后重试', 502); }
  }
  async function credentials() {
    let sts;
    try { sts = JSON.parse((await bytes(await request('https://cigendanci.cn/oss/sts', {method: 'GET'}), 64 * 1024)).toString('utf8')); }
    catch { throw new ApiError('无法获取云存储临时授权', 502); }
    if (Number(sts?.StatusCode) !== 200 || ['AccessKeyId', 'AccessKeySecret', 'SecurityToken'].some(key => typeof sts[key] !== 'string' || !sts[key] || /[\r\n]/.test(sts[key])) ||
        !Number.isFinite(Date.parse(sts.Expiration)) || Date.parse(sts.Expiration) <= clock()) throw new ApiError('云存储临时授权无效或已过期', 502);
    return sts;
  }
  async function oss(method, key, sts, body) {
    const date = new Date(clock()).toUTCString(); const md5 = body ? createHash('md5').update(body).digest('base64') : '';
    const type = body ? 'application/zip' : '';
    const canonical = `${method}\n${md5}\n${type}\n${date}\nx-oss-security-token:${sts.SecurityToken}\n/root-words/${key}`;
    const signature = createHmac('sha1', sts.AccessKeySecret).update(canonical).digest('base64');
    const headers = {Date: date, 'x-oss-security-token': sts.SecurityToken, Authorization: `OSS ${sts.AccessKeyId}:${signature}`};
    if (body) { headers['Content-MD5'] = md5; headers['Content-Type'] = type; }
    return request(`https://${HOST}/${key}`, {method, headers, ...(body ? {body} : {})});
  }
  async function download(cloud, session, bookId, sts) {
    try {
      const zip = await bytes(await oss('GET', cloud.key, sts || await credentials()));
      const snapshot = decodeSnapshot(zip, bookId);
      await storage?.archive(session.user.id, bookId, zip, 'cloud');
      return snapshot;
    }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError('云进度数据无效，未覆盖本地进度', 502); }
  }
  async function backup(userId, bookId, record, source) {
    if (storage) return storage.backup(userId, bookId, checkedRecord(record, bookId), source);
    await writeRecord(userId, bookId, record, `backup-${source}-${clock()}-${randomBytes(8).toString('hex')}.json`);
  }
  async function sync(session, bookId, record, {force = false, resolve = '', assertCurrent = () => {}, persistInitial = true, retainConflicts = Boolean(storage), commit = next => save(session.user.id, bookId, next)} = {}) {
    if (session?.user?.local) throw new ApiError('本机账号不使用原服务云进度');
    const userId = session?.user?.id;
    if (userId === undefined || userId === null) throw new ApiError('请先登录原账号', 401);
    identity(userId, bookId);
    if (!['', 'local', 'cloud'].includes(resolve)) throw new ApiError('请选择有效的冲突处理方式');
    // Once local progress exists, it is authoritative; old clients cannot force an upload or replacement.
    if (cloudReadOnly && (record.dirty || record.revision > 0 || time(record.lastAck) > 0)) return record;
    if (persistInitial) await save(userId, bookId, record);
    const cloud = await metadata(session, bookId);
    assertCurrent();
    const stamp = cloud ? hash(`${cloud.key}:${time(cloud.lastAck)}`) : '';
    if (cloudReadOnly) {
      const snapshot = cloud ? await download(cloud, session, bookId) : record.snapshot;
      assertCurrent();
      return commit({snapshot, lastAck: cloud?.lastAck || 0, dirty: false, revision: record.revision + 1, ...(stamp ? {cloudStamp: stamp} : {})}, 'download');
    }
    const newer = cloud ? time(cloud.lastAck) > time(record.lastAck) || (record.cloudStamp ? record.cloudStamp !== stamp : time(record.lastAck) > 0) : Boolean(record.cloudStamp);
    if (newer && record.dirty && !resolve) {
      if (retainConflicts) {
        await backup(userId, bookId, record, 'local');
        if (cloud) {
          const snapshot = await download(cloud, session, bookId);
          assertCurrent();
          await backup(userId, bookId, {snapshot, lastAck: cloud.lastAck, dirty: false, revision: 0}, 'cloud');
        }
      }
      throw new ApiError('云端与网页进度均已更新，请选择保留哪一份', 409);
    }
    if (cloud && (resolve === 'cloud' || (newer && !record.dirty))) {
      const snapshot = await download(cloud, session, bookId);
      assertCurrent();
      if (record.dirty || resolve === 'cloud') await backup(userId, bookId, record, 'local');
      const next = {snapshot, lastAck: cloud.lastAck, dirty: false, revision: record.revision + 1, cloudStamp: stamp};
      return commit(next, 'download');
    }
    if (resolve === 'cloud' && !cloud) throw new ApiError('云端尚无可恢复的学习进度', 409);
    if (!record.dirty && !force && resolve !== 'local') return record;
    const sts = await credentials();
    if (cloud && resolve === 'local') {
      const snapshot = await download(cloud, session, bookId, sts);
      await backup(userId, bookId, {snapshot, lastAck: cloud.lastAck, dirty: false, revision: 0}, 'cloud');
    }
    const key = `user_book_data/${hash(userId, 'md5')}/${bookId}_${clock()}`;
    if (key === cloud?.key) throw new ApiError('同步时间与当前云对象相同，请稍后重试', 409);
    const zip = encodeSnapshot(record.snapshot);
    if (zip.length > MAX_BYTES) throw new ApiError('学习进度数据过大', 413);
    await storage?.archive(userId, bookId, zip, 'upload');
    const response = await oss('PUT', key, sts, zip); await response.body?.cancel();
    const latest = await metadata(session, bookId);
    if (latest?.key !== cloud?.key || time(latest?.lastAck ?? 0) !== time(cloud?.lastAck ?? 0)) {
      if (retainConflicts) {
        await backup(userId, bookId, record, 'local');
        if (latest) {
          const snapshot = await download(latest, session, bookId, sts); assertCurrent();
          await backup(userId, bookId, {snapshot, lastAck: latest.lastAck, dirty: false, revision: 0}, 'cloud');
        }
      }
      throw new ApiError('上传期间云进度已改变，请重新同步', 409);
    }
    assertCurrent();
    const data = await api('/app/bookShelf/addBookData', {book_id: bookId, path: key, source: '1', version: 1}, session);
    assertCurrent();
    const lastAck = data?.lastSyncTime ?? data?.last_sync_time;
    if (!Number.isFinite(time(lastAck)) || time(lastAck) <= 0) throw new ApiError('原服务未返回有效的同步确认时间', 502);
    const next = {snapshot: record.snapshot, lastAck, dirty: false, revision: record.revision + 1, cloudStamp: hash(`${key}:${time(lastAck)}`)};
    return commit(next, 'upload');
  }
  const statuses = new Map();
  async function syncStatus(userId, bookId) { identity(userId, bookId); return storage ? storage.syncStatus(userId, bookId) : statuses.get(`${hash(userId)}:${bookId}`) || null; }
  async function setSyncStatus(userId, bookId, status) {
    identity(userId, bookId);
    if (storage) return storage.setSyncStatus(userId, bookId, status);
    statuses.set(`${hash(userId)}:${bookId}`, status);
  }
  async function synchronize(session, bookId, {resolve = '', revision, force = false, background = false, intervalMs = 300000, assertCurrent = () => {}} = {}) {
    if (session?.user?.local) throw new ApiError('本机账号不使用原服务云进度');
    const userId = session?.user?.id; identity(userId, bookId);
    const key = `${hash(userId)}:${bookId}`; const previous = synchronizations.get(key) || Promise.resolve();
    let release; const current = new Promise(done => { release = done; }); synchronizations.set(key, current);
    await previous;
    try {
      const start = await withLock(userId, bookId, async () => {
        assertCurrent();
        const record = await load(userId, bookId); const status = await syncStatus(userId, bookId) || {};
        assertCurrent();
        if (resolve && revision !== record.revision) throw new ApiError('学习状态已更新，请重新选择进度', 409);
        if (background && (['conflict', 'permission_required'].includes(status.state) || status.retryAt > clock())) return null;
        await save(userId, bookId, record);
        await setSyncStatus(userId, bookId, {...status, state: 'syncing', lastAttempt: clock()});
        return {record, status};
      });
      if (!start) return null;
      try {
        await store.sync(session, bookId, start.record, {resolve, force, assertCurrent, persistInitial: false, retainConflicts: true, commit: async (next, direction) => {
          const result = await withLock(userId, bookId, async () => {
            assertCurrent(); const latest = await load(userId, bookId); assertCurrent();
            const changed = latest.revision !== start.record.revision;
            if (direction === 'download' && (changed || latest.dirty !== start.record.dirty)) {
              await backup(userId, bookId, latest, 'local');
              await backup(userId, bookId, next, 'cloud');
              return {conflict: true};
            }
            // An upload only acknowledges its starting snapshot, never answers saved during HTTP.
            return {record: await save(userId, bookId, direction === 'upload' ? {...latest, lastAck: next.lastAck, cloudStamp: next.cloudStamp, dirty: changed, revision: latest.revision + 1} : next)};
          });
          // Throw after COMMIT so both conflict snapshots survive.
          if (result.conflict) throw new ApiError('下载期间网页进度已更新，两份进度已备份，请重新选择', 409);
          return result.record;
        }});
        return await withLock(userId, bookId, async () => {
          assertCurrent(); const latest = await load(userId, bookId); assertCurrent();
          await setSyncStatus(userId, bookId, {state: latest.dirty ? 'pending' : 'synced', message: '', attempts: 0, lastAttempt: clock(), lastSuccess: clock(), retryAt: clock() + intervalMs});
          return latest;
        });
      } catch (error) {
        await withLock(userId, bookId, () => setSyncStatus(userId, bookId, syncFailure(error, start.status, clock())));
        if (error.status === 401) session.syncPaused = true;
        if (error.status === 409) error.syncConflict = true;
        throw error;
      }
    } finally { release(); if (synchronizations.get(key) === current) synchronizations.delete(key); }
  }
  const store = {load, save, sync, synchronize, withLock, syncStatus, setSyncStatus, cloudReadOnly, listBooks: userId => storage ? storage.listBooks(userId) : Promise.resolve([]), listCachedBooks: () => storage?.listCachedBooks?.() || Promise.resolve([]), getRecentBook: userId => storage?.getRecentBook?.(userId) || Promise.resolve({id: '', name: ''}), registerAccount: storage?.registerAccount, authenticateAccount: storage?.authenticateAccount, updateAccount: storage?.updateAccount, getAccount: storage?.getAccount, listAccounts: storage?.listAccounts, setAccountDisabled: storage?.setAccountDisabled, getRegistrationOpen: storage?.getRegistrationOpen, setRegistrationOpen: storage?.setRegistrationOpen, promoteAdmin: storage?.promoteAdmin, setRecentBook: storage?.setRecentBook, backend: storage ? 'postgres' : 'file'};
  return store;
}
