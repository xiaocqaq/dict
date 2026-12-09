import http from 'node:http';
import { isIP } from 'node:net';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ApiError, routes, callUpstream, validateParams, publicUser } from './api.mjs';
import {loadBookWords, createBookLoader} from './book.mjs';
import {createSyncWorker} from './sync-worker.mjs';
import {createDictionaryCache} from './dictionary.mjs';
import {createProgressStore} from './progress.mjs';
import {getLearningState, nextTask, answerTask, answerReviewCard, dueReviewCards, updatePlan} from './learning.mjs';

const SESSION_TTL = 12 * 60 * 60 * 1000;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
  ['/icon-192.png', ['icon-192.png', 'image/png']],
  ['/icon-512.png', ['icon-512.png', 'image/png']],
]);
const compressBrotli = promisify(brotliCompress); const compressGzip = promisify(gzip);
// Hashed build assets never change under the same name, so their bytes and compressed forms are cached.
// index.html is still read from disk each time: deployments replace dist/ without restarting.
const assetCache = new Map();
function readAsset(name) {
  let entry = assetCache.get(name);
  if (!entry) {
    entry = readFile(new URL(`./dist/${name}`, import.meta.url)).then(async raw => ({
      raw,
      br: await compressBrotli(raw, {params: {[zlibConstants.BROTLI_PARAM_QUALITY]: 9, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length}}),
      gzip: await compressGzip(raw, {level: 9}),
    }));
    entry.catch(() => assetCache.delete(name));
    assetCache.set(name, entry);
  }
  return entry;
}
function acceptedEncoding(header = '') {
  const accepted = new Set();
  for (const part of String(header).toLowerCase().split(',')) {
    const [token, ...params] = part.trim().split(';');
    const q = params.map(p => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find(Boolean);
    if (token && (q === undefined || Number(q) > 0)) accepted.add(token.trim());
  }
  return accepted.has('br') ? 'br' : accepted.has('gzip') ? 'gzip' : '';
}

async function readJson(req) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new ApiError('请求必须使用 JSON', 415);
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 16384) throw new ApiError('请求内容过大', 413);
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new ApiError('JSON 格式错误'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('请求格式错误');
  return value;
}

