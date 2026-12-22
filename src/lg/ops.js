'use strict';

// Açık kayıtlar üzerindeki bütün ağır işler. Çalışan iş parçacığında (worker.js) koşar; dönüş değerleri yapısal kopyalanabilir.
//   run(op, args, onProgress) → sonuç

const { openLog } = require('./open');
const F = require('./flight');
const X = require('./expr');
const A = require('./analyze');
const FF = require('./fft');
const M = require('./magfit');
const P = require('./pid');
const E = require('./export');
const G = require('./geo');
const IX = require('./index');
const { cut } = require('./tlogtools');
const { unitText } = require('./dflog');
const { anonymize } = require('./anon');
const LT = require('./logtools');
const { rinex } = require('./rinex');
const { toBin } = require('./tlog2bin');
const { bisect } = require('./store');
const GRAPHS = require('../data/lggraphs.json');

let log = null; const cache = new Map(); let evals = 0; let geo = null;
const need = () => { if (!log) throw Object.assign(new Error('açık kayıt yok'), { code: 'no_log' }); return log; };

// Görünüm için seyreltme: her kovada en küçük ve en büyük değer kalır, tepeler kaybolmaz
function decimate(x, y, from, to, points) {
  let a = from === undefined || from === null ? 0 : Math.max(0, bisect(x, from) - 1); let b = to === undefined || to === null ? x.length : Math.min(x.length, bisect(x, to) + 1); if (b < a) b = a;
  const n = b - a; if (n <= points) return { x: x.slice(a, b), y: y.slice(a, b), full: true };
  const k = Math.floor(points / 2); const ox = new Float64Array(k * 2); const oy = new Float64Array(k * 2); let m = 0;
  for (let i = 0; i < k; i++) {
    const p = a + Math.floor(i * n / k); const q = a + Math.floor((i + 1) * n / k); let lo = -1; let hi = -1;
    for (let j = p; j < q; j++) { const v = y[j]; if (v !== v) continue; if (lo < 0 || v < y[lo]) lo = j; if (hi < 0 || v > y[hi]) hi = j; }
    if (lo < 0) { ox[m] = x[p]; oy[m++] = NaN; continue; } const u = Math.min(lo, hi); const w = Math.max(lo, hi); ox[m] = x[u]; oy[m++] = y[u]; if (w !== u) { ox[m] = x[w]; oy[m++] = y[w]; }
  }
  return { x: ox.slice(0, m), y: oy.slice(0, m), full: false };
}

// İfade → tam çözünürlüklü seriler. Tek alanlı grafikte birim ve çarpan uygulanır (Mission Planner gibi)
function evalExpr(src) {
  const L = need(); const hit = cache.get(src); if (hit) { cache.delete(src); cache.set(src, hit); return hit; }
  const out = X.parseSeries(src).map((s) => {
    const r = s.ast.t === 'ref' && s.ast.field ? s.ast : null; const T = r && L.tables.get(r.msg); const f = T && T.field(r.field);
    const d = X.evaluate(s, L); if (f && f.mult && f.mult !== 1) d.y = d.y.map((v) => v * f.mult);
    return { label: s.src, axis: s.axis, unit: (f && f.unit) || '', x: d.x, y: d.y };
  });
  evals++; cache.set(src, out); let bytes = 0; for (const v of cache.values()) for (const q of v) bytes += q.x.length * 16; while (bytes > 6e8 && cache.size > 1) { const k = cache.keys().next().value; for (const q of cache.get(k)) bytes -= q.x.length * 16; cache.delete(k); } return out;
}

