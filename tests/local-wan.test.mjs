import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalWanClient } from '../api/local-wan.mjs';

// Encoded frame header with 720×1280 dimensions, no user photograph.
const image = Buffer.from('ffd8ffc0000b08050002d001011100ffd9', 'hex');
const clip = Buffer.from('000000146674797069736f6d0000000069736f6d', 'hex');
const studioImage = {bytes:image, type:'image/jpeg', width:720, height:1280};

async function workspace(t) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-wan-client-'));
  const inputDir = path.join(workDir, 'temp', 'our-time-wan');
  const outputDir = path.join(workDir, 'rendered');
  const generatedDir = path.join(outputDir, 'our-time-wan');
  await Promise.all([fs.mkdir(inputDir, {recursive:true}), fs.mkdir(generatedDir, {recursive:true})]);
  t.after(() => fs.rm(workDir, {recursive:true, force:true}));
  return {workDir, inputDir, outputDir, generatedDir};
}

test('local Wan submits its fixed portrait graph, downloads only its MP4 and cleans scratch files', async t => {
  const paths = await workspace(t);
  let imageName, jobId, polls = 0;
  await fs.writeFile(path.join(paths.generatedDir, 'existing-clip.mp4'), clip);
  const client = createLocalWanClient({
    workDir:paths.workDir, outputDir:paths.outputDir, wait:async () => {},
    fetcher:async (url, options) => {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, 'http://127.0.0.1:8197');
      assert.equal(options.redirect, 'error');
      if (endpoint.pathname === '/api/upload/image') {
        assert.equal(options.body.get('type'), 'temp');
        assert.equal(options.body.get('subfolder'), 'our-time-wan');
        const source = options.body.get('image');
        imageName = source.name;
        assert.match(imageName, /^[a-f0-9-]{36}\.jpg$/);
        const received = Buffer.from(await source.arrayBuffer());
        assert.deepEqual(received, image);
        await fs.writeFile(path.join(paths.inputDir, imageName), received);
        return Response.json({name:imageName, subfolder:'our-time-wan', type:'temp'});
      }
      if (endpoint.pathname === '/api/prompt') {
        const {prompt_id, prompt} = JSON.parse(options.body);
        jobId = prompt_id;
        assert.equal(imageName, jobId + '.jpg');
        assert.ok(prompt['1'].inputs.unet_name.includes('Wan2.2-TI2V-5B'));
        assert.equal(prompt['4'].inputs.image, 'our-time-wan/' + imageName + ' [temp]');
        assert.equal(prompt['9'].inputs.width, 320);
        assert.equal(prompt['9'].inputs.height, 544);
        assert.equal(prompt['9'].inputs.length, 73);
        assert.deepEqual(prompt['9'].inputs.start_image, ['15', 0]);
        assert.deepEqual(prompt['8'].inputs.model, ['1', 0]);
        assert.equal(prompt['10'].inputs.steps, 24);
        assert.equal(prompt['10'].inputs.cfg, 4.8);
        assert.equal(prompt['10'].inputs.sampler_name, 'uni_pc');
        assert.equal(prompt['14'].inputs.crop, 'disabled');
        assert.equal(prompt['12'].inputs.fps, 24);
        assert.equal(prompt['13'].inputs.filename_prefix, 'our-time-wan/' + jobId);
        assert.equal(prompt['12'].inputs.audio, undefined);
        return Response.json({prompt_id:jobId});
      }
      const name = jobId + '_00001_.mp4';
      if (endpoint.pathname === '/api/history/' + jobId) {
        if (++polls === 1) return Response.json({});
        await fs.writeFile(path.join(paths.generatedDir, name), clip);
        return Response.json({[jobId]:{
          status:{status_str:'success'}, outputs:{'13':{images:[{filename:name, subfolder:'our-time-wan', type:'output'}]}}
        }});
      }
      assert.equal(endpoint.pathname, '/api/view');
      assert.equal(endpoint.searchParams.get('filename'), name);
      assert.equal(endpoint.searchParams.get('subfolder'), 'our-time-wan');
      assert.equal(endpoint.searchParams.get('type'), 'output');
      return new Response(clip);
    }
  });
  assert.deepEqual(await client.render(studioImage), clip);
  assert.equal(polls, 2);
  assert.deepEqual(await fs.readdir(paths.inputDir), []);
  assert.deepEqual(await fs.readdir(paths.generatedDir), ['existing-clip.mp4']);
});

test('local Wan refuses external origins and mismatched JPEG dimensions', async () => {
  const fetcher = () => assert.fail('The rejected request must not reach ComfyUI');
  const nonLoopback = createLocalWanClient({origin:'https://example.com', fetcher});
  assert.equal(await nonLoopback.available(), false);
  await assert.rejects(nonLoopback.render(studioImage), {status:503});
  const loopback = createLocalWanClient({fetcher});
  await assert.rejects(loopback.render({...studioImage, height:1}), {status:415});
});

test('local Wan targets only its own job on timeout and defers deleting files still in use', async t => {
  const paths = await workspace(t);
  let tick = 0, id, filename, checked = 0, requestedCancellation = false;
  const client = createLocalWanClient({
    workDir:paths.workDir, outputDir:paths.outputDir,
    clock:() => tick, wait:async () => { tick += 16 * 60_000; },
    fetcher:async (url, options) => {
      const route = new URL(url).pathname;
      if (route === '/api/upload/image') {
        filename = options.body.get('image').name;
        await fs.writeFile(path.join(paths.inputDir, filename), image);
        return Response.json({name:filename, subfolder:'our-time-wan', type:'temp'});
      }
      if (route === '/api/prompt') {
        id = JSON.parse(options.body).prompt_id;
        return Response.json({prompt_id:id});
      }
      if (route === `/api/jobs/${id}/cancel`) {
        assert.equal(options.method, 'POST');
        requestedCancellation = true;
        return Response.json({cancelled:true});
      }
      assert.equal(route, `/api/jobs/${id}`);
      checked++;
      return Response.json({status:'in_progress'});
    }
  });
  await assert.rejects(client.render(studioImage), {status:504});
  assert.equal(requestedCancellation, true);
  assert.equal(checked, 4);
  assert.deepEqual(await fs.readFile(path.join(paths.inputDir, filename)), image);
});