export function createApp({upstream = callUpstream, publicOrigin = process.env.PUBLIC_ORIGIN || '', clock = Date.now, trustProxy = process.env.TRUST_LOOPBACK_PROXY === '1', bookLoader = loadBookWords, progressDirectory = process.env.PROGRESS_DIR || './data/progress', progressStore = createProgressStore({directory: progressDirectory, upstream, clock}), backgroundSync = false, dictionaryCall} = {}) {
  const sessions = new Map(); const rates = new Map();
  const cloudReadOnly = progressStore.cloudReadOnly !== false;
  const worker = createSyncWorker({store: progressStore, getSessions: () => sessions.values(), clock, onError: () => console.error('后台同步任务暂时不可用，本地进度保留')});
  function clientIp(req) {
    const peer = req.socket.remoteAddress || 'local';
    const forwarded = req.headers['x-real-ip'];
    return trustProxy && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
  }
  const configuredOrigin = publicOrigin ? new URL(publicOrigin).origin : '';
  if (configuredOrigin && !/^https?:/.test(configuredOrigin)) throw new Error('PUBLIC_ORIGIN must use HTTP(S)');
  function cookie(res, id, age = SESSION_TTL / 1000) {
    res.setHeader('Set-Cookie', `rw_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${configuredOrigin.startsWith('https:') ? '; Secure' : ''}`);
  }
  function clean(now) {
    for (const [id, s] of sessions) if (now - s.lastSeen > (s.user ? SESSION_TTL : 15 * 60000)) sessions.delete(id);
    for (const [key, r] of rates) if (now >= r.until) rates.delete(key);
  }
  function limit(key, count, period) {
    const now = clock(); const current = rates.get(key);
    if (current && now < current.until && current.count >= count) throw new ApiError('操作太频繁，请稍后再试', 429);
    if (!current || now >= current.until) rates.set(key, {count: 1, until: now + period}); else current.count++;
  }
  function session(req, res) {
    const now = clock(); clean(now);
    const id = /(?:^|;\s*)rw_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    let s = sessions.get(id);
    if (s) { s.lastSeen = now; return s; }
    limit(`new-session:${clientIp(req)}`, 120, 15 * 60000);
    if (sessions.size >= 5000) throw new ApiError('服务繁忙，请稍后再试', 503);
    const freshId = randomBytes(32).toString('hex');
    s = {id: freshId, deviceId: randomBytes(16).toString('hex'), user: null, lastSeen: now};
    sessions.set(freshId, s); cookie(res, freshId); return s;
  }
  function rotate(s, res) {
    sessions.delete(s.id); s.id = randomBytes(32).toString('hex');
    sessions.set(s.id, s); cookie(res, s.id);
  }
  function send(res, code, value) { res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(value)); }
  async function rememberBook(s, bookId, bookName, ensureCurrent) {
    if (!s.user?.local) return;
    const name = bookName === undefined ? (s.user.lastBookId === bookId && s.user.lastBookName || bookId) : bookName;
    if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new ApiError('词书名称无效');
    ensureCurrent(); await progressStore.setRecentBook(s.user.id, bookId, name.trim()); ensureCurrent();
    s.user.lastBookId = bookId; s.user.lastBookName = name.trim();
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; media-src 'self' https: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    let expireCurrent;
    try {
      const host = req.headers.host || '';
      if (!configuredOrigin && !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) throw new ApiError('外部访问请配置 PUBLIC_ORIGIN', 403);
      const expected = configuredOrigin || `http://${host}`;
      if (req.headers.origin && req.headers.origin !== expected) throw new ApiError('不允许跨站请求', 403);
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') throw new ApiError('不允许跨站请求', 403);
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError('不支持的请求方法', 405);
        const asset = new RegExp('^/assets/[A-Za-z0-9_-]+[.](js|css)$').exec(url.pathname);
        const entry = staticFiles.get(url.pathname) || (asset ? [url.pathname.slice(1), asset[1] === 'js' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8'] : null);
        if (!entry) throw new ApiError('页面不存在', 404);
        if (asset) {
          let cached;
          try { cached = await readAsset(entry[0]); }
          catch (error) { if (error.code === 'ENOENT') throw new ApiError('页面不存在', 404); throw error; }
          const encoding = acceptedEncoding(req.headers['accept-encoding']);
          const body = encoding ? cached[encoding] : cached.raw;
          res.writeHead(200, {'Content-Type': entry[1], 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding', 'Content-Length': body.length, ...(encoding ? {'Content-Encoding': encoding} : {})});
          res.end(req.method === 'HEAD' ? undefined : body); return;
        }
        let body;
        try { body = await readFile(new URL(`./dist/${entry[0]}`, import.meta.url)); }
        catch (error) { if (error.code === 'ENOENT') throw new ApiError('页面不存在', 404); throw error; }
        res.writeHead(200, {'Content-Type': entry[1]}); res.end(req.method === 'HEAD' ? undefined : body); return;
      }
      const ip = clientIp(req);
      clean(clock());
      limit(`api:${ip}`, 240, 60000);
      const adminPath = url.pathname === '/api/admin/users' || url.pathname.startsWith('/api/admin/users/') || url.pathname === '/api/admin/settings';
      if (!['/api/session', '/api/register', '/api/login', '/api/logout', '/api/account', '/api/local-books', '/api/call', '/api/book-words', '/api/learning', '/api/admin/users', '/api/admin/settings'].includes(url.pathname) && !/^\/api\/admin\/users\/[^/]+$/.test(url.pathname)) throw new ApiError('接口不存在', 404);
      const expectedMethod = url.pathname === '/api/session' || url.pathname === '/api/local-books' || (url.pathname === '/api/admin/users' && req.method === 'GET') || (url.pathname === '/api/admin/settings' && req.method === 'GET') ? 'GET' : url.pathname === '/api/account' || url.pathname.startsWith('/api/admin/users/') ? 'PATCH' : url.pathname === '/api/admin/settings' ? 'PUT' : 'POST';
      if (req.method !== expectedMethod) throw new ApiError('不支持的请求方法', 405);
      const s = session(req, res);
      const requestSessionId = s.id;
      function ensureCurrent() {
        if (sessions.get(requestSessionId) !== s) throw new ApiError('账号状态已改变，请重新操作', 409);
      }
      expireCurrent = () => { ensureCurrent(); s.user = null; rotate(s, res); };
      if (s.user?.local && typeof progressStore.getAccount === 'function') {
        const current = await progressStore.getAccount(s.user.id); ensureCurrent();
        if (!current || current.disabled || current.auth_version !== s.user.authVersion) {
          if (url.pathname === '/api/login') s.user = null;
          else throw new ApiError(!current || current.disabled ? '账号已停用或不存在' : '登录已过期，请重新登录', 401);
        } else s.user = {...s.user, username: current.username, phone: current.phone, role: current.role || 'user', nickname: current.username || current.phone};
      }
      if (url.pathname === '/api/session' && req.method === 'GET') {
        if (s.user?.local) {
          const recent = await progressStore.getRecentBook(s.user.id); ensureCurrent();
          s.user.lastBookId = recent?.id || ''; s.user.lastBookName = recent?.name || '';
        }
        const user = publicUser(s.user?.local ? {...s.user, lastBookId: s.user.lastBookId || '', lastBookName: s.user.lastBookName || ''} : s.user);
        return send(res, 200, {user});
      }
      if (adminPath) {
        if (!s.user?.local || typeof progressStore.getAccount !== 'function') throw new ApiError('需要管理员权限', 403);
        const current = await progressStore.getAccount(s.user.id); ensureCurrent();
        if (!current || current.disabled || current.role !== 'admin') throw new ApiError('需要管理员权限', 403);
        s.user.role = current.role;
        if (url.pathname === '/api/admin/users' && req.method === 'GET') {
          const users = await progressStore.listAccounts(); ensureCurrent();
          return send(res, 200, {users: users.map(user => ({id: String(user.id), username: user.username || null, role: user.role, disabled: user.disabled, createdAt: Number(user.created_at)}))});
        }
        if (url.pathname === '/api/admin/settings' && req.method === 'GET') {
          const registrationOpen = await progressStore.getRegistrationOpen(); ensureCurrent();
          return send(res, 200, {registrationOpen});
        }
      }
      if (url.pathname === '/api/local-books' && req.method === 'GET') {
        if (!s.user?.local) throw new ApiError('请先登录本机账号', 401);
        const books = await progressStore.listCachedBooks(); ensureCurrent();
        return send(res, 200, {books});
      }
      if (url.pathname === '/api/account') {
        if (!s.user?.local) throw new ApiError('请先登录本机账号', 401);
        if (typeof progressStore.updateAccount !== 'function') throw new ApiError('本机账号服务不可用', 503);
        limit(`account-update:${ip}`, 10, 60000); limit(`account-update-user:${s.user.id}`, 5, 60000);
        const body = await readJson(req); ensureCurrent();
        if (Object.keys(body).some(key => !['currentPassword', 'username', 'newPassword'].includes(key))) throw new ApiError('只能修改用户名或密码');
        if (!Object.hasOwn(body, 'currentPassword')) throw new ApiError('请填写当前密码');
        const account = await progressStore.updateAccount(s.user.id, s.user.authVersion, body); ensureCurrent();
        s.user = {...s.user, ...account};
        if (body.newPassword !== undefined) rotate(s, res);
        return send(res, 200, {user: publicUser(s.user)});
      }
      if (!['POST', 'PATCH', 'PUT'].includes(req.method)) throw new ApiError('不支持的请求方法', 405);
      const body = await readJson(req);
      ensureCurrent();
      if (adminPath && url.pathname.startsWith('/api/admin/users/')) {
        const targetId = url.pathname.split('/').at(-1);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId)) throw new ApiError('账号标识无效');
        if (Object.keys(body).length !== 1 || typeof body.disabled !== 'boolean') throw new ApiError('disabled 必须为布尔值');
        const target = await progressStore.getAccount(targetId); ensureCurrent();
        if (!target) throw new ApiError('本机账号不存在', 404);
        if (target.role === 'admin' && body.disabled) throw new ApiError('不能停用管理员账号', 400);
        const user = await progressStore.setAccountDisabled(targetId, body.disabled); ensureCurrent();
        return send(res, 200, {user: {id: String(user.id), username: user.username || null, role: user.role, disabled: user.disabled}});
      }
      if (adminPath && url.pathname === '/api/admin/settings') {
        if (Object.keys(body).length !== 1 || typeof body.registrationOpen !== 'boolean') throw new ApiError('registrationOpen 必须为布尔值');
        const registrationOpen = await progressStore.setRegistrationOpen(body.registrationOpen); ensureCurrent();
        return send(res, 200, {registrationOpen});
      }
      if (body.book_name !== undefined && (typeof body.book_name !== 'string' || !body.book_name.trim() || body.book_name.length > 120)) throw new ApiError('词书名称无效');
      if (['/api/register', '/api/login'].includes(url.pathname)) {
        if (body.mode !== undefined && body.mode !== 'password') throw new ApiError('仅支持本机账号密码登录');
        const mode = typeof body.username === 'string' ? 'username' : 'phone';
        const identity = mode === 'username' ? body.username : body.phone;
        if (mode === 'phone' && (typeof identity !== 'string' || !/^1[0-9]{10}$/.test(identity))) throw new ApiError('请输入有效的 11 位手机号');
        if (typeof body.password !== 'string' || body.password.length < (url.pathname === '/api/register' ? 8 : 1) || body.password.length > 128) throw new ApiError(url.pathname === '/api/register' ? '密码长度须为8到128位' : '账号或密码错误', url.pathname === '/api/login' ? 401 : 400);
        limit(`local-auth:${ip}`, 10, 60000); limit(`local-auth-identity:${url.pathname}:${String(identity).toLowerCase()}`, url.pathname === '/api/register' ? 3 : 10, url.pathname === '/api/register' ? 3600000 : 60000);
        const authenticate = url.pathname === '/api/register' ? progressStore.registerAccount : progressStore.authenticateAccount;
        if (typeof authenticate !== 'function') throw new ApiError('本机账号服务不可用', 503);
        const account = await authenticate(identity, body.password, mode); ensureCurrent();
        s.user = {...account, local: true, nickname: account.nickname || account.username || account.phone, lastBookId: account.lastBookId || '', lastBookName: account.lastBookName || account.lastBookId || ''};
        s.syncPaused = true; s.localBooks = new Set(); rotate(s, res);
        const user = publicUser(s.user);
        return send(res, 200, {user});
      }
      if (url.pathname === '/api/logout') {
        sessions.delete(requestSessionId);
        // Leave the now-invalid cookie alone: a delayed logout must not clear a newer login's cookie.
        res.removeHeader('Set-Cookie');
        return send(res, 200, {user: null});
      }
      if (url.pathname === '/api/call') {
        if (typeof body.name !== 'string') throw new ApiError('缺少接口名称');
        const params = validateParams(body.name, body.params);
        if (['myBooks', 'homeBooks', 'userInfo', 'addUserBook', 'delUserBook', 'setBookStatus', 'userBookData', 'getBookCloudData', 'bookFileUrl'].includes(body.name) && !s.user) throw new ApiError('请先登录本机账号', 401);
        if (s.user?.local) {
          if (body.name === 'userInfo') return send(res, 200, {status: 200, data: publicUser(s.user)});
          if (['myBooks', 'homeBooks'].includes(body.name)) {
            const books = await progressStore.listCachedBooks(); ensureCurrent();
            return send(res, 200, {status: 200, data: books.map(book => ({...book, word_count: book.wordCount, local: true}))});
          }
          if (['addUserBook', 'delUserBook', 'setBookStatus', 'userBookData', 'getBookCloudData', 'bookFileUrl'].includes(body.name)) throw new ApiError('本机账号不使用原服务书架或云进度', 400);
        }
        if (dictionaryCall && (params.book_id || params.bookId) && ['wordDetails', 'sentences', 'sentenceCount'].includes(body.name)) {
          if (!s.user) throw new ApiError('请先登录本机账号', 401);
          await bookLoader(String(params.book_id || params.bookId), {...s}, upstream); ensureCurrent();
        }
        const auth = s.user?.local ? {...s, user: null} : {...s};
        const result = await (dictionaryCall ? dictionaryCall(body.name, params, auth) : upstream(routes[body.name][0], params, auth));
        ensureCurrent();
        if (s.user?.local && Number(result.status) === 1001) throw new ApiError('该内容未在本机缓存，匿名词典服务暂不可用', 502);
        if (Number(result.status) === 1001) { s.user = null; rotate(s, res); return send(res, 401, {status: 1001, msg: result.msg || '登录已过期，请重新登录'}); }
        if (body.name === 'userInfo' && result.data) result.data = publicUser(result.data);
        return send(res, 200, result);
      }
      if (url.pathname === '/api/book-words') {
        if (!s.user) throw new ApiError('请先登录本机账号', 401);
        if (typeof body.book_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(body.book_id)) throw new ApiError('请选择有效词书');
        const words = await bookLoader(body.book_id, {...s}, upstream);
        ensureCurrent();
        await rememberBook(s, body.book_id, body.book_name, ensureCurrent);
        return send(res, 200, {words, bookId: body.book_id, bookName: s.user?.lastBookName || body.book_name || body.book_id});
      }
      if (url.pathname === '/api/learning') {
        if (!s.user) throw new ApiError('请先登录本机账号', 401);
        const bookId = body.book_id;
        if (typeof bookId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(bookId)) throw new ApiError('请选择有效词书');
        if (!['state', 'next', 'answer', 'plan', 'sync', 'review-cards', 'review-answer'].includes(body.action)) throw new ApiError('未知学习操作');
        const auth = {...s}; const userId = auth.user.id;
        const words = await bookLoader(bookId, auth, upstream); ensureCurrent();
        if (!auth.user.local && cloudReadOnly && ['state', 'review-cards'].includes(body.action)) {
          s.localBooks ||= new Set();
          if (!s.localBooks.has(bookId)) {
            try { await progressStore.synchronize(auth, bookId, {assertCurrent: ensureCurrent}); }
            catch { /* A cloud read failure must not block learning from local records. */ }
            ensureCurrent(); s.localBooks.add(bookId);
          }
        }
        if (body.action === 'sync') {
          if (auth.user.local) throw new ApiError('本机账号进度已保存在本机数据库，无需原服务同步');
          try {
            await progressStore.synchronize(auth, bookId, {resolve: body.resolve || '', revision: body.revision, assertCurrent: ensureCurrent});
            s.syncPaused = false;
          } catch (error) {
            if (error.status === 401 && s.id === requestSessionId && s.user === auth.user) s.syncPaused = true;
            if (error.syncConflict) { ensureCurrent(); return send(res, 409, {conflict: true, msg: error.message}); }
            throw error;
          }
        }
        const result = await progressStore.withLock(userId, bookId, async () => {
          ensureCurrent();
          let record = await progressStore.load(userId, bookId); ensureCurrent();
          const now = clock();
          if (body.action !== 'sync') {
            if (!['state', 'review-cards'].includes(body.action) && body.revision !== record.revision) throw new ApiError('学习状态已更新，请刷新后继续', 409);
            const snapshot = record.snapshot;
            try {
            if (body.action === 'next') nextTask(snapshot, words, body.mode, now);
            else if (body.action === 'answer') {
              const current = snapshot.BatchTable[0]; if (!current) throw new ApiError('当前没有待完成的练习', 409);
              if (body.wordId !== current.wordId || body.type !== current.type) throw new ApiError('学习任务已改变，请刷新后继续', 409);
              let known;
              if (current.type === 'RECOLLECT' || current.type === 'SUMMARY') known = body.known;
              else if (current.type === 'SPELL') known = typeof body.answerText === 'string' && body.answerText.trim().toLocaleLowerCase() === words.find(word => word.word_id === current.wordId)?.word?.toLocaleLowerCase();
              else known = typeof body.selectedWordId === 'string' && body.selectedWordId === current.wordId;
              if (typeof known !== 'boolean') throw new ApiError('答案格式无效');
              answerTask(snapshot, words, {wordId: current.wordId, type: current.type, known}, now);
            } else if (body.action === 'plan') {
              if (!Number.isSafeInteger(body.dailyNum) || body.dailyNum < 1 || body.dailyNum > 200) throw new ApiError('每日新学量须为1–200的整数');
              updatePlan(snapshot, body.dailyNum);
            }
            else if (body.action === 'review-answer') answerReviewCard(snapshot, words, {wordId: body.wordId, known: body.known}, now);
            else if (!['state', 'review-cards'].includes(body.action)) throw new ApiError('未知学习操作');
            } catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(error.message, /过期|已改变|请先完成|队列中/.test(error.message) ? 409 : 400); }
            ensureCurrent();
            if (!['state', 'review-cards'].includes(body.action)) {
              record = await progressStore.save(userId, bookId, {...record, dirty: !auth.user.local, revision: record.revision + 1});
              if (!auth.user.local && !cloudReadOnly) {
                const previous = await progressStore.syncStatus(userId, bookId);
                if (!['conflict', 'auth_required', 'permission_required'].includes(previous?.state)) await progressStore.setSyncStatus(userId, bookId, {...previous, state: 'pending', message: '', retryAt: previous?.retryAt || clock() + 300000});
              }
            }
          }
          ensureCurrent();
          const learning = getLearningState(record.snapshot, words, now);
          if (learning.current?.word && ['SELECT_CHINESE', 'SELECT_WORD', 'VOICE'].includes(learning.current.type)) {
            const target = learning.current.word;
            const label = word => String((learning.current.type === 'SELECT_CHINESE' ? word.full_meaning : word.word) ?? '').trim().toLowerCase();
            const used = new Set(['', label(target)]);
            const ids = new Set([target.word_id]);
            const options = [target];
            const candidates = words.slice();
            while (options.length < 4 && candidates.length) {
              const i = randomInt(candidates.length);
              const word = candidates[i];
              candidates[i] = candidates.at(-1);
              candidates.pop();
              const key = label(word);
              if (ids.has(word.word_id) || used.has(key)) continue;
              ids.add(word.word_id); used.add(key); options.push(word);
            }
            learning.choices = options.map(word => ({wordId: word.word_id, word: word.word, meaning: word.full_meaning}));
            for (let i = learning.choices.length - 1; i > 0; i--) { const j = randomInt(i + 1); [learning.choices[i], learning.choices[j]] = [learning.choices[j], learning.choices[i]]; }
          }
          const canReview = !learning.current;
          return {learning, ...(body.action === 'review-cards' ? {reviewCards: canReview ? dueReviewCards(record.snapshot, words, now) : [], canReview} : {}), revision: record.revision, dirty: record.dirty, lastAck: record.lastAck, sync: cloudReadOnly ? null : await progressStore.syncStatus(userId, bookId), storage: progressStore.backend, cloudReadOnly, backgroundSync: backgroundSync && !cloudReadOnly};
        });
        ensureCurrent(); await rememberBook(s, bookId, body.book_name, ensureCurrent);
        return send(res, 200, {...result, bookId, bookName: s.user?.lastBookName || body.book_name || bookId});
      }
      throw new ApiError('接口不存在', 404);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && !['/api/register', '/api/login'].includes(new URL(req.url, 'http://localhost').pathname)) { try { expireCurrent?.(); } catch (changed) { error = changed; } }
      if (!res.headersSent) send(res, error instanceof ApiError ? error.status : 500, {msg: error instanceof ApiError ? error.message : '服务暂时不可用，请稍后再试'});
      else res.end();
    }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  server.syncWorker = worker;
  if (backgroundSync && !cloudReadOnly) server.once('listening', () => worker.start());
  server.once('close', () => { void worker.stop(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210); const host = process.env.HOST || '127.0.0.1';
  if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) throw new Error('生产环境必须配置DATABASE_URL，不能回退文件存储');
  const {createPostgresStorage} = await import('./postgres.mjs');
  const storage = process.env.DATABASE_URL ? await createPostgresStorage({}) : null;
  if (storage) { const result = await storage.importLegacy(process.env.PROGRESS_DIR || './data/progress'); console.log(`PG进度迁移完成：${result.records}份进度，${result.backups}份备份`); }
  const progressStore = createProgressStore({storage, directory: process.env.PROGRESS_DIR, upstream: callUpstream, cloudReadOnly: true});
  const app = createApp({progressStore, backgroundSync: false, bookLoader: storage ? createBookLoader({storage}) : loadBookWords, dictionaryCall: storage ? createDictionaryCache({storage, upstream: callUpstream}) : undefined});
  app.listen(port, host, () => console.log(`词根单词网页版：http://${host}:${port}`));
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return; stopping = true;
    await new Promise(done => app.close(done));
    await app.syncWorker.stop();
    await storage?.close();
  };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
}
