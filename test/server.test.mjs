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
  const server = createApp({upstream,...extra});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`; let cookie='';
  return {origin, async request(path,body,headers={}) {
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{cookie,origin,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const next=response.headers.get('set-cookie'); if(next) cookie=next.split(';')[0];
    return {response,body:await response.json(),cookie};
  }};
}
test('login rotates session, keeps token private, reuses original credentials and logs out', async t => {
  const calls=[];
  const h=await harness(t,async(path,params,s)=>{calls.push({path,params,user:s.user}); return path.endsWith('/login')?{status:200,data:{id:42,nickname:'学习者',token:'private-token'}}:{status:200,data:[]};});
  const guest=await h.request('/api/session');
  const login=await h.request('/api/login',{mode:'password',phone:'13800000000',password:'a&b+中文'});
  assert.equal(login.response.status,200); assert.notEqual(login.cookie,guest.cookie);
  assert.match(login.response.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  assert.equal(login.body.user.id,42); assert.equal(login.body.user.token,undefined);
  assert.deepEqual(calls[0].params,{userphone:'13800000000',password:'a&b+中文'});
  await h.request('/api/call',{name:'myBooks',params:{type:'1',page:1,size:10}},{cookie:'other=value; '+login.cookie});
  assert.equal(calls.at(-1).user.token,'private-token');
  const logged=await h.request('/api/session'); assert.equal(logged.body.user.id,42);
  await h.request('/api/logout',{});
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('code login routes correctly and status1001 expires session',async t=>{
  const h=await harness(t,async(path,params)=>{if(path.endsWith('/codeLogin')) {assert.deepEqual(params,{phone:'13800000000',code:'123456'});return {status:200,data:{id:1,token:'t'}};} return {status:1001,msg:'expired'};});
  assert.equal((await h.request('/api/login',{mode:'code',phone:'13800000000',code:'123456'})).response.status,200);
  assert.equal((await h.request('/api/call',{name:'myBooks',params:{}})).response.status,401);
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('SMS uses the active APK login flow and preserves upstream errors',async t=>{
  const calls=[];let accepted=true;
  const h=await harness(t,async(path,params)=>{calls.push({path,params});return path==='/app/sms/send'&&params.action==='login'?{status:accepted?200:500,msg:accepted?'ok':'短信服务暂不可用',data:null}:{status:500,msg:'发送失败'};});
  const sent=await h.request('/api/sms',{phone:'13800000000'});
  assert.equal(sent.response.status,200);
  assert.deepEqual(calls[0],{path:'/app/sms/send',params:{phone:'13800000000',action:'login'}});
  accepted=false;const failed=await h.request('/api/sms',{phone:'13900000000'});
  assert.equal(failed.response.status,400);assert.equal(failed.body.msg,'短信服务暂不可用');
});
test('CSRF, login validation, unauthorized access and SMS throttling',async t=>{
  let calls=0;const h=await harness(t,async()=>{calls++;return {status:200,data:null};});
  assert.equal((await h.request('/api/call',{name:'searchWord',params:{}},{origin:'https://evil.example'})).response.status,403);
  assert.equal((await h.request('/api/call',{name:'myBooks',params:{}})).response.status,401);
  assert.equal((await h.request('/api/login',{mode:'password',phone:'123',password:'x'})).response.status,400);
  assert.equal(calls,0);
  assert.equal((await h.request('/api/sms',{phone:'13800000000'})).response.status,200);
  assert.equal((await h.request('/api/sms',{phone:'13800000000'})).response.status,429);
  assert.equal(calls,1);
});
test('proxy rate limits accept only explicitly trusted loopback IP headers', async t => {
  const body={mode:'password',phone:'13800000000',password:'x'};
  for (const trustProxy of [false,true]) {
    const h=await harness(t,async()=>({status:400,msg:'invalid'}),{trustProxy});
    for(let i=0;i<10;i++) assert.equal((await h.request('/api/login',body,{'x-real-ip':'192.0.2.1'})).response.status,400);
    assert.equal((await h.request('/api/login',body,{'x-real-ip':'192.0.2.1'})).response.status,429);
    assert.equal((await h.request('/api/login',body,{'x-real-ip':'192.0.2.2'})).response.status,trustProxy?400:429);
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
    if(path.endsWith('/login'))return{status:200,data:{id:params.password,token:params.password}};
    started();return new Promise(r=>release=r);
  });
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'A'});
  const old=h.request('/api/call',{name:'myBooks',params:{}});await pending;
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'B'});
  release({status:1001,msg:'old session'});const stale=await old;assert.equal(stale.response.status,409);assert.equal(stale.response.headers.get('set-cookie'),null);
  assert.equal((await h.request('/api/session')).body.user.id,'B');
});
test('late login cannot resurrect a logged-out session',async t=>{
  let release;let started;const pending=new Promise(r=>started=r);
  const h=await harness(t,async(path)=>{if(path.endsWith('/login')){started();return new Promise(r=>release=r);}return{status:200};});
  await h.request('/api/session');
  const login=h.request('/api/login',{mode:'password',phone:'13800000000',password:'A'});await pending;
  await h.request('/api/logout',{});release({status:200,data:{id:'A',token:'token'}});
  assert.equal((await login).response.status,409);assert.equal((await h.request('/api/session')).body.user,null);
});
test('sessions expire and logout succeeds even when upstream is unavailable',async t=>{
  let now=0;const h=await harness(t,async(path)=>{if(path.endsWith('/login'))return {status:200,data:{id:1,token:'t'}};throw new Error('offline');},{clock:()=>now});
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'x'});
  now=13*3600000;assert.equal((await h.request('/api/session')).body.user,null);
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'x'});
  assert.equal((await h.request('/api/logout',{})).response.status,200);
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('expired authorization while loading a book clears the login session', async t => {
  const h = await harness(t, async () => ({status:200,data:{id:'expired-user',token:'secret'}}), {bookLoader:async()=>{throw new ApiError('登录已过期',401);}});
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'x'});
  assert.equal((await h.request('/api/learning',{book_id:'C4',action:'state'})).response.status,401);
  assert.equal((await h.request('/api/session')).body.user,null);
});
test('book shelf changes require login and preserve original fields and upstream failures',async t=>{
  const calls=[]; const h=await harness(t,async(path,params,s)=>{
    calls.push({path,params,user:s.user});
    if(path.endsWith('/login'))return {status:200,data:{id:7,token:'private'}};
    return path.endsWith('/delUserBook')?{status:500,msg:'移除失败'}:{status:200,data:null};
  });
  for(const name of ['addUserBook','delUserBook','userBookData','getBookCloudData','bookFileUrl']) {
    assert.equal((await h.request('/api/call',{name,params:{book_id:'42'}})).response.status,401);
  }
  assert.equal(calls.length,0);
  await h.request('/api/login',{mode:'password',phone:'13800000000',password:'x'});
  assert.equal((await h.request('/api/call',{name:'addUserBook',params:{book_id:'42'}})).body.status,200);
  assert.deepEqual(calls.at(-1),{path:'/app/bookShelf/addUserBook',params:{book_id:'42'},user:{id:7,token:'private'}});
  const failed=await h.request('/api/call',{name:'delUserBook',params:{book_id:42}});
  assert.equal(failed.body.status,500);assert.equal(failed.body.msg,'移除失败');
  assert.deepEqual(calls.at(-1).params,{book_id:42});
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
