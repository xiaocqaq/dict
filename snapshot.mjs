import { crc32, inflateRawSync } from 'node:zlib';

const MAX_UNCOMPRESSED = 20 * 1024 * 1024;
const FILES = [
  'config.json', 'BookAlgorithmTable.json', 'LearningDataTable.json', 'BatchTable.json',
  'SummaryTable.json', 'TodayTaskTable.json', 'CleanUpRecordTable.json',
  'learned_words.json', 'collect_words.json', 'simple_words.json',
];
const LEARNING_FIELDS = [
  'wordId', 'list', 'reviewTimes', 'learnDate', 'learnWrong',
  ...Array.from({length: 5}, (_, i) => [`reviewDate${i + 1}`, `reviewWrong${i + 1}`]).flat(),
];
const ALGORITHM_FIELDS = [
  'ReviewTimes', ...Array.from({length: 5}, (_, i) => `intervalBeforeReview_${i + 1}`),
  ...['isRecollect', 'isSpell', 'isSelectChinese', 'isSelectWord', 'isSelectByVoice']
    .flatMap(name => [`${name}InLearn`, `${name}InReview`]),
];
const LEARNING_KEYS = new Set(LEARNING_FIELDS);
const NULLABLE_DATES = LEARNING_FIELDS.filter(key => key === 'learnDate' || key.startsWith('reviewDate'));
const REQUIRED_LEARNING = LEARNING_FIELDS.filter(key => !NULLABLE_DATES.includes(key));
const REVIEW_WRONG = LEARNING_FIELDS.filter(key => key.startsWith('reviewWrong'));
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

function fail(message) { throw new Error(`Invalid snapshot: ${message}`); }
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  return value;
}
function exactKeys(value, keys, label) {
  object(value, label);
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail(`${label} fields are invalid`);
}
function integer(value) { return Number.isSafeInteger(value); }
// fill=true writes null into omitted nullable dates (Gson omits nulls); fill=false checks without mutating.
function validate(snapshot, fill = true) {
  object(snapshot, 'root');
  if (Object.keys(snapshot).length !== FILES.length) fail('root files are invalid');
  const expected = FILES.map(file => file.slice(0, -5));
  if (expected.some(key => !Object.hasOwn(snapshot, key))) fail('required file is missing');
  const {config, BookAlgorithmTable: algorithm, LearningDataTable: learning, BatchTable: batch,
    SummaryTable: summary, TodayTaskTable: today, CleanUpRecordTable: cleanup,
    learned_words: learned, collect_words: collected, simple_words: simple} = snapshot;
  exactKeys(config, ['version', 'book_id', 'daily_num'], 'config');
  if (config.version !== 1 || typeof config.book_id !== 'string' || !config.book_id || !integer(config.daily_num)) fail('config values are invalid');
  exactKeys(algorithm, ALGORITHM_FIELDS, 'BookAlgorithmTable');
  if (!integer(algorithm.ReviewTimes) || ALGORITHM_FIELDS.slice(1, 6).some(key => !integer(algorithm[key])) ||
      ALGORITHM_FIELDS.slice(6).some(key => typeof algorithm[key] !== 'boolean')) fail('algorithm values are invalid');
  if (!Array.isArray(learning) || !Array.isArray(batch) || !Array.isArray(summary) || !Array.isArray(today) || !Array.isArray(cleanup)) fail('table must be an array');
  for (const row of learning) {
    object(row, 'LearningDataTable row');
    if (fill) for (const key of NULLABLE_DATES) if (!Object.hasOwn(row, key)) row[key] = null;
    if (Object.keys(row).some(key => !LEARNING_KEYS.has(key)) || REQUIRED_LEARNING.some(key => !Object.hasOwn(row, key))) fail('LearningDataTable row fields are invalid');
    if (typeof row.wordId !== 'string' || !integer(row.list) || !integer(row.reviewTimes) || !integer(row.learnWrong) ||
        REVIEW_WRONG.some(key => !integer(row[key]))) fail('learning row values are invalid');
    for (const key of NULLABLE_DATES) {
      if (row[key] !== undefined && row[key] !== null && typeof row[key] !== 'string') fail(`learning ${key} must be a string or null`);
    }
  }
  for (const row of batch) { exactKeys(row, ['wordId', 'type'], 'BatchTable row'); if (typeof row.wordId !== 'string' || typeof row.type !== 'string') fail('batch row values are invalid'); }
  for (const [rows, label] of [[summary, 'SummaryTable'], [today, 'TodayTaskTable']]) {
    for (const row of rows) { exactKeys(row, ['wordId'], `${label} row`); if (typeof row.wordId !== 'string') fail(`${label} wordId is invalid`); }
  }
  for (const row of cleanup) { exactKeys(row, ['date', 'stage'], 'CleanUpRecordTable row'); if ((row.date !== null && typeof row.date !== 'string') || typeof row.stage !== 'string') fail('cleanup row values are invalid'); }
  for (const words of [learned, collected, simple]) if (!Array.isArray(words) || words.some(word => typeof word !== 'string')) fail('word list is invalid');
  return snapshot;
}

export function emptySnapshot(bookId, dailyNum = 10) {
  const algorithm = {ReviewTimes: 4};
  for (let i = 1; i <= 5; i++) algorithm[`intervalBeforeReview_${i}`] = i;
  for (const name of ['isRecollect', 'isSpell', 'isSelectChinese', 'isSelectWord', 'isSelectByVoice']) {
    // Initial values are not fully established; default only recollection on.
    algorithm[`${name}InLearn`] = name === 'isRecollect';
    algorithm[`${name}InReview`] = name === 'isRecollect';
  }
  return {config: {version: 1, book_id: bookId, daily_num: dailyNum}, BookAlgorithmTable: algorithm,
    LearningDataTable: [], BatchTable: [], SummaryTable: [], TodayTaskTable: [], CleanUpRecordTable: [],
    learned_words: [], collect_words: [], simple_words: []};
}

