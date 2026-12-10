import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {createProgressStore} from '../progress.mjs';
import {emptySnapshot} from '../snapshot.mjs';
import {ApiError} from '../api.mjs';
const now=Date.parse('2026-12-07T12:00:00+08:00');
const words=Array.from({length:12},(_,i)=>({word_id:String(i+1),word:`word${i+1}`,full_meaning:`释义${i+1}`}));
function reviewRow(wordId) { const row={wordId,list:1,reviewTimes:0,learnDate:'2026-12-01',learnWrong:0};for(let i=1;i<=5;i++){row[`reviewDate${i}`]=null;row[`reviewWrong${i}`]=0;}return row; }
async function fixture(t, bookWords = words) {
 let time = now;
 const clock = () => time;
 const directory=await mkdtemp(join(tmpdir(),'learning-api-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const upstream=async()=>({status:200,data:null});
 const store=createProgressStore({directory,upstream,clock,cloudReadOnly:false});
 const accounts=new Map();store.registerAccount=async(phone,password)=>{const account={id:phone==='13900000000'?'B':'A',phone,local:true,nickname:phone};accounts.set(phone,{password,account});return account;};
 store.authenticateAccount=async(phone,password)=>{const item=accounts.get(phone);if(!item||item.password!==password)throw new ApiError('手机号或密码错误',401);return item.account;};
 store.getRecentBook=async()=>({id:'',name:''});store.setRecentBook=async()=>{};
 const server=createApp({upstream,bookLoader:async()=>bookWords,progressStore:store,clock});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`;let cookie='';
 const request=async(body,path='/api/learning')=>{const res=await fetch(origin+path,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body)});if(res.headers.get('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];return{status:res.status,...await res.json()};};
 const phone=id=>id==='B'?'13900000000':'13800000000';
 const login=async(id='A')=>{const number=phone(id),password=`${id}-password`;if(!accounts.has(number))await request({phone:number,password},'/api/register');return request({mode:'password',phone:number,password},'/api/login');};
 const action=(action,params={})=>request({book_id:'book',action,...params});return{action,login,store,setTime:value=>{time=value;}};
}
test('learning API authenticates, persists and rejects stale or mismatched answers',async t=>{
 const h=await fixture(t);assert.equal((await h.action('state')).status,401);await h.login();
 const initial=await h.action('state');assert.equal(initial.learning.total,12);assert.equal(initial.revision,0);
 assert.equal((await h.action('plan',{revision:0,dailyNum:0})).status,400);
 let result=await h.action('plan',{revision:0,dailyNum:2});assert.equal(result.revision,1);
 result=await h.action('next',{revision:1,mode:'new'});assert.equal(result.learning.current.wordId,'1');
 assert.equal((await h.action('answer',{revision:2,wordId:'other',type:'RECOLLECT',known:true})).status,409);
 result=await h.action('answer',{revision:2,wordId:'1',type:'RECOLLECT',known:false});assert.equal(result.learning.todayLearned,1);assert.equal(result.learning.summaryCount,1);assert.equal(result.dirty,false);
 assert.equal((await h.action('answer',{revision:2,wordId:'1',type:'RECOLLECT',known:true})).status,409);
 assert.equal((await h.action('state')).learning.current.wordId,'2');
 await h.login('B');assert.equal((await h.action('state')).learning.todayLearned,0);await h.login('A');assert.equal((await h.action('state')).learning.todayLearned,1);
 const refused=await h.action('sync');assert.equal(refused.status,400);assert.match(refused.msg,/本机账号进度已保存在本机数据库/);
 assert.equal((await h.store.load('A','book')).dirty,false);
});
test('objective exercise answers are scored by server and options include the target',async t=>{
 const h=await fixture(t);await h.login();let record=await h.store.load('A','book');record.snapshot.config.daily_num=1;record.snapshot.BookAlgorithmTable.isRecollectInLearn=false;record.snapshot.BookAlgorithmTable.isSelectChineseInLearn=true;record.snapshot.BookAlgorithmTable.isSpellInLearn=true;await h.store.save('A','book',record);
 let r=await h.action('next',{revision:0,mode:'new'});assert.equal(r.learning.current.type,'SELECT_CHINESE');assert.equal(r.learning.choices.length,4);assert.ok(r.learning.choices.some(c=>c.wordId==='1'));
 const distractor = r.learning.choices.find(choice => choice.wordId !== '1');
 r=await h.action('answer',{revision:r.revision,wordId:'1',type:'SELECT_CHINESE',known:true,selectedWordId:distractor.wordId});assert.equal(r.learning.summaryCount,1);assert.equal(r.learning.current.type,'SPELL');
 r=await h.action('answer',{revision:r.revision,wordId:'1',type:'SPELL',answerText:' WoRd1 '});assert.equal(r.learning.current,null);record=await h.store.load('A','book');assert.equal(record.snapshot.LearningDataTable[0].learnWrong,1);
});

test('choices skip empty and duplicate labels and can draw beyond adjacent words', async t => {
 const bookWords = ['same', ' SAME ', '', 'same', 'different', 'another', 'third'].map((full_meaning, i) => ({word_id: String(i + 1), word: `word${i + 1}`, full_meaning}));
 const h = await fixture(t, bookWords); await h.login();
 const record = await h.store.load('A', 'book');
 record.snapshot.BookAlgorithmTable.isRecollectInLearn = false;
 record.snapshot.BookAlgorithmTable.isSelectChineseInLearn = true;
 await h.store.save('A', 'book', record);
 const result = await h.action('next', {revision: 0, mode: 'new'});
 assert.deepEqual(result.learning.choices.map(choice => choice.wordId).sort(), ['1', '5', '6', '7']);
});

test('review API returns learned due words and records an unknown answer without advancing',async t=>{
 const h=await fixture(t);await h.login();const snapshot=emptySnapshot('book');snapshot.LearningDataTable=[reviewRow('2')];snapshot.learned_words=['2'];await h.store.save('A','book',{snapshot,lastAck:0,dirty:false,revision:0});
 let result=await h.action('review-cards');assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.canReview,true);assert.deepEqual(result.reviewCards.map(word=>word.word_id),['2']);assert.equal(result.revision,0);
 result=await h.action('review-answer',{revision:0,wordId:'2',known:false});assert.equal(result.status,200);assert.equal(result.revision,1);assert.equal(result.dirty,false);
  assert.deepEqual(result.reviewCards,[],'answer response includes the fresh due-card queue');
 const saved=await h.store.load('A','book');assert.equal(saved.snapshot.LearningDataTable[0].reviewTimes,0);assert.equal(saved.snapshot.LearningDataTable[0].reviewWrong1,1);
 result=await h.action('review-cards');assert.equal(result.status,200);assert.deepEqual(result.reviewCards,[],'same-day wrong answer is suppressed');
});

test('a dated batch expires at Beijing midnight without blocking review or changing progress on read', async t => {
 const h = await fixture(t); await h.login();
 const snapshot = emptySnapshot('book');
 snapshot.LearningDataTable = [reviewRow('1')];
 snapshot.BatchTable = [{wordId: '3', type: 'RECOLLECT'}];
 snapshot.CleanUpRecordTable = [{date: '2026-12-07', stage: 'STUDY'}];
 snapshot.SummaryTable = [{wordId: '1'}];
 await h.store.save('A', 'book', {snapshot, lastAck: 0, dirty: false, revision: 0});
 assert.equal((await h.action('review-cards')).canReview, true);
 h.setTime(Date.parse('2026-12-08T00:00:00+08:00'));
 const state = await h.action('state');
 assert.equal(state.learning.current, null);
 assert.equal(state.learning.summaryCount, 1);
 assert.equal(state.revision, 0);
 assert.equal((await h.action('answer', {revision: 0, wordId: '3', type: 'RECOLLECT', known: true})).status, 409);
 const cards = await h.action('review-cards');
 assert.equal(cards.canReview, true);
 assert.deepEqual(cards.reviewCards.map(word => word.word_id), ['1']);
 assert.deepEqual((await h.store.load('A', 'book')).snapshot.BatchTable, snapshot.BatchTable);
 const result = await h.action('review-answer', {revision: 0, wordId: '1', known: true});
 assert.equal(result.status, 200);
 assert.equal(result.learning.current, null);
 assert.equal(result.learning.summaryCount, 1);
 assert.deepEqual((await h.store.load('A', 'book')).snapshot.BatchTable, []);
});

test('review API works independently and preserves an unfinished daily batch',async t=>{
 const h=await fixture(t);await h.login();const snapshot=emptySnapshot('book');snapshot.LearningDataTable=[reviewRow('2')];snapshot.BatchTable=[{wordId:'3',type:'RECOLLECT'}];snapshot.CleanUpRecordTable=[{date:'2026-12-07',stage:'STUDY'}];await h.store.save('A','book',{snapshot,lastAck:0,dirty:false,revision:0});
 let result=await h.action('review-cards');assert.equal(result.status,200);assert.deepEqual(result.reviewCards.map(word=>word.word_id),['2']);
 result=await h.action('review-answer',{revision:0,wordId:'2',known:true});assert.equal(result.status,200);assert.equal(result.revision,1);assert.equal(result.learning.current.stage,'new');
 const saved=(await h.store.load('A','book')).snapshot;assert.deepEqual(saved.BatchTable,[{wordId:'3',type:'RECOLLECT'}]);assert.deepEqual(saved.CleanUpRecordTable,[{date:'2026-12-07',stage:'STUDY'}]);
});
