// De Express-app (alle API-routes). Wordt gebruikt door server.js (lokaal) en api/index.js (Vercel).
import express from 'express';
import multer from 'multer';
import { all, get, run, batch, transaction } from './db.js';
import { Readable } from 'node:stream';
import { savePhoto, removePhoto, readBlobPhoto, isPhotoRef, useBlob, EXT } from './storage.js';
import { authEnabled, isLoggedIn, checkPassword, setSession, clearSession, requireLogin } from './auth.js';
import { matchGuide, searchGuide } from './pruning-guide.js';
import { PLANTNET_KEY, UPLOAD_DIR, today } from './config.js';

// ── Hulpjes ─────────────────────────────────────────────────────────
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const pad = (n) => String(n).padStart(2, '0');
const month = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 12) throw httpError(400, 'Ongeldige maand');
  return n;
};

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

const PLANTS_SQL = "SELECT * FROM plants ORDER BY COALESCE(location, ''), COALESCE(nickname, common_name, scientific_name)";
const getPlant = async (id) => {
  const plant = await get('SELECT * FROM plants WHERE id = ?', [Number(id)]);
  if (!plant) throw httpError(404, 'Plant niet gevonden');
  return plant;
};

// ── Snoeikalender-logica ────────────────────────────────────────────
// Alles in één keer ophalen en in het geheugen rekenen: weinig databank-rondes (belangrijk online).
async function loadSchedule() {
  const [plants, windows, logs] = await Promise.all([
    all(PLANTS_SQL),
    all('SELECT * FROM prune_windows ORDER BY from_month'),
    all('SELECT window_id, done_at FROM prune_log WHERE window_id IS NOT NULL'),
  ]);
  return { plants: new Map(plants.map((p) => [p.id, p])), windows, logs: Map.groupBy(logs, (l) => l.window_id) };
}

const inWindow = (w, m) => (w.from_month <= w.to_month ? m >= w.from_month && m <= w.to_month : m >= w.from_month || m <= w.to_month);

function tasksFor(data, y, m) {
  const next = (m % 12) + 1;
  const now = [];
  const soon = [];
  const done = [];
  for (const w of data.windows) {
    const plant = data.plants.get(w.plant_id);
    if (!plant) continue;
    const item = { window: w, plant };
    if (inWindow(w, m)) {
      // Begin van de huidige periode (bij nov–feb in januari: november vorig jaar).
      const startYear = w.from_month > w.to_month && m <= w.to_month ? y - 1 : y;
      const start = `${startYear}-${pad(w.from_month)}-01`;
      const last = (data.logs.get(w.id) || []).map((l) => l.done_at).filter((d) => d >= start).sort().at(-1);
      if (last) done.push({ ...item, done_at: last });
      else now.push({ ...item, last_chance: m === w.to_month });
    } else if (inWindow(w, next)) {
      soon.push(item);
    }
  }
  now.sort((a, b) => b.last_chance - a.last_chance);
  return { month: m, now, soon, done };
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

  const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(25000) });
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
      return {
        score: r.score,
        scientific_name: scientific,
        genus,
        family: s.family?.scientificNameWithoutAuthor,
        common_names: s.commonNames || [],
        image: r.images?.[0]?.url?.m || r.images?.[0]?.url?.s || null,
        guide: matchGuide(scientific, genus),
      };
    }),
  };
}

// ── App ─────────────────────────────────────────────────────────────
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json());

// Vercel aanvaardt maximaal ±4,5 MB per verzoek; de browser verkleint foto's vooraf tot ruim daaronder.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(EXT[file.mimetype] ? null : httpError(400, 'Alleen foto’s (jpg, png, webp, heic)'), !!EXT[file.mimetype]),
});

// Publiek: status en aanmelden.
app.get('/api/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ plantnet: !!PLANTNET_KEY, auth: authEnabled, loggedIn: isLoggedIn(req) });
});

app.post('/api/login', async (req, res) => {
  if (!authEnabled) return res.json({ ok: true });
  if (!checkPassword(req.body?.password)) {
    await new Promise((r) => setTimeout(r, 800)); // vertraagt gokken
    throw httpError(401, 'Verkeerd wachtwoord');
  }
  setSession(req, res);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  clearSession(req, res);
  res.json({ ok: true });
});

