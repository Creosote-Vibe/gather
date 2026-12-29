// Gather: point-intercept transect capture. See SPEC.md.
import { GROUND, LAYER_NAME, STATE_NAME, NATIVE_NAME, REGEN_NAME, calcTransect, dist, buildWorkbook, buildKmz, zip } from './export.js';

const VERSION = '1.0.2';
const $ = (s) => document.querySelector(s);
const h = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const localIso = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19); };
const pct = (x) => (x === null || x === undefined || x === '' ? '–' : Math.round(x * 100) + '%');
const LAYERS = ['T', 'S', 'H'];

// ---------------- storage ----------------
const IDB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('gather', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  get(k) {
    return new Promise((res, rej) => {
      const q = this.db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
  },
  put(k, v) {
    return new Promise((res, rej) => {
      const tx = this.db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(v, k);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  },
};

function blankDb() {
  return { schema: 'gather-1', device: { initials: '', gpsAcc: 5 }, seq: { t: 0, unk: 0, f: 0 },
    surveys: [], transects: [], species: {}, ui: { screen: 'home' } };
}
let db = blankDb();
let ui = db.ui;
let saving = Promise.resolve();
function save() {
  db.ui = ui;
  const snap = JSON.parse(JSON.stringify(db));
  saving = saving.then(() => IDB.put('db', snap)).catch((e) => toast('SAVE FAILED: export now (' + e.message + ')', 6000));
  return saving;
}
function touch(s) { if (s) s.updated = localIso(); }

// ---------------- species ----------------
let MASTER = new Map(), MASTER_LIST = [], speciesReady = false;
function prep(s) {
  const lo = s.sci.toLowerCase().replace(/[×]/g, '');
  const parts = lo.split(/\s+/);
  s._sci = lo; s._g = parts[0] || ''; s._s = parts[1] || ''; s._com = (s.common || '').toLowerCase();
  s._alias = (s.aliases || []).map((a) => a.toLowerCase());
  s._words = [lo, s._com, ...s._alias].join(' ').split(/[\s\-/(),.]+/).filter(Boolean);
  return s;
}
async function loadSpecies() {
  try {
    const arr = await (await fetch('species.json')).json();
    for (const [code, sci, common, layer, native, src, rank, aliases, see] of arr) {
      const s = prep({ code, sci, common, layer, native, src, rank: rank || 99999,
        aliases: aliases ? aliases.split('|') : [], see: see || '',
        srcName: src === 'E' ? 'ELMT list' : 'USDA PLANTS',
        notes: src === 'U' ? ['native status from USDA (lower 48), verify for California', see ? `probably an older name for ${see}` : ''].filter(Boolean).join('; ') : '' });
      MASTER.set(code, s); MASTER_LIST.push(s);
    }
    MASTER_LIST.sort((a, b) => (a.src === b.src ? a.rank - b.rank || a.sci.localeCompare(b.sci) : a.src === 'E' ? -1 : 1));
    speciesReady = true;
  } catch (e) { toast('Species list failed to load: ' + e.message, 5000); }
}
function getSp(code) {
  const own = db.species[code], m = MASTER.get(code);
  if (own && m) return { ...m, ...own };
  return own || m || { code, sci: code, common: '', layer: 'H', native: '?', srcName: 'missing from list' };
}
function spLabel(code) { const s = getSp(code); return s.sci; }
function splitMatch(s, q) {
  for (let i = 1; i < q.length; i++) if (s._g.startsWith(q.slice(0, i)) && s._s.startsWith(q.slice(i))) return true;
  return false;
}
function searchSpecies(q, limit = 40) {
  q = q.trim().toLowerCase(); if (!q) return [];
  const toks = q.split(/\s+/), one = toks.length === 1 ? toks[0] : null;
  const own = Object.values(db.species).filter((s) => s.src === 'F' || s.src === 'K').map((s) => prep({ ...s }));
  const out = [];
  for (const s of [...own, ...MASTER_LIST]) {
    let score = -1;
    if (one && s.code.toLowerCase() === one) score = 0;
    else if (s._sci.startsWith(q) || s._alias.some((a) => a.startsWith(q))) score = 1;
    else if (one && one.length >= 3 && splitMatch(s, one)) score = 2;
    else if (toks.every((t) => s._words.some((w) => w.startsWith(t)))) score = 3;
    else if (q.length >= 4 && (s._sci.includes(q) || s._com.includes(q))) score = 4;
    if (score >= 0) out.push([score, s]);
  }
  const srcRank = (s) => (s.src === 'F' || s.src === 'K' ? 0 : s.src === 'E' ? 1 : 2);
  out.sort((a, b) => srcRank(a[1]) - srcRank(b[1]) || a[0] - b[0] || a[1].rank - b[1].rank || a[1].sci.localeCompare(b[1].sci));
  return out.slice(0, limit).map((x) => x[1]);
}

// ---------------- model helpers ----------------
const S = () => db.surveys.find((s) => s.id === ui.surveyId);
const T = () => db.transects.find((t) => t.id === ui.transectId);
const surveyOf = (t) => db.surveys.find((s) => s.id === t.surveyId);
const transectsOf = (s) => db.transects.filter((t) => t.surveyId === s.id).sort((a, b) => a.num - b.num);
const totalMarks = (t) => Math.max(1, Math.round(Number(t.length) / Number(t.interval)));
function point(t, k, create) {
  if (!t.points[k] && create) t.points[k] = { hits: [], ground: '', cant: '', time: '', dist: Math.round(k * Number(t.interval) * 1000) / 1000 };
  return t.points[k];
}
function stamp(p) { if (!p.time) p.time = localIso(); }
function changed(t) { touch(surveyOf(t)); save(); }
function firstOpenMark(t) {
  const n = totalMarks(t);
  for (let k = 1; k <= n; k++) { const p = t.points[k]; if (!p || (!p.ground && !p.cant)) return k; }
  return n;
}
function exportState(s) {
  if (!transectsOf(s).length) return ['', 'No transects'];
  if (!s.exported) return ['bad', 'Not exported'];
  if (s.updated > s.exported) return ['bad', 'Changed since export'];
  return ['ok', 'Exported ' + s.exported.slice(5, 16).replace('T', ' ')];
}
function rosterCodes(t) {
  const n = {};
  for (const p of Object.values(t.points)) for (const hh of p.hits) n[hh.code] = (n[hh.code] || 0) + 1;
  for (const c of t.belt || []) if (!(c in n)) n[c] = 0;
  return Object.keys(n).sort((a, b) => {
    const la = LAYERS.indexOf(getSp(a).layer), lb = LAYERS.indexOf(getSp(b).layer);
    return la - lb || n[b] - n[a] || spLabel(a).localeCompare(spLabel(b));
  });
}
function codesInSurvey(s) {
  const set = new Set();
  for (const t of transectsOf(s)) { for (const p of Object.values(t.points)) for (const hh of p.hits) set.add(hh.code); for (const c of t.belt || []) set.add(c); }
  return [...set];
}

// ---------------- UI plumbing ----------------
let toastTimer;
function toast(msg, ms = 2200) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
function go(screen, extra = {}) {
  Object.assign(ui, { screen }, extra); closeModal(); save(); render(); window.scrollTo(0, 0);
}
let modal = null;
function openModal(m) { modal = m; renderModal(); }
function closeModal() { if (modal && modal.onClose) modal.onClose(); modal = null; $('#modal').innerHTML = ''; }

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (ui.screen === 'home') render(); });

// ---------------- screens ----------------
const VIEWS = { home: vHome, settings: vSettings, survey: vSurvey, transect: vTransect, mark: vMark, species: vSpecies };
function render() {
  if ((ui.screen === 'survey' || ui.screen === 'species') && !S()) ui.screen = 'home';
  if ((ui.screen === 'transect' || ui.screen === 'mark') && !T()) ui.screen = S() ? 'survey' : 'home';
  if (ui.screen === 'mark' && !db.device.initials) ui.screen = 'home';
  $('#app').innerHTML = (VIEWS[ui.screen] || vHome)();
  if (ui.screen === 'settings') storageInfo();
  wake(ui.screen === 'mark');
}

function top(back, title, sub, right = '') {
  return `<div class="top">${back ? `<button class="icon ghost" data-a="${back}" aria-label="Back">‹</button>` : ''}
    <div class="title"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>${right}</div>`;
}

function vHome() {
  let x = `<div class="wrap">${top('', 'Gather', 'Point-intercept transects', '<button class="icon ghost" data-a="settings" aria-label="Settings">⚙︎</button>')}`;
  const hostNote = `The box will show the address <b>${h(location.host)}</b>. That is only where Gather is hosted: you are installing Gather, not GitHub.`;
  if (isIOS() && !isStandalone()) x += `<div class="notice"><b>Install Gather first</b> (this page must be open in Safari)
    <ol style="margin:6px 0 6px 18px;padding:0"><li>Tap the <b>Share</b> button (square with an up arrow). On newer iPhones, tap <b>•••</b> at the bottom first, then <b>Share</b>.</li>
    <li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Leave <b>Open as Web App</b> on and tap <b>Add</b>.</li>
    <li>Close Safari and open <b>Gather</b> from its home-screen icon.</li></ol>
    <span class="small">${hostNote} Anything typed into this Safari tab stays in Safari and won't appear in the installed app.</span></div>`;
  if (installEvt) x += `<button class="full" data-a="install">Install Gather on this phone</button><p class="muted small" style="margin:4px 2px 10px">${hostNote}</p>`;
  if (!db.device.initials) {
    return x + `<div class="card"><h2 style="margin-top:0">Set up this phone</h2>
      <label>Your initials (they go into every transect ID and file name)</label>
      <input id="initials" maxlength="4" autocapitalize="characters" placeholder="e.g. AM">
      <button class="primary full" style="margin-top:10px" data-a="setInitials">Save</button></div></div>`;
  }
  x += `<button class="primary full" data-a="newSurvey" style="margin-top:10px">+ New survey day</button>`;
  const list = [...db.surveys].sort((a, b) => (b.date + b.created).localeCompare(a.date + a.created));
  if (!list.length) x += `<p class="muted">No surveys on this phone yet.</p>`;
  for (const s of list) {
    const [cls, txt] = exportState(s), n = transectsOf(s).length;
    x += `<div class="card click" data-a="openSurvey" data-id="${s.id}">
      <div class="row"><b class="grow">${h(s.job || 'No job number')} ${s.site ? '· ' + h(s.site) : ''}</b><span class="badge ${cls}">${txt}</span></div>
      <div class="muted small">${h(s.date)} · ${n} transect${n === 1 ? '' : 's'}</div></div>`;
  }
  return x + `<p class="muted small" style="text-align:center;margin-top:20px">Data stays on this phone until you export it.</p></div>`;
}

function vSettings() {
  return `<div class="wrap">${top('home', 'Settings', 'Gather ' + VERSION)}
  <div class="card">
    <label>Initials on this phone</label><input data-f="device.initials" value="${h(db.device.initials)}" maxlength="4" autocapitalize="characters">
    <p class="muted small">Changing them only affects transects made afterwards.</p>
    <label>GPS accuracy needed (m)</label><input data-f="device.gpsAcc" type="number" inputmode="decimal" value="${h(db.device.gpsAcc)}">
    <p class="muted small">The phone waits until it reports this accuracy or better, then averages fixes for 15 seconds.</p>
  </div>
  <div class="card"><b>Storage</b><p class="small muted" id="storeinfo">Checking…</p>
    <button class="full" data-a="backup">Save a full backup (JSON)</button>
    <label style="margin-top:12px">Restore a backup (replaces everything on this phone)</label>
    <input type="file" id="restore" accept=".json,application/json">
  </div>
  <div class="card small muted">Species names: ELMT plant list (Jepson names; California native status and growth habit from Calflora) and USDA PLANTS (public domain). USDA native status covers the lower 48 states and is flagged for checking.</div>
  <button class="danger full" data-a="eraseAll">Erase everything on this phone</button></div>`;
}

function vSurvey() {
  const s = S(); const ts = transectsOf(s); const [cls, txt] = exportState(s);
  const unk = codesInSurvey(s).filter((c) => getSp(c).src === 'K' && getSp(c).idStatus === 'unknown').length;
  let x = `<div class="wrap">${top('home', h(s.job || 'New survey'), h(s.date))}
  <div class="card">
    <div class="two"><div><label>Job number</label><input data-f="s.job" value="${h(s.job)}" placeholder="26_0123"></div>
    <div><label>Date</label><input type="date" data-f="s.date" value="${h(s.date)}"></div></div>
    <label>Site</label><input data-f="s.site" value="${h(s.site)}" placeholder="site name">
    <div class="two"><div><label>Reader</label><input data-f="s.reader" value="${h(s.reader)}"></div>
    <div><label>Recorder</label><input data-f="s.recorder" value="${h(s.recorder)}"></div></div>
    <label>Notes</label><textarea data-f="s.notes">${h(s.notes)}</textarea>
  </div><h2>Transects</h2>`;
  for (const t of ts) {
    const c = calcTransect(t, getSp);
    x += `<div class="card click" data-a="openTransect" data-id="${t.id}"><div class="row"><b class="grow">${h(t.id)} ${t.community ? '· ' + h(t.community) : ''}</b>
      <span class="badge">${c.read}/${totalMarks(t)}</span></div>
      <div class="muted small">plant cover ${pct(c.total)} · native ${pct(c.native)} · bare ${pct(c.bare)} · ${c.beltRich} spp</div></div>`;
  }
  x += `<button class="primary full" data-a="newTransect">+ New transect</button>
  <button class="full" style="margin-top:10px" data-a="openSpecies">Species &amp; unknowns${unk ? ` <span class="badge bad">${unk} unknown</span>` : ''}</button>
  <h2>Export</h2><div class="card"><div class="row"><span class="grow">Excel workbook + KMZ of transect lines</span><span class="badge ${cls}">${txt}</span></div>
  <button class="primary full" style="margin-top:10px" data-a="export" ${ts.length ? '' : 'disabled'}>Export</button>
  <p class="muted small">Save the files to the project folder in SharePoint (through the OneDrive or Teams app, or Files).</p></div>
  <button class="danger full" data-a="deleteSurvey">Delete this survey day</button></div>`;
  return x;
}

function gpsLine(p) {
  if (!p) return '<span class="muted">not captured</span>';
  return `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)} <span class="badge ${p.low ? 'bad' : 'ok'}">±${p.acc} m · ${p.n} fixes${p.low ? ' · LOW' : ''}</span>`;
}
function vTransect() {
  const t = T(), s = surveyOf(t), c = calcTransect(t, getSp), locked = Object.keys(t.points).length > 0;
  const comms = [...new Set(db.transects.filter((x) => x.surveyId === s.id && x.community).map((x) => x.community))];
  const belt = [...c.beltCodes].sort((a, b) => spLabel(a).localeCompare(spLabel(b)));
  return `<div class="wrap">${top('openSurveyBack', h(t.id), h(s.job) + ' · ' + h(s.date))}
  <div class="card">
    <label>Community / polygon</label><input data-f="t.community" list="comms" value="${h(t.community)}" placeholder="e.g. CSS north">
    <datalist id="comms">${comms.map((v) => `<option value="${h(v)}">`).join('')}</datalist>
    <div class="two"><div><label>Tape length (m)</label><input data-f="t.length" type="number" inputmode="decimal" value="${h(t.length)}" ${locked ? 'disabled' : ''}></div>
    <div><label>Interval (m)</label><input data-f="t.interval" type="number" inputmode="decimal" value="${h(t.interval)}" ${locked ? 'disabled' : ''}></div></div>
    <p class="muted small">${locked ? 'Locked: marks have been recorded.' : `${totalMarks(t)} marks. Locks once the first mark is recorded.`}</p>
  </div>
  <div class="card"><b>Start</b><div class="small" style="margin:6px 0">${gpsLine(t.start)}</div>
    <button class="full" data-a="gps" data-end="start">${t.start ? 'Recapture' : 'Capture'} start location</button>
    <label>Garmin waypoint (optional)</label><input data-f="t.garminStart" value="${h(t.garminStart)}" placeholder="e.g. 0412">
  </div>
  <button class="primary full" data-a="readMarks">${c.read ? 'Continue reading' : 'Start reading'} · mark ${firstOpenMark(t)} ›</button>
  <div class="card"><b>End</b><div class="small" style="margin:6px 0">${gpsLine(t.end)}</div>
    <button class="full" data-a="gps" data-end="end">${t.end ? 'Recapture' : 'Capture'} end location</button>
    <label>Garmin waypoint (optional)</label><input data-f="t.garminEnd" value="${h(t.garminEnd)}">
  </div>
  <div class="card"><b>Results so far</b><table class="st">
    <tr><td>Marks read</td><td>${c.read} / ${totalMarks(t)}</td></tr>
    <tr><td>Total plant cover</td><td>${pct(c.total)}</td></tr><tr><td>Native cover</td><td>${pct(c.native)}</td></tr>
    <tr><td>Non-native cover</td><td>${pct(c.nonnative)}</td></tr><tr><td>Bare ground</td><td>${pct(c.bare)}</td></tr>
    <tr><td>Species on line / in belt</td><td>${c.lineRich} / ${c.beltRich}</td></tr></table>
    <p class="muted small">Dried-this-year counts as cover here; dead does not. Both can be switched in the workbook.</p></div>
  <div class="card"><div class="row"><b class="grow">Belt (1 m each side)</b><button class="small" data-a="addBelt">+ Add</button></div>
    <div class="list">${belt.map((code) => `<div class="it"><span class="grow sci">${h(spLabel(code))}</span>${c.lineSp.has(code) ? '<span class="badge ok">on line</span>' : `<button class="small" data-a="rmBelt" data-code="${h(code)}">✕</button>`}</div>`).join('') || '<p class="muted small">Every species hit on the line is included automatically.</p>'}</div></div>
  <label>Notes</label><textarea data-f="t.notes">${h(t.notes)}</textarea>
  <button class="danger full" style="margin-top:14px" data-a="deleteTransect">Delete this transect</button></div>`;
}

function vMark() {
  const t = T(), k = ui.mark, n = totalMarks(t), p = point(t, k) || { hits: [], ground: '', cant: '' };
  const c = calcTransect(t, getSp);
  let x = `<div class="wrap">${top('openTransectBack', `<span class="markno">${k}</span> <span class="muted">/ ${n}</span> · ${dist(t, k).toFixed(1)} m`,
    `${h(t.id)}${t.community ? ' · ' + h(t.community) : ''}`, '<button class="small" data-a="markGrid">Marks</button>')}`;
  if (p.cant) {
    x += `<div class="card"><div class="cantbar"><span class="grow">Can't read: <b>${h(p.cant)}</b></span><button class="small" data-a="uncant">Undo</button></div></div>`;
  } else {
    x += `<div class="card layers">`;
    for (const L of LAYERS) {
      const hits = p.hits.filter((hh) => getSp(hh.code).layer === L);
      x += `<div class="lrow"><div class="lname">${LAYER_NAME[L]}</div><div class="chips">${hits.map((hh) =>
        `<button class="chip ${hh.state}" data-a="hit" data-code="${h(hh.code)}">${h(short(hh.code))}${hh.state !== 'L' ? `<em>${STATE_NAME[hh.state]}</em>` : ''}${hh.regen ? `<em>${REGEN_NAME[hh.regen]}</em>` : ''}</button>`).join('') || '<span class="none">none</span>'}</div></div>`;
    }
    x += `</div><div class="card"><div class="roster">`;
    let lastL = '';
    for (const code of rosterCodes(t)) {
      const sp = getSp(code), on = p.hits.some((hh) => hh.code === code);
      if (sp.layer !== lastL) { lastL = sp.layer; x += `<div class="rhead">${LAYER_NAME[sp.layer] || 'Herb'}</div>`; }
      x += `<button class="${on ? 'on' : ''}" data-a="toggle" data-code="${h(code)}"><span class="sci">${h(sp.sci)}</span><span class="m">${h(sp.common || sp.desc || '')}${sp.native === 'I' ? ' · non-native' : ''}</span></button>`;
    }
    x += `</div><div class="two" style="margin-top:8px"><button data-a="addHit">+ Species</button><button data-a="beltSheet">Belt · ${c.beltRich}</button></div></div>
    <div class="card"><label style="margin-top:0">Ground surface (one)</label><div class="ground">${GROUND.map(([code, name]) =>
      `<button class="${p.ground === code ? 'on' : ''}" data-a="ground" data-code="${code}"><b>${code}</b><span>${name}</span></button>`).join('')}</div>
    <button class="small ghost" style="margin-top:8px" data-a="cant">Can't read this mark…</button></div>`;
  }
  const ok = p.ground || p.cant;
  x += `<div class="nav"><button data-a="prev" ${k <= 1 ? 'disabled' : ''}>‹ Back</button>
    <button class="next" data-a="next" ${ok ? '' : 'disabled'}>${k >= n ? 'Finish ›' : 'Next ›'}</button></div>
    ${ok ? '' : '<p class="muted small" style="text-align:center">Pick a ground code to move on.</p>'}</div>
  <div class="stats"><div class="grid"><div><b>${c.read}</b>read</div><div><b>${pct(c.total)}</b>plant cover</div>
    <div><b>${pct(c.native)}</b>native</div><div><b>${pct(c.bare)}</b>bare</div></div></div>`;
  return x;
}
function short(code) { const s = getSp(code); return s.src === 'K' ? s.sci : s.sci.split(' ').slice(0, 2).join(' '); }

function vSpecies() {
  const s = S();
  const codes = codesInSurvey(s).sort((a, b) => {
    const A = getSp(a), B = getSp(b);
    return (A.src === 'K' ? 0 : 1) - (B.src === 'K' ? 0 : 1) || A.sci.localeCompare(B.sci);
  });
  return `<div class="wrap">${top('openSurveyBack', 'Species & unknowns', h(s.job) + ' · ' + h(s.date))}
  <p class="muted small">Tap a species to fix its name, layer or native status. Resolving an unknown updates every hit and belt entry on this phone.</p>
  <div class="card list">${codes.map((code) => {
    const sp = getSp(code);
    const tag = sp.src === 'K' ? `<span class="badge ${sp.idStatus === 'unknown' ? 'bad' : 'blue'}">${sp.idStatus}</span>` : sp.src === 'F' ? '<span class="badge blue">field-added</span>' : sp.src === 'U' ? '<span class="badge">USDA</span>' : '';
    return `<div class="it click" data-a="editSp" data-code="${h(code)}"><div class="grow"><span class="sci">${h(sp.sci)}</span>
      <div class="muted small">${h(sp.common || sp.desc || '')} · ${LAYER_NAME[sp.layer]} · ${NATIVE_NAME[sp.native || '?']}</div></div>${tag}</div>`;
  }).join('') || '<p class="muted">No species recorded yet.</p>'}</div></div>`;
}

// ---------------- modals ----------------
function renderModal() {
  if (!modal) { $('#modal').innerHTML = ''; return; }
  $('#modal').innerHTML = `<div class="scrim" data-a="scrim"><div class="sheet">${modal.view()}</div></div>`;
  if (modal.focus) { const el = $(modal.focus); if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); } }
}

