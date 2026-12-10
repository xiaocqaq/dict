import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { createApp } from '../server.mjs';
import { buildRequest, decodeResponse, validateParams, callUpstream, publicUser } from '../api.mjs';
import {ApiError} from '../api.mjs';

test('APK encrypted envelope, including encrypted=false, decodes UTF-8', () => {
  const clear = {status:200, data:{word:'learn', trs:'学习'}};
  const cipher = createCipheriv('aes-256-cbc', Buffer.from('d89eb2a8d78e5f6ad7e21cc90c04e4f8'), Buffer.from('d89eb2a8d78e5f6a'));
  const data = Buffer.concat([cipher.update(JSON.stringify(clear)), cipher.final()]).toString('base64');
  assert.deepEqual(decodeResponse({encrypted:false,data}),clear);
  assert.deepEqual(decodeResponse(clear),clear);
});
test('original protocol uses server-held uid and token in header and form', () => {
  const {url,options} = buildRequest('/app/search/word',{key:'学习 & learn',uid:'evil',token:'evil'}, {deviceId:'device',user:{id:7,token:'secret'}},123);
  const p = new URLSearchParams(options.body);
  assert.equal(url.origin,'https://cigendanci.cn');
  assert.equal(p.get('key'),'学习 & learn');
  assert.equal(p.get('uid'),'7'); assert.equal(p.get('token'),'secret');
  assert.equal(p.get('timestamp'),'123'); assert.equal(options.headers.token,'secret');
});
test('arbitrary routes, credentials and invalid pagination are rejected', () => {
  for (const name of ['toString','__proto__','https://evil.example']) assert.throws(() => validateParams(name,{}));
  assert.throws(() => validateParams('searchWord',{token:'x'}));
  assert.throws(() => validateParams('searchWord',{size:101}));
  assert.throws(() => validateParams('searchWord',{key:{x:1}}));
  assert.deepEqual(validateParams('searchWord',{key:'learn',page:1,size:12}),{key:'learn',page:1,size:12});
});
test('APK SerializedName fields normalize user information without exposing token', () => {
  assert.deepEqual(publicUser({id:'1',display_id:'D1',nickname:'词友',phone:'13800000000',member_level:2,status_text:'会员',vip_expired_time:123,token:'secret'}), {id:'1',displayId:'D1',nickname:'词友',userPhone:'13800000000',memberLevel:2,membershipStatus:'会员',vipExpiredTime:123});
});
test('upstream transport errors are sanitized', async () => {
  await assert.rejects(callUpstream('/app/search/word',{}, {deviceId:'d'},async()=>{throw new Error('private secret');}),e=>e.status===502 && !e.message.includes('secret'));
});

