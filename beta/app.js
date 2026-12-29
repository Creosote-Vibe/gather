// Gather: point-intercept transects and site visits. See SPEC.md.
import { GROUND, LAYER_NAME, STATE_NAME, NATIVE_NAME, REGEN_NAME, calcTransect, dist, buildWorkbook, buildKmz,
  buildVisitSheets, conditionsLine, GROUP_NAME, DETECT_NAME, SITE_AREA, zip } from './export.js';

const VERSION = '1.1.1-test';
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
      const r = indexedDB.open('gather-test', 1);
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
  return { schema: 'gather-1', device: { initials: '', gpsAcc: 5 }, seq: { t: 0, unk: 0, f: 0, p: 0 },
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
let MASTER = new Map(), MASTER_LIST = [], WILD_LIST = [], speciesReady = false;
let FAM = { plants: {}, common: {} };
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
  try {
    const [wild, fam] = await Promise.all([fetch('wildlife.json').then((r) => r.json()), fetch('families.json').then((r) => r.json())]);
    FAM = fam;
    for (const [code, sci, common, grp, family, alpha, rank] of wild) {
      const s = prep({ code, sci, common, grp, family, alpha, rank: rank || 99999, aliases: [], layer: 'H', native: '?', src: 'W',
        srcName: grp === 'F' ? 'fish list (verify current taxonomy)' : 'wildlife list', notes: '' });
      s._alpha = (alpha || '').toLowerCase();
      MASTER.set(code, s); WILD_LIST.push(s);
    }
    WILD_LIST.sort((a, b) => a.rank - b.rank || a.sci.localeCompare(b.sci));
  } catch (e) { toast('Wildlife list failed to load: ' + e.message, 5000); }
}
const genusOf = (sci) => (sci || '').replace(/[×]/g, '').trim().split(/\s+/)[0];
/** Species record plus group (P plant, F A R B M wildlife), family and family common name. */
function look(code) {
  const sp = getSp(code), grp = sp.grp || 'P';
  const family = sp.family || (grp === 'P' ? FAM.plants[genusOf(sp.sci)] || '' : '');
  return { ...sp, grp, family, famCommon: FAM.common[family] || '' };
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
function scoreOf(s, q, toks, one) {
  if (one && (s.code.toLowerCase() === one || (s._alpha && s._alpha === one))) return 0;
  if (s._sci.startsWith(q) || s._alias.some((a) => a.startsWith(q)) || ((s.src === 'W' || (s.grp && s.grp !== 'P')) && s._com.startsWith(q))) return 1;
  if (one && one.length >= 3 && splitMatch(s, one)) return 2;
  if (toks.every((t) => s._words.some((w) => w.startsWith(t)))) return 3;
  if (q.length >= 4 && (s._sci.includes(q) || s._com.includes(q))) return 4;
  return -1;
}
/** which: 'plant' (transects), 'wild', or 'all' (site visits). */
function searchSpecies(q, limit = 40, which = 'plant') {
  q = q.trim().toLowerCase(); if (!q) return [];
  const toks = q.split(/\s+/), one = toks.length === 1 ? toks[0] : null;
  const wantP = which !== 'wild', wantW = which !== 'plant';
  const own = Object.values(db.species).filter((s) => (s.src === 'F' || s.src === 'K') && ((s.grp || 'P') === 'P' ? wantP : wantW))
    .map((s) => prep({ ...s }));
  const out = [];
  for (const s of [...own, ...(wantP ? MASTER_LIST : []), ...(wantW ? WILD_LIST : [])]) {
    const score = scoreOf(s, q, toks, one);
    if (score >= 0) out.push([score, s]);
  }
  const srcRank = (s) => (s.src === 'F' || s.src === 'K' ? 0 : s.src === 'E' || s.src === 'W' ? 1 : 2);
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
const V = () => { const s = S(); return s && s.visit; };
function visitHasData(v) { return !!(v && ((v.entries || []).length || (v.notes || []).length || (v.points || []).length)); }
function exportState(s) {
  if (!transectsOf(s).length && !visitHasData(s.visit)) return ['', 'Nothing recorded'];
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
  for (const e of (s.visit && s.visit.entries) || []) set.add(e.code);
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
function openModal(m) { if (modal && modal !== m && modal.onClose) modal.onClose(); modal = m; renderModal(); }
function closeModal() { if (modal && modal.onClose) modal.onClose(); modal = null; $('#modal').innerHTML = ''; }

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (ui.screen === 'home') render(); });

// ---------------- screens ----------------
const VIEWS = { home: vHome, settings: vSettings, survey: vSurvey, transect: vTransect, mark: vMark, species: vSpecies, visit: vVisit };
function render() {
  if ((ui.screen === 'survey' || ui.screen === 'species' || ui.screen === 'visit') && !S()) ui.screen = 'home';
  if (ui.screen === 'visit' && !V()) ui.screen = 'survey';
  if ((ui.screen === 'transect' || ui.screen === 'mark') && !T()) ui.screen = S() ? 'survey' : 'home';
  if (ui.screen === 'mark' && !db.device.initials) ui.screen = 'home';
  $('#app').innerHTML = (VIEWS[ui.screen] || vHome)();
  if (ui.screen === 'visit') { const q = $('#vq'); if (q && ui.vq) { q.value = ui.vq; } }
  if (ui.screen === 'settings') storageInfo();
  wake(ui.screen === 'mark');
}

function top(back, title, sub, right = '') {
  return `<div class="top">${back ? `<button class="icon ghost" data-a="${back}" aria-label="Back">‹</button>` : ''}
    <div class="title"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>${right}</div>`;
}

function vHome() {
  let x = `<div class="wrap">${top('', 'Gather test', 'Test copy: separate from the team app', '<button class="icon ghost" data-a="settings" aria-label="Settings">⚙︎</button>')}`;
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
      <div class="muted small">${h(s.date)} · ${n} transect${n === 1 ? '' : 's'}${s.visit ? ' · site visit' : ''}</div></div>`;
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
  <div class="card small muted">Species names: ELMT plant list (Jepson names; California native status and growth habit from Calflora) and USDA PLANTS (public domain). USDA native status covers the lower 48 states and is flagged for checking.
    Wildlife: California birds, mammals, reptiles and amphibians from the fieldkit list, plus a California freshwater fish list (verify current taxonomy). Four-letter bird codes are worked out from the common name, so a few may differ from the official list. Families are filled in automatically: check them before a report uses them.</div>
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
  </div><h2>Site visit</h2>`;
  const v = s.visit;
  if (!v) x += `<button class="primary full" data-a="startVisit">Start site visit</button>
    <p class="muted small" style="margin:4px 2px">Species, notes and GPS points for the whole site, with start and end conditions.</p>`;
  else {
    const c = visitCounts(v);
    x += `<div class="card click" data-a="openVisit"><div class="row"><b class="grow">Site visit</b><span class="badge ${v.ended ? 'ok' : 'blue'}">${v.ended ? 'Ended ' + v.ended.slice(11, 16) : 'In progress'}</span></div>
      <div class="muted small">${c.plants} plants · ${c.wild} wildlife · ${c.notes} notes · ${c.points} points</div></div>`;
  }
  x += `<h2>Transects</h2>`;
  for (const t of ts) {
    const c = calcTransect(t, getSp);
    x += `<div class="card click" data-a="openTransect" data-id="${t.id}"><div class="row"><b class="grow">${h(t.id)} ${t.community ? '· ' + h(t.community) : ''}</b>
      <span class="badge">${c.read}/${totalMarks(t)}</span></div>
      <div class="muted small">plant cover ${pct(c.total)} · native ${pct(c.native)} · bare ${pct(c.bare)} · ${c.beltRich} spp</div></div>`;
  }
  x += `<button class="primary full" data-a="newTransect">+ New transect</button>
  <button class="full" style="margin-top:10px" data-a="openSpecies">Species &amp; unknowns${unk ? ` <span class="badge bad">${unk} unknown</span>` : ''}</button>
  <h2>Export</h2><div class="card"><div class="row"><span class="grow">Excel workbook + KMZ of transect lines and GPS points</span><span class="badge ${cls}">${txt}</span></div>
  <button class="primary full" style="margin-top:10px" data-a="export" ${ts.length || visitHasData(s.visit) ? '' : 'disabled'}>Export</button>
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
      <div class="muted small">${h(sp.common || sp.desc || '')} · ${sp.grp && sp.grp !== 'P' ? GROUP_NAME[sp.grp] : `${LAYER_NAME[sp.layer]} · ${NATIVE_NAME[sp.native || '?']}`}</div></div>${tag}</div>`;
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

function speciesFormModal(kind, onDone, opts = {}) {
  // kind 'K' unknown, 'F' not in list. opts.visit lets the user pick plant or a wildlife group.
  let layer = 'H', native = kind === 'K' ? '?' : '?', collected = false, grp = opts.grp || 'P';
  const groupSeg = () => (opts.visit ? `<label>Group</label><div class="seg wrap6">${'PFARBM'.split('').map((g) => `<button data-a="nfGrp" data-v="${g}" class="${grp === g ? 'on' : ''}">${GROUP_NAME[g]}</button>`).join('')}</div>` : '');
  openModal({
    focus: '#nf1',
    view: () => `<h3>${kind === 'K' ? 'New unknown' : 'Species not in the list'}</h3>
      ${kind === 'K' ? `<label>Field description (what you'd need to recognise it again)</label><input id="nf1" placeholder="e.g. small yellow aster, glandular leaves">`
        : `<label>Scientific name (use parentheses for the unsure part, e.g. Brassica (nigra))</label><input id="nf1" autocapitalize="sentences">
           <label>Common name (optional)</label><input id="nf2">`}
      ${groupSeg()}
      ${kind === 'F' ? '<label>Family (optional; plants fill in from the genus)</label><input id="nf3" autocapitalize="words">' : ''}
      ${grp === 'P' ? `<label>Layer</label><div class="seg">${LAYERS.map((L) => `<button data-a="nfLayer" data-v="${L}" class="${layer === L ? 'on' : ''}">${LAYER_NAME[L]}</button>`).join('')}</div>
      <label>Native status</label><div class="seg">${['N', 'I', '?'].map((v) => `<button data-a="nfNative" data-v="${v}" class="${native === v ? 'on' : ''}">${NATIVE_NAME[v]}</button>`).join('')}</div>` : ''}
      <label><input type="checkbox" id="nfC" style="width:auto" ${collected ? 'checked' : ''}> ${grp === 'P' ? 'Specimen collected' : 'Photo or specimen taken'}</label>
      <button class="primary full" style="margin-top:10px" data-a="nfSave">Add</button>
      <button class="full ghost" data-a="close">Cancel</button>`,
    set: (k, v) => {
      const a = $('#nf1') && $('#nf1').value, b = $('#nf2') && $('#nf2').value, c = $('#nf3') && $('#nf3').value;
      if (k === 'layer') layer = v; else if (k === 'grp') grp = v; else native = v;
      collected = $('#nfC').checked; renderModal();
      if ($('#nf1')) $('#nf1').value = a || ''; if ($('#nf2')) $('#nf2').value = b || ''; if ($('#nf3')) $('#nf3').value = c || '';
    },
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
      sp.grp = grp;
      const fam = $('#nf3') ? $('#nf3').value.trim() : '';
      if (fam) sp.family = fam;
      if (grp !== 'P') { sp.layer = 'H'; sp.native = '?'; }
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
      ${sp.grp && sp.grp !== 'P' ? `<p class="muted small">${GROUP_NAME[sp.grp]}${sp.family ? ' · ' + h(sp.family) : ''}</p>` : `<label>Layer</label><div class="seg">${LAYERS.map((L) => `<button data-a="esLayer" data-v="${L}" class="${layer === L ? 'on' : ''}">${LAYER_NAME[L]}</button>`).join('')}</div>
      <label>Native status</label><div class="seg">${['N', 'I', '?'].map((v) => `<button data-a="esNative" data-v="${v}" class="${native === v ? 'on' : ''}">${NATIVE_NAME[v]}</button>`).join('')}</div>`}
      <label>ID status</label><div class="seg">${['confirmed', 'uncertain', 'unknown'].map((v) => `<button data-a="esId" data-v="${v}" class="${idStatus === v ? 'on' : ''}">${v}</button>`).join('')}</div>
      <label><input type="checkbox" id="esC" style="width:auto" ${sp.collected ? 'checked' : ''}> Specimen collected</label>
      <button class="primary full" style="margin-top:10px" data-a="esSave">Save</button>
      <button class="full" style="margin-top:8px" data-a="esResolve">Replace with a species from the list…</button>
      <button class="full ghost" data-a="close">Cancel</button>`,
    set: (k, v) => {
      const keep = ['es1', 'es2', 'es3'].map((id) => $('#' + id) && $('#' + id).value), chk = $('#esC').checked;
      // (layer and native are ignored for wildlife)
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
  for (const s of db.surveys) {
    const es = (s.visit && s.visit.entries) || [];
    let hit = false;
    for (const e of [...es]) {
      if (e.code !== oldC) continue;
      hit = true;
      const twin = es.find((x) => x !== e && x.code === newC && (x.area || '') === (e.area || ''));
      if (twin) {
        if (e.count !== '' && e.count != null) twin.count = (Number(twin.count) || 0) + Number(e.count);
        if (!twin.pointId) twin.pointId = e.pointId;
        twin.note = [twin.note, e.note].filter(Boolean).join('; ');
        es.splice(es.indexOf(e), 1);
      } else e.code = newC;
    }
    if (hit) touch(s);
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
  const t = T();
  gpsCapture({ title: `${which === 'start' ? 'Start' : 'End'} location`,
    hint: `Stand at the ${which === 'start' ? '0 m' : 'far'} end of the tape and hold still.` }, (fix) => {
    t[which] = fix; changed(t); closeModal(); render(); toast(`${which === 'start' ? 'Start' : 'End'} saved${fix.low ? ' (low accuracy)' : ''}`);
  });
}
/** Average fixes until the accuracy setting is met for 15 s. opts.quick adds a one-tap best single fix. */
function gpsCapture(opts, onFix) {
  const thr = Number(db.device.gpsAcc) || 5, NEED_S = 15, NEED_N = 5;
  const st = { all: [], good: [], t0: Date.now(), g0: null, err: '', done: false };
  let watch = null, timer = null;
  const finish = (low) => {
    if (st.done) return;
    const use = low ? [...st.all].sort((a, b) => a.acc - b.acc).slice(0, 5) : st.good;
    if (!use.length) { toast('No GPS fixes yet'); return; }
    st.done = true;
    const avg = (f) => use.reduce((a, x) => a + x[f], 0) / use.length;
    const fix = { lat: Math.round(avg('lat') * 1e7) / 1e7, lon: Math.round(avg('lon') * 1e7) / 1e7,
      acc: Math.round(avg('acc') * 10) / 10, n: use.length, low: !!low, time: localIso() };
    onFix(fix);
  };
  const quick = () => {
    if (st.done || !st.all.length) return;
    const best = [...st.all].sort((a, b) => a.acc - b.acc)[0];
    st.done = true;
    onFix({ lat: Math.round(best.lat * 1e7) / 1e7, lon: Math.round(best.lon * 1e7) / 1e7, acc: Math.round(best.acc * 10) / 10,
      n: 1, low: best.acc > thr, time: localIso() });
  };
  openModal({
    view: () => {
      const last = st.all[st.all.length - 1];
      const goodFor = st.g0 ? Math.floor((Date.now() - st.g0) / 1000) : 0;
      const el = Math.floor((Date.now() - st.t0) / 1000);
      return `<h3>${h(opts.title)}</h3>
        <p class="muted small">${h(opts.hint || 'Hold still.')} Needs ±${thr} m or better for ${NEED_S} s.</p>
        <div class="gpsbig">${last ? '±' + Math.round(last.acc * 10) / 10 + ' m' : 'waiting…'}</div>
        <p style="text-align:center">${st.good.length} good fixes · ${st.g0 ? `${Math.min(goodFor, NEED_S)}/${NEED_S} s` : `${el} s searching`}</p>
        ${st.err ? `<p class="warn small">${h(st.err)}</p>` : ''}
        ${opts.quick ? `<button class="full" style="margin-bottom:6px" data-a="gpsQuick" ${st.all.length ? '' : 'disabled'}>Quick fix: use the best single reading now${last && last.acc > thr ? ' (flagged low)' : ''}</button>` : ''}
        <button class="full" data-a="gpsLow" ${st.all.length && el >= 20 ? '' : 'disabled'}>Use best available (flagged low accuracy)</button>
        <button class="full ghost" data-a="close">Cancel</button>`;
    },
    onClose: () => { if (watch !== null) navigator.geolocation.clearWatch(watch); clearInterval(timer); },
    finish, quick,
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

// ---------------- site visit ----------------
const DETECTS = ['seen', 'heard', 'flyover', 'sign'];
const SIGNS = ['track', 'scat', 'burrow', 'nest', 'carcass', 'other'];
const STAGES_W = ['adult', 'juvenile', 'young', 'egg'];
const STAGES_P = ['vegetative', 'flowering', 'fruiting', 'dormant or dead'];
const NOTE_TAGS = ['disturbance', 'land use', 'soils', 'hydrology / drainage', 'burrow', 'nest', 'trash / dumping', 'access'];
const nowHM = () => localIso().slice(11, 16);
const withHM = (date, hm) => `${date || localIso().slice(0, 10)}T${hm || nowHM()}:00`;
function visitCounts(v) {
  const es = v.entries || [];
  return { plants: new Set(es.filter((e) => look(e.code).grp === 'P').map((e) => e.code)).size,
    wild: new Set(es.filter((e) => look(e.code).grp !== 'P').map((e) => e.code)).size,
    notes: (v.notes || []).length, points: (v.points || []).length };
}
const areaLabel = (a) => a || SITE_AREA;
function visitChanged() { touch(S()); save(); }
function pointFor(v, id) { return id ? (v.points || []).find((p) => p.id === id) : null; }
function pointText(v, p) {
  if (!p.ref) return p.note || '';
  if (p.ref.type === 'entry') { const e = v.entries.find((x) => x.id === p.ref.id); if (e) { const sp = look(e.code); return sp.sci + (sp.common ? ` (${sp.common})` : ''); } }
  if (p.ref.type === 'note') { const n = v.notes.find((x) => x.id === p.ref.id); if (n) return (n.text || '').slice(0, 80); }
  return p.note || '';
}
function condLine(c) {
  if (!c) return '';
  return [c.temp !== '' && c.temp != null ? `${c.temp} °F` : '', c.wind ? `wind ${c.wind} mph` : '', c.cloud !== '' && c.cloud != null ? `${c.cloud}% cloud` : ''].filter(Boolean).join(', ');
}

function vVisit() {
  const s = S(), v = s.visit, c = visitCounts(v), f = ui.vf || 'all';
  const items = [
    ...v.entries.map((e) => ({ t: e.time, k: 'e', o: e })),
    ...v.notes.map((n) => ({ t: n.time, k: 'n', o: n })),
    ...v.points.filter((p) => !p.ref).map((p) => ({ t: p.time, k: 'p', o: p })),
  ].sort((a, b) => (b.t || '').localeCompare(a.t || ''));
  const many = (v.areas || []).length > 0;
  let x = `<div class="wrap">${top('openSurveyBack', 'Site visit', h(s.job) + ' · ' + h(s.date), `<button class="small" data-a="endVisit">${v.ended ? 'Ended' : 'End visit'}</button>`)}
  <div class="vbar">
    <div class="row"><input id="vq" class="grow" style="width:auto" placeholder="${f === 'wild' ? 'common name, 4-letter code, or genus' : f === 'plant' ? 'name or shorthand like isme' : 'species, common name, or code'}" autocomplete="off" autocapitalize="none"></div>
    <div class="row" style="margin-top:6px"><div class="seg grow">${[['all', 'All'], ['plant', 'Plants'], ['wild', 'Wildlife']].map(([k, l]) => `<button class="small ${f === k ? 'on' : ''}" data-a="vFilter" data-v="${k}">${l}</button>`).join('')}</div>
      <button class="small" data-a="areaPick">Area: <b>${h(areaLabel(v.cur))}</b> ▾</button></div>
    <div class="results" id="vres">${visitResults()}</div>
  </div>
  <div class="small muted click" data-a="editStart" style="margin:6px 2px">Started ${h((v.started || '').slice(11, 16))}${condLine(v.startCond) ? ' · ' + h(condLine(v.startCond)) : ''}${v.surveyors ? ' · ' + h(v.surveyors) : ''} <u>edit</u></div>
  <div class="row small muted" style="margin:0 2px">${c.plants} plants · ${c.wild} wildlife · ${c.notes} notes · ${c.points} points</div>
  <div class="card list">`;
  if (!items.length) x += '<p class="muted small">Search above to add a species. Notes and GPS points use the buttons at the bottom.</p>';
  for (const it of items) {
    if (it.k === 'e') {
      const e = it.o, sp = look(e.code), p = pointFor(v, e.pointId);
      const wild = sp.grp !== 'P';
      const bits = [wild ? h(sp.common) : h(sp.common || sp.desc || ''), e.count !== '' && e.count != null ? '×' + h(e.count) : '',
        wild && e.detect ? DETECT_NAME[e.detect] + (e.detect === 'sign' && e.sign ? ': ' + h(e.sign) : '') : '', e.stage ? h(e.stage) : '',
        many ? h(areaLabel(e.area)) : ''].filter(Boolean).join(' · ');
      const st = e.idStatus || sp.idStatus;
      x += `<div class="it click" data-a="editEntry" data-id="${e.id}"><div class="grow"><span class="sci">${h(sp.sci)}</span>
        <div class="muted small">${bits}${e.note ? ' · ' + h(e.note) : ''}</div></div>
        ${st === 'unknown' ? '<span class="badge bad">unknown</span>' : st === 'uncertain' ? '<span class="badge blue">uncertain</span>' : ''}
        ${p ? `<span class="badge ${p.low ? 'bad' : 'ok'}">${h(p.label)}</span>` : ''}<span class="badge">${wild ? GROUP_NAME[sp.grp] : 'Plant'}</span></div>`;
    } else if (it.k === 'n') {
      const n = it.o, p = pointFor(v, n.pointId);
      x += `<div class="it click" data-a="editNote" data-id="${n.id}"><div class="grow">${h((n.text || '').slice(0, 140))}${(n.text || '').length > 140 ? '…' : ''}
        <div class="muted small">${[(n.tags || []).join(', '), many ? h(areaLabel(n.area)) : '', (n.time || '').slice(11, 16)].filter(Boolean).join(' · ')}</div></div>
        ${p ? `<span class="badge ${p.low ? 'bad' : 'ok'}">${h(p.label)}</span>` : ''}<span class="badge">Note</span></div>`;
    } else {
      const p = it.o;
      x += `<div class="it click" data-a="editPoint" data-id="${p.id}"><div class="grow"><b>${h(p.label)}</b> ${p.note ? h(p.note) : ''}
        <div class="muted small">±${p.acc} m${p.garmin ? ' · Garmin ' + h(p.garmin) : ''}${many ? ' · ' + h(areaLabel(p.area)) : ''} · ${(p.time || '').slice(11, 16)}</div></div>
        <span class="badge ${p.low ? 'bad' : 'ok'}">Point</span></div>`;
    }
  }
  x += `</div></div>
  <div class="vfoot"><div class="grid"><button data-a="addNote">+ Note</button><button data-a="dropPoint">Drop point</button></div></div>`;
  return x;
}

function visitResults() {
  const q = ui.vq || '';
  if (!q.trim()) return '';
  if (!speciesReady) return '<p class="muted small">Species list is loading…</p>';
  const r = searchSpecies(q, 30, ui.vf || 'all');
  const extra = `<div class="two" style="margin-top:4px"><button class="small" data-a="vUnknown">+ Unknown…</button><button class="small" data-a="vField">+ Not in list…</button></div>`;
  if (!r.length) return '<p class="muted small">No match. Use Unknown or Not in list.</p>' + extra;
  return r.map((sp) => {
    const g = sp.grp || 'P';
    const own = sp.src === 'K' || sp.src === 'F' ? ' · this phone' : '';
    if (g !== 'P') return `<button data-a="vPick" data-code="${h(sp.code)}"><b>${h(sp.common || sp.sci)}</b>${sp.alpha ? ` <span class="badge">${h(sp.alpha)}</span>` : ''}
      <div class="m"><span class="sci">${h(sp.sci)}</span> · ${GROUP_NAME[g]}${own}</div></button>`;
    return `<button data-a="vPick" data-code="${h(sp.code)}"><span class="sci">${h(sp.sci)}</span>
      <div class="m">${h(sp.common || sp.desc || '')} · Plant · ${NATIVE_NAME[sp.native] || 'Unknown'}${sp.src === 'U' ? ' (USDA, verify)' : ''}${own}</div>
      ${sp.see ? `<div class="m warn">Older name. The ELMT list uses <i>${h(sp.see)}</i>: pick that instead.</div>` : ''}</button>`;
  }).join('') + extra;
}

function addEntry(code) {
  const v = V(), sp = look(code), wild = sp.grp !== 'P';
  const same = v.entries.find((e) => e.code === code && (e.area || '') === (v.cur || ''));
  ui.vq = '';
  if (same) {
    if (wild) { same.count = (Number(same.count) || 0) + 1; same.time = localIso(); visitChanged(); render(); toast(`${sp.common || sp.sci} ×${same.count}`); }
    else { render(); toast(`Already listed in ${areaLabel(v.cur)}`); }
    return;
  }
  const e = { id: uid(), code, area: v.cur || '', count: wild ? 1 : '', detect: wild ? 'seen' : '', sign: '', stage: '', idStatus: '',
    note: '', pointId: null, time: localIso() };
  v.entries.push(e); visitChanged(); render(); toast(`Added ${wild ? sp.common || sp.sci : sp.sci}. Tap it for details.`);
}

function areaSelect(cur) {
  const v = V();
  if (!(v.areas || []).length) return '';
  return `<label>Area</label><div class="seg wrap6">${[SITE_AREA, ...v.areas.map((a) => a.name)].map((n) => {
    const val = n === SITE_AREA ? '' : n;
    return `<button data-a="mArea" data-v="${h(val)}" class="${(cur || '') === val ? 'on' : ''}">${h(n)}</button>`;
  }).join('')}</div>`;
}

function entryModal(id) {
  const v = V(), e = v.entries.find((x) => x.id === id); if (!e) return;
  const sp = look(e.code), wild = sp.grp !== 'P';
  openModal({
    entry: e,
    view: () => {
      const p = pointFor(v, e.pointId);
      const seg = (act, list, cur, names) => `<div class="seg wrap6">${list.map((k) => `<button data-a="${act}" data-v="${h(k)}" class="${cur === k ? 'on' : ''}">${names ? names[k] : h(k)}</button>`).join('')}</div>`;
      return `<h3>${wild ? `${h(sp.common)} <span class="sci small muted">${h(sp.sci)}</span>` : `<span class="sci">${h(sp.sci)}</span> <span class="muted small">${h(sp.common || sp.desc || '')}</span>`}</h3>
      <p class="muted small" style="margin-top:-6px">${wild ? GROUP_NAME[sp.grp] : 'Plant'}${sp.family ? ' · ' + h(sp.family) : ''}${sp.alpha ? ' · ' + h(sp.alpha) : ''}</p>
      <label>Count</label><div class="row"><button data-a="eCount" data-v="-1">−</button><input data-f="e.count" type="number" inputmode="numeric" class="grow" style="width:auto" value="${h(e.count)}"><button data-a="eCount" data-v="1">+</button></div>
      ${wild ? `<label>Detection</label>${seg('eDetect', DETECTS.filter((d) => d !== 'flyover' || sp.grp === 'B'), e.detect, DETECT_NAME)}
        ${e.detect === 'sign' ? `<label>Sign</label>${seg('eSign', SIGNS, e.sign)}` : ''}
        <label>Life stage</label>${seg('eStage', STAGES_W, e.stage)}` : `<label>Phenology</label>${seg('eStage', STAGES_P, e.stage)}`}
      <label>ID</label>${seg('eId', ['confirmed', 'uncertain', ...(sp.src === 'K' ? ['unknown'] : [])], e.idStatus || sp.idStatus || 'confirmed')}
      ${areaSelect(e.area)}
      <label>Note</label><input data-f="e.note" value="${h(e.note)}" placeholder="e.g. pair, under the bridge">
      <label>GPS point</label>${p ? `<div class="row"><span class="grow small">${h(p.label)} · ±${p.acc} m${p.low ? ' <span class="badge bad">LOW</span>' : ''}</span><button class="small" data-a="ePointRm">Remove</button></div>`
        : '<button class="full" data-a="ePoint">Add a GPS point for this record</button>'}
      ${sp.src === 'K' || sp.src === 'F' ? '<button class="full" style="margin-top:8px" data-a="eFix">Edit or resolve this species…</button>' : ''}
      <div class="two" style="margin-top:14px"><button class="danger" data-a="eRemove">Remove</button><button class="primary" data-a="close">Done</button></div>`;
    },
    onClose: () => render(),
  });
}

function noteModal(id) {
  const v = V(), old = id ? v.notes.find((x) => x.id === id) : null;
  const tags = new Set(old ? old.tags : []);
  let area = old ? old.area : (v.cur || ''), withPoint = false;
  openModal({
    focus: old ? null : '#nt',
    view: () => `<h3>${old ? 'Edit note' : 'New note'}</h3>
      <textarea id="nt" placeholder="What you saw: disturbance, land use, soils, drainage, access…">${h(old ? old.text : '')}</textarea>
      <div class="chips" style="margin-top:8px">${NOTE_TAGS.map((t) => `<button class="small ${tags.has(t) ? 'on' : ''}" data-a="nTag" data-v="${h(t)}">${h(t)}</button>`).join('')}</div>
      ${areaSelect(area)}
      ${old ? (pointFor(v, old.pointId) ? `<p class="small">Point ${h(pointFor(v, old.pointId).label)} <button class="small" data-a="nPointRm">Remove point</button></p>` : '<button class="full" style="margin-top:8px" data-a="nPointAdd">Add a GPS point</button>')
        : `<label><input type="checkbox" id="nP" style="width:auto" ${withPoint ? 'checked' : ''}> Take a GPS point with this note</label>`}
      <button class="primary full" style="margin-top:10px" data-a="nSave">Save note</button>
      ${old ? '<button class="danger full" style="margin-top:8px" data-a="nRemove">Delete note</button>' : ''}
      <button class="full ghost" data-a="close">Cancel</button>`,
    keep: () => { const t = $('#nt') && $('#nt').value; const c = $('#nP') && $('#nP').checked; return () => { if ($('#nt')) $('#nt').value = t || ''; if ($('#nP')) $('#nP').checked = !!c; }; },
    tag: (t) => { if (tags.has(t)) tags.delete(t); else tags.add(t); },
    setArea: (a) => { area = a; },
    save: () => {
      const text = ($('#nt').value || '').trim();
      if (!text && !tags.size) { toast('Write a note or pick a tag'); return null; }
      const n = old || { id: uid(), time: localIso(), pointId: null };
      Object.assign(n, { text, tags: [...tags], area });
      if (!old) v.notes.push(n);
      withPoint = !old && $('#nP') && $('#nP').checked;
      visitChanged();
      return { n, withPoint };
    },
    old,
  });
}

/** Capture a point for the current visit and link it to an entry or note (ref) if given. */
function capturePoint(ref, area, then) {
  const v = V();
  gpsCapture({ title: 'GPS point', hint: 'Stand at the spot.', quick: true }, (fix) => {
    closeModal();
    db.seq.p = (db.seq.p || 0) + 1;
    const p = { id: uid(), label: `${db.device.initials}-P${db.seq.p}`, ...fix, garmin: '', note: '', area: area || '', ref: ref || null };
    v.points.push(p);
    if (ref && ref.type === 'entry') { const e = v.entries.find((x) => x.id === ref.id); if (e) e.pointId = p.id; }
    if (ref && ref.type === 'note') { const n = v.notes.find((x) => x.id === ref.id); if (n) n.pointId = p.id; }
    visitChanged(); render();
    toast(`${p.label} saved${p.low ? ' (low accuracy)' : ''}`);
    if (then) then(p);
  });
}
function removePoint(id) {
  const v = V();
  v.points = v.points.filter((p) => p.id !== id);
  for (const e of v.entries) if (e.pointId === id) e.pointId = null;
  for (const n of v.notes) if (n.pointId === id) n.pointId = null;
  visitChanged();
}

function pointModal(id) {
  const v = V(), p = v.points.find((x) => x.id === id); if (!p) return;
  openModal({
    view: () => `<h3>Point ${h(p.label)}</h3>
      <p class="small">${p.lat.toFixed(6)}, ${p.lon.toFixed(6)} <span class="badge ${p.low ? 'bad' : 'ok'}">±${p.acc} m · ${p.n} fix${p.n === 1 ? '' : 'es'}${p.low ? ' · LOW' : ''}</span></p>
      ${p.ref ? `<p class="muted small">For: ${h(pointText(v, p))}</p>` : ''}
      <label>Label</label><input data-f="p.label" value="${h(p.label)}">
      <label>What it marks (optional)</label><input data-f="p.note" value="${h(p.note)}" placeholder="e.g. culvert outlet, photo station 3">
      <label>Garmin waypoint (optional)</label><input data-f="p.garmin" value="${h(p.garmin)}" placeholder="e.g. 0412">
      ${areaSelect(p.area)}
      <div class="two" style="margin-top:14px"><button class="danger" data-a="pRemove">Delete point</button><button class="primary" data-a="close">Done</button></div>`,
    point: p,
    onClose: () => render(),
  });
}

function areaModal() {
  const v = V();
  openModal({
    view: () => `<h3>Area</h3>
      <p class="muted small">Optional. Everything goes in Site unless you pick an area. New records use the area picked here.</p>
      <div class="list">${[{ name: SITE_AREA, desc: 'whole site' }, ...(v.areas || [])].map((a) => {
        const val = a.name === SITE_AREA ? '' : a.name;
        return `<div class="it"><button class="grow ${(v.cur || '') === val ? 'primary' : ''}" style="text-align:left" data-a="areaSet" data-v="${h(val)}">${h(a.name)}<div class="small" style="opacity:.8">${h(a.desc || '')}</div></button>
          ${val ? `<button class="small" data-a="areaRm" data-v="${h(val)}">✕</button>` : ''}</div>`;
      }).join('')}</div>
      <label>New area</label><input id="an" placeholder="e.g. North drainage, Polygon B">
      <label>Description (optional)</label><input id="ad" placeholder="e.g. disturbed annual grassland">
      <button class="full" style="margin-top:8px" data-a="areaAdd">Add and use this area</button>
      <button class="full ghost" data-a="close">Close</button>`,
  });
}

function condForm(c, prefix) {
  return `<div class="three"><div><label>Temp (°F)</label><input id="${prefix}t" type="number" inputmode="decimal" value="${h(c.temp)}"></div>
    <div><label>Wind (mph)</label><input id="${prefix}w" inputmode="text" placeholder="0-3" value="${h(c.wind)}"></div>
    <div><label>Cloud (%)</label><input id="${prefix}c" type="number" inputmode="numeric" value="${h(c.cloud)}"></div></div>`;
}
const readCond = (prefix) => ({ temp: $('#' + prefix + 't').value.trim(), wind: $('#' + prefix + 'w').value.trim(), cloud: $('#' + prefix + 'c').value.trim() });

function startVisitModal() {
  const s = S(), v = s.visit;
  const c = (v && v.startCond) || { temp: '', wind: '', cloud: '' };
  const who = v ? v.surveyors : [s.reader, s.recorder].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ');
  openModal({
    view: () => `<h3>${v ? 'Start of visit' : 'Start site visit'}</h3>
      <label>Surveyors</label><input id="vs" value="${h(who)}" placeholder="e.g. A. Mestas, J. Doe">
      <label>Start time</label><input id="vtm" type="time" value="${h(v ? (v.started || '').slice(11, 16) : nowHM())}">
      ${condForm(c, 'sc')}
      <button class="primary full" style="margin-top:12px" data-a="visitStartSave">${v ? 'Save' : 'Start'}</button>
      <button class="full ghost" data-a="close">Cancel</button>`,
  });
}

function endVisitModal() {
  const s = S(), v = s.visit;
  const c = v.endCond || { temp: '', wind: '', cloud: '' };
  const unk = v.entries.filter((e) => (e.idStatus || look(e.code).idStatus) === 'unknown');
  const unc = v.entries.filter((e) => (e.idStatus || look(e.code).idStatus) === 'uncertain');
  const low = v.points.filter((p) => p.low);
  const checks = [
    unk.length ? `${unk.length} unknown species still to resolve (Species &amp; unknowns, on the survey screen)` : '',
    unc.length ? `${unc.length} record${unc.length === 1 ? '' : 's'} marked uncertain, left out of the Compendium` : '',
    low.length ? `${low.length} GPS point${low.length === 1 ? '' : 's'} below the accuracy setting: ${low.map((p) => h(p.label)).join(', ')}` : '',
    !v.startCond || v.startCond.temp === '' ? 'No start temperature' : '',
  ].filter(Boolean);
  openModal({
    view: () => `<h3>End of visit</h3>
      <label>End time</label><input id="vte" type="time" value="${h(v.ended ? v.ended.slice(11, 16) : nowHM())}">
      ${condForm(c, 'ec')}
      ${checks.length ? `<div class="notice"><b>Before you leave</b><ul style="margin:6px 0 0 18px;padding:0">${checks.map((t) => `<li>${t}</li>`).join('')}</ul></div>` : '<p class="small muted">Nothing left to check.</p>'}
      <button class="primary full" style="margin-top:12px" data-a="visitEndSave">${v.ended ? 'Save' : 'End visit'}</button>
      ${v.ended ? '<p class="muted small">You can keep adding records after the visit ends; the end time stays as saved.</p>' : ''}
      <button class="full ghost" data-a="close">Cancel</button>
      <button class="danger full" style="margin-top:14px" data-a="visitDelete">Delete this site visit</button>`,
  });
}

function sitePointsFor(v) {
  return (v.points || []).map((p) => {
    const kind = p.ref ? (p.ref.type === 'entry' ? 'species' : 'note') : 'point';
    const forText = p.ref ? pointText(v, p) : (p.note || '');
    return { ...p, kind, forText, area: p.area || '' };
  });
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
  const extra = s.visit ? buildVisitSheets(s, s.visit, look, { version: VERSION, initials: db.device.initials }) : [];
  const xlsx = buildWorkbook(s, ts, getSp, extra), kmz = buildKmz(s, ts, s.visit ? sitePointsFor(s.visit) : []);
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
  // ---- site visit ----
  startVisit: () => startVisitModal(),
  editStart: () => startVisitModal(),
  visitStartSave: () => {
    const s = S(), c = readCond('sc'), hm = $('#vtm').value || nowHM(), who = $('#vs').value.trim();
    if (!s.visit) {
      s.visit = { started: withHM(s.date, hm), ended: null, surveyors: who, startCond: c, endCond: null, cur: '', areas: [], entries: [], notes: [], points: [] };
      touch(s); closeModal(); go('visit', { vq: '', vf: ui.vf || 'all' }); persist(); return;
    }
    Object.assign(s.visit, { started: withHM(s.date, hm), surveyors: who, startCond: c }); visitChanged(); closeModal(); render();
  },
  openVisit: () => go('visit', { vq: '' }),
  endVisit: () => endVisitModal(),
  visitEndSave: () => {
    const v = V(); v.endCond = readCond('ec'); v.ended = withHM(S().date, $('#vte').value || nowHM());
    visitChanged(); closeModal(); render(); toast('Visit ended. Export from the survey screen.', 3000);
  },
  visitDelete: () => {
    const s = S(), v = s.visit, c = visitCounts(v);
    if (!confirm(`Delete this site visit (${c.plants + c.wild} species, ${c.notes} notes, ${c.points} points)? This cannot be undone.`)) return;
    delete s.visit; touch(s); go('survey');
  },
  vFilter: (el) => { ui.vf = el.dataset.v; save(); render(); const q = $('#vq'); if (q && ui.vq) q.focus(); },
  vPick: (el) => addEntry(el.dataset.code),
  vUnknown: () => speciesFormModal('K', (code) => { closeModal(); addEntry(code); }, { visit: true, grp: ui.vf === 'wild' ? 'B' : 'P' }),
  vField: () => speciesFormModal('F', (code) => { closeModal(); addEntry(code); }, { visit: true, grp: ui.vf === 'wild' ? 'B' : 'P' }),
  nfGrp: (el) => modal.set('grp', el.dataset.v),
  areaPick: () => areaModal(),
  areaSet: (el) => { V().cur = el.dataset.v; visitChanged(); closeModal(); render(); },
  areaAdd: () => {
    const v = V(), name = ($('#an').value || '').trim(), desc = ($('#ad').value || '').trim();
    if (!name) { toast('Name the area'); return; }
    if (name.toLowerCase() === SITE_AREA.toLowerCase() || v.areas.some((a) => a.name.toLowerCase() === name.toLowerCase())) { toast('That area already exists'); return; }
    v.areas.push({ name, desc }); v.cur = name; visitChanged(); closeModal(); render(); toast(`Now recording in ${name}`);
  },
  areaRm: (el) => {
    const v = V(), name = el.dataset.v;
    const used = v.entries.some((e) => e.area === name) || v.notes.some((n) => n.area === name) || v.points.some((p) => p.area === name);
    if (used && !confirm(`Records in ${name} will move to ${SITE_AREA}. Remove the area?`)) return;
    for (const list of [v.entries, v.notes, v.points]) for (const r of list) if (r.area === name) r.area = '';
    v.areas = v.areas.filter((a) => a.name !== name); if (v.cur === name) v.cur = '';
    visitChanged(); renderModal(); render();
  },
  mArea: (el) => {
    const a = el.dataset.v;
    if (modal.entry) { modal.entry.area = a; visitChanged(); renderModal(); }
    else if (modal.point) { modal.point.area = a; visitChanged(); renderModal(); }
    else if (modal.setArea) { const r = modal.keep(); modal.setArea(a); renderModal(); r(); }
  },
  editEntry: (el) => entryModal(el.dataset.id),
  eCount: (el) => { const e = modal.entry; e.count = Math.max(0, (Number(e.count) || 0) + Number(el.dataset.v)); visitChanged(); renderModal(); },
  eDetect: (el) => { const e = modal.entry; e.detect = el.dataset.v; if (e.detect !== 'sign') e.sign = ''; visitChanged(); renderModal(); },
  eSign: (el) => { modal.entry.sign = modal.entry.sign === el.dataset.v ? '' : el.dataset.v; visitChanged(); renderModal(); },
  eStage: (el) => { modal.entry.stage = modal.entry.stage === el.dataset.v ? '' : el.dataset.v; visitChanged(); renderModal(); },
  eId: (el) => { const e = modal.entry, sp = look(e.code); e.idStatus = el.dataset.v === (sp.idStatus || 'confirmed') ? '' : el.dataset.v; visitChanged(); renderModal(); },
  ePoint: () => { const e = modal.entry; capturePoint({ type: 'entry', id: e.id }, e.area, () => entryModal(e.id)); },
  ePointRm: () => { removePoint(modal.entry.pointId); renderModal(); },
  eFix: () => { const code = modal.entry.code; closeModal(); editSpModal(code); },
  eRemove: () => {
    const v = V(), e = modal.entry;
    if (e.pointId && !confirm('This also deletes its GPS point. Remove the record?')) return;
    if (e.pointId) removePoint(e.pointId);
    v.entries = v.entries.filter((x) => x !== e); visitChanged(); closeModal(); render();
  },
  addNote: () => noteModal(null),
  editNote: (el) => noteModal(el.dataset.id),
  nTag: (el) => { const r = modal.keep(); modal.tag(el.dataset.v); renderModal(); r(); },
  nSave: () => {
    const res = modal.save(); if (!res) return;
    closeModal(); render();
    if (res.withPoint) capturePoint({ type: 'note', id: res.n.id }, res.n.area);
    else toast('Note saved');
  },
  nPointAdd: () => { const n = modal.old; capturePoint({ type: 'note', id: n.id }, n.area, () => noteModal(n.id)); },
  nPointRm: () => { const r = modal.keep(); removePoint(modal.old.pointId); renderModal(); r(); },
  nRemove: () => {
    const v = V(), n = modal.old;
    if (!confirm('Delete this note' + (n.pointId ? ' and its GPS point' : '') + '?')) return;
    if (n.pointId) removePoint(n.pointId);
    v.notes = v.notes.filter((x) => x !== n); visitChanged(); closeModal(); render();
  },
  dropPoint: () => capturePoint(null, V().cur, (p) => pointModal(p.id)),
  editPoint: (el) => pointModal(el.dataset.id),
  pRemove: () => {
    if (!confirm(`Delete point ${modal.point.label}?`)) return;
    removePoint(modal.point.id); closeModal(); render();
  },
  gpsQuick: () => modal.quick(),
  backup: () => {
    const f = new File([JSON.stringify(db)], `gather-test-backup_${db.device.initials}_${localIso().slice(0, 10)}.json`, { type: 'application/json' });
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
  if (el.id === 'vq') { ui.vq = el.value; const r = $('#vres'); if (r) r.innerHTML = visitResults(); return; }
  const f = el.dataset && el.dataset.f; if (!f) return;
  const [obj, key] = f.split('.');
  if (obj === 'e' || obj === 'p') {
    const rec = obj === 'e' ? modal && modal.entry : modal && modal.point; if (!rec) return;
    rec[key] = key === 'count' ? (el.value === '' ? '' : Math.max(0, Number(el.value) || 0)) : el.value;
    visitChanged(); return;
  }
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
  if (ev.key === 'Enter' && ev.target.id === 'vq') { const b = document.querySelector('#vres button[data-a="vPick"]'); if (b) b.click(); }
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
