'use strict';

// Kayıttan dışa aktarma; hepsi doğrudan dosyaya yazar (büyük kayıtta bellek şişmez). Kaynak: Mission Planner LogOutput.cs, MatLab.cs, MavlinkLog.cs.
//   text, csvAll, csvTable, csvSeries, kml, kmlFirstPerson, gpx, mat, params, missions, rally, files

const fs = require('fs');
const path = require('path');
const F = require('./flight');
const { unitText } = require('./dflog');
const { toKmz } = require('../fp/files');

// Tamponlu dosya yazıcı. Hata olursa yarım dosya bırakılmaz
class Out {
  constructor(file) { this.file = file; this.fd = fs.openSync(file, 'w'); this.b = []; this.n = 0; this.pos = 0; }
  w(s) { const b = typeof s === 'string' ? Buffer.from(s, 'utf8') : s; this.b.push(b); this.n += b.length; if (this.n > 1048576) this.flush(); }
  flush() { if (this.n) { const b = Buffer.concat(this.b); fs.writeSync(this.fd, b); this.pos += b.length; this.b = []; this.n = 0; } }
  close() { this.flush(); fs.closeSync(this.fd); return this.file; }
}
function write(file, fn) { const o = new Out(file); try { fn(o); return o.close(); } catch (e) { try { fs.closeSync(o.fd); } catch { /* kapalı */ } fs.rmSync(file, { force: true }); throw e; } }
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
// Hesap tablosunda formül olarak yorumlanabilecek metin (=, +, -, @) ayraçla açılır
const cell = (v) => { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const num = (v) => (Number.isNaN(v) ? '' : String(Number(v.toPrecision(15))));
const val = (T, r, f) => (f.type === 'str' ? T.text(r, f) : num(f.type === 'f32' ? Number(T.num(r, f).toPrecision(7)) : T.num(r, f)));
const isoAt = (log, t) => (log.utc0 === null ? '' : new Date(log.utc0 + t * 1000).toISOString());

// Bütün iletiler sırasıyla (df: Mission Planner .log düzeni — bu uygulamayla yeniden açılabilir)
function text(log, file, { onProgress } = {}) {
  return write(file, (o) => { const n = log.count; const next = new Uint32Array(log.list.length);
    for (let s = 0; s < n; s++) {
      const T = log.list[log.order.a[s]]; const r = next[T.id]++;
      if (log.kind === 'df') { const cols = T.format ? groupCols(T) : T.fields.map((f) => [f]); o.w(`${T.name}, ${cols.map((c) => (c.length === 1 ? val(T, r, c[0]) : `[${c.map((f) => val(T, r, f)).join(' ')}]`)).join(', ')}\n`); } else o.w(`${isoAt(log, T.times()[r])} ${T.name} ${T.fields.map((f) => `${f.name}=${val(T, r, f)}`).join(' ')}\n`);
      if (onProgress && !(s & 65535)) onProgress(s / n);
    } });
}
function groupCols(T) { const g = []; let last = -1; for (const f of T.fields) { if (f.col === last && f.arr) g[g.length - 1].push(f); else g.push([f]); last = f.col; } return g; }

// Tek ileti türü, tam çözünürlük
function csvTable(log, name, file, { inst = null } = {}) {
  const T = log.tables.get(name); if (!T) throw Object.assign(new Error(name), { code: 'not_found' });
  return write(file, (o) => { o.w(`time_s,utc,${T.fields.map((f) => cell(f.unit ? `${f.name} (${unitText(f.unit, f.mult)})` : f.name)).join(',')}\n`); const t = T.times(); const rows = inst !== null && T.inst ? T.rows(inst) : null; const n = rows ? rows.length : T.n;
    for (let j = 0; j < n; j++) { const r = rows ? rows[j] : j; o.w(`${t[r].toFixed(6)},${isoAt(log, t[r])},${T.fields.map((f) => (f.type === 'str' ? cell(T.text(r, f)) : val(T, r, f))).join(',')}\n`); } });
}
// Bütün iletiler tek CSV'de: zaman, ileti, alan adı/değer çiftleri
function csvAll(log, file, { onProgress } = {}) {
  return write(file, (o) => { o.w('time_s,utc,message,values\n'); const n = log.count; const next = new Uint32Array(log.list.length);
    for (let s = 0; s < n; s++) { const T = log.list[log.order.a[s]]; const r = next[T.id]++; const t = T.times()[r]; o.w(`${t.toFixed(6)},${isoAt(log, t)},${cell(T.name)},${T.fields.map((f) => `${f.name},${f.type === 'str' ? cell(T.text(r, f)) : val(T, r, f)}`).join(',')}\n`); if (onProgress && !(s & 65535)) onProgress(s / n); } });
}
// Grafikteki seriler ortak zaman ekseninde; her satırda yalnız o an değeri olan sütun doludur
function csvSeries(log, series, file, { from = -Infinity, to = Infinity } = {}) {
  return write(file, (o) => { o.w(`time_s,utc,${series.map((s) => cell(s.label)).join(',')}\n`); const p = series.map(() => 0);
    for (;;) { let t = Infinity; series.forEach((s, i) => { if (p[i] < s.x.length && s.x[p[i]] < t) t = s.x[p[i]]; }); if (t === Infinity) break; const row = series.map((s, i) => (p[i] < s.x.length && s.x[p[i]] === t ? num(s.y[p[i]++]) : '')); if (t >= from && t <= to) o.w(`${t.toFixed(6)},${isoAt(log, t)},${row.join(',')}\n`); } });
}

const COLORS = ['ff2b7fff', 'ff22b573', 'ffe0a020', 'ffd0409a', 'ff7a5af0', 'ff20b0c0', 'ffe06030', 'ff90a030'];
const kmlColor = (argb) => `${argb.slice(0, 2)}${argb.slice(6, 8)}${argb.slice(4, 6)}${argb.slice(2, 4)}`; // AARRGGBB → AABBGGRR
// Kipe göre parçalar: [{ name, pts: [i…] }]
function segments(log, tr) {
  const md = F.modes(log); const out = []; let j = -1; let cur = null;
  for (let i = 0; i < tr.t.length; i++) { while (j + 1 < md.length && md[j + 1].t <= tr.t[i]) { j++; cur = null; } if (!cur) { cur = { name: md[Math.max(0, j)] ? md[Math.max(0, j)].name : 'Track', pts: i ? [i - 1] : [] }; out.push(cur); } cur.pts.push(i); }
  return out;
}
const at7 = (v) => v.toFixed(7);

function kml(log, file) {
  const tr = F.track(log); if (!tr.t.length) throw Object.assign(new Error('konum yok'), { code: 'no_track' });
  const seg = segments(log, tr); const names = [...new Set(seg.map((s) => s.name))]; const wps = missions(log)[0]; const cam = photos(log);
  return write(file, (o) => {
    o.w(`<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>${xml(path.basename(log.path || 'log'))}</name>\n`);
    names.forEach((n, i) => o.w(`<Style id="m${i}"><LineStyle><color>${kmlColor(COLORS[i % COLORS.length])}</color><width>4</width></LineStyle><PolyStyle><color>${kmlColor(`40${COLORS[i % COLORS.length].slice(2)}`)}</color></PolyStyle></Style>\n`));
    o.w('<Folder><name>Track</name>\n'); for (const s of seg) { if (s.pts.length < 2) continue; const span = log.utc0 === null ? '' : `<TimeSpan><begin>${isoAt(log, tr.t[s.pts[0]])}</begin><end>${isoAt(log, tr.t[s.pts[s.pts.length - 1]])}</end></TimeSpan>`; o.w(`<Placemark><name>${xml(s.name)}</name>${span}<styleUrl>#m${names.indexOf(s.name)}</styleUrl><LineString><extrude>1</extrude><tessellate>1</tessellate><altitudeMode>absolute</altitudeMode><coordinates>`); for (const i of s.pts) o.w(`${at7(tr.lng[i])},${at7(tr.lat[i])},${tr.alt[i].toFixed(2)} `); o.w('</coordinates></LineString></Placemark>\n'); } o.w('</Folder>\n');
    if (wps && wps.items.length) { o.w('<Folder><name>Mission</name>\n'); const g = wps.items.filter((w) => w.lat || w.lng); for (const w of g) o.w(`<Placemark><name>${w.seq}</name><Point><altitudeMode>${w.frame === 0 ? 'absolute' : 'relativeToGround'}</altitudeMode><coordinates>${at7(w.lng)},${at7(w.lat)},${w.alt}</coordinates></Point></Placemark>\n`); o.w('</Folder>\n'); }
    if (cam.length) { o.w('<Folder><name>Camera</name>\n'); cam.forEach((c, i) => o.w(`<Placemark><name>${i + 1}</name><Point><altitudeMode>absolute</altitudeMode><coordinates>${at7(c.lng)},${at7(c.lat)},${c.alt}</coordinates></Point></Placemark>\n`)); o.w('</Folder>\n'); }
    o.w('</Document></kml>\n');
  });
}
// KMZ: sıkıştırılmış KML (Google Earth doğrudan açar)
function kmz(log, file) { const tmp = `${file}.tmp`; try { kml(log, tmp); const b = toKmz(fs.readFileSync(tmp)); return write(file, (o) => o.w(b)); } finally { fs.rmSync(tmp, { force: true }); } }
function photos(log) { const C = F.tb(log, 'CAM') || F.tb(log, 'CAMERA_FEEDBACK'); if (!C) return []; const tl = C.name !== 'CAM'; const la = C.col(tl ? 'lat' : 'Lat'); const lo = C.col(tl ? 'lng' : 'Lng'); const al = C.col(tl ? 'alt_msl' : 'Alt'); return Array.from({ length: C.n }, (_, i) => ({ lat: la[i] * (tl ? 1e-7 : 1), lng: lo[i] * (tl ? 1e-7 : 1), alt: al[i] })); }

// Pilot gözünden tur: Google Earth'te oynatılır
function kmlFirstPerson(log, file) {
  const tr = F.track(log); const A = F.attitude(log); if (!tr.t.length || !A) throw Object.assign(new Error('konum/durum yok'), { code: 'no_track' });
  const s = { r: { x: A.t, y: A.roll }, p: { x: A.t, y: A.pitch }, y: { x: A.t, y: A.yaw } };
  return write(file, (o) => { o.w('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><gx:Tour><name>First Person</name><gx:Playlist>\n'); let last = null;
    for (let i = 0; i < tr.t.length; i++) { const t = tr.t[i]; if (last !== null && t - last < 0.2) continue; const d = last === null ? 0.1 : Math.min(10, t - last); last = t; const r = F.hold(s.r, t) || 0; const p = F.hold(s.p, t) || 0; const y = F.hold(s.y, t) || 0;
      o.w(`<gx:FlyTo><gx:duration>${d.toFixed(3)}</gx:duration><gx:flyToMode>smooth</gx:flyToMode><Camera><longitude>${at7(tr.lng[i])}</longitude><latitude>${at7(tr.lat[i])}</latitude><altitude>${tr.alt[i].toFixed(2)}</altitude><heading>${y.toFixed(2)}</heading><tilt>${Math.max(0, Math.min(180, 90 + p)).toFixed(2)}</tilt><roll>${(-r).toFixed(2)}</roll><altitudeMode>absolute</altitudeMode></Camera></gx:FlyTo>\n`); } o.w('</gx:Playlist></gx:Tour></Document></kml>\n'); });
}

function gpx(log, file) {
  const tr = F.track(log); if (!tr.t.length) throw Object.assign(new Error('konum yok'), { code: 'no_track' });
  const wps = missions(log)[0];
  return write(file, (o) => { o.w('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Master Planner" xmlns="http://www.topografix.com/GPX/1/1">\n'); if (wps) for (const w of wps.items) if (w.lat || w.lng) o.w(`<wpt lat="${at7(w.lat)}" lon="${at7(w.lng)}"><ele>${w.alt}</ele><name>${w.seq}</name></wpt>\n`);
    o.w('<trk>\n'); for (const s of segments(log, tr)) { if (s.pts.length < 2) continue; o.w('<trkseg>\n'); for (const i of s.pts) o.w(`<trkpt lat="${at7(tr.lat[i])}" lon="${at7(tr.lng[i])}"><ele>${tr.alt[i].toFixed(2)}</ele>${log.utc0 === null ? '' : `<time>${isoAt(log, tr.t[i])}</time>`}</trkpt>\n`); o.w('</trkseg>\n'); } o.w('</trk></gpx>\n'); });
}

// ---- MATLAB v5 (.mat) ----
const pad8 = (n) => (8 - (n % 8)) % 8;
const el = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(type, 0); h.writeUInt32LE(data.length, 4); return Buffer.concat([h, data, Buffer.alloc(pad8(data.length))]); };
const i32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeInt32LE(x, i * 4)); return b; };
function matHead(cls, dims, name) { return Buffer.concat([el(6, i32(cls, 0)), el(5, i32(...dims)), el(1, Buffer.from(name, 'latin1'))]); }
const matrix = (body) => { const h = Buffer.alloc(8); h.writeUInt32LE(14, 0); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); };
const matChar = (s, name = '') => { const d = Buffer.from(s, 'utf16le'); return matrix(Buffer.concat([matHead(4, [d.length ? 1 : 0, d.length / 2], name), el(4, d)])); };
const matDouble = (v, name = '') => { const d = Buffer.alloc(8); d.writeDoubleLE(v); return matrix(Buffer.concat([matHead(6, [1, 1], name), el(9, d)])); };
const matCell = (cells, dims, name) => matrix(Buffer.concat([matHead(1, dims, name), ...cells]));

