// Gather: calculations, Excel workbook, KMZ and zip writer. No dependencies.
// The calc model here mirrors the workbook formulas exactly. The cached values written into
// the .xlsx come from it, and so do the live numbers on the phone.

export const GROUND = [
  ['S', 'bare soil'], ['G', 'gravel'], ['R', 'rock'], ['BR', 'bedrock'],
  ['L', 'litter'], ['EL', 'embedded litter'], ['D', 'duff'], ['WD', 'woody debris'],
  ['M', 'moss'], ['LC', 'lichen / crust'], ['PB', 'plant base'], ['W', 'water'],
];
export const LAYER_NAME = { T: 'Tree', S: 'Shrub', H: 'Herb', R: 'Regen tree' };
export const LAYER_CODE = { Tree: 'T', Shrub: 'S', Herb: 'H' };
export const STATE_NAME = { L: 'live', D: 'dried', X: 'dead' };
export const NATIVE_NAME = { N: 'Native', I: 'Non-native', '?': 'Unknown' };
export const REGEN_NAME = { E: 'seedling', A: 'sapling' };

// ---------- calc model ----------

/** Marks that count: a ground code recorded and not marked can't-read. */
export function readMarks(t) {
  return Object.keys(t.points).map(Number).sort((a, b) => a - b)
    .filter((k) => { const p = t.points[k]; return p && !p.cant && p.ground; });
}

export function hitLayer(h, sp) { return h.regen ? 'R' : (sp && sp.layer) || 'H'; }

/** One row per hit on a read mark, in workbook order, with the same flags as the Hits sheet. */
export function hitRows(transects, getSp, opt) {
  const rows = [];
  for (const t of transects) {
    const seenSpL = new Set(), seenPlant = new Set(), seenN = new Set(), seenI = new Set();
    for (const k of readMarks(t)) {
      const p = t.points[k];
      for (const h of p.hits) {
        const sp = getSp(h.code);
        const layer = hitLayer(h, sp);
        const native = (sp && sp.native) || '?';
        const counts = h.state === 'L' || (h.state === 'D' && opt.dried) || (h.state === 'X' && opt.dead) ? 1 : 0;
        const kSpL = k + '|' + h.code + '|' + layer;
        const K = counts && !seenSpL.has(kSpL) ? 1 : 0; if (K) seenSpL.add(kSpL);
        const L = counts && !seenPlant.has(k) ? 1 : 0; if (L) seenPlant.add(k);
        const M = counts && native === 'N' && !seenN.has(k) ? 1 : 0; if (M) seenN.add(k);
        const N = counts && native === 'I' && !seenI.has(k) ? 1 : 0; if (N) seenI.add(k);
        rows.push({ t, mark: k, dist: dist(t, k), h, sp, layer, native, J: counts, K, L, M, N });
      }
    }
  }
  return rows;
}

export function dist(t, k) {
  const p = t.points[k];
  if (p && typeof p.dist === 'number') return p.dist;
  return round(k * (Number(t.interval) || 0.5), 3);
}
function round(x, d) { const f = 10 ** d; return Math.round(x * f) / f; }

/** Per-transect results, identical in meaning to the Results sheet. */
export function calcTransect(t, getSp, opt = { dried: true, dead: false }) {
  const marks = readMarks(t);
  const rows = hitRows([t], getSp, opt);
  const read = marks.length;
  const plantAt = new Set(rows.filter((r) => r.J).map((r) => r.mark));
  let bare = 0; const ground = {};
  for (const k of marks) {
    const g = t.points[k].ground;
    ground[g] = (ground[g] || 0) + 1;
    if (g === 'S' && !plantAt.has(k)) bare++;
  }
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  const spLayer = {}, layerTot = {};
  for (const r of rows) if (r.K) {
    const key = r.h.code + '|' + r.layer;
    spLayer[key] = (spLayer[key] || 0) + 1;
    layerTot[r.layer] = (layerTot[r.layer] || 0) + 1;
  }
  const lineSp = new Set(rows.map((r) => r.h.code));
  const belt = new Set([...(t.belt || []), ...lineSp]);
  const pct = (n) => (read ? n / read : null);
  return {
    read, total: pct(sum('L')), native: pct(sum('M')), nonnative: pct(sum('N')), bare: pct(bare),
    ground: Object.fromEntries(GROUND.map(([c]) => [c, pct(ground[c] || 0)])),
    spLayer, layerTot, lineRich: lineSp.size, beltRich: belt.size, beltCodes: belt, lineSp,
  };
}

