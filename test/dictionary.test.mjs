import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDictionaryCache} from '../dictionary.mjs';

test('dictionary cache persists successful lookups, isolates accounts and parameters, and expires', async () => {
  const cache = new Map(); let calls = 0; let now = 1000; let denied = false;
  const storage = {getLookup: async (...keys) => cache.get(JSON.stringify(keys)), putLookup: async (scope,name,key,result,expiresAt) => cache.set(JSON.stringify([scope,name,key]),{result,expiresAt})};
  const upstream = async () => {calls++; return {status: denied ? 1001 : 200,data: ['definition']};};
  const call = createDictionaryCache({storage,upstream,clock: () => now});
  const user = {user:{id:1}}, guest = {user:null}; const params={word:'learn',book_id:'book'};
  await call('wordDetails',params,user); await call('wordDetails',{book_id:'book',word:'learn'},user); assert.equal(calls,1);
  await call('wordDetails',params,guest); await call('wordDetails',params,{user:{id:2}}); assert.equal(calls,3);
  await call('wordDetails',{...params,book_id:'other'},user); assert.equal(calls,4);
  now+=300000; denied=true; await call('wordDetails',params,user); await call('wordDetails',params,user); assert.equal(calls,6);
  await call('addUserBook',{book_id:'book'},user); await call('addUserBook',{book_id:'book'},user); assert.equal(calls,8);
});

test('parallel lookups share a request and a failed request can retry', async () => {
  let calls=0; const storage={getLookup:async()=>null,putLookup:async()=>{}};
  const call=createDictionaryCache({storage,upstream:async()=>{calls++;if(calls===1)throw new Error('network');return{status:200,data:[]};}});
  const results=await Promise.allSettled([call('searchWord',{key:'word'},{user:null}),call('searchWord',{key:'word'},{user:null})]);
  assert.ok(results.every(r=>r.status==='rejected'));assert.equal(calls,1);
  await call('searchWord',{key:'word'},{user:null});assert.equal(calls,2);
});

test('cache write failures do not fail a successful dictionary lookup', async () => {
  let writes = 0;
  const call = createDictionaryCache({
    storage: {getLookup: async () => null, putLookup: async () => { writes++; throw new Error('cache unavailable'); }},
    upstream: async () => ({status: 200, data: ['definition']}),
  });
  assert.deepEqual(await call('searchWord', {key: 'word'}, {user: null}), {status: 200, data: ['definition']});
  assert.equal(writes, 1);
});

test('cache read failures fall back to the upstream dictionary', async () => {
  const call = createDictionaryCache({
    storage: {getLookup: async () => { throw new Error('cache unavailable'); }, putLookup: async () => {}},
    upstream: async () => ({status: 200, data: ['definition']}),
  });
  assert.deepEqual(await call('searchWord', {key: 'word'}, {user: null}), {status: 200, data: ['definition']});
});
