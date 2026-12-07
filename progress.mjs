import {createHash, createHmac, randomBytes} from 'node:crypto';
import {mkdir, chmod, open, readFile, rename, unlink} from 'node:fs/promises';
import {join, resolve as resolvePath} from 'node:path';
import {ApiError} from './api.mjs';
import {emptySnapshot, encodeSnapshot, decodeSnapshot} from './snapshot.mjs';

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
  encodeSnapshot(record.snapshot);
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

export function createProgressStore({directory, upstream, fetcher = fetch, clock = Date.now}) {
  const root = resolvePath(directory); const locks = new Map();
  function location(userId, bookId) { identity(userId, bookId); return join(root, hash(userId), hash(bookId)); }
  async function prepare(userId, bookId) {
    const dir = location(userId, bookId);
    await mkdir(dir, {recursive: true, mode: 0o700});
    for (const path of [root, join(root, hash(userId)), dir]) await chmod(path, 0o700);
    return dir;
  }
  async function writeRecord(userId, bookId, record, name = 'record.json') {
    const value = checkedRecord(record, bookId);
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
    const file = join(location(userId, bookId), 'record.json');
    try { return checkedRecord(JSON.parse(await readFile(file, 'utf8')), bookId); }
    catch (error) {
      if (error.code === 'ENOENT') return {snapshot: emptySnapshot(bookId), lastAck: 0, dirty: false, revision: 0};
      if (error instanceof ApiError) throw error;
      throw new ApiError('无法读取本地学习进度，原文件已保留', 500);
    }
  }
  async function withLock(userId, bookId, fn) {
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
    try { return decodeSnapshot(await bytes(await oss('GET', cloud.key, sts || await credentials())), bookId); }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError('云进度数据无效，未覆盖本地进度', 502); }
  }
  async function backup(userId, bookId, record, source) {
    await writeRecord(userId, bookId, record, `backup-${source}-${clock()}-${randomBytes(8).toString('hex')}.json`);
  }
  async function sync(session, bookId, record, {force = false, resolve = '', assertCurrent = () => {}} = {}) {
    const userId = session?.user?.id;
    if (userId === undefined || userId === null) throw new ApiError('请先登录原账号', 401);
    identity(userId, bookId);
    if (!['', 'local', 'cloud'].includes(resolve)) throw new ApiError('请选择有效的冲突处理方式');
    await save(userId, bookId, record);
    const cloud = await metadata(session, bookId);
    assertCurrent();
    const stamp = cloud ? hash(`${cloud.key}:${time(cloud.lastAck)}`) : '';
    const newer = cloud ? time(cloud.lastAck) > time(record.lastAck) || (record.cloudStamp ? record.cloudStamp !== stamp : time(record.lastAck) > 0) : Boolean(record.cloudStamp);
    if (newer && record.dirty && !resolve) throw new ApiError('云端与网页进度均已更新，请选择保留哪一份', 409);
    if (cloud && (resolve === 'cloud' || (newer && !record.dirty))) {
      const snapshot = await download(cloud, session, bookId);
      assertCurrent();
      if (record.dirty || resolve === 'cloud') await backup(userId, bookId, record, 'local');
      const next = {snapshot, lastAck: cloud.lastAck, dirty: false, revision: record.revision + 1, cloudStamp: stamp};
      await save(userId, bookId, next); return next;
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
    const response = await oss('PUT', key, sts, zip); await response.body?.cancel();
    const latest = await metadata(session, bookId);
    if (latest?.key !== cloud?.key || time(latest?.lastAck ?? 0) !== time(cloud?.lastAck ?? 0)) throw new ApiError('上传期间云进度已改变，请重新同步', 409);
    assertCurrent();
    const data = await api('/app/bookShelf/addBookData', {book_id: bookId, path: key, source: '1', version: 1}, session);
    assertCurrent();
    const lastAck = data?.lastSyncTime ?? data?.last_sync_time;
    if (!Number.isFinite(time(lastAck)) || time(lastAck) <= 0) throw new ApiError('原服务未返回有效的同步确认时间', 502);
    const next = {snapshot: record.snapshot, lastAck, dirty: false, revision: record.revision + 1, cloudStamp: hash(`${key}:${time(lastAck)}`)};
    await save(userId, bookId, next); return next;
  }
  return {load, save, sync, withLock};
}
