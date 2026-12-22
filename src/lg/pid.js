'use strict';

// PID değerlendirmesi: istenen/gerçekleşen açısal hız, basamak yanıtı (Wiener ters evrişimi) ve gecikme.
//   sources(log) → [{ id, label }]     review(log, id) → { t, tar, act, step: { t, y, lo, hi }, delay, overshoot, rise, rms, terms }
const F = require('./flight');
const { fft, rateOf } = require('./fft');

const PIDS = [['PIDR', 'Roll rate'], ['PIDP', 'Pitch rate'], ['PIDY', 'Yaw rate'], ['PIDA', 'Altitude (accel Z)'], ['PIDS', 'Steering'], ['PIQR', 'Q roll rate'], ['PIQP', 'Q pitch rate'], ['PIQY', 'Q yaw rate'], ['PIQA', 'Q accel Z']];
function sources(log) {
  const out = [];
  if (log.kind === 'df') {
    for (const [n, l] of PIDS) { const T = F.tb(log, n); if (T && T.has('Tar') && T.n > 200) out.push({ id: n, label: `${n} · ${l}`, unit: /[AS]$/.test(n) ? '' : '°/s' }); }
    const R = F.tb(log, 'RATE'); if (R && R.n > 200) for (const [a, d, l] of [['R', 'RDes', 'Roll'], ['P', 'PDes', 'Pitch'], ['Y', 'YDes', 'Yaw']]) if (R.has(a) && R.has(d)) out.push({ id: `RATE.${a}`, label: `RATE · ${l} rate`, unit: '°/s' });
    const A = F.tb(log, 'ATT'); if (A && A.n > 200) for (const [a, d, l] of [['Roll', 'DesRoll', 'Roll'], ['Pitch', 'DesPitch', 'Pitch']]) if (A.has(d)) out.push({ id: `ATT.${a}`, label: `ATT · ${l}`, unit: '°' });
  }
  if (log.kind === 'tlog') { const T = F.tb(log, 'PID_TUNING'); if (T && T.n > 200) { const ax = [...new Set(T.col('axis'))]; for (const a of ax) out.push({ id: `PT.${a}`, label: `PID_TUNING · ${['', 'Roll', 'Pitch', 'Yaw', 'AccZ', 'Steer', 'Landing'][a] || a}`, unit: '' }); } }
  return out;
}

function get(log, id) {
  const [n, a] = id.split('.');
  if (n === 'PT') { const T = F.tb(log, 'PID_TUNING'); const ax = T.col('axis'); const rows = []; for (let i = 0; i < T.n; i++) if (ax[i] === Number(a)) rows.push(i); const g = (f) => { const c = T.col(f); return Float64Array.from(rows, (i) => c[i]); }; const tt = T.times(); return { t: Float64Array.from(rows, (i) => tt[i]), tar: g('desired'), act: g('achieved'), terms: { P: g('P'), I: g('I'), D: g('D'), FF: g('FF') } }; }
  const T = F.tb(log, n); if (!T) throw Object.assign(new Error('yok'), { code: 'not_found' });
  const t = T.times();
  if (n === 'RATE') return { t, tar: T.col({ R: 'RDes', P: 'PDes', Y: 'YDes' }[a]), act: T.col(a), terms: {} };
  if (n === 'ATT') return { t, tar: T.col(`Des${a}`), act: T.col(a), terms: {} };
  const k = /[AS]$/.test(n) ? 1 : 180 / Math.PI; const c = (f) => { const y = T.col(f); return k === 1 ? y : y.map((v) => v * k); };
  const terms = {}; for (const q of ['P', 'I', 'D', 'FF']) if (T.has(q)) terms[q] = T.col(q);
  let act; if (T.has('Act')) act = c('Act'); else { const tar = c('Tar'); const e = c('Err'); act = tar.map((v, i) => v - e[i]); }
  return { t, tar: c('Tar'), act, terms, dmod: T.has('Dmod') ? T.col('Dmod') : null };
}

// Basamak yanıtı: üst üste binen Hann pencerelerinde Wiener ters evrişim, ardından birikimli toplam
function stepResponse(t, tar, act, { win = 2, span = 0.5, minInput } = {}) {
  const rate = rateOf(t); if (!(rate > 0)) return null; const dt = 1 / rate;
  let n = 1; while (n < win * rate) n <<= 1; const len = Math.min(n >> 1, Math.round(span * rate)); if (n < 32 || t.length < n || len < 4) return null;
  // Eşit aralığa getir (kayıtta atlanan örnekler olabilir)
  const N = Math.min(4e6, Math.floor((t[t.length - 1] - t[0]) * rate)); const x = new Float64Array(N); const y = new Float64Array(N); let j = 0; const gap = new Uint8Array(N);
  for (let i = 0; i < N; i++) { const q = t[0] + i * dt; while (j + 1 < t.length && t[j + 1] < q) j++; const b = Math.min(j + 1, t.length - 1); const d = t[b] - t[j]; const f = d > 0 ? Math.min(1, Math.max(0, (q - t[j]) / d)) : 0; x[i] = tar[j] + (tar[b] - tar[j]) * f; y[i] = act[j] + (act[b] - act[j]) * f; if (d > 0.3) gap[i] = 1; }
  let mx = 0; for (const v of x) if (Math.abs(v) > mx) mx = Math.abs(v); const lim = minInput ?? Math.max(1e-6, mx * 0.1); const all = [];
  for (let o = 0; o + n <= N; o += n >> 2) {
    let pk = 0; let bad = false; let ax = 0; let ay = 0; for (let i = 0; i < n; i++) { const v = Math.abs(x[o + i]); if (v > pk) pk = v; if (gap[o + i]) { bad = true; break; } ax += x[o + i]; ay += y[o + i]; } if (bad || pk < lim) continue; ax /= n; ay /= n;
    const xr = new Float64Array(n); const xi = new Float64Array(n); const yr = new Float64Array(n); const yi = new Float64Array(n);
    for (let i = 0; i < n; i++) { const w = 0.5 * (1 - Math.cos(2 * Math.PI * i / n)); xr[i] = (x[o + i] - ax) * w; yr[i] = (y[o + i] - ay) * w; }
    fft(xr, xi); fft(yr, yi); let pw = 0; for (let i = 0; i < n; i++) pw += xr[i] ** 2 + xi[i] ** 2; const reg = pw / n * 0.01; if (!(reg > 0)) continue;
    // H = Y·X* / (|X|² + düzen); ters dönüşüm eşlenik ile
    const hr = new Float64Array(n); const hi = new Float64Array(n); for (let i = 0; i < n; i++) { const d = xr[i] ** 2 + xi[i] ** 2 + reg; hr[i] = (yr[i] * xr[i] + yi[i] * xi[i]) / d; hi[i] = -(yi[i] * xr[i] - yr[i] * xi[i]) / d; }
    fft(hr, hi); const s = new Float64Array(len); let c = 0; for (let i = 0; i < len; i++) { c += hr[i] / n; s[i] = c; }
    all.push(s);
  }
  if (all.length < 1) return null;
  const T = Float64Array.from({ length: len }, (_, i) => i * dt); const mid = new Float64Array(len); const lo = new Float64Array(len); const hi = new Float64Array(len);
  for (let i = 0; i < len; i++) { const c = all.map((s) => s[i]).sort((a, b) => a - b); mid[i] = c[c.length >> 1]; lo[i] = c[Math.floor(c.length * 0.25)]; hi[i] = c[Math.min(c.length - 1, Math.floor(c.length * 0.75))]; }
  return { t: T, y: mid, lo, hi, windows: all.length, rate };
}

function review(log, id, { from = -Infinity, to = Infinity } = {}) {
  const d = get(log, id); let a = 0; let b = d.t.length; while (a < b && d.t[a] < from) a++; while (b > a && d.t[b - 1] > to) b--;
  const cut = (y) => (y ? y.subarray(a, b) : null); const t = cut(d.t); const tar = cut(d.tar); const act = cut(d.act); if (t.length < 100) throw Object.assign(new Error('veri az'), { code: 'few_points' });
  let s = 0; for (let i = 0; i < t.length; i++) s += (tar[i] - act[i]) ** 2;
  const st = stepResponse(t, tar, act); const o = { t, tar, act, terms: Object.fromEntries(Object.entries(d.terms).map(([k, v]) => [k, cut(v)])), dmod: cut(d.dmod), rms: Math.sqrt(s / t.length), rate: rateOf(t), step: st };
  if (st) {
    const n = st.y.length; const tail = st.y.subarray(Math.floor(n * 0.6)); const fin = F.meanOf(tail); const cross = (v) => { for (let i = 1; i < n; i++) if (st.y[i] >= v && st.y[i - 1] < v) return st.t[i - 1] + (v - st.y[i - 1]) / (st.y[i] - st.y[i - 1]) * (st.t[i] - st.t[i - 1]); return null; };
    const t10 = cross(0.1 * fin); const t90 = cross(0.9 * fin); const pk = F.maxOf(st.y);
    o.final = fin; o.delay = cross(0.5 * fin); o.rise = t10 !== null && t90 !== null ? t90 - t10 : null; o.overshoot = fin > 0.1 ? Math.max(0, (pk - fin) / fin * 100) : null;
  }
  return o;
}

module.exports = { sources, review, stepResponse };
