// ── Hulpjes ─────────────────────────────────────────────────────────
const app = document.getElementById('app');
const $ = (sel, el = app) => el.querySelector(sel);
const $$ = (sel, el = app) => [...el.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const M1 = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const DAYS = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const nice = (s) => { const d = parseIso(s); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const short = (s) => { const d = parseIso(s); return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`; };

const wFrom = (w) => w.from_month ?? w.from;
const wTo = (w) => w.to_month ?? w.to;
const inWin = (w, m) => (wFrom(w) <= wTo(w) ? m >= wFrom(w) && m <= wTo(w) : m >= wFrom(w) || m <= wTo(w));
const period = (w) => (wFrom(w) === wTo(w) ? MONTHS[wFrom(w) - 1] : `${MONTHS[wFrom(w) - 1]} – ${MONTHS[wTo(w) - 1]}`);

const displayName = (p) => p.nickname || p.common_name || p.scientific_name || 'Naamloze plant';
const subName = (p) => [p.nickname && p.common_name, p.scientific_name].filter(Boolean);
// Online staat er een volledige Blob-URL in de databank, lokaal enkel een bestandsnaam.
const photoUrl = (p) => (!p.photo ? null : /^https:\/\//.test(p.photo) ? p.photo : `/uploads/${encodeURIComponent(p.photo)}`);

function thumb(p, cls) {
  const url = photoUrl(p);
  return url ? `<img class="${cls}" src="${url}" alt="" loading="lazy">` : `<div class="${cls}" aria-hidden="true">🌱</div>`;
}

function monthBar(windows, current) {
  return `<div class="months" aria-hidden="true">${M1.map((l, i) => {
    const m = i + 1;
    const on = windows.some((w) => inWin(w, m));
    return `<span class="${on ? 'on' : ''} ${m === current ? 'now' : ''}">${l}</span>`;
  }).join('')}</div>`;
}

async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.body = JSON.stringify(opts.json);
    init.headers = { 'Content-Type': 'application/json' };
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Fout ${res.status}`), { status: res.status });
  return data;
}

let toastTimer;
function toast(msg, action) {
  const el = document.getElementById('toast');
  el.innerHTML = esc(msg) + (action ? ` <button type="button">${esc(action.label)}</button>` : '');
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.run(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 6000 : 3000);
}

function fail(e) {
  if (e.status === 401 && config?.auth) return viewLogin();
  console.error(e);
  toast(e.message || 'Er ging iets mis');
}

// Foto schermvullend bekijken (op gsm kan je knijpen om in te zoomen); tik of Esc om te sluiten.
function lightbox(src, alt = '') {
  const dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  dlg.innerHTML = `<img src="${esc(src)}" alt="${esc(alt)}"><button type="button" class="lb-close" aria-label="Sluiten">✕</button>`;
  dlg.onclick = () => dlg.close();
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
}

// Verklein foto's vóór upload (sneller op mobiel en ruim genoeg voor Pl@ntNet).
async function shrink(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    return checkSize(blob || file);
  } catch {
    return checkSize(file);
  }
}

// De server (Vercel) aanvaardt max. ±4,5 MB per verzoek.
const MAX_UPLOAD = 4 * 1024 * 1024;
function checkSize(blob) {
  if (blob.size > MAX_UPLOAD) throw new Error('Deze foto is te groot en kon niet verkleind worden. Kies een andere foto of maak er een screenshot van.');
  return blob;
}

function photoForm(blob) {
  const fd = new FormData();
  fd.append('photo', blob, 'foto.jpg');
  return fd;
}

// Zoekveld in de ingebouwde snoeigids.
function guidePicker(container, onPick, initial = '') {
  container.innerHTML = `
    <label>Zoek in de snoeigids<input type="search" placeholder="bv. hortensia, Malus, haagbeuk…" value="${esc(initial)}"></label>
    <div class="suggest card" hidden></div>`;
  const input = $('input', container);
  const list = $('.suggest', container);
  let seq = 0;
  async function search() {
    const my = ++seq;
    const term = input.value.trim();
    if (!term) { list.hidden = true; return; }
    const items = await api(`/api/guide?q=${encodeURIComponent(term)}`);
    if (my !== seq) return;
    list.hidden = false;
    list.innerHTML = items.length
      ? items.slice(0, 30).map((e, i) => `<button type="button" data-i="${i}"><span><b>${esc(e.naam)}</b> <span class="sci">${esc(e.key)}</span></span></button>`).join('')
      : '<div class="pad muted small">Niets gevonden in de gids.</div>';
    $$('button', list).forEach((b) => (b.onclick = () => { list.hidden = true; onPick(items[b.dataset.i]); }));
  }
  input.oninput = () => search().catch(fail);
  return input;
}

