import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {chromium} from 'playwright-core';
const root=resolve('dist');
const server=createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=resolve(root,pathname==='/'?'index.html':pathname.slice(1));
  if(!file.startsWith(root+'/')){res.writeHead(403).end();return;}
  try{res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]||'application/octet-stream');res.end(await readFile(file));}
  catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/opt/deepseek-dsh/.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell',args:['--no-sandbox','--disable-dev-shm-usage']});
const word={word:'subway',word_id:'1',trs:'n. 地铁；地下人行通道',rootvariant:'前缀 sub- 下',etymology:'*upo',etymology_trans:'下面，从下面向上',uk:'/ˈsʌbweɪ/',us:'/ˈsʌbweɪ/'};
const longRoot='词根-fac-、-fact-、-fect-、-fic- 做、制作、形成';
try{
  await mkdir('artifacts',{recursive:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];const answers=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.played=[];window.Audio=class{play(){window.played.push(this.src);return Promise.resolve();}pause(){}};});
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;const body=route.request().postDataJSON()||{};let result={status:200,data:[]};
    if(path==='/api/learning'&&body.action==='answer')answers.push(body);
    if(path==='/api/session')result={user:{id:42,nickname:'布局测试',local:true,lastBookId:'book',lastBookName:'测试词书'}};
    else if(path==='/api/local-books')result={books:[{id:'book',name:'测试词书',wordCount:1,local:true}]};
    else if(path==='/api/learning')result={revision:1,learning:{dailyNum:20,total:100,learned:0,todayLearned:0,newRemaining:20,reviewDue:0,summaryCount:0,current:{wordId:'1',type:'RECOLLECT',stage:'STUDY',word},book:{name:'测试词书'}}};
    else if(path==='/api/call'){
      const {name,params}=body;let data=[];
      if(name==='searchWord')data=[{word:word.word,trs:word.trs}];
      if(name==='wordDetails')data={uk:word.uk,us:word.us,meanings:[{type:'n.',trs:['地铁；地下人行通道']}],plural_form:'subways'};
      if(name==='voice')data={url:`https://audio.example.test/${params.word}-${params.type}.mp3`};
      if(name==='wordRoots')data={explaination:'由 sub 和 way 组成。',structure:'sub 下 + way 路',list:[{derived_word_root:'词根 way 路',pie:'*wegh',meaning:'道路。'},{derived_word_root:longRoot,pie:'*upo',meaning:'下面，从下面向上'}]};
      if(name==='wordStructure')data={structure:'＝ sub下+way 路\nsubway',explanation:'地面之下的道路，引申为地铁。'};
      if(name==='sentences')data=Array.from({length:params.pageSize},(_,i)=>({sentence:'Example '+((params.page-1)*params.pageSize+i+1)+' about the subway.',translation:'地铁例句译文',location:'测试语境'}));
      if(name==='treeWords')data=params.pie_etymology==='*wegh'?[word,...['way','wayside','wayfarer','wayward'].map(word=>({word,trs:'路'}))]:[{word:'submit',trs:'v. 提交；呈递；服从'},{word:'submerge',trs:'v. 淹没'}];
      result={status:200,data};
    }
    await route.fulfill({json:result});
  });
  await page.goto('http://127.0.0.1:'+server.address().port,{waitUntil:'networkidle'});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'继续学习',exact:true}).press('Enter');
  await page.waitForFunction(()=>window.played.some(src=>src?.endsWith('/subway-1.mp3')));
  assert.equal(await page.evaluate(()=>window.played.filter(src=>src?.startsWith('https:')).length),1,'new card plays American audio once');
  const questionHeading=page.locator('#view-daily [data-question-heading]');
  await page.waitForFunction(()=>document.activeElement.matches('#view-daily [data-question-heading]'));
  await page.evaluate(()=>document.documentElement.style.setProperty('--safe-bottom','34px'));
  assert.equal(await page.evaluate(()=>document.scrollingElement.scrollHeight),844,'a short mobile question does not force a scroll range');
  assert.equal(await questionHeading.evaluate(el=>getComputedStyle(el).outlineStyle),'none','automatically focused word heading does not draw a focus box');
  await page.keyboard.press('Tab');
  assert.ok(await questionHeading.locator('.save-button').evaluate(el=>el===document.activeElement&&getComputedStyle(el).outlineStyle!=='none'),'keyboard focus remains visible on the first interactive control');
  await page.getByRole('button',{name:'显示释义',exact:true}).waitFor();const wrongAnswer=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/learning'&&response.request().postDataJSON()?.action==='answer');await page.getByRole('button',{name:'不熟，再巩固',exact:true}).click();await wrongAnswer;assert.equal(answers[0]?.known,false,'hidden recall card directly submits a wrong answer');assert.equal(await page.locator('.study-meanings').count(),0,'wrong answer does not act as reveal');
  await page.waitForFunction(()=>window.played.filter(src=>src?.endsWith('/subway-1.mp3')).length===2);
  await page.getByRole('button',{name:'显示释义',exact:true}).click();
  const study=page.locator('#view-daily .word-content-study');await study.locator('.sentence').first().waitFor();await study.getByRole('button',{name:'submerge',exact:true}).waitFor();
  const bottomGap=await page.evaluate(()=>{
    document.documentElement.style.setProperty('--safe-bottom','34px');
    scrollTo(0,document.scrollingElement.scrollHeight);
    const controls=document.querySelector('.daily-card > .answer-actions').getBoundingClientRect();
    const card=document.querySelector('#view-daily .study-word-card').getBoundingClientRect();
    return controls.top-card.bottom;
  });
  assert.ok(bottomGap>=4&&bottomGap<=24,`last card should stop just above the fixed answers, gap: ${bottomGap}px`);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).overscrollBehaviorY),'none','study scroller disables edge bounce');
  await page.evaluate(()=>scrollTo(0,0));
  const groups=study.locator('.study-root-group');assert.equal(await groups.count(),2);
  assert.deepEqual(await groups.nth(0).locator('.word-link').allTextContents(),['way','wayside','wayfarer']);
  assert.deepEqual(await groups.nth(1).locator('.word-link').allTextContents(),['submit','submerge']);
  assert.equal(await study.locator('.related-section, .study-root-group .pagination').count(),0);
  assert.deepEqual(await study.locator('.study-construction-note p').allTextContents(),['由 sub 和 way 组成。','sub 下 + way 路','地面之下的道路，引申为地铁。']);
  assert.notEqual(await study.locator('.study-construction-note').evaluate(e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)');
   const wayPie=groups.nth(0).getByRole('button',{name:'*wegh 道路。',exact:true});
   assert.equal(await wayPie.count(),1,'a PIE label and its gloss share one button');
   assert.equal(await groups.nth(0).locator('.study-root-heading > span').count(),0,'the gloss is not repeated outside the chip');
  async function checkLayout(scope,width){
    await page.setViewportSize({width,height:1000});
    await page.evaluate(()=>document.documentElement.style.setProperty('--safe-bottom','34px'));
    const boxes=await scope.evaluate(el=>{const box=s=>{const b=el.querySelector(s).getBoundingClientRect();return{x:b.x,top:b.top,bottom:b.bottom,width:b.width};};return{meaning:box('.study-meanings'),roots:box('.study-reference'),related:box('.study-root-group .related-words'),sentence:box('.sentence-section'),separator:getComputedStyle(el.querySelector('.sentence-section')).borderTopWidth};});
    assert.equal(await scope.locator('.study-detail-grid > .study-meanings').count(),1,'meanings is an independent module');
    assert.equal(await scope.locator('.study-detail-grid > .sentence-section').count(),1,'sentences is an independent module');
    assert.equal(boxes.separator,'1px','visible module separator');
    if(width<=700){assert.ok(boxes.roots.top>=boxes.meaning.bottom);assert.ok(boxes.sentence.top>=boxes.roots.bottom,'mobile examples follow roots and construction');}
    else{assert.ok(Math.abs(boxes.meaning.top-boxes.roots.top)<2);assert.ok(boxes.sentence.top>boxes.meaning.bottom);assert.ok(Math.abs(boxes.sentence.x-boxes.meaning.x)<2);assert.ok(Math.abs(boxes.sentence.width-boxes.meaning.width)<2,'sentences stay within the meaning column');assert.ok(boxes.related.x>boxes.meaning.x,'related words share the right analysis region');}
    assert.ok(boxes.related.top>=boxes.roots.top&&boxes.related.bottom<=boxes.roots.bottom,'related words stay inside root analysis');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no horizontal overflow at '+width);
    assert.equal(await page.locator('.topbar').evaluate(e=>e.getBoundingClientRect().height),width<=700?47:44,'compact topbar');
    assert.equal(await study.locator('.study-word').first().evaluate(e=>getComputedStyle(e).fontFamily),await page.locator('html').evaluate(e=>getComputedStyle(e).fontFamily),'study word uses the global sans-serif stack');
    assert.equal(await study.locator('.related-words .word-link').first().evaluate(e=>getComputedStyle(e).fontFamily),await page.locator('html').evaluate(e=>getComputedStyle(e).fontFamily),'word links use the global sans-serif stack');
     if(width<=700){const dock=await page.locator('.sidebar').evaluate(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return{bottom:r.bottom,position:s.position,offset:s.bottom,paddingBottom:s.paddingBottom};});assert.equal(dock.bottom,1000,'mobile navigation reaches viewport bottom with safe-area inset');assert.equal(dock.position,'fixed');assert.equal(dock.offset,'0px','dock is pinned to the screen edge');assert.equal(dock.paddingBottom,'34px','safe-area inset stays inside dock');}
    assert.equal(await page.locator('.theme-option .nav-icon').first().evaluate(e=>e.getBoundingClientRect().width),14);
    assert.ok(await scope.locator('.save-button').evaluateAll(es=>es.every(e=>{const s=getComputedStyle(e);return s.borderWidth==='0px'&&s.borderRadius==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)';})));
    return boxes;
  }
  for(const width of [320,390,700,768,1024,1440])await checkLayout(study,width);
  await page.setViewportSize({width:320,height:720});
  const subPie=groups.nth(1).getByRole('button',{name:'*upo 下面，从下面向上',exact:true});
  assert.ok(await subPie.evaluate(el=>{const b=el.getBoundingClientRect(),s=el.firstElementChild.getBoundingClientRect();return s.left>=b.left&&s.right<=b.right&&s.bottom<=b.bottom;}),'the complete gloss stays inside the chip on mobile');
  assert.equal(await study.locator('.study-detail-grid').evaluate(el=>getComputedStyle(el).rowGap),'10px','mobile study sections are closer together');
  assert.equal(await study.locator('.study-word-card').evaluate(el=>getComputedStyle(el).padding),'14px','mobile card has less internal padding');
  await subPie.click();
  await page.getByRole('dialog',{name:'*upo',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  const desktop=await checkLayout(study,1440);
  const ratio=(desktop.roots.bottom-desktop.roots.top)/(desktop.sentence.bottom-desktop.meaning.top);
  assert.ok(ratio>0.65&&ratio<1.5,`fixture columns balance (ratio ${ratio.toFixed(2)})`);
  await groups.nth(0).getByRole('button',{name:'词根 way 路',exact:true}).click();
  await page.locator('dialog').getByRole('button',{name:'wayward',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:320,height:720});
  const rootOpener=groups.nth(1).getByRole('button',{name:longRoot,exact:true});
  await rootOpener.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  const scrollBefore=await page.evaluate(()=>scrollY);
  assert.ok(scrollBefore>0,'open the dialog from a scrolled page');
  await rootOpener.click();
  const rootDialog=page.getByRole('dialog',{name:longRoot});
  await rootDialog.getByRole('button',{name:'submerge',exact:true}).waitFor();
  const backgroundTop=()=>page.locator('.workspace').evaluate(e=>e.getBoundingClientRect().top);
  const shiftedTop=await backgroundTop();
  assert.ok(Math.abs(shiftedTop+scrollBefore)<1,`opening a modal preserves background position (${shiftedTop} vs ${-scrollBefore})`);
  await page.mouse.move(2,200);await page.mouse.wheel(0,600);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.ok(Math.abs(await backgroundTop()+scrollBefore)<1,'wheel on the backdrop cannot move the page');
  const heading=rootDialog.getByRole('heading',{name:longRoot,exact:true});
  assert.equal(await heading.count(),1,'root title is not repeated in the body');
  assert.ok(await heading.evaluate(e=>{const s=getComputedStyle(e);return document.activeElement===e&&s.whiteSpace==='nowrap'&&s.textOverflow==='ellipsis'&&e.scrollWidth>e.clientWidth;}),'long mobile title truncates visually and keeps focus off the close button');
  assert.deepEqual(await rootDialog.locator('.dialog-body h2,.dialog-body h3').allTextContents(),['同源词与派生词']);
  assert.equal(await rootDialog.locator('.dialog-body .tag,.dialog-body .muted').count(),0,'no unrelated root metadata');
  const close=rootDialog.getByRole('button',{name:'关闭弹窗'});
  assert.ok(await close.evaluate(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.borderWidth==='0px'&&s.borderRadius==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.fontSize==='18px'&&r.width>=44&&r.height>=44;}),'close icon is smaller and unframed without sacrificing touch target');
  await page.keyboard.press('Tab');assert.ok(await close.evaluate(e=>e===document.activeElement&&getComputedStyle(e).outlineWidth!=='0px'),'keyboard focus stays visible');
  await page.keyboard.press('Enter');assert.equal(await rootDialog.count(),0);
  assert.equal(await page.evaluate(()=>scrollY),scrollBefore,'closing a modal restores page scroll');
  await page.setViewportSize({width:1440,height:1000});
  const save=study.locator('.word-content-header .save-button');await save.click();assert.equal(await save.getAttribute('aria-pressed'),'true');await save.click();assert.equal(await save.getAttribute('aria-pressed'),'false');await save.focus();assert.equal(await save.evaluate(e=>e===document.activeElement),true);await page.keyboard.press('Space');assert.equal(await save.getAttribute('aria-pressed'),'true');
  for(const [width,name] of [[1440,'desktop'],[390,'mobile']]){await page.setViewportSize({width,height:1000});await page.getByRole('button',{name:'暗色',exact:true}).click();await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'artifacts/layout-2.3.6-'+name+'.png',fullPage:true});}
  await page.getByRole('button',{name:'亮色',exact:true}).click();assert.equal(await page.locator('html').getAttribute('data-color-scheme'),'light');await page.getByRole('button',{name:'跟随系统',exact:true}).click();
  await page.setViewportSize({width:390,height:720});
  const headingSize=await study.locator('.word-content-header').evaluate(el=>({height:el.getBoundingClientRect().height,font:parseFloat(getComputedStyle(el.querySelector('.study-word')).fontSize)}));
  await page.locator('[data-view=search]').click();await page.locator('#search-input').fill('subway');await page.locator('#search-form button[type=submit]').click();await page.locator('#search-results .word-link').click();const dialog=page.locator('dialog');await dialog.locator('.sentence').first().waitFor();await dialog.locator('.related-words .word-card').first().waitFor();
  assert.match(await dialog.locator('.pronunciation-pair').innerText(),/英.*ˈsʌbweɪ.*美.*ˈsʌbweɪ/s,'sparse search cards use the detail API phonetics');
  assert.ok(await dialog.evaluate((el,study)=>{const title=el.querySelector('.study-word'),header=el.querySelector('.word-content-header');return parseFloat(getComputedStyle(title).fontSize)<study.font&&header.getBoundingClientRect().height<study.height&&el.scrollWidth===el.clientWidth;},headingSize),'modal word and header are smaller than the study card');
  const wordClose=await dialog.getByRole('button',{name:'关闭弹窗'}).boundingBox();
  const wordSave=await dialog.locator('.word-content-header .save-button').boundingBox();
  assert.ok(wordSave.x+wordSave.width<=wordClose.x&&wordClose.width>=44&&wordClose.height>=44,'close and save never overlap');
  assert.notEqual(await dialog.getByRole('button',{name:'关闭弹窗'}).evaluate(el=>el===document.activeElement),true,'opening does not highlight the close button');
  const dialogBox=await dialog.boundingBox();
  await page.mouse.move(dialogBox.x+dialogBox.width/2,dialogBox.y+dialogBox.height/2);await page.mouse.wheel(0,400);
  await page.waitForFunction(()=>document.querySelector('.dialog-word .dialog-body').scrollTop>0);
  const scrolledClose=await dialog.getByRole('button',{name:'关闭弹窗'}).boundingBox();
  assert.ok(Math.abs(scrolledClose.y-wordClose.y)<=1,'close stays in place while the dialog scrolls');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).position),'fixed','modal content scrolls independently');
  await dialog.getByRole('button',{name:'关闭弹窗'}).click();assert.equal(await page.locator('dialog').count(),0);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).position),'static','page unlocks after clicking the pinned close button');
  assert.deepEqual(errors,[]);console.log('PASS: six widths, grouped 2–3 words, inline root glosses, construction deduplication, balanced columns, full root dialog, iOS safe-area, themes, no script errors');
}finally{await browser.close();await new Promise(r=>server.close(r));}
