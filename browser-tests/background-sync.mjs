import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {createProgressStore} from '../progress.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const directory = await mkdtemp(join(tmpdir(), 'browser-background-'));
const upstreamWrites = [];
const accounts = new Map([['13800000000', {id: 'background-fixture', phone: '13800000000', nickname: '后台测试', password: 'fixture'}]]);
const upstream = async (path, params) => {
  assert.notEqual(path, '/app/login/login', 'local accounts never authenticate upstream');
  if (path.endsWith('/userBooks')) return {status: 200, data: [{id: 'book', name: '后台测试词书', word_count: 2, pay_status: 0}]};
  if (path.endsWith('/getBookCloudData')) return {status: 200, data: null};
  if (path.endsWith('/addBookData')) upstreamWrites.push(params);
  return {status: 200, data: []};
};
const store = createProgressStore({directory, upstream});
Object.assign(store, {authenticateAccount: async (phone, password) => {const account = accounts.get(phone); if (!account || account.password !== password) throw Object.assign(new Error('手机号或密码错误'), {status: 401}); return account;}, getRecentBook: async () => ({id: 'book', name: '后台测试词书'}), setRecentBook: async () => {}, listCachedBooks: async () => [{id: 'book', name: '后台测试词书', wordCount: 2, local: true}]});
const server = createApp({upstream, progressStore: store, bookLoader: async () => [{word_id: 'native-id', word: 'preserve', full_meaning: '保留'}]});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  let legacyState = null; let legacyBackgroundSync = true; let stateReads = 0; let answerFailure = 0;
  const actions = [];
  await page.route('**/api/learning', async route => {
    const action = route.request().postDataJSON().action;
    actions.push(action);
    if (action === 'sync') return route.fulfill({status: 500, contentType: 'application/json', body: JSON.stringify({msg: '不应请求上传'})});
    if (action === 'answer' && answerFailure) {
      const status = answerFailure; answerFailure = 0;
      return route.fulfill({status, contentType: 'application/json', body: JSON.stringify({msg: status === 409 ? '进度已更新' : '本机保存失败，请重新读取进度。'})});
    }
    if (action === 'state') stateReads++;
    const response = await route.fetch();
    const result = await response.json();
    result.storage = 'postgres';
    result.cloudReadOnly = legacyState === null ? true : undefined;
    result.backgroundSync = legacyState === null ? false : legacyBackgroundSync;
    result.sync = legacyState === null ? null : {state: legacyState, message: '旧版同步状态，不应阻塞学习'};
    await route.fulfill({response, json: result});
  });
  const stateResponse = () => page.waitForResponse(response => response.url().endsWith('/api/learning') && response.request().postDataJSON().action === 'state');
  const settled = () => page.waitForFunction(() => document.querySelector('#daily-content')?.getAttribute('aria-busy') === 'false');
  async function refresh(trigger = () => page.clock.fastForward(30001)) {
    const before = stateReads; const response = stateResponse();
    await trigger(); await response; await settled();
    assert.ok(stateReads > before, 'refresh reads persisted local state');
  }
  async function unchangedQuestion() {
    assert.equal(await page.locator('.daily-card[data-preserved-probe=yes]').count(), 1, 'state refresh preserves the revealed question card');
    assert.equal(await page.getByRole('button', {name: '显示释义', exact: true}).count(), 0);
    assert.equal(await page.locator('.study-meanings').isVisible(), true, 'state refresh preserves revealed meaning');
    assert.equal(await page.getByRole('button', {name: '不熟，再巩固', exact: true}).isEnabled(), true, 'local study remains available');
    assert.equal(await page.locator('.sync-strip, #daily-sync, [data-daily-resolve]').count(), 0, 'no upload controls or cloud conflict warning');
  }
  await page.goto(`http://127.0.0.1:${server.address().port}`, {waitUntil: 'networkidle'});
  await page.locator('#account-button').click();
  await page.locator('#login-username').fill('13800000000'); await page.locator('#login-password').fill('fixture'); await page.locator('#login-submit').click();
  await page.waitForFunction(() => document.querySelector('#account-label').textContent === '后台测试');
  await page.locator('[data-view=books]').click(); await page.locator('[data-book-source=shelf]').click();
  await page.getByRole('button', {name: '开始学习', exact: true}).click();
  await page.locator('[data-daily-mode=new]:enabled').waitFor();
  await page.locator('[data-daily-mode=new]').click();
  await page.getByRole('button', {name: '显示释义', exact: true}).click(); await page.locator('.study-meanings').waitFor();
  await page.locator('.daily-card').evaluate(node => { node.dataset.preservedProbe = 'yes'; });
  await refresh(); await unchangedQuestion();
  for (const state of ['error', 'auth_required', 'permission_required', 'conflict']) {
    legacyState = state; legacyBackgroundSync = state !== 'conflict';
    await refresh(); await unchangedQuestion();
    assert.equal(await page.getByText('旧版同步状态，不应阻塞学习', {exact: true}).count(), 0);
  }
  await refresh(() => page.clock.fastForward(300001)); await unchangedQuestion();
  await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('online'))));
  await refresh(() => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))));
  await unchangedQuestion();
  answerFailure = 503;
  await page.getByRole('button', {name: '不熟，再巩固', exact: true}).click();
  await page.locator('#daily-error').filter({hasText: '本机保存失败'}).waitFor();
  await settled(); await unchangedQuestion();
  await refresh();
  assert.match(await page.locator('#daily-error').innerText(), /本机保存失败/, 'passive refresh does not hide a failed answer');
  const reread = stateResponse();
  await page.getByRole('button', {name: '重新读取进度', exact: true}).click();
  await reread; await settled();
  assert.equal(await page.locator('#daily-error').count(), 0, 'explicit reread clears the failure');
  await unchangedQuestion();
  answerFailure = 409;
  const concurrentRefresh = stateResponse();
  await page.getByRole('button', {name: '不熟，再巩固', exact: true}).click();
  await concurrentRefresh; await settled(); await unchangedQuestion();
  assert.equal(await page.locator('#daily-error').count(), 0, '409 rereads current local progress without cloud conflict choices');
  await mkdir('artifacts', {recursive: true}); await page.screenshot({path: 'artifacts/react-readonly-learning.png', fullPage: true});
  const savedAnswer = page.waitForResponse(response => response.url().endsWith('/api/learning') && response.request().postDataJSON().action === 'answer' && response.status() === 200);
  await page.getByRole('button', {name: '不熟，再巩固', exact: true}).click();
  await savedAnswer; await settled();
  await page.locator('#daily-save-status').waitFor();
  assert.match(await page.locator('#daily-save-status').innerText(), /已保存到本机/);
  assert.equal(actions.filter(action => action === 'answer').length, 3);
  assert.equal(actions.includes('sync'), false, 'initial load, timers, online, visibility and legacy responses never submit sync');
  assert.deepEqual(upstreamWrites, [], 'local answers never upload cloud progress');
  assert.deepEqual(errors, []);
  console.log('READONLY UI PASS: no sync requests or warning strip; legacy sync failures/conflicts do not block study; timer/online/visibility and 409 refresh preserve reveal; answer save failure stays visible until reread; local saving continues');
} finally {
  await browser.close(); await new Promise(resolve => server.close(resolve)); await rm(directory, {recursive: true, force: true});
}
