import {test} from 'node:test';
import assert from 'node:assert/strict';
import {emptySnapshot, encodeSnapshot, decodeSnapshot} from '../snapshot.mjs';
import {dayString, getLearningState, nextTask, answerTask, dueReviewCards, answerReviewCard, updatePlan} from '../learning.mjs';

const now = Date.parse('2026-12-07T12:00:00+08:00');
const words = Array.from({length: 24}, (_, i) => ({word_id: String(i + 1), word: `word${i + 1}`, full_meaning: `释义${i + 1}`}));
function row(wordId, overrides = {}) {
  const value = {wordId, list: 1, reviewTimes: 0, learnDate: '2026-12-01', learnWrong: 0};
  for (let i = 1; i <= 5; i++) { value[`reviewDate${i}`] = null; value[`reviewWrong${i}`] = 0; }
  return {...value, ...overrides};
}
function answer(snapshot, known = true, time = now) {
  return answerTask(snapshot, words, {...snapshot.BatchTable[0], known}, time);
}

test('Shanghai dates support midnight and an explicit 04:00 boundary', () => {
  assert.equal(dayString(Date.parse('2026-12-06T16:00:00Z')), '2026-12-07');
  assert.equal(dayString(Date.parse('2026-12-07T03:59:59+08:00'), 4), '2026-12-06');
  assert.equal(dayString(Date.parse('2026-12-07T04:00:00+08:00'), 4), '2026-12-07');
  assert.throws(() => dayString(now, 24), /日界线/);
});

test('new quota freezes pending IDs in source order and uses eight-word batches', () => {
  const snapshot = emptySnapshot('book', 12);
  snapshot.learned_words = ['1']; snapshot.simple_words = ['2'];
  snapshot.LearningDataTable.push(row('1', {learnDate: '2026-12-07'}));
  const state = nextTask(snapshot, words, 'new', now);
  assert.equal(state.current.word, words[2]); assert.equal(state.current.stage, 'new');
  assert.deepEqual(snapshot.BatchTable.map(task => task.wordId), ['3','4','5','6','7','8','9','10']);
  assert.deepEqual(snapshot.TodayTaskTable.map(task => task.wordId), ['11','12','13']);
  for (let i = 0; i < 8; i++) answer(snapshot);
  assert.deepEqual(snapshot.BatchTable.map(task => task.wordId), ['11','12','13']);
  for (let i = 0; i < 3; i++) answer(snapshot);
  assert.equal(snapshot.BatchTable.length, 0);
  assert.equal(getLearningState(snapshot, words, now).todayLearned, 12);
  assert.equal(getLearningState(snapshot, words, now).newRemaining, 0);
  assert.equal(new Set(snapshot.LearningDataTable.map(item => item.list)).size, 1);
  assert.equal(nextTask(snapshot, words, 'new', now).current, null);
});

test('newRemaining stays stable while exercises for a new word are unfinished', () => {
  const snapshot = emptySnapshot('book', 2);
  snapshot.BookAlgorithmTable.isSpellInLearn = true;
  nextTask(snapshot, words, 'new', now);
  assert.equal(getLearningState(snapshot, words, now).newRemaining, 2);
  answer(snapshot);
  assert.equal(getLearningState(snapshot, words, now).newRemaining, 2);
  answer(snapshot);
  assert.equal(getLearningState(snapshot, words, now).newRemaining, 2);
  answer(snapshot);
  assert.equal(getLearningState(snapshot, words, now).newRemaining, 1);
});

test('review chooses the highest round and oldest list, with frequent misses first within the group', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [
    row('1', {list: 8, reviewTimes: 2, reviewDate2: '2026-12-01'}),
    row('2', {list: 2, reviewTimes: 2, reviewDate2: '2026-12-04'}),
    row('3', {list: 2, reviewTimes: 2, reviewDate2: '2026-12-03', learnWrong: 2}),
    row('4', {list: 1}), row('5', {list: 1, reviewTimes: 3, reviewDate3: '2026-12-06'}),
  ];
  assert.deepEqual(dueReviewCards(snapshot, words, now).map(word => word.word_id), ['3', '2']);
  assert.equal(nextTask(snapshot, words, 'review', now).reviewDue, 4);
  assert.deepEqual(snapshot.BatchTable.map(task => task.wordId), ['3','2']);
  answer(snapshot); answer(snapshot);
  assert.deepEqual(snapshot.BatchTable.map(task => task.wordId), ['1']);
  answer(snapshot);
  assert.deepEqual(snapshot.BatchTable.map(task => task.wordId), ['4']);
});

