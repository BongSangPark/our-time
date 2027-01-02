import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const data=await fs.mkdtemp(path.join(os.tmpdir(),'mf-customer-test-'));const port=43183;const base='http://127.0.0.1:'+port;const proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:base,DATA_DIR:data,MF_NO_AI:'1',OPENAI_API_KEY:'',MF_MAIL_MODE:'preview',BASE_PATH:''},stdio:['ignore','pipe','pipe']});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let started=false;for(let i=0;i<50;i++){try{if((await fetch(base+'/api/me')).ok){started=true;break}}catch{}await wait(100)}if(!started){proc.kill();throw Error('Server not ready')}
process.env.DATA_DIR = data;
const { register } = await import('../accounts.mjs');
const root = {username:'admin',email:'admin@example.test',password:'Producer password 42'};
const first = {username:'우리둘',email:'us@example.test',password:'OurFilm!'};
const second = {username:'Other.Couple',email:'two@example.test',password:'Their password 2026'};
const key = 'x'.repeat(43);
function client(){let cookie='';return async(p,opt={})=>{let method=opt.method||'GET',headers={...opt.headers};if(method!=='GET')headers['X-MF-Request']='1';if(cookie)headers.Cookie=cookie;if(opt.json!==undefined)headers['Content-Type']='application/json';let r=await fetch(base+p,{method,headers,body:opt.json!==undefined?JSON.stringify(opt.json):opt.body,redirect:'manual'});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];let type=r.headers.get('content-type')||'';let body=type.includes('json')?await r.json():Buffer.from(await r.arrayBuffer());return {status:r.status,body,headers:r.headers}}}
const admin=client(),a=client(),b=client(),anonymous=client();
const post=(c,p,json)=>c(p,{method:'POST',json});
async function readResetLink(mailDir, seen = new Set()) {
  for (let i=0; i<50; i++) {
    const files = await fs.readdir(mailDir).catch(() => []);
    for (const filename of files) {
      if (seen.has(filename)) continue;
      const message = await fs.readFile(path.join(mailDir,filename),'utf8');
      const token = message.match(/#reset=([a-zA-Z0-9_-]{43})/)?.[1];
      if (token) return token;
    }
    await wait(30);
  }
  assert.fail('The test reset link was not written.');
}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WzVUAAAAASUVORK5CYII=','base64');
const box=(type,content)=>{let buf=Buffer.alloc(8);buf.writeUInt32BE(content.length+8);buf.write(type,4);return Buffer.concat([buf,content])};const mp4=seconds=>{let h=Buffer.alloc(20);h.writeUInt32BE(1000,12);h.writeUInt32BE(seconds*1000,16);return Buffer.concat([box('ftyp',Buffer.from('isom0000')),box('moov',box('mvhd',h))])};
test('회원가입과 로그인, 계정별 사진과 영상, 주문 연결, 비밀번호 재설정과 세션 종료',async t=>{
try{
const home = await anonymous('/');
assert.equal(home.status,200);
assert.match(home.body.toString(), /id="accountTrigger"[^>]*>회원정보/);
assert.match(home.body.toString(), /id="accountLogout"[^>]*>로그아웃/);
assert.deepEqual((await anonymous('/api/me')).body,{role:null});
assert.doesNotMatch(home.body.toString(), /접수\s*코드/);
assert.match(home.body.toString(), /autocomplete="current-password"/);
assert.match(home.body.toString(), /autocomplete="email"/);
assert.match(home.body.toString(), /이메일<span id="emailOptional">\(선택\)<\/span>/);
assert.doesNotMatch(home.body.toString(), /<input id="email"[^>]*\brequired\b/);
assert.equal((await anonymous('/password-policy.js')).status,200);
assert.equal((await anonymous('/photo-quizzes.js')).status,200);
assert.equal((await anonymous('/quiz-editor.js')).status,200);
assert.equal((await anonymous('/quiz-editor.css')).status,200);
const publicStudio = await anonymous('/studio/');
assert.equal(publicStudio.status,200);
assert.match(home.body.toString(), /rel="manifest" href="\.\/studio\/manifest\.webmanifest"/);
assert.match(publicStudio.body.toString(), /rel="manifest" href="\.\/manifest\.webmanifest"/);
assert.match(publicStudio.body.toString(), /src="\.\/pwa\.js\?v=1\.4"/);
const manifest = await anonymous('/studio/manifest.webmanifest');
assert.equal(manifest.status,200);
assert.match(manifest.headers.get('content-type'), /^application\/manifest\+json/);
assert.equal(new URL(manifest.body.start_url, base+'/studio/manifest.webmanifest').pathname,'/studio/');
assert.equal(new URL(manifest.body.scope, base+'/studio/manifest.webmanifest').pathname,'/');
assert.equal(manifest.body.display,'standalone');
for (const size of [192,512]) {
  const icon = manifest.body.icons.find(item => item.sizes === `${size}x${size}`);
  assert.ok(icon);
  const response = await anonymous('/studio/'+icon.src);
  assert.equal(response.status,200);
  assert.equal(response.body.readUInt32BE(16),size);
  assert.equal(response.body.readUInt32BE(20),size);
}
const studioWorker = await anonymous('/studio/sw.js');
assert.equal(studioWorker.status,200);
const studioScript = publicStudio.body.toString().match(/src="(\.\/app\.js\?v=[\d.]+)"/)?.[1];
assert.ok(studioScript);
assert.ok(studioWorker.body.toString().includes(JSON.stringify(studioScript)));
assert.match(publicStudio.body.toString(), /id="loginRequired"/);
assert.match(publicStudio.body.toString(), /로그인해야 사진을 추가하고 스토리 영화를 만들 수 있어요/);
assert.match(publicStudio.body.toString(), /id="addPhoto"/);
assert.match(publicStudio.body.toString(), /id="music"[^>]*\bchecked\b/);
assert.match(publicStudio.body.toString(), /id="backgroundAudioFile"[^>]*\bhidden\b/);
assert.match(publicStudio.body.toString(), /id="createFilmIcon"/);
assert.match(publicStudio.body.toString(), /<dialog id="filmIconDialog"/);
assert.match(publicStudio.body.toString(), /id="aiConsent"/);
assert.match(publicStudio.body.toString(), /id="buildConfirm"[^>]*disabled/);
assert.match(publicStudio.body.toString(), /id="generateSubtitles"[^>]*disabled/);
for (const id of ['play', 'restart', 'seek', 'downloadVideo', 'printQuiz', 'downloadStory']) {
  assert.ok(publicStudio.body.toString().includes(`id="${id}" disabled`), id);
}
assert.doesNotMatch(publicStudio.body.toString(), /id="voiceChoice"/);
assert.match(publicStudio.body.toString(), /id="emptyDemo"[^>]*>샘플 체험하기/);
assert.equal((await anonymous('/studio/app.js?v=1.17')).status,200);
assert.equal((await anonymous('/studio/scenario.js')).status,200);
assert.equal((await anonymous('/studio/pixverse.js?v=3')).status,200);
assert.equal((await anonymous('/studio/demo/05.svg')).status,200);
assert.equal((await anonymous('/studio/?order=0123456789abcdef01234567')).headers.get('location'),'/studio/');
assert.equal((await anonymous('/studio/api/status')).status,401);
assert.equal((await post(anonymous,'/studio/api/icon',{title:'별빛 여행',consent:true})).status,401);
assert.equal((await post(anonymous,'/studio/api/voice',{text:'시험 문장',consent:true})).status,401);
assert.equal((await post(anonymous,'/studio/api/draft',{chapter:'졸업식',consent:true})).status,401);
assert.equal((await post(anonymous,'/studio/api/draft',{chapters:['졸업식','첫 여행'],consent:true})).status,401);
await register(root,true);
assert.equal((await post(anonymous,'/api/login',{code:key})).status,401);
const unknownLogin = await post(anonymous,'/api/login',{username:'not-registered',password:'incorrect'});
assert.equal(unknownLogin.status,401);
assert.equal(unknownLogin.body.error,'가입되지 않은 아이디예요. 회원가입을 먼저 해 주세요.');
assert.equal((await post(anonymous,'/api/register',root)).status,409);
assert.equal((await post(admin,'/api/login',root)).body.role,'admin');
assert.deepEqual((await admin('/api/me')).body,{role:'admin',username:root.username,email:root.email});
assert.equal((await post(admin,'/studio/api/voice',{text:'시험 문장',orderId:null})).status,400);
assert.equal((await post(admin,'/studio/api/voice',{text:'시험 문장',orderId:null,consent:true})).status,503);
assert.equal((await post(admin,'/studio/api/story',{orderId:null})).status,404);
const studioURL = '/studio/?order=0123456789abcdef01234567';
const studio = await admin(studioURL);
assert.equal(studio.status,200);
assert.match(studio.body.toString(), /id="chapterDialog"/);
assert.ok(studio.body.toString().includes(JSON.stringify(studioScript)));
assert.match(studio.body.toString(), /최대 30장/);
assert.match(studio.body.toString(), /<dialog id="photoLimitDialog"/);
assert.match(studio.body.toString(), /id="accountTrigger"[^>]*>회원정보/);
assert.match(studio.body.toString(), /id="accountLogout"[^>]*>로그아웃/);
assert.equal((await admin('/studio/chapters.js')).status,200);
assert.equal((await admin('/studio/film.js?v=1.5')).status,200);
const brand = studio.body.toString().match(/<a class="brand" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
assert.ok(brand);
assert.match(brand[2],/class="logo"/);
assert.match(brand[2],/우리의 시간/);
const homeURL = new URL(brand[1],base+studioURL+'#studio');
assert.equal(homeURL.href,base+'/');
assert.equal((await admin(homeURL.pathname)).status,200);
for (const password of ['123456','1234567','123456🎞']) {
  const invalid = await post(a,'/api/register',{...first,password});
  assert.equal(invalid.status,400);
  assert.match(invalid.body.error,/8~128/);
}
const optional = client();
const basic = {username:'no-mail',password:'12345678'};
assert.equal((await post(optional,'/api/register',basic)).status,201);
assert.equal((await post(optional,'/api/logout',{})).status,200);
assert.deepEqual((await optional('/api/me')).body,{role:null});
assert.equal((await post(optional,'/api/login',basic)).body.role,'customer');
const customerStudio = await optional('/studio/');
assert.equal(customerStudio.status,200);
assert.match(customerStudio.body.toString(), /id="build"/);
assert.match(customerStudio.body.toString(), /id="downloadVideo"/);
assert.match(customerStudio.body.toString(), /id="downloadStory"[\s\S]*id="storySaveResult"[^>]*role="status"[\s\S]*id="playSavedStory"/);
assert.equal((await optional('/studio/app.js?v=1.17')).status,200);
assert.match(customerStudio.body.toString(), /id="openStory"[^>]*>시나리오 불러오기/);
assert.deepEqual((await optional('/studio/api/status')).body,{
  role:'customer',ai:false,voice:false,icon:false,accessCodeRequired:false
});
const privateStudio = await optional(studioURL);
assert.equal(privateStudio.status,302);
assert.equal(privateStudio.headers.get('location'),'/studio/');
assert.equal((await post(optional,'/studio/api/story',{orderId:'0123456789abcdef01234567'})).status,401);
assert.equal((await post(optional,'/studio/api/voice',{text:'시험 문장'})).status,400);
assert.equal((await post(optional,'/studio/api/voice',{text:'시험 문장',consent:true,orderId:'0123456789abcdef01234567'})).status,403);
assert.equal((await post(optional,'/studio/api/voice',{text:'시험 문장',consent:true})).status,503);
assert.equal((await post(optional,'/studio/api/icon',{title:'별빛 여행'})).status,400);
assert.equal((await post(optional,'/studio/api/icon',{title:' ',consent:true})).status,400);
assert.equal((await post(optional,'/studio/api/icon',{title:'a'.repeat(51),consent:true})).status,400);
assert.equal((await post(optional,'/studio/api/icon',{title:'별빛 여행',consent:true,orderId:'0123456789abcdef01234567'})).status,403);
assert.equal((await post(optional,'/studio/api/icon',{title:'별빛 여행',consent:true})).status,503);
assert.equal((await post(optional,'/studio/api/draft',{chapter:'졸업식'})).status,400);
assert.equal((await post(optional,'/studio/api/draft',{chapter:'졸업식',consent:true})).status,503);
assert.equal((await post(optional,'/studio/api/draft',{chapters:['졸업식','첫 여행']})).status,400);
assert.equal((await post(optional,'/studio/api/draft',{chapters:['졸업식',' '],consent:true})).status,400);
assert.equal((await post(optional,'/studio/api/draft',{chapters:Array(61).fill('졸업식'),consent:true})).status,400);
assert.equal((await post(optional,'/studio/api/draft',{chapters:['졸업식','첫 여행'],consent:true})).status,503);
const oldOrder = (await optional('/api/customer/order')).body;
assert.equal((await post(admin,'/api/admin/orders/'+oldOrder.id+'/revoke',{})).status,200);
assert.equal((await post(optional,'/api/login',basic)).status,200);
assert.equal((await optional('/studio/')).status,200);
assert.equal((await optional('/api/customer/order')).status,404);
assert.equal((await post(client(),'/api/register',{...basic,email:''})).status,409);
assert.equal((await post(client(),'/api/register',{...basic,username:'empty-mail',email:''})).status,201);
assert.equal((await post(client(),'/api/register',{...basic,username:'blank-mail',email:'  '})).status,201);
assert.equal((await post(a,'/api/register',{...first,role:'admin'})).body.role,'customer');
assert.equal((await post(b,'/api/register',second)).body.role,'customer');
assert.equal((await post(anonymous,'/api/register',{...first,email:'different@example.test'})).status,409);
assert.equal((await post(anonymous,'/api/register',{...first,username:'different'})).status,409);
assert.equal((await post(anonymous,'/api/register',{...first,username:'other',email:'bad'})).status,400);
assert.equal((await post(anonymous,'/api/register',{username:'valid',email:'new@example.test',password:'123'})).status,400);
assert.equal((await a('/api/customer/order')).body.photos.length,0);
assert.equal((await post(b,'/api/logout',{})).status,200);
assert.equal((await b('/api/customer/order')).status,401);
const wrongPassword = await post(b,'/api/login',{username:second.username,password:'incorrect'});
assert.equal(wrongPassword.status,401);
assert.equal(wrongPassword.body.error,'비밀번호가 올바르지 않아요.');
assert.equal((await post(b,'/api/login',{username:second.username.toLowerCase(),password:second.password})).status,200);
const r1=await post(admin,'/api/admin/orders',{username:first.username,title:'A test',package:'basic'}),r2=await post(admin,'/api/admin/orders',{username:second.username,title:'B test',package:'standard'});assert.equal(r1.status,201);assert.equal(r2.status,201);let A=r1.body.order.id,B=r2.body.order.id;
assert.equal(r1.body.link,undefined);
assert.equal(r1.body.code,undefined);
assert.equal((await post(a,'/api/customer/orders',{id:B})).status,403);
assert.equal((await post(a,'/api/customer/orders',{id:A})).status,200);
assert.equal((await post(b,'/api/customer/orders',{id:B})).status,200);
assert.equal((await a('/api/customer/orders')).body.length,2);
assert.equal((await a('/api/customer/order',{headers:{'X-MF-Order':B}})).status,409);
assert.equal((await post(admin,'/api/admin/orders/'+A+'/assign',{username:second.username})).status,409);
assert.equal((await post(admin,'/api/admin/orders',{username:'nobody'})).status,400);
assert.doesNotMatch(JSON.stringify((await admin('/api/admin/orders')).body),/password|@example|tokenHash|salt/);
assert.equal((await a('/api/admin/orders')).status,401);
assert.equal((await a('/studio/')).status,200);
assert.equal((await a('/api/customer/upload',{method:'POST',headers:{'Content-Type':'image/png'},body:Buffer.from('invalid')})).status,415);
const p1=await a('/api/customer/upload',{method:'POST',headers:{'X-File-Name':'a.png'},body:png}),p2=await a('/api/customer/upload',{method:'POST',headers:{'X-File-Name':'b.png'},body:png});assert.equal(p1.status,201);assert.equal(p2.status,201);
let photos=p2.body.photos;assert.equal(photos.length,2);assert.equal((await b('/api/media/'+A+'/'+photos[0].id)).status,403);assert.equal((await anonymous('/api/media/'+A+'/'+photos[0].id)).status,403);assert.equal((await a('/api/media/'+A+'/'+photos[0].id)).status,200);
assert.equal((await b('/api/customer/order')).body.photos.length,0);assert.equal((await a('/api/customer/submit',{method:'POST',json:{}})).status,400);
const event={title:'우리의 시간',occasion:'결혼기념일',date:'2026-12-31',due:'2027-01-01',story:'합성 테스트',voice:'female',quiz:true,consent:true,aiConsent:false};
photos[0].date='2020';photos[0].note='첫 추억';photos[1].note='두 번째 추억';let saved=await post(a,'/api/customer/order',{event,photos:[photos[1],photos[0]]});assert.equal(saved.status,200);assert.equal(saved.body.photos[1].note,'첫 추억');assert.equal((await a('/api/customer/order')).body.event.due,'2027-01-01');
const firstQuiz = {question:'어디에서 찍었나요?',answer:'집',wrong:['학교','공원']};
const secondQuiz = {question:'무엇을 먹었나요?',answer:'케이크',wrong:['사과','배']};
let [otherPhoto, quizPhoto] = saved.body.photos;
const legacyQuiz = {...quizPhoto, ...firstQuiz};
delete legacyQuiz.quizzes;
const migrated = await post(a,'/api/customer/order',{event,photos:[otherPhoto,legacyQuiz]});
assert.equal(migrated.status,200);
assert.deepEqual(migrated.body.photos[1].quizzes,[firstQuiz]);
const multiple = await post(a,'/api/customer/order',{
  event, photos:[otherPhoto,{...quizPhoto,quizzes:[firstQuiz,secondQuiz]}]
});
assert.equal(multiple.status,200);
assert.deepEqual((await a('/api/customer/order')).body.photos[1].quizzes,[firstQuiz,secondQuiz]);
assert.deepEqual((await admin('/api/admin/orders/'+A)).body.photos[1].quizzes,[firstQuiz,secondQuiz]);
const tooMany = await post(a,'/api/customer/order',{
  event, photos:[otherPhoto,{...quizPhoto,quizzes:Array(11).fill(firstQuiz)}]
});
assert.equal(tooMany.status,400);
const afterRemoval = await post(a,'/api/customer/order',{
  event, photos:[otherPhoto,{...quizPhoto,quizzes:[secondQuiz]}]
});
assert.deepEqual(afterRemoval.body.photos[1].quizzes,[secondQuiz]);
assert.equal((await post(a,'/api/customer/submit',{})).status,200);assert.equal((await a('/api/customer/upload',{method:'POST',body:png})).status,409);
assert.equal((await admin('/api/admin/orders/'+A+'/preview',{method:'POST',body:mp4(20)})).status,409);assert.equal((await post(admin,'/api/admin/orders/'+A+'/payment',{confirm:true})).status,200);
assert.equal((await post(admin,'/studio/api/story',{orderId:A})).status,403);
assert.equal((await post(admin,'/studio/api/voice',{text:'시험 문장',orderId:A,consent:true})).status,403);
assert.equal((await admin('/api/admin/orders/'+A+'/preview',{method:'POST',body:mp4(120)})).status,400);
assert.equal((await admin('/api/admin/orders/'+A+'/preview',{method:'POST',body:mp4(20)})).status,200);
let p=(await a('/api/customer/order')).body;assert.equal(p.status,'preview_ready');assert.equal((await b('/api/media/'+A+'/preview')).status,403);assert.equal((await a('/api/media/'+A+'/preview',{headers:{Range:'bytes=0-9'}})).status,206);assert.equal((await a('/api/media/'+A+'/final')).status,403);
assert.equal((await admin('/api/admin/orders/'+A+'/final',{method:'POST',body:mp4(120)})).status,409);
assert.equal((await post(a,'/api/customer/decision',{decision:'revise',feedback:'색상 수정',version:p.previewVersion})).status,200);
assert.equal((await admin('/api/admin/orders/'+A+'/preview',{method:'POST',body:mp4(20)})).status,200);let pNew=(await a('/api/customer/order')).body;assert.notEqual(pNew.previewVersion,p.previewVersion);
assert.equal((await post(a,'/api/customer/decision',{decision:'approve',version:p.previewVersion})).status,409);assert.equal((await post(a,'/api/customer/decision',{decision:'approve',version:pNew.previewVersion})).status,200);
assert.equal((await admin('/api/admin/orders/'+A+'/final',{method:'POST',body:mp4(120)})).status,200);assert.equal((await a('/api/media/'+A+'/final')).status,200);assert.equal((await b('/api/media/'+A+'/final')).status,403);
// An older order must be explicitly linked by the producer. No assignment by code.
const oldId = 'ab'.repeat(12);
const legacy = {...r1.body.order, id:oldId, username:undefined, tokenHash:key, expiresAt:'2020-01-01T00:00:00Z'};
await fs.mkdir(path.join(data,oldId));
await fs.writeFile(path.join(data,oldId,'order.json'),JSON.stringify(legacy));
assert.equal((await post(a,'/api/customer/orders',{id:oldId})).status,403);
assert.equal((await post(a,'/api/admin/orders/'+oldId+'/assign',{username:first.username})).status,401);
const attached = await post(admin,'/api/admin/orders/'+oldId+'/assign',{username:first.username});
assert.equal(attached.status,200);
assert.equal(attached.body.expiresAt,undefined);
assert.equal((await post(a,'/api/customer/orders',{id:oldId})).status,200);
assert.equal((await post(b,'/api/customer/orders',{id:oldId})).status,403);
assert.equal((await post(admin,'/api/admin/orders/'+oldId+'/assign',{username:second.username})).status,409);
const forgot = '/api/forgot-password', reset = '/api/reset-password';
const wrong = await post(anonymous,forgot,{username:first.username,email:'incorrect@example.test'});
assert.equal(wrong.status,200);
for (const email of [undefined,'','other@example.test']) {
  const missing = await post(anonymous,forgot,{username:basic.username,email});
  assert.deepEqual(missing.body,wrong.body);
}
assert.equal(await fs.stat(path.join(data,'mail-preview')).catch(()=>null),null);
const right = await post(anonymous,forgot,{username:first.username,email:first.email});
assert.deepEqual(right.body,wrong.body);
assert.equal(right.body.preview,true);
assert.doesNotMatch(JSON.stringify(right.body),/token|reset=|password/i);
const mailDir=path.join(data,'mail-preview');
const token = await readResetLink(mailDir);
assert.equal((await anonymous('/mail-preview/')).status,404);
assert.equal((await post(anonymous,reset,{token,password:'1234567'})).status,400);
const password='NewFilm!';
assert.equal((await post(anonymous,reset,{token:key,password})).status,400);
const changes=await Promise.all([post(anonymous,reset,{token,password}),post(anonymous,reset,{token,password})]);
assert.deepEqual(changes.map(x=>x.status).sort(),[200,400]);
assert.equal((await a('/api/customer/order')).status,401);
assert.equal((await post(a,'/api/login',first)).status,401);
assert.equal((await post(a,'/api/login',{username:first.username,password})).status,200);
assert.equal((await post(a,'/api/customer/orders',{id:A})).body.status,'delivered');
assert.equal((await a('/api/media/'+A+'/final')).status,200);
for(const f of await fs.readdir(path.join(data,'accounts'))) {
  const raw=await fs.readFile(path.join(data,'accounts',f),'utf8');
  assert.match(raw,/passwordHash/);
  assert.ok(![password,first.password,second.password,root.password,token].some(value=>raw.includes(value)));
  assert.equal((await anonymous('/data/accounts/'+f)).status,404);
}
assert.equal((await post(admin,'/api/admin/orders/'+A+'/rotate',{})).status,404);
assert.equal((await post(admin,'/api/admin/orders/'+A+'/revoke',{})).status,200);assert.equal((await a('/api/customer/order')).status,401);
assert.equal((await b('/api/customer/order')).body.id,B);assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:key})})).status,403);
assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json','X-MF-Request':'1',Origin:'https://evil.example'},body:JSON.stringify({code:key})})).status,403);