// ---------- geometry ----------

export function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return Math.round(((Math.atan2(y, x) / r) + 360) % 360);
}

// ---------- zip (stored, no compression) ----------

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

export function zip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const chunks = [], central = []; let offset = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint16(8, 0, true); h.setUint16(10, time, true); h.setUint16(12, date, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    chunks.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

// ---------- xlsx ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function col(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

// styles: 0 normal, 1 bold, 2 percent, 3 input (bold, yellow), 4 italic note, 5 one decimal, 6 bold percent
const S = { b: 1, pct: 2, input: 3, note: 4, d1: 5 };

function cellXml(ref, c) {
  if (c === null || c === undefined || c === '') return '';
  if (typeof c !== 'object') c = { v: c };
  const s = c.s ? ` s="${c.s}"` : '';
  if (c.f !== undefined) {
    const f = `<f>${esc(c.f)}</f>`;
    if (typeof c.v === 'number' && isFinite(c.v)) return `<c r="${ref}"${s}>${f}<v>${c.v}</v></c>`;
    return `<c r="${ref}"${s} t="str">${f}<v>${esc(c.v == null ? '' : c.v)}</v></c>`;
  }
  if (typeof c.v === 'number') return isFinite(c.v) ? `<c r="${ref}"${s}><v>${c.v}</v></c>` : '';
  if (c.v === null || c.v === undefined || c.v === '') return s ? `<c r="${ref}"${s}/>` : '';
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
}

function sheetXml({ rows, widths = [], hidden = [], freeze = 1, validations = [] }) {
  let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  x += '<sheetViews><sheetView workbookViewId="0">';
  if (freeze) x += `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/>`;
  x += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>';
  const n = Math.max(widths.length, hidden.length ? Math.max(...hidden) + 1 : 0);
  if (n) {
    x += '<cols>';
    for (let i = 0; i < n; i++) {
      const w = widths[i] || 10, h = hidden.includes(i);
      x += `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${h ? ' hidden="1"' : ''}/>`;
    }
    x += '</cols>';
  }
  x += '<sheetData>';
  rows.forEach((r, ri) => {
    if (!r || !r.length) return;
    const cells = r.map((c, ci) => cellXml(col(ci) + (ri + 1), c)).join('');
    if (cells) x += `<row r="${ri + 1}">${cells}</row>`;
  });
  x += '</sheetData>';
  if (validations.length) {
    x += `<dataValidations count="${validations.length}">`;
    for (const v of validations) x += `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${v.ref}"><formula1>"${esc(v.list)}"</formula1></dataValidation>`;
    x += '</dataValidations>';
  }
  x += '<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
  return x;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="0.0"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF595959"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function workbookFiles(sheets) {
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView activeTab="${sheets.findIndex((s) => s.active) < 0 ? 0 : sheets.findIndex((s) => s.active)}"/></bookViews>
<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
<calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
  return [
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: STYLES },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ];
}

const pctOrBlank = (x) => (x === null || x === undefined ? '' : x);

/**
 * Build the survey workbook.
 * survey: {job, site, date, reader, recorder}; transects: ordered list; getSp(code) -> species record.
 */