// ── Router ──────────────────────────────────────────────────────────
const routes = [
  [/^#?\/?$/, viewTodo, 'todo'],
  [/^#\/kalender(?:\/(planten))?$/, viewCalendar, 'cal'],
  [/^#\/planten$/, viewPlants, 'plants'],
  [/^#\/nieuw$/, viewNew, 'new'],
  [/^#\/plant\/(\d+)$/, viewPlant, 'plants'],
];

// ── Aanmelden ───────────────────────────────────────────────────────
let config = null;

function viewLogin() {
  document.body.classList.add('locked');
  app.innerHTML = `
    <form class="card pad stack login" autocomplete="on">
      <div style="text-align:center"><img src="icon.svg" alt="" width="56" height="56" style="margin:0 auto 8px;border-radius:12px"><h1>Tuin Flobecq</h1>
        <p class="muted" style="margin:4px 0 0">Geef het gezinswachtwoord in.</p></div>
      <input type="text" name="username" value="tuin" autocomplete="username" hidden>
      <label>Wachtwoord<input type="password" name="password" autocomplete="current-password" required autofocus></label>
      <p class="small" style="color:var(--red);margin:0" hidden id="loginerr"></p>
      <button class="btn-primary btn-big" type="submit">Aanmelden</button>
    </form>`;
  const form = $('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      await api('/api/login', { method: 'POST', json: { password: form.password.value } });
      config.loggedIn = true;
      document.body.classList.remove('locked');
      showLogout();
      route();
    } catch (err) {
      btn.disabled = false;
      const msg = $('#loginerr');
      msg.textContent = err.message;
      msg.hidden = false;
      form.password.select();
    }
  };
}

function showLogout() {
  const bar = document.querySelector('.topbar');
  if (!config.auth || bar.querySelector('.logout')) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn-ghost logout small';
  b.textContent = 'Afmelden';
  b.onclick = async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    config.loggedIn = false;
    b.remove();
    viewLogin();
  };
  bar.append(b);
}

async function route() {
  if (!config) config = await api('/api/config').catch(() => ({ auth: false, loggedIn: true, plantnet: false }));
  if (config.auth && !config.loggedIn) return viewLogin();
  if (config.auth) showLogout();
  const hash = location.hash || '#/';
  const [re, view, tab] = routes.find(([r]) => r.test(hash)) || routes[0];
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  app.innerHTML = '<div class="pad"><div class="spinner"></div></div>';
  window.scrollTo(0, 0);
  try {
    await view(...(hash.match(re) || []).slice(1));
  } catch (e) {
    if (e.status === 401 && config.auth) return viewLogin();
    app.innerHTML = `<div class="empty"><div class="big">🥀</div><p>${esc(e.message)}</p><a class="btn" href="#/">Terug</a></div>`;
  }
}
window.addEventListener('hashchange', route);

// ── Te doen (deze maand) ────────────────────────────────────────────
async function viewTodo() {
  const date = iso(new Date());
  const [data, plants] = await Promise.all([api(`/api/tasks?date=${date}`), api('/api/plants')]);
  const m = data.month;
  const nextName = MONTHS[m % 12];

  let body;
  if (!plants.length) {
    body = `<div class="empty card"><div class="big">🌿</div>
      <p>Nog geen planten in de catalogus.<br>Maak een foto van een plant om te beginnen.</p>
      <a class="btn btn-primary" href="#/nieuw">📷 Eerste plant toevoegen</a></div>`;
  } else {
    const urgent = data.now.filter((t) => t.last_chance).length;
    body = `
      <div class="summary card">
        <div><b>${data.now.length}</b><span class="muted small">te doen</span></div>
        ${urgent ? `<div><b style="color:var(--amber)">${urgent}</b><span class="muted small">laatste kans</span></div>` : ''}
        <div><b>${data.done.length}</b><span class="muted small">al gedaan</span></div>
        <div><b>${data.soon.length}</b><span class="muted small">vanaf ${nextName}</span></div>
      </div>

      <h2>Nu snoeien <span class="count">${data.now.length}</span></h2>
      ${data.now.length ? byLocation(data.now, (t) => taskCard(t, m))
        : `<div class="empty card"><div class="big">☕</div><p>Niets te snoeien in ${MONTHS[m - 1]}. Geniet van de tuin!</p></div>`}

      ${data.soon.length ? `
        <h2>Binnenkort, vanaf ${nextName} <span class="count">${data.soon.length}</span></h2>
        ${data.soon.map((t) => taskCard(t, m, 'soon')).join('')}` : ''}

      ${data.done.length ? `
        <h2>Al gedaan deze periode <span class="count">${data.done.length}</span></h2>
        ${data.done.map((t) => taskCard(t, m, 'done')).join('')}` : ''}

      <a class="btn btn-big" href="#/kalender" style="margin-top:28px">📅 Bekijk de planning voor de komende maanden</a>`;
  }

  app.innerHTML = `
    <h1>Te doen in ${MONTHS[m - 1]}</h1>
    <p class="muted" style="margin:4px 0 0">${esc(nice(date))} · snoeiwerk dat nu kan, per plek in de tuin.</p>
    ${body}`;
  bindDone(viewTodo);
}

function byLocation(tasks, render) {
  const groups = Map.groupBy(tasks, (t) => t.plant.location || 'Zonder plek');
  return [...groups].sort(([a], [b]) => a.localeCompare(b, 'nl'))
    .map(([loc, items]) => `<h3>📍 ${esc(loc)}</h3>${items.map(render).join('')}`).join('');
}

function bindDone(rerender) {
  $$('[data-done]').forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try {
      const { id } = await api(`/api/plants/${b.dataset.plant}/log`, { method: 'POST', json: { window_id: Number(b.dataset.done), done_at: iso(new Date()) } });
      toast('Genoteerd ✓', { label: 'Ongedaan maken', run: () => api(`/api/log/${id}`, { method: 'DELETE' }).then(rerender).catch(fail) });
      await rerender();
    } catch (e) { b.disabled = false; fail(e); }
  }));
}