const statsOf = (s, from, to) => {
  const a = from == null ? 0 : bisect(s.x, from); const b = to == null ? s.x.length : bisect(s.x, to); let n = 0; let sum = 0; let min = Infinity; let max = -Infinity; let tmin; let tmax; let m2 = 0; let mean = 0;
  for (let i = a; i < b; i++) { const v = s.y[i]; if (v !== v) continue; n++; sum += v; const d = v - mean; mean += d / n; m2 += d * (v - mean); if (v < min) { min = v; tmin = s.x[i]; } if (v > max) { max = v; tmax = s.x[i]; } }
  return { label: s.label, unit: s.unit, n, min: n ? min : null, max: n ? max : null, tmin, tmax, mean: n ? mean : null, std: n ? Math.sqrt(m2 / n) : null, first: n ? s.y[a] : null, last: n ? s.y[b - 1] : null, rate: b - a > 1 ? (b - a - 1) / (s.x[b - 1] - s.x[a]) : null };
};

// Tablo süzgeci: "Alt > 50 && Status = 3" ya da herhangi bir sütunda geçen metin
function rowFilter(T, q) {
  const s = String(q || '').trim(); if (!s) return null;
  const parts = s.split(/\s*(?:&&|,)\s*/); const conds = parts.map((p) => /^([\w.[\]]+)\s*(>=|<=|!=|==|=|>|<)\s*(.+)$/.exec(p));
  if (conds.every((c) => c && T.has(c[1]))) { const fs = conds.map(([, f, op, v]) => { const text = T.isText(f); const n = Number(v); const c = text ? null : T.col(f); return (i) => { const a = text ? T.value(i, f) : c[i]; const b = text ? v.trim() : n; return op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : op === '<=' ? a <= b : op === '!=' ? a !== b : a === b; }; }); return (i) => fs.every((f) => f(i)); }
  const low = s.toLowerCase(); return (i) => T.fields.some((f) => String(T.value(i, f.name)).toLowerCase().includes(low));
}

const graphsFor = (L) => { const out = []; GRAPHS.forEach((g, id) => { for (const e of g.e) { try { if (X.available(X.parseSeries(e), L)) { out.push({ id, g: g.g, n: g.n, d: g.d, e }); break; } } catch { /* bu sürümde hesaplanamıyor */ } } }); return out; };

function summary(L) {
  return {
    path: L.path, kind: L.kind, text: !!L.text, vehicle: L.vehicle, firmware: L.firmware, size: L.size, errors: L.errors, count: L.count, range: L.range(), utc0: L.utc0, info: L.info, px4: !!L.px4,
    tables: L.list.filter((T) => T.n).map((T) => ({ name: T.name, n: T.n, inst: T.inst, instances: T.inst ? T.instances().slice(0, 64) : [], fields: T.fields.map((f) => ({ name: f.name, unit: f.unit || '', raw: unitText(f.unit, f.mult), text: f.type === 'str', arr: f.arr || null })) })).sort((a, b) => (a.name.includes('@') ? 1 : 0) - (b.name.includes('@') ? 1 : 0) || a.name.localeCompare(b.name)),
    modes: F.modes(L), arm: F.armChanges(L), events: F.events(L).slice(0, 5000), errs: F.errors(L).slice(0, 5000), texts: F.texts(L).slice(0, 20000), stats: F.stats(L), params: L.params.size, graphs: graphsFor(L), hasFiles: !!(F.tb(L, 'FILE') && F.tb(L, 'FILE').has('Data')), missions: E.missions(L).map((m) => m.items.length), rally: !!F.tb(L, 'RALY'), raw: !!(F.tb(L, 'GRXS') || F.tb(L, 'GRAW')),
  };
}

const EXPORT = {
  text: (o, p) => E.text(need(), o.file, { onProgress: p }), csvAll: (o, p) => E.csvAll(need(), o.file, { onProgress: p }), csvTable: (o) => E.csvTable(need(), o.table, o.file, { inst: o.inst ?? null }),
  csvSeries: (o) => E.csvSeries(need(), o.exprs.flatMap((e) => evalExpr(e)), o.file, { from: o.from ?? undefined, to: o.to ?? undefined }),
  kml: (o) => E.kml(need(), o.file), kmz: (o) => E.kmz(need(), o.file), rinex: (o) => rinex(need(), o.file), kmlfp: (o) => E.kmlFirstPerson(need(), o.file), gpx: (o) => E.gpx(need(), o.file), mat: (o, p) => E.mat(need(), o.file, { onProgress: p }), params: (o) => E.params(need(), o.file), missions: (o) => E.writeMissions(need(), o.file), rally: (o) => E.rally(need(), o.file), dash: (o, p) => LT.dashware(need(), o.file, { types: o.types, onProgress: p }), files: (o) => E.files(need(), o.file),
};

