import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { DATA } from './config.mjs';
import { readSettings } from './smtp-settings.mjs';

export async function configuredMailer(baseURL) {
  // Explicit environment settings are used for tests and managed deployments.
  if (process.env.MF_MAIL_MODE || process.env.SMTP_HOST) return resetMailer(baseURL);
  const localSettings = await readSettings();
  return localSettings ? resetMailer(baseURL,localSettings) : null;
}

export function resetMailer(baseURL, settings = process.env) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, MF_MAIL_MODE } = settings;
  const local = ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname);
  const preview = local && MF_MAIL_MODE === 'preview';
  const port = Number(SMTP_PORT || 587);
  if (!preview && (MF_MAIL_MODE === 'off' || !SMTP_HOST || !MAIL_FROM ||
    Boolean(SMTP_USER) !== Boolean(SMTP_PASS) || !Number.isInteger(port) || port < 1 || port > 65535)) return null;
  const smtp = preview ? null : nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, requireTLS: true,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    connectionTimeout: 10000, socketTimeout: 20000,
    disableFileAccess: true, disableUrlAccess: true
  });
  async function send(to, token) {
    const link = baseURL + '/#reset=' + token;
    const subject = '[우리의 시간] 비밀번호 재설정';
    const text = [
      '아래 링크에서 새 비밀번호를 설정해 주세요.', link,
      '링크는 15분 동안 한 번만 사용할 수 있어요.',
      '직접 요청하지 않으셨다면 이 메일을 무시해 주세요.'
    ].join('\n\n');
    if (preview) {
      const dir = path.join(DATA, 'mail-preview');
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(dir, randomUUID() + '.txt'), subject + '\n\n' + text, { flag: 'wx', mode: 0o600 });
      return;
    }
    await smtp.sendMail({ from: MAIL_FROM, to: { address: to, name: '' }, subject, text });
  }
  return { send, preview, verify: preview ? null : () => smtp.verify() };
}
