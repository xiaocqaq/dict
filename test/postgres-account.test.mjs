import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresStorage} from '../postgres.mjs';
import {createProgressStore} from '../progress.mjs';
import {createApp} from '../server.mjs';
import {emptySnapshot} from '../snapshot.mjs';

function fakePool() {
  const accounts=new Map(),records=new Map(),calls=[],hooks={};let registrationOpen=true;
  async function query(channel,sql,values=[]) {
    sql=sql.trim();calls.push({channel,sql,values});
    if(sql==='COMMIT')return{command:'COMMIT',rows:[],rowCount:0};
    if(sql.startsWith('SELECT book_id FROM rootwords_books'))return{rows:[{book_id:'cached-book'}],rowCount:1};
    if(sql.includes("SELECT value FROM rootwords_settings WHERE name = 'registration_open'"))return{rows:[{value:registrationOpen}],rowCount:1};
    if(sql.includes("UPDATE rootwords_settings SET value = $1 WHERE name = 'registration_open'")){registrationOpen=values[0];return{rows:[],rowCount:1};}
    if(sql.startsWith("UPDATE rootwords_accounts SET role = 'admin'"))return{rows:[],rowCount:1};
    if(sql.startsWith('INSERT INTO rootwords_accounts')) {
      const [accountId,identity,passwordSalt,passwordHash,lastBookId]=values;
      const isUsername=sql.includes('(id, username,');
      const key=identity.toLowerCase();
      if([...accounts.values()].some(row=>isUsername?row.username?.toLowerCase()===key:row.phone===identity))return{rows:[],rowCount:0};
      const row={id:accountId,phone:isUsername?null:identity,username:isUsername?identity:null,role:'user',disabled:false,auth_version:0,password_salt:passwordSalt,password_hash:passwordHash,last_book_id:lastBookId,last_book_name:lastBookId};
      accounts.set(accountId,row);return{rows:[row],rowCount:1};
    }
    if(sql.startsWith('SELECT id, phone, username, role, disabled, password_salt, password_hash')) {
      const row=[...accounts.values()].find(account=>sql.includes('lower(username)')?account.username?.toLowerCase()===values[0].toLowerCase():account.phone===values[0]);
      return{rows:row?[{...row}]:[],rowCount:row?1:0};
    }
    if(sql.startsWith('SELECT id, username, phone, role, disabled, auth_version')||sql.startsWith('SELECT disabled, auth_version, password_salt, password_hash')) {
      const row=accounts.get(values[0]);return{rows:row?[{...row}]:[],rowCount:row?1:0};
    }
    if(sql.startsWith('UPDATE rootwords_accounts SET\n')) {
      const [id,username,salt,digest,version]=values;const row=accounts.get(id);
      hooks.beforeAccountUpdate?.(row);
      assert.match(sql,/WHERE id = .+ AND NOT disabled AND auth_version =/);
      if(!row||row.disabled||row.auth_version!==version)return{rows:[],rowCount:0};
      if(username!==null&&[...accounts.values()].some(other=>other!==row&&other.username?.toLowerCase()===username.toLowerCase())) {
        throw Object.assign(new Error('duplicate username'),{code:'23505',constraint:'rootwords_accounts_username_unique'});
      }
      if(username!==null)row.username=username;
      if(digest!==null)Object.assign(row,{password_salt:salt,password_hash:digest,auth_version:version+1});
      return{rows:[{...row}],rowCount:1};
    }
    if(sql.startsWith('INSERT INTO rootwords_progress')) {records.set(`${values[0]}:${values[1]}`,JSON.parse(values[2]));return{rows:[],rowCount:1};}
    if(sql.startsWith('SELECT record FROM rootwords_progress')) {const record=records.get(`${values[0]}:${values[1]}`);return{rows:record?[{record}]:[],rowCount:record?1:0};}
    if(sql.startsWith('UPDATE rootwords_accounts SET last_book_id')) {
      const row=accounts.get(values[0]);if(!row)return{rows:[],rowCount:0};
      row.last_book_id=values[1];row.last_book_name=values[2];return{rows:[],rowCount:1};
    }
    if(sql.startsWith('SELECT last_book_id, last_book_name')) {
      const row=accounts.get(values[0]);
      return{rows:row?[{last_book_id:row.last_book_id,last_book_name:row.last_book_name}]:[],rowCount:row?1:0};
    }
    return{rows:[],rowCount:1};
  }
  const client={query:(sql,values)=>query('client',sql,values),release(){}};
  return{accounts,calls,hooks,pool:{query:(sql,values)=>query('pool',sql,values),connect:async()=>client,end:async()=>{}}};
}

