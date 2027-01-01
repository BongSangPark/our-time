import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { resetMailer } from './reset-mail.mjs';
import { saveSettings } from './smtp-settings.mjs';

const services = {
  '1': ['Gmail', 'smtp.gmail.com'],
  '2': ['네이버 메일', 'smtp.naver.com'],
  '3': ['Zoho Mail 개인·무료 조직', 'smtp.zoho.com'],
  '4': ['Zoho Mail 유료 조직', 'smtppro.zoho.com'],
  '5': ['직접 입력', '']
};

export async function configureSMTP(settings) {
  const { SMTP_HOST:host, SMTP_USER:user, SMTP_PASS:pass, MAIL_FROM:from } = settings;
  if (!host || !/^[a-z0-9.-]+$/i.test(host) || !user || !pass ||
      !/^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$/.test(from)) {
    throw Error('서버 주소, 이메일, 로그인 아이디와 앱 비밀번호를 확인하세요.');
  }
  const mailer = resetMailer('http://localhost',settings);
  if (!mailer?.verify) throw Error('서버 주소와 포트 번호를 확인하세요.');
  try {
    await mailer.verify();
  } catch (error) {
    if (error.code === 'EAUTH') throw Error('인증에 실패했습니다. 메일 계정의 SMTP 허용 여부와 앱 비밀번호를 확인하세요.');
    throw Error('SMTP 서버에 연결할 수 없습니다. 주소, 포트, TLS 설정과 네트워크를 확인하세요.');
  }
  await saveSettings(settings);
}

async function main() {
  if (!process.stdin.isTTY || process.platform !== 'win32') throw Error('Windows 터미널에서 SMTP_SETUP.bat을 실행하세요.');
  if (process.env.MF_MAIL_MODE || process.env.SMTP_HOST) throw Error('환경 변수나 .env.local에 SMTP 설정이 있습니다. 해당 설정이 우선 적용됩니다.');
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, next) {
      if (!hidden) process.stdout.write(chunk);
      next();
    }
  });
  const prompt = createInterface({input:process.stdin, output, terminal:true});
  const ask = async (label, fallback = '') => (await prompt.question(label + (fallback ? ' [' + fallback + ']' : '') + ' > ')).trim() || fallback;
  try {
    console.log('\n우리의 시간  |  비밀번호 재설정 메일 설정\n');
    console.log('메일은 발송하지 않습니다. 연결과 인증에 성공한 설정만 이 Windows 계정에 저장됩니다.\n');
    for (const [id, [name,host]] of Object.entries(services)) console.log('  ' + id + '. ' + name + '  ' + host);
    const mode = await ask('\n메일 서비스 번호');
    if (!Object.hasOwn(services,mode)) throw Error('서비스 번호는 1~5 중에서 선택하세요.');
    const email = await ask('발신 이메일');
    const host = services[mode][1] || await ask('SMTP 서버 주소');
    const port = mode === '5' ? await ask('SMTP 포트', '465') : '465';
    let user = mode === '2' ? email.split('@')[0] : email;
    if (mode === '5') user = await ask('SMTP 로그인 아이디',email);
    console.log('\n발신 서버 ' + host + '  /  포트 ' + port + '  /  계정 ' + user);
    process.stdout.write('메일 서비스에서 발급한 앱 비밀번호 (화면에 표시되지 않음) > ');
    hidden = true;
    let pass = await prompt.question('');
    hidden = false;
    if (mode === '1') pass = pass.replace(/ /g,'');
    console.log('\nSMTP 연결과 로그인을 확인하고 있습니다.');
    await configureSMTP({SMTP_HOST:host,SMTP_PORT:port,SMTP_USER:user,SMTP_PASS:pass,MAIL_FROM:email});
    console.log('설정 완료. 이제 비밀번호 찾기에 이 발신 계정이 사용됩니다.');
  } finally {
    prompt.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('\n' + error.message);
    process.exitCode = 1;
  });
}