test('flashcard review follows intervals, retries unknown cards, and retires completed rounds', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [row('1', {learnDate: '2026-12-05'}), row('2', {learnDate: '2026-12-06'})];
  snapshot.simple_words = ['2'];
  assert.deepEqual(dueReviewCards(snapshot, words, now).map(word => word.word_id), ['1']);
  answerReviewCard(snapshot, words, {wordId: '1', known: false}, now);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 0);
  assert.equal(snapshot.LearningDataTable[0].reviewWrong1, 1);
  assert.deepEqual(dueReviewCards(snapshot, words, now), []);
  assert.equal(dueReviewCards(snapshot, words, now + 86400000)[0].word_id, '1');
  answerReviewCard(snapshot, words, {wordId: '1', known: true}, now + 86400000);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 1);
  assert.deepEqual(dueReviewCards(snapshot, words, now + 2 * 86400000), []);
  assert.equal(dueReviewCards(snapshot, words, now + 3 * 86400000)[0].word_id, '1');
  snapshot.LearningDataTable.push(row('3', {learnDate: '2026-12-01', reviewTimes: 3, reviewDate3: '2026-12-03'}));
  answerReviewCard(snapshot, words, {wordId: '3', known: true}, now);
  assert.equal(snapshot.LearningDataTable[2].reviewTimes, 4);
  assert.equal(dueReviewCards(snapshot, words, now + 20 * 86400000).some(word => word.word_id === '3'), false);
});

test('new words enter the first review on the same day; later rounds keep their interval', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [row('1', {learnDate: '2026-12-07'})];
  assert.deepEqual(dueReviewCards(snapshot, words, now).map(word => word.word_id), ['1']);
  answerReviewCard(snapshot, words, {wordId: '1', known: true}, now);
  assert.deepEqual(dueReviewCards(snapshot, words, now), []);
  assert.deepEqual(dueReviewCards(snapshot, words, now + 86400000), []);
  assert.equal(dueReviewCards(snapshot, words, now + 2 * 86400000)[0].word_id, '1');
});

test('legacy duplicate records share one review card and advance the most progressed row', () => {
  const snapshot = emptySnapshot('book');
  const older = row('1');
  const advanced = row('1', {reviewTimes: 1, reviewDate1: '2026-12-03'});
  snapshot.LearningDataTable = [older, advanced, {...advanced}];
  assert.equal(getLearningState(snapshot, words, now).reviewDue, 1);
  assert.deepEqual(dueReviewCards(snapshot, words, now).map(word => word.word_id), ['1']);
  answerReviewCard(snapshot, words, {wordId: '1', known: true}, now);
  assert.equal(advanced.reviewTimes, 2);
  assert.equal(older.reviewTimes, 0);
  assert.equal(getLearningState(snapshot, words, now).reviewDue, 0);
  assert.equal(snapshot.LearningDataTable.length, 3);
});

test('daily review schedules legacy duplicate records once and updates the same row', () => {
  const snapshot = emptySnapshot('book');
  const older = row('1');
  const advanced = row('1', {reviewTimes: 1, reviewDate1: '2026-12-03'});
  snapshot.LearningDataTable = [older, advanced, {...advanced}];
  nextTask(snapshot, words, 'review', now);
  assert.deepEqual(snapshot.BatchTable, [{wordId: '1', type: 'RECOLLECT'}]);
  assert.equal(answer(snapshot).reviewDue, 0);
  assert.equal(advanced.reviewTimes, 2);
});