test('PostgreSQL local accounts hash passwords, reject duplicates, and isolate recent books',async t=>{
  const {pool,accounts,calls}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  const alice=await storage.registerAccount('13800000000','correct-horse-1');
  assert.equal(alice.local,true);assert.equal(alice.lastBookId,'cached-book');
  assert.equal(alice.password_hash,undefined);assert.equal(alice.password_salt,undefined);
  const row=accounts.get(alice.id);assert.notEqual(row.password_hash.toString(),'correct-horse-1');
  assert.equal(row.password_hash.length,64);assert.equal(row.password_salt.length,16);
  await assert.rejects(storage.registerAccount('13800000000','correct-horse-1'),error=>error.status===409);
  await assert.rejects(storage.authenticateAccount('13800000000','wrong-password'),error=>error.status===401);
  await assert.rejects(storage.authenticateAccount('13900000000','wrong-password'),error=>error.status===401);
  assert.equal((await storage.authenticateAccount('13800000000','correct-horse-1')).id,alice.id);
  assert.equal((await storage.authenticateAccount('13800000000','correct-horse-1','username')).id,alice.id);
  await assert.rejects(storage.registerAccount('13800000000','correct-horse-1','username'),error=>error.status===400);
  const username=await storage.registerAccount('New_User','correct-horse-1','username');
  assert.equal((await storage.authenticateAccount('new_user','correct-horse-1','username')).id,username.id);
  await assert.rejects(storage.registerAccount('NEW_USER','correct-horse-1','username'),error=>error.status===409);
  const bob=await storage.registerAccount('13900000000','correct-horse-1');
  assert.notDeepEqual(accounts.get(bob.id).password_salt,row.password_salt);
  assert.notDeepEqual(accounts.get(bob.id).password_hash,row.password_hash);
  await storage.setRecentBook(alice.id,'book-a','词书 A');
  assert.deepEqual(await storage.getRecentBook(alice.id),{id:'book-a',name:'词书 A'});
  assert.deepEqual(await storage.getRecentBook(bob.id),{id:'cached-book',name:'cached-book'});
  assert.ok(calls.filter(call=>call.sql.startsWith('INSERT INTO rootwords_accounts')).every(call=>call.values[2] instanceof Buffer && call.values[3] instanceof Buffer));
});

test('registration setting blocks username and legacy phone account creation',async t=>{
  const {pool}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  await storage.setRegistrationOpen(false);
  await assert.rejects(storage.registerAccount('New_User','correct-horse-1','username'),error=>error.status===403);
  await assert.rejects(storage.registerAccount('13800000000','correct-horse-1','phone'),error=>error.status===403);
  assert.equal(await storage.getRegistrationOpen(),false);
});

test('promoteAdmin stores admin role using a case-insensitive username query',async t=>{
  const {pool,calls}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  await storage.promoteAdmin('Root_Admin');
  assert.ok(calls.some(call=>call.sql.includes("UPDATE rootwords_accounts SET role = 'admin', disabled = false WHERE lower(username) = lower($1)")&&call.values[0]==='Root_Admin'));
});

