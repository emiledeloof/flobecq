import express from 'express';
import multer from 'multer';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchGuide, searchGuide } from './pruning-guide.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const PORT = Number(process.env.PORT || 3000);
const PLANTNET_KEY = process.env.PLANTNET_API_KEY || '';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ── Database ────────────────────────────────────────────────────────
const db = new DatabaseSync(path.join(DATA_DIR, 'tuin.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS plants (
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
  );
  CREATE TABLE IF NOT EXISTS prune_windows (
    id INTEGER PRIMARY KEY,
    plant_id INTEGER NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
    from_month INTEGER NOT NULL CHECK (from_month BETWEEN 1 AND 12),
    to_month INTEGER NOT NULL CHECK (to_month BETWEEN 1 AND 12),
    label TEXT NOT NULL,
    tip TEXT
  );
  CREATE TABLE IF NOT EXISTS prune_log (
    id INTEGER PRIMARY KEY,
    plant_id INTEGER NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
    window_id INTEGER REFERENCES prune_windows(id) ON DELETE SET NULL,
    done_at TEXT NOT NULL,
    note TEXT
  );
`);

const q = {
  plants: db.prepare('SELECT * FROM plants ORDER BY COALESCE(location, \'\'), COALESCE(nickname, common_name, scientific_name)'),
  plant: db.prepare('SELECT * FROM plants WHERE id = ?'),
  windowsAll: db.prepare('SELECT * FROM prune_windows ORDER BY from_month'),
  windowsFor: db.prepare('SELECT * FROM prune_windows WHERE plant_id = ? ORDER BY from_month'),
  logFor: db.prepare(`SELECT l.*, w.label AS window_label FROM prune_log l
                      LEFT JOIN prune_windows w ON w.id = l.window_id
                      WHERE l.plant_id = ? ORDER BY l.done_at DESC, l.id DESC`),
  lastDone: db.prepare('SELECT MAX(done_at) AS d FROM prune_log WHERE window_id = ? AND done_at >= ?'),
  insertPlant: db.prepare(`INSERT INTO plants (nickname, scientific_name, common_name, genus, family, location, notes, photo, id_score)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  insertWindow: db.prepare('INSERT INTO prune_windows (plant_id, from_month, to_month, label, tip) VALUES (?, ?, ?, ?, ?)'),
  updateWindow: db.prepare('UPDATE prune_windows SET from_month = ?, to_month = ?, label = ?, tip = ? WHERE id = ? AND plant_id = ?'),
  deleteWindow: db.prepare('DELETE FROM prune_windows WHERE id = ? AND plant_id = ?'),
  insertLog: db.prepare('INSERT INTO prune_log (plant_id, window_id, done_at, note) VALUES (?, ?, ?, ?)'),
  deleteLog: db.prepare('DELETE FROM prune_log WHERE id = ?'),
  locations: db.prepare("SELECT DISTINCT location FROM plants WHERE location IS NOT NULL AND location <> '' ORDER BY location"),
};

function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const month = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 12) throw httpError(400, 'Ongeldige maand');
  return n;
};
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function validWindows(list) {
  if (!Array.isArray(list)) throw httpError(400, 'windows moet een lijst zijn');
  return list.map((w) => ({
    id: w.id ? Number(w.id) : null,
    from: month(w.from ?? w.from_month),
    to: month(w.to ?? w.to_month),
    label: clean(w.label) || 'Snoeien',
    tip: clean(w.tip),
  }));
}

// ── Snoeikalender-logica ────────────────────────────────────────────
const inWindow = (w, m) => (w.from_month <= w.to_month ? m >= w.from_month && m <= w.to_month : m >= w.from_month || m <= w.to_month);
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function tasksFor(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const next = (m % 12) + 1;
  const plants = new Map(q.plants.all().map((p) => [p.id, p]));
  const now = [];
  const soon = [];
  const done = [];
  for (const w of q.windowsAll.all()) {
    const plant = plants.get(w.plant_id);
    if (!plant) continue;
    const item = { window: w, plant };
    if (inWindow(w, m)) {
      // Begin van de huidige periode (bij nov–feb in januari: november vorig jaar).
      const startYear = w.from_month > w.to_month && m <= w.to_month ? y - 1 : y;
      const start = `${startYear}-${pad(w.from_month)}-01`;
      const last = q.lastDone.get(w.id, start).d;
      if (last) done.push({ ...item, done_at: last });
      else now.push({ ...item, last_chance: m === w.to_month });
    } else if (inWindow(w, next)) {
      soon.push(item);
    }
  }
  now.sort((a, b) => b.last_chance - a.last_chance);
  return { date: dateStr, month: m, now, soon, done };
}