test('an incomplete duplicate cannot hide a review with a valid scheduling date', () => {
  const snapshot = emptySnapshot('book');
  const scheduled = row('1', {reviewTimes: 1, reviewDate1: '2026-12-03'});
  const incomplete = row('1', {reviewTimes: 1, reviewDate2: '2026-12-06'});
  snapshot.LearningDataTable = [scheduled, incomplete];
  assert.deepEqual(dueReviewCards(snapshot, words, now).map(word => word.word_id), ['1']);
  nextTask(snapshot, words, 'review', now);
  answer(snapshot);
  assert.equal(scheduled.reviewTimes, 2);
  assert.equal(incomplete.reviewTimes, 1);
});

test('legacy duplicate learning records only count once toward the daily quota', () => {
  const snapshot = emptySnapshot('book', 2);
  const learned = row('1', {learnDate: dayString(now)});
  snapshot.LearningDataTable = [learned, {...learned}];
  const state = getLearningState(snapshot, words, now);
  assert.equal(state.todayLearned, 1);
  assert.equal(state.newRemaining, 1);
});

test('resumed daily review skips duplicate copies of an exercise from a legacy batch', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [row('1'), row('1')];
  const recollect = {wordId: '1', type: 'RECOLLECT'};
  const spell = {wordId: '1', type: 'SPELL'};
  snapshot.BatchTable = [recollect, {...recollect}, spell];
  snapshot.CleanUpRecordTable = [{date: dayString(now), stage: 'EBBINGHAUS_REVIEW'}];
  answer(snapshot);
  assert.deepEqual(snapshot.BatchTable, [spell]);
  answer(snapshot);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 1);
  assert.equal(snapshot.BatchTable.length, 0);
});

test('flashcard review is independent and preserves an active daily batch', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [row('1', {learnDate: '2026-12-01'})];
  snapshot.BatchTable = [{wordId: '2', type: 'RECOLLECT'}];
  snapshot.CleanUpRecordTable = [{date: '2026-12-07', stage: 'STUDY'}];
  const result = answerReviewCard(snapshot, words, {wordId: '1', known: true}, now);
  assert.equal(result.current.stage, 'new');
  assert.deepEqual(snapshot.BatchTable, [{wordId: '2', type: 'RECOLLECT'}]);
  assert.deepEqual(snapshot.CleanUpRecordTable, [{date: '2026-12-07', stage: 'STUDY'}]);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 1);
});

test('flashcard review clears pending new words only with a known past stage', () => {
  const pending = [{wordId: '2'}];
  const cases = [
    [{date: '2026-12-06', stage: 'STUDY'}, []],
    [{date: '2026-12-07', stage: 'STUDY'}, pending],
    [{date: '2026-12-06', stage: 'IMPORTED_UNKNOWN'}, pending],
    [null, pending],
  ];
  for (const [previous, expected] of cases) {
    const snapshot = emptySnapshot('book');
    snapshot.LearningDataTable = [row('1')];
    snapshot.TodayTaskTable = [...pending];
    if (previous) snapshot.CleanUpRecordTable = [previous];
    answerReviewCard(snapshot, words, {wordId: '1', known: true}, now);
    assert.deepEqual(snapshot.TodayTaskTable, expected, JSON.stringify(previous));
  }
});

test('flashcard review retains an expired batch with unknown imported task data', () => {
  const snapshot = emptySnapshot('book');
  snapshot.LearningDataTable = [row('1')];
  snapshot.BatchTable = [{wordId: '2', type: 'IMPORTED_UNKNOWN'}];
  snapshot.CleanUpRecordTable = [{date: '2026-12-06', stage: 'STUDY'}];
  const batch = structuredClone(snapshot.BatchTable);
  answerReviewCard(snapshot, words, {wordId: '1', known: true}, now);
  assert.deepEqual(snapshot.BatchTable, batch);
});

test('daily review completes the first round for words learned today', () => {
  const snapshot = emptySnapshot('book');
  snapshot.BookAlgorithmTable.isSpellInReview = true;
  snapshot.LearningDataTable = [row('1', {learnDate: '2026-12-07'})];
  nextTask(snapshot, words, 'review', now);
  answer(snapshot);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 0);
  answer(snapshot);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 1);
  assert.equal(snapshot.LearningDataTable[0].reviewDate1, '2026-12-07');
  assert.equal(snapshot.BatchTable.length, 0);
  assert.deepEqual(dueReviewCards(snapshot, words, now), []);
});