function mat(log, file, { onProgress } = {}) {
  const used = new Set(); const id = (s) => { let n = s.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 55); if (!/^[A-Za-z]/.test(n)) n = `x${n}`; let u = n; for (let k = 2; used.has(u); k++) u = `${n}_${k}`; used.add(u); return u; };
  return write(file, (o) => {
    const h = Buffer.alloc(128, 32); h.write('MATLAB 5.0 MAT-file, Platform: Master Planner', 0, 'latin1'); h.fill(0, 116, 124); h.writeUInt16LE(0x0100, 124); h.write('IM', 126, 'latin1'); o.w(h);
    log.list.forEach((T, k) => {
      if (!T.n || /^(FMT|FMTU|UNIT|MULT|PARM)$/.test(T.name)) return; const name = id(T.name); const cols = T.fields.length + 1;
      o.w(matCell(['LineNo', ...T.fields.map((f) => f.name)].map((c) => matChar(c)), [cols, 1], `${name}_label`));
      const head = matHead(6, [T.n, cols], name); const len = T.n * cols * 8; if (head.length + 8 + len > 0x7fffffff) return; // v5 sınırı: 2 GB
      const p = Buffer.alloc(8); p.writeUInt32LE(14, 0); p.writeUInt32LE(head.length + 8 + len, 4); const q = Buffer.alloc(8); q.writeUInt32LE(9, 0); q.writeUInt32LE(len, 4); o.w(p); o.w(head); o.w(q);
      const put = (c) => o.w(Buffer.from(Float64Array.from(c).buffer)); put(T.seqs()); for (const f of T.fields) { const had = T.cols.has(f.name); put(T.col(f.name)); if (!had) T.cols.delete(f.name); }
      const tx = T.fields.filter((f) => f.type === 'str'); if (tx.length && T.n <= 20000) for (const f of tx) { const cells = []; for (let i = 0; i < T.n; i++) cells.push(matChar(T.text(i, f))); o.w(matCell(cells, [T.n, 1], id(`${name}_${f.name}_text`))); }
      if (onProgress) onProgress(k / log.list.length);
    });
    const P = [...log.params]; if (P.length) o.w(matCell([...P.map(([n]) => matChar(n)), ...P.map(([, v]) => matDouble(v.value))], [P.length, 2], 'PARM'));
  });
}