// kind: 'now' (met Gedaan-knop) · 'plan' (toekomstige maand) · 'soon' · 'done'
function taskCard(t, m, kind = 'now') {
  const p = t.plant;
  const w = t.window;
  const sub = subName(p)[0];
  const starts = (kind === 'now' || kind === 'plan') && wFrom(w) === m && wFrom(w) !== wTo(w);
  const action = kind === 'now'
    ? `<button type="button" class="btn-done" data-done="${w.id}" data-plant="${p.id}">✓ Gedaan</button>`
    : kind === 'done' ? `<span class="badge ok">✓ ${esc(short(t.done_at))}</span>` : '';
  return `
    <article class="task card ${t.last_chance && kind === 'now' ? 'urgent' : ''} ${kind === 'done' ? 'done' : ''}">
      <a href="#/plant/${p.id}">${thumb(p, 'thumb')}</a>
      <div>
        <a class="name" href="#/plant/${p.id}">${esc(displayName(p))}</a>
        ${sub ? `<div class="small sci">${esc(sub)}</div>` : ''}
        <div class="small"><span class="what">${esc(w.label)}</span> · <span class="muted">${esc(period(w))}</span>
          ${starts ? ' <span class="badge start">begint</span>' : ''}
          ${t.last_chance ? ` <span class="badge">${kind === 'now' ? 'laatste kans' : 'laatste maand'}</span>` : ''}
          ${(kind === 'soon' || kind === 'done') && p.location ? ` · <span class="muted">📍 ${esc(p.location)}</span>` : ''}</div>
      </div>
      ${action}
      ${w.tip && kind !== 'done' ? `<details><summary>Hoe snoeien?</summary><p style="margin:6px 0 0">${esc(w.tip)}</p>${monthBar([w], m)}</details>` : ''}
    </article>`;
}

