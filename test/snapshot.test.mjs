import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeSnapshot, decodeSnapshot, emptySnapshot} from '../snapshot.mjs';

function archive(files) {
  let offset = 0; const local = []; const central = [];
  const crc32 = data => { let crc = 0xffffffff; for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; };
  for (const [name, text] of files) {
    const filename = Buffer.from(name); const body = Buffer.from(text); const crc = crc32(body);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6); header.writeUInt32LE(crc, 14); header.writeUInt32LE(body.length, 18); header.writeUInt32LE(body.length, 22); header.writeUInt16LE(filename.length, 26); local.push(header, filename, body);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x0800, 8); record.writeUInt32LE(crc, 16); record.writeUInt32LE(body.length, 20); record.writeUInt32LE(body.length, 24); record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42); central.push(record, filename); offset += header.length + filename.length + body.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...local, directory, end]);
}
const entries = snapshot => ['config','BookAlgorithmTable','LearningDataTable','BatchTable','SummaryTable','TodayTaskTable','CleanUpRecordTable','learned_words','collect_words','simple_words'].map(key => [`${key}.json`, JSON.stringify(snapshot[key])]);

test('Gson snapshots with omitted nullable dates restore without losing rows', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [{wordId:'word',list:1,reviewTimes:0,learnWrong:0,reviewWrong1:0,reviewWrong2:0,reviewWrong3:0,reviewWrong4:0,reviewWrong5:0}];
  const restored = decodeSnapshot(archive(entries(snapshot)), 'book');
  assert.equal(restored.LearningDataTable[0].reviewDate5, null);
  assert.equal(restored.LearningDataTable[0].wordId, 'word');
});

test('legacy ZIP snapshots round-trip duplicate learning rows without loss', () => {
  const snapshot = emptySnapshot('book');
  const row = {wordId:'word',list:1,reviewTimes:0,learnDate:'2026-12-01',learnWrong:0,reviewDate1:null,reviewWrong1:0,reviewDate2:null,reviewWrong2:0,reviewDate3:null,reviewWrong3:0,reviewDate4:null,reviewWrong4:0,reviewDate5:null,reviewWrong5:0};
  snapshot.LearningDataTable = [row, {...row, reviewTimes:1, reviewDate1:'2026-12-02'}];
  const imported = decodeSnapshot(archive(entries(snapshot)), 'book');
  assert.deepEqual(imported, snapshot);
  assert.deepEqual(decodeSnapshot(encodeSnapshot(imported), 'book'), snapshot);
});

test('snapshot round-trips APK-shaped data and emits standard UTF-8 ZIP records', () => {
  const snapshot = emptySnapshot('词书-甲'); snapshot.LearningDataTable.push({wordId:'学习',list:1,reviewTimes:2,learnDate:'2026-12-07',learnWrong:0,reviewDate1:null,reviewWrong1:0,reviewDate2:'',reviewWrong2:0,reviewDate3:'',reviewWrong3:0,reviewDate4:'',reviewWrong4:0,reviewDate5:'',reviewWrong5:0});
  const zip = encodeSnapshot(snapshot); assert.equal(zip.readUInt32LE(0),0x04034b50); assert.equal(zip.readUInt16LE(6),0x0800); assert.ok(zip.includes(Buffer.from('学习')));
  assert.deepEqual(decodeSnapshot(zip,'词书-甲'),snapshot);
});

test('decoder rejects corrupted CRC, duplicate or missing entries, wrong book and version', () => {
  const snapshot = emptySnapshot('book'); const good = encodeSnapshot(snapshot); const corrupted = Buffer.from(good); corrupted[41] ^= 1;
  assert.throws(() => decodeSnapshot(corrupted,'book'),/CRC/);
  const rows = entries(snapshot); assert.throws(() => decodeSnapshot(archive([...rows, rows[0]]),'book'),/duplicate/);
  assert.throws(() => decodeSnapshot(archive(rows.slice(1)),'book'),/entries/);
  assert.throws(() => decodeSnapshot(good,'other'),/book_id/);
  const unsupported = emptySnapshot('book'); unsupported.config.version = 2; assert.throws(() => encodeSnapshot(unsupported),/config/);
});

test('validateSnapshot matches encoder checks and can leave omitted dates untouched', async () => {
  const {validateSnapshot} = await import('../snapshot.mjs');
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [{wordId:'word',list:1,reviewTimes:0,learnWrong:0,reviewWrong1:0,reviewWrong2:0,reviewWrong3:0,reviewWrong4:0,reviewWrong5:0}];
  validateSnapshot(snapshot, {fill: false});
  assert.equal(Object.hasOwn(snapshot.LearningDataTable[0], 'learnDate'), false);
  validateSnapshot(snapshot);
  assert.equal(snapshot.LearningDataTable[0].learnDate, null);
  const extra = emptySnapshot('book'); extra.LearningDataTable = [{...snapshot.LearningDataTable[0], surprise: 1}];
  assert.throws(() => validateSnapshot(extra, {fill: false}), /fields/);
  const missing = emptySnapshot('book'); const {list, ...row} = snapshot.LearningDataTable[0]; missing.LearningDataTable = [row];
  assert.throws(() => validateSnapshot(missing), /fields/);
  const badDate = emptySnapshot('book'); badDate.LearningDataTable = [{...snapshot.LearningDataTable[0], reviewDate2: 5}];
  assert.throws(() => validateSnapshot(badDate, {fill: false}), /reviewDate2/);
  const huge = emptySnapshot('book'); huge.learned_words = [String('x').repeat(21 * 1024 * 1024)];
  assert.throws(() => validateSnapshot(huge), /20 MiB/);
  assert.throws(() => encodeSnapshot(huge), /20 MiB/);
});
