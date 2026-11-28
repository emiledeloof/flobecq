// Eenmalig: kopieer de lokale catalogus (data/tuin.db + data/uploads) naar Turso en Vercel Blob.
//
//   1. Zet in .env.cloud: TURSO_DATABASE_URL, TURSO_AUTH_TOKEN en BLOB_READ_WRITE_TOKEN
//   2. npm run migrate            (weigert als de online database al planten bevat)
//      npm run migrate -- --force (voegt toch toe; bestaande ids worden overschreven)
import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';

const need = ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'BLOB_READ_WRITE_TOKEN'].filter((k) => !process.env[k]);
if (need.length) {
  console.error(`Ontbrekende variabelen in .env.cloud: ${need.join(', ')}`);
  process.exit(1);
}

// Pas na de controle importeren: deze modules lezen de omgevingsvariabelen bij het laden.
const { client: remote, ready } = await import('../lib/db.js');
const { savePhoto } = await import('../lib/storage.js');
const { DATA_DIR, UPLOAD_DIR } = await import('../lib/config.js');

const dbFile = path.join(DATA_DIR, 'tuin.db');
if (!fs.existsSync(dbFile)) {
  console.error(`Geen lokale database gevonden op ${dbFile}`);
  process.exit(1);
}
const local = createClient({ url: `file:${dbFile}`, intMode: 'number' });
const rows = async (sql) => {
  const rs = await local.execute(sql);
  return rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
};

await ready();
const [{ n }] = (await remote.execute('SELECT COUNT(*) AS n FROM plants')).rows;
if (n > 0 && !process.argv.includes('--force')) {
  console.error(`De online database bevat al ${n} plant(en). Gebruik --force om toch te migreren.`);
  process.exit(1);
}

const plants = await rows('SELECT * FROM plants ORDER BY id');
const windows = await rows('SELECT * FROM prune_windows ORDER BY id');
const logs = await rows('SELECT * FROM prune_log ORDER BY id');
console.log(`Lokaal: ${plants.length} planten, ${windows.length} snoeiperiodes, ${logs.length} logboekregels.`);

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif' };
for (const p of plants) {
  if (!p.photo || p.photo.startsWith('https://')) continue;
  const file = path.join(UPLOAD_DIR, p.photo);
  if (!fs.existsSync(file)) {
    console.warn(`  ⚠ foto ontbreekt voor plant ${p.id}: ${p.photo}`);
    p.photo = null;
    continue;
  }
  p.photo = await savePhoto(fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] || 'image/jpeg');
  console.log(`  📷 ${p.nickname || p.common_name || p.scientific_name}: foto opgeladen`);
}

const insert = (table, list) => list.map((r) => {
  const cols = Object.keys(r);
  return { sql: `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, args: cols.map((c) => r[c]) };
});
await remote.batch([...insert('plants', plants), ...insert('prune_windows', windows), ...insert('prune_log', logs)], 'write');

console.log('✅ Klaar. Je lokale bestanden zijn niet gewijzigd.');