export function buildWorkbook(survey, transects, getSp) {
  const opt = { dried: true, dead: false }; // defaults shown in Results!C3:C4
  const rows = hitRows(transects, getSp, opt);
  const calc = new Map(transects.map((t) => [t, calcTransect(t, getSp, opt)]));
  const community = (t) => (t.community || '').trim() || '(no tag)';

  // ---- Species sheet: every species on a line or in a belt ----
  const codes = [];
  const seen = new Set();
  for (const t of transects) for (const c of calc.get(t).beltCodes) if (!seen.has(c)) { seen.add(c); codes.push(c); }
  const spName = (c) => (getSp(c) || {}).sci || c;
  codes.sort((a, b) => spName(a).localeCompare(spName(b)));
  const spRows = [['Code', 'Scientific name', 'Common name', 'Layer', 'Native status', 'ID status', 'Source', 'Notes', 'Collected'].map((v) => ({ v, s: S.b }))];
  for (const c of codes) {
    const s = getSp(c) || { code: c, sci: c };
    spRows.push([c, s.sci, s.common || '', LAYER_NAME[s.layer] || 'Herb', NATIVE_NAME[s.native || '?'],
      s.idStatus || 'confirmed', s.srcName || '', s.notes || '', s.collected ? 'Yes' : '']);
  }
  const nSp = spRows.length;

  // ---- Hits sheet ----
  const hitHdr = ['Transect', 'Mark', 'Distance (m)', 'Code', 'Species', 'Layer', 'Native status', 'State', 'Seedling/sapling',
    'calc: counts', 'calc: first in layer', 'calc: first plant', 'calc: first native', 'calc: first non-native'];
  const hitSheet = [hitHdr.map((v) => ({ v, s: S.b }))];
  rows.forEach((r, i) => {
    const n = i + 2;
    const lk = (colL, fallback) => `IFERROR(INDEX(Species!$${colL}:$${colL},MATCH($D${n},Species!$A:$A,0)),${fallback})`;
    hitSheet.push([
      r.t.id, r.mark, r.dist, r.h.code,
      { f: lk('B', `$D${n}`), v: (r.sp && r.sp.sci) || r.h.code },
      { f: `IF($I${n}<>"","Regen tree",${lk('D', '"Herb"')})`, v: LAYER_NAME[r.layer] },
      { f: lk('E', '"Unknown"'), v: NATIVE_NAME[r.native] },
      STATE_NAME[r.h.state], r.h.regen ? REGEN_NAME[r.h.regen] : '',
      { f: `IF($H${n}="live",1,IF($H${n}="dried",IF(Results!$C$3="Yes",1,0),IF($H${n}="dead",IF(Results!$C$4="Yes",1,0),0)))`, v: r.J },
      { f: `IF($J${n}=1,IF(COUNTIFS($A$2:$A${n},$A${n},$B$2:$B${n},$B${n},$D$2:$D${n},$D${n},$F$2:$F${n},$F${n},$J$2:$J${n},1)=1,1,0),0)`, v: r.K },
      { f: `IF($J${n}=1,IF(COUNTIFS($A$2:$A${n},$A${n},$B$2:$B${n},$B${n},$J$2:$J${n},1)=1,1,0),0)`, v: r.L },
      { f: `IF(AND($J${n}=1,$G${n}="Native"),IF(COUNTIFS($A$2:$A${n},$A${n},$B$2:$B${n},$B${n},$J$2:$J${n},1,$G$2:$G${n},"Native")=1,1,0),0)`, v: r.M },
      { f: `IF(AND($J${n}=1,$G${n}="Non-native"),IF(COUNTIFS($A$2:$A${n},$A${n},$B$2:$B${n},$B${n},$J$2:$J${n},1,$G$2:$G${n},"Non-native")=1,1,0),0)`, v: r.N },
    ]);
  });

  // ---- Points sheet: every mark with a ground code or a can't-read reason ----
  const ptSheet = [['Transect', 'Mark', 'Distance (m)', 'Time', 'Ground', "Can't read (reason)", 'calc: read', 'calc: plant hits counted', 'calc: bare ground'].map((v) => ({ v, s: S.b }))];
  const countedAt = new Map();
  for (const r of rows) if (r.J) { const key = r.t.id + '|' + r.mark; countedAt.set(key, (countedAt.get(key) || 0) + 1); }
  for (const t of transects) {
    const ks = Object.keys(t.points).map(Number).sort((a, b) => a - b);
    for (const k of ks) {
      const p = t.points[k];
      if (!p.cant && !p.ground) continue;
      const n = ptSheet.length + 1;
      const readV = p.cant ? 0 : 1;
      const cnt = p.cant ? 0 : countedAt.get(t.id + '|' + k) || 0;
      ptSheet.push([
        t.id, k, dist(t, k), p.time ? p.time.slice(11, 16) : '', p.cant ? '' : p.ground, p.cant || '',
        { f: `IF($F${n}="",1,0)`, v: readV },
        { f: `COUNTIFS(Hits!$A:$A,$A${n},Hits!$B:$B,$B${n},Hits!$J:$J,1)`, v: cnt },
        { f: `IF(AND($G${n}=1,$E${n}="S",$H${n}=0),1,0)`, v: readV && p.ground === 'S' && !cnt ? 1 : 0 },
      ]);
    }
  }

  // ---- Belt sheet ----
  const beltSheet = [['Transect', 'Code', 'Species', 'Also hit on line'].map((v) => ({ v, s: S.b }))];
  for (const t of transects) {
    const c = calc.get(t);
    const list = [...c.beltCodes].sort((a, b) => spName(a).localeCompare(spName(b)));
    for (const code of list) {
      const n = beltSheet.length + 1;
      beltSheet.push([t.id, code,
        { f: `IFERROR(INDEX(Species!$B:$B,MATCH($B${n},Species!$A:$A,0)),$B${n})`, v: spName(code) },
        { f: `IF(COUNTIFS(Hits!$A:$A,$A${n},Hits!$D:$D,$B${n})>0,"Yes","")`, v: c.lineSp.has(code) ? 'Yes' : '' }]);
    }
  }

  // ---- Transects sheet ----
  const trHdr = ['Transect', 'Community', 'Date', 'Reader', 'Recorder', 'Length (m)', 'Interval (m)', 'Marks planned', 'Marks read',
    'Start lat', 'Start lon', 'Start accuracy (m)', 'Start fixes', 'Start Garmin waypoint',
    'End lat', 'End lon', 'End accuracy (m)', 'End fixes', 'End Garmin waypoint', 'Bearing (°)', 'Location note',
    'Start time', 'End time', 'Notes'];
  const trSheet = [trHdr.map((v) => ({ v, s: S.b }))];
  for (const t of transects) {
    const n = trSheet.length + 1;
    const a = t.start, b = t.end;
    const times = Object.values(t.points).map((p) => p.time).filter(Boolean).sort();
    const low = [a && a.low ? 'start' : '', b && b.low ? 'end' : ''].filter(Boolean);
    trSheet.push([
      t.id, community(t), survey.date, survey.reader || '', survey.recorder || '', Number(t.length), Number(t.interval),
      Math.max(1, Math.round(Number(t.length) / Number(t.interval))),
      { f: `COUNTIFS(Points!$A:$A,$A${n},Points!$G:$G,1)`, v: calc.get(t).read },
      a ? a.lat : '', a ? a.lon : '', a ? { v: a.acc, s: S.d1 } : '', a ? a.n : '', t.garminStart || '',
      b ? b.lat : '', b ? b.lon : '', b ? { v: b.acc, s: S.d1 } : '', b ? b.n : '', t.garminEnd || '',
      a && b ? bearing(a, b) : '',
      low.length ? `low accuracy at ${low.join(' and ')}` : '',
      times.length ? times[0].slice(11, 16) : '', times.length ? times[times.length - 1].slice(11, 16) : '',
      t.notes || '',
    ]);
  }

  // ---- Results sheet ----
  const R = [];
  R.push([{ v: `Gather results: ${survey.job || ''} ${survey.site || ''}, ${survey.date || ''}`.replace(/\s+/g, ' ').trim(), s: S.b }]);
  R.push([]);
  R.push(['Count dried-this-year as cover', '', { v: 'Yes', s: S.input }]);
  R.push(['Count dead as cover', '', { v: 'No', s: S.input }]);
  R.push([{ v: 'Set C3 and C4 to Yes or No and every number recalculates. Cover is the share of marks read.', s: S.note }]);
  R.push([]);
  R.push([{ v: 'By transect', s: S.b }]);
  const gHdr = GROUND.map(([c, name]) => `${name[0].toUpperCase() + name.slice(1)} (${c})`);
  R.push(['Transect', 'Community', 'Marks read', 'Total plant cover', 'Native cover', 'Non-native cover', 'Bare ground', ...gHdr, 'Species on line', 'Species in belt'].map((v) => ({ v, s: S.b })));
  const tS = R.length + 1, tE = R.length + transects.length;
  for (const t of transects) {
    const n = R.length + 1, c = calc.get(t);
    const div = (num) => `IF($C${n}=0,"",${num}/$C${n})`;
    R.push([
      t.id, community(t),
      { f: `COUNTIFS(Points!$A:$A,$A${n},Points!$G:$G,1)`, v: c.read },
      { f: div(`SUMIFS(Hits!$L:$L,Hits!$A:$A,$A${n})`), v: pctOrBlank(c.total), s: S.pct },
      { f: div(`SUMIFS(Hits!$M:$M,Hits!$A:$A,$A${n})`), v: pctOrBlank(c.native), s: S.pct },
      { f: div(`SUMIFS(Hits!$N:$N,Hits!$A:$A,$A${n})`), v: pctOrBlank(c.nonnative), s: S.pct },
      { f: div(`SUMIFS(Points!$I:$I,Points!$A:$A,$A${n})`), v: pctOrBlank(c.bare), s: S.pct },
      ...GROUND.map(([code]) => ({ f: div(`COUNTIFS(Points!$A:$A,$A${n},Points!$E:$E,"${code}")`), v: pctOrBlank(c.ground[code]), s: S.pct })),
      { f: `COUNTIFS(Belt!$A:$A,$A${n},Belt!$D:$D,"Yes")`, v: c.lineRich },
      { f: `COUNTIFS(Belt!$A:$A,$A${n})`, v: c.beltRich },
    ]);
  }
  R.push([]);

  // community summary
  const comms = [...new Set(transects.map(community))];
  R.push([{ v: 'By community (mean of its transects, with the lowest and highest)', s: S.b }]);
  const metrics = [['Total plant cover', 'D', 'total'], ['Native cover', 'E', 'native'], ['Non-native cover', 'F', 'nonnative'], ['Bare ground', 'G', 'bare']];
  R.push(['Community', 'Transects', ...metrics.flatMap(([m]) => [`${m} (mean)`, 'lowest', 'highest'])].map((v) => ({ v, s: S.b })));
  for (const cm of comms) {
    const n = R.length + 1;
    const ts = transects.filter((t) => community(t) === cm).map((t) => calc.get(t)).filter((c) => c.read);
    const row = [cm, { f: `COUNTIFS($B$${tS}:$B$${tE},$A${n})`, v: transects.filter((t) => community(t) === cm).length }];
    for (const [, L, key] of metrics) {
      const vals = ts.map((c) => c[key]);
      const rng = `${L}$${tS}:${L}$${tE}`, crit = `$B$${tS}:$B$${tE},$A${n}`;
      row.push(
        { f: `IFERROR(AVERAGEIFS(${rng},${crit}),"")`, v: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : '', s: S.pct },
        { f: `IF(COUNTIFS(${crit},${rng},">=0")=0,"",_xlfn.MINIFS(${rng},${crit}))`, v: vals.length ? Math.min(...vals) : '', s: S.pct },
        { f: `IF(COUNTIFS(${crit},${rng},">=0")=0,"",_xlfn.MAXIFS(${rng},${crit}))`, v: vals.length ? Math.max(...vals) : '', s: S.pct },
      );
    }
    R.push(row);
  }
  R.push([]);

  // species cover block
  R.push([{ v: 'Species cover', s: S.b }]);
  R.push([{ v: 'Absolute = share of marks read where the species was hit in that layer. Relative = its share of all species cover in that layer, the number MCV membership rules use.', s: S.note }]);
  const nT = transects.length;
  const a0 = 3, r0 = a0 + nT, ca0 = r0 + nT, cr0 = ca0 + comms.length; // column indexes
  const blockRow = [], commRow = [], idRow = [];
  blockRow[a0] = { v: 'Absolute cover in layer', s: S.b };
  blockRow[r0] = { v: 'Relative cover in layer', s: S.b };
  blockRow[ca0] = { v: 'Community mean, absolute', s: S.b };
  blockRow[cr0] = { v: 'Community mean, relative', s: S.b };
  commRow[2] = { v: 'Community', s: S.note };
  idRow[0] = { v: 'Code', s: S.b }; idRow[1] = { v: 'Species', s: S.b }; idRow[2] = { v: 'Layer', s: S.b };
  transects.forEach((t, i) => {
    commRow[a0 + i] = { v: community(t), s: S.note }; commRow[r0 + i] = { v: community(t), s: S.note };
    idRow[a0 + i] = { v: t.id, s: S.b }; idRow[r0 + i] = { v: t.id, s: S.b };
  });
  comms.forEach((cm, i) => {
    commRow[ca0 + i] = { v: cm, s: S.note }; commRow[cr0 + i] = { v: cm, s: S.note };
    idRow[ca0 + i] = { v: 'mean', s: S.b }; idRow[cr0 + i] = { v: 'mean', s: S.b };
  });
  R.push(blockRow);
  const commRowN = R.length + 1; R.push(commRow);
  const idRowN = R.length + 1; R.push(idRow);

  // rows: one per species x layer seen on any line (counting or not), sorted by layer then cover
  const combos = new Map();
  for (const r of rows) {
    const key = r.h.code + '|' + (r.layer === 'R' ? 'R' : '');
    if (!combos.has(key)) combos.set(key, { code: r.h.code, regen: r.layer === 'R', layer: r.layer, tot: 0 });
    combos.get(key).tot += r.K;
  }
  const lOrder = { T: 0, R: 1, S: 2, H: 3 };
  const list = [...combos.values()].sort((a, b) => lOrder[a.layer] - lOrder[b.layer] || b.tot - a.tot || spName(a.code).localeCompare(spName(b.code)));
  const readRef = (L) => `INDEX($C$${tS}:$C$${tE},MATCH(${L}$${idRowN},$A$${tS}:$A$${tE},0))`;
  const lastRow = (cIdx) => col(cIdx);
  for (const sp of list) {
    const n = R.length + 1;
    const row = [
      sp.code,
      { f: `IFERROR(INDEX(Species!$B:$B,MATCH($A${n},Species!$A:$A,0)),$A${n})`, v: spName(sp.code) },
      sp.regen ? 'Regen tree' : { f: `IFERROR(INDEX(Species!$D:$D,MATCH($A${n},Species!$A:$A,0)),"Herb")`, v: LAYER_NAME[sp.layer] },
    ];
    const absV = [], relV = [];
    transects.forEach((t, i) => {
      const c = calc.get(t), L = col(a0 + i), LR = col(r0 + i);
      const k = c.spLayer[sp.code + '|' + sp.layer] || 0;
      const av = c.read ? k / c.read : '';
      const rv = c.layerTot[sp.layer] ? k / c.layerTot[sp.layer] : '';
      absV.push(av); relV.push(rv);
      row[a0 + i] = { f: `IFERROR(SUMIFS(Hits!$K:$K,Hits!$A:$A,${L}$${idRowN},Hits!$D:$D,$A${n},Hits!$F:$F,$C${n})/${readRef(L)},"")`, v: av, s: S.pct };
      row[r0 + i] = { f: `IFERROR(SUMIFS(Hits!$K:$K,Hits!$A:$A,${LR}$${idRowN},Hits!$D:$D,$A${n},Hits!$F:$F,$C${n})/SUMIFS(Hits!$K:$K,Hits!$A:$A,${LR}$${idRowN},Hits!$F:$F,$C${n}),"")`, v: rv, s: S.pct };
    });
    const aRng = `$${col(a0)}${n}:$${lastRow(a0 + nT - 1)}${n}`, aCrit = `$${col(a0)}$${commRowN}:$${lastRow(a0 + nT - 1)}$${commRowN}`;
    const rRng = `$${col(r0)}${n}:$${lastRow(r0 + nT - 1)}${n}`, rCrit = `$${col(r0)}$${commRowN}:$${lastRow(r0 + nT - 1)}$${commRowN}`;
    comms.forEach((cm, i) => {
      const idx = transects.map((t, j) => (community(t) === cm ? j : -1)).filter((j) => j >= 0);
      const mean = (arr) => { const v = idx.map((j) => arr[j]).filter((x) => x !== ''); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : ''; };
      row[ca0 + i] = { f: `IFERROR(AVERAGEIFS(${aRng},${aCrit},${col(ca0 + i)}$${commRowN}),"")`, v: mean(absV), s: S.pct };
      row[cr0 + i] = { f: `IFERROR(AVERAGEIFS(${rRng},${rCrit},${col(cr0 + i)}$${commRowN}),"")`, v: mean(relV), s: S.pct };
    });
    R.push(row);
  }

  const resWidths = [16, 30, 12, ...Array(Math.max(GROUND.length + 6, 2 * nT + 2 * comms.length)).fill(12)];
  return zip(workbookFiles([
    { name: 'Results', rows: R, widths: resWidths, freeze: 0, active: true,
      validations: [{ ref: 'C3:C4', list: 'Yes,No' }] },
    { name: 'Transects', rows: trSheet, widths: [10, 22, 11, 14, 14, 10, 10, 10, 10, 11, 12, 10, 8, 14, 11, 12, 10, 8, 14, 9, 22, 9, 9, 40] },
    { name: 'Points', rows: ptSheet, widths: [10, 7, 11, 7, 8, 22], hidden: [6, 7, 8] },
    { name: 'Hits', rows: hitSheet, widths: [10, 7, 11, 12, 30, 11, 12, 8, 14], hidden: [9, 10, 11, 12, 13] },
    { name: 'Belt', rows: beltSheet, widths: [10, 12, 32, 14] },
    { name: 'Species', rows: spRows, widths: [12, 32, 26, 8, 13, 12, 14, 40, 10],
      validations: [
        { ref: `D2:D${Math.max(nSp, 2) + 200}`, list: 'Tree,Shrub,Herb' },
        { ref: `E2:E${Math.max(nSp, 2) + 200}`, list: 'Native,Non-native,Unknown' },
        { ref: `F2:F${Math.max(nSp, 2) + 200}`, list: 'confirmed,uncertain,unknown' },
      ] },
  ]));
}

