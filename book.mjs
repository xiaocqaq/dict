import {createDecipheriv, createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ApiError} from './api.mjs';

const key = Buffer.from('e2449d624676514953c9d6cebe0e9e0c');
const iv = Buffer.from('e2449d6246765149');
const books = new Map();

export async function loadBookWords(bookId, session, upstream, fetcher = fetch) {
  const result = await upstream('/app/book/getFileUrl', {book_id: bookId}, session);
  const info = result?.data;
  if (Number(result?.status) !== 200 || !info || typeof info.url !== 'string' || typeof info.md5 !== 'string') throw new ApiError(result?.msg || '原服务没有授权下载这本词书', Number(result?.status) === 1001 ? 401 : 403);
  if (!/^[a-f0-9]{32}$/i.test(info.md5)) throw new ApiError('词书校验码无效', 502);
  const cacheKey = `${bookId}:${info.md5.toLowerCase()}`;
  if (books.has(cacheKey)) return books.get(cacheKey);
  let url;
  try { url = new URL(info.url); } catch { throw new ApiError('原服务返回了无效词书地址', 502); }
  if (url.protocol !== 'https:' || url.hostname !== 'static.cigendanci.cn' || !url.pathname.startsWith('/wordbooks/')) throw new ApiError('原服务返回了不安全的词书地址', 502);
  try {
    const response = await fetcher(url, {redirect: 'error', signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw new ApiError('词书下载失败，请稍后重试', 502);
    const chunks = []; let size = 0;
    if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) { await response.body?.cancel(); throw new ApiError('词书文件过大', 502); }
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 20 * 1024 * 1024) throw new ApiError('词书文件过大', 502);
      chunks.push(Buffer.from(chunk));
    }
    const encrypted = Buffer.concat(chunks);
    if (!encrypted.length || encrypted.length > 20 * 1024 * 1024) throw new ApiError('词书文件大小异常', 502);
    if (createHash('md5').update(encrypted).digest('hex').toLowerCase() !== info.md5.toLowerCase()) throw new ApiError('词书校验失败，请重试', 502);
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    const clear = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const dir = await mkdtemp(join(tmpdir(), 'rootwords-book-'));
    let db;
    try {
      const path = join(dir, 'book.db'); await writeFile(path, clear, {mode: 0o600});
      db = new DatabaseSync(path, {readOnly: true});
      const columns = new Set(db.prepare('pragma table_info(word)').all().map(row => row.name));
      if (!columns.has('word_id') || !columns.has('word')) throw new Error('invalid word table');
      const words = db.prepare('select word_id, word, soundmark, full_meaning, classification_1, classification_2, etymology, etymology_trans, rootvariant, key_meaning from word order by rowid').all();
      if (!words.length || words.length > 100000) throw new Error('invalid word count');
      while (books.size >= 4) books.delete(books.keys().next().value);
      books.set(cacheKey, words); return words;
    } catch (error) { if (error instanceof ApiError) throw error; throw new ApiError('词书数据库无法读取', 502); }
    finally { db?.close(); await rm(dir, {recursive: true, force: true}); }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(error.name === 'TimeoutError' ? '词书下载超时，请稍后重试' : '无法下载或解密词书', 502);
  }
}