// Membership changes require reauthentication and keep the current order selected.
const profilePath = '/api/me';
const editor = client();
const backup = client();
const currentLogin = await post(editor,'/api/login',second);
assert.equal(currentLogin.status,200);
assert.equal((await post(backup,'/api/login',second)).status,200);
const originalProfile = {username:second.username.toLowerCase(),email:second.email,role:'customer'};
const recoveredEmail = 'changed-profile@example.test';
const desiredEmail = {currentPassword:second.password,email:` ${recoveredEmail.toUpperCase()} `};
assert.equal((await post(anonymous,profilePath,desiredEmail)).status,401);
const staleCookie = currentLogin.headers.get('set-cookie').split(';')[0];
const denied = await fetch(base+profilePath,{
  method:'POST',headers:{'Content-Type':'application/json',Cookie:staleCookie},
  body:JSON.stringify(desiredEmail)
});
assert.equal(denied.status,403);
assert.equal((await post(editor,profilePath,{...desiredEmail,currentPassword:'wrong password'})).status,403);
assert.equal((await post(editor,profilePath,{...desiredEmail,email:'wrong address'})).status,400);
assert.equal((await post(editor,profilePath,{...desiredEmail,email:root.email.toUpperCase()})).status,409);
assert.equal((await post(editor,profilePath,{...desiredEmail,newPassword:'1234567'})).status,400);
assert.deepEqual((await editor(profilePath)).body,originalProfile);