// ── Kalender ────────────────────────────────────────────────────────
async function viewCalendar(view) {
  const calMode = view === 'planten' ? 'plants' : 'months';
  const [months, plants] = await Promise.all([api(`/api/calendar?months=12&from=${iso(new Date()).slice(0, 7)}`), api('/api/plants')]);
  const cur = months[0];
  const key = (x) => `${x.year}-${pad(x.month)}`;
  const mon3 = (x) => MONTHS[x.month - 1].slice(0, 3);

  const seg = `<div class="seg" role="tablist">
    <button type="button" data-mode="months" class="${calMode === 'months' ? 'on' : ''}">Per maand</button>
    <button type="button" data-mode="plants" class="${calMode === 'plants' ? 'on' : ''}">Per plant</button></div>`;

  let body;
  if (!plants.some((p) => p.windows.length)) {
    body = `<div class="empty card" style="margin-top:16px"><div class="big">📅</div>
      <p>Nog geen planten met een snoeischema.</p><a class="btn btn-primary" href="#/nieuw">📷 Plant toevoegen</a></div>`;
  } else if (calMode === 'months') {
    body = `
      <div class="strip">${months.map((x, i) => {
        const n = x.now.length;
        const showYear = i === 0 || x.month === 1;
        return `<a href="#m-${key(x)}" data-jump="m-${key(x)}" class="${i === 0 ? 'cur' : ''} ${n ? '' : 'zero'}">
          ${mon3(x)}${showYear ? `<span class="yr"> '${String(x.year).slice(2)}</span>` : ''}<b>${n}</b></a>`;
      }).join('')}</div>
      <p class="small muted" style="margin:0">Aantal snoeibeurten die nog open staan per maand. Tik om te springen.</p>
      ${months.map((x, i) => `
        <section class="month ${i === 0 ? 'cur' : ''}" id="m-${key(x)}">
          <h2>${MONTHS[x.month - 1][0].toUpperCase() + MONTHS[x.month - 1].slice(1)} <span class="yr">${x.year}</span>
            <span class="count">${x.now.length}</span>${i === 0 ? ' <span class="badge start">nu</span>' : ''}</h2>
          ${x.now.length ? byLocation(x.now, (t) => taskCard(t, x.month, i === 0 ? 'now' : 'plan'))
            : `<p class="muted">${x.done.length ? 'Alles voor deze maand is al gedaan. 👍' : 'Niets te snoeien.'}</p>`}
          ${x.done.length ? `<details class="small" style="margin-top:8px"><summary class="muted">${x.done.length} al gedaan</summary>
            ${x.done.map((t) => taskCard(t, x.month, 'done')).join('')}</details>` : ''}
        </section>`).join('')}`;
  } else {
    // Per plant: rijen = planten (per plek), kolommen = komende 12 maanden.
    const status = new Map();
    months.forEach((x, i) => {
      for (const t of x.now) {
        const s = (status.get(t.plant.id) || []);
        s[i] = s[i] === 'last' ? 'last' : t.last_chance ? 'last' : 'todo';
        status.set(t.plant.id, s);
      }
      for (const t of x.done) {
        const s = (status.get(t.plant.id) || []);
        s[i] = s[i] || 'done';
        status.set(t.plant.id, s);
      }
    });
    const withWin = plants.filter((p) => p.windows.length);
    const groups = Map.groupBy(withWin, (p) => p.location || 'Zonder plek');
    body = `
      <div class="gantt-wrap"><table class="gantt"><colgroup><col class="nc">${months.map(() => "<col>").join("")}</colgroup>
        <thead><tr><th></th>${months.map((x, i) => `<th class="${i === 0 || x.month === 1 ? 'yr' : ''}" title="${MONTHS[x.month - 1]} ${x.year}">
          ${M1[x.month - 1]}${i === 0 || x.month === 1 ? `<br>'${String(x.year).slice(2)}` : ''}</th>`).join('')}</tr></thead>
        <tbody>${[...groups].sort(([a], [b]) => a.localeCompare(b, 'nl')).map(([loc, ps]) => `
          <tr class="loc"><td colspan="13">📍 ${esc(loc)}</td></tr>
          ${ps.map((p) => {
            const s = status.get(p.id) || [];
            return `<tr><td class="n"><a href="#/plant/${p.id}">${esc(displayName(p))}</a></td>
              ${months.map((x, i) => {
                const st = s[i];
                const labels = p.windows.filter((w) => inWin(w, x.month)).map((w) => w.label).join(', ');
                const tip = `${MONTHS[x.month - 1]} ${x.year}${labels ? ': ' + labels : ''}${st === 'done' ? ' (gedaan)' : ''}`;
                return `<td class="c ${st || ''}" title="${esc(tip)}"></td>`;
              }).join('')}</tr>`;
          }).join('')}`).join('')}
        </tbody></table></div>
      <div class="legend"><span><i></i>snoeien</span><span><i class="last"></i>laatste maand</span><span><i class="done"></i>al gedaan</span></div>
      ${plants.length > withWin.length ? `<p class="small muted">${plants.length - withWin.length} plant(en) zonder snoeischema worden niet getoond.</p>` : ''}`;
  }

  app.innerHTML = `
    <h1>Kalender</h1>
    <p class="muted" style="margin:4px 0 0">Snoeiplanning voor de komende 12 maanden, vanaf ${MONTHS[cur.month - 1]} ${cur.year}.</p>
    ${seg}
    ${body}`;

  $$('[data-mode]').forEach((b) => (b.onclick = () => {
    location.hash = b.dataset.mode === 'plants' ? '#/kalender/planten' : '#/kalender';
  }));
  // Ankerlinks zouden de hash-router triggeren; scroll daarom zelf.
  $$('[data-jump]').forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: 'smooth' });
  }));
  bindDone(async () => {
    const y = window.scrollY;
    await viewCalendar(view);
    window.scrollTo(0, y);
  });
}

// ── Catalogus ───────────────────────────────────────────────────────
let plantFilter = { q: '', loc: '' };

