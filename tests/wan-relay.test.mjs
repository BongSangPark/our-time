import assert from 'node:assert/strict';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createMotionJobs} from '../api/motion-jobs.mjs';
import {createWanRelay} from '../api/wan-relay.mjs';

const token = 'a'.repeat(43);
const image = {type:'image/jpeg', bytes:Buffer.from('test photo'), width:640, height:480};

async function temporaryResultDir(t) {
  const resultDir = await mkdtemp(path.join(os.tmpdir(), 'mf-wan-relay-test-'));
  t.after(() => rm(resultDir, {recursive:true, force:true}));
  return resultDir;
}

test('Wan relay accepts only the claimed job, then exposes its result only to the original account', async t => {
  const resultDir = await temporaryResultDir(t);
  const staleFile = 'wan-relay-00000000-0000-4000-8000-000000000001.mp4';
  await writeFile(path.join(resultDir, staleFile), 'old clip');
  await writeFile(path.join(resultDir, 'unrelated.txt'), 'keep');
  const relay = createWanRelay({token, resultDir});
  for (let attempts = 0; attempts < 40; attempts++) {
    if (!(await readdir(resultDir)).includes(staleFile)) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(await readdir(resultDir), ['unrelated.txt']);
  assert.equal(relay.authorize('Bearer ' + token), true);
  assert.equal(relay.authorize('Bearer ' + 'b'.repeat(43)), false);
  assert.equal(relay.authorize(), false);
  assert.equal(relay.available(), false);
  assert.throws(() => relay.render(image), {status:503});
  assert.throws(() => relay.claim(null), {status:400});
  assert.equal(relay.claim({ready:true}), null);

  const jobs = createMotionJobs({provider:'Wan', execute:relay.render, download:relay.download});
  const initial = jobs.start('account-a', 'browser-job', image.type, image.bytes, image);
  assert.equal(initial.status, 'pending');
  const {jobId, lease, imageBase64, width, height} = relay.claim({ready:true});
  assert.deepEqual(Buffer.from(imageBase64, 'base64'), image.bytes);
  assert.deepEqual([width, height], [640, 480]);
  assert.equal(relay.claim({ready:true}), null);
  assert.throws(() => relay.assertLease(jobId, 'wrong lease'), {status:409});
  assert.throws(() => relay.heartbeat('different job', lease), {status:409});

  relay.heartbeat(jobId, lease);
  await assert.rejects(relay.complete(jobId, lease, Buffer.alloc(16)), {status:415});
  const clip = Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  await relay.complete(jobId, lease, clip);
  await relay.complete(jobId, lease, clip);
  assert.equal(jobs.status('account-a', 'browser-job').status, 'ready');
  assert.deepEqual(await jobs.video('account-a', 'browser-job'), clip);
  await assert.rejects(jobs.video('account-b', 'browser-job'), {status:404});
  assert.deepEqual((await readdir(resultDir)).sort(), ['unrelated.txt', `wan-relay-${jobId}.mp4`]);
});

test('Wan relay expires a disconnected worker and does not accept old results', async t => {
  const relay = createWanRelay({token, resultDir:await temporaryResultDir(t)});
  t.mock.timers.enable({apis:['Date', 'setTimeout'], now:0});
  relay.claim({ready:true});

  const promised = relay.render(image);
  const rejected = assert.rejects(promised, {status:503});
  const claimed = relay.claim({ready:true});
  t.mock.timers.tick(44_000);
  relay.heartbeat(claimed.jobId, claimed.lease);
  t.mock.timers.tick(2_000);
  assert.equal(relay.available(), true);

  t.mock.timers.tick(44_000);
  await rejected;
  assert.equal(relay.available(), false);
  assert.throws(() => relay.assertLease(claimed.jobId, claimed.lease), {status:409});
  assert.equal(relay.claim({ready:true}), null);

  const newRender = relay.render(image);
  const failed = assert.rejects(newRender, {status:502});
  const next = relay.claim({ready:true});
  relay.fail(next.jobId, next.lease);
  await failed;
});