// ── Pl@ntNet ────────────────────────────────────────────────────────
async function identify(buffer, mimetype) {
  const form = new FormData();
  form.append('organs', 'auto');
  form.append('images', new Blob([buffer], { type: mimetype }), 'foto.jpg');
  const url = new URL('https://my-api.plantnet.org/v2/identify/all');
  url.search = new URLSearchParams({
    'api-key': PLANTNET_KEY,
    lang: 'nl',
    'include-related-images': 'true',
    'nb-results': '6',
  }).toString();

  const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
  if (res.status === 404) return { results: [], message: 'Pl@ntNet herkende geen plant op deze foto.' };
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const msg = res.status === 401 || res.status === 403 ? 'Pl@ntNet-sleutel ongeldig of niet toegelaten.' : res.status === 429 ? 'Dagelijkse Pl@ntNet-limiet bereikt.' : `Pl@ntNet-fout ${res.status}`;
    console.warn('Pl@ntNet', res.status, body.slice(0, 300));
    throw httpError(502, msg);
  }
  const data = await res.json();
  return {
    remaining: data.remainingIdentificationRequests ?? null,
    results: (data.results || []).map((r) => {
      const s = r.species || {};
      const scientific = s.scientificNameWithoutAuthor;
      const genus = s.genus?.scientificNameWithoutAuthor;
      const guide = matchGuide(scientific, genus);
      return {
        score: r.score,
        scientific_name: scientific,
        genus,
        family: s.family?.scientificNameWithoutAuthor,
        common_names: s.commonNames || [],
        image: r.images?.[0]?.url?.m || r.images?.[0]?.url?.s || null,
        guide,
      };
    }),
  };
}

// ── App ─────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(EXT[file.mimetype] ? null : httpError(400, 'Alleen foto’s (jpg, png, webp, heic)'), !!EXT[file.mimetype]),
});
function savePhoto(file) {
  const name = randomUUID() + EXT[file.mimetype];
  fs.writeFileSync(path.join(UPLOAD_DIR, name), file.buffer);
  return name;
}
function removePhoto(name) {
  if (name && /^[\w-]+\.\w+$/.test(name)) fs.rm(path.join(UPLOAD_DIR, name), { force: true }, () => {});
}

app.get('/api/config', (_req, res) => res.json({ plantnet: !!PLANTNET_KEY }));

app.post('/api/identify', upload.single('photo'), async (req, res) => {
  if (!req.file) throw httpError(400, 'Geen foto ontvangen');
  const photo = savePhoto(req.file);
  if (!PLANTNET_KEY) return res.json({ photo, results: [], message: 'Geen Pl@ntNet-sleutel ingesteld: vul de naam zelf in.' });
  try {
    res.json({ photo, ...(await identify(req.file.buffer, req.file.mimetype)) });
  } catch (e) {
    res.json({ photo, results: [], message: e.status === 502 ? e.message : 'Pl@ntNet is niet bereikbaar.' });
  }
});

app.get('/api/guide', (req, res) => res.json(searchGuide(req.query.q)));
app.get('/api/guide/match', (req, res) => res.json(matchGuide(req.query.name, req.query.genus)));

app.get('/api/locations', (_req, res) => res.json(q.locations.all().map((r) => r.location)));

app.get('/api/plants', (_req, res) => {
  const byPlant = Map.groupBy(q.windowsAll.all(), (w) => w.plant_id);
  res.json(q.plants.all().map((p) => ({ ...p, windows: byPlant.get(p.id) || [] })));
});

app.get('/api/plants/:id', (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  res.json({ ...plant, windows: q.windowsFor.all(plant.id), log: q.logFor.all(plant.id) });
});

