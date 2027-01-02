import http from 'node:http';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import { isIP } from 'node:net';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, DATA } from './config.mjs';
import { authenticate, register, requestReset, resetPassword, customerName, updateAccount } from './accounts.mjs';
import { MAX_PHOTO_QUESTIONS, photoQuestions } from './studio/photo-quizzes.js';
import { configuredMailer } from './reset-mail.mjs';
import {parseEnv} from 'node:util';
import {draftChapterTitles, makeStory, makeStoryDraft} from './api/story.mjs';
import {renderVoice} from './api/voice.mjs';
import {renderFilmIcon} from './api/film-icon.mjs';
import {createPixverseService} from './api/pixverse.mjs';
import {createMotionJobs} from './api/motion-jobs.mjs';
import {createLocalWanClient, wanJpegDimensions} from './api/local-wan.mjs';
import {createWanRelay, WAN_RELAY_VIDEO_LIMIT} from './api/wan-relay.mjs';
import {createVercelWan, WAN_VERCEL_CHUNK_BYTES} from './api/vercel-wan.mjs';
import {beginOrderMedia, commitOrderMedia, inspectOrderMedia, removeOrderMedia, serveOrderMedia} from './api/vercel-media.mjs';
import {afterCommit, database, query, withDatabaseLock} from './postgres.mjs';
import {prepareAccountTables} from './api/vercel-accounts.mjs';
import {getCache, waitUntil} from '@vercel/functions';
import {
  clearRequestCount, countRequest, deleteSession, getSession, prepareRuntimeState,
  purgeRuntimeState, revokeSessions, saveSession, selectSessionOrder
} from './runtime-state.mjs';

const hosted = process.env.VERCEL === '1';
const deployHost = process.env.VERCEL_ENV === 'production'
  ? process.env.VERCEL_PROJECT_PRODUCTION_URL
  : process.env.VERCEL_URL;
const PORT=Number(process.env.PORT||4185), PUBLIC=process.env.PUBLIC_ORIGIN||(deployHost ? 'https://'+deployHost : 'http://localhost:'+PORT), BASE=(process.env.BASE_PATH||'').replace(/\/$/,'');
const SECURE=PUBLIC.startsWith('https://'), COOKIE='mf_customer_session_'+PORT;
const SESSION_TTL=8*3600000, MAX_IMAGE=10*1024*1024, MAX_VIDEO=100*1024*1024;
const TRUST_LOCAL_PROXY = process.env.MF_TRUST_LOCAL_PROXY === '1';
const hash=x=>crypto.createHash('sha256').update(String(x)).digest('hex'), random=()=>crypto.randomBytes(32).toString('base64url'), now=()=>new Date().toISOString();
if (!database && !hosted) await fs.mkdir(DATA,{recursive:true});
if(!hosted && !process.env.OPENAI_API_KEY && process.env.MF_NO_AI!=="1"){const source='C:\\AI\uC2EC\uD654-15\\.env';try{const e=parseEnv(await fs.readFile(source,'utf8'));if(e.OPENAI_API_KEY)process.env.OPENAI_API_KEY=e.OPENAI_API_KEY}catch{}}
process.env.STORY_ACCESS_CODE=random();
const pixverse = createPixverseService();
const wanOrigin = process.env.WAN_LOCAL_URL?.trim();
const wanClient = wanOrigin ? createLocalWanClient({
  origin:wanOrigin, workDir:process.env.WAN_LOCAL_DIR, outputDir:process.env.WAN_LOCAL_OUTPUT_DIR
}) : null;
const durableWan = !wanClient && database && process.env.WAN_RELAY_TOKEN
  ? createVercelWan({
      pool:database, token:process.env.WAN_RELAY_TOKEN,
      cache:hosted && process.env.VERCEL_REGION ? getCache({namespace:'our-time-wan'}) : undefined
    })
  : null;