const fmtParam = (v) => String(Number(v.toPrecision(7)));
function params(log, file, { sep = ',' } = {}) { if (!log.params.size) throw Object.assign(new Error('parametre yok'), { code: 'no_params' }); return write(file, (o) => { for (const [n, p] of [...log.params].sort((a, b) => (a[0] < b[0] ? -1 : 1))) o.w(`${n}${sep}${fmtParam(p.value)}\n`); }); }

// Kayıttaki görevler: [{ items: [{ seq, frame, cmd, p: [4], lat, lng, alt }] }]
function missions(log) {
  const out = []; let cur = null;
  if (log.kind === 'df') {
    const C = F.tb(log, 'CMD'); if (!C) return out; const v = (i, f, d = 0) => (C.has(f) ? C.value(i, f) : d); let tot = null; let last = -1;
    for (let i = 0; i < C.n; i++) { const n = v(i, 'CNum'); const t = v(i, 'CTot'); if (!cur || t !== tot || n <= last) { cur = { items: [] }; out.push(cur); } tot = t; last = n; cur.items.push({ seq: n, frame: v(i, 'Frame', 3), cmd: v(i, 'CId'), p: [1, 2, 3, 4].map((k) => v(i, `Prm${k}`)), lat: v(i, 'Lat'), lng: v(i, 'Lng'), alt: v(i, 'Alt') }); }
  } else if (log.kind === 'tlog') {
    // Araçtan okuma ya da araca yazma: her iki yönde de MISSION_ITEM(_INT) dizileri; sıra başa dönünce yeni görev
    const rows = []; for (const T of log.list) { const m = /^MISSION_ITEM(_INT)?(@|$)/.exec(T.name); if (!m || !T.n) continue; const t = T.times(); const k = m[1] ? 1e-7 : 1; for (let i = 0; i < T.n; i++) { if (T.has('mission_type') && T.value(i, 'mission_type')) continue; rows.push({ t: t[i], src: T.name, seq: T.value(i, 'seq'), frame: T.value(i, 'frame'), cmd: T.value(i, 'command'), p: [1, 2, 3, 4].map((q) => T.value(i, `param${q}`)), lat: T.value(i, 'x') * k, lng: T.value(i, 'y') * k, alt: T.value(i, 'z') }); } }
    rows.sort((a, b) => a.t - b.t); const open = new Map();
    for (const r of rows) { let c = open.get(r.src); if (!c || r.seq < c.last) { c = { items: [], last: -1 }; open.set(r.src, c); out.push(c); } if (r.seq === c.last) c.items.pop(); c.last = r.seq; c.items.push(r); }
    for (const c of out) for (const w of c.items) if (w.frame === 5 || w.frame === 6 || w.frame === 11) w.frame = { 5: 0, 6: 3, 11: 10 }[w.frame];
  }
  // Kayıt başında aynı görev yinelenir: birbirinin aynı olanlar tekilleştirilir; en uzun olan başa alınır
  const seen = new Set(); const u = out.filter((m) => { const k = JSON.stringify(m.items.map((w) => [w.seq, w.cmd, w.lat, w.lng, w.alt, w.p])); if (seen.has(k)) return false; seen.add(k); return true; });
  return u.map((m) => ({ items: m.items })).sort((a, b) => b.items.length - a.items.length);
}
const base = (file, n, ext) => { const p = path.parse(file); return path.join(p.dir, `${p.name}-${n}${ext}`); };
function writeMissions(log, file) {
  const m = missions(log).filter((x) => x.items.length); if (!m.length) throw Object.assign(new Error('görev yok'), { code: 'no_mission' });
  return m.map((x, i) => write(m.length === 1 ? file : base(file, i + 1, '.waypoints'), (o) => { o.w('QGC WPL 110\n'); for (const w of x.items) o.w([w.seq, w.seq === 0 ? 1 : 0, w.frame, w.cmd, ...w.p.map((v) => (Number.isFinite(v) ? v : 0).toFixed(6)), w.lat.toFixed(8), w.lng.toFixed(8), Number(w.alt).toFixed(6), 1].join('\t') + '\n'); }));
}
function rally(log, file) { const R = F.tb(log, 'RALY'); if (!R) throw Object.assign(new Error('ralli yok'), { code: 'no_mission' }); const m = new Map(); for (let i = 0; i < R.n; i++) m.set(R.value(i, 'Seq'), [R.value(i, 'Lat'), R.value(i, 'Lng'), R.value(i, 'Alt')]); return write(file, (o) => { o.w('QGC WPL 110\n'); let k = 0; for (const [, [a, b, c]] of m) o.w(`${k++}\t0\t3\t5100\t0.000000\t0.000000\t0.000000\t0.000000\t${a.toFixed(8)}\t${b.toFixed(8)}\t${c.toFixed(6)}\t1\n`); }); }