function pickerModal(title, onPick, opts = {}) {
  let q = '';
  openModal({
    focus: '#spq',
    view: () => `<h3>${title}</h3><input id="spq" placeholder="name, common name, or shorthand like isme" autocomplete="off" autocapitalize="none" value="${h(q)}">
      <div class="results" id="spres">${results()}</div>
      <div class="two" style="margin-top:8px"><button data-a="newUnknown">+ Unknown…</button><button data-a="newField">+ Not in list…</button></div>
      <button class="full ghost" style="margin-top:6px" data-a="close">Cancel</button>`,
    onInput: (v) => { q = v; $('#spres').innerHTML = results(); },
    onPick, opts,
  });
  function results() {
    if (!speciesReady) return '<p class="muted small">Species list is loading…</p>';
    if (!q.trim()) return '<p class="muted small">Start typing. ELMT list species come first.</p>';
    const r = searchSpecies(q);
    if (!r.length) return '<p class="muted small">No match. Use Unknown or Not in list.</p>';
    const ql = q.trim().toLowerCase();
    return r.map((s) => {
      const viaAlias = !s._sci.includes(ql.split(/\s+/)[0]) && s._alias.find((a) => a.startsWith(ql));
      return `<button data-a="pick" data-code="${h(s.code)}"><span class="sci">${h(s.sci)}</span>
      <div class="m">${viaAlias ? `formerly <i>${h(viaAlias)}</i> · ` : ''}${h(s.common || '')} · ${LAYER_NAME[s.layer]} · ${NATIVE_NAME[s.native] || 'Unknown'}${s.src === 'U' ? ' (USDA, verify)' : ''}${s.src === 'K' || s.src === 'F' ? ' · this phone' : ''}</div>
      ${s.see ? `<div class="m warn">Older name. The ELMT list uses <i>${h(s.see)}</i>: pick that instead.</div>` : ''}</button>`;
    }).join('');
  }
}

