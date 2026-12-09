import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../server.mjs';
import {ApiError} from '../api.mjs';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';

async function fixture(t) {
  const accounts=new Map([
    ['root_admin',{id:randomUUID(),username:'root_admin',phone:null,password:'admin-pass',role:'admin',disabled:false,created_at:1}],
  ]);
  let registrationOpen=true;
  const progressStore={
    registerAccount:async(identity,password,mode)=>{
      if(!registrationOpen)throw new ApiError('当前已关闭注册',403);
      if(accounts.has(identity))throw new ApiError('账号已注册',409);
      const account={id:randomUUID(),username:mode==='username'?identity:null,phone:mode==='phone'?identity:null,password,role:'user',disabled:false,created_at:2};
      accounts.set(identity,account);return account;
    },
    authenticateAccount:async(identity,password,mode)=>{
      const account=accounts.get(identity);
      if(!account||account.password!==password||account.disabled)throw new ApiError('账号或密码错误',401);
      return {...account,local:true};
    },
    getAccount:async(id)=>[...accounts.values()].find(account=>account.id===id)||null,
    listAccounts:async()=>[...accounts.values()],
    setAccountDisabled:async(id,disabled)=>{const account=[...accounts.values()].find(item=>item.id===id);if(!account)throw new ApiError('本机账号不存在',404);account.disabled=disabled;return account;},
    getRegistrationOpen:async()=>registrationOpen,
    setRegistrationOpen:async(value)=>{registrationOpen=value;return value;},
    getRecentBook:async()=>({id:'',name:''}),listCachedBooks:async()=>[],
  };
  const server=createApp({upstream:async()=>({status:200,data:null}),progressStore});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const client=()=>{let cookie='';return async(method,path,body)=>{
    const response=await fetch(origin+path,{method,headers:{origin,cookie,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return {response,body:await response.json()};
  };};
  return {client};
}

test('admin APIs reject anonymous and regular users, and allow admins',async t=>{
  const {client}=await fixture(t),anonymous=client(),admin=client(),user=client();
  for(const [method,path,body] of [
    ['GET','/api/admin/users'],['GET','/api/admin/settings'],
    ['PATCH','/api/admin/users/id:user',{disabled:true}],['PUT','/api/admin/settings',{registrationOpen:false}],
  ]) assert.equal((await anonymous(method,path,body)).response.status,403);
  assert.equal((await user('POST','/api/register',{username:'learner_1',password:'user-pass-1'})).response.status,200);
  assert.equal((await user('GET','/api/admin/users')).response.status,403);
  assert.equal((await admin('POST','/api/login',{username:'root_admin',password:'admin-pass'})).response.status,200);
  const listing=await admin('GET','/api/admin/users');
  assert.equal(listing.response.status,200);
  assert.deepEqual(Object.keys(listing.body.users[0]).sort(),['createdAt','disabled','id','role','username']);
  assert.ok(listing.body.users.every(row=>!Object.hasOwn(row,'phone')&&!Object.hasOwn(row,'userPhone')));
  assert.deepEqual((await admin('GET','/api/admin/settings')).body,{registrationOpen:true});
});

test('admin can disable account and disabled user cannot log in',async t=>{
  const {client}=await fixture(t),admin=client(),user=client(),login=client();
  const administrator=await admin('POST','/api/login',{username:'root_admin',password:'admin-pass'});
  const learner=await user('POST','/api/register',{username:'learner_1',password:'user-pass-1'});
  assert.equal(learner.response.status,200);
  assert.equal((await admin('PATCH',`/api/admin/users/${administrator.body.user.id}`,{disabled:true})).response.status,400);
  const result=await admin('PATCH',`/api/admin/users/${learner.body.user.id}`,{disabled:true});
  assert.equal(result.response.status,200);assert.equal(result.body.user.disabled,true);
  assert.equal((await user('GET','/api/session')).response.status,401);
  assert.equal((await login('POST','/api/login',{username:'learner_1',password:'user-pass-1'})).response.status,401);
  assert.equal((await admin('PATCH',`/api/admin/users/${learner.body.user.id}`,{disabled:false})).body.user.disabled,false);
  assert.equal((await login('POST','/api/login',{username:'learner_1',password:'user-pass-1'})).response.status,200);
});

test('closed registration blocks new usernames and legacy phone registrations',async t=>{
  const {client}=await fixture(t),admin=client(),newUsername=client(),oldPhone=client();
  await admin('POST','/api/login',{username:'root_admin',password:'admin-pass'});
  assert.deepEqual((await admin('PUT','/api/admin/settings',{registrationOpen:false})).body,{registrationOpen:false});
  assert.equal((await newUsername('POST','/api/register',{username:'new_user',password:'user-pass-1'})).response.status,403);
  assert.equal((await oldPhone('POST','/api/register',{phone:'13800000000',password:'user-pass-1'})).response.status,403);
});

test('promotion script validates usernames and requires DATABASE_URL',()=>{
  const cwd=new URL('..',import.meta.url);
  const invalid=spawnSync(process.execPath,['scripts/promote-admin.mjs','bad-name'],{cwd,encoding:'utf8'});
  assert.equal(invalid.status,2);assert.match(invalid.stderr,/Usage: node scripts\/promote-admin\.mjs <username>/);
  const missingDatabase=spawnSync(process.execPath,['scripts/promote-admin.mjs','valid_user'],{cwd,env:{...process.env,DATABASE_URL:''},encoding:'utf8'});
  assert.equal(missingDatabase.status,2);assert.match(missingDatabase.stderr,/DATABASE_URL is required/);
});
