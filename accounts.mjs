import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { DATA } from './config.mjs';
import { validNewPassword, passwordLengthMessage, maxPasswordLength } from './portal/password-policy.js';

const folder = path.join(DATA, 'accounts');
const scrypt = promisify(crypto.scrypt);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const accountPath = username => path.join(folder, digest(username) + '.json');
const normalize = value => typeof value === 'string' ? value.trim().normalize('NFC').toLowerCase() : '';
const validName = name => /^[a-z0-9가-힣][a-z0-9가-힣._-]{2,29}$/.test(name);
const resetTokens = new Map();
const dummySalt = crypto.randomBytes(16).toString('hex');
const invalidLogin = '아이디 또는 비밀번호가 올바르지 않아요.';
const expired = '재설정 링크가 만료되었거나 올바르지 않아요. 다시 요청해 주세요.';
const duplicate = '이미 사용 중인 아이디 또는 이메일이에요.';

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function derive(password, salt) {
  return scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
}

async function passwordRecord(password) {
  if (!validNewPassword(password)) reject(400, passwordLengthMessage);
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = (await derive(password, salt)).toString('hex');
  return { salt, passwordHash };
}

async function readAccount(username) {
  if (!validName(username)) return null;
  try {
    return JSON.parse(await fs.readFile(accountPath(username), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function readEmail(value) {
  const email = normalize(value) || null;
  if ((value != null && typeof value !== 'string') ||
      (email && (email.length > 254 || !/^[a-z0-9_+.'%-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)))) {
    reject(400, '이메일 주소를 확인해 주세요.');
  }
  return email;
}

function profile(record) {
  return { username:record.username, email:record.email ?? null, role:record.role };
}

async function hasAccountConflict({username, email}, exceptUsername) {
  for (const filename of await fs.readdir(folder)) {
    if (!/^[a-f0-9]{64}\.json$/.test(filename)) continue;
    const record = JSON.parse(await fs.readFile(path.join(folder, filename), 'utf8'));
    if (record.username === exceptUsername) continue;
    if ((username && record.username === username) || (email && normalize(record.email) === email)) return true;
  }
  return false;
}

async function replaceAccount(record) {
  const filename = accountPath(record.username);
  const staging = filename + '.' + crypto.randomUUID() + '.tmp';
  try {
    await fs.writeFile(staging, JSON.stringify(record), { flag:'wx', mode:0o600 });
    await fs.rename(staging, filename);
  } catch (error) {
    await fs.rm(staging, { force:true }).catch(() => {});
    throw error;
  }
}

export async function customerName(value) {
  const user = await readAccount(normalize(value));
  if (user?.role !== 'customer') reject(400, '가입한 고객 아이디를 확인해 주세요.');
  return user.username;
}

// Public registration never accepts a role or an existing order identifier.
export async function register(input, isLocalAdmin = false) {
  const username = isLocalAdmin ? 'admin' : normalize(input.username);
  if (!validName(username)) reject(400, '아이디는 한글, 영문, 숫자로 시작하는 3~30자로 입력해 주세요. 점, 밑줄, 하이픈도 사용할 수 있어요.');
  const email = readEmail(input.email);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  if ((!isLocalAdmin && username === 'admin') || await hasAccountConflict({username, email})) reject(409, duplicate);
  const role = isLocalAdmin ? 'admin' : 'customer';
  const record = { username, email, role, ...await passwordRecord(input.password) };
  await fs.writeFile(accountPath(username), JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  return profile(record);
}

export async function authenticate(input) {
  const record = await readAccount(normalize(input.username));
  const password = input.password;
  if (typeof password !== 'string' || password.length > maxPasswordLength) reject(401, invalidLogin);
  const check = await derive(password, record?.salt ?? dummySalt);
  if (!record) reject(401, '가입되지 않은 아이디예요. 회원가입을 먼저 해 주세요.');
  if (!crypto.timingSafeEqual(check, Buffer.from(record.passwordHash, 'hex'))) {
    reject(401, '비밀번호가 올바르지 않아요.');
  }
  return profile(record);
}

export async function updateAccount(username, input) {
  const {currentPassword, newPassword} = input;
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > maxPasswordLength) {
    reject(400, '현재 비밀번호를 입력해 주세요.');
  }
  const changeEmail = Object.hasOwn(input, 'email');
  const changePassword = Object.hasOwn(input, 'newPassword');
  if (!changeEmail && !changePassword) reject(400, '수정할 이메일이나 새 비밀번호를 입력해 주세요.');
  if (changeEmail && typeof input.email !== 'string') reject(400, '이메일 주소를 확인해 주세요.');
  const email = changeEmail ? readEmail(input.email) : null;
  if (changePassword && !validNewPassword(newPassword)) reject(400, passwordLengthMessage);

  const record = await readAccount(username);
  if (!record) reject(401, '다시 로그인해 주세요.');
  const actual = await derive(currentPassword, record.salt);
  if (!crypto.timingSafeEqual(actual, Buffer.from(record.passwordHash, 'hex'))) {
    reject(403, '현재 비밀번호가 올바르지 않아요.');
  }

  const emailChanged = changeEmail && email !== (record.email ?? null);
  const passwordChanged = changePassword && newPassword !== currentPassword;
  if (!emailChanged && !passwordChanged) return { user:profile(record), changed:false };
  if (emailChanged && email && await hasAccountConflict({email}, username)) {
    reject(409, '이미 사용 중인 이메일이에요.');
  }

  const updated = {...record};
  if (emailChanged) updated.email = email;
  if (passwordChanged) Object.assign(updated, await passwordRecord(newPassword));
  await replaceAccount(updated);
  resetTokens.delete(username);
  return { user:profile(updated), changed:true };
}

export async function requestReset(input, send) {
  const record = await readAccount(normalize(input.username));
  if (!record?.email || record.email !== normalize(input.email)) return;
  const token = crypto.randomBytes(32).toString('base64url');
  const entry = { hash: digest(token), expires: Date.now() + 15 * 60_000 };
  resetTokens.set(record.username, entry);
  // SMTP latency and delivery errors must not disclose whether an account exists.
  send(record.email, token).catch(() => {
    if (resetTokens.get(record.username) === entry) resetTokens.delete(record.username);
    console.error('비밀번호 재설정 메일 전송 실패. SMTP 설정을 확인하세요.');
  });
}

export async function resetPassword(input) {
  const token = input.token;
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) reject(400, expired);
  const hash = digest(token);
  const match = [...resetTokens].find(([, entry]) => entry.hash === hash);
  if (!match || match[1].expires <= Date.now()) reject(400, expired);
  const [username] = match;
  const record = await readAccount(username);
  if (!record) reject(400, expired);
  const updated = { ...record, ...await passwordRecord(input.password) };
  await replaceAccount(updated);
  resetTokens.delete(username);
  return username;
}