// FILE iletileriyle kayda gömülmüş dosyalar (FileName, Offset, Length, Data)
function files(log, dir) {
  const X = F.tb(log, 'FILE'); if (!X || !X.has('Data')) throw Object.assign(new Error('dosya yok'), { code: 'no_files' }); const g = new Map(); const df = X.field('Data');
  for (let i = 0; i < X.n; i++) { const n = X.value(i, 'FileName').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_') || 'file'; const len = Math.min(df.len, X.value(i, 'Length')); const o = X.value(i, 'Offset'); const b = X.blocks[i >> 8]; const p = (i & 255) * X.recLen + df.off; if (!g.has(n)) g.set(n, []); g.get(n).push([o, Buffer.from(b.subarray(p, p + len))]); }
  fs.mkdirSync(dir, { recursive: true }); return [...g].map(([n, parts]) => { const size = Math.max(...parts.map(([o, d]) => o + d.length)); if (size > 67108864) throw Object.assign(new Error('dosya çok büyük'), { code: 'bad_log' }); const b = Buffer.alloc(size); for (const [o, d] of parts) d.copy(b, o); const f = path.join(dir, n); fs.writeFileSync(f, b); return f; });
}

module.exports = { groupCols, val, cell, text, csvAll, csvTable, csvSeries, kml, kmz, kmlFirstPerson, gpx, mat, params, missions, writeMissions, rally, files, segments, photos, write, xml, isoAt };
