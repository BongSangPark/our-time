import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import nodemailer from 'nodemailer';

test('SMTP 인증 시 메일을 발송하지 않고 성공한 설정만 Windows 계정에 저장한다',
  {skip: process.platform !== 'win32'}, async t => {
    const temp = await mkdtemp(path.join(os.tmpdir(),'mf-smtp-'));
    t.after(() => rm(temp,{recursive:true,force:true}));
    Object.assign(process.env,{DATA_DIR:temp,SMTP_HOST:'',MF_MAIL_MODE:''});
    const { configureSMTP } = await import('../setup-smtp.mjs');
    const { configuredMailer } = await import('../reset-mail.mjs');
    const { readSettings } = await import('../smtp-settings.mjs');
    const config = {
      SMTP_HOST:'smtp.example.test',SMTP_PORT:'465',MAIL_FROM:'test@example.test',
      SMTP_USER:'test@example.test',SMTP_PASS:'Only-a-test-value!'
    };
    let valid = false;
    const smtp = t.mock.method(nodemailer,'createTransport',options=>({
      async verify() {
        assert.equal(options.secure,true);
        assert.equal(options.auth.user,config.SMTP_USER);
        if (!valid) throw Object.assign(new Error('login error'),{code:'EAUTH'});
        return true;
      },
      async sendMail() { assert.fail('SMTP 설정 중에는 메일을 발송하지 않아야 합니다.'); }
    }));
    const mailer = () => configuredMailer('http://localhost:4185');
    assert.equal(await mailer(),null);
    await assert.rejects(configureSMTP(config),/인증에 실패/);
    assert.equal(await readSettings(),null);
    valid = true;
    await configureSMTP(config);
    const bytes = await readFile(path.join(temp,'smtp.dpapi'));
    assert.ok(!bytes.includes(config.SMTP_PASS));
    assert.ok(!bytes.includes(config.SMTP_USER));
    assert.deepEqual(await readSettings(),config);
    assert.equal((await mailer()).preview,false);
    assert.equal(smtp.mock.calls.at(-1).arguments[0].auth.pass,config.SMTP_PASS);
    valid = false;
    await assert.rejects(configureSMTP({...config,SMTP_PASS:'invalid'}),/인증에 실패/);
    assert.deepEqual(await readSettings(),config);
    valid = true;
    const next = {...config,SMTP_PASS:'Another-test-value!'};
    await configureSMTP(next);
    assert.equal((await mailer()).preview,false);
    assert.equal(smtp.mock.calls.at(-1).arguments[0].auth.pass,next.SMTP_PASS);
  });
