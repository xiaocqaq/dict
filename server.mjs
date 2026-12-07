import http from 'node:http';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ApiError, routes, callUpstream, validateParams, publicUser } from './api.mjs';

const SESSION_TTL = 12 * 60 * 60 * 1000;
const staticFiles = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/index.html', ['index.html', 'text/html; charset=utf-8']], ['/styles.css', ['styles.css', 'text/css; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']]]);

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

export function createApp({upstream = callUpstream, publicOrigin = process.env.PUBLIC_ORIGIN || '', clock = Date.now, trustProxy = process.env.TRUST_LOOPBACK_PROXY === '1'} = {}) {
  const sessions = new Map(); const rates = new Map();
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
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; media-src 'self' https:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const host = req.headers.host || '';
      if (!configuredOrigin && !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) throw new ApiError('外部访问请配置 PUBLIC_ORIGIN', 403);
      const expected = configuredOrigin || `http://${host}`;
      if (req.headers.origin && req.headers.origin !== expected) throw new ApiError('不允许跨站请求', 403);
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') throw new ApiError('不允许跨站请求', 403);
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError('不支持的请求方法', 405);
        const entry = staticFiles.get(url.pathname);
        if (!entry) throw new ApiError('页面不存在', 404);
        const body = await readFile(new URL(`./public/${entry[0]}`, import.meta.url));
        res.writeHead(200, {'Content-Type': entry[1]}); res.end(req.method === 'HEAD' ? undefined : body); return;
      }
      const ip = clientIp(req);
      clean(clock());
      limit(`api:${ip}`, 240, 60000);
      if (!['/api/session', '/api/login', '/api/sms', '/api/logout', '/api/call'].includes(url.pathname)) throw new ApiError('接口不存在', 404);
      if (req.method !== (url.pathname === '/api/session' ? 'GET' : 'POST')) throw new ApiError('不支持的请求方法', 405);
      const s = session(req, res);
      const requestSessionId = s.id;
      function ensureCurrent() {
        if (sessions.get(requestSessionId) !== s) throw new ApiError('账号状态已改变，请重新操作', 409);
      }
      if (url.pathname === '/api/session' && req.method === 'GET') return send(res, 200, {user: publicUser(s.user)});
      if (req.method !== 'POST') throw new ApiError('不支持的请求方法', 405);
      const body = await readJson(req);
      ensureCurrent();
      if (url.pathname === '/api/login') {
        if (!['password', 'code'].includes(body.mode)) throw new ApiError('请选择登录方式');
        if (typeof body.phone !== 'string' || !/^1[0-9]{10}$/.test(body.phone)) throw new ApiError('请输入有效的 11 位手机号');
        if (body.mode === 'password' && (typeof body.password !== 'string' || !body.password.length || body.password.length > 128)) throw new ApiError('请输入密码（最多 128 位）');
        if (body.mode === 'code' && (typeof body.code !== 'string' || !/^[0-9]{4,8}$/.test(body.code))) throw new ApiError('请输入有效验证码');
        limit(`login:${ip}`, 10, 60000);
        const isPassword = body.mode === 'password';
        const result = await upstream(isPassword ? '/app/login/login' : '/app/login/codeLogin', isPassword ? {userphone: body.phone, password: body.password} : {phone: body.phone, code: body.code}, {...s, user: null});
        ensureCurrent();
        if (Number(result.status) !== 200) return send(res, 400, {msg: result.msg || '登录失败', status: result.status});
        const user = result.data;
        if (!user || !user.id || typeof user.token !== 'string' || !user.token) throw new ApiError('原服务未返回有效的登录凭据', 502);
        s.user = user; rotate(s, res);
        return send(res, 200, {user: publicUser(user)});
      }
      if (url.pathname === '/api/sms') {
        if (typeof body.phone !== 'string' || !/^1[0-9]{10}$/.test(body.phone)) throw new ApiError('请输入有效的 11 位手机号');
        limit(`sms-phone:${body.phone}`, 1, 60000); limit(`sms-ip:${ip}`, 5, 3600000);
        // CodeLoginActivity.sendSMS uses h2/j.a(phone, 'login'), not legacy h2/e.l.
        const result = await upstream('/app/sms/send', {phone: body.phone, action: 'login'}, {...s, user: null});
        return send(res, Number(result.status) === 200 ? 200 : 400, result);
      }
      if (url.pathname === '/api/logout') {
        let warning = '';
        const former = {...s};
        sessions.delete(requestSessionId);
        // Leave the now-invalid cookie alone: a delayed logout must not clear a newer login's cookie.
        res.removeHeader('Set-Cookie');
        try { if (former.user) { const result = await upstream('/app/login/logout', {}, former); if (Number(result.status) !== 200) warning = '本地已退出，原服务注销未确认'; } }
        catch { warning = '本地已退出，原服务暂时无法注销'; }
        return send(res, 200, {user: null, ...(warning ? {msg: warning} : {})});
      }
      if (url.pathname === '/api/call') {
        if (typeof body.name !== 'string') throw new ApiError('缺少接口名称');
        const params = validateParams(body.name, body.params);
        if (['myBooks', 'homeBooks', 'userInfo'].includes(body.name) && !s.user) throw new ApiError('请先登录原账号', 401);
        const result = await upstream(routes[body.name][0], params, {...s});
        ensureCurrent();
        if (Number(result.status) === 1001) { s.user = null; rotate(s, res); return send(res, 401, {status: 1001, msg: result.msg || '登录已过期，请重新登录'}); }
        if (body.name === 'userInfo' && result.data) result.data = publicUser(result.data);
        return send(res, 200, result);
      }
      throw new ApiError('接口不存在', 404);
    } catch (error) {
      if (!res.headersSent) send(res, error instanceof ApiError ? error.status : 500, {msg: error instanceof ApiError ? error.message : '服务暂时不可用，请稍后再试'});
      else res.end();
    }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210); const host = process.env.HOST || '127.0.0.1';
  createApp().listen(port, host, () => console.log(`词根单词网页版：http://${host}:${port}`));
}
