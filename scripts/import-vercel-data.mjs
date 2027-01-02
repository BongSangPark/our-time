import fs from 'node:fs/promises';
import path from 'node:path';
import {importAccount} from '../accounts.mjs';
import {importOrderMedia} from '../api/vercel-media.mjs';
import {database, query, withDatabaseLock} from '../postgres.mjs';
import {prepareRuntimeState} from '../runtime-state.mjs';

const source = process.argv[2];
const dryRun = process.argv[3] === '--check';
if (!source || process.argv.length > 3 && !dryRun) {
  throw new Error('Usage: node scripts/import-vercel-data.mjs <source-data-directory> [--check]');
}

const root = await fs.realpath(source);
let accounts = 0;
let orders = 0;
let media = 0;
let bytes = 0;

async function readFile(folder, name) {
  const filename = path.join(folder, name);
  const stat = await fs.lstat(filename);
  if (!stat.isFile()) throw new Error('The source contains an unexpected file type.');
  return fs.readFile(filename);
}

try {
  if (!dryRun) {
    if (!database) throw new Error('Set the destination MF_DATABASE_URL before importing.');
    await prepareRuntimeState();
  }
  const accountDir = path.join(root, 'accounts');
  const accountFiles = await fs.readdir(accountDir, {withFileTypes:true}).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of accountFiles) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    const record = JSON.parse(await readFile(accountDir,entry.name));
    if (!dryRun) await importAccount(record);
    accounts++;
  }
  for (const entry of await fs.readdir(root,{withFileTypes:true})) {
    if (!entry.isDirectory() || !/^[a-f0-9]{24}$/.test(entry.name)) continue;
    const folder = path.join(root,entry.name);
    const record = JSON.parse(await readFile(folder,'order.json'));
    if (record.id !== entry.name || !Array.isArray(record.photos)) throw new Error('Invalid source order metadata.');
    const files = [...record.photos, record.preview, record.final].filter(Boolean);
    for (const file of files) {
      if (!/^(?:[a-f0-9]{20}\.(?:jpg|png|webp)|(?:preview|final)-[a-f0-9]{16,20}\.mp4)$/.test(file.file)) {
        throw new Error('Invalid source media filename.');
      }
      const content = await readFile(folder,file.file);
      if (!dryRun) await importOrderMedia(record.id,file.file,file.type,content);
      media++;
      bytes += content.length;
    }
    if (!dryRun) {
      await withDatabaseLock(161041852, async () => {
        const {rowCount} = await query(`
          INSERT INTO mf_orders (id, record) VALUES ($1,$2)
          ON CONFLICT (id) DO UPDATE SET record = EXCLUDED.record WHERE mf_orders.record = EXCLUDED.record
        `,[record.id,record]);
        if (!rowCount) throw new Error('The destination contains a different order with the same identifier.');
      });
    }
    orders++;
  }
  console.log(JSON.stringify({checked:dryRun, accounts, orders, media, bytes}));
} catch {
  console.error('The source could not be fully verified or imported. Check the protected input and destination settings.');
  process.exitCode = 1;
} finally {
  if (database) await database.end();
}