test('account PATCH keeps phone, UUID and progress while replacing credentials and stale sessions',async t=>{
  const {pool,accounts}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  const server=createApp({publicOrigin:'',progressStore:createProgressStore({storage,cloudReadOnly:true})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  async function request(method,path,body,cookie='') {
    const response=await fetch(origin+path,{method,headers:{origin,cookie,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const phone='13800000000',password='old-pass-1',replacement='new-pass-1';
  const rename={currentPassword:password,username:'New_Name'};
  const patch=(body,cookie)=>request('PATCH','/api/account',body,cookie);
  assert.equal((await patch(rename)).status,401);
  const other=await request('POST','/api/register',{username:'Taken_Name',password});
  assert.equal(other.body.user.phoneMasked,'');
  const owner=await request('POST','/api/register',{phone,password});
  assert.equal(owner.status,200);
  const {id}=owner.body.user;const row=accounts.get(id);const {password_salt:salt,password_hash:digest}=row;
  const record={snapshot:emptySnapshot('book'),lastAck:0,dirty:false,revision:2};
  await storage.save(id,'book',record);await storage.setRecentBook(id,'book','单词书');
  assert.equal(owner.body.user.phoneMasked,'138****0000');
  const denied=await patch({...rename,currentPassword:'wrong-password'},owner.cookie);
  assert.equal(denied.status,403);assert.equal(denied.cookie,undefined);
  assert.equal((await patch({...rename,phone:'13900000000'},owner.cookie)).status,400);
  assert.equal((await patch({...rename,username:'TAKEN_NAME'},owner.cookie)).status,409);
  const renamed=await patch(rename,owner.cookie);
  assert.equal(renamed.status,200);assert.equal(renamed.cookie,undefined);
  assert.equal(renamed.body.user.username,'New_Name');assert.equal(renamed.body.user.id,id);
  assert.equal(row.auth_version,0);assert.deepEqual(row.password_salt,salt);assert.deepEqual(row.password_hash,digest);
  const legacy=await request('POST','/api/login',{username:phone,password});
  assert.equal(legacy.body.user.id,id);assert.equal(legacy.body.user.username,'New_Name');
  const changed=await patch({currentPassword:password,newPassword:replacement},owner.cookie);
  assert.equal(changed.status,200);assert.ok(changed.cookie);assert.notEqual(changed.cookie,owner.cookie);
  assert.deepEqual(changed.body.user,{id,nickname:'New_Name',username:'New_Name',phoneMasked:'138****0000',role:'user',local:true,lastBookId:'book',lastBookName:'单词书'});
  assert.equal(row.phone,phone);assert.equal(row.auth_version,1);
  assert.notDeepEqual(row.password_salt,salt);assert.notDeepEqual(row.password_hash,digest);
  assert.deepEqual(await storage.load(id,'book'),JSON.parse(JSON.stringify(record)));
  assert.equal((await request('GET','/api/session',undefined,legacy.cookie)).status,401);
  assert.equal((await request('GET','/api/session',undefined,owner.cookie)).body.user,null);
  assert.equal((await request('GET','/api/session',undefined,changed.cookie)).body.user.id,id);
  assert.equal((await patch({currentPassword:replacement,username:'Newer_Name'},changed.cookie)).status,429);
  assert.equal((await request('POST','/api/login',{phone,password})).status,401);
  assert.equal((await request('POST','/api/login',{phone,password:replacement})).body.user.id,id);
  assert.equal((await request('POST','/api/login',{username:'new_name',password:replacement})).body.user.id,id);
});

test('account updates cannot overwrite a concurrent password change or write while disabled',async t=>{
  const {pool,accounts,hooks}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  const password='old-pass-1';const {id,authVersion}=await storage.registerAccount('Concurrent',password,'username');
  await assert.rejects(storage.updateAccount(id,authVersion,{currentPassword:password,username:'13800000000'}),error=>error.status===400);
  const results=await Promise.allSettled(['new-pass-1','new-pass-2'].map(newPassword=>storage.updateAccount(id,authVersion,{currentPassword:password,newPassword})));
  assert.deepEqual(results.map(result=>result.status==='fulfilled'?200:result.reason.status).sort(),[200,409]);
  const winner=results.findIndex(result=>result.status==='fulfilled');
  hooks.beforeAccountUpdate=row=>{row.disabled=true;};
  await assert.rejects(storage.updateAccount(id,authVersion+1,{currentPassword:`new-pass-${winner+1}`,username:'Not_Allowed'}),error=>error.status===409);
  assert.equal(accounts.get(id).username,'Concurrent');assert.equal(accounts.get(id).auth_version,1);
});
