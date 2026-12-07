import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {createProgressStore} from '../progress.mjs';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const directory = await mkdtemp(join(tmpdir(), 'browser-background-'));
const upstream = async (path, params) => {
  if (path === '/app/login/login') return {status: 200, data: {id: 'background-fixture', nickname: '后台测试', token: 'fixture'}};
  if (path.endsWith('/userBooks')) return {status: 200, data: [{id: 'book', name: '后台测试词书', word_count: 2, pay_status: 0}]};
  if (path.endsWith('/getBookCloudData')) return {status: 200, data: null};
  return {status: 200, data: []};
};
const store = createProgressStore({directory, upstream});
const server = createApp({upstream, progressStore: store, bookLoader: async () => [{word_id: 'native-id', word: 'preserve', full_meaning: '保留'}]});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  let state = 'pending'; let stateReads = 0; let syncCalls = 0; let rejectAnswer = false;
  await page.route('**/api/learning', async route => {
    const action = route.request().postDataJSON().action;
    if (action === 'answer' && rejectAnswer) return route.fulfill({status: 409, contentType: 'application/json', body: JSON.stringify({msg: '进度已更新'})});
    if (action === 'sync') syncCalls++;
    if (action === 'state') stateReads++;
    const response = await route.fetch();
    const result = await response.json();
    result.backgroundSync = true; result.storage = 'postgres';
    result.sync = {state, message: state === 'error' ? '测试断网' : ''};
    await route.fulfill({response, json: result});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`, {waitUntil: 'networkidle'});
  await page.locator('#account-button').click();
  await page.locator('#login-phone').fill('13800000000'); await page.locator('#login-password').fill('fixture'); await page.locator('#login-submit').click();
  await page.waitForFunction(() => document.querySelector('#account-label').textContent === '后台测试');
  await page.locator('[data-view=books]').click(); await page.locator('[data-book-source=shelf]').click();
  await page.getByRole('button', {name: '开始学习', exact: true}).click();
  await page.waitForFunction(() => !document.querySelector('#daily-sync').disabled);
  await page.locator('[data-daily-mode=new]').click(); await page.getByRole('button', {name: '显示释义', exact: true}).click();
  await page.getByRole('button', {name: '不熟，再巩固', exact: true}).waitFor();
  await page.locator('[data-question-heading]').evaluate(node => { node.dataset.preservedProbe = 'yes'; });
  async function refresh() {
    const before = stateReads; await page.clock.fastForward(30001);
    await page.waitForFunction(() => !document.querySelector('#daily-sync').disabled);
    await page.locator('#daily-sync-status').filter({hasText: state === 'error' ? '测试断网' : state === 'auth_required' ? '重新登录' : '后台将在五分钟内同步'}).waitFor();
    assert.ok(stateReads > before, 'background timer reads persisted state');
  }
  await refresh();
  assert.equal(await page.locator('[data-preserved-probe=yes]').count(), 1, 'passive refresh preserves the revealed question component');
  assert.equal(await page.getByRole('button', {name: '显示释义', exact: true}).count(), 0);
  state = 'error'; await refresh(); assert.match(await page.locator('#daily-sync-status').innerText(), /服务器进度已保留并会重试/);
  state = 'auth_required'; await refresh(); await page.getByRole('button', {name: '重新登录', exact: true}).waitFor();
  const before = syncCalls; await page.clock.fastForward(300001);
  await page.waitForFunction(() => !document.querySelector('#daily-sync').disabled);
  assert.equal(syncCalls, before, 'server background mode never submits client timed uploads, including expired credentials');
  state = 'conflict'; rejectAnswer = true;
  await page.getByRole('button', {name: '不熟，再巩固', exact: true}).click();
  await page.getByRole('button', {name: '采用手机/云端进度', exact: true}).waitFor();
  await page.getByRole('button', {name: '采用网页进度', exact: true}).waitFor();
  assert.match(await page.locator('#daily-sync-status').innerText(), /两份已保留/);
  assert.deepEqual(errors, []);
  await mkdir('artifacts', {recursive: true}); await page.screenshot({path: 'artifacts/react-background-conflict.png', fullPage: true});
  console.log('BACKGROUND UI PASS: passive refresh preserves reveal; persisted retry/auth states; no client timed upload; stale answer refresh retains cloud conflict choices');
} finally {
  await browser.close(); await new Promise(resolve => server.close(resolve)); await rm(directory, {recursive: true, force: true});
}
