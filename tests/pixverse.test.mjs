import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPixverseService } from '../api/pixverse.mjs';

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WzVUAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 105, 115, 111, 109]);
const reply = Resp => Response.json({ErrCode:0, Resp});

async function waitFor(check, match) {
  for (let i = 0; i < 120; i++) {
    const state = await check();
    if (state.status === match || state.status === 'failed') return state;
    await delay(5);
  }
  assert.fail(`PixVerse job did not reach ${match}`);
}

test('PixVerse generation submits a single chargeable request, preserves int64 IDs and protects the result', async () => {
  const traceIds = new Set();
  const calls = [];
  let polls = 0;
  const service = createPixverseService({
    apiKey:'test-api-key',
    wait:async () => {},
    accountDailyLimit:1,
    fetcher:async (url, options) => {
      const target = new URL(url);
      calls.push(target.pathname);
      if (target.hostname === 'media.pixverse.ai') {
        assert.equal(options.headers, undefined);
        return new Response(mp4, {headers:{'Content-Type':'video/mp4'}});
      }
      assert.equal(target.hostname, 'app-api.pixverse.ai');
      assert.equal(options.headers['API-KEY'], 'test-api-key');
      assert.match(options.headers['Ai-trace-id'], /^[a-f0-9-]{36}$/);
      assert.ok(!traceIds.has(options.headers['Ai-trace-id']));
      traceIds.add(options.headers['Ai-trace-id']);
      if (target.pathname.endsWith('/image/upload')) {
        assert.equal(options.body.get('image').type, 'image/png');
        assert.deepEqual(Buffer.from(await options.body.get('image').arrayBuffer()), image);
        return new Response('{"ErrCode":0,"Resp":{"img_id":9223372036854775806}}');
      }
      if (target.pathname.endsWith('/img/generate')) {
        assert.match(options.body, /"img_id":9223372036854775806,/);
        const input = JSON.parse(options.body);
        assert.equal(input.model, 'v6');
        assert.equal(input.quality, '720p');
        assert.equal(input.duration, 4);
        assert.equal(input.generate_audio_switch, false);
        assert.equal(input.generate_multi_clip_switch, false);
        assert.ok(!('aspect_ratio' in input));
        return new Response('{"ErrCode":0,"Resp":{"video_id":9223372036854775807}}');
      }
      assert.ok(target.pathname.endsWith('/result/9223372036854775807'));
      return ++polls === 1 ? reply({status:5}) : reply({status:1,url:'https://media.pixverse.ai/clip.mp4'});
    }
  });
  const id = randomUUID();
  const start = () => service.start('owner', id, 'image/png', image);
  assert.deepEqual(start(), {jobId:id, status:'pending'});
  assert.deepEqual(start(), {jobId:id, status:'pending'});
  assert.throws(() => service.start('owner', id, 'image/png', Buffer.concat([image, image])), {status:409});
  assert.throws(() => service.status('stranger', id), {status:404});
  await assert.rejects(service.video('stranger', id), {status:404});
  await assert.rejects(service.video('owner', id), {status:409});
  const state = await waitFor(() => service.status('owner', id), 'ready');
  assert.deepEqual(state, {jobId:id, status:'ready'});
  assert.deepEqual(start(), state);
  assert.throws(() => service.start('owner', randomUUID(), 'image/png', image), {status:429});
  assert.deepEqual(await service.video('owner', id), mp4);
  assert.deepEqual(calls, [
    '/openapi/v2/image/upload', '/openapi/v2/video/img/generate',
    '/openapi/v2/video/result/9223372036854775807', '/openapi/v2/video/result/9223372036854775807', '/clip.mp4'
  ]);
});

test('PixVerse routes enforce sign-in, consent, image signature and result ownership', async () => {
  const realFetch = globalThis.fetch;
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-pixverse-test-'));
  Object.assign(process.env, {
    DATA_DIR:data, PORT:'0', PUBLIC_ORIGIN:'http://localhost:0',
    BASE_PATH:'/test-film', PIXVERSE_API_KEY:'fake-key', MF_NO_AI:'1', OPENAI_API_KEY:''
  });
  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.hostname, 'app-api.pixverse.ai');
    if (endpoint.pathname.endsWith('/image/upload')) return reply({img_id:101});
    if (endpoint.pathname.endsWith('/img/generate')) return Response.json({ErrCode:500090, ErrMsg:'private upstream details fake-key', Resp:null});
    assert.fail(`Unexpected provider action ${options.method} ${url}`);
  };
  let server;
  try {
    ({server} = await import('../server.mjs'));
    if (!server.listening) await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/test-film`;
    const end = '/studio/api/pixverse';
    const request = (route, options) => realFetch(base + route, options);
    assert.equal((await request(end)).status, 401);
    async function register(suffix) {
      const response = await request('/api/register', {
        method:'POST',
        headers:{'X-MF-Request':'1', 'Content-Type':'application/json'},
        body:JSON.stringify({username:'pixverse-test-' + suffix, password:'password-2026'})
      });
      assert.equal(response.status, 201);
      return response.headers.get('set-cookie').split(';')[0];
    }
    const cookie = await register('owner');
    const separate = await register('separate');
    assert.deepEqual(await (await request(end, {headers:{cookie}})).json(), {available:true});
    const id = randomUUID();
    const input = {'X-MF-Request':'1', 'X-MF-Job':id, 'Content-Type':'image/png', cookie};
    const submit = (headers, body = image) => request(end, {method:'POST', headers, body});
    assert.equal((await submit(input)).status, 400);
    const headers = {...input, 'X-MF-Consent':'1'};
    assert.equal((await submit({...headers, 'X-MF-Request':'0'})).status, 403);
    assert.equal((await submit(headers, Buffer.from('invalid png'))).status, 415);
    const accepted = await submit(headers);
    assert.equal(accepted.status, 202);
    assert.deepEqual(await accepted.json(), {jobId:id, status:'pending'});
    const result = await waitFor(async () => (await request(`${end}/${id}`, {headers:{cookie}})).json(), 'failed');
    assert.equal(result.status, 'failed');
    assert.equal(result.statusCode, 402);
    assert.match(result.message, /크레딧/);
    assert.doesNotMatch(result.message, /fake-key|private/);
    assert.equal((await request(`${end}/${id}`, {headers:{cookie:separate}})).status, 404);
    assert.equal((await request(`${end}/${id}/video`, {headers:{cookie:separate}})).status, 404);
  } finally {
    globalThis.fetch = realFetch;
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(data, {recursive:true, force:true});
  }
});
