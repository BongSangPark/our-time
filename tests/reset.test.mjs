import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import nodemailer from 'nodemailer';

test('재설정 링크는 새로 발급하거나 15분이 지나면 만료된다', async t => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(),'mf-reset-'));
  t.after(() => fs.rm(data,{ recursive:true, force:true }));
  process.env.DATA_DIR = data;
  const { register, authenticate, requestReset, resetPassword } = await import('../accounts.mjs');
  const input = { username:'film-user', password:'Password for testing', email:'user@example.test' };
  await register(input);
  const tokens = [];
  const send = async (to,token) => { assert.equal(to,input.email); tokens.push(token) };
  await requestReset(input,send);
  await requestReset(input,send);
  assert.equal(tokens.length,2);
  assert.notEqual(tokens[0],tokens[1]);
  const change = token => resetPassword({ token, password:'Different password' });
  await assert.rejects(change(tokens[0]),{status:400});
  const now = Date.now();
  t.mock.method(Date,'now',()=>now+15*60000+1);
  await assert.rejects(change(tokens[1]),{status:400});
  assert.equal((await authenticate(input)).username,input.username);
});

test('메일 설정과 수신자, 재설정 주소를 확인하며 실제 메일은 보내지 않는다', async t => {
  const { resetMailer } = await import('../reset-mail.mjs');
  const origin = 'https://studio.example.test/film';
  Object.assign(process.env,{MF_MAIL_MODE:'off',SMTP_HOST:'',MAIL_FROM:''});
  assert.equal(resetMailer(origin),null);
  process.env.MF_MAIL_MODE = 'preview';
  assert.equal(resetMailer(origin),null);
  Object.assign(process.env,{
    MF_MAIL_MODE:'smtp',SMTP_HOST:'smtp.example.test', SMTP_USER:'sender@example.test',
    SMTP_PASS:'synthetic', MAIL_FROM:'sender@example.test', SMTP_PORT:'587'
  });
  let message;
  const mock = t.mock.method(nodemailer,'createTransport',options=>({
    sendMail: async value => {message = value;}
  }));
  const mailer = resetMailer(origin);
  assert.equal(mailer.preview,false);
  assert.equal(mock.mock.calls[0].arguments[0].requireTLS,true);
  const token = 'x'.repeat(43);
  await mailer.send('user@example.test',token);
  assert.equal(message.to.address,'user@example.test');
  assert.ok(message.text.includes(origin+'/#reset='+token));
  assert.ok(message.text.includes('15분'));
  assert.ok(!message.text.includes('synthetic'));
});
