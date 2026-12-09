import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createApp} from '../server.mjs';

const server = createApp();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
  await page.addInitScript(() => {
    const fetchPage = window.fetch;
    window.studyReads = 0;
    window.fetch = (url, init) => {
      if (String(url).endsWith('/api/learning') && JSON.parse(init.body).action === 'state') window.studyReads++;
      return fetchPage(url, init);
    };
  });
  page.setDefaultTimeout(5000);
  const books = Array.from({length: 25}, (_, i) => ({id: `b${i + 1}`, name: `测试词书 ${i + 1}`, local: true}));
  const restore = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  const state = {date: '2026-12-09', dailyNum: 10, total: 25, learned: 0, todayLearned: 0, newRemaining: 10, reviewDue: 0, summaryCount: 0,
    current: {wordId: 'w1', type: 'SPELL', stage: 'new', word: {word_id: 'w1', word: 'audit', full_meaning: '审计'}}};
  let answers = 0;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.postDataJSON() || {};
    let json = {};
    if (path === '/api/session') json = {user: {id: 'u', local: true, nickname: '学员', lastBookId: 'b1', lastBookName: books[0].name}};
    else if (path === '/api/local-books') { await restore.promise; json = {books}; }
    else if (path === '/api/call') json = {status: 200, data: body.name === 'myBooks' ? books : []};
    else if (path === '/api/learning') {
      if (body.action === 'state') {
        const snapshot = answers ? {revision: 2, learning: {...state, current: null, todayLearned: 1}} : {revision: 1, learning: state};
        if (body.passive) await refresh.promise;
        json = snapshot;
      } else if (body.action === 'answer') {
        answers++;
        assert.equal(body.answerText, 'audit');
        json = {revision: 2, learning: {...state, current: null, todayLearned: 1}};
      }
    }
    await route.fulfill({json});
  });
  const waitFor = (path, predicate = () => true) => page.waitForResponse(response => new URL(response.url()).pathname === path && predicate(response.request().postDataJSON()));
  await page.goto(`${origin}/#books`);
  const cards = page.locator('.book-card');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 20);
  await page.getByRole('button', {name: '下一页'}).click();
  await page.getByText('第 2 页', {exact: true}).waitFor();
  assert.equal(await cards.count(), 5);
  assert.match(await cards.last().innerText(), /测试词书 25/);
  assert.equal(await page.getByRole('button', {name: '下一页'}).isDisabled(), true);

  await cards.last().getByRole('button', {name: /开始学习|继续学习/}).click();
  await page.getByRole('button', {name: '继续学习', exact: true}).waitFor();
  const restored = waitFor('/api/local-books');
  restore.resolve();
  await restored;
  const heading = page.locator('#daily-book-name');
  assert.equal(await heading.innerText(), '测试词书 25');
  await page.getByRole('button', {name: '继续学习', exact: true}).click();
  const input = page.locator('#daily-answer');
  await input.fill('aud');
  const poll = page.waitForRequest(request => new URL(request.url()).pathname === '/api/learning' && request.postDataJSON()?.passive);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await poll;
  assert.equal(await input.isEnabled(), true);
  assert.equal(await input.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('End');
  await page.keyboard.type('it');
  assert.equal(await input.inputValue(), 'audit');
  const answered = waitFor('/api/learning', body => body?.action === 'answer');
  await input.press('Enter');
  await answered;
  await input.waitFor({state: 'hidden'});
  const late = waitFor('/api/learning', body => body?.passive);
  refresh.resolve();
  await late;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('button', {name: '继续学习', exact: true}).count(), 0, 'a late background read cannot bring back an answered question');
  await page.getByRole('link', {name: '探索单词'}).click();
  await page.locator('#view-search').waitFor();
  const hiddenReads = await page.evaluate(() => {
    const before = window.studyReads;
    window.dispatchEvent(new Event('online'));
    return window.studyReads - before;
  });
  assert.equal(hiddenReads, 0, 'hidden study page does not refresh when the network returns');
  assert.equal(answers, 1);
  for (const rect of await page.locator('.theme-option').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))) {
    assert.ok(rect.width >= 44 && rect.height >= 44, 'mobile theme controls have 44px touch targets');
  }
  console.log('LEARNING UI PASS: local shelf paging, delayed restore, background read during typing and save, mobile targets');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
