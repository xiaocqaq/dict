const DAY = 24 * 60 * 60 * 1000;
const dateFormat = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'});
const hourFormat = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23'});
const STAGES = {new: 'STUDY', review: 'EBBINGHAUS_REVIEW', summary: 'SUMMARY'};
const EXERCISES = [
  ['RECOLLECT', 'isRecollect'], ['SELECT_CHINESE', 'isSelectChinese'],
  ['SELECT_WORD', 'isSelectWord'], ['SPELL', 'isSpell'], ['VOICE', 'isSelectByVoice'],
];

export function dayString(now = Date.now(), boundaryHour = 0) {
  if (!Number.isInteger(boundaryHour) || boundaryHour < 0 || boundaryHour > 23) throw new Error('日界线小时必须为 0–23');
  const time = new Date(now).getTime();
  if (!Number.isFinite(time)) throw new Error('无效学习日期');
  const hour = Number(hourFormat.formatToParts(time).find(part => part.type === 'hour').value);
  const parts = Object.fromEntries(dateFormat.formatToParts(hour < boundaryHour ? time - DAY : time).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function latestProgress(snapshot) {
  return snapshot.CleanUpRecordTable.reduce((latest, row) =>
    typeof row.date === 'string' && (!latest || row.date >= latest.date) ? row : latest, null);
}

function modeOf(snapshot, today) {
  const latest = latestProgress(snapshot);
  const stage = latest?.date === today ? latest.stage : null;
  return Object.keys(STAGES).find(mode => STAGES[mode] === stage) || 'unknown';
}

function validateBatch(snapshot, words) {
  if (snapshot.BatchTable.some(task => !EXERCISES.some(([type]) => type === task.type))) {
    throw new Error('未知练习类型，导入批次已保留');
  }
  const present = new Set(words.map(word => word.word_id));
  if (snapshot.BatchTable.some(task => !present.has(task.wordId))) {
    throw new Error('词书缺少当前单词，导入批次已保留');
  }
}

function expiredBatch(snapshot, words, today) {
  const previous = latestProgress(snapshot);
  if (!snapshot.BatchTable.length && !snapshot.TodayTaskTable.length) return false;
  if (!previous || previous.date >= today || !Object.values(STAGES).includes(previous.stage)) return false;
  try { validateBatch(snapshot, words); } catch { return false; }
  return true;
}

function clearDailyTasks(snapshot) {
  snapshot.TodayTaskTable = [];
  snapshot.BatchTable = [];
}

function markProgress(snapshot, today, mode) {
  const row = snapshot.CleanUpRecordTable.findLast(row => row.date === today);
  if (row) row.stage = STAGES[mode];
  else snapshot.CleanUpRecordTable.push({date: today, stage: STAGES[mode]});
}

function available(snapshot, words) {
  const excluded = new Set([...snapshot.learned_words, ...snapshot.simple_words, ...snapshot.LearningDataTable.map(row => row.wordId)]);
  return words.filter(word => !excluded.has(word.word_id));
}

function schedulingDate(row) {
  return row.reviewTimes === 0 ? row.learnDate : row[`reviewDate${row.reviewTimes}`];
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
}

function reviewRecords(snapshot) {
  const records = new Map();
  const lastAttempt = row => row[`reviewDate${row.reviewTimes + 1}`] || schedulingDate(row) || '';
  const usable = row => row.reviewTimes >= 0 && row.reviewTimes <= 5 &&
    (row.reviewTimes >= snapshot.BookAlgorithmTable.ReviewTimes || validDate(schedulingDate(row)));
  // Prefer usable rows, then the furthest round and most recent attempt. Keep all source rows.
  for (const row of snapshot.LearningDataTable) {
    const saved = records.get(row.wordId);
    if (!saved || (usable(row) !== usable(saved) ? usable(row) :
        row.reviewTimes > saved.reviewTimes ||
        (row.reviewTimes === saved.reviewTimes && lastAttempt(row) > lastAttempt(saved)))) {
      records.set(row.wordId, row);
    }
  }
  return records;
}

function reviewGroups(snapshot, words, today) {
  const algorithm = snapshot.BookAlgorithmTable;
  if (!Number.isInteger(algorithm.ReviewTimes) || algorithm.ReviewTimes < 0 || algorithm.ReviewTimes > 5) {
    throw new Error('未知复习轮数：仅支持 0–5 轮，原数据已保留');
  }
  const ids = new Set(words.map(word => word.word_id));
  const simple = new Set(snapshot.simple_words);
  const records = [...reviewRecords(snapshot).values()];
  const groups = [];
  for (let j = algorithm.ReviewTimes - 1; j >= 0; j--) {
    const interval = algorithm[`intervalBeforeReview_${j + 1}`];
    if (!Number.isSafeInteger(interval) || interval < 0) throw new Error('未知复习间隔：原数据已保留');
    const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - interval * DAY).toISOString().slice(0, 10);
    const rows = records.filter(row => {
      const previous = schedulingDate(row);
      return ids.has(row.wordId) && !simple.has(row.wordId) && row.reviewTimes === j &&
        validDate(previous) && (j === 0 && row.learnDate === today || previous <= cutoff) &&
        !Array.from({length: 5}, (_, i) => row[`reviewDate${i + 1}`]).includes(today);
    });
    if (rows.length) groups.push(rows);
  }
  return groups;
}

function nextReviewGroup(snapshot, words, today) {
  const rows = reviewGroups(snapshot, words, today)[0] || [];
  if (!rows.length) return [];
  const list = rows.reduce((min, row) => Math.min(min, row.list), Infinity);
  const needsPractice = row => row.reviewWrong1 + row.reviewWrong2 + row.reviewWrong3 + row.reviewWrong4 + row.reviewWrong5 + row.learnWrong;
  return rows.filter(row => row.list === list).sort((a, b) => needsPractice(b) - needsPractice(a));
}

export function dueReviewCards(snapshot, words, now = Date.now()) {
  const rows = nextReviewGroup(snapshot, words, dayString(now));
  if (!rows.length) return [];
  const byId = new Map(words.map(word => [word.word_id, word]));
  return rows.map(row => byId.get(row.wordId)).filter(Boolean);
}

export function answerReviewCard(snapshot, words, {wordId, known}, now = Date.now()) {
  if (typeof wordId !== 'string' || typeof known !== 'boolean') throw new Error('翻卡回答格式无效');
  const today = dayString(now);
  const row = nextReviewGroup(snapshot, words, today).find(item => item.wordId === wordId);
  if (!row) throw new Error('这张卡片已不在到期复习队列中');
  const round = row.reviewTimes + 1;
  if (round > snapshot.BookAlgorithmTable.ReviewTimes || round > 5) throw new Error('复习轮数已完成');
  if (expiredBatch(snapshot, words, today)) clearDailyTasks(snapshot);
  if (known) row.reviewTimes = round;
  row[`reviewDate${round}`] = today;
  if (!known) {
    row[`reviewWrong${round}`]++;
    if (!snapshot.SummaryTable.some(item => item.wordId === wordId)) snapshot.SummaryTable.push({wordId});
  }
  if (!snapshot.BatchTable.length) markProgress(snapshot, today, 'review');
  return getLearningState(snapshot, words, now);
}

function exerciseTypes(snapshot, mode) {
  if (mode === 'summary') return ['RECOLLECT'];
  const suffix = mode === 'new' ? 'InLearn' : 'InReview';
  const types = EXERCISES.filter(([, key]) => snapshot.BookAlgorithmTable[key + suffix]).map(([type]) => type);
  if (!types.length) throw new Error('学习配置未启用任何练习类型，原数据已保留');
  return types;
}

export function getLearningState(snapshot, words, now = Date.now()) {
  const date = dayString(now);
  const todayIds = new Set(snapshot.LearningDataTable.filter(row => row.learnDate === date).map(row => row.wordId));
  const todayLearned = todayIds.size;
  const batch = expiredBatch(snapshot, words, date) ? null : snapshot.BatchTable[0];
  const pending = modeOf(snapshot, date) === 'new' ? new Set(snapshot.BatchTable.map(task => task.wordId)) : new Set();
  const unfinished = [...todayIds].filter(wordId => pending.has(wordId)).length;
  return {
    date, learned: new Set(snapshot.learned_words).size, total: words.length, todayLearned,
    dailyNum: snapshot.config.daily_num,
    newRemaining: unfinished + Math.min(Math.max(0, snapshot.config.daily_num - todayLearned), available(snapshot, words).length),
    reviewDue: reviewGroups(snapshot, words, date).reduce((count, group) => count + group.length, 0),
    summaryCount: new Set(snapshot.SummaryTable.map(row => row.wordId)).size,
    current: batch ? {...batch, stage: modeOf(snapshot, date), word: words.find(word => word.word_id === batch.wordId) || null} : null,
  };
}

export function nextTask(snapshot, words, mode = 'new', now = Date.now()) {
  if (!Object.hasOwn(STAGES, mode)) throw new Error('未知学习模式');
  const today = dayString(now);
  const previous = latestProgress(snapshot);
  validateBatch(snapshot, words);
  if (previous && !Object.values(STAGES).includes(previous.stage) && (snapshot.BatchTable.length || !['', 'FINISH', 'INITIALIZATION'].includes(previous.stage))) {
    throw new Error('未知学习阶段，导入批次已保留');
  }
  if (previous?.date > today) throw new Error('学习任务日期晚于今天，原数据已保留');
  if (snapshot.BatchTable.length && !previous) throw new Error('学习任务日期未知，导入批次已保留');
  if (previous && previous.date < today) clearDailyTasks(snapshot);
  if (snapshot.BatchTable.length) return getLearningState(snapshot, words, now);
  const types = exerciseTypes(snapshot, mode);
  let ids;
  if (mode === 'new') {
    const state = getLearningState(snapshot, words, now);
    const candidates = available(snapshot, words);
    const eligible = new Set(candidates.map(word => word.word_id));
    snapshot.TodayTaskTable = snapshot.TodayTaskTable.filter(row => eligible.has(row.wordId));
    // Imported pending IDs without a date are retained; their age cannot be established.
    if (!snapshot.TodayTaskTable.length) {
      snapshot.TodayTaskTable = candidates.slice(0, state.newRemaining).map(word => ({wordId: word.word_id}));
    }
    ids = snapshot.TodayTaskTable.filter(row => eligible.has(row.wordId)).slice(0, Math.min(8, state.newRemaining)).map(row => row.wordId);
  } else if (mode === 'review') {
    ids = nextReviewGroup(snapshot, words, today).map(row => row.wordId);
  } else {
    const present = new Set(words.map(word => word.word_id));
    ids = [...new Set(snapshot.SummaryTable.map(row => row.wordId))].filter(id => present.has(id));
  }
  markProgress(snapshot, today, mode);
  snapshot.BatchTable = types.flatMap(type => ids.map(wordId => ({wordId, type})));
  if (mode === 'new') {
    const assigned = new Set(ids);
    snapshot.TodayTaskTable = snapshot.TodayTaskTable.filter(row => !assigned.has(row.wordId));
  }
  return getLearningState(snapshot, words, now);
}

function newLearningRow(snapshot, wordId, today) {
  const rows = snapshot.LearningDataTable;
  const sameDay = rows.filter(row => row.learnDate === today);
  const list = sameDay.length ? Math.max(...sameDay.map(row => row.list)) : Math.max(0, ...rows.map(row => row.list)) + 1;
  const row = {wordId, list, reviewTimes: 0, learnDate: today, learnWrong: 0};
  for (let i = 1; i <= 5; i++) { row[`reviewDate${i}`] = null; row[`reviewWrong${i}`] = 0; }
  rows.push(row);
  return row;
}

export function answerTask(snapshot, words, answer, now = Date.now()) {
  if (!answer || typeof answer.known !== 'boolean') throw new Error('回答必须包含 known 布尔值');
  const current = snapshot.BatchTable[0];
  if (!current || current.wordId !== answer.wordId || current.type !== answer.type) {
    throw new Error('学习任务已改变，请刷新后重试');
  }
  validateBatch(snapshot, words);
  const today = dayString(now);
  if (latestProgress(snapshot)?.date !== today) throw new Error('学习任务已过期，请刷新后重试');
  const mode = modeOf(snapshot, today);
  if (mode === 'unknown') throw new Error('未知学习阶段，导入批次已保留');
  let row = mode === 'review' ? reviewRecords(snapshot).get(current.wordId) : snapshot.LearningDataTable.find(row => row.wordId === current.wordId);
  if (mode === 'review' && (!row || row.reviewTimes < 0 || row.reviewTimes > 5)) {
    throw new Error('复习记录缺失或轮数未知，导入批次已保留');
  }
  if (mode === 'new') {
    row ||= newLearningRow(snapshot, current.wordId, today);
    if (!snapshot.learned_words.includes(current.wordId)) snapshot.learned_words.push(current.wordId);
    if (!answer.known) row.learnWrong++;
  } else if (mode === 'review') {
    const alreadyReviewed = row.reviewTimes > 0 && row[`reviewDate${row.reviewTimes}`] === today;
    const round = alreadyReviewed ? row.reviewTimes : row.reviewTimes + 1;
    if (round > 5) throw new Error('复习轮数已完成，导入批次已保留');
    const attempted = `reviewDate${round}`;
    // A date on an unpassed round records a miss, including across reloads mid-batch.
    if (!answer.known) {
      row[`reviewWrong${round}`]++;
      row[attempted] = today;
    }
    // Older batches could schedule the same exercise more than once for one word.
    snapshot.BatchTable = snapshot.BatchTable.filter(task => task.wordId !== current.wordId || task.type !== current.type);
    const remaining = snapshot.BatchTable.some(task => task.wordId === current.wordId);
    if (!remaining && !alreadyReviewed) {
      if (row[attempted] !== today) row.reviewTimes = round;
      row[attempted] = today;
    }
  }
  if (!answer.known && !snapshot.SummaryTable.some(row => row.wordId === current.wordId)) {
    snapshot.SummaryTable.push({wordId: current.wordId});
  }
  if (mode === 'summary' && answer.known) {
    snapshot.SummaryTable = snapshot.SummaryTable.filter(row => row.wordId !== current.wordId);
  }
  if (mode !== 'review') snapshot.BatchTable.shift();
  markProgress(snapshot, today, mode);
  return snapshot.BatchTable.length ? getLearningState(snapshot, words, now) : nextTask(snapshot, words, mode, now);
}

export function updatePlan(snapshot, dailyNum) {
  if (!Number.isSafeInteger(dailyNum) || dailyNum < 1) throw new Error('每日新学量必须为正整数');
  snapshot.config.daily_num = dailyNum;
  return snapshot;
}