async function viewPlants() {
  const plants = await api('/api/plants');
  const locs = [...new Set(plants.map((p) => p.location).filter(Boolean))].sort();
  const m = new Date().getMonth() + 1;

  app.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h1>Planten <span class="muted" style="font-weight:400">(${plants.length})</span></h1>
      <a class="btn btn-primary" href="#/nieuw">＋ Toevoegen</a>
    </div>
    ${plants.length ? `
      <div class="toolbar">
        <input type="search" placeholder="Zoek op naam…" value="${esc(plantFilter.q)}" aria-label="Zoek op naam">
        ${locs.length ? `<div class="row">
          <button type="button" class="chip ${plantFilter.loc ? '' : 'on'}" data-loc="">Overal</button>
          ${locs.map((l) => `<button type="button" class="chip ${plantFilter.loc === l ? 'on' : ''}" data-loc="${esc(l)}">${esc(l)}</button>`).join('')}
        </div>` : ''}
      </div>
      <div class="grid"></div>`
    : `<div class="empty card" style="margin-top:16px"><div class="big">🌳</div><p>De catalogus is nog leeg.</p>
        <a class="btn btn-primary" href="#/nieuw">📷 Plant toevoegen</a></div>`}`;

  if (!plants.length) return;
  const grid = $('.grid');
  const draw = () => {
    const term = plantFilter.q.toLowerCase();
    const list = plants.filter((p) =>
      (!plantFilter.loc || p.location === plantFilter.loc) &&
      (!term || [p.nickname, p.common_name, p.scientific_name, p.location].some((v) => v?.toLowerCase().includes(term))));
    grid.innerHTML = list.length ? list.map((p) => `
      <a class="pcard card" href="#/plant/${p.id}">
        ${thumb(p, 'ph')}
        <div class="body">
          <span class="t">${esc(displayName(p))}</span>
          ${subName(p)[0] ? `<span class="small sci">${esc(subName(p)[0])}</span>` : ''}
          ${p.location ? `<span class="small muted">📍 ${esc(p.location)}</span>` : ''}
          ${p.windows.length ? monthBar(p.windows, m) : '<span class="small muted">Geen snoeischema</span>'}
        </div>
      </a>`).join('') : '<p class="muted">Geen planten gevonden.</p>';
  };
  draw();
  $('input[type=search]').oninput = (e) => { plantFilter.q = e.target.value; draw(); };
  $$('[data-loc]').forEach((b) => (b.onclick = () => {
    plantFilter.loc = b.dataset.loc;
    $$('[data-loc]').forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
}

// ── Nieuwe plant ────────────────────────────────────────────────────
async function viewNew() {
  const [config, locations] = await Promise.all([api('/api/config'), api('/api/locations')]);
  const s = { photo: null, preview: null, results: null, message: null, pick: null, guide: null, manual: false };

  app.innerHTML = `
    <h1>Plant toevoegen</h1>
    <p class="muted" style="margin:4px 0 16px">${config.plantnet
      ? 'Maak een foto van een blad, bloem of vrucht; Pl@ntNet zoekt uit welke plant het is.'
      : 'Fotoherkenning staat uit (geen Pl@ntNet-sleutel). Je kan de naam zelf invullen.'}</p>
    <div id="step-photo"></div>
    <div id="step-id"></div>
    <div id="step-details"></div>`;

  const photoStep = $('#step-photo');
  const idStep = $('#step-id');
  const detailStep = $('#step-details');

  function drawPhoto() {
    photoStep.innerHTML = s.preview
      ? `<img class="preview" src="${s.preview}" alt="Jouw foto">
         <div class="row" style="margin-top:8px"><button type="button" id="retake">🔄 Andere foto</button></div>`
      : `<div class="stack">
           <label class="btn btn-primary btn-big">📷 Foto maken<input type="file" accept="image/*" capture="environment" hidden></label>
           <label class="btn btn-big">🖼️ Kies uit galerij<input type="file" accept="image/*" hidden></label>
           <button type="button" class="btn-ghost" id="nophoto">Zonder foto toevoegen</button>
         </div>`;
    $$('input[type=file]', photoStep).forEach((inp) => (inp.onchange = () => inp.files[0] && onFile(inp.files[0]).catch(fail)));
    const retake = $('#retake', photoStep);
    if (retake) retake.onclick = () => Object.assign(s, { photo: null, preview: null, results: null, pick: null, guide: null, manual: false }) && redraw();
    const nophoto = $('#nophoto', photoStep);
    if (nophoto) nophoto.onclick = () => { s.manual = true; s.results = []; redraw(); };
  }

  async function onFile(file) {
    const blob = await shrink(file);
    s.preview = URL.createObjectURL(blob);
    s.results = null;
    drawPhoto();
    idStep.innerHTML = `<div class="card pad" style="margin-top:16px;text-align:center"><div class="spinner"></div><p class="muted">${config.plantnet ? 'Plant herkennen…' : 'Foto opladen…'}</p></div>`;
    detailStep.innerHTML = '';
    try {
      const r = await api('/api/identify', { method: 'POST', body: photoForm(blob) });
      Object.assign(s, { photo: r.photo, results: r.results, message: r.message, manual: !r.results.length });
      if (r.results.length) choose(0, false);
    } catch (e) {
      fail(e);
      Object.assign(s, { results: [], manual: true });
    }
    redraw();
  }

  function choose(i, draw = true) {
    const r = s.results[i];
    s.pick = { scientific_name: r.scientific_name, common_name: r.common_names[0] || '', genus: r.genus, family: r.family, id_score: r.score, i };
    s.guide = r.guide;
    s.manual = false;
    if (draw) redraw();
  }

  function drawId() {
    if (!s.results) { idStep.innerHTML = ''; return; }
    const list = s.results.map((r, i) => `
      <button type="button" class="result card ${s.pick?.i === i && !s.manual ? 'on' : ''}" data-i="${i}">
        ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : '<div class="noimg"></div>'}
        <span>
          <b>${esc(r.common_names[0] || r.scientific_name)}</b><br>
          <span class="sci small">${esc(r.scientific_name)}</span><br>
          <span class="small ${r.guide ? '' : 'muted'}">${r.guide ? '✂️ snoeischema beschikbaar' : 'geen snoeischema in de gids'}</span>
          <span class="score"><i style="width:${Math.round(r.score * 100)}%"></i></span>
          <span class="small muted">${Math.round(r.score * 100)}% zeker</span>
        </span>
      </button>`).join('<div style="height:8px"></div>');

    idStep.innerHTML = `
      ${s.results.length ? `<h2>Welke plant is het?</h2>${list}` : ''}
      ${s.message ? `<p class="muted">${esc(s.message)}</p>` : ''}
      ${s.manual ? `
        <div class="card pad stack" style="margin-top:16px">
          <b>Zelf invullen</b>
          <div id="gp"></div>
          <label>Naam<input id="m-common" value="${esc(s.pick?.common_name || '')}" placeholder="bv. Boerenhortensia"></label>
          <label>Wetenschappelijke naam (optioneel)<input id="m-sci" value="${esc(s.pick?.scientific_name || '')}" placeholder="bv. Hydrangea macrophylla"></label>
        </div>`
      : `<button type="button" class="btn-ghost" id="other" style="margin-top:8px">Staat er niet bij? Zelf invullen</button>`}`;

    $$('.result', idStep).forEach((b) => (b.onclick = () => choose(Number(b.dataset.i))));
    const other = $('#other', idStep);
    if (other) other.onclick = () => { s.manual = true; s.pick = null; s.guide = null; redraw(); };
    if (s.manual) {
      guidePicker($('#gp', idStep), (e) => {
        s.pick = { scientific_name: e.key, common_name: e.naam, genus: e.key.split(' ')[0] };
        s.guide = e;
        redraw();
      });
      const sync = async () => {
        const common = $('#m-common', idStep).value;
        const sci = $('#m-sci', idStep).value;
        s.pick = { common_name: common, scientific_name: sci, genus: sci.trim().split(/\s+/)[0] || '' };
        s.guide = sci.trim() ? await api(`/api/guide/match?name=${encodeURIComponent(sci)}`) : null;
        drawDetails();
      };
      $('#m-common', idStep).oninput = () => sync().catch(fail);
      $('#m-sci', idStep).onchange = () => sync().catch(fail);
    }
  }

  function drawDetails() {
    if (!s.results) { detailStep.innerHTML = ''; return; }
    const prev = Object.fromEntries($$('[data-f]', detailStep).map((el) => [el.dataset.f, el.value]));
    const m = new Date().getMonth() + 1;
    detailStep.innerHTML = `
      <h2>Details</h2>
      <div class="card pad stack">
        <label>Bijnaam (optioneel)<input data-f="nickname" value="${esc(prev.nickname || '')}" placeholder="bv. Grote appelaar bij de schuur"></label>
        <label>Plek in de tuin<input data-f="location" list="locs" value="${esc(prev.location || '')}" placeholder="bv. Voortuin, Boomgaard, Haag oost"></label>
        <datalist id="locs">${locations.map((l) => `<option value="${esc(l)}">`).join('')}</datalist>
        <label>Notities<textarea data-f="notes" placeholder="Geplant in…, variëteit…">${esc(prev.notes || '')}</textarea></label>
      </div>
      <h2>Snoeischema</h2>
      <div class="card pad">
        ${s.guide ? `
          <p class="small muted" style="margin:0 0 8px">Uit de gids voor <b>${esc(s.guide.naam)}</b> <span class="sci">(${esc(s.guide.key)})</span>. Je kan dit later aanpassen.</p>
          ${s.guide.windows.map((w) => `<div style="margin-bottom:10px"><b class="small">${esc(w.label)}</b> <span class="small muted">· ${esc(period(w))}</span>${monthBar([w], m)}</div>`).join('')}`
        : '<p class="small muted" style="margin:0">Geen standaardschema gevonden voor deze plant. Je kan na het opslaan zelf snoeiperiodes toevoegen.</p>'}
      </div>
      <button type="button" class="btn-primary btn-big" id="save" style="margin-top:20px">Opslaan in catalogus</button>`;

    $('#save', detailStep).onclick = async (e) => {
      const f = Object.fromEntries($$('[data-f]', detailStep).map((el) => [el.dataset.f, el.value]));
      const pick = s.pick || {};
      if (!pick.common_name?.trim() && !pick.scientific_name?.trim() && !f.nickname.trim()) {
        toast('Geef de plant minstens een naam');
        return;
      }
      e.target.disabled = true;
      try {
        const { id } = await api('/api/plants', {
          method: 'POST',
          json: { ...f, ...pick, i: undefined, photo: s.photo, windows: s.guide?.windows || [] },
        });
        toast('Plant toegevoegd 🌱');
        location.hash = `#/plant/${id}`;
      } catch (err) { e.target.disabled = false; fail(err); }
    };
  }

  function redraw() { drawPhoto(); drawId(); drawDetails(); }
  redraw();
}

