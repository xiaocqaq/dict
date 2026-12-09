import { createDecipheriv } from 'node:crypto';

export const API_ORIGIN = 'https://cigendanci.cn';
export const routes = {
  searchWord: ['/app/search/word', ['key', 'page', 'size']],
  searchRoot: ['/app/search/derivedWordRoot', ['key', 'page', 'size']],
  searchPie: ['/app/search/pie', ['key', 'page', 'size']],
  wordDetails: ['/app/words/detailsData', ['word', 'book_id']],
  wordRoots: ['/app/words/wordRoots', ['word']],
  wordStructure: ['/app/word_details/structure', ['word']],
  sentences: ['/app/sentences/search', ['key', 'type', 'bookId', 'page', 'pageSize']],
  sentenceCount: ['/app/sentences/count', ['bookId', 'key']],
  primaryCategories: ['/app/book/primaryCategory', []],
  secondaryCategories: ['/app/book/secondaryCategory', ['id']],
  books: ['/app/book/list', ['category_id', 'page', 'size']],
  myBooks: ['/app/bookShelf/userBooks', ['type', 'page', 'size']],
  homeBooks: ['/app/bookShelf/userHomePageBooks', []],
  setBookStatus: ['/app/bookShelf/setBookStatus', ['book_id', 'status']],
  addUserBook: ['/app/bookShelf/addUserBook', ['book_id']],
  delUserBook: ['/app/bookShelf/delUserBook', ['book_id']],
  userBookData: ['/app/bookShelf/userBookData', ['book_id']],
  getBookCloudData: ['/app/bookShelf/getBookCloudData', ['book_id']],
  bookFileUrl: ['/app/book/getFileUrl', ['book_id']],
  bookInfo: ['/app/book/info', ['id']],
  userInfo: ['/app/user/userInfo', []],
  tree: ['/app/tree?mode=list', ['target', 'type']],
  treeClassification: ['/app/tree/classification2?mode=list', ['target', 'type', 'classification1']],
  treePie: ['/app/tree/pie?mode=list', ['target', 'type', 'classification1', 'classification2']],
  treeRoots: ['/app/tree/derivedWordRoot?mode=list', ['target', 'type', 'pie_etymology', 'classification_1', 'classification_2']],
  treeWords: ['/app/tree/word?mode=list', ['target', 'pie_etymology', 'derived_word_root', 'size', 'page', 'offset']],
  rootList: ['/app/tree/derivedWordRootList?mode=list', ['from', 'target', 'pie_etymology', 'word']],
  voice: ['/voice/dict_voice', ['word', 'type']],
};

export class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function decodeResponse(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ApiError('原服务返回了无法识别的数据', 502);
  if (Object.hasOwn(payload, 'encrypted')) {
    if (typeof payload.data !== 'string') throw new ApiError('原服务加密数据格式错误', 502);
    // APK k2/b: the key is UTF-8 text, not hex bytes.
    const decipher = createDecipheriv('aes-256-cbc', Buffer.from('d89eb2a8d78e5f6ad7e21cc90c04e4f8'), Buffer.from('d89eb2a8d78e5f6a'));
    const clear = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]);
    return JSON.parse(clear.toString('utf8'));
  }
  return payload;
}

export function buildRequest(path, params, session, now = Date.now()) {
  const token = session?.user?.token || '';
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) body.set(key, String(value));
  body.set('timestamp', String(now));
  body.set('uid', String(session?.user?.id || '0'));
  body.set('token', token);
  return {url: new URL(path, API_ORIGIN), options: {
    method: 'POST', redirect: 'error',
    headers: {
      'content-type': 'application/x-www-form-urlencoded', accept: 'application/json',
      'version-code': '2025090313', 'version-name': '3.0.4', platform: 'android',
      'device-id': session.deviceId, 'device-name': 'RootWords-Web',
      'device-brand': 'Web', 'device-sys-version': 'Web', 'rom-version': 'Web', 'rom-type': 'Web', token,
    }, body: body.toString(),
  }};
}

export async function callUpstream(path, params, session, fetcher = fetch) {
  const {url, options} = buildRequest(path, params, session);
  try {
    const response = await fetcher(url, {...options, signal: AbortSignal.timeout(20000)});
    if (!response.ok) throw new ApiError(`原服务请求失败（HTTP ${response.status}）`, 502);
    const reader = response.body.getReader(); const chunks = []; let length = 0;
    for (;;) {
      const {value, done} = await reader.read(); if (done) break;
      length += value.length;
      if (length > 8 * 1024 * 1024) { await reader.cancel(); throw new ApiError('原服务返回的数据过大', 502); }
      chunks.push(Buffer.from(value));
    }
    return decodeResponse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(error.name === 'TimeoutError' ? '原服务响应超时，请稍后重试' : '无法读取原服务，请检查网络后重试', 502);
  }
}

export function validateParams(name, params = {}) {
  if (!Object.hasOwn(routes, name)) throw new ApiError('不支持的接口', 404);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new ApiError('参数格式错误');
  if (['addUserBook', 'delUserBook', 'setBookStatus', 'userBookData', 'getBookCloudData', 'bookFileUrl'].includes(name)) {
    if (!['string', 'number'].includes(typeof params.book_id) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(String(params.book_id)) || ['0', 'NaN', 'Infinity'].includes(String(params.book_id))) throw new ApiError('请选择有效词书');
  }
  if (name === 'setBookStatus' && ![0, 1, '0', '1'].includes(params.status)) throw new ApiError('书架状态必须为上架或下架');
  const allowed = routes[name][1]; const result = {};
  for (const [key, value] of Object.entries(params)) {
    if (!allowed.includes(key)) throw new ApiError(`不支持的参数：${key}`);
    if (!['string', 'number'].includes(typeof value) || String(value).length > 1000) throw new ApiError('参数内容不合法');
    if (['page', 'size', 'pageSize', 'offset'].includes(key)) {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < (key === 'page' ? -1 : 0) || n > (['size', 'pageSize'].includes(key) ? 100 : 100000)) throw new ApiError('分页参数超出范围');
    }
    result[key] = value;
  }
  return result;
}

export function publicUser(user) {
  if (!user) return null;
  if (user.local === true) {
    const phoneMasked = typeof user.phone === 'string' && /^1[0-9]{10}$/.test(user.phone) ? `${user.phone.slice(0, 3)}****${user.phone.slice(-4)}` : '';
    return {id: String(user.id), nickname: user.username || (user.nickname !== user.phone && user.nickname) || '本机用户', username: user.username || null, phoneMasked, role: user.role || 'user', local: true, lastBookId: user.lastBookId || "", lastBookName: user.lastBookName || user.lastBookId || ""};
  }
  const fields = {id:'id', displayId:'display_id', nickname:'nickname', userPhone:'phone', memberLevel:'member_level', membershipStatus:'status_text', vipExpiredTime:'vip_expired_time'};
  return Object.fromEntries(Object.entries(fields).filter(([key, wire]) => Object.hasOwn(user, wire) || Object.hasOwn(user, key)).map(([key, wire]) => [key, user[wire] ?? user[key]]));
}