// ---------- KMZ ----------

export function buildKmz(survey, transects) {
  const pm = [];
  const desc = (t) => esc([
    t.community ? `Community: ${t.community}` : '',
    t.start ? `Start ±${t.start.acc} m (${t.start.n} fixes)${t.start.low ? ' LOW ACCURACY' : ''}` : '',
    t.end ? `End ±${t.end.acc} m (${t.end.n} fixes)${t.end.low ? ' LOW ACCURACY' : ''}` : '',
    t.garminStart ? `Garmin start: ${t.garminStart}` : '', t.garminEnd ? `Garmin end: ${t.garminEnd}` : '',
  ].filter(Boolean).join('<br>'));
  let any = false;
  for (const t of transects) {
    const a = t.start, b = t.end;
    const low = (a && a.low) || (b && b.low);
    if (a && b) {
      any = true;
      pm.push(`<Placemark><name>${esc(t.id)}</name><description>${desc(t)}</description><styleUrl>#${low ? 'low' : 'ok'}</styleUrl><LineString><tessellate>1</tessellate><coordinates>${a.lon},${a.lat},0 ${b.lon},${b.lat},0</coordinates></LineString></Placemark>`);
    }
    for (const [p, lbl] of [[a, 'start'], [b, 'end']]) if (p) {
      any = true;
      pm.push(`<Placemark><name>${esc(t.id)} ${lbl}</name><description>${desc(t)}</description><styleUrl>#pt</styleUrl><Point><coordinates>${p.lon},${p.lat},0</coordinates></Point></Placemark>`);
    }
  }
  if (!any) return null;
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(`${survey.job || ''} ${survey.date || ''} transects`.trim())}</name>
<Style id="ok"><LineStyle><color>ff00d7ff</color><width>4</width></LineStyle></Style>
<Style id="low"><LineStyle><color>ff0000ff</color><width>4</width></LineStyle></Style>
<Style id="pt"><IconStyle><scale>0.7</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>
${pm.join('\n')}
</Document></kml>`;
  return zip([{ name: 'doc.kml', data: kml }]);
}
