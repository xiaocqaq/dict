'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { user: null, sessionReady: false, view: 'search', kind: 'word', query: '', page: 1, searchSeq: 0, detailSeq: 0, bookSeq: 0, categorySeq: 0, bookSource: 'catalog', bookPage: 1, book: null, loginMode: 'password', saved: [], review: [], reviewIndex: 0, reviewed: 0, revealed: false, daily: null, dailyBusy: false, dailySeq: 0, dailyMode: 'new', dailyTimer: null };
const PAGE_SIZE = 20;
const node = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = String(text ?? ''); return n; };
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const field = (data, ...keys) => { for (const key of keys) if (data?.[key] !== undefined && data[key] !== null) return data[key]; return ''; };
function rows(data) { if (Array.isArray(data)) return data; for (const key of ['list', 'records', 'content', 'contentList', 'items']) if (Array.isArray(data?.[key])) return data[key]; return []; }
function button(label, action, className = 'quiet') { const b = node('button', className, label); b.type = 'button'; b.addEventListener('click', action); return b; }
function toast(message) { const el = $('#toast'); el.textContent = message; el.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, 4200); }
function loading(el, label = '正在连接词典…') { el.replaceChildren(node('div', 'loading', label)); el.setAttribute('aria-busy', 'true'); }
function settled(el) { el.removeAttribute('aria-busy'); }
function empty(el, title, hint, action) { settled(el); const box = node('div', 'empty-state'); box.append(node('span', 'empty-icon', '✳'), node('strong', '', title), node('p', '', hint)); if (action) box.append(button(action.label, action.run, 'primary')); el.replaceChildren(box); }
function showError(el, error, retry) { empty(el, error.login ? '登录后继续探索' : '暂时无法载入', error.message || '服务暂时不可用，请稍后重试。', error.login ? {label:'登录账号',run:openAccount} : retry ? {label:'重试',run:retry} : null); $('.empty-state', el)?.classList.add('error-state'); }
async function request(path, body, timeout = 25000) {
  const userId = state.user?.id;
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, {method:body === undefined ? 'GET' : 'POST', credentials:'same-origin', headers:body === undefined ? {} : {'Content-Type':'application/json'}, body:body === undefined ? undefined : JSON.stringify(body), signal:controller.signal});
    let result; try { result = await response.json(); } catch { throw new Error('服务返回了无法识别的响应，请稍后重试。'); }
    const code = Number(result.status ?? response.status);
    if (!response.ok || (result.status !== undefined && code !== 200)) { const error = new Error(text(result.msg || result.error?.message || result.error || result.message) || `请求失败（${response.status}）`); error.status = response.ok ? code : response.status; error.conflict = result.conflict === true || result.error?.conflict === true; error.login = response.status === 401 || code === 401 || code === 1001; if (error.login && state.user && state.user.id === userId) { state.user = null; ++state.detailSeq; ++state.bookSeq; $('#detail-dialog').close(); syncAccount(); toast('登录状态已失效，请重新登录。已切换至游客收藏。'); } throw error; }
    return result;
  } catch (error) { if (error.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。'); if (error instanceof TypeError) throw new Error('无法连接服务器，请检查网络后重试。'); throw error; } finally { clearTimeout(timer); }
}
async function call(name, params = {}) { const result = await request('./api/call', {name, params}); if (Number(result.status) !== 200) throw new Error('原服务响应缺少成功状态。'); return result.data; }
function pager(el, page, hasNext, go) { el.replaceChildren(); if (page === 1 && !hasNext) return; const prev = button('上一页', () => go(page - 1)); prev.disabled = page <= 1; const next = button('下一页', () => go(page + 1)); next.disabled = !hasNext; el.append(prev,node('span','',`第 ${page} 页`),next); }
function hasMore(data, list, size) { const explicit = field(data, 'has_next', 'hasNext'); return typeof explicit === 'boolean' ? explicit : list.length === size; }
function setView(view) {
  if (!['search','books','saved','review','daily'].includes(view)) view = 'search'; const changed = state.view !== view; state.view = view; if (changed) window.scrollTo({top:0,behavior:'instant'});
  $$('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  $$('[data-view]').forEach(el => { const active = el.dataset.view === view; el.classList.toggle('active',active); if(active) el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current'); });
  $('#current-view').textContent = {search:'探索单词',books:'词书目录',saved:'我的生词',review:'翻卡复习',daily:'每日学习'}[view];
  if (location.hash !== `#${view}`) history.replaceState(null,'',`#${view}`);
  if (view === 'books') loadBooks(); if (view === 'saved') renderSaved(); if (view === 'review') { if (!state.review.length) startReview(); else renderReview(); } if(view==='daily') loadDaily();
}
function setKind(kind) { state.kind = kind; $$('[data-search-kind]').forEach(b => { const active = b.dataset.searchKind === kind; b.classList.toggle('selected',active); b.setAttribute('aria-pressed', String(active)); }); const label = {word:'单词',root:'词根',pie:'词源'}[kind]; $('#search-input').placeholder = `输入${label}，发现它的来处…`; $('label[for=search-input]').textContent = `输入要查找的${label}`; }
async function search(page = 1) {
  const query = $('#search-input').value.trim(); if (!query) { $('#search-input').focus(); return; }
  const seq = ++state.searchSeq; const kind = state.kind; state.query = query; state.page = page; const target = $('#search-results'); loading(target); $('#search-pages').replaceChildren(); $('#search-title').textContent = `“${query}” 的${{word:'单词',root:'词根',pie:'词源'}[kind]}结果`; $('#search-count').textContent = '';
  try { const data = await call({word:'searchWord',root:'searchRoot',pie:'searchPie'}[kind], {key:query,page,size:PAGE_SIZE}); if (seq !== state.searchSeq) return; const list = rows(data); settled(target); target.replaceChildren(); if (!list.length) empty(target, '没有找到相关结果', page > 1 ? '这一页没有更多内容，试试返回上一页。' : '换一个单词或词根试试，也可以切换搜索类型。'); else list.forEach(item => target.append(kind === 'word' ? wordCard(item) : rootCard(item,kind))); $('#search-count').textContent = `本页 ${list.length} 条`; pager($('#search-pages'),page,hasMore(data,list,PAGE_SIZE),search); } catch(error) { if (seq === state.searchSeq) showError(target,error,() => search(page)); }
}
function wordCard(item) {
  const word = text(item.word); const card = node('article','word-card'); const main = node('div','word-main'); const heading = node('div','word-heading'); heading.append(button(word || '未命名单词',() => openWord(item),'word-link')); const phonetic = [item.uk && `英 ${item.uk}`,item.us && `美 ${item.us}`].filter(Boolean).join('  '); if (phonetic) heading.append(node('span','phonetics',phonetic)); main.append(heading,node('p','word-meaning',text(item.trs) || '点击查看完整释义')); const end = node('div','card-end'); end.append(saveButton(item),button('详情 ↗',() => openWord(item),'small-link')); card.append(main,end); return card;
}
function rootCard(item, kind) { const root = text(field(item,'derived_word_root','derivedWordRoot')); const pie = text(item.pie); const card = node('article','word-card'); const main = node('div','word-main'); main.append(button(kind === 'root' ? root : pie, () => openRoot(item,kind),'word-link')); main.append(node('p','word-meaning',text(field(item,'word_root_explain','wordRootExplain','chinese_meaning','chineseMeaning','explain')))); if (kind === 'root' && pie) main.append(node('span','tag',pie)); main.append(node('span','tag',kind === 'root' ? '词根' : '词源')); card.append(main,button('探索 ↗',() => openRoot(item,kind),'small-link')); return card; }
function storageKey() { return `rootwords:web:v1:${state.user?.id ? 'user:' + state.user.id : 'guest'}`; }
function loadSaved() { state.saved = []; try { const value = JSON.parse(localStorage.getItem(storageKey()) || '[]'); if (!Array.isArray(value)) throw new Error(); state.saved = value.filter(v => v && typeof v.word === 'string' && typeof v.trs === 'string').slice(0,5000); } catch { toast('无法读取本机收藏；请检查浏览器存储设置。'); } updateSavedButtons(); }
function persistSaved(next) { try { localStorage.setItem(storageKey(),JSON.stringify(next)); state.saved = next; updateSavedButtons(); return true; } catch { toast('保存失败：浏览器存储不可用或已满。'); return false; } }
function savedWord(word) { return state.saved.some(item => item.word === word); }
function saveButton(item) { const b = button('',() => toggleSaved(item),'save-button'); b.dataset.saveWord = text(item.word); paintSaveButton(b); return b; }
function paintSaveButton(b) { const saved = savedWord(b.dataset.saveWord); b.textContent = saved ? '★' : '☆'; b.classList.toggle('is-saved',saved); b.setAttribute('aria-label',`${saved ? '取消收藏' : '收藏'} ${b.dataset.saveWord}`); b.setAttribute('aria-pressed',String(saved)); b.disabled = !state.sessionReady || !b.dataset.saveWord; }
function updateSavedButtons() { $$('[data-save-word]').forEach(paintSaveButton); }
function toggleSaved(item) { if (!state.sessionReady) { toast('正在确认账号，请稍后再收藏。'); return; } const word = text(item.word); if (!word) return; const exists = savedWord(word); const next = exists ? state.saved.filter(v => v.word !== word) : [{word,trs:text(item.trs || item.full_meaning || item.fullMeaning),uk:text(item.uk),us:text(item.us),savedAt:Date.now(),reviews:0},...state.saved]; if (persistSaved(next)) { toast(exists ? '已从此浏览器的生词本移除' : '已收藏到此浏览器'); if(state.view === 'saved') renderSaved(); } }
function renderSaved() { const el = $('#saved-results'); $('#saved-count').textContent = `我的生词 · ${state.saved.length}`; $('#start-review').disabled = !state.saved.length; el.replaceChildren(); if (!state.sessionReady) { empty(el,'正在确认账号','账号确认后显示对应的本机生词。'); return; } if (!state.saved.length) empty(el,'这里等待你的第一个生词','在查询结果或词条详情里点亮星标，留下一次有意义的发现。',{label:'去探索单词',run:() => {setView('search');$('#search-input').focus();}}); else state.saved.forEach(item => el.append(wordCard(item))); }
function startReview() { state.review = [...state.saved]; state.reviewIndex = 0; state.reviewed = 0; state.revealed = false; renderReview(); }
function renderReview() { const el = $('#review-content'); el.replaceChildren(); if (!state.sessionReady || !state.review.length) { empty(el,'先收藏，再慢慢记住','这里会使用当前账号在此浏览器收藏的单词。',{label:'去收藏生词',run:() => setView('saved')}); return; } if (state.reviewIndex >= state.review.length) { empty(el,'这一轮，已经完成',`复习了 ${state.reviewed} 个单词。记录已保存在此浏览器。`,{label:'再复习一轮',run:startReview}); return; } const item = state.review[state.reviewIndex]; const wrap = node('div','review-wrap'); const progress = node('div','review-progress'); progress.append(node('span','',`第 ${state.reviewIndex+1} / ${state.review.length} 张`),node('span','','点击卡片或按空格翻面')); const card = button('',() => {state.revealed = !state.revealed;renderReview();$('.flashcard')?.focus();},'flashcard'); card.setAttribute('aria-label',state.revealed ? '隐藏释义' : '翻开释义'); card.append(node('span','flash-word',item.word)); if (state.revealed) card.append(node('span','flash-meaning',item.trs || '收藏时暂无释义，可进入详情查询。')); else card.append(node('small','','想一想，它是什么意思？')); const actions = node('div','review-actions'); const again = button('还需巩固',() => gradeReview(false)); const know = button('已经记住 ✓',() => gradeReview(true),'primary'); again.disabled = know.disabled = !state.revealed; actions.append(again,know,button('查看详情',() => openWord(item))); wrap.append(progress,card,actions); el.append(wrap); }
function gradeReview(known) { const word = state.review[state.reviewIndex].word; const next = state.saved.map(item => item.word === word ? {...item,reviews:(Number(item.reviews)||0)+1,lastReviewed:Date.now(),known} : item); if (!persistSaved(next)) return; state.reviewIndex++; state.reviewed++; state.revealed = false; renderReview(); }
function detailStart(title) { const seq = ++state.detailSeq; const content = $('#detail-content'); content.replaceChildren(); const h = node('h2','detail-title',title); h.id='detail-title'; content.append(h); if (!$('#detail-dialog').open) $('#detail-dialog').showModal(); return {seq,content}; }
function detailCurrent(seq) { return seq === state.detailSeq && $('#detail-dialog').open; }
function addDetailSection(parent,title,load,open=false) { const section = node('details','detail-section'); const summary = node('summary','',title); const body = node('div','detail-body'); section.append(summary,body); parent.append(section); let loaded=false; section.addEventListener('toggle',() => { if (section.open && !loaded) {loaded=true;load(body,() => {loaded=false;section.open=false;section.open=true;});} }); section.open=open; return section; }
async function openWord(item) {
  const word = text(item.word); if (!word) return; const {seq,content} = detailStart(word); const body = node('div'); content.append(body); loading(body,'正在查阅词条…'); const bookId = item.book_id || state.book?.id || '';
  try { const data = await call('wordDetails',{word,book_id:bookId}); if(!detailCurrent(seq)) return; settled(body); body.replaceChildren(); if (!data || typeof data !== 'object') {empty(body,'暂无词条释义','原服务没有返回这个单词的详情。');return;} const full = text(field(data,'full_meaning','fullMeaning')) || rows(data.meanings).map(m => `${text(m.type)} ${Array.isArray(m.trs)?m.trs.join('；'):text(m.trs)}`).join('\n'); const entry = {...item,...data,word,trs:full || text(item.trs)}; body.append(node('p','phonetics',[data.uk&&`英 ${data.uk}`,data.us&&`美 ${data.us}`].filter(Boolean).join('  '))); const actions=node('div','detail-actions'); actions.append(saveButton(entry),button('美音 ▷',e => playVoice(word,1,e.currentTarget)),button('英音 ▷',e => playVoice(word,2,e.currentTarget))); body.append(actions);
    addDetailSection(body,'词义与词形',el => { const meanings=rows(data.meanings); if(meanings.length) meanings.forEach(m => {const p=node('p');p.append(node('span','meaning-type',`${text(m.type)} `),node('span','',Array.isArray(m.trs)?m.trs.map(text).join('；'):text(m.trs)));el.append(p);}); else el.append(node('p','',full || '暂无完整释义')); const forms=[['plural_form','pluralForm','复数'],['thirdpersonsingular','thirdPersonSingular','第三人称单数'],['present_participle','presentParticiple','现在分词'],['past_tense','pastTense','过去式'],['past_participle','pastParticiple','过去分词'],['comparative_degree','comparativeDegree','比较级'],['superlative_degree','superlativeDegree','最高级']]; for(const [a,b,label] of forms){const v=field(data,a,b);if(v) el.append(node('p','muted',`${label} · ${text(v)}`));}},true);
    addDetailSection(body,'词根与词源',async (el,retry) => {loading(el);try{const roots=await call('wordRoots',{word});if(!detailCurrent(seq))return;settled(el);el.replaceChildren();const explanation=text(field(roots,'explaination','explanation')); if(explanation)el.append(node('p','',explanation));if(roots?.structure)el.append(node('p','',text(roots.structure)));rows(roots).forEach(root=>{const name=text(field(root,'derived_word_root','derivedWordRoot'));const pie=text(field(root,'pie_etymology','pieEtymology'));el.append(button(name,()=>openRoot({derived_word_root:name,pie,word_root_explain:root.meaning},'root'),'root-chip'),node('p','muted',text(root.meaning)));});if(!el.childNodes.length)empty(el,'暂无词根资料','原服务尚未提供这个词的词根。');}catch(error){if(detailCurrent(seq))showError(el,error,retry);}});
    addDetailSection(body,'构词解析',async(el,retry)=>{loading(el);try{const data=await call('wordStructure',{word});if(!detailCurrent(seq))return;settled(el);el.replaceChildren();const parts=Array.isArray(data)?data:data?[data]:[];parts.forEach(part=>{for(const key of ['structure','derive','explanation'])if(part[key])el.append(node('p','',text(part[key])));});if(!el.childNodes.length)empty(el,'暂无构词解析','原服务没有返回构词内容。');}catch(error){if(detailCurrent(seq))showError(el,error,retry);}});
    addDetailSection(body,'例句与语境',el => loadSentences(el,word,bookId,seq,1)); body.append(node('p','detail-notice','内容来自原词典。部分内容可能需要登录或原账号的会员权限。'));
  }catch(error){if(detailCurrent(seq))showError(body,error,()=>openWord(item));}
}
async function loadSentences(el,word,bookId,seq,page) { loading(el);try{const data=await call('sentences',{key:word,type:'all',bookId,page,pageSize:10});if(!detailCurrent(seq))return;settled(el);el.replaceChildren();const list=rows(data);if(!list.length)empty(el,'这一页暂无例句','原服务没有返回当前页的例句。');list.forEach(item=>{const box=node('div','sentence');box.append(node('p','',text(item.sentence)),node('p','muted',text(item.translation)));if(item.level||item.location)box.append(node('small','',[text(item.level),text(item.location)].filter(Boolean).join(' · ')));el.append(box);});const pages=node('div','pagination');el.append(pages);pager(pages,page,hasMore(data,list,10),next=>loadSentences(el,word,bookId,seq,next));}catch(error){if(detailCurrent(seq))showError(el,error,()=>loadSentences(el,word,bookId,seq,page));} }
let currentAudio; let audioSeq=0;
async function playVoice(word,type,b) { const seq=++audioSeq; if(currentAudio){currentAudio.pause();currentAudio=null;} b.disabled=true;try{const data=await call('voice',{word,type});if(seq!==audioSeq)return;const url=new URL(text(data?.url),location.href);if(!['https:','http:'].includes(url.protocol)||!text(data?.url))throw new Error('原服务未返回可播放的音频。');currentAudio=new Audio(url.href);await currentAudio.play();}catch(error){if(seq===audioSeq)toast(error.message||'浏览器无法播放这段音频。');}finally{b.disabled=false;} }
function openRoot(item,kind) { const root=text(field(item,'derived_word_root','derivedWordRoot'));const pie=text(item.pie);const {seq,content}=detailStart(kind==='root'?root:pie);content.append(node('p','word-meaning',text(field(item,'word_root_explain','wordRootExplain','chinese_meaning','chineseMeaning','explain'))));if(kind==='pie' && item.explain)content.append(node('p','word-meaning',text(item.explain))); if(kind==='root'){content.append(node('p','muted',`词源 · ${pie || '暂无'}`));const related=node('div','detail-body');content.append(related);loadRootWords(related,{target:state.book?.id||'',pie_etymology:pie,derived_word_root:root},seq,1);}else{const related=node('div','detail-body');content.append(related);loadPieRoots(related,pie,seq);} }
async function loadPieRoots(el,pie,seq) { loading(el);try{const data=await call('treeRoots',{target:state.book?.id||'',type:'all',pie_etymology:pie,classification_1:'',classification_2:''});if(!detailCurrent(seq))return;settled(el);el.replaceChildren();const list=rows(data);if(!list.length)empty(el,'暂无相关词根','原服务没有返回这个词源的相关词根。');list.forEach(item=>{const name=typeof item==='string'?item:text(field(item,'key','derived_word_root','derivedWordRoot'));if(name)el.append(button(name,()=>openRoot({derived_word_root:name,pie,word_root_explain:field(item,'meaning','chinese_meaning')},'root'),'root-chip'));});}catch(error){if(detailCurrent(seq))showError(el,error,()=>loadPieRoots(el,pie,seq));} }
async function loadRootWords(el,params,seq,page) { loading(el);try{const data=await call('treeWords',{...params,size:20,page,offset:(page-1)*20});if(!detailCurrent(seq))return;settled(el);el.replaceChildren();const list=rows(data);if(!list.length)empty(el,'暂无相关单词','原服务没有返回这一页的派生单词。');list.forEach(item=>el.append(wordCard(item)));const pages=node('div','pagination');el.append(pages);pager(pages,page,hasMore(data,list,20),next=>loadRootWords(el,params,seq,next));}catch(error){if(detailCurrent(seq))showError(el,error,()=>loadRootWords(el,params,seq,page));} }
function bookValue(item,key) { return field(item,key,key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase())); }
function payLabel(item) { const value=bookValue(item,'pay_status'); return value === '' ? '以原服务权限为准' : {0:'免费词书',1:'需购买',2:'已购买',3:'会员免费'}[Number(value)] || '以原服务权限为准'; }
async function loadCategories() { const seq=++state.categorySeq;const previous=$('#primary-category').value;try{const data=await call('primaryCategories');if(seq!==state.categorySeq)return;const select=$('#primary-category');const list=rows(data);select.replaceChildren(new Option('请选择分类',''));list.forEach(item=>select.add(new Option(text(item.name),text(item.id))));if(list.length){select.value=list.some(item=>text(item.id)===previous)?previous:text(list[0].id);await changePrimary();}else empty($('#book-results'),'暂无词书分类','原服务暂未提供分类，请稍后刷新。');}catch(error){toast(`分类加载失败：${error.message}`);} }
async function changePrimary() { const seq=++state.categorySeq;const id=$('#primary-category').value;const select=$('#secondary-category');select.replaceChildren(new Option(id?'正在加载…':'请先选择一级分类',''));select.disabled=true;++state.bookSeq;$('#book-pages').replaceChildren();if(!id){state.bookPage=1;loadBooks();return;}loading($('#book-results'),'正在载入分类…');try{const data=await call('secondaryCategories',{id});if(seq!==state.categorySeq)return;const list=rows(data);select.replaceChildren(new Option(list.length?'请选择二级分类':'暂无二级分类',''));list.forEach(item=>select.add(new Option(text(item.name),text(item.id))));select.disabled=!list.length;if(list.length){select.value=text(list[0].id);state.bookPage=1;loadBooks();}else empty($('#book-results'),'此分类暂无词书','可以选择其他一级分类，或返回推荐词书。');}catch(error){if(seq===state.categorySeq)showError($('#book-results'),error,changePrimary);} }
async function loadBooks(page = 1) {
  const seq=++state.bookSeq;state.bookPage=page;const el=$('#book-results');el.dataset.source=state.bookSource;$('#book-pages').replaceChildren();$('#book-filters').hidden=state.bookSource==='shelf';
  if(state.bookSource==='shelf'&&!state.user){empty(el,'登录，查看你的书架','书架来自原应用账号；本机收藏可在“我的生词”中查看。',{label:'登录账号',run:openAccount});return;} const category=$('#secondary-category').value; if(state.bookSource==='catalog'&&!category){empty(el,'请选择词书分类','选择二级分类后显示对应词书。');return;} loading(el,'正在载入词书…');
   try{const name=state.bookSource==='shelf'?'myBooks':category?'books':'homeBooks';const params=name==='myBooks'?{type:3,page,size:PAGE_SIZE}:name==='books'?{category_id:category,page,size:PAGE_SIZE}:{};const data=await call(name,params);if(seq!==state.bookSeq)return;const list=rows(data);settled(el);el.replaceChildren();if(!list.length)empty(el,'这里还没有词书',state.bookSource==='shelf'?'原服务没有返回当前账号的词书。':'试试其他分类，或稍后再来看看。');list.forEach(item=>el.append(bookCard(item)));if(name!=='homeBooks')pager($('#book-pages'),page,hasMore(data,list,PAGE_SIZE),loadBooks);}catch(error){if(seq===state.bookSeq)showError(el,error,()=>loadBooks(page));}
}
function bookCard(item) {
  const card=node('article','book-card');const cover=node('div','book-cover');cover.setAttribute('aria-hidden','true');cover.append(node('span','cover-mark','词'),node('span','cover-caption','WORDS'));
  const info=node('div','book-info');info.append(node('span','book-category',text(item.category)||'词汇学习'),node('h3','',text(item.name)),node('p','muted',`${text(bookValue(item,'word_count'))||'—'} 个单词`),node('span','tag',payLabel(item)));
  const actions=node('div','book-actions');actions.append(button('开始学习',()=>activateBook(item),'primary start-learning'),button('词书详情',()=>openBook(item),'quiet'));
  if(state.user&&text(item.id)){const remove=state.bookSource==='shelf';actions.append(button(remove?'移出书架':'加入书架',event=>updateShelf(item,remove,event),'small-link'));}
  card.append(cover,info,actions);return card;
}
async function updateShelf(item,remove,event) {
  if(!state.user){toast('请先登录账号。');return;}if(remove&&!window.confirm(`将“${text(item.name)}”移出书架？`))return;const b=event.currentTarget;b.disabled=true;
  try{await call(remove?'delUserBook':'addUserBook',{book_id:item.id});toast(remove?'已移出书架':'已加入书架');await loadBooks(state.bookPage);}catch(error){toast(error.message||'书架更新失败，请稍后重试。');}finally{b.disabled=false;}
}
async function openBook(item) { const {seq,content}=detailStart(text(item.name));const el=node('div','detail-body');content.append(el);loading(el);try{const result=await call('bookInfo',{id:item.id});if(!detailCurrent(seq))return;const data={...item,...(result&&typeof result==='object'&&!Array.isArray(result)?result:{})};settled(el);el.replaceChildren(node('p','',`${text(bookValue(data,'word_count'))||'—'} 个词条`),node('p','',payLabel(data)));if(data.purchaseExplain)el.append(node('p','notice',text(data.purchaseExplain)));el.append(node('p','notice','可以开始每日学习，学习进度会保存在原账号并支持与手机同步。'));el.append(button('开始学习',()=>activateBook({...item,...data}),'primary'));el.append(button('在这本词书中查词',()=>{state.book={id:text(item.id),name:text(data.name)};$('#detail-dialog').close();renderBookContext();setView('search');$('#search-input').focus();},'quiet'));const desc=text(bookValue(data,'desc_url'));if(desc){try{const url=new URL(desc);if(['https:','http:'].includes(url.protocol)){const a=node('a','small-link','查看原服务介绍 ↗');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';el.append(a);}}catch{}}}catch(error){if(detailCurrent(seq))showError(el,error,()=>openBook(item));} }
function renderBookContext() { const el=$('#book-context');el.hidden=!state.book;el.replaceChildren();if(state.book)el.append(node('span','',`词书上下文：${state.book.name}`),button('取消',()=>{state.book=null;renderBookContext();},'small-link')); }
function dailyBookKey() { return state.user?.id ? `rootwords:daily:v1:user:${state.user.id}` : ''; }
function dailyIdentity() { return `${state.user?.id || ''}:${state.dailyBook?.id || ''}`; }
function dailyCurrent(seq, identity) { return seq === state.dailySeq && identity === dailyIdentity(); }
function resetDaily() {
  ++audioSeq; if(currentAudio)currentAudio.pause(); state.book=null; renderBookContext();
  clearInterval(state.dailyTimer); state.dailyTimer = null; ++state.dailySeq; state.daily = null; state.dailyBook = null; state.dailyBusy = false; state.dailyConflict = false; state.dailyRevealed = false; state.dailyStatus = ''; state.dailyMode = 'new'; state.dailyFocus = false;
  if (state.user) { try { const book = JSON.parse(localStorage.getItem(dailyBookKey()) || 'null'); if (book && typeof book.id === 'string' && book.id && typeof book.name === 'string') state.dailyBook = book; } catch { toast('无法读取上次学习的词书，请重新从书架选择。'); } }
  renderDaily();
  if (state.dailyBook) { state.dailyTimer = setInterval(autoSyncDaily, 300000); loadDaily(true); }
}
function activateBook(item) {
  if (!state.user) { setView('daily'); openAccount(); return; }
  const id = text(field(item, 'id', 'book_id', 'bookId')); if (!id) { toast('这本词书缺少编号，暂时无法学习。'); return; }
  const book = {id, name: text(item.name) || '我的词书'};
  try { localStorage.setItem(dailyBookKey(), JSON.stringify(book)); } catch { toast('浏览器无法保存词书，下次访问需重新选择。'); }
  clearInterval(state.dailyTimer); ++audioSeq; if(currentAudio)currentAudio.pause(); ++state.dailySeq; state.daily = null; state.dailyBook = book; state.dailyBusy = false; state.dailyConflict = false; state.dailyStatus = ''; state.dailyRevealed = false; state.dailyFocus = false; state.book = book; renderBookContext();
  $('#detail-dialog').close(); state.dailyTimer = setInterval(autoSyncDaily, 300000); setView('daily');
}
function autoSyncDaily() { if (state.user && state.dailyBook && state.daily && !state.dailyBusy && !state.dailyConflict && navigator.onLine !== false && document.visibilityState !== 'hidden') dailyAction('sync'); }
async function loadDaily(initial = false) {
  if (!state.sessionReady || !state.user || !state.dailyBook) { renderDaily(); return; }
  if (state.dailyBusy) return;
  if (state.daily && !initial) { renderDaily(); return; }
  const identity=dailyIdentity(); const loaded=await dailyAction('state');
  if (loaded && identity===dailyIdentity() && state.daily && !state.dailyBusy && !state.dailyConflict) autoSyncDaily();
}
function applyDaily(result) {
  if (!result.learning || typeof result.learning !== 'object' || !Number.isSafeInteger(result.revision)) throw new Error('学习响应不完整，请重试。');
  state.daily = result; state.dailyRevealed = false;
  const stage = result.learning.current?.stage; const mode={STUDY:'new',EBBINGHAUS_REVIEW:'review',SUMMARY:'summary'}[stage]||stage; if (['new','review','summary'].includes(mode)) state.dailyMode = mode;
}
function dailySyncLabel(result) {
  if (result.dirty) return '已保存网页进度 · 待上传手机/云端';
  if (!result.lastAck) return '网页进度已读取 · 云端尚无确认记录';
  const raw = Number(result.lastAck); const date = new Date(Number.isFinite(raw) ? (raw < 1e12 ? raw * 1000 : raw) : result.lastAck);
  return `云端已确认${Number.isFinite(date.getTime()) ? ' · ' + date.toLocaleString('zh-CN') : ''}`;
}
async function dailyAction(action, params = {}) {
  if (!state.user || !state.dailyBook || state.dailyBusy || (action !== 'state' && action !== 'sync' && !state.daily)) return false;
  if(state.dailyConflict&&(action!=='sync'||!['cloud','local'].includes(params.resolve)))return false;
  const identity = dailyIdentity(); const seq = ++state.dailySeq; const bookId = state.dailyBook.id;
  state.dailyBusy = true; state.dailyStatus = action === 'sync' ? '正在与手机/云端同步…' : action === 'answer' ? '正在保存回答…' : '正在载入学习进度…'; renderDaily();
  try {
    const result = await request('./api/learning', {book_id:bookId, action, revision:state.daily?.revision, ...(action==='sync'?{resolve:''}:{}), ...params}, 90000);
    if (!dailyCurrent(seq, identity)) return false; applyDaily(result); if(action==='next'||action==='answer') state.dailyFocus=!!result.learning.current; state.dailyConflict = false; state.dailyStatus = dailySyncLabel(result); return true;
  } catch (error) {
    if (!dailyCurrent(seq, identity)) return false;
    if (action === 'sync' && error.conflict) {
      state.dailyConflict=true; state.dailyStatus='手机/云端和网页进度都有更新，请手动选择。另一份会保留备份。';
    } else if (error.status === 409) {
      state.dailyConflict = false;
      const message = '进度已被其他页面更新，已重新读取；请确认当前任务后再操作。';
      try { const result = await request('./api/learning', {book_id:bookId, action:'state'},90000); if (!dailyCurrent(seq, identity)) return false; applyDaily(result); state.dailyStatus = message; } catch (refreshError) { if (dailyCurrent(seq, identity)) state.dailyStatus = `${message} 刷新失败：${refreshError.message}`; }
    } else state.dailyStatus = `${action === 'sync' ? '同步失败，网页进度已保留' : '操作未完成'}：${error.message}`;
    return false;
  } finally { if (dailyCurrent(seq, identity)) { state.dailyBusy = false; renderDaily(); } }
}
function dailyControls() {
  const unavailable = state.dailyBusy || !state.user || !state.dailyBook || !state.daily;
  $$('#view-daily button, #view-daily input').forEach(el => { if (!el.dataset.dailyAlways) el.disabled = unavailable || (state.dailyConflict && !el.dataset.dailyResolve); });
  if(state.daily?.learning.current)$$('[data-daily-mode]').forEach(b=>{if(b.dataset.dailyMode!==state.daily.learning.current.stage)b.disabled=true;});
  $('#daily-content').setAttribute('aria-busy', String(state.dailyBusy));
}
function renderDaily() {
  const el = $('#daily-content'); const stats = $('#daily-stats'); stats.replaceChildren(); $('#daily-sync-status').textContent = state.dailyStatus || '等待加载';
    const currentTask=state.daily?.learning?.current; const studying=!!currentTask&&state.dailyFocus&&!state.dailyConflict;
  $('#view-daily').classList.toggle('is-studying',studying);$('#daily-focus-bar').hidden=!studying;
  $('#daily-book-name').textContent=state.dailyBook?.name||'选一本词书，开始今天的学习';
  $('#daily-focus-progress').textContent=state.daily?(state.dailyMode==='review'?`待复习 ${state.daily.learning.reviewDue} 词`:state.dailyMode==='summary'?`待巩固 ${state.daily.learning.summaryCount} 词`:`今日新学 ${state.daily.learning.todayLearned} / ${state.daily.learning.dailyNum}`):'';
  const counts={new:state.daily?.learning.newRemaining,review:state.daily?.learning.reviewDue,summary:state.daily?.learning.summaryCount};
  $$('[data-daily-mode]').forEach(b=>{const mode=b.dataset.dailyMode;const active=mode===state.dailyMode;b.setAttribute('aria-pressed',String(active));b.className=`task-tile task-${mode}`;b.replaceChildren(node('span','task-label',{new:'学习新词',review:'到期复习',summary:'巩固错题'}[mode]),node('strong','task-count',counts[mode]??'—'),node('span','task-caption',{new:'从今天的计划开始',review:'温习，记得更牢',summary:'再练一次不熟的词'}[mode]),node('span','task-arrow','↗'));});
  $('.sync-strip').classList.toggle('sync-warning',!!state.dailyStatus&&/失败|未完成|都有更新/.test(state.dailyStatus));
  if (!state.sessionReady || !state.user || !state.dailyBook) {
    const ready = state.sessionReady; empty(el, !ready ? '正在确认账号' : !state.user ? '登录，继续每日学习' : '选一本词书开始', !ready ? '账号确认后加载学习进度。' : !state.user ? '每日学习与原账号同步；“我的生词”收藏仍仅保存在此浏览器。' : '到词书目录打开“我的书架”，点击词书的“开始学习”。', !ready ? null : !state.user ? {label:'登录账号',run:openAccount} : {label:'去我的书架',run:openDailyShelf});
    $$('#daily-content button').forEach(b => b.dataset.dailyAlways = 'true'); dailyControls(); return;
  }

  if (!state.daily) { empty(el, state.dailyBusy ? '正在载入学习进度' : '暂时无法读取学习进度', state.dailyStatus || '请稍后重试。', state.dailyBusy ? null : {label:'重新加载',run:() => loadDaily(true)}); $$('#daily-content button').forEach(b => b.dataset.dailyAlways = 'true'); dailyControls(); return; }
  const learning = state.daily.learning; $('#daily-num').value = learning.dailyNum;
  for (const [label,value] of [['今日已学',`${learning.todayLearned} / ${learning.dailyNum}`],['全书进度',`${learning.learned} / ${learning.total}`]]) { const box = node('div','daily-stat'); box.append(node('strong','',value),node('span','',label)); stats.append(box); }
  el.replaceChildren();
  if (state.dailyConflict) { const box = node('div','daily-card'); box.append(node('p','','手机/云端和网页都有更新。明确选择一份进度继续，另一份会保留备份。')); const actions = node('div','daily-conflict'); for (const [label,resolve] of [['采用手机/云端进度','cloud'],['采用网页进度','local']]) { const b = button(label,() => dailyAction('sync',{resolve}),'quiet'); b.dataset.dailyResolve = resolve; actions.append(b); } box.append(actions); el.append(box); }
  const current = learning.current;
  if (!current || !state.dailyFocus) {
    const box=node('div','daily-ready');const copy=node('div');copy.append(node('strong','',current?'继续上次的练习':learning.newRemaining||learning.reviewDue?'准备好，开始今天的学习':'今日计划已完成'),node('p','muted',current?'当前题目已保存。完成本批练习后，可以切换任务。':learning.newRemaining||learning.reviewDue?'选择上方任务，每次专注一个单词。':'可以巩固错题，或明天继续。'));box.append(copy);
    if(current)box.append(button('继续学习',()=>{state.dailyFocus=true;renderDaily();window.scrollTo({top:0,behavior:'instant'});},'primary'));el.append(box);dailyControls();return;
  }
  const word = current.word; const layout = node('div','daily-card compact-study'); const card = node('div','study-question'); layout.append(card); el.append(layout);
  const labels = {RECOLLECT:'回想词义',SPELL:'拼写单词',SELECT_CHINESE:'选择释义',SELECT_WORD:'选择单词',VOICE:'听音选词'}; card.append(node('span','tag',`${learning.date} · ${{new:'新词',review:'复习',summary:'错题'}[state.dailyMode] || '学习'} · ${labels[current.type] || current.type}`));
  if (!word || !text(word.word)) { card.append(node('p','','当前词条数据缺失，请同步或重新载入。')); dailyControls(); return; }
  const meaning = text(field(word,'full_meaning','fullMeaning','trs','meaning')) || '暂无释义';
  if (['RECOLLECT','SELECT_CHINESE'].includes(current.type)) {card.append(node('h2','study-word',word.word),node('p','phonetics',text(field(word,'soundmark','uk','us'))));const voices=node('div','study-voices');voices.append(button('英音 ▷',event=>playVoice(word.word,2,event.currentTarget),'quiet'),button('美音 ▷',event=>playVoice(word.word,1,event.currentTarget),'quiet'));card.append(voices);}
  if (current.type === 'RECOLLECT') {
    if (!state.dailyRevealed) {card.append(node('p','recall-prompt','先想一想，这个单词是什么意思？'),button('显示释义',() => {state.dailyRevealed = true; renderDaily();},'primary reveal-answer'));}
    else { card.append(node('p','daily-meaning',meaning)); const actions = node('div','daily-card-actions answer-actions'); actions.append(button('不熟，再巩固',() => answerDaily(false)),button('已经记住 ✓',() => answerDaily(true),'primary')); card.append(actions); }
  } else if (current.type === 'SPELL') {
    card.append(node('p','daily-meaning',meaning)); const form = node('form'); const label = node('label','','根据释义拼写单词'); const input = node('input'); input.type = 'text'; input.autocomplete = 'off'; input.autocapitalize = 'none'; input.spellcheck = false; input.required = true; input.maxLength=200; input.setAttribute('aria-label','单词拼写'); label.append(input); const submit = node('button','primary','提交拼写'); submit.type = 'submit'; form.append(label,submit); form.addEventListener('submit',event => {event.preventDefault(); if (form.reportValidity()&&input.value.trim())answerDaily(undefined,{answerText:input.value.trim()});}); card.append(form);
  } else if (['SELECT_CHINESE','SELECT_WORD','VOICE'].includes(current.type)) {
    if (current.type === 'SELECT_WORD') card.append(node('p','daily-meaning',meaning));
    if (current.type === 'VOICE') card.append(button('播放原声 ▷',event => playVoice(word.word,1,event.currentTarget),'primary'));
    const choices = Array.isArray(learning.choices) ? learning.choices : [];
    if (!choices.length) card.append(node('p','notice','当前练习缺少选项，无法提交答案。请同步后恢复练习；原任务会保留。'));
    else { const options = node('div','daily-choices'); choices.forEach(choice => options.append(button(current.type === 'SELECT_CHINESE' ? text(choice.meaning) : text(choice.word),() => answerDaily(undefined,{selectedWordId:choice.wordId})))); card.append(options); }
  } else card.append(node('p','notice','暂不支持此练习类型，原任务已保留。请稍后同步恢复。'));
  const extra = node('aside','study-reference'); extra.setAttribute('aria-label','单词解析');
  if (state.dailyRevealed && current.type==='RECOLLECT') {
    layout.classList.add('has-reference');
    extra.append(node('h3','','单词解析'));
    for(const [label,value] of [['核心词义',word.key_meaning],['词根',word.rootvariant],['词源',word.etymology_trans],['词源原文',word.etymology],['词汇分类',[word.classification_1,word.classification_2].filter(Boolean).join(' · ')]]) {
      if(!text(value))continue;const section=node('section','reference-section');section.append(node('h4','',label),node('p','',text(value)));extra.append(section);
    }
    layout.append(extra);
    const full = node('div','study-full'); layout.append(full);
    loadStudyDetails(full, word, state.dailyBook.id, card, extra);
  }
  dailyControls();
}
const studyDetailCache = new Map();
function studyData(name, params) {
  const key=JSON.stringify([state.user?.id,name,params]);
  if(!studyDetailCache.has(key)){
    const result=call(name,params).catch(error=>{studyDetailCache.delete(key);throw error;});
    studyDetailCache.set(key,result);if(studyDetailCache.size>100)studyDetailCache.delete(studyDetailCache.keys().next().value);
  }
  return studyDetailCache.get(key);
}
function loadStudyDetails(parent, word, bookId, question, reference) {
  const identity=dailyIdentity(); const wordId=state.daily.learning.current.wordId;
  const current=()=>parent.isConnected&&dailyIdentity()===identity&&state.daily?.learning.current?.wordId===wordId&&state.dailyRevealed;
  function section(title, load, target = parent) {
    const box=node('section','study-full-section');const body=node('div','inline-body');box.append(node('h3','',title),body);target.append(box);
    const run=async()=>{loading(body,'正在加载…');try{await load(body);if(current()){settled(body);if(!body.childNodes.length)body.append(node('p','muted','原服务暂无此项内容。'));}}catch(error){if(current()){settled(body);body.replaceChildren(node('p','inline-error',error.message),button('重试此项',run,'small-link'));}}};run();return body;
  }
  section('完整释义与词形',async body=>{
    const data=await studyData('wordDetails',{word:word.word,book_id:bookId});if(!current())return;body.replaceChildren();
    const meanings=rows(data?.meanings);if(meanings.length)for(const m of meanings){const p=node('p','inline-meaning');p.append(node('strong','',text(m.type)+' '),node('span','',Array.isArray(m.trs)?m.trs.map(text).join('；'):text(m.trs)));body.append(p);}else if(text(field(data,'full_meaning','fullMeaning')))body.append(node('p','inline-meaning',text(field(data,'full_meaning','fullMeaning'))));
    const forms=[['plural_form','pluralForm','复数'],['thirdpersonsingular','thirdPersonSingular','第三人称单数'],['present_participle','presentParticiple','现在分词'],['past_tense','pastTense','过去式'],['past_participle','pastParticiple','过去分词'],['comparative_degree','comparativeDegree','比较级'],['superlative_degree','superlativeDegree','最高级']];
    const list=node('dl','word-forms');for(const [a,b,label] of forms){const value=text(field(data,a,b));if(value)list.append(node('dt','',label),node('dd','',value));}if(list.childNodes.length)body.append(list);
    if(meanings.length||text(field(data,'full_meaning','fullMeaning')))question.querySelector('.daily-meaning')?.remove();
    const actions=question.querySelector('.answer-actions');if(actions)question.append(actions);
  }, question);
  section('同源词与派生词',async body=>{
    const roots=await studyData('wordRoots',{word:word.word});if(!current())return;body.replaceChildren();
    const entries=rows(roots).filter(root=>text(field(root,'derived_word_root','derivedWordRoot')));
    if(!entries.length&&word.etymology)entries.push({pie_etymology:word.etymology,derived_word_root:''});
    await Promise.all(entries.map(async root=>{
      const group=node('div','related-group');const list=node('div');const pages=node('div','pagination');const name=text(field(root,'derived_word_root','derivedWordRoot'));group.append(node('h4','',name||text(word.etymology)),list,pages);body.append(group);
      const load=async page=>{loading(list,'正在加载相关词…');try{const data=await studyData('treeWords',{target:bookId,pie_etymology:text(field(root,'pie_etymology','pieEtymology','pie'))||text(word.etymology),derived_word_root:name,size:20,page,offset:(page-1)*20});if(!current())return;settled(list);list.replaceChildren();const items=rows(data);for(const item of items){const p=node('p','related-word');p.append(node('strong','',text(item.word)),node('span','',text(field(item,'trs','full_meaning','fullMeaning','meaning'))));list.append(p);}if(!items.length)list.append(node('p','muted','原服务暂无相关词。'));pager(pages,page,hasMore(data,items,20),load);}catch(error){if(current()){settled(list);list.replaceChildren(node('p','inline-error',error.message),button('重试',()=>load(page),'small-link'));}}};await load(1);
    }));
  });
  section('词根与词源详解',async body=>{
    const data=await studyData('wordRoots',{word:word.word});if(!current())return;body.replaceChildren();
    for(const value of [field(data,'explaination','explanation'),data?.structure])if(text(value))body.append(node('p','',text(value)));
    for(const root of rows(data)){const name=text(field(root,'derived_word_root','derivedWordRoot'));const meaning=text(field(root,'meaning','word_root_explain','wordRootExplain'));if(name||meaning)body.append(node('p','',`${name} ${meaning}`));}
  }, reference);
  section('构词解析',async body=>{
    const data=await studyData('wordStructure',{word:word.word});if(!current())return;body.replaceChildren();
    for(const part of Array.isArray(data)?data:data?[data]:[])for(const key of ['structure','derive','explanation'])if(text(part[key]))body.append(node('p','',text(part[key])));
  }, reference);
  section('例句与语境',async body=>{
    const load=async page=>{loading(body,'正在加载例句…');try{const data=await studyData('sentences',{key:word.word,type:'all',bookId,page,pageSize:10});if(!current())return;settled(body);body.replaceChildren();const items=rows(data);for(const item of items){const box=node('div','sentence');box.append(node('p','',text(item.sentence)),node('p','muted',text(item.translation)));if(item.level||item.location)box.append(node('small','',[text(item.level),text(item.location)].filter(Boolean).join(' · ')));body.append(box);}if(!items.length)body.append(node('p','muted','原服务暂无例句。'));const pages=node('div','pagination');body.append(pages);pager(pages,page,hasMore(data,items,10),load);}catch(error){if(current()){settled(body);body.replaceChildren(node('p','inline-error',error.message),button('重试此项',()=>load(page),'small-link'));}}};await load(1);
  });
}
async function answerDaily(known, extra = {}) {
  const current = state.daily?.learning?.current; if (!current || state.dailyBusy || state.dailyConflict) return;
  const identity = dailyIdentity(); ++audioSeq; if(currentAudio)currentAudio.pause();
  if (await dailyAction('answer',{wordId:current.wordId,type:current.type,...(current.type==='RECOLLECT'?{known}:{}),...extra})) { if (identity === dailyIdentity()) toast('回答已保存到服务器，待同步手机/云端。'); }
}
function openDailyShelf() { state.bookSource = 'shelf'; $$('[data-book-source]').forEach(b => {const active=b.dataset.bookSource==='shelf';b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));}); setView('books'); }
function syncAccount() { ++state.bookSeq; studyDetailCache.clear(); state.review=[]; resetDaily(); $('#account-label').textContent=state.user?.nickname|| (state.user?'我的账号':'登录账号'); const scope=state.user?`${state.user.nickname||'当前账号'}的生词与复习记录仅保存在此浏览器，不会云同步。`:'游客的生词与复习记录仅保存在此浏览器；登录后使用独立的账号收藏。';$$('.local-scope').forEach(el=>{el.textContent=scope;});loadSaved();if(state.view==='saved')renderSaved();if(state.view==='review')startReview();if(state.view==='books')loadBooks(); }
function openAccount() { $('#login-error').textContent='';const form=$('#login-form');const info=$('#account-info');form.hidden=!!state.user;info.hidden=!state.user;info.replaceChildren();if(state.user){$('#login-title').textContent=state.user.nickname||'我的账号';const details=node('div','account-details');details.append(node('p','',state.user.userPhone?`手机号 · ${state.user.userPhone}`:'已登录原应用账号'),node('span','membership',state.user.membershipStatus||(Number(state.user.memberLevel)>0?'会员账号':'普通账号')),node('p','muted','会员可用内容由原服务判断。此浏览器中的收藏按账号独立保存。'));details.append(button('退出登录',logout));info.append(details);}else $('#login-title').textContent='欢迎回到词根单词';if(!$('#login-dialog').open)$('#login-dialog').showModal(); }
async function logout(event) { const b=event.currentTarget;b.disabled=true;try{await request('./api/logout',{});state.user=null;state.detailSeq++;$('#detail-dialog').close();$('#login-dialog').close();syncAccount();toast('已退出登录，当前为游客收藏。');}catch(error){toast(error.message);}finally{b.disabled=false;} }
function setLoginMode(mode) { state.loginMode=mode;$$('[data-login-mode]').forEach(b=>{const active=b.dataset.loginMode===mode;b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));});$('#password-field').hidden=mode!=='password';$('#code-field').hidden=mode!=='code';$('#login-password').disabled=mode!=='password';$('#login-password').required=mode==='password';$('#login-code').disabled=mode!=='code';$('#login-code').required=mode==='code';$('#login-error').textContent=''; }
let smsUntil=0;let smsTimer;
async function sendCode() { const phone=$('#login-phone');if(!phone.reportValidity())return;const b=$('#send-code');b.disabled=true;$('#login-error').textContent='';try{await request('./api/sms',{phone:phone.value.trim()});smsUntil=Date.now()+60000;toast('验证码已发送，请查看短信。');smsTimer=setInterval(()=>{const seconds=Math.ceil((smsUntil-Date.now())/1000);b.textContent=seconds>0?`${seconds} 秒后重发`:'获取验证码';if(seconds<=0){clearInterval(smsTimer);b.disabled=false;}},1000);b.textContent='60 秒后重发';}catch(error){$('#login-error').textContent=error.message;b.disabled=false;} }
async function login(event) { event.preventDefault();const form=$('#login-form');if(!form.reportValidity())return;const b=$('#login-submit');b.disabled=true;b.textContent='正在登录…';$('#login-error').textContent='';const mode=state.loginMode;const payload={mode,phone:$('#login-phone').value.trim(),[mode==='password'?'password':'code']:mode==='password'?$('#login-password').value:$('#login-code').value.trim()};try{const result=await request('./api/login',payload);if(!result.user?.id)throw new Error('登录响应缺少账号信息，请重试。');state.user=result.user;state.sessionReady=true;state.detailSeq++;$('#detail-dialog').close();syncAccount();$('#login-dialog').close();toast('登录成功，已切换到此账号的本机收藏。');}catch(error){$('#login-error').textContent=error.message;}finally{$('#login-password').value='';$('#login-code').value='';b.disabled=false;b.textContent='登录';} }
$$('[data-view]').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.view)));
$('.brand').addEventListener('click',()=>setView('search'));
window.addEventListener('hashchange',()=>setView(location.hash.slice(1)));
$('#search-form').addEventListener('submit',event=>{event.preventDefault();search();});
$$('[data-search-kind]').forEach(b=>b.addEventListener('click',()=>{++state.searchSeq;setKind(b.dataset.searchKind);if($('#search-input').value.trim())search();}));
$$('[data-query]').forEach(b=>b.addEventListener('click',()=>{setKind(b.dataset.kind||'word');$('#search-input').value=b.dataset.query;search();}));
$$('[data-close]').forEach(b=>b.addEventListener('click',()=>document.getElementById(b.dataset.close).close()));
$('#detail-dialog').addEventListener('close',()=>{state.detailSeq++;audioSeq++;if(currentAudio)currentAudio.pause();});
$('#login-dialog').addEventListener('close',()=>{$('#login-password').value='';$('#login-code').value='';});
$('#account-button').addEventListener('click',openAccount);
$$('[data-login-mode]').forEach(b=>b.addEventListener('click',()=>setLoginMode(b.dataset.loginMode)));
$('#send-code').addEventListener('click',sendCode);$('#login-form').addEventListener('submit',login);
$('#start-review').addEventListener('click',()=>{startReview();setView('review');});
$$('[data-book-source]').forEach(b=>b.addEventListener('click',()=>{state.bookSource=b.dataset.bookSource;$$('[data-book-source]').forEach(item=>{const active=item===b;item.classList.toggle('selected',active);item.setAttribute('aria-pressed',String(active));});loadBooks();}));
$('#primary-category').addEventListener('change',changePrimary);$('#secondary-category').addEventListener('change',()=>loadBooks());$('#refresh-books').addEventListener('click',()=>{if(state.bookSource==='shelf')loadBooks();else loadCategories();});
$('#daily-plan').addEventListener('submit',event=>{
  event.preventDefault(); const input=$('#daily-num'); if(!input.reportValidity())return;
  const dailyNum=Number(input.value); if(!Number.isSafeInteger(dailyNum)||dailyNum<1||dailyNum>200){toast('每日新学量须为 1–200 的整数。');return;}
  dailyAction('plan',{dailyNum});
});
$('#daily-sync').addEventListener('click',()=>dailyAction('sync'));
$('#daily-back').addEventListener('click',()=>{state.dailyFocus=false;renderDaily();});
$('#daily-switch-book').addEventListener('click',openDailyShelf);
$$('[data-daily-mode]').forEach(b=>b.addEventListener('click',()=>{state.dailyMode=b.dataset.dailyMode;dailyAction('next',{mode:state.dailyMode});}));
window.addEventListener('online',autoSyncDaily);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')autoSyncDaily();});
window.addEventListener('storage',event=>{if(event.key===storageKey()){loadSaved();if(state.view==='saved')renderSaved();if(state.view==='review')startReview();}});
async function initialize() { empty($('#search-results'),'从好奇开始，认识一个新单词','输入你想了解的词，查看它的释义、词根和例句。');setView(location.hash.slice(1)||'search');try{const result=await request('./api/session');state.user=result.user||null;state.sessionReady=true;syncAccount();}catch(error){toast(`账号状态读取失败：${error.message}`);$('#account-label').textContent='重试连接';$('#account-button').addEventListener('click',()=>{if(!state.sessionReady)initialize();},{once:true});}loadCategories(); }
initialize();
