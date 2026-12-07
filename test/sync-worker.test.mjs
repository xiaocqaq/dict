import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSyncWorker} from '../sync-worker.mjs';
import {ApiError} from '../api.mjs';

function fixture() {
  let now = 1800000000000; const statuses = new Map(); const calls = [];
  const session = {user: {id: 'A', token: 'memory-only'}, lastSeen: now}; let sessions = [session];
  let failure; let dirty = true;
  const store = {
    listBooks: async () => ['book'], withLock: async (id, book, fn) => fn(),
    syncStatus: async () => statuses.get('book'), setSyncStatus: async (id, book, value) => statuses.set(book, value),
    load: async () => ({dirty}), sync: async (auth, book, record, {assertCurrent}) => {calls.push(book); assertCurrent(); if (failure) throw failure; dirty = false; return {dirty};}
  };
  const worker = createSyncWorker({store, getSessions: () => sessions, clock: () => now});
  return {worker, calls, session, statuses, advance: n => {now += n;}, fail: e => {failure=e;}, logout: () => {sessions=[];}};
}

test('background sync runs without a browser, deduplicates account sessions and waits five minutes', async () => {
  const h = fixture(); await h.worker.tick(); assert.deepEqual(h.calls, ['book']);
  assert.equal(h.statuses.get('book').state, 'synced'); await h.worker.tick(); assert.equal(h.calls.length, 1);
  h.advance(300000); await h.worker.tick(); assert.equal(h.calls.length, 2);
  h.logout(); h.advance(300000); await h.worker.tick(); assert.equal(h.calls.length, 2);
});

test('retry backs off and an expired token pauses until a fresh session', async () => {
  const h = fixture(); h.fail(new ApiError('服务暂时失败', 502)); await h.worker.tick();
  assert.equal(h.statuses.get('book').state, 'error'); assert.equal(h.statuses.get('book').attempts, 1);
  await h.worker.tick(); assert.equal(h.calls.length, 1); h.advance(300000);
  h.fail(new ApiError('请重新登录', 401)); await h.worker.tick(); assert.equal(h.session.syncPaused, true);
  assert.equal(h.statuses.get('book').state, 'auth_required'); h.advance(600000); await h.worker.tick(); assert.equal(h.calls.length, 2);
});

test('conflicts and denied permission stop automatic retries and keep the state visible', async () => {
  for (const code of [403,409]) {
    const h = fixture(); h.fail(new ApiError('需要处理', code)); await h.worker.tick();
    assert.equal(h.statuses.get('book').state, code === 409 ? 'conflict' : 'permission_required');
    h.advance(3600000); await h.worker.tick(); assert.equal(h.calls.length,1);
  }
});

test('expired sessions never start a cloud request and concurrent ticks share one run', async () => {
  const h = fixture(); const a = h.worker.tick(); const b = h.worker.tick(); assert.equal(a,b); await a;
  assert.equal(h.calls.length,1); h.advance(43200000); await h.worker.tick(); assert.equal(h.calls.length,1);
});
