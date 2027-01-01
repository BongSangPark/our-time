import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DATA } from './config.mjs';

const file = path.join(DATA, 'smtp.dpapi');

// Keep both the credentials and their associated server in one Windows-user-bound
// record. Only the fixed command goes in process arguments. The data uses stdin.
function windowsProtect(bytes, decrypt = false) {
  const method = decrypt ? 'Unprotect' : 'Protect';
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$data=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$result=[Security.Cryptography.ProtectedData]::" + method + "($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($result))"
  ].join(';');
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('현재 Windows 계정에서 메일 설정을 보호하거나 읽을 수 없습니다.'));
    if (process.platform !== 'win32') return fail();
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
      {windowsHide:true, timeout:15000}, (error, output) => {
        if (error || !output) return fail();
        resolve(Buffer.from(output.trim(), 'base64'));
      });
    child.stdin.on('error', fail);
    child.stdin.end(bytes.toString('base64'));
  });
}

export async function saveSettings(settings) {
  const bytes = await windowsProtect(Buffer.from(JSON.stringify(settings)));
  await fs.mkdir(DATA, {recursive:true, mode:0o700});
  const tmp = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(tmp, bytes, { flag:'wx', mode:0o600 });
  await fs.rename(tmp, file);
}

let last;
export async function readSettings() {
  let encrypted;
  try {
    encrypted = await fs.readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    last = undefined;
    return null;
  }
  if (!last || !last.encrypted.equals(encrypted)) {
    const data = await windowsProtect(encrypted,true);
    last = { encrypted, settings:JSON.parse(data.toString('utf8')) };
  }
  return last.settings;
}