function speciesFormModal(kind, onDone) {
  // kind 'K' unknown, 'F' not in list
  let layer = 'H', native = kind === 'K' ? '?' : '?', collected = false;
  openModal({
    focus: '#nf1',
    view: () => `<h3>${kind === 'K' ? 'New unknown' : 'Species not in the list'}</h3>
      ${kind === 'K' ? `<label>Field description (what you'd need to recognise it again)</label><input id="nf1" placeholder="e.g. small yellow aster, glandular leaves">`
        : `<label>Scientific name (use parentheses for the unsure part, e.g. Brassica (nigra))</label><input id="nf1" autocapitalize="sentences">
           <label>Common name (optional)</label><input id="nf2">`}
      <label>Layer</label><div class="seg">${LAYERS.map((L) => `<button data-a="nfLayer" data-v="${L}" class="${layer === L ? 'on' : ''}">${LAYER_NAME[L]}</button>`).join('')}</div>
      <label>Native status</label><div class="seg">${['N', 'I', '?'].map((v) => `<button data-a="nfNative" data-v="${v}" class="${native === v ? 'on' : ''}">${NATIVE_NAME[v]}</button>`).join('')}</div>
      <label><input type="checkbox" id="nfC" style="width:auto" ${collected ? 'checked' : ''}> Specimen collected</label>
      <button class="primary full" style="margin-top:10px" data-a="nfSave">Add</button>
      <button class="full ghost" data-a="close">Cancel</button>`,
    set: (k, v) => { const a = $('#nf1') && $('#nf1').value, b = $('#nf2') && $('#nf2').value; if (k === 'layer') layer = v; else native = v; collected = $('#nfC').checked; renderModal(); if ($('#nf1')) $('#nf1').value = a || ''; if ($('#nf2')) $('#nf2').value = b || ''; },
    save: () => {
      const a = ($('#nf1').value || '').trim(), b = $('#nf2') ? $('#nf2').value.trim() : '';
      if (!a) { toast(kind === 'K' ? 'Add a short description' : 'Enter a name'); return; }
      const ini = db.device.initials;
      let sp;
      if (kind === 'K') {
        db.seq.unk++;
        sp = { code: `UNK-${ini}-${db.seq.unk}`, sci: `UNK-${db.seq.unk}`, common: '', desc: a, notes: a, layer, native, src: 'K',
          srcName: 'unknown', idStatus: 'unknown', collected: $('#nfC').checked };
      } else {
        db.seq.f++;
        sp = { code: `F-${ini}-${db.seq.f}`, sci: a, common: b, layer, native, src: 'F', srcName: 'field-added',
          idStatus: /\(/.test(a) ? 'uncertain' : 'confirmed', collected: $('#nfC').checked, notes: '' };
      }
      db.species[sp.code] = sp; save(); onDone(sp.code);
    },
  });
}

function hitModal(code) {
  const t = T(), p = point(t, ui.mark), hit = p.hits.find((x) => x.code === code), sp = getSp(code);
  if (!hit) return;
  openModal({
    view: () => `<h3><span class="sci">${h(sp.sci)}</span> <span class="muted small">${h(sp.common || '')}</span></h3>
      <label>State</label><div class="seg">${['L', 'D', 'X'].map((v) => `<button data-a="hitState" data-v="${v}" class="${hit.state === v ? 'on' : ''}">${{ L: 'Live', D: 'Dried this year', X: 'Dead' }[v]}</button>`).join('')}</div>
      ${sp.layer === 'T' ? `<label>Tree age</label><div class="seg">${[['', 'Mature'], ['A', 'Sapling'], ['E', 'Seedling']].map(([v, l]) => `<button data-a="hitRegen" data-v="${v}" class="${(hit.regen || '') === v ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
      <div class="two" style="margin-top:14px"><button class="danger" data-a="hitRemove">Remove hit</button><button class="primary" data-a="close">Done</button></div>`,
    hit,
  });
}

function beltModal() {
  const t = T();
  openModal({
    view: () => {
      const c = calcTransect(t, getSp);
      const list = [...c.beltCodes].sort((a, b) => spLabel(a).localeCompare(spLabel(b)));
      return `<h3>Belt · 1 m each side · ${list.length} species</h3>
        <button class="primary full" data-a="addBelt">+ Add belt species</button>
        <div class="list" style="margin-top:8px">${list.map((code) => `<div class="it"><span class="grow sci">${h(spLabel(code))}</span>${c.lineSp.has(code) ? '<span class="badge ok">on line</span>' : `<button class="small" data-a="rmBelt" data-code="${h(code)}">✕</button>`}</div>`).join('')}</div>
        <button class="full" style="margin-top:10px" data-a="close">Done</button>`;
    },
  });
}

function markGridModal() {
  const t = T(), n = totalMarks(t);
  let cells = '';
  for (let k = 1; k <= n; k++) {
    const p = t.points[k];
    const cls = !p ? '' : p.cant ? 'cant' : p.ground ? 'done' : (p.hits.length ? 'part' : '');
    cells += `<button class="${cls} ${k === ui.mark ? 'cur' : ''}" data-a="jump" data-k="${k}">${k}</button>`;
  }
  openModal({ view: () => `<h3>Jump to mark</h3><div class="markgrid">${cells}</div>
    <p class="muted small">Green done · grey can't read · amber has hits but no ground code.</p><button class="full" data-a="close">Close</button>` });
}

function cantModal() {
  const reasons = ['Road or trail', 'Water', 'Structure or fence', 'Unsafe or inaccessible'];
  openModal({
    view: () => `<h3>Can't read mark ${ui.mark}</h3><p class="muted small">The mark stays in the data with its reason and is left out of every calculation.</p>
      ${reasons.map((r) => `<button class="full" style="margin-bottom:6px" data-a="cantSet" data-v="${h(r)}">${r}</button>`).join('')}
      <label>Other reason</label><div class="row"><input id="cantOther" class="grow" style="width:auto"><button data-a="cantOther">Set</button></div>
      <button class="full ghost" style="margin-top:8px" data-a="close">Cancel</button>`,
  });
}

function editSpModal(code) {
  const sp = getSp(code), own = sp.src === 'K' || sp.src === 'F';
  let layer = sp.layer, native = sp.native || '?', idStatus = sp.idStatus || 'confirmed';
  openModal({
    view: () => `<h3>${own ? 'Edit species' : `<span class="sci">${h(sp.sci)}</span>`}</h3>
      ${own ? `<label>Name</label><input id="es1" value="${h(sp.sci)}"><label>Common name</label><input id="es2" value="${h(sp.common)}">` : `<p class="muted small">${h(sp.common)} · ${h(sp.srcName)}${sp.notes ? ' · ' + h(sp.notes) : ''}</p>`}
      <label>Description / notes</label><input id="es3" value="${h(sp.desc || (own ? sp.notes : db.species[code] && db.species[code].notes) || '')}">
      <label>Layer</label><div class="seg">${LAYERS.map((L) => `<button data-a="esLayer" data-v="${L}" class="${layer === L ? 'on' : ''}">${LAYER_NAME[L]}</button>`).join('')}</div>
      <label>Native status</label><div class="seg">${['N', 'I', '?'].map((v) => `<button data-a="esNative" data-v="${v}" class="${native === v ? 'on' : ''}">${NATIVE_NAME[v]}</button>`).join('')}</div>
      <label>ID status</label><div class="seg">${['confirmed', 'uncertain', 'unknown'].map((v) => `<button data-a="esId" data-v="${v}" class="${idStatus === v ? 'on' : ''}">${v}</button>`).join('')}</div>
      <label><input type="checkbox" id="esC" style="width:auto" ${sp.collected ? 'checked' : ''}> Specimen collected</label>
      <button class="primary full" style="margin-top:10px" data-a="esSave">Save</button>
      <button class="full" style="margin-top:8px" data-a="esResolve">Replace with a species from the list…</button>
      <button class="full ghost" data-a="close">Cancel</button>`,
    set: (k, v) => {
      const keep = ['es1', 'es2', 'es3'].map((id) => $('#' + id) && $('#' + id).value), chk = $('#esC').checked;
      if (k === 'layer') layer = v; else if (k === 'native') native = v; else idStatus = v;
      renderModal(); ['es1', 'es2', 'es3'].forEach((id, i) => { if ($('#' + id)) $('#' + id).value = keep[i] || ''; }); $('#esC').checked = chk;
    },
    save: () => {
      const rec = db.species[code] || { code };
      if (own) { rec.sci = $('#es1').value.trim() || rec.sci; rec.common = $('#es2').value.trim(); }
      const d = $('#es3').value.trim();
      if (sp.src === 'K') { rec.desc = d; rec.notes = d; } else rec.notes = d || (own ? '' : rec.notes);
      if (!own && !d) delete rec.notes;
      Object.assign(rec, { layer, native, idStatus, collected: $('#esC').checked });
      db.species[code] = rec;
      for (const s of db.surveys) if (codesInSurvey(s).includes(code)) touch(s);
      save(); closeModal(); render();
    },
    code,
  });
}

function replaceCode(oldC, newC) {
  for (const t of db.transects) {
    let hit = false;
    for (const p of Object.values(t.points)) {
      const i = p.hits.findIndex((x) => x.code === oldC);
      if (i < 0) continue;
      hit = true;
      if (p.hits.some((x) => x.code === newC)) p.hits.splice(i, 1); else p.hits[i].code = newC;
    }
    if (t.belt && t.belt.includes(oldC)) { t.belt = [...new Set(t.belt.map((c) => (c === oldC ? newC : c)))]; hit = true; }
    if (hit) touch(surveyOf(t));
  }
  const old = db.species[oldC];
  if (old && (old.src === 'K' || old.src === 'F')) {
    // keep a trace of what the field name was, as CNPS asks
    const rec = db.species[newC] || { code: newC };
    rec.notes = [rec.notes, `was ${old.sci}${old.desc ? ' (' + old.desc + ')' : ''}`].filter(Boolean).join('; ');
    if (old.collected) rec.collected = true;
    db.species[newC] = rec;
    delete db.species[oldC];
  }
}

// ---------------- GPS ----------------
function gpsModal(which) {
  const t = T(), thr = Number(db.device.gpsAcc) || 5, NEED_S = 15, NEED_N = 5;
  const st = { all: [], good: [], t0: Date.now(), g0: null, err: '', done: false };
  let watch = null, timer = null;
  const finish = (low) => {
    if (st.done) return;
    const use = low ? [...st.all].sort((a, b) => a.acc - b.acc).slice(0, 5) : st.good;
    if (!use.length) { toast('No GPS fixes yet'); return; }
    st.done = true;
    const avg = (f) => use.reduce((a, x) => a + x[f], 0) / use.length;
    t[which] = { lat: Math.round(avg('lat') * 1e7) / 1e7, lon: Math.round(avg('lon') * 1e7) / 1e7,
      acc: Math.round(avg('acc') * 10) / 10, n: use.length, low: !!low, time: localIso() };
    changed(t); closeModal(); render(); toast(`${which === 'start' ? 'Start' : 'End'} saved${low ? ' (low accuracy)' : ''}`);
  };
  openModal({
    view: () => {
      const last = st.all[st.all.length - 1];
      const goodFor = st.g0 ? Math.floor((Date.now() - st.g0) / 1000) : 0;
      const el = Math.floor((Date.now() - st.t0) / 1000);
      return `<h3>${which === 'start' ? 'Start' : 'End'} location</h3>
        <p class="muted small">Stand at the ${which === 'start' ? '0 m' : 'far'} end of the tape and hold still. Needs ±${thr} m or better for ${NEED_S} s.</p>
        <div class="gpsbig">${last ? '±' + Math.round(last.acc * 10) / 10 + ' m' : 'waiting…'}</div>
        <p style="text-align:center">${st.good.length} good fixes · ${st.g0 ? `${Math.min(goodFor, NEED_S)}/${NEED_S} s` : `${el} s searching`}</p>
        ${st.err ? `<p class="warn small">${h(st.err)}</p>` : ''}
        <button class="full" data-a="gpsLow" ${st.all.length && el >= 20 ? '' : 'disabled'}>Use best available (flagged low accuracy)</button>
        <button class="full ghost" data-a="close">Cancel</button>`;
    },
    onClose: () => { if (watch !== null) navigator.geolocation.clearWatch(watch); clearInterval(timer); },
    finish,
  });
  if (!navigator.geolocation) { st.err = 'This browser has no GPS access.'; renderModal(); return; }
  watch = navigator.geolocation.watchPosition((pos) => {
    const f = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy, t: Date.now() };
    st.all.push(f);
    if (f.acc <= thr) { st.good.push(f); if (!st.g0) st.g0 = f.t; }
    if (st.g0 && Date.now() - st.g0 >= NEED_S * 1000 && st.good.length >= NEED_N) finish(false);
  }, (e) => { st.err = e.code === 1 ? 'Location permission is off for this app. Turn it on in the phone settings.' : e.message; renderModal(); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
  timer = setInterval(() => { if (modal && !st.done) { renderModal(); if (st.g0 && Date.now() - st.g0 >= NEED_S * 1000 && st.good.length >= NEED_N) finish(false); } }, 1000);
}

// ---------------- wake lock ----------------
let wakeLock = null;
async function wake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* not supported or refused */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(ui.screen === 'mark'); });

// ---------------- export ----------------
async function exportSurvey() {
  const s = S(), ts = transectsOf(s);
  const base = `${s.job || 'nojob'}_${db.device.initials}_${s.date}`.replace(/[^\w.-]+/g, '_');
  const xlsx = buildWorkbook(s, ts, getSp), kmz = buildKmz(s, ts);
  const files = [new File([xlsx], base + '.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })];
  if (kmz) files.push(new File([kmz], base + '.kmz', { type: 'application/vnd.google-earth.kmz' }));
  const mark = () => { s.exported = localIso(); if (s.updated > s.exported) s.exported = s.updated; save(); render(); };
  // Both files at once where the phone allows it (iPhone share sheet).
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: base }); mark(); toast('Exported'); return; }
    catch (e) { if (e.name === 'AbortError') { toast('Export cancelled'); return; } }
  }
  // Otherwise one tap per file: two downloads in a row can lose the first one.
  const raw = [{ name: base + '.xlsx', data: xlsx }]; if (kmz) raw.push({ name: base + '.kmz', data: kmz });
  const zipFile = files.length > 1 ? new File([zip(raw)], base + '.zip', { type: 'application/zip' }) : null;
  saveFilesModal(files, zipFile, mark);
}
/** Hand one file to the phone: share sheet if it takes this file type, else a download. False if cancelled. */
async function saveOne(f) {
  if (navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title: f.name }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  download(f, f.name); return true;
}
function saveFilesModal(files, zipFile, mark) {
  const done = new Set();
  const allDone = () => files.every((f) => done.has(f.name));
  const finish = () => { if (!allDone()) { renderModal(); return; } closeModal(); mark(); toast(files.length > 1 ? 'Both files saved' : 'File saved'); };
  openModal({
    view: () => `<h3>Save the export</h3>
      <p class="muted small">This phone takes one file at a time. Tap each file to save it, then put ${files.length > 1 ? 'both' : 'it'} in the project folder.</p>
      ${files.map((f, i) => `<button class="full ${done.has(f.name) ? '' : 'primary'}" style="margin-bottom:6px" data-a="saveFile" data-i="${i}">${done.has(f.name) ? '✓ Saved: ' : 'Save '}${h(f.name)}</button>`).join('')}
      ${zipFile ? `<button class="full" style="margin-bottom:6px" data-a="saveZip">Save both in one zip</button>` : ''}
      <p class="muted small">The survey is marked exported once every file is saved.</p>
      <button class="full ghost" data-a="close">${allDone() ? 'Done' : 'Close'}</button>`,
    saveFile: async (i) => { if (await saveOne(files[i])) { done.add(files[i].name); finish(); } },
    saveZip: async () => { if (await saveOne(zipFile)) { files.forEach((f) => done.add(f.name)); finish(); } },
  });
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

// ---------------- actions ----------------
const A = {
  close: () => closeModal(),
  scrim: (el, ev) => { if (ev.target === el) closeModal(); },
  install: async () => { if (installEvt) { installEvt.prompt(); installEvt = null; render(); } },
  settings: () => { go('settings'); storageInfo(); },
  home: () => go('home'),
  setInitials: () => {
    const v = ($('#initials').value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!v) { toast('Enter your initials'); return; }
    db.device.initials = v; save(); render(); persist();
  },
  newSurvey: () => {
    const prev = [...db.surveys].sort((a, b) => (b.created || '').localeCompare(a.created || ''))[0] || {};
    const s = { id: uid(), job: prev.job || '', site: prev.site || '', date: localIso().slice(0, 10), reader: prev.reader || '',
      recorder: prev.recorder || '', notes: '', created: localIso(), updated: localIso(), exported: null };
    db.surveys.push(s); go('survey', { surveyId: s.id }); persist();
  },
  openSurvey: (el) => go('survey', { surveyId: el.dataset.id }),
  openSurveyBack: () => go('survey'),
  deleteSurvey: () => {
    const s = S(), [cls] = exportState(s);
    if (!confirm(cls === 'ok' ? 'Delete this survey day from the phone? It has been exported.' : 'This survey has NOT been exported since its last change. Delete it anyway? This cannot be undone.')) return;
    db.transects = db.transects.filter((t) => t.surveyId !== s.id); db.surveys = db.surveys.filter((x) => x !== s); go('home');
  },
  newTransect: () => {
    const s = S(), prev = transectsOf(s).slice(-1)[0];
    db.seq.t++;
    const t = { id: `${db.device.initials}-T${db.seq.t}`, num: db.seq.t, surveyId: s.id, community: prev ? prev.community : '',
      length: prev ? prev.length : 50, interval: prev ? prev.interval : 0.5, start: null, end: null, garminStart: '', garminEnd: '',
      notes: '', points: {}, belt: [], created: localIso() };
    db.transects.push(t); touch(s); go('transect', { transectId: t.id });
  },
  openTransect: (el) => go('transect', { transectId: el.dataset.id }),
  openTransectBack: () => go('transect'),
  deleteTransect: () => {
    const t = T();
    if (!confirm(`Delete ${t.id} and its ${Object.keys(t.points).length} recorded marks? This cannot be undone.`)) return;
    db.transects = db.transects.filter((x) => x !== t); touch(surveyOf(t)); go('survey');
  },
  readMarks: () => {
    const t = T();
    if (!(Number(t.length) > 0 && Number(t.interval) > 0)) { toast('Set tape length and interval'); return; }
    go('mark', { mark: firstOpenMark(t) });
  },
  gps: (el) => gpsModal(el.dataset.end),
  gpsLow: () => modal.finish(true),
  toggle: (el) => {
    const t = T(), p = point(t, ui.mark, true), code = el.dataset.code, i = p.hits.findIndex((x) => x.code === code);
    if (i >= 0) p.hits.splice(i, 1); else { p.hits.push({ code, state: 'L', regen: '' }); stamp(p); }
    changed(t); render();
  },
  hit: (el) => hitModal(el.dataset.code),
  hitState: (el) => { modal.hit.state = el.dataset.v; changed(T()); renderModal(); render(); },
  hitRegen: (el) => { modal.hit.regen = el.dataset.v; changed(T()); renderModal(); render(); },
  hitRemove: () => { const p = point(T(), ui.mark); p.hits = p.hits.filter((x) => x !== modal.hit); changed(T()); closeModal(); render(); },
  addHit: () => pickerModal('Add a hit at mark ' + ui.mark, (code) => {
    const t = T(), p = point(t, ui.mark, true);
    if (!p.hits.some((x) => x.code === code)) p.hits.push({ code, state: 'L', regen: '' });
    stamp(p); changed(t); closeModal(); render();
  }),
  addBelt: () => {
    const reopen = modal && modal.view && ui.screen === 'mark';
    pickerModal('Add a belt species', (code) => {
      const t = T(); t.belt = t.belt || [];
      if (!t.belt.includes(code)) t.belt.push(code);
      changed(t); closeModal(); render(); if (reopen) beltModal(); toast('Added to belt');
    });
  },
  rmBelt: (el) => { const t = T(); t.belt = (t.belt || []).filter((c) => c !== el.dataset.code); changed(t); render(); if (modal) renderModal(); },
  beltSheet: () => beltModal(),
  pick: (el) => modal.onPick(el.dataset.code),
  newUnknown: () => { const cb = modal.onPick; speciesFormModal('K', cb); },
  newField: () => { const cb = modal.onPick; speciesFormModal('F', cb); },
  nfLayer: (el) => modal.set('layer', el.dataset.v),
  nfNative: (el) => modal.set('native', el.dataset.v),
  nfSave: () => modal.save(),
  ground: (el) => {
    const t = T(), p = point(t, ui.mark, true);
    p.ground = el.dataset.code; stamp(p); changed(t); render();
  },
  cant: () => cantModal(),
  cantSet: (el) => setCant(el.dataset.v),
  cantOther: () => { const v = ($('#cantOther').value || '').trim(); if (v) setCant(v); },
  uncant: () => { const t = T(), p = point(t, ui.mark); p.cant = ''; changed(t); render(); },
  prev: () => { ui.mark = Math.max(1, ui.mark - 1); save(); render(); window.scrollTo(0, 0); },
  next: () => {
    const t = T(), n = totalMarks(t), p = point(t, ui.mark);
    if (!p || (!p.ground && !p.cant)) return;
    if (ui.mark >= n) { go('transect'); toast(t.end ? 'All marks read' : 'All marks read. Capture the end location.', 3500); return; }
    ui.mark++; save(); render(); window.scrollTo(0, 0);
  },
  markGrid: () => markGridModal(),
  jump: (el) => { ui.mark = Number(el.dataset.k); closeModal(); save(); render(); window.scrollTo(0, 0); },
  openSpecies: () => go('species'),
  editSp: (el) => editSpModal(el.dataset.code),
  esLayer: (el) => modal.set('layer', el.dataset.v),
  esNative: (el) => modal.set('native', el.dataset.v),
  esId: (el) => modal.set('id', el.dataset.v),
  esSave: () => modal.save(),
  esResolve: () => {
    const oldC = modal.code;
    pickerModal(`Replace ${h(spLabel(oldC))} with…`, (newC) => {
      if (newC === oldC) { closeModal(); return; }
      replaceCode(oldC, newC); save(); closeModal(); render(); toast('Replaced everywhere on this phone');
    });
  },
  export: () => exportSurvey(),
  saveFile: (el) => modal && modal.saveFile && modal.saveFile(Number(el.dataset.i)),
  saveZip: () => modal && modal.saveZip && modal.saveZip(),
  backup: () => {
    const f = new File([JSON.stringify(db)], `gather-backup_${db.device.initials}_${localIso().slice(0, 10)}.json`, { type: 'application/json' });
    saveOne(f);
  },
  eraseAll: () => {
    const pending = db.surveys.filter((s) => exportState(s)[0] === 'bad').length;
    if (pending && !confirm(`${pending} survey day(s) have changes that were never exported. Erase anyway?`)) return;
    if (!confirm('Erase every survey, transect and species edit on this phone? This cannot be undone.')) return;
    // keep the device setup and the counters, so transect IDs and unknown codes are never reused on this phone
    const keep = db.device, seq = db.seq; db = blankDb(); db.device = keep; db.seq = seq; ui = db.ui; save(); go('home');
  },
};

function setCant(reason) {
  const t = T(), p = point(t, ui.mark, true);
  if ((p.hits.length || p.ground) && !confirm('This clears the hits and ground code already recorded at this mark. Continue?')) return;
  p.hits = []; p.ground = ''; p.cant = reason; stamp(p); changed(t); closeModal(); render();
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const fn = A[el.dataset.a];
  if (fn) fn(el, ev);
});
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.id === 'spq' && modal && modal.onInput) { modal.onInput(el.value); return; }
  const f = el.dataset && el.dataset.f; if (!f) return;
  const [obj, key] = f.split('.');
  const target = obj === 's' ? S() : obj === 't' ? T() : db.device;
  let v = el.value;
  if (key === 'length' || key === 'interval' || key === 'gpsAcc') v = v === '' ? '' : Number(v);
  if (key === 'initials') v = v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  target[key] = v;
  if (obj === 's') touch(target); else if (obj === 't') touch(surveyOf(target));
  save();
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id !== 'restore' || !ev.target.files[0]) return;
  try {
    const d = JSON.parse(await ev.target.files[0].text());
    if (d.schema !== 'gather-1' || !Array.isArray(d.surveys)) throw new Error('not a Gather backup');
    if (!confirm(`Replace everything on this phone with this backup (${d.surveys.length} survey days)?`)) return;
    db = d; ui = db.ui = { screen: 'home' }; await save(); go('home'); toast('Backup restored');
  } catch (e) { toast('Restore failed: ' + e.message, 4000); }
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target.id === 'spq') { const b = document.querySelector('#spres button[data-a="pick"]'); if (b) b.click(); }
});

async function persist() { try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* ignore */ } }
async function storageInfo() {
  const el = $('#storeinfo'); if (!el) return;
  let txt = '';
  try {
    const p = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    txt = `${p ? 'Protected from automatic clearing.' : 'Not protected: the phone may clear it under storage pressure. Export often.'}`;
    if (est) txt += ` Using ${(est.usage / 1024).toFixed(0)} KB.`;
  } catch (e) { txt = 'Storage status unavailable.'; }
  el.textContent = txt;
}

// ---------------- start ----------------
(async function start() {
  try {
    await IDB.open();
    const d = await IDB.get('db');
    if (d && d.schema === 'gather-1') { db = d; ui = db.ui || (db.ui = { screen: 'home' }); }
  } catch (e) { toast('Storage unavailable: ' + e.message, 6000); }
  render();
  await loadSpecies();
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();

window.__gather = { get db() { return db; }, getSp, searchSpecies, buildWorkbook, calcTransect, A, VERSION };