async function harness(t, upstream, extra={}) {
  const accounts=new Map();
  const progressStore={
    registerAccount:async(phone,password)=>{if(accounts.has(phone))throw new ApiError('该手机号已注册，请直接登录',409);const account={id:`local:${phone}`,phone,nickname:phone,local:true,lastBookId:'',lastBookName:''};accounts.set(phone,{password,account});return account;},
    authenticateAccount:async(phone,password)=>{const item=accounts.get(phone);if(!item||item.password!==password)throw new ApiError('手机号或密码错误',401);return item.account;},
    getRecentBook:async()=>({id:'',name:''}),listCachedBooks:async()=>[],
    ...extra.progressStore,
  };
  const server = createApp({upstream,...extra,progressStore});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`; let cookie='';
  return {origin, async request(path,body,headers={}) {
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{cookie,origin,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const next=response.headers.get('set-cookie'); if(next) cookie=next.split(';')[0];
    return {response,body:await response.json(),cookie};
  }};
}
test('local registration and password login rotate session; upstream calls stay anonymous', async t => {
  const calls=[];
  const h=await harness(t,async(path,params,s)=>{calls.push({path,params,user:s.user});return {status:200,data:[]};});
  const guest=await h.request('/api/session');
  const registered=await h.request('/api/register',{mode:'password',phone:'13800000000',password:'a&b+中文密码'});
  assert.equal(registered.response.status,200); assert.notEqual(registered.cookie,guest.cookie);
  assert.match(registered.response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  assert.equal(registered.body.user.local,true); assert.equal(registered.body.user.token,undefined);
  const login=await h.request('/api/login',{mode:'password',phone:'13800000000',password:'a&b+中文密码'});
  assert.equal(login.response.status,200);assert.notEqual(login.cookie,registered.cookie);
  assert.equal(calls.length,0,'registration and login must not call upstream');
  assert.equal((await h.request('/api/session',undefined,{cookie:registered.cookie})).body.user,null);
  await h.request('/api/call',{name:'searchWord',params:{key:'learn'}},{cookie:'other=value; '+login.cookie});
  assert.equal(calls.at(-1).user,null);
  const logged=await h.request('/api/session',undefined,{cookie:login.cookie}); assert.equal(logged.body.user.id,'local:13800000000');
  await h.request('/api/logout',{},{cookie:login.cookie});
  assert.equal((await h.request('/api/session',undefined,{cookie:login.cookie})).body.user,null);
});
test('password login rejects bad credentials; anonymous upstream auth failure does not expose or clear local identity',async t=>{
  const h=await harness(t,async(path,params,s)=>{assert.equal(s.user,null);return {status:1001,msg:'expired'};});
  await h.request('/api/register',{phone:'13800000000',password:'password-1'});
  assert.equal((await h.request('/api/login',{phone:'13800000000',password:'wrong-pass'})).response.status,401);
  assert.equal((await h.request('/api/login',{mode:'code',phone:'13800000000',code:'123456'})).response.status,400);
  const result=await h.request('/api/call',{name:'searchWord',params:{key:'learn'}});
  assert.equal(result.response.status,502);assert.equal((await h.request('/api/session')).body.user.local,true);
});
test('recent book selection is stored per local account',async t=>{
  const recent=new Map();const h=await harness(t,async()=>({status:200,data:[]}),{
    bookLoader:async id=>[{word_id:'1',word:id}],
    progressStore:{setRecentBook:async(user,id,name)=>recent.set(user,{id,name}),getRecentBook:async user=>recent.get(user)||{id:'',name:''}},
  });
  const a=await h.request('/api/register',{phone:'13800000000',password:'password-A'});
  const b=await h.request('/api/register',{phone:'13900000000',password:'password-B'},{cookie:''});
  await h.request('/api/book-words',{book_id:'book-a',book_name:'词书 A'},{cookie:a.cookie});
  assert.equal((await h.request('/api/session',undefined,{cookie:b.cookie})).body.user.lastBookId,'');
  await h.request('/api/book-words',{book_id:'book-b',book_name:'词书 B'},{cookie:b.cookie});
  const recentA=await h.request('/api/session',undefined,{cookie:a.cookie});
  const recentB=await h.request('/api/session',undefined,{cookie:b.cookie});
  assert.deepEqual([recentA.body.user.lastBookId,recentA.body.user.lastBookName],['book-a','词书 A']);
  assert.deepEqual([recentB.body.user.lastBookId,recentB.body.user.lastBookName],['book-b','词书 B']);
});
test('CSRF, local registration validation, unauthorized access and password throttling',async t=>{
  let calls=0;const h=await harness(t,async()=>{calls++;return {status:200,data:null};});
  assert.equal((await h.request('/api/call',{name:'searchWord',params:{}},{origin:'https://evil.example'})).response.status,403);
  assert.equal((await h.request('/api/call',{name:'myBooks',params:{}})).response.status,401);
  assert.equal((await h.request('/api/local-books')).response.status,401);
  assert.equal((await h.request('/api/book-words',{book_id:'book'})).response.status,401);
  assert.equal((await h.request('/api/register',{mode:'password',phone:'123',password:'x'})).response.status,400);
  assert.equal((await h.request('/api/register',{phone:'13800000000',password:'short'})).response.status,400);
  assert.equal((await h.request('/api/sms',{phone:'13800000000'})).response.status,404);
  assert.equal(calls,0);
  for(let i=0;i<10;i++) assert.equal((await h.request('/api/login',{phone:'13800000000',password:'bad'})).response.status,401);
  assert.equal((await h.request('/api/login',{phone:'13800000000',password:'bad'})).response.status,429);
  assert.equal(calls,0);
});
test('proxy rate limits accept only explicitly trusted loopback IP headers', async t => {
  const body={mode:'password',phone:'13800000000',password:'x'};
  for (const trustProxy of [false,true]) {
    const h=await harness(t,async()=>({status:400,msg:'invalid'}),{trustProxy});
    for(let i=0;i<10;i++) assert.equal((await h.request('/api/login',body,{'x-real-ip':'192.0.2.1'})).response.status,401);
    assert.equal((await h.request('/api/login',body,{'x-real-ip':'192.0.2.1'})).response.status,429);
    assert.equal((await h.request('/api/login',{...body,phone:'13900000000'},{'x-real-ip':'192.0.2.2'})).response.status,trustProxy?401:429);
  }
});
test('session allocation is bounded before assigning a cookie', async t => {
  const h=await harness(t,async()=>({status:200}));
  const unknown=await h.request('/api/unknown'); assert.equal(unknown.response.status,404);assert.equal(unknown.response.headers.get('set-cookie'),null);
  for(let i=0;i<120;i++) assert.equal((await h.request('/api/session',undefined,{cookie:''})).response.status,200);
  const denied=await h.request('/api/session',undefined,{cookie:''});assert.equal(denied.response.status,429);assert.equal(denied.response.headers.get('set-cookie'),null);
});
test('old unauthorized responses cannot invalidate a newer login', async t=>{
  let release;let started;const pending=new Promise(r=>started=r);
  const h=await harness(t,async(path,params)=>{
    started();return new Promise(r=>release=r);
  });
  await h.request('/api/register',{phone:'13800000000',password:'password-A'});
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'password-A'});
  const old=h.request('/api/call',{name:'searchWord',params:{key:'learn'}});await pending;
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'password-A'});
  release({status:1001,msg:'old session'});const stale=await old;assert.equal(stale.response.status,409);assert.equal(stale.response.headers.get('set-cookie'),null);
  assert.equal((await h.request('/api/session')).body.user.id,'local:13800000000');
});
test('late login cannot resurrect a logged-out session',async t=>{
  let release;let started;const pending=new Promise(r=>started=r);
  const h=await harness(t,async()=>({status:200}),{progressStore:{
    registerAccount:async(phone)=>({id:`local:${phone}`,phone,local:true}),
    authenticateAccount:async(phone)=>{started();return new Promise(resolve=>{release=()=>resolve({id:`local:${phone}`,phone,local:true});});},
    getRecentBook:async()=>({id:'',name:''}),listCachedBooks:async()=>[],
  }});
  await h.request('/api/session');
  const login=h.request('/api/login',{mode:'password',phone:'13800000000',password:'A'});await pending;
  await h.request('/api/logout',{});release();
  assert.equal((await login).response.status,409);assert.equal((await h.request('/api/session')).body.user,null);
});
test('sessions expire and logout succeeds even when upstream is unavailable',async t=>{
  let now=0;const h=await harness(t,async()=>{throw new Error('offline');},{clock:()=>now});
  await h.request('/api/register',{phone:'13800000000',password:'password-1'});
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'password-1'});
  now=13*3600000;assert.equal((await h.request('/api/session')).body.user,null);
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'password-1'});
  assert.equal((await h.request('/api/logout',{})).response.status,200);
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('active sessions keep a browser-session cookie and expire after 12 hours idle', async t => {
  let now = 0;
  const h = await harness(t, async () => ({status: 200}), {clock: () => now});
  await h.request('/api/register', {phone: '13800000000', password: 'password-1'});
  const login = await h.request('/api/login', {mode: 'password', phone: '13800000000', password: 'password-1'});
  assert.ok(login.response.headers.get('set-cookie').includes('HttpOnly; SameSite=Strict; Path=/'));
  assert.doesNotMatch(login.response.headers.get('set-cookie'), /(?:Max-Age|Expires)=/i);
  now = 11 * 60 * 60 * 1000;
  const active = await h.request('/api/session');
  assert.equal(active.body.user.id, 'local:13800000000');
  assert.equal(active.response.headers.get('set-cookie'), null);
  assert.equal(active.cookie, login.cookie);
  now = 13 * 60 * 60 * 1000;
  assert.equal((await h.request('/api/session')).body.user.id, 'local:13800000000');
  now = 26 * 60 * 60 * 1000;
  assert.equal((await h.request('/api/session')).body.user, null);
});
test('expired authorization while loading a book clears the login session', async t => {
  const h = await harness(t, async () => ({status:200}), {bookLoader:async()=>{throw new ApiError('登录已过期',401);}});
  await h.request('/api/register',{phone:'13800000000',password:'password-1'});
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'password-1'});
  assert.equal((await h.request('/api/learning',{book_id:'C4',action:'state'})).response.status,401);
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('local accounts cannot use original service shelf or cloud-progress APIs',async t=>{
  const calls=[]; const h=await harness(t,async(path,params,s)=>{
    calls.push({path,params,user:s.user});
    return {status:200,data:null};
  });
  for(const name of ['addUserBook','delUserBook','userBookData','getBookCloudData','bookFileUrl']) {
    assert.equal((await h.request('/api/call',{name,params:{book_id:'42'}})).response.status,401);
  }
  assert.equal(calls.length,0);
  await h.request('/api/register',{phone:'13800000000',password:'password-1'});
  for(const name of ['addUserBook','delUserBook','userBookData','getBookCloudData','bookFileUrl']) {
    assert.equal((await h.request('/api/call',{name,params:{book_id:'42'}})).response.status,400);
  }
  assert.equal(calls.length,0);
});
test('book operations reject missing or malformed ids and arbitrary snapshot registration',()=>{
  for(const name of ['addUserBook','delUserBook','userBookData','getBookCloudData','bookFileUrl']) {
    for(const params of [{},{book_id:''},{book_id:'../1'},{book_id:0},{book_id:-1},{book_id:'a/b'},{book_id:NaN},{book_id:Infinity}]) assert.throws(()=>validateParams(name,params));
    assert.deepEqual(validateParams(name,{book_id:'42'}),{book_id:'42'});
    assert.deepEqual(validateParams(name,{book_id:'20250529_CET-4_DGCH_Rand_1'}),{book_id:'20250529_CET-4_DGCH_Rand_1'});
    assert.deepEqual(validateParams(name,{book_id:'C4'}),{book_id:'C4'});
  }
  assert.throws(()=>validateParams('addBookData',{book_id:'42',path:'anything',source:1,version:1}));
});
