import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
import {createApp} from '../server.mjs';
import {createProgressStore} from '../progress.mjs';
const store=createProgressStore({directory:'/tmp/admin-browser-progress',upstream:async()=>({status:200,data:[]})});
const server=createApp({upstream:async()=>({status:200,data:[]}),progressStore:store});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const calls=[];let registrationOpen=true;let disabled=false;
let self={id:'admin-id',username:'root_admin',role:'admin',local:true,phoneMasked:'138****0000'};
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,method=request.method();let body={};
  if(request.postData())body=JSON.parse(request.postData());calls.push({method,path,body});
  let result={};
  if(path==='/api/session')result={user:self};
  else if(path==='/api/account'&&method==='PATCH'){
   if(body.currentPassword==='incorrect') return route.fulfill({status:403,json:{msg:'当前密码不正确'}});
   if(body.username) self={...self,username:body.username};
   result={user:self};
  }
  else if(path==='/api/admin/users'&&method==='GET')result={users:[{id:'user-id',username:'learner_1',role:'user',disabled,createdAt:2},{id:'admin-id',username:'root_admin',role:'admin',disabled:false,createdAt:1}]};
  else if(path==='/api/admin/settings'&&method==='GET')result={registrationOpen};
  else if(path==='/api/admin/users/user-id'&&method==='PATCH'){disabled=body.disabled;result={user:{id:'user-id',username:'learner_1',role:'user',disabled,createdAt:2}};}
  else if(path==='/api/admin/settings'&&method==='PUT'){registrationOpen=body.registrationOpen;result={registrationOpen};}
  await route.fulfill({json:result});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
 await page.locator('#account-button').click();const panel=page.getByRole('region',{name:'管理员用户管理'});await panel.waitFor();
 const close=page.getByRole('button',{name:'关闭弹窗',exact:true});assert.equal(await close.evaluate(element=>getComputedStyle(element).backgroundColor),'rgba(0, 0, 0, 0)');assert.equal(await close.evaluate(element=>getComputedStyle(element).borderWidth),'0px');
 await panel.getByText('learner_1',{exact:true}).waitFor();await page.getByText('正在更新管理信息…',{exact:true}).waitFor({state:'detached'});
 const registration=panel.getByRole('checkbox',{name:'允许新用户注册'});assert.equal(await registration.isChecked(),true);
 const learner=panel.locator('li').filter({hasText:'learner_1'});await learner.getByRole('button',{name:'停用',exact:true}).click();await learner.getByText('已停用',{exact:true}).waitFor();
 await registration.click();await page.waitForFunction(()=>document.querySelector('.admin-setting input').checked===false);
 assert.deepEqual(calls.filter(call=>call.path==='/api/admin/users'&&call.method==='GET').map(call=>call.method),['GET']);
 assert.deepEqual(calls.filter(call=>call.path==='/api/admin/settings'&&call.method==='GET').map(call=>call.method),['GET']);
 assert.deepEqual(calls.find(call=>call.path==='/api/admin/users/user-id')?.body,{disabled:true});
  assert.deepEqual(calls.find(call=>call.path==='/api/admin/settings'&&call.method==='PUT')?.body,{registrationOpen:false});
 await page.getByText('修改用户名或密码',{exact:true}).click();
 const form=page.getByRole('form',{name:'修改账号'});
 const save=form.getByRole('button',{name:'保存账号修改'});
 await form.getByLabel('用户名',{exact:true}).fill('updated_admin');
 await form.getByLabel('当前密码',{exact:true}).fill('incorrect');
 await save.click();
 await form.getByRole('alert').getByText('当前密码不正确').waitFor();
 await form.getByLabel('当前密码',{exact:true}).fill('old-password');
 await save.click();
 await form.getByText('用户名已更新。').waitFor();
 await page.locator('.account-identifiers').getByText('updated_admin',{exact:true}).waitFor();
 await page.locator('.account-identifiers').getByText('138****0000',{exact:true}).waitFor();
 await panel.getByText('updated_admin',{exact:true}).waitFor();
 await form.getByLabel('当前密码',{exact:true}).fill('old-password');
 await form.getByLabel('新密码（仅改用户名时留空）',{exact:true}).fill('new-password');
 await form.getByLabel('确认新密码',{exact:true}).fill('wrong-confirm');
 await save.click();
 await form.getByRole('alert').getByText('两次输入的新密码不一致。').waitFor();
 assert.equal(calls.filter(call=>call.path==='/api/account').length,2);
 await form.getByLabel('确认新密码',{exact:true}).fill('new-password');
 await save.click();
 await form.getByText('密码已更新，其他设备需要重新登录。').waitFor();
 assert.deepEqual(calls.filter(call=>call.path==='/api/account').map(call=>[call.method,call.body]),[
  ['PATCH',{currentPassword:'incorrect',username:'updated_admin'}],
  ['PATCH',{currentPassword:'old-password',username:'updated_admin'}],
  ['PATCH',{currentPassword:'old-password',newPassword:'new-password'}],
 ]);
 assert.equal(await form.getByLabel('当前密码',{exact:true}).inputValue(),'');
 assert.equal(await form.getByLabel('确认新密码',{exact:true}).inputValue(),'');
 assert.deepEqual(errors,[]);console.log('ADMIN BROWSER PASS: loads users/settings; PATCH disables user; PUT closes registration');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