const OPS = {
  async open({ path }, p) { log = null; cache.clear(); geo = null; log = await openLog(path, { onProgress: p }); return summary(log); },
  close() { log = null; cache.clear(); geo = null; return true; },
  series({ exprs, from, to, points = 4000 }) { return exprs.map((e) => { try { return { expr: e, series: evalExpr(e).map((s) => ({ label: s.label, axis: s.axis, unit: s.unit, n: s.x.length, ...decimate(s.x, s.y, from, to, points) })) }; } catch (err) { return { expr: e, error: err.code || 'bad_expr', detail: String(err.detail || err.message) }; } }); },
  stats({ exprs, from, to }) { return exprs.flatMap((e) => { try { return evalExpr(e).map((s) => statsOf(s, from, to)); } catch { return []; } }); },
  track({ src = 'pos', points = 20000 } = {}) { const t = F.track(need(), src); const k = Math.max(1, Math.ceil(t.t.length / points)); const pick = (a) => (k === 1 ? Float64Array.from(a) : Float64Array.from({ length: Math.ceil(a.length / k) }, (_, i) => a[i * k])); const h = F.attitude(need()); const yaw = h ? { x: h.t, y: h.yaw } : null; const tt = pick(t.t); return { t: tt, lat: pick(t.lat), lng: pick(t.lng), alt: pick(t.alt), rel: pick(t.rel), yaw: Float64Array.from(tt, (v) => (yaw ? F.hold(yaw, v) : NaN)), table: t.table, cam: E.photos(need()).slice(0, 5000), mission: (E.missions(need())[0] || { items: [] }).items.filter((w) => w.lat || w.lng).map((w) => [w.lng, w.lat, w.seq]) }; },
  rows({ table, inst = null, filter = '', offset = 0, limit = 200, at }) {
    const T = need().tables.get(table); if (!T) throw Object.assign(new Error(table), { code: 'not_found' }); let idx = inst !== null && T.inst ? T.rows(inst) : null; const f = rowFilter(T, filter); const key = `${table}|${inst}|${filter}`;
    if (f) { if (OPS._f && OPS._f.key === key && OPS._f.log === log) idx = OPS._f.idx; else { const o = []; const n = idx ? idx.length : T.n; for (let j = 0; j < n; j++) { const i = idx ? idx[j] : j; if (f(i)) o.push(i); } idx = Uint32Array.from(o); OPS._f = { key, idx, log }; } }
    const total = idx ? idx.length : T.n; const t = T.times(); let off = offset; if (at !== undefined && at !== null) { let lo = 0; let hi = total; while (lo < hi) { const m = (lo + hi) >> 1; if (t[idx ? idx[m] : m] < at) lo = m + 1; else hi = m; } off = Math.max(0, Math.min(total - 1, lo)); off -= off % limit; }
    const rows = []; for (let j = off; j < Math.min(total, off + limit); j++) { const i = idx ? idx[j] : j; rows.push([t[i], ...T.fields.map((c) => T.value(i, c.name))]); } return { total, offset: off, rows };
  },
  params() { return [...need().params].map(([name, p]) => ({ name, value: p.value, def: p.def ?? null, first: p.first, changes: p.changes.length > 1 ? p.changes.slice(0, 50) : [] })).sort((a, b) => (a.name < b.name ? -1 : 1)); },
  analyze() { return { tests: A.analyze(need()), vibration: A.vibration(need()) }; },
  fftSources() { return FF.sources(need()); },
  fft({ id, size, db, from, to }) { const s = FF.samples(need(), id); const r = FF.spectrum(s, { size, db, from, to }); const lin = db ? FF.spectrum(s, { size, from, to }) : r; const m = lin.x.map((v, i) => Math.hypot(v, lin.y[i], lin.z[i])); return { ...r, peaks: FF.peaks(r.f, m, { count: 6 }), notch: s.rate >= 200 && r.windows ? FF.notch(need(), s, lin) : null }; },
  spectrogram({ id, axis, size }) { return FF.spectrogram(FF.samples(need(), id), axis, { size }); },
  magSources() { return M.sources(need()); },
  magfit({ id, thr, mode, motor, from, to }) { return M.fit(M.collect(need(), id, { thr, from, to }), { mode, motor }); },
  pidSources() { return P.sources(need()); },
  pid({ id, from, to, points = 6000 }) { const r = P.review(need(), id, { from, to }); const d = (y) => { const q = decimate(r.t, y, null, null, points); return { x: q.x, y: q.y }; }; return { ...r, t: undefined, tar: d(r.tar), act: d(r.act), terms: Object.fromEntries(Object.entries(r.terms).map(([k, v]) => [k, d(v)])), dmod: r.dmod ? d(r.dmod) : null }; },
  export({ kind, ...o }, p) { const r = EXPORT[kind](o, p); return { files: Array.isArray(r) ? r : [r] }; },
  cut({ file, out, from, to }, p) { return cut(file, out, { from, to, onProgress: p }); },
  anon({ file, out, lat, lng }, p) { return anonymize(file, out, { lat, lng }, { onProgress: p }); },
  split({ file, dir, pieces }, p) { return LT.split(file, dir, pieces, { onProgress: p }); },
  rtcm({ file, out }, p) { return LT.rtcm(file, out, { onProgress: p }); },
  tobin({ out }, p) { return toBin(need(), out, { onProgress: p }); },
  sortPlan({ dir, skip }, p) { return LT.sortPlan(dir, { skip, onProgress: p }); },
  sortApply({ plan }) { return LT.sortApply(plan); },
  trace({ path }) { return LT.trace(path); },
  scan({ dir }) { return IX.scan(dir); },
  summarize({ path }, p) { return IX.summarize(path, { onProgress: p }); },
  companions({ path }) { return IX.companions(path); },
  // Fotoğraf konumlama
  async geoPhotos({ dir }, p) { const list = await G.photos(dir, { onProgress: p }); geo = { dir, list, rows: null }; return list; },
  geoInfo() { const L = need(); const t = F.track(L); return { cam: G.points(L, 'cam').length, trig: G.points(L, 'trig').length, utc0: L.utc0, start: t.t.length ? L.utc0 + t.t[0] * 1000 : null, end: t.t.length ? L.utc0 + t.t[t.t.length - 1] * 1000 : null }; },
  geoEstimate({ mode }) { const L = need(); const c = G.points(L, mode === 'trig' ? 'trig' : 'cam'); return G.estimate(geo ? geo.list : [], c.length ? c : null, F.track(L), L.utc0); },
  geoMatch({ fov, ...o }) { const r = G.match(need(), geo ? geo.list : [], o); geo.rows = r.rows; geo.opts = o; return { warn: r.warn, rows: r.rows.map((x) => ({ ...x, foot: fov && !x.error ? G.footprint(x, fov) : null })) }; },
  async geoWrite({ tag, reports, fov }, p) { if (!geo || !geo.rows) throw Object.assign(new Error('eşleşme yok'), { code: 'no_match' }); return G.writeAll(geo.rows, geo.dir, { tag, reports, fov, offset: geo.opts.offset || 0, track: F.track(need()), onProgress: p }); },
};

async function run(op, args, onProgress) { if (!Object.prototype.hasOwnProperty.call(OPS, op) || op.startsWith('_')) throw Object.assign(new Error(op), { code: 'unsupported' }); const a = { ...args }; for (const k of ['from', 'to', 'at']) if (a[k] === null) delete a[k]; /* arayüzden gelen null = bütün aralık */ return OPS[op](a, onProgress || (() => {})); }
module.exports = { run, decimate, rowFilter, statsOf };