// Same checks as encodeSnapshot (including the 20 MiB limit) without building the ZIP.
export function validateSnapshot(snapshot, {fill = true} = {}) {
  validate(snapshot, fill);
  let total = 0;
  for (const filename of FILES) {
    total += Buffer.byteLength(JSON.stringify(snapshot[filename.slice(0, -5)]));
    if (total > MAX_UNCOMPRESSED) fail('uncompressed data exceeds 20 MiB');
  }
  return snapshot;
}

export function encodeSnapshot(snapshot) {
  validate(snapshot);
  const local = []; const central = []; let offset = 0; let total = 0;
  for (const filename of FILES) {
    const name = encoder.encode(filename); const body = encoder.encode(JSON.stringify(snapshot[filename.slice(0, -5)]));
    total += body.length; if (total > MAX_UNCOMPRESSED) fail('uncompressed data exceeds 20 MiB');
    const crc = crc32(body);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(0, 8); header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18); header.writeUInt32LE(body.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, body);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8); entry.writeUInt16LE(0, 10); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(body.length, 24); entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42); central.push(entry, name); offset += header.length + name.length + body.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(FILES.length, 8); end.writeUInt16LE(FILES.length, 10); end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16); return Buffer.concat([...local, directory, end]);
}

export function decodeSnapshot(input, expectedBookId) {
  if (!Buffer.isBuffer(input)) fail('input must be a Buffer');
  const eocdMin = Math.max(0, input.length - 65557); let eocd = -1;
  for (let i = input.length - 22; i >= eocdMin; i--) if (input.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0 || eocd + 22 + input.readUInt16LE(eocd + 20) !== input.length) fail('ZIP end record is missing');
  const disk = input.readUInt16LE(eocd + 4); const dirDisk = input.readUInt16LE(eocd + 6);
  const count = input.readUInt16LE(eocd + 10); const dirSize = input.readUInt32LE(eocd + 12); const dirOffset = input.readUInt32LE(eocd + 16);
  if (disk || dirDisk || count !== input.readUInt16LE(eocd + 8) || count > 100 || dirOffset + dirSize !== eocd) fail('unsupported ZIP directory');
  const entries = new Map(); let cursor = dirOffset; let total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || input.readUInt32LE(cursor) !== 0x02014b50) fail('invalid central directory');
    const flags = input.readUInt16LE(cursor + 8); const method = input.readUInt16LE(cursor + 10);
    const crc = input.readUInt32LE(cursor + 16); const compressedSize = input.readUInt32LE(cursor + 20);
    const size = input.readUInt32LE(cursor + 24); const nameLength = input.readUInt16LE(cursor + 28);
    const extraLength = input.readUInt16LE(cursor + 30); const commentLength = input.readUInt16LE(cursor + 32);
    const localOffset = input.readUInt32LE(cursor + 42); const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > eocd || flags & 1 || ![0, 8].includes(method) || size > MAX_UNCOMPRESSED) fail('unsupported ZIP entry');
    let name; try { name = decoder.decode(input.subarray(cursor + 46, cursor + 46 + nameLength)); } catch { fail('entry name is not UTF-8'); }
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(part => part === '..' || part === '.')) fail('unsafe ZIP entry path');
    if (entries.has(name)) fail('duplicate ZIP entry');
    total += size; if (total > MAX_UNCOMPRESSED) fail('uncompressed data exceeds 20 MiB');
    if (localOffset + 30 > dirOffset || input.readUInt32LE(localOffset) !== 0x04034b50) fail('invalid local file header');
    const localFlags = input.readUInt16LE(localOffset + 6); const localMethod = input.readUInt16LE(localOffset + 8);
    const localCrc = input.readUInt32LE(localOffset + 14); const localCompressedSize = input.readUInt32LE(localOffset + 18);
    const localSize = input.readUInt32LE(localOffset + 22); const localNameLength = input.readUInt16LE(localOffset + 26);
    const localExtraLength = input.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength; const dataEnd = dataOffset + compressedSize;
    if (localFlags !== flags || localMethod !== method || dataEnd > dirOffset || (!(flags & 8) &&
        (localCrc !== crc || localCompressedSize !== compressedSize || localSize !== size)) ||
        decoder.decode(input.subarray(localOffset + 30, localOffset + 30 + localNameLength)) !== name) fail('local and central headers differ');
    let body;
    try { body = method === 0 ? input.subarray(dataOffset, dataEnd) : inflateRawSync(input.subarray(dataOffset, dataEnd), {maxOutputLength: MAX_UNCOMPRESSED}); }
    catch { fail('ZIP entry cannot be decompressed'); }
    if (body.length !== size || crc32(body) !== crc) fail('ZIP entry size or CRC mismatch');
    entries.set(name, body); cursor = next;
  }
  if (cursor !== eocd || entries.size !== FILES.length || FILES.some(file => !entries.has(file)) || [...entries.keys()].some(name => !FILES.includes(name))) fail('ZIP entries do not match snapshot format');
  const snapshot = {};
  for (const filename of FILES) {
    let text; try { text = decoder.decode(entries.get(filename)); snapshot[filename.slice(0, -5)] = JSON.parse(text); }
    catch { fail(`${filename} is not valid UTF-8 JSON`); }
  }
  validate(snapshot);
  if (snapshot.config.book_id !== expectedBookId) fail('book_id does not match');
  return snapshot;
}