test('daily review resumes after flashcards without counting a second round', () => {
  for (const known of [true, false]) {
    const snapshot = emptySnapshot('book');
    snapshot.BookAlgorithmTable.isSpellInReview = true;
    snapshot.LearningDataTable = [row('1')];
    nextTask(snapshot, words, 'review', now);
    const batch = structuredClone(snapshot.BatchTable);
    const tasks = structuredClone(snapshot.TodayTaskTable);
    answerReviewCard(snapshot, words, {wordId: '1', known}, now);
    assert.deepEqual(snapshot.BatchTable, batch);
    assert.deepEqual(snapshot.TodayTaskTable, tasks);
    assert.equal(getLearningState(snapshot, words, now).current.stage, 'review');
    answer(snapshot);
    answer(snapshot);
    assert.equal(snapshot.LearningDataTable[0].reviewTimes, known ? 1 : 0);
    assert.equal(snapshot.LearningDataTable[0].reviewWrong1, known ? 0 : 1);
  }
});

test('review advances only after every exercise is correct on the same day, including after reload', () => {
  let snapshot = emptySnapshot('book');
  snapshot.BookAlgorithmTable.isSpellInReview = true;
  snapshot.LearningDataTable = [row('1')];
  nextTask(snapshot, words, 'review', now);
  answer(snapshot, false);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 0);
  assert.equal(snapshot.LearningDataTable[0].reviewWrong1, 1);
  snapshot = decodeSnapshot(encodeSnapshot(snapshot), 'book');
  assert.equal(nextTask(snapshot, words, 'new', now).current.type, 'SPELL');
  answer(snapshot, true);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 0);
  assert.equal(snapshot.LearningDataTable[0].reviewDate1, '2026-12-07');
  assert.equal(snapshot.LearningDataTable[0].reviewWrong1, 1);
  assert.deepEqual(snapshot.SummaryTable, [{wordId: '1'}]);
  assert.equal(nextTask(snapshot, words, 'review', now).current, null);
  const tomorrow = now + 86400000;
  assert.equal(nextTask(snapshot, words, 'review', tomorrow).current.wordId, '1');
  answer(snapshot, true, tomorrow); answer(snapshot, true, tomorrow);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 1);
  assert.equal(snapshot.LearningDataTable[0].reviewDate1, '2026-12-08');
});

test('new wrong answers create one learning row, summary retries until correct', () => {
  const snapshot = emptySnapshot('book', 1);
  snapshot.BookAlgorithmTable.isSpellInLearn = true;
  nextTask(snapshot, words, 'new', now); answer(snapshot, false); answer(snapshot, false);
  assert.equal(snapshot.LearningDataTable.length, 1);
  assert.equal(snapshot.LearningDataTable[0].learnWrong, 2);
  assert.deepEqual(snapshot.learned_words, ['1']);
  assert.equal(nextTask(snapshot, words, 'summary', now).current.stage, 'summary');
  answer(snapshot, false); assert.equal(snapshot.SummaryTable.length, 1);
  answer(snapshot); assert.equal(snapshot.SummaryTable.length, 0);
  assert.equal(snapshot.BatchTable.length, 0);
  assert.equal(snapshot.LearningDataTable[0].reviewTimes, 0);
});