// Vanaf hier enkel voor aangemelde gebruikers.
app.use('/api', requireLogin, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// Foto's: enkel voor aangemelde gebruikers. Bestandsnamen veranderen nooit (nieuwe foto = nieuwe naam),
// dus de browser mag ze een jaar bewaren; "private" = niet in gedeelde caches/CDN.
const PHOTO_CACHE = 'private, max-age=31536000, immutable';
if (useBlob) {
  app.get('/uploads/:name', requireLogin, async (req, res) => {
    const photo = await readBlobPhoto(req.params.name, req.headers['if-none-match']);
    if (!photo) throw httpError(404, 'Foto niet gevonden');
    res.set({ 'Cache-Control': PHOTO_CACHE, ETag: photo.etag });
    if (photo.status === 304) return res.status(304).end();
    res.set({ 'Content-Type': photo.contentType, 'Content-Length': String(photo.size) });
    Readable.fromWeb(photo.stream).pipe(res);
  });
} else {
  app.use('/uploads', requireLogin, express.static(UPLOAD_DIR, { setHeaders: (res) => res.set('Cache-Control', PHOTO_CACHE) }));
}

app.post('/api/identify', upload.single('photo'), async (req, res) => {
  if (!req.file) throw httpError(400, 'Geen foto ontvangen');
  // Opslaan en herkennen tegelijk: scheelt wachttijd.
  const [photo, result] = await Promise.all([
    savePhoto(req.file.buffer, req.file.mimetype),
    PLANTNET_KEY
      ? identify(req.file.buffer, req.file.mimetype).catch((e) => ({ results: [], message: e.status === 502 ? e.message : 'Pl@ntNet is niet bereikbaar.' }))
      : { results: [], message: 'Geen Pl@ntNet-sleutel ingesteld: vul de naam zelf in.' },
  ]);
  res.json({ photo, ...result });
});

app.get('/api/guide', (req, res) => res.json(searchGuide(req.query.q)));
app.get('/api/guide/match', (req, res) => res.json(matchGuide(req.query.name, req.query.genus)));

app.get('/api/locations', async (_req, res) => {
  const rows = await all("SELECT DISTINCT location FROM plants WHERE location IS NOT NULL AND location <> '' ORDER BY location");
  res.json(rows.map((r) => r.location));
});

app.get('/api/plants', async (_req, res) => {
  const [plants, windows] = await Promise.all([all(PLANTS_SQL), all('SELECT * FROM prune_windows ORDER BY from_month')]);
  const byPlant = Map.groupBy(windows, (w) => w.plant_id);
  res.json(plants.map((p) => ({ ...p, windows: byPlant.get(p.id) || [] })));
});

app.get('/api/plants/:id', async (req, res) => {
  const plant = await getPlant(req.params.id);
  const [windows, log] = await Promise.all([
    all('SELECT * FROM prune_windows WHERE plant_id = ? ORDER BY from_month', [plant.id]),
    all(`SELECT l.*, w.label AS window_label FROM prune_log l
         LEFT JOIN prune_windows w ON w.id = l.window_id
         WHERE l.plant_id = ? ORDER BY l.done_at DESC, l.id DESC`, [plant.id]),
  ]);
  res.json({ ...plant, windows, log });
});

app.post('/api/plants', async (req, res) => {
  const b = req.body || {};
  if (!clean(b.scientific_name) && !clean(b.common_name) && !clean(b.nickname)) throw httpError(400, 'Geef minstens een naam op');
  if (b.photo && !isPhotoRef(b.photo)) throw httpError(400, 'Ongeldige foto');
  const windows = b.windows ? validWindows(b.windows) : (matchGuide(b.scientific_name, b.genus)?.windows || []);
  const id = await transaction(async (tx) => {
    const { lastId } = await tx.run(
      `INSERT INTO plants (nickname, scientific_name, common_name, genus, family, location, notes, photo, id_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [clean(b.nickname), clean(b.scientific_name), clean(b.common_name), clean(b.genus), clean(b.family),
        clean(b.location), clean(b.notes), b.photo || null, Number.isFinite(b.id_score) ? b.id_score : null],
    );
    for (const w of windows) {
      await tx.run('INSERT INTO prune_windows (plant_id, from_month, to_month, label, tip) VALUES (?, ?, ?, ?, ?)', [lastId, w.from, w.to, w.label, w.tip ?? null]);
    }
    return lastId;
  });
  res.status(201).json({ id });
});

const EDITABLE = ['nickname', 'scientific_name', 'common_name', 'genus', 'family', 'location', 'notes'];
app.patch('/api/plants/:id', async (req, res) => {
  const plant = await getPlant(req.params.id);
  const fields = EDITABLE.filter((f) => f in (req.body || {}));
  if (fields.length) {
    await run(`UPDATE plants SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [...fields.map((f) => clean(req.body[f])), plant.id]);
  }
  res.json({ ok: true });
});

app.post('/api/plants/:id/photo', upload.single('photo'), async (req, res) => {
  const plant = await getPlant(req.params.id);
  if (!req.file) throw httpError(400, 'Geen foto ontvangen');
  const photo = await savePhoto(req.file.buffer, req.file.mimetype);
  await run('UPDATE plants SET photo = ? WHERE id = ?', [photo, plant.id]);
  await removePhoto(plant.photo);
  res.json({ photo });
});

app.delete('/api/plants/:id', async (req, res) => {
  const plant = await getPlant(req.params.id);
  await batch([
    ['DELETE FROM prune_log WHERE plant_id = ?', [plant.id]],
    ['DELETE FROM prune_windows WHERE plant_id = ?', [plant.id]],
    ['DELETE FROM plants WHERE id = ?', [plant.id]],
  ]);
  await removePhoto(plant.photo);
  res.json({ ok: true });
});

// Vervang het snoeischema; bestaande vensters (met id) worden bijgewerkt zodat de logboekkoppeling blijft.
app.put('/api/plants/:id/windows', async (req, res) => {
  const plant = await getPlant(req.params.id);
  const windows = validWindows(req.body?.windows);
  const existing = await all('SELECT id FROM prune_windows WHERE plant_id = ?', [plant.id]);
  const keep = new Set(windows.filter((w) => w.id).map((w) => w.id));
  const statements = [];
  for (const { id } of existing) {
    if (keep.has(id)) continue;
    statements.push(['UPDATE prune_log SET window_id = NULL WHERE window_id = ?', [id]]);
    statements.push(['DELETE FROM prune_windows WHERE id = ? AND plant_id = ?', [id, plant.id]]);
  }
  for (const w of windows) {
    statements.push(w.id
      ? ['UPDATE prune_windows SET from_month = ?, to_month = ?, label = ?, tip = ? WHERE id = ? AND plant_id = ?', [w.from, w.to, w.label, w.tip, w.id, plant.id]]
      : ['INSERT INTO prune_windows (plant_id, from_month, to_month, label, tip) VALUES (?, ?, ?, ?, ?)', [plant.id, w.from, w.to, w.label, w.tip]]);
  }
  if (statements.length) await batch(statements);
  res.json(await all('SELECT * FROM prune_windows WHERE plant_id = ? ORDER BY from_month', [plant.id]));
});

app.post('/api/plants/:id/log', async (req, res) => {
  const plant = await getPlant(req.params.id);
  const date = isDate(req.body?.done_at) ? req.body.done_at : today();
  const windowId = req.body?.window_id ? Number(req.body.window_id) : null;
  const { lastId } = await run('INSERT INTO prune_log (plant_id, window_id, done_at, note) VALUES (?, ?, ?, ?)', [plant.id, windowId, date, clean(req.body?.note)]);
  res.status(201).json({ id: lastId });
});

app.delete('/api/log/:id', async (req, res) => {
  await run('DELETE FROM prune_log WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// Taken voor één datum (de browser stuurt zijn eigen datum mee).
app.get('/api/tasks', async (req, res) => {
  const date = isDate(req.query.date) ? req.query.date : today();
  const [y, m] = date.split('-').map(Number);
  res.json({ date, ...tasksFor(await loadSchedule(), y, m) });
});

// Planning voor de komende maanden (standaard 12), vanaf ?from=YYYY-MM of de huidige maand.
app.get('/api/calendar', async (req, res) => {
  const count = Math.min(24, Math.max(1, Number(req.query.months) || 12));
  const from = /^\d{4}-\d{2}$/.test(req.query.from) ? req.query.from : today().slice(0, 7);
  let [y, m] = from.split('-').map(Number);
  if (m < 1 || m > 12) throw httpError(400, 'Ongeldige maand');
  const data = await loadSchedule();
  const months = [];
  for (let i = 0; i < count; i++) {
    const { now, done } = tasksFor(data, y, m);
    months.push({ year: y, month: m, now, done });
    if (++m > 12) { m = 1; y++; }
  }
  res.json(months);
});

app.use('/api', () => {
  throw httpError(404, 'Onbekende API-route');
});

app.use((err, _req, res, _next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  const message = status === 413 ? 'Foto te groot (max. 4 MB)' : status >= 500 && !err.expose ? 'Er ging iets mis op de server' : err.message;
  res.status(status).json({ error: message });
});

export default app;
