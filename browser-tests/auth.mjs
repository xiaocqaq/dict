import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
import {createApp} from '../server.mjs';
const server=createApp({upstream:async()=>({status:200,data:[]})});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const page=await browser.newPage();let release;const gate=new Promise(r=>{release=r;});
 await page.route('**/api/session',async route=>{await gate;await route.fulfill({contentType:'application/json',body:JSON.stringify({user:null})});});
 await page.route('**/api/login',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({user:{id:'slow',nickname:'慢网登录'}})}));
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('#account-button').click();await page.locator('#login-phone').fill('13800000000');await page.locator('#login-password').fill('mock');await page.locator('#login-submit').click();await page.getByText('选一本词书开始',{exact:true}).waitFor();release();await page.waitForLoadState('networkidle');assert.equal(await page.getByText('账号状态读取失败',{exact:true}).count(),0);assert.equal(await page.locator('#account-label').textContent(),'慢网登录');await page.close();
 const guest=await browser.newPage();let calls=0;await guest.route('**/api/call',route=>{calls++;return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({msg:'此查询需要登录'})});});
 await guest.goto(origin+'/#search?kind=word&q=restricted',{waitUntil:'networkidle'});await guest.getByRole('button',{name:'关闭弹窗',exact:true}).click();await guest.getByText('此查询需要登录',{exact:true}).waitFor();await guest.waitForTimeout(500);assert.equal(calls,1,'guest 401 must not remount or retry');assert.equal(await guest.locator('dialog').count(),0);await guest.close();console.log('AUTH RACES PASS: stale initial session cannot override successful login; guest 401 stays at one request');
}finally{await browser.close();await new Promise(r=>server.close(r));}