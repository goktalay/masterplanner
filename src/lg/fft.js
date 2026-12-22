'use strict';

// Frekans çözümlemesi: FFT (Hann pencereli, ölçek Mission Planner FFT2 ile aynı), spektrogram, tepe bulma, harmonik çentik önerisi.
//   sources(log) → [{ id, label, kind: 'acc'|'gyr', rate, n }]     samples(log, id) → { t, x, y, z, rate, breaks }
//   spectrum(s, { size, db }) → { f, x, y, z, windows }          spectrogram(s, eksen, { size, step }) → { f, t, rows, cols, data (dB) }
const F = require('./flight');

// Yerinde karmaşık FFT (taban 2)
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1; const a = -2 * Math.PI / len; const wr = new Float64Array(h); const wi = new Float64Array(h); for (let k = 0; k < h; k++) { wr[k] = Math.cos(a * k); wi[k] = Math.sin(a * k); }
    for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) { const p = i + k; const q = p + h; const xr = re[q] * wr[k] - im[q] * wi[k]; const xi = re[q] * wi[k] + im[q] * wr[k]; re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi; }
  }
}
const wins = new Map();
// Hann penceresi 4/N*0.5*(1-cos): tam sinüsün tepe değeri genliğine eşit çıkar
function hann(n) { let w = wins.get(n); if (!w) { w = new Float64Array(n); for (let i = 0; i < n; i++) w[i] = (4 / n) * 0.5 * (1 - Math.cos(2 * Math.PI * i / n)); wins.set(n, w); } return w; }
function magnitude(y, off, n) {
  const w = hann(n); const re = new Float64Array(n); const im = new Float64Array(n); let m = 0; for (let i = 0; i < n; i++) m += y[off + i]; m /= n; // sabit bileşen (yerçekimi) çıkarılır
  for (let i = 0; i < n; i++) re[i] = (y[off + i] - m) * w[i];
  fft(re, im); const o = new Float64Array(n >> 1); for (let i = 0; i < o.length; i++) o[i] = Math.hypot(re[i], im[i]); return o;
}

const rateOf = (t) => { const n = t.length; if (n < 3) return 0; const d = []; const st = Math.max(1, Math.floor(n / 2000)); for (let i = st; i < n; i += st) { const v = t[i] - t[i - 1]; if (v > 0) d.push(v); } d.sort((a, b) => a - b); if (!d.length) return 0; return 1 / d[d.length >> 1]; };

function rawTables(log) {
  const out = [];
  for (const T of log.list) {
    if (!T.n) continue;
    const m = /^(ACC|GYR)(\d?)$/.exec(T.name);
    if (m) { const f = m[1] === 'ACC' ? ['AccX', 'AccY', 'AccZ'] : ['GyrX', 'GyrY', 'GyrZ']; if (f.every((x) => T.has(x))) for (const k of T.instances().length ? T.instances() : [null]) out.push({ id: `${T.name}|${k ?? ''}|${m[1]}`, label: k === null ? T.name : `${T.name}[${k}]`, kind: m[1].toLowerCase(), T, inst: k, f }); }
    if (/^IMU\d?$/.test(T.name)) for (const k of T.instances().length ? T.instances() : [null]) for (const [p, kind] of [['Acc', 'acc'], ['Gyr', 'gyr']]) out.push({ id: `${T.name}|${k ?? ''}|${kind}`, label: `${T.name}${k === null ? '' : `[${k}]`}.${p}`, kind, T, inst: k, f: ['X', 'Y', 'Z'].map((a) => p + a) });
    if (/^(RAW_IMU|SCALED_IMU\d?|HIGHRES_IMU)$/.test(T.name)) for (const [p, kind] of [['acc', 'acc'], ['gyro', 'gyr']]) out.push({ id: `${T.name}||${kind}`, label: `${T.name}.${p}`, kind, T, inst: null, f: ['x', 'y', 'z'].map((a) => a + p), k: T.name === 'HIGHRES_IMU' ? 1 : kind === 'acc' ? 9.80665e-3 : 1e-3 });
    if (/^sensor_(accel|gyro)$/.test(T.name) && T.has('x')) for (const k of T.instances()) out.push({ id: `${T.name}|${k}|`, label: `${T.name}[${k}]`, kind: T.name.endsWith('accel') ? 'acc' : 'gyr', T, inst: k, f: ['x', 'y', 'z'] });
  }
  return out;
}
// Toplu örnekleme (INS_LOG_BAT_*): ISBH başlık (N, type 0=ivme 1=jiro, instance, mul, smp_cnt, SampleUS, smp_rate) + ISBD blokları (N, seqno, x/y/z[32])
function batches(log) {
  const H = log.tables.get('ISBH'); const D = log.tables.get('ISBD'); if (!H || !D || !H.n || !D.n) return [];
  const g = new Map(); for (let i = 0; i < H.n; i++) { const k = `${H.value(i, 'type')}|${H.value(i, 'instance')}`; if (!g.has(k)) g.set(k, []); g.get(k).push(i); }
  return [...g].map(([k, rows]) => { const [ty, ins] = k.split('|').map(Number); return { id: `ISBH|${ins}|${ty}`, label: `ISBH ${ty ? 'GYR' : 'ACC'}[${ins}]`, kind: ty ? 'gyr' : 'acc', rows, H, D }; });
}
function sources(log) {
  const out = [];
  for (const b of batches(log)) out.push({ id: b.id, label: b.label, kind: b.kind, rate: Math.round(b.H.value(b.rows[0], 'smp_rate')), n: b.rows.reduce((s, r) => s + b.H.value(r, 'smp_cnt'), 0), batch: true });
  for (const r of rawTables(log)) { const s = r.T.series(r.f[0], r.inst); const rate = rateOf(sampleTimes(r) || s.x); if (s.x.length >= 64 && rate > 0) out.push({ id: r.id, label: r.label, kind: r.kind, rate: Math.round(rate * 10) / 10, n: s.x.length }); }
  return out.sort((a, b) => (b.batch ? 1 : 0) - (a.batch ? 1 : 0) || b.rate - a.rate);
}
function sampleTimes(r) { return r.T.has('SampleUS') ? r.T.series('SampleUS', r.inst).y.map((v) => v * 1e-6) : null; }

function samples(log, id) {
  const b = batches(log).find((x) => x.id === id);
  if (b) {
    const { H, D } = b; const byN = new Map(); const dn = D.col('N'); for (let i = 0; i < D.n; i++) { const l = byN.get(dn[i]); if (l) l.push(i); else byN.set(dn[i], [i]); }
    const cols = ['x', 'y', 'z'].map((a) => Array.from({ length: 32 }, (_, k) => D.col(`${a}[${k}]`))); const hs = H.seqs(); const ds = D.seqs(); const out = { x: [], y: [], z: [], t: [], breaks: [0], rate: H.value(b.rows[0], 'smp_rate') };
    const fseq = D.col('seqno');
    for (const h of b.rows) {
      const N = H.value(h, 'N'); const mul = H.value(h, 'mul') || 1; const rate = H.value(h, 'smp_rate'); const t0 = H.has('SampleUS') ? H.value(h, 'SampleUS') * 1e-6 : H.times()[h];
      const rows = (byN.get(N) || []).filter((r) => ds[r] > hs[h] && ds[r] - hs[h] < 60000).sort((p, q) => fseq[p] - fseq[q]); let n = 0;
      for (const r of rows) for (let k = 0; k < 32; k++) { out.x.push(cols[0][k][r] / mul); out.y.push(cols[1][k][r] / mul); out.z.push(cols[2][k][r] / mul); out.t.push(t0 + (fseq[r] * 32 + k) / rate); n++; }
      if (n) out.breaks.push(out.x.length);
    }
    return { ...out, x: Float64Array.from(out.x), y: Float64Array.from(out.y), z: Float64Array.from(out.z), t: Float64Array.from(out.t), kind: b.kind };
  }
  const r = rawTables(log).find((x) => x.id === id); if (!r) throw Object.assign(new Error('kaynak yok'), { code: 'not_found' });
  const s = r.f.map((f) => r.T.series(f, r.inst)); const st = sampleTimes(r); const y = s.map((q) => (r.k && r.k !== 1 ? q.y.map((v) => v * r.k) : q.y)); const t = s[0].x; const rate = rateOf(st || t); const breaks = [0];
  // 0,5 sn'den uzun boşlukta pencere bölünür
  const tt = st || t; for (let i = 1; i < tt.length; i++) if (tt[i] - tt[i - 1] > Math.max(0.5, 20 / rate) || tt[i] < tt[i - 1]) breaks.push(i);
  breaks.push(t.length);
  return { t, x: y[0], y: y[1], z: y[2], rate, breaks, kind: r.kind };
}

function* windows(s, n, step, a = -Infinity, b = Infinity) { for (let k = 0; k + 1 < s.breaks.length; k++) for (let o = s.breaks[k]; o + n <= s.breaks[k + 1]; o += step) if (s.t[o] >= a && s.t[o + n - 1] <= b) yield o; }
const dB = (v) => 20 * Math.log10(v + 1e-12);

function spectrum(s, { size = 1024, db = false, from, to } = {}) {
  const n = size; const h = n >> 1; const acc = { x: new Float64Array(h), y: new Float64Array(h), z: new Float64Array(h) }; let c = 0;
  for (const o of windows(s, n, h, from ?? -Infinity, to ?? Infinity)) { for (const a of ['x', 'y', 'z']) { const m = magnitude(s[a], o, n); for (let i = 0; i < h; i++) acc[a][i] += m[i]; } c++; }
  const f = new Float64Array(h); for (let i = 0; i < h; i++) f[i] = i * s.rate / n;
  for (const a of ['x', 'y', 'z']) for (let i = 0; i < h; i++) { acc[a][i] /= c || 1; if (db) acc[a][i] = dB(acc[a][i]); }
  return { f, ...acc, windows: c, rate: s.rate };
}

function spectrogram(s, axis, { size = 1024, maxCols = 900 } = {}) {
  const n = size; const h = n >> 1; const step = n > 2048 ? n : n >> 2; let of = [...windows(s, n, step)];
  if (of.length > maxCols) { const k = of.length / maxCols; of = Array.from({ length: maxCols }, (_, i) => of[Math.floor(i * k)]); }
  const data = new Float32Array(of.length * h); const t = new Float64Array(of.length);
  of.forEach((o, c) => { const m = magnitude(s[axis], o, n); t[c] = s.t[o + h]; for (let i = 0; i < h; i++) data[c * h + i] = dB(m[i]); });
  const f = new Float64Array(h); for (let i = 0; i < h; i++) f[i] = i * s.rate / n;
  return { f, t, cols: of.length, rows: h, data };
}

// Tepeler: çevresinin ortancasını en az 3 kat aşan yerel en büyükler
function peaks(f, m, { min = 20, count = 5 } = {}) {
  const out = []; const w = Math.max(8, Math.round(m.length / 25));
  for (let i = 2; i < m.length - 2; i++) {
    if (f[i] < min || !(m[i] >= m[i - 1] && m[i] > m[i + 1] && m[i] > m[i - 2] && m[i] > m[i + 2])) continue;
    const seg = Array.from(m.subarray(Math.max(0, i - w), Math.min(m.length, i + w + 1))).sort((a, b) => a - b); const med = seg[seg.length >> 1];
    if (m[i] < med * 3) continue;
    const a = m[i - 1]; const b = m[i]; const c = m[i + 1]; const d = (a - c) / (2 * (a - 2 * b + c)) || 0; // parabol ile ara değer
    out.push({ f: f[i] + d * (f[1] - f[0]), v: b, ratio: b / (med || 1e-12) });
  }
  return out.sort((p, q) => q.v - p.v).slice(0, count);
}

// Harmonik çentik önerisi. ArduPilot: merkez = askıda motor frekansı, bant = merkez/2, azaltma 40 dB, kip 1'de (gaz) REF = MOT_THST_HOVER ve f = F·√(gaz/REF).
// Pencere pencere en güçlü tepe izlenir; gazla ölçeklenince dağılım azalıyorsa gaz kipi, ESC devri varsa kip 3, değilse durağan (REF = 0) önerilir.
function notch(log, s, spec, { size = 1024 } = {}) {
  const m = new Float64Array(spec.f.length); for (let i = 0; i < m.length; i++) m[i] = Math.hypot(spec.x[i], spec.y[i], spec.z[i]);
  const p = peaks(spec.f, m, { min: 30, count: 6 }); if (!p.length) return { peaks: [], params: null };
  const df = s.rate / size; const lo = Math.ceil(30 / df); const all = [...windows(s, size, size)]; const st = Math.max(1, Math.floor(all.length / 300)); const C = F.tb(log, 'CTUN'); const tf = C && F.pick(C, ['ThO', 'ThrOut']); const thr = tf ? C.series(tf) : null; const tk = tf === 'ThrOut' ? 0.001 : 1; const hits = [];
  for (let w = 0; w < all.length; w += st) {
    const o = all[w]; const q = ['x', 'y', 'z'].map((a) => magnitude(s[a], o, size)); const g = q[0].map((v, i) => Math.hypot(v, q[1][i], q[2][i])); let k = lo; for (let i = lo; i < g.length - 1; i++) if (g[i] > g[k]) k = i;
    const med = Array.from(g.subarray(lo)).sort((a, b) => a - b)[(g.length - lo) >> 1]; if (!(g[k] > med * 8)) continue; // yalnız belirgin ton
    const near = (i) => { let v = 0; for (let j = Math.max(1, i - 2); j <= i + 2 && j < g.length; j++) v = Math.max(v, g[j]); return v; }; if (k / 2 > lo && near(Math.round(k / 2)) > g[k] * 0.4) k = Math.round(k / 2);
    hits.push({ f: k * df, v: g[k], thr: thr ? F.hold(thr, s.t[o]) * tk : NaN, h: [2, 3, 4].map((n) => k * n < g.length && near(k * n) > med * 6) });
  }
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1]; const spread = (a) => { const c = med([...a]); return med(a.map((v) => Math.abs(v - c))) / c; };
  const strong = hits.filter((h) => h.v > (F.maxOf(hits.map((x) => x.v)) || 0) * 0.2); const hover = log.param('MOT_THST_HOVER'); let base = p[0].f; let mode = 0; let ref = 0;
  if (strong.length >= 3) {
    base = med(strong.map((h) => h.f)); const T = hover > 0 ? strong.filter((h) => h.thr > 0.05) : [];
    if (T.length >= 3) { const n = T.map((h) => h.f * Math.sqrt(hover / h.thr)); if (spread(n) <= Math.max(0.02, spread(T.map((h) => h.f)))) { base = med(n); mode = 1; ref = Number(hover.toFixed(4)); } }
  }
  const E = F.tb(log, 'ESC'); if (E && E.has('RPM') && F.maxOf(E.col('RPM')) > 500) { mode = 3; ref = 1; }
  const harm = [1]; [2, 3, 4].forEach((n, k) => { if (strong.length && strong.filter((h) => h.h[k]).length > strong.length / 2) harm.push(n); });
  const freq = Math.round(base); const mask = harm.reduce((a, k) => a | (1 << (k - 1)), 0) | (harm.length === 1 ? 2 : 0);
  return { peaks: p, base, harmonics: harm, nyquist: s.rate / 2, windows: strong.length, params: { INS_HNTCH_ENABLE: 1, INS_HNTCH_MODE: mode, INS_HNTCH_FREQ: freq, INS_HNTCH_BW: Math.max(5, Math.round(freq / 2)), INS_HNTCH_REF: ref, INS_HNTCH_ATT: 40, INS_HNTCH_HMNCS: mask } };
}

module.exports = { fft, magnitude, sources, samples, spectrum, spectrogram, peaks, notch, rateOf };
