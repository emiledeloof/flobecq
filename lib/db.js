// Database: Turso (libSQL) online, of een lokaal SQLite-bestand tijdens ontwikkeling.
//   Online:  TURSO_DATABASE_URL=libsql://… en TURSO_AUTH_TOKEN=…
//   Lokaal:  niets instellen → data/tuin.db
import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

function makeClient() {
  if (process.env.TURSO_DATABASE_URL) {
    return createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN, intMode: 'number' });
  }
  if (process.env.VERCEL) {
    throw new Error('TURSO_DATABASE_URL ontbreekt: stel de Turso-database in bij de Vercel-omgevingsvariabelen.');
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return createClient({ url: `file:${path.join(DATA_DIR, 'tuin.db')}`, intMode: 'number' });
}

export const client = makeClient();

// Geen ON DELETE CASCADE-afhankelijkheid: over HTTP zijn foreign keys niet gegarandeerd actief,
// daarom ruimt de app gekoppelde rijen zelf op.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS plants (
    id INTEGER PRIMARY KEY,
    nickname TEXT,
    scientific_name TEXT,
    common_name TEXT,
    genus TEXT,
    family TEXT,
    location TEXT,
    notes TEXT,
    photo TEXT,
    id_score REAL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS prune_windows (
    id INTEGER PRIMARY KEY,
    plant_id INTEGER NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
    from_month INTEGER NOT NULL CHECK (from_month BETWEEN 1 AND 12),
    to_month INTEGER NOT NULL CHECK (to_month BETWEEN 1 AND 12),
    label TEXT NOT NULL,
    tip TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS prune_log (
    id INTEGER PRIMARY KEY,
    plant_id INTEGER NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
    window_id INTEGER REFERENCES prune_windows(id) ON DELETE SET NULL,
    done_at TEXT NOT NULL,
    note TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_windows_plant ON prune_windows(plant_id)',
  'CREATE INDEX IF NOT EXISTS idx_log_plant ON prune_log(plant_id)',
  'CREATE INDEX IF NOT EXISTS idx_log_window ON prune_log(window_id, done_at)',
];

let readyPromise;
export function ready() {
  readyPromise ??= client.batch(SCHEMA, 'write').catch((e) => {
    readyPromise = undefined;
    throw e;
  });
  return readyPromise;
}

const toObjects = (rs) => rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
const stmt = (sql, args = []) => ({ sql, args: args.map((a) => (a === undefined ? null : a)) });

export async function all(sql, args) {
  await ready();
  return toObjects(await client.execute(stmt(sql, args)));
}

export async function get(sql, args) {
  return (await all(sql, args))[0];
}

export async function run(sql, args) {
  await ready();
  const r = await client.execute(stmt(sql, args));
  return { changes: r.rowsAffected, lastId: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
}

/** Meerdere schrijfopdrachten atomair (alles of niets). */
export async function batch(statements) {
  await ready();
  return client.batch(statements.map(([sql, args]) => stmt(sql, args)), 'write');
}

/** Interactieve transactie, voor wanneer een volgende stap het id van een vorige nodig heeft. */
export async function transaction(fn) {
  await ready();
  const tx = await client.transaction('write');
  try {
    const result = await fn({
      run: async (sql, args) => {
        const r = await tx.execute(stmt(sql, args));
        return { lastId: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
      },
      all: async (sql, args) => toObjects(await tx.execute(stmt(sql, args))),
    });
    await tx.commit();
    return result;
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  } finally {
    tx.close();
  }
}
