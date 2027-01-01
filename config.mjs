import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
try {
  const local = parseEnv(await fs.readFile(path.join(ROOT, '.env.local'), 'utf8'));
  for (const [key, value] of Object.entries(local)) process.env[key] ??= value;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
export const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