app.post('/api/plants', (req, res) => {
  const b = req.body || {};
  if (!clean(b.scientific_name) && !clean(b.common_name) && !clean(b.nickname)) throw httpError(400, 'Geef minstens een naam op');
  if (b.photo && !/^[\w-]+\.\w+$/.test(b.photo)) throw httpError(400, 'Ongeldige foto');
  const windows = b.windows ? validWindows(b.windows) : (matchGuide(b.scientific_name, b.genus)?.windows || []);
  const id = tx(() => {
    const { lastInsertRowid } = q.insertPlant.run(
      clean(b.nickname), clean(b.scientific_name), clean(b.common_name), clean(b.genus), clean(b.family),
      clean(b.location), clean(b.notes), b.photo || null, Number.isFinite(b.id_score) ? b.id_score : null,
    );
    for (const w of windows) q.insertWindow.run(lastInsertRowid, w.from, w.to, w.label, w.tip ?? null);
    return Number(lastInsertRowid);
  });
  res.status(201).json({ id });
});

const EDITABLE = ['nickname', 'scientific_name', 'common_name', 'genus', 'family', 'location', 'notes'];
app.patch('/api/plants/:id', (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  const fields = EDITABLE.filter((f) => f in (req.body || {}));
  if (fields.length) {
    db.prepare(`UPDATE plants SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`)
      .run(...fields.map((f) => clean(req.body[f])), plant.id);
  }
  res.json({ ok: true });
});

app.post('/api/plants/:id/photo', upload.single('photo'), (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  if (!req.file) throw httpError(400, 'Geen foto ontvangen');
  const photo = savePhoto(req.file);
  db.prepare('UPDATE plants SET photo = ? WHERE id = ?').run(photo, plant.id);
  removePhoto(plant.photo);
  res.json({ photo });
});

app.delete('/api/plants/:id', (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  db.prepare('DELETE FROM plants WHERE id = ?').run(plant.id);
  removePhoto(plant.photo);
  res.json({ ok: true });
});

// Vervang het snoeischema; bestaande vensters (met id) worden bijgewerkt zodat de logboekkoppeling blijft.
app.put('/api/plants/:id/windows', (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  const windows = validWindows(req.body?.windows);
  tx(() => {
    const keep = new Set(windows.filter((w) => w.id).map((w) => w.id));
    for (const old of q.windowsFor.all(plant.id)) if (!keep.has(old.id)) q.deleteWindow.run(old.id, plant.id);
    for (const w of windows) {
      if (w.id) q.updateWindow.run(w.from, w.to, w.label, w.tip, w.id, plant.id);
      else q.insertWindow.run(plant.id, w.from, w.to, w.label, w.tip);
    }
  });
  res.json(q.windowsFor.all(plant.id));
});

app.post('/api/plants/:id/log', (req, res) => {
  const plant = q.plant.get(req.params.id);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.done_at) ? req.body.done_at : today();
  const windowId = req.body?.window_id ? Number(req.body.window_id) : null;
  const { lastInsertRowid } = q.insertLog.run(plant.id, windowId, date, clean(req.body?.note));
  res.status(201).json({ id: Number(lastInsertRowid) });
});

app.delete('/api/log/:id', (req, res) => {
  q.deleteLog.run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/tasks', (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : today();
  res.json(tasksFor(date));
});

// Planning voor de komende maanden (standaard 12), vanaf de huidige maand.
app.get('/api/calendar', (req, res) => {
  const count = Math.min(24, Math.max(1, Number(req.query.months) || 12));
  let [y, m] = today().split('-').map(Number);
  const months = [];
  for (let i = 0; i < count; i++) {
    const { now, done } = tasksFor(`${y}-${pad(m)}-01`);
    months.push({ year: y, month: m, now, done });
    if (++m > 12) { m = 1; y++; }
  }
  res.json(months);
});

app.use('/api', (_req, _res) => {
  throw httpError(404, 'Onbekende API-route');
});

app.use((err, _req, res, _next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Er ging iets mis op de server' : err.message });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🌿 Tuincatalogus draait op http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`   Op je gsm (zelfde wifi): http://${a.address}:${PORT}`);
    }
  }
  if (!PLANTNET_KEY) console.log('   ⚠ Geen PLANTNET_API_KEY ingesteld: fotoherkenning staat uit (zie README).');
  console.log('');
});