// ── Plantdetail ─────────────────────────────────────────────────────
async function viewPlant(id) {
  const p = await api(`/api/plants/${id}`);
  const locations = await api('/api/locations');
  const m = new Date().getMonth() + 1;
  const today = iso(new Date());
  let editing = false;
  let editWindows = null;

  function draw() {
    const subs = subName(p);
    app.innerHTML = `
      <a href="#/planten" class="btn-ghost btn" style="padding-left:0">← Planten</a>
      ${photoUrl(p)
        ? `<button type="button" class="hero-btn" id="zoom" aria-label="Foto groot bekijken"><img class="hero" src="${photoUrl(p)}" alt="Foto van ${esc(displayName(p))}"></button>`
        : '<div class="hero hero-empty" aria-hidden="true">🌱</div>'}
      <div class="row" style="margin-top:8px">
        <label class="btn small">📷 ${photoUrl(p) ? 'Foto vervangen' : 'Foto toevoegen'}<input type="file" accept="image/*" hidden id="photo"></label>
        ${photoUrl(p) ? '<span class="small muted">Tik op de foto om ze groot te bekijken</span>' : ''}
      </div>

      ${editing ? `
        <div class="card pad stack" style="margin-top:16px">
          <label>Bijnaam<input data-f="nickname" value="${esc(p.nickname)}"></label>
          <label>Naam<input data-f="common_name" value="${esc(p.common_name)}"></label>
          <label>Wetenschappelijke naam<input data-f="scientific_name" value="${esc(p.scientific_name)}"></label>
          <label>Plek in de tuin<input data-f="location" list="locs" value="${esc(p.location)}"></label>
          <datalist id="locs">${locations.map((l) => `<option value="${esc(l)}">`).join('')}</datalist>
          <label>Notities<textarea data-f="notes">${esc(p.notes)}</textarea></label>
          <div class="row"><button type="button" class="btn-primary" id="save">Opslaan</button><button type="button" id="cancel">Annuleren</button></div>
        </div>`
      : `
        <div style="margin-top:16px">
          <div class="row" style="justify-content:space-between;align-items:flex-start">
            <div>
              <h1>${esc(displayName(p))}</h1>
              ${subs.map((t, i) => `<div class="${i === subs.length - 1 && p.scientific_name ? 'sci' : 'muted'}">${esc(t)}</div>`).join('')}
            </div>
            <button type="button" id="edit">✏️ Bewerken</button>
          </div>
          ${p.location ? `<p style="margin:10px 0 0">📍 ${esc(p.location)}</p>` : ''}
          ${p.notes ? `<p style="white-space:pre-wrap">${esc(p.notes)}</p>` : ''}
          ${p.id_score ? `<p class="small muted">Herkend door Pl@ntNet (${Math.round(p.id_score * 100)}% zeker)</p>` : ''}
        </div>`}

      <h2>Snoeischema</h2>
      ${editWindows ? windowEditor() : `
        ${p.windows.length ? p.windows.map((w) => `
          <div class="window card">
            <div class="row" style="justify-content:space-between">
              <div><b>${esc(w.label)}</b> <span class="muted small">· ${esc(period(w))}</span>
                ${inWin(w, m) ? ' <span class="badge ok">nu</span>' : ''}</div>
              <button type="button" class="btn-done" data-log="${w.id}">✓ Vandaag gedaan</button>
            </div>
            ${monthBar([w], m)}
            ${w.tip ? `<p class="small" style="margin:8px 0 0">${esc(w.tip)}</p>` : ''}
          </div>`).join('') : '<p class="muted">Nog geen snoeiperiodes.</p>'}
        <button type="button" id="editw" style="margin-top:10px">✂️ Schema aanpassen</button>`}

      <h2>Logboek</h2>
      ${p.log.length ? `<ul class="log">${p.log.map((l) => `
        <li><span><b>${esc(short(l.done_at))}</b> <span class="muted small">${esc(l.window_label || 'Gesnoeid')}</span>
          ${l.note ? `<br><span class="small">${esc(l.note)}</span>` : ''}</span>
          <button type="button" class="btn-ghost" data-unlog="${l.id}" aria-label="Verwijderen">✕</button></li>`).join('')}</ul>`
      : '<p class="muted">Nog niets gesnoeid.</p>'}

      <div style="margin-top:40px"><button type="button" class="btn-danger" id="del">🗑️ Plant verwijderen</button></div>`;

    bind();
  }

  function windowEditor() {
    const opts = (sel) => MONTHS.map((n, i) => `<option value="${i + 1}" ${sel === i + 1 ? 'selected' : ''}>${n}</option>`).join('');
    return `
      <div id="wlist">${editWindows.map((w, i) => `
        <div class="wedit card" data-i="${i}">
          <label class="full">Wat<input data-k="label" value="${esc(w.label)}" placeholder="bv. Hoofdsnoei"></label>
          <label>Van<select data-k="from">${opts(w.from)}</select></label>
          <label>Tot en met<select data-k="to">${opts(w.to)}</select></label>
          <label class="full">Tip<textarea data-k="tip" placeholder="Hoe snoeien?">${esc(w.tip)}</textarea></label>
          <div class="full"><button type="button" class="btn-ghost btn-danger" data-rm="${i}">Verwijderen</button></div>
        </div>`).join('')}</div>
      <div class="row" style="margin-top:10px">
        <button type="button" id="addw">＋ Periode</button>
        <button type="button" id="loadg">📖 Uit de gids laden</button>
      </div>
      <div id="gp" style="margin-top:10px" hidden></div>
      <div class="row" style="margin-top:14px">
        <button type="button" class="btn-primary" id="savew">Schema opslaan</button>
        <button type="button" id="cancelw">Annuleren</button>
      </div>`;
  }

  function readWindows() {
    $$('.wedit').forEach((row) => {
      const w = editWindows[row.dataset.i];
      w.label = $('[data-k=label]', row).value;
      w.from = Number($('[data-k=from]', row).value);
      w.to = Number($('[data-k=to]', row).value);
      w.tip = $('[data-k=tip]', row).value;
    });
  }

  async function reload() {
    Object.assign(p, await api(`/api/plants/${id}`));
    draw();
  }

  function bind() {
    const zoom = $('#zoom');
    if (zoom) zoom.onclick = () => lightbox(photoUrl(p), displayName(p));
    $('#photo').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const r = await api(`/api/plants/${id}/photo`, { method: 'POST', body: photoForm(await shrink(file)) });
        p.photo = r.photo;
        draw();
        toast('Foto vervangen');
      } catch (err) { fail(err); }
    };

    const edit = $('#edit');
    if (edit) edit.onclick = () => { editing = true; draw(); };
    const cancel = $('#cancel');
    if (cancel) cancel.onclick = () => { editing = false; draw(); };
    const save = $('#save');
    if (save) save.onclick = async () => {
      const f = Object.fromEntries($$('[data-f]').map((el) => [el.dataset.f, el.value]));
      try {
        await api(`/api/plants/${id}`, { method: 'PATCH', json: f });
        editing = false;
        await reload();
        toast('Opgeslagen');
      } catch (err) { fail(err); }
    };

    $$('[data-log]').forEach((b) => (b.onclick = async () => {
      try {
        await api(`/api/plants/${id}/log`, { method: 'POST', json: { window_id: Number(b.dataset.log), done_at: today } });
        await reload();
        toast('Genoteerd ✓');
      } catch (err) { fail(err); }
    }));
    $$('[data-unlog]').forEach((b) => (b.onclick = async () => {
      if (!confirm('Deze snoeibeurt uit het logboek verwijderen?')) return;
      try { await api(`/api/log/${b.dataset.unlog}`, { method: 'DELETE' }); await reload(); } catch (err) { fail(err); }
    }));

    const editw = $('#editw');
    if (editw) editw.onclick = () => {
      editWindows = p.windows.map((w) => ({ id: w.id, from: w.from_month, to: w.to_month, label: w.label, tip: w.tip || '' }));
      draw();
    };
    if (editWindows) {
      $$('[data-rm]').forEach((b) => (b.onclick = () => { readWindows(); editWindows.splice(Number(b.dataset.rm), 1); draw(); }));
      $('#addw').onclick = () => { readWindows(); editWindows.push({ from: m, to: m, label: 'Snoeien', tip: '' }); draw(); };
      $('#loadg').onclick = async () => {
        readWindows();
        const gp = $('#gp');
        gp.hidden = false;
        const add = (entry) => {
          readWindows();
          editWindows.push(...entry.windows.map((w) => ({ ...w })));
          draw();
          toast(`Schema van ${entry.naam} toegevoegd`);
        };
        const match = p.scientific_name ? await api(`/api/guide/match?name=${encodeURIComponent(p.scientific_name)}&genus=${encodeURIComponent(p.genus || '')}`) : null;
        if (match && !editWindows.length) return add(match);
        guidePicker(gp, add, match?.naam || p.common_name || '').dispatchEvent(new Event('input'));
      };
      $('#cancelw').onclick = () => { editWindows = null; draw(); };
      $('#savew').onclick = async () => {
        readWindows();
        try {
          await api(`/api/plants/${id}/windows`, { method: 'PUT', json: { windows: editWindows } });
          editWindows = null;
          await reload();
          toast('Schema opgeslagen');
        } catch (err) { fail(err); }
      };
    }

    $('#del').onclick = async () => {
      if (!confirm(`"${displayName(p)}" definitief verwijderen, met foto en logboek?`)) return;
      try {
        await api(`/api/plants/${id}`, { method: 'DELETE' });
        toast('Plant verwijderd');
        location.hash = '#/planten';
      } catch (err) { fail(err); }
    };
  }

  draw();
}

route();