const existingResetMails = new Set(await fs.readdir(mailDir));
assert.equal((await post(anonymous,forgot,{username:second.username,email:second.email})).status,200);
const oldProfileReset = await readResetLink(mailDir,existingResetMails);
const changedEmail = await post(editor,profilePath,desiredEmail);
assert.equal(changedEmail.status,200);
assert.deepEqual(changedEmail.body,{...originalProfile,email:recoveredEmail});
assert.notEqual(changedEmail.headers.get('set-cookie')?.split(';')[0],staleCookie);
assert.deepEqual((await backup(profilePath)).body,{role:null});
assert.equal((await editor('/api/customer/order')).body.id,B);
assert.equal((await post(anonymous,reset,{token:oldProfileReset,password:'Unused recovery password'})).status,400);

const changedPasswordValue = 'Changed profile password 42';
const changedPassword = await post(editor,profilePath,{currentPassword:second.password,newPassword:changedPasswordValue});
assert.equal(changedPassword.status,200);
assert.deepEqual(changedPassword.body,{...originalProfile,email:recoveredEmail});
assert.equal((await post(client(),'/api/login',second)).status,401);
assert.equal((await post(editor,profilePath,{currentPassword:changedPasswordValue,email:''})).status,200);
assert.deepEqual((await editor(profilePath)).body,{...originalProfile,email:null});
const loginAgain = await post(client(),'/api/login',{username:second.username,password:changedPasswordValue});
assert.equal(loginAgain.status,200);
assert.deepEqual(loginAgain.body,{...originalProfile,email:null});
}finally{proc.kill();await new Promise(r=>proc.once('exit',r));await fs.rm(data,{recursive:true,force:true})}
});
