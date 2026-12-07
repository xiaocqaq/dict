import {ApiError} from './api.mjs';

export function syncFailure(error, previous = {}, now = Date.now()) {
  const attempts = (previous.attempts || 0) + 1;
  const state = error.status === 401 ? 'auth_required' : error.status === 403 ? 'permission_required' : error.status === 409 ? 'conflict' : 'error';
  const message = error instanceof ApiError ? error.message : '后台同步暂时失败，本地学习进度已保留';
  return {...previous, state, message, attempts, lastAttempt: now, retryAt: ['auth_required', 'permission_required', 'conflict'].includes(state) ? 0 : now + Math.min(1800000, 300000 * 2 ** Math.min(attempts - 1, 3))};
}

export function createSyncWorker({store, getSessions, clock = Date.now, intervalMs = 300000, sessionTtl = 43200000, onError = () => {}}) {
  let running; let timer;
  async function run() {
    if (store.cloudReadOnly) return;
    const accounts = new Map();
    for (const session of getSessions()) {
      if (!session.user || session.syncPaused || clock() - session.lastSeen >= sessionTtl) continue;
      const previous = accounts.get(String(session.user.id));
      if (!previous || previous.lastSeen < session.lastSeen) accounts.set(String(session.user.id), session);
    }
    for (const session of accounts.values()) {
      const user = session.user; const userId = user.id; const sessionId = session.id;
      const current = () => [...getSessions()].includes(session) && session.id === sessionId && session.user === user;
      const valid = () => current() && !session.syncPaused && clock() - session.lastSeen < sessionTtl;
      for (const bookId of await store.listBooks(userId)) {
        if (!valid()) break;
        const assertCurrent = () => { if (!valid()) throw new ApiError('账号会话已结束，后台同步暂停', 401); };
        if (store.synchronize) {
          try { await store.synchronize({...session}, bookId, {background: true, intervalMs, assertCurrent}); }
          catch (error) { if (error.status === 401 && current()) session.syncPaused = true; }
        } else {
          // Compatibility for injected stores; network calls still never hold a learning lock.
          const previous = await store.syncStatus(userId, bookId) || {};
          if (['conflict', 'permission_required'].includes(previous.state) || previous.retryAt > clock()) continue;
          try {
            const record = await store.load(userId, bookId);
            await store.setSyncStatus(userId, bookId, {...previous, state: 'syncing', lastAttempt: clock()});
            const next = await store.sync({...session}, bookId, record, {assertCurrent});
            await store.setSyncStatus(userId, bookId, {state: next.dirty ? 'pending' : 'synced', message: '', attempts: 0, lastAttempt: clock(), lastSuccess: clock(), retryAt: clock() + intervalMs});
          } catch (error) {
            await store.setSyncStatus(userId, bookId, syncFailure(error, previous, clock()));
            if (error.status === 401 && current()) session.syncPaused = true;
          }
        }
      }
    }
  }
  function tick() {
    if (!running) running = run().finally(() => { running = undefined; });
    return running;
  }
  function start() {
    if (!timer) {
      timer = setInterval(() => { void tick().catch(onError); }, Math.min(intervalMs, 30000));
      timer.unref();
    }
  }
  function stop() { clearInterval(timer); timer = undefined; return running; }
  return {tick, start, stop};
}
