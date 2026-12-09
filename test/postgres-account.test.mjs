import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresStorage} from '../postgres.mjs';

function fakePool() {
  const accounts=new Map(),calls=[];
  async function query(channel,sql,values=[]) {
    sql=sql.trim();calls.push({channel,sql,values});
    if(sql==='COMMIT')return{command:'COMMIT',rows:[],rowCount:0};
    if(sql.startsWith('SELECT book_id FROM rootwords_books'))return{rows:[{book_id:'cached-book'}],rowCount:1};
    if(sql.startsWith('INSERT INTO rootwords_accounts')) {
      const [accountId,phone,passwordSalt,passwordHash,lastBookId]=values;
      if(accounts.has(phone))return{rows:[],rowCount:0};
      const row={id:accountId,phone,password_salt:passwordSalt,password_hash:passwordHash,last_book_id:lastBookId,last_book_name:lastBookId};
      accounts.set(phone,row);return{rows:[row],rowCount:1};
    }
    if(sql.startsWith('SELECT id, phone, password_salt, password_hash')) {const row=accounts.get(values[0]);return{rows:row?[row]:[],rowCount:row?1:0};}
    if(sql.startsWith('UPDATE rootwords_accounts SET last_book_id')) {
      const row=[...accounts.values()].find(account=>account.id===values[0]);if(!row)return{rows:[],rowCount:0};
      row.last_book_id=values[1];row.last_book_name=values[2];return{rows:[],rowCount:1};
    }
    if(sql.startsWith('SELECT last_book_id, last_book_name')) {
      const row=[...accounts.values()].find(account=>account.id===values[0]);
      return{rows:row?[{last_book_id:row.last_book_id,last_book_name:row.last_book_name}]:[],rowCount:row?1:0};
    }
    return{rows:[],rowCount:1};
  }
  const client={query:(sql,values)=>query('client',sql,values),release(){}};
  return{accounts,calls,pool:{query:(sql,values)=>query('pool',sql,values),connect:async()=>client,end:async()=>{}}};
}

test('PostgreSQL local accounts hash passwords, reject duplicates, and isolate recent books',async t=>{
  const {pool,accounts,calls}=fakePool();const storage=await createPostgresStorage({pool});t.after(()=>storage.close());
  const alice=await storage.registerAccount('13800000000','correct-horse-1');
  assert.equal(alice.local,true);assert.equal(alice.lastBookId,'cached-book');
  assert.equal(alice.password_hash,undefined);assert.equal(alice.password_salt,undefined);
  const row=accounts.get(alice.phone);assert.notEqual(row.password_hash.toString(),'correct-horse-1');
  assert.equal(row.password_hash.length,64);assert.equal(row.password_salt.length,16);
  await assert.rejects(storage.registerAccount('13800000000','correct-horse-1'),error=>error.status===409);
  await assert.rejects(storage.authenticateAccount('13800000000','wrong-password'),error=>error.status===401);
  await assert.rejects(storage.authenticateAccount('13900000000','wrong-password'),error=>error.status===401);
  assert.equal((await storage.authenticateAccount('13800000000','correct-horse-1')).id,alice.id);
  const bob=await storage.registerAccount('13900000000','correct-horse-1');
  assert.notDeepEqual(accounts.get(bob.phone).password_salt,row.password_salt);
  assert.notDeepEqual(accounts.get(bob.phone).password_hash,row.password_hash);
  await storage.setRecentBook(alice.id,'book-a','词书 A');
  assert.deepEqual(await storage.getRecentBook(alice.id),{id:'book-a',name:'词书 A'});
  assert.deepEqual(await storage.getRecentBook(bob.id),{id:'cached-book',name:'cached-book'});
  assert.ok(calls.filter(call=>call.sql.startsWith('INSERT INTO rootwords_accounts')).every(call=>call.values[2] instanceof Buffer && call.values[3] instanceof Buffer));
});
