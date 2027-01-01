import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { register } from './accounts.mjs';
import { minPasswordLength, maxPasswordLength } from './portal/password-policy.js';

// Local console only. No default password, secret in arguments or web bootstrap route.
if (!process.stdin.isTTY) throw Error('터미널에서 npm run admin을 실행해 주세요.');
let hidden = false;
const output = new Writable({
  write(chunk, encoding, next) {
    if (!hidden) process.stdout.write(chunk);
    next();
  }
});
const prompt = createInterface({ input: process.stdin, output, terminal: true });
try {
  const email = await prompt.question('관리자(admin) 이메일(선택) > ');
  hidden = true;
  process.stdout.write(`비밀번호 (${minPasswordLength}~${maxPasswordLength}자, 화면에 표시되지 않음) > `);
  const password = await prompt.question('');
  process.stdout.write('\n비밀번호 확인 > ');
  const confirm = await prompt.question('');
  process.stdout.write('\n');
  if (password !== confirm) throw Error('비밀번호가 일치하지 않습니다.');
  await register({ email, password }, true);
  console.log('관리자 계정이 생성되었습니다. 아이디 admin으로 로그인하세요.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  prompt.close();
}