test('refresh preserves batch, source word fields, and imported unknown data', () => {
  let snapshot = emptySnapshot('book', 2);
  nextTask(snapshot, words, 'new', now);
  const batch = structuredClone(snapshot.BatchTable);
  snapshot = decodeSnapshot(encodeSnapshot(snapshot), 'book');
  assert.equal(nextTask(snapshot, words, 'review', now).current.stage, 'new');
  assert.deepEqual(snapshot.BatchTable, batch);
  assert.throws(() => answerTask(snapshot, words, {wordId:'2', type:'RECOLLECT', known:true}, now), /已改变/);
  assert.deepEqual(snapshot.BatchTable, batch);
  snapshot.CleanUpRecordTable = [{date:'2026-12-07', stage:'UNRECOGNIZED'}];
  assert.throws(() => nextTask(snapshot, words, 'new', now), /未知学习阶段/);
  assert.throws(() => answer(snapshot), /未知学习阶段/);
  assert.deepEqual(snapshot.BatchTable, batch);
  snapshot.CleanUpRecordTable[0].stage = 'STUDY'; snapshot.BatchTable[0].type = 'IMPORTED_UNKNOWN';
  assert.throws(() => nextTask(snapshot, words, 'new', now), /未知练习类型/);
  assert.throws(() => answer(snapshot), /未知练习类型/);
  assert.equal(snapshot.BatchTable.length, 2);
  const preserved = structuredClone(snapshot);
  assert.throws(() => nextTask(snapshot, words, 'new', now + 86400000), /未知练习类型/);
  assert.deepEqual(snapshot, preserved);
});

test('rollover clears old daily tasks but keeps wrong words available for practice', () => {
  const snapshot = emptySnapshot('book', 2);
  nextTask(snapshot, words, 'new', now);
  answer(snapshot, false);
  snapshot.TodayTaskTable = [{wordId:'24'}];
  const tomorrow = now + 86400000;
  assert.equal(getLearningState(snapshot, words, tomorrow).current, null);
  assert.equal(getLearningState(snapshot, words, tomorrow).summaryCount, 1);
  const state = nextTask(snapshot, words, 'summary', tomorrow);
  assert.equal(state.date, '2026-12-08');
  assert.equal(state.current.wordId, '1');
  assert.deepEqual(snapshot.TodayTaskTable, []);
  answer(snapshot, true, tomorrow);
  assert.equal(snapshot.SummaryTable.length, 0);
  assert.equal(nextTask(snapshot, words, 'new', tomorrow).current.wordId, '2');
});

test('expired batches reject answers without recording learning progress', () => {
  const snapshot = emptySnapshot('book', 1);
  nextTask(snapshot, words, 'new', now);
  const oldBatch = structuredClone(snapshot.BatchTable);
  const tomorrow = now + 86400000;
  const preserved = structuredClone(snapshot);
  assert.throws(() => answer(snapshot, true, tomorrow), /已过期/);
  assert.deepEqual(snapshot, preserved);
  assert.deepEqual(snapshot.BatchTable, oldBatch);
  assert.deepEqual(snapshot.LearningDataTable, []);
  assert.equal(nextTask(snapshot, words, 'new', tomorrow).date, '2026-12-08');
  assert.deepEqual(snapshot.TodayTaskTable, []);
});

test('same-day learning rows share a list and stages keep snapshot values', () => {
  const snapshot = emptySnapshot('book', 2);
  nextTask(snapshot, words, 'new', now);
  assert.equal(snapshot.CleanUpRecordTable[0].stage, 'STUDY');
  answer(snapshot); answer(snapshot);
  assert.deepEqual(snapshot.LearningDataTable.map(item => item.list), [1, 1]);
});

test('invalid pending IDs and simple words cannot block remaining new words', () => {
  const snapshot = emptySnapshot('book', 10);
  snapshot.TodayTaskTable = [{wordId:'1'},{wordId:'missing'}]; snapshot.simple_words = ['1'];
  assert.equal(nextTask(snapshot, words, 'new', now).current.wordId, '2');
});

test('native completed stage allows starting another day', () => {
  const snapshot = emptySnapshot('book', 1);
  snapshot.CleanUpRecordTable = [{date:'2026-12-06',stage:'FINISH'}];
  assert.equal(nextTask(snapshot, words, 'new', now).current.wordId, '1');
});

test('plan changes preserve active batches and reject invalid amounts', () => {
  const snapshot = emptySnapshot('book', 2); nextTask(snapshot, words, 'new', now);
  const batch = structuredClone(snapshot.BatchTable);
  assert.equal(updatePlan(snapshot, 1), snapshot);
  assert.deepEqual(snapshot.BatchTable, batch);
  for (const value of [0, -1, 1.5, NaN, Infinity, '3']) assert.throws(() => updatePlan(snapshot, value), /正整数/);
});