const wanRelay = durableWan || (!wanClient && !hosted && process.env.WAN_RELAY_TOKEN ? createWanRelay({
  token:process.env.WAN_RELAY_TOKEN, resultDir:path.join(DATA, 'wan-relay')
}) : null);
const wanBackend = wanClient || wanRelay;
const wan = durableWan || (wanBackend && createMotionJobs({
  provider:'Wan 2.2', execute:wanBackend.render, download:wanRelay?.download,
  parallelLimit:1, resultTTL:15 * 60_000,
  accountDailyLimit:wanRelay ? 60 : undefined, dailyLimit:wanRelay ? 60 : undefined
}));
function* clipChunks(bytes) {
  const size = 256 * 1024;
  for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
}
const motionJobId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const activeFilmIcons = new Set();
let pending=Promise.resolve();
const exclusive=fn=>{
  if (database) return withDatabaseLock(161041852, fn);
  const run=pending.then(fn,fn);pending=run.catch(()=>{});return run;
};
const orderPath=id=>path.join(DATA,id), validId=id=>/^[a-f0-9]{24}$/.test(id);
const T={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.wav':'audio/wav','.mp4':'video/mp4','.webm':'video/webm','.wasm':'application/wasm','.tflite':'application/octet-stream'};
function headers(res, type='application/json; charset=utf-8', allowWasm=false) {
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  const wasm = allowWasm ? " 'wasm-unsafe-eval'" : '';
  const upload = database && type.startsWith('text/html') ? ' https://vercel.com/api/blob/ https://*.private.blob.vercel-storage.com' : '';
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'${wasm}; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'${upload}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`);
}
function out(res,code,data){return afterCommit(()=>{if(res.headersSent)return res.end();headers(res);res.writeHead(code);res.end(JSON.stringify(data))})}
function fail(code,msg){throw Object.assign(new Error(msg),{status:code})}
async function body(req,max=300000){let n=0,arr=[];for await(const c of req){n+=c.length;if(n>max)fail(413,'파일 또는 데이터가 너무 큽니다.');arr.push(c)}return Buffer.concat(arr)}
async function json(req){try{return JSON.parse((await body(req)).toString('utf8'))}catch(e){if(e.status)throw e;fail(400,'잘못된 요청입니다.')}}
function sessionToken(req) {
  const raw=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
  return raw ? hash(raw) : null;
}
async function session(req) {
  const token = sessionToken(req);
  if (database && token) await prepareRuntimeState();
  return getSession(token);
}
async function setSession(req,res,user,id){
  await deleteSession(sessionToken(req));
  const token=random();
  await saveSession(hash(token),user,id,Date.now()+SESSION_TTL);
  res.setHeader('Set-Cookie',COOKIE+'='+token+'; Path='+(BASE||'/')+'; HttpOnly; SameSite=Strict; Max-Age='+SESSION_TTL/1000+(SECURE?'; Secure':''));
}
function sameSession(first, current) {
  return current && first.username === current.username && first.id === current.id && first.expires === current.expires;
}
async function requireRole(req, role) {
  const s = await session(req);
  if (!s || s.role !== role) fail(401,'로그인이 필요합니다.');
  if (role === 'customer' && req.headers['x-mf-order'] && req.headers['x-mf-order'] !== s.id) {
    fail(409,'다른 탭에서 주문이 변경되었어요. 새로고침해 주세요.');
  }
  return s;
}
function enforceMutation(req){if(req.headers['x-mf-request']!=='1')fail(403,'요청을 확인할 수 없습니다.');const origin=req.headers.origin;if(origin&&origin!==PUBLIC&&!(PUBLIC.startsWith('http://localhost:')&&origin==='http://127.0.0.1:'+PORT))fail(403,'허용되지 않은 요청입니다.')}
async function wanWorkerRequest(req, res, route) {
  if (!wanRelay) fail(404, 'Not found');
  if (!wanRelay.authorize(req.headers.authorization)) fail(401, 'Unauthorized');
  if (req.method !== 'POST') fail(405, 'Method not allowed');
  function empty() { headers(res); res.writeHead(204); return res.end(); }
  if (route === '/studio/api/wan-worker/claim') {
    const claim = await wanRelay.claim(await json(req));
    if (claim) return out(res,200,claim);
    if (hosted) res.setHeader('Retry-After', '15');
    return empty();
  }
  const job = route.match(/^\/studio\/api\/wan-worker\/([a-f0-9-]+)\/(heartbeat|video|failure)$/);
  if (!job || !motionJobId.test(job[1])) fail(404, 'Not found');
  const [, id, action] = job;
  const lease = req.headers['x-mf-lease'];
  if (action === 'heartbeat') await wanRelay.heartbeat(id, lease);
  if (action === 'failure') await wanRelay.fail(id, lease);
  if (action === 'video') {
    await wanRelay.assertLease(id, lease);
    if (req.headers['content-type'] !== 'video/mp4') fail(415, 'An MP4 result is required.');
    const limit = durableWan ? WAN_VERCEL_CHUNK_BYTES : WAN_RELAY_VIDEO_LIMIT;
    if (Number(req.headers['content-length']) > limit) fail(413, 'The result is too large.');
    const chunk = req.headers['x-mf-video-offset'] !== undefined || req.headers['x-mf-video-length'] !== undefined
      ? {offset:Number(req.headers['x-mf-video-offset']), total:Number(req.headers['x-mf-video-length'])}
      : undefined;
    await wanRelay.complete(id, lease, await body(req, limit), chunk);
  }
  return empty();
}
async function load(id){
  if(typeof id!=='string'||!validId(id))fail(404,'주문을 찾을 수 없습니다.');
  if (database) {
    const {rows} = await query('SELECT record FROM mf_orders WHERE id = $1', [id]);
    if (!rows.length) fail(404,'주문을 찾을 수 없습니다.');
    return rows[0].record;
  }
  let p=path.join(orderPath(id),'order.json');try{return JSON.parse(await fs.readFile(p,'utf8'))}catch(e){if(e.code==='ENOENT')fail(404,'주문을 찾을 수 없습니다.');throw e}
}
async function save(o){
  o.updatedAt=now();
  if (database) {
    await query('INSERT INTO mf_orders (id, record) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET record=EXCLUDED.record', [o.id,o]);
    return;
  }
  let p=path.join(orderPath(o.id),'order.json');await fs.mkdir(orderPath(o.id),{recursive:true});await fs.writeFile(p+'.tmp',JSON.stringify(o,null,2),{mode:0o600});await fs.rename(p+'.tmp',p);
}
async function list(){
  if (database) {
    const {rows} = await query("SELECT record FROM mf_orders ORDER BY record->>'createdAt' DESC");
    return rows.map(row=>row.record);
  }
  let rows=await fs.readdir(DATA,{withFileTypes:true});let all=[];for(let row of rows)if(row.isDirectory()&&validId(row.name)){try{all.push(await load(row.name))}catch{}}return all.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
function safe(o,admin=false){const {tokenHash,...x}=o;return admin?x:{id:x.id,package:x.package,status:x.status,createdAt:x.createdAt,updatedAt:x.updatedAt,event:x.event,photos:x.photos,preview:!!x.preview,previewVersion:x.preview?.file,final:!!x.final,feedback:x.feedback||'',title:x.title,maxPhotos:x.maxPhotos,duration:x.duration}}
const cloudProfile = database ? {directUploads:true} : {};
const str=(v,n)=>String(v??'').trim().slice(0,n);
function event(v={}){if(!v||typeof v!=='object')fail(400,'기념일 정보를 확인해 주세요.');let date=str(v.date,10),due=str(v.due,10);let iso=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&!Number.isNaN(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;if(date&&!iso(date)||due&&!iso(due))fail(400,'날짜를 확인해 주세요.');return {title:str(v.title,50),occasion:str(v.occasion,40),date,due,story:str(v.story,3000),voice:['female','male','none'].includes(v.voice)?v.voice:'female',quiz:v.quiz!==false,consent:v.consent===true,aiConsent:v.aiConsent===true}}
function photoMeta(input, photo) {
  const date = str(input.date, 10);
  if (date && !/^(?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) {
    fail(400, '사진 날짜는 연도 또는 연월일로 입력해 주세요.');
  }
  let entries = input.quizzes;
  if (entries === undefined) {
    // Older clients can edit the original question without deleting later questions.
    const previous = photoQuestions(photo);
    const hasLegacyFields = ['question', 'answer', 'wrong'].some(key => key in input);
    entries = hasLegacyFields ? [input, ...previous.slice(1)] : previous;
  }
  if (!Array.isArray(entries) || entries.length > MAX_PHOTO_QUESTIONS) {
    fail(400, `사진 한 장에 최대 ${MAX_PHOTO_QUESTIONS}개의 질문을 등록할 수 있어요.`);
  }
  const quizzes = entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      fail(400, '퀴즈 질문을 확인해 주세요.');
    }
    return {
      question: str(entry.question, 90),
      answer: str(entry.answer, 45),
      wrong: Array.isArray(entry.wrong)
        ? entry.wrong.slice(0, 2).map(value => str(value, 45)).filter(Boolean)
        : []
    };
  }).filter(entry => entry.question || entry.answer || entry.wrong.length);
  const first = quizzes[0] ?? { question:'', answer:'', wrong:[] };
  return { ...photo, date, note:str(input.note, 140), quizzes, ...first };
}
function imageType(b){if(b.length>8&&b[0]===255&&b[1]===216&&b[2]===255)return ['image/jpeg','.jpg'];if(b.length>8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return ['image/png','.png'];if(b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP')return ['image/webp','.webp'];fail(415,'JPG, PNG, WebP 사진만 가능합니다.')}
function videoType(b){if(b.length>12&&b.subarray(4,8).toString()==='ftyp')return ['video/mp4','.mp4'];fail(415,'MP4 영상만 가능합니다.')}
async function orderUpload(req, res, order, kind, {commitOnly = false, full = false} = {}) {
  if (!database) {
    const max = kind === 'photo' ? MAX_IMAGE : MAX_VIDEO;
    return {bytes:await body(req,max), id:crypto.randomBytes(kind === 'photo' ? 10 : 8).toString('hex')};
  }
  const input = await json(req);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '업로드 요청을 확인해 주세요.');
  const scope = hash('order-upload:' + sessionToken(req));
  const upload = {orderId:order.id, scope, kind, uploadId:input.uploadId};
  if (input.upload === 'begin') {
    if (full) fail(413,'선택하신 상품의 사진 한도입니다.');
    if (commitOnly) fail(409,'이미 최종 영상을 전달했습니다.');
    out(res,200,await beginOrderMedia({...upload, type:input.type, size:input.size}));
    return null;
  }
  if (input.upload !== 'commit' || typeof input.uploadId !== 'string' || !/^[a-f0-9]{20}$/.test(input.uploadId)) {
    fail(400, '업로드 요청을 확인해 주세요.');
  }
  const duplicate = kind === 'photo' ? order.photos.some(photo=>photo.id === input.uploadId)
    : order[kind]?.file === `${kind}-${input.uploadId}.mp4`;
  if (duplicate) {
    out(res,200,safe(order,kind !== 'photo'));
    return null;
  }
  if (full) fail(413,'선택하신 상품의 사진 한도입니다.');
  if (commitOnly) fail(409,'이미 최종 영상을 전달했습니다.');
  const {bytes} = await inspectOrderMedia(upload);
  return {bytes, id:input.uploadId, name:input.name, upload};
}

async function saveOrderFile(orderId, file, type, incoming) {
  if (database) return commitOrderMedia({...incoming.upload, file, type, bytes:incoming.bytes});
  await fs.writeFile(path.join(orderPath(orderId),file), incoming.bytes, {flag:'wx',mode:0o600});
}

function discardOrderFile(orderId, file) {
  if (!database) return fs.unlink(path.join(orderPath(orderId),file)).catch(()=>{});
  return afterCommit(() => {
    const work = removeOrderMedia(orderId, file).catch(() => console.error('Order media cleanup failed.'));
    if (hosted) waitUntil(work);
  });
}
async function media(req,res,p,type,allowWasm=false){let st=await fs.stat(p);headers(res,type,allowWasm);res.setHeader('Accept-Ranges','bytes');let range=req.headers.range;if(range){let m=range.match(/^bytes=(\d*)-(\d*)$/);if(!m||(!m[1]&&!m[2])){res.writeHead(416,{'Content-Range':'bytes */'+st.size});return res.end()}let start=m[1]?Number(m[1]):Math.max(0,st.size-Number(m[2])),end=m[1]&&m[2]?Math.min(Number(m[2]),st.size-1):st.size-1;if(start>end||start>=st.size){res.writeHead(416,{'Content-Range':'bytes */'+st.size});return res.end()}res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+st.size,'Content-Length':end-start+1});if(req.method==='HEAD')return res.end();return fss.createReadStream(p,{start,end}).pipe(res)}res.writeHead(200,{'Content-Length':st.size});if(req.method==='HEAD')return res.end();fss.createReadStream(p).pipe(res)}

function checkLive(o){if(o.status==='revoked'||!o.username)fail(403,'접수가 종료되었습니다.')}
function mp4Duration(b){function scan(start,end,level){for(let p=start;p+8<=end;){let size=b.readUInt32BE(p),type=b.toString('ascii',p+4,p+8),head=8;if(size===1){if(p+16>end)return null;let n=b.readBigUInt64BE(p+8);if(n>BigInt(Number.MAX_SAFE_INTEGER))return null;size=Number(n);head=16}if(size===0)size=end-p;if(size<head||p+size>end)return null;const q=p+head;if(type==='moov'&&level===0){let d=scan(q,p+size,1);if(d!==null)return d}if(type==='mvhd'&&level===1){let v=b[q],off=v===1?q+20:q+12;if(v!==0&&v!==1||off+(v===1?12:8)>p+size)return null;let scale=b.readUInt32BE(off),length=v===1?Number(b.readBigUInt64BE(off+4)):b.readUInt32BE(off+4);return scale?length/scale:null}p+=size}return null}return scan(0,b.length,0)}

function clientAddress(req) {
  const local = req.socket?.remoteAddress;
  const vercelAddress = req.headers['x-vercel-forwarded-for'];
  if (hosted && typeof vercelAddress === 'string' && isIP(vercelAddress)) return vercelAddress;
  const forwarded = req.headers['x-mf-client-ip'];
  // The loopback proxy overwrites this header when this deployment option is enabled.
  return TRUST_LOCAL_PROXY && local === '127.0.0.1' && typeof forwarded === 'string' && isIP(forwarded)
    ? forwarded : local;
}

async function rateLimit(req, scope, max, identity = clientAddress(req)) {
  const key = scope + ':' + identity;
  if (await countRequest(key, Date.now() + 600_000) > max) fail(429, '요청이 많아요. 잠시 후 다시 시도해 주세요.');
  return key;
}

async function newOrder(username, input = {}) {
  const standard = input.package === 'standard';
  const order = {
    id: crypto.randomBytes(12).toString('hex'), username, createdAt: now(), status: 'intake',
    package: standard ? 'standard' : 'basic', title: str(input.title,60) || '새 추억 영화',
    maxPhotos: standard ? 30 : 20, duration: standard ? 3 : 2,
    orderRef: str(input.orderRef,100), paid: false, event: event(), photos: [], preview: null, final: null
  };
  await save(order);
  return order;
}

async function ownOrders(username) {
  if (database) {
    const {rows} = await query(
      "SELECT record FROM mf_orders WHERE record->>'username' = $1 AND record->>'status' <> 'revoked' ORDER BY record->>'createdAt' DESC",
      [username]
    );
    return rows.map(row=>row.record);
  }
  return (await list()).filter(o => o.username === username && o.status !== 'revoked');
}

async function accountRequest(req, res, route) {
  const editor = route === '/api/me' ? await session(req) : null;
  if (route === '/api/me' && !editor) fail(401, '다시 로그인해 주세요.');
  const key = await rateLimit(req, route, route === '/api/forgot-password' ? 8 : 30);
  const accountKey = editor ? await rateLimit(req, 'account-update', 8, editor.username) : null;
  const input = await json(req);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '입력 정보를 확인해 주세요.');
  await prepareAccountTables();
  if (route === '/api/forgot-password') {
    const mailer = await configuredMailer(PUBLIC+BASE).catch(() => {
      console.error('SMTP 설정을 읽을 수 없습니다. 서버 실행 계정과 메일 설정을 확인하세요.');
      return null;
    });
    if (!mailer) fail(503, '메일 발송 설정이 필요해요. 관리자에게 문의해 주세요.');
    if (hosted) waitUntil(requestReset(input, mailer.send).catch(() => console.error('Password reset request failed.')));
    else await exclusive(() => requestReset(input, mailer.send));
    return out(res, 200, {ok:true, preview:mailer.preview});
  }
  return exclusive(async () => {
    if (route === '/api/me') {
      const current = await session(req);
      if (!current) fail(401, '다시 로그인해 주세요.');
      const {user, changed} = await updateAccount(current.username, input);
      await clearRequestCount(accountKey);
      if (changed) {
        const canRenew = sameSession(current, await session(req));
        await revokeSessions('username', current.username);
        if (canRenew) await setSession(req, res, user, current.id);
      }
      return out(res, 200, {...user, ...cloudProfile});
    }
    if (route === '/api/reset-password') {
      const username = await resetPassword(input);
      await revokeSessions('username', username);
      return out(res, 200, { ok:true });
    }
    const signup = route === '/api/register';
    const user = signup ? await register(input) : await authenticate(input);
    if (!signup) await clearRequestCount(key);
    let order;
    if (user.role === 'customer') {
      const orders = (await list()).filter(o => o.username === user.username);
      order = orders.length ? orders.find(o => o.status !== 'revoked') : await newOrder(user.username);
    }
    await setSession(req, res, user, order?.id);
    return out(res, signup ? 201 : 200, {...user, ...cloudProfile});
  });
}
async function limitAI(){
  const now = Date.now();
  const nextDay = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  if (await countRequest('openai:daily', nextDay) > 100) fail(429, '일일 AI 사용 한도에 도달했습니다.');
}
async function filmIconResponse(req, res, current, input) {
  if (input.consent !== true) fail(400, '아이콘을 만들려면 영화 제목 전송에 동의해 주세요.');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 50 || /[\x00-\x1f\x7f]/.test(title)) {
    fail(400, '영화 제목을 1자부터 50자까지 입력해 주세요.');
  }
  if (!process.env.OPENAI_API_KEY) fail(503, 'AI 아이콘 서비스 설정을 확인해 주세요.');
  if (activeFilmIcons.has(current.username) || activeFilmIcons.size >= 2) {
    fail(429, '아이콘을 만드는 중이에요. 잠시 후 다시 시도해 주세요.');
  }
  await rateLimit(req, 'film-icon', 8, current.username);
  await limitAI();
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once('close', disconnect);
  activeFilmIcons.add(current.username);
  try {
    const result = await renderFilmIcon(title, {signal: controller.signal});
    if (res.destroyed) return;
    if (!sameSession(current, await session(req))) fail(401, '로그인이 필요합니다.');
    if (result.status !== 200) return out(res, result.status, {error:result.error});
    headers(res, 'image/webp');
    res.setHeader('X-AI-Generated', 'true');
    res.setHeader('Content-Length', result.image.length);
    res.writeHead(200);
    return res.end(result.image);
  } finally {
    res.off('close', disconnect);
    activeFilmIcons.delete(current.username);
  }
}
export async function handler(req,res){try{
let u=new URL(req.url,'http://localhost'),p=u.pathname;if(BASE && p===BASE && req.method==='GET'){res.writeHead(302,{Location:BASE+'/'});return res.end()}if(BASE){if(!p.startsWith(BASE+'/')&&p!==BASE)fail(404,'Not found');p=p.slice(BASE.length)||'/'}
const apiRequest = p.startsWith('/api/') || p.startsWith('/studio/api/');
if (apiRequest && hosted && !database) fail(503, '서비스 저장소를 설정하는 중이에요.');
if (p.startsWith('/studio/api/wan-worker/')) return await wanWorkerRequest(req, res, p);
if (apiRequest && database) await prepareRuntimeState();
if(!['GET','HEAD'].includes(req.method))enforceMutation(req);
if (req.method === 'POST' && ['/api/me','/api/register','/api/login','/api/forgot-password','/api/reset-password'].includes(p)) {
  return await accountRequest(req,res,p);
}
if (p === '/api/logout' && req.method === 'POST') {
  return await exclusive(async () => {
    await deleteSession(sessionToken(req));
    res.setHeader('Set-Cookie', COOKIE + '=; Path=' + (BASE || '/') + '; HttpOnly; SameSite=Strict; Max-Age=0' + (SECURE ? '; Secure' : ''));
    return out(res, 200, {ok:true});
  });
}
if (p === '/api/me' && req.method === 'GET') {
  const current = await session(req);
  const profile = current
    ? { role:current.role, username:current.username, email:current.email, ...cloudProfile }
    : { role:null };
  return out(res, 200, profile);
}
if (p === '/api/admin/orders') {
  await requireRole(req,'admin');
  if (req.method === 'GET') return out(res,200,(await list()).map(o=>safe(o,true)));
  if (req.method === 'POST') {
    const input = await json(req);
    return await exclusive(async () => {
      const username = await customerName(input?.username);
      const order = await newOrder(username,input);
      return out(res,201,{order:safe(order,true)});
    });
  }
}
if (p === '/api/customer/orders') {
  const s = await requireRole(req, 'customer');
  if (req.method === 'GET') {
    const orders = await ownOrders(s.username);
    return out(res,200,orders.map(o => ({id:o.id,title:o.event.title || o.title,status:o.status})));
  }
  if (req.method === 'POST') {
    const input = await json(req);
    return await exclusive(async () => {
      const o = await load(input?.id);
      if (o.username !== s.username) fail(403, '접근 권한이 없습니다.');
      checkLive(o);
      // Replace the session value so a queued request stays bound to its original order.
      await selectSessionOrder(sessionToken(req), s, o.id);
      return out(res,200,safe(o));
    });
  }
}
let m=p.match(/^\/api\/admin\/orders\/([a-f0-9]{24})(?:\/(payment|preview|final|assign|revoke))?$/);
if(m){await requireRole(req,'admin');let [,id,action]=m;if(req.method==='GET'&&!action)return out(res,200,safe(await load(id),true));if(req.method!=='POST')fail(405,'잘못된 요청입니다.');return await exclusive(async()=>{let o=await load(id);if(action==='payment'){let b=await json(req);if(b.confirm!==true||o.status==='revoked')fail(400,'결제 상태를 확인해 주세요.');o.paid=true;await save(o);return out(res,200,safe(o,true))}if (action === 'assign') {
  if (o.username || o.status === 'revoked') fail(409,'연결할 수 없는 주문입니다.');
  const input = await json(req);
  o.username = await customerName(input?.username);
  delete o.tokenHash;
  delete o.expiresAt;
  await save(o);
  return out(res,200,safe(o,true));
}
if (action === 'revoke') {
  o.status='revoked';
  await revokeSessions('id',id);
  await save(o);
  return out(res,200,{ok:true});
}
if (action === 'preview' || action === 'final') {
  if (!o.paid) fail(409,'플랫폼 결제를 먼저 확인해 주세요.');
  if (action === 'preview' && !['submitted','revision_requested','preview_ready'].includes(o.status)) {
    fail(409,'접수 또는 수정 요청 이후에만 미리보기를 등록할 수 있습니다.');
  }
  const retry = database && req.headers['content-type']?.startsWith('application/json');
  if (action === 'final' && o.status !== 'approved' && !(retry && o.status === 'delivered')) {
    fail(409,'고객의 미리보기 확인 후 최종 영상 등록이 가능합니다.');
  }
  const incoming = await orderUpload(req,res,o,action,{commitOnly:o.status === 'delivered'});
  if (!incoming) return;
  const [type,ext] = videoType(incoming.bytes);
  const duration = mp4Duration(incoming.bytes);
  if (!Number.isFinite(duration) || duration <= 0) fail(415,'MP4 영상 재생 시간을 확인할 수 없습니다.');
  if (action === 'preview' && (duration > 30.5 || duration < 10)) fail(400,'확인용 영상은 10~30초로 제한됩니다.');
  const name = action + '-' + incoming.id + ext;
  await saveOrderFile(id,name,type,incoming);
  const old=o[action];
  o[action]={file:name,type,duration};
  o.status=action === 'preview' ? 'preview_ready' : 'delivered';
  o.feedback='';
  await save(o);
  if (old) await discardOrderFile(id,old.file);
  return out(res,200,safe(o,true));
}
fail(400,'잘못된 요청입니다.')})}
if(p==='/api/customer/order'){let s=await requireRole(req,'customer'),o=await load(s.id);checkLive(o);if(req.method==='GET')return out(res,200,safe(o));if(req.method==='POST')return await exclusive(async()=>{o=await load(s.id);checkLive(o);if(o.status!=='intake')fail(409,'이미 제출한 주문입니다.');let b=await json(req);o.event=event(b.event);if(Array.isArray(b.photos)){if(b.photos.length!==o.photos.length||new Set(b.photos.map(x=>x.id)).size!==o.photos.length)fail(400,'사진 순서를 확인해 주세요.');let map=new Map(o.photos.map(x=>[x.id,x]));o.photos=b.photos.map(x=>{let old=map.get(x.id);if(!old)fail(400,'사진을 확인해 주세요.');return photoMeta(x,old)})}await save(o);return out(res,200,safe(o))})}
if (p === '/api/customer/upload' && req.method === 'POST') {
  const current = await requireRole(req,'customer');
  return await exclusive(async () => {
    const order = await load(current.id);
    checkLive(order);
    if (order.status !== 'intake') fail(409,'접수 완료 후 사진은 변경할 수 없습니다.');
    const full = order.photos.length >= order.maxPhotos;
    if (full && !database) fail(413,'선택하신 상품의 사진 한도입니다.');
    const incoming = await orderUpload(req,res,order,'photo',{full});
    if (!incoming) return;
    const [type,ext] = imageType(incoming.bytes);
    const id = incoming.id;
    const file = id + ext;
    await saveOrderFile(order.id,file,type,incoming);
    let name = incoming.name;
    if (!database) {
      try { name=decodeURIComponent(req.headers['x-file-name'] || 'photo'+ext); }
      catch { name='photo'+ext; }
    }
    order.photos.push({id,file,type,name:str(name || 'photo'+ext,100),date:'',note:'',question:'',answer:'',wrong:[]});
    await save(order);
    return out(res,201,safe(order));
  });
}
m=p.match(/^\/api\/customer\/photo\/([a-f0-9]{20})$/);if(m&&req.method==='DELETE'){let s=await requireRole(req,'customer');return await exclusive(async()=>{let o=await load(s.id);checkLive(o);if(o.status!=='intake')fail(409,'접수 완료 후 사진은 변경할 수 없습니다.');let photo=o.photos.find(x=>x.id===m[1]);if(!photo)fail(404,'사진 없음');o.photos=o.photos.filter(x=>x.id!==m[1]);await save(o);await discardOrderFile(o.id,photo.file);return out(res,200,safe(o))})}
if(p==='/api/customer/submit'&&req.method==='POST'){let s=await requireRole(req,'customer');return await exclusive(async()=>{let o=await load(s.id);checkLive(o);if(o.status!=='intake')fail(409,'이미 접수되었습니다.');if(!o.photos.length||!o.event.title||!o.event.occasion||!o.event.date||!o.event.due||!o.event.consent)fail(400,'제목, 기념일, 날짜, 희망 납기, 사진 및 개인정보 동의를 확인해 주세요.');o.status='submitted';await save(o);return out(res,200,safe(o))})}
if(p==='/api/customer/decision'&&req.method==='POST'){let s=await requireRole(req,'customer');return await exclusive(async()=>{let o=await load(s.id);checkLive(o);if(o.status!=='preview_ready')fail(409,'확인 가능한 미리보기가 없습니다.');let b=await json(req);if(b.version!==o.preview?.file)fail(409,"새로운 미리보기 버전이 있습니다. 새로고침해 주세요.");if(b.decision==='approve')o.status='approved';else if(b.decision==='revise'&&str(b.feedback,1000)){o.status='revision_requested';o.feedback=str(b.feedback,1000)}else fail(400,'수정사항을 입력하거나 확인을 선택해 주세요.');await save(o);return out(res,200,safe(o))})}
m=p.match(/^\/api\/media\/([a-f0-9]{24})\/([a-f0-9]{20}|preview|final)$/);
if(m&&['GET','HEAD'].includes(req.method)){let s=await session(req);if(!s||s.role!=='admin'&&s.id!==m[1])fail(403,'접근 권한이 없습니다.');let o=await load(m[1]);if(s.role!=='admin')checkLive(o);let f;if(m[2]==='preview'){f=o.preview;if(s.role==='customer'&&!['preview_ready','revision_requested','approved','delivered'].includes(o.status))fail(403,'접근 권한이 없습니다.')}else if(m[2]==='final'){if(s.role==='customer'&&o.status!=='delivered')fail(403,'접근 권한이 없습니다.');f=o.final}else f=o.photos.find(x=>x.id===m[2]);if(!f)fail(404,'파일 없음');if(database){headers(res,f.type);return await serveOrderMedia(req,res,{orderId:o.id,file:f.file,type:f.type})}return await media(req,res,path.join(orderPath(o.id),f.file),f.type)}
if (p === '/studio/api/motion') {
  const current = await session(req);
  if (!current || !['customer','admin'].includes(current.role)) fail(401, '로그인이 필요합니다.');
  if (req.method !== 'GET') fail(405, '잘못된 요청입니다.');
  return out(res, 200, {
    wanEnabled:Boolean(wan), wanAvailable:wanBackend ? await wanBackend.available() : false,
    ...(wanRelay ? {wanRemote:true} : {}),
    pixverseAvailable:pixverse.available
  });
}
m = p.match(/^\/studio\/api\/(pixverse|wan)(?:\/([a-f0-9-]+)(?:\/(video))?)?$/i);
if (m) {
  const current = await session(req);
  if (!current || !['customer','admin'].includes(current.role)) fail(401, '로그인이 필요합니다.');
  const [, provider, requestedId, action] = m;
  const local = provider.toLowerCase() === 'wan';
  const service = local ? wan : pixverse;
  if (local && !service) fail(503, '이 서버에 Wan 2.2 설정이 필요해요.');
  if (!requestedId) {
    if (req.method === 'GET') return out(res, 200, {
      available:local ? await wanBackend.available() : pixverse.available
    });
    if (req.method !== 'POST') fail(405, '잘못된 요청입니다.');
    if (!local) {
      if (!pixverse.available) fail(503, '서버에 PixVerse API 설정이 필요해요.');
      if (req.headers['x-mf-consent'] !== '1') fail(400, 'PixVerse로 사진을 보내려면 동의가 필요해요.');
    }
    if (local && wanRelay && req.headers['x-mf-consent'] !== '1') {
      fail(400, 'Wan이 실행 중인 PC로 사진을 보내려면 동의가 필요해요.');
    }
    const id = req.headers['x-mf-job'];
    if (typeof id !== 'string' || !motionJobId.test(id)) fail(400, '영상 요청 번호를 확인해 주세요.');
    const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (!['image/jpeg','image/png','image/webp'].includes(type)) fail(415, 'JPG, PNG, WebP 사진만 가능합니다.');
    let dimensions;
    if (local) {
      const width = Number(req.headers['x-mf-image-width']);
      const height = Number(req.headers['x-mf-image-height']);
      if (![width, height].every(size => Number.isInteger(size) && size >= 1 && size <= 1920)) {
        fail(400, '사진의 가로·세로 크기를 확인해 주세요.');
      }
      dimensions = {width, height};
    }
    if (Number(req.headers['content-length']) > MAX_IMAGE) fail(413, '사진이 너무 큽니다.');
    const bytes = await body(req, durableWan && local ? WAN_VERCEL_CHUNK_BYTES : MAX_IMAGE);
    if (imageType(bytes)[0] !== type) fail(415, '사진 형식을 확인해 주세요.');
    if (local) {
      const jpeg = type === 'image/jpeg' && wanJpegDimensions(bytes);
      if (!jpeg || jpeg.width !== dimensions.width || jpeg.height !== dimensions.height) {
        fail(415, 'Wan에 보낼 JPEG 사진의 크기나 형식을 확인해 주세요.');
      }
    }
    return out(res, 202, await service.start(current.username, id.toLowerCase(), type, bytes, dimensions));
  }
  if (req.method !== 'GET') fail(405, '잘못된 요청입니다.');
  if (!motionJobId.test(requestedId)) fail(404, '영상 작업을 찾을 수 없어요.');
  const id = requestedId.toLowerCase();
  if (!action) return out(res, 200, await service.status(current.username, id));
  const clip = await service.video(current.username, id);
  headers(res, 'video/mp4');
  res.setHeader('Content-Length', clip.length);
  res.setHeader('X-AI-Generated', 'true');
  res.writeHead(200);
  if (hosted) {
    res.flushHeaders();
    return await pipeline(Readable.from(clipChunks(clip)), res);
  }
  return res.end(clip);
}
if (p === '/studio/api/status') {
  const current = await session(req);
  if (!current) fail(401, '로그인이 필요합니다.');
  const voice = Boolean(process.env.OPENAI_API_KEY);
  return out(res, 200, { role:current.role, ai:current.role === 'admin' && voice, voice, icon:voice, accessCodeRequired:false });
}
if (p === '/studio/api/voice' || p === '/studio/api/story' || p === '/studio/api/draft' || p === '/studio/api/icon') {
  const current = await session(req);
  if (!current || (p === '/studio/api/story' && current.role !== 'admin')) fail(401, '로그인이 필요합니다.');
  if (req.method !== 'POST') fail(405, '잘못된 요청입니다.');
  const input = await json(req);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '입력 정보를 확인해 주세요.');
  const hasOrder = input.orderId != null;
  if (current.role === 'admin' && (p === '/studio/api/story' || hasOrder)) {
    const order = await load(input.orderId);
    if (!order.paid || !order.event.aiConsent || ['intake','revoked'].includes(order.status)) {
      fail(403, '결제 확인 및 AI 텍스트 처리 동의가 필요합니다.');
    }
  } else if (hasOrder) {
    fail(403, '이 주문의 제작 권한이 없습니다.');
  }
  if (p === '/studio/api/icon') return await filmIconResponse(req, res, current, input);
  if (p === '/studio/api/draft') {
    if (!draftChapterTitles(input)) fail(400, '장 제목과 텍스트 전송 동의를 확인해 주세요.');
    await limitAI();
    const result = await makeStoryDraft({
      chapter:input.chapter, chapters:input.chapters, consent:true, accessCode:process.env.STORY_ACCESS_CODE
    });
    return out(res, result.status, result.data);
  }
  if (p === '/studio/api/story') {
    await limitAI();
    const result = await makeStory({ ...input, accessCode:process.env.STORY_ACCESS_CODE });
    return out(res, result.status, result.data);
  }
  if (input.consent !== true) fail(400, '내레이션을 만들려면 자막 텍스트 전송에 동의해 주세요.');
  const caption = typeof input.text === 'string' ? input.text.trim() : '';
  if (!caption || caption.length > 220) fail(400, '내레이션 문구는 1~220자로 입력해 주세요.');
  if (!process.env.OPENAI_API_KEY) fail(503, '서버에 AI 음성 서비스 설정이 필요해요.');
  await limitAI();
  const result = await renderVoice({
    accessCode:process.env.STORY_ACCESS_CODE,
    consent:true,
    text:caption,
    style:input.style,
    gender:input.gender
  });
  if (result.status !== 200) return out(res, result.status, { error:'AI 내레이션을 생성하지 못했어요.' });
  headers(res, 'audio/wav');
  res.setHeader('X-AI-Generated', 'true');
  res.writeHead(200);
  return res.end(result.audio);
}
if(p.startsWith('/api/'))fail(404,'Not found');
let folder=path.join(ROOT,'portal'),relative=p==='/'?'index.html':p.slice(1);
if (['/photo-quizzes.js', '/quiz-editor.js', '/quiz-editor.css'].includes(p)) {
  folder = path.join(ROOT, 'studio');
}
if (p === '/studio' || p.startsWith('/studio/')) {
  const entryPage = ['/studio', '/studio/', '/studio/index.html'].includes(p);
  const current = await session(req);
  if (entryPage && current?.role !== 'admin' && u.searchParams.has('order')) {
    res.writeHead(302, { Location:BASE + '/studio/' });
    return res.end();
  }
  if (p === '/studio') {
    res.writeHead(302, { Location:BASE + '/studio/' + u.search });
    return res.end();
  }
  folder = path.join(ROOT, 'studio');
  relative = p.slice('/studio/'.length) || 'index.html';
  const publicStudio = new Set([
    'index.html', 'app.js', 'style.css', 'film.js', 'faces.js', 'home.js', 'chapters.js',
    'occasion.js', 'photo-quizzes.js', 'quiz-editor.css', 'quiz-editor.js', 'quizzes.js', 'scenario.js', 'pixverse.js',
    'manifest.webmanifest', 'pwa.js', 'sw.js', 'icon-192.png', 'icon-512.png'
  ]);
  const sample = /^demo\/(?:0[1-5]\.svg|(?:music|voice(?:-male)?)-[1-5]\.wav)$/.test(relative);
  if (!current && !publicStudio.has(relative) && !sample) fail(401, '로그인이 필요합니다.');
}
const target=path.resolve(folder,relative), type=T[path.extname(target)];
if (!target.startsWith(folder+path.sep) || !type) fail(404,'Not found');
const allowWasm = target===path.join(ROOT,'studio','index.html');
return await media(req,res,target,type,allowWasm);
}catch(e){out(res,e.status||404,{error:e.status?e.message:'요청 처리 중 오류가 발생했습니다.'})}}
export const server = http.createServer(handler);
server.requestTimeout = 120000;
if (!hosted) {
  server.listen(PORT, '127.0.0.1', () => console.log('MemoryFilm Customer: ' + PUBLIC + BASE + '/'));
  setInterval(() => {
    void purgeRuntimeState().catch(() => console.error('Session cleanup failed.'));
  }, 600_000).unref();
}
