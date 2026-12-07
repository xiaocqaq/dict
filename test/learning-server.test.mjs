import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {createProgressStore} from '../progress.mjs';
import {ApiError} from '../api.mjs';
const now=Date.parse('2026-12-07T12:00:00+08:00');
const words=Array.from({length:12},(_,i)=>({word_id:String(i+1),word:`word${i+1}`,full_meaning:`释义${i+1}`}));
async function fixture(t) {
 const directory=await mkdtemp(join(tmpdir(),'learning-api-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const upstream=async(path,params)=>path.endsWith('/login')?{status:200,data:{id:params.password,token:'secret'}}:{status:200,data:null};
  const store=createProgressStore({directory,upstream,clock:()=>now,cloudReadOnly:false});
 const originalSync=store.sync;let conflict=false;store.sync=(...args)=>{if(conflict)throw new ApiError('双方都有新进度',409);return originalSync(...args);};
 const server=createApp({upstream,bookLoader:async()=>words,progressStore:store,clock:()=>now});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`;let cookie='';
 const request=async(body,path='/api/learning')=>{const res=await fetch(origin+path,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body)});if(res.headers.get('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];return{status:res.status,...await res.json()};};
 const login=async(id='A')=>request({mode:'password',phone:'13800000000',password:id},'/api/login');
 const action=(action,params={})=>request({book_id:'book',action,...params});return{action,login,store,setConflict:()=>{conflict=true;}};
}
test('learning API authenticates, persists and rejects stale or mismatched answers',async t=>{
 const h=await fixture(t);assert.equal((await h.action('state')).status,401);await h.login();
 const initial=await h.action('state');assert.equal(initial.learning.total,12);assert.equal(initial.revision,0);
 assert.equal((await h.action('plan',{revision:0,dailyNum:0})).status,400);
 let result=await h.action('plan',{revision:0,dailyNum:2});assert.equal(result.revision,1);
 result=await h.action('next',{revision:1,mode:'new'});assert.equal(result.learning.current.wordId,'1');
 assert.equal((await h.action('answer',{revision:2,wordId:'other',type:'RECOLLECT',known:true})).status,409);
 result=await h.action('answer',{revision:2,wordId:'1',type:'RECOLLECT',known:false});assert.equal(result.learning.todayLearned,1);assert.equal(result.learning.summaryCount,1);assert.equal(result.dirty,true);
 assert.equal((await h.action('answer',{revision:2,wordId:'1',type:'RECOLLECT',known:true})).status,409);
 assert.equal((await h.action('state')).learning.current.wordId,'2');
 await h.login('B');assert.equal((await h.action('state')).learning.todayLearned,0);await h.login('A');assert.equal((await h.action('state')).learning.todayLearned,1);
 h.setConflict();const conflict=await h.action('sync');assert.equal(conflict.status,409);assert.equal(conflict.conflict,true);
});
test('objective exercise answers are scored by server and options include the target',async t=>{
 const h=await fixture(t);await h.login();let record=await h.store.load('A','book');record.snapshot.config.daily_num=1;record.snapshot.BookAlgorithmTable.isRecollectInLearn=false;record.snapshot.BookAlgorithmTable.isSelectChineseInLearn=true;record.snapshot.BookAlgorithmTable.isSpellInLearn=true;await h.store.save('A','book',record);
 let r=await h.action('next',{revision:0,mode:'new'});assert.equal(r.learning.current.type,'SELECT_CHINESE');assert.equal(r.learning.choices.length,4);assert.ok(r.learning.choices.some(c=>c.wordId==='1'));
 r=await h.action('answer',{revision:r.revision,wordId:'1',type:'SELECT_CHINESE',known:true,selectedWordId:'2'});assert.equal(r.learning.summaryCount,1);assert.equal(r.learning.current.type,'SPELL');
 r=await h.action('answer',{revision:r.revision,wordId:'1',type:'SPELL',answerText:' WoRd1 '});assert.equal(r.learning.current,null);record=await h.store.load('A','book');assert.equal(record.snapshot.LearningDataTable[0].learnWrong,1);
});
