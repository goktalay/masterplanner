'use strict';

// Kayıttan pusula ayarı (Mission Planner MagCalib): küre → elipsoit → çapraz terimler, Levenberg–Marquardt ile.
// Model: B = M·(ham + ofs) (+ mot·I), M = [[dx,ox,oy],[ox,dy,oz],[oy,oz,dz]]; |B| = R en küçük kareler.
//   sources(log) → [{ id, label, n }]    collect(log, id, {thr}) → { pts, mot, motKind, old }    fit(veri, {mode, motor}) → sonuç

const F = require('./flight');
const { nth } = require('./analyze');
const { magField } = require('./expr');

// JtJ + λ·köşegen çözen küçük LM; f(p) artık dizisi doldurur
function lm(f, p0, m, { iters = 60 } = {}) {
  const n = p0.length; let p = p0.slice(); let r = new Float64Array(m); f(p, r); let c = r.reduce((a, v) => a + v * v, 0); let lam = 1e-3; const J = Array.from({ length: n }, () => new Float64Array(m)); const r2 = new Float64Array(m);
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < n; k++) { const h = Math.max(1e-4, Math.abs(p[k]) * 1e-5); const q = p.slice(); q[k] += h; f(q, r2); for (let i = 0; i < m; i++) J[k][i] = (r2[i] - r[i]) / h; }
    const A = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => { let s = 0; for (let i = 0; i < m; i++) s += J[a][i] * J[b][i]; return s; })); const g = J.map((j) => { let s = 0; for (let i = 0; i < m; i++) s += j[i] * r[i]; return s; });
    let ok = false;
    for (let t = 0; t < 12; t++) {
      const M = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lam) + 1e-12 : v))); const d = solve(M, g.map((v) => -v)); if (!d) { lam *= 10; continue; }
      const q = p.map((v, k) => v + d[k]); f(q, r2); const c2 = r2.reduce((a, v) => a + v * v, 0);
      if (c2 < c) { const rel = (c - c2) / c; p = q; r = Float64Array.from(r2); c = c2; lam = Math.max(1e-12, lam / 10); ok = rel > 1e-10; break; }
      lam *= 10;
    }
    if (!ok) break;
  }
  return { p, cost: c, rms: Math.sqrt(c / m) };
}
function solve(A, b) {
  const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) { let k = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[k][i])) k = j; if (!(Math.abs(M[k][i]) > 1e-300)) return null; [M[i], M[k]] = [M[k], M[i]]; for (let j = i + 1; j < n; j++) { const q = M[j][i] / M[i][i]; for (let c = i; c <= n; c++) M[j][c] -= q * M[i][c]; } }
  const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; } return x;
}

function sources(log) {
  const out = [];
  if (log.kind === 'df') { for (let k = 0; k < 3; k++) { const s = nth(log, 'MAG', 'MagX', k); if (s && s.x.length > 10) out.push({ id: String(k), label: `MAG[${k}]`, n: s.x.length, index: k }); } } else if (log.kind === 'tlog') [['RAW_IMU', 0], ['SCALED_IMU2', 1], ['SCALED_IMU3', 2]].forEach(([n, k]) => { const T = F.tb(log, n); if (T && T.col('xmag').some((v) => v !== 0)) out.push({ id: String(k), label: n, n: T.n, index: k }); });
  return out;
}

const suf = (k) => (k ? String(k + 1) : '');
// Kayıttaki değerlerden pusulanın o anki düzeltmesi geri alınır → ham alan. Gaz eşiği: yalnız thr üstündeki örnekler
function collect(log, id, { thr = 0, from = -Infinity, to = Infinity } = {}) {
  const k = Number(id); const df = log.kind === 'df'; const s = suf(k);
  const cur = (n, d) => ['X', 'Y', 'Z'].map((a) => log.param(`COMPASS_${n}${s}_${a}`) ?? d);
  const old = { ofs: cur('OFS', 0), dia: cur('DIA', 1).map((v) => v || 1), odi: cur('ODI', 0), mot: cur('MOT', 0), motct: log.param('COMPASS_MOTCT') || 0 };
  let m; let ofs = null; let mo = null;
  if (df) { m = ['MagX', 'MagY', 'MagZ'].map((f) => nth(log, 'MAG', f, k)); ofs = ['OfsX', 'OfsY', 'OfsZ'].map((f) => nth(log, 'MAG', f, k)); mo = ['MOX', 'MOY', 'MOZ', 'MOfsX', 'MOfsY', 'MOfsZ'].map((f) => nth(log, 'MAG', f, k)); if (mo[3]) mo = mo.slice(3); if (ofs.some((x) => !x)) ofs = null; if (mo.slice(0, 3).some((x) => !x)) mo = null; } else m = ['xmag', 'ymag', 'zmag'].map((f) => F.tb(log, ['RAW_IMU', 'SCALED_IMU2', 'SCALED_IMU3'][k]).main(f));
  if (m.some((x) => !x)) throw Object.assign(new Error('MAG yok'), { code: 'no_data' });
  // Kayıttaki alan = M·(ham + ofs) + motor payı → ham = M⁻¹·(alan − motor) − ofs
  const [dx, dy, dz] = old.dia; const [ox, oy, oz] = old.odi; const M = [[dx, ox, oy], [ox, dy, oz], [oy, oz, dz]];
  const C = df && F.tb(log, 'CTUN'); const tf = C && F.pick(C, ['ThO', 'ThrOut']); const thrS = tf ? C.series(tf) : log.kind === 'tlog' && F.tb(log, 'VFR_HUD') ? F.tb(log, 'VFR_HUD').main('throttle') : null; const tk = tf === 'ThO' ? 100 : tf ? 0.1 : 1;
  const bat = F.battery(log); const cS = bat && bat.curr && F.maxOf(bat.curr.y) > 1 ? bat.curr : null;
  const pts = []; const mot = []; const thro = []; const time = [];
  for (let i = 0; i < m[0].x.length; i++) {
    const t = m[0].x[i]; if (t < from || t > to) continue; const v = [m[0].y[i], m[1].y[i], m[2].y[i]]; if (v.every((q) => q === 0) || v.some(Number.isNaN)) continue;
    const th = thrS ? F.hold(thrS, t) * tk : 0; if (thr > 0 && !(th >= thr)) continue;
    const e = v.map((q, a) => q - (mo ? mo[a].y[i] || 0 : 0)); const o = ofs ? ofs.map((q) => q.y[i]) : old.ofs; const raw = solve(M, e) || e;
    pts.push(raw.map((q, a) => q - o[a])); mot.push(cS ? F.hold(cS, t) || 0 : (th || 0) / 100); thro.push(th || 0); time.push(t);
  }
  // Dünya manyetik alanının şiddeti (mGauss): elipsoit uydurmasında yarıçap olarak kullanılır
  const tr = F.track(log); const e = tr.t.length ? magField(tr.lat[0], tr.lng[0]) : null;
  return { field: e ? e.intensity * 1000 : null, pts, mot, motKind: cS ? 2 : thrS ? 1 : 0, old, index: k, time, total: m[0].x.length };
}

// Aynı 20 birimlik kutuya en çok 3 nokta; en uzak 1/16 aykırı sayılıp atılır (Mission Planner ile aynı)
function thin(pts, { grid = 20, max = 3 } = {}) {
  const c = new Map(); let keep = [];
  pts.forEach((p, i) => { const k = p.map((v) => Math.trunc(v / grid)).join(','); const n = c.get(k) || 0; if (n < max) { c.set(k, n + 1); keep.push(i); } });
  const mid = [0, 1, 2].map((a) => { let lo = Infinity; let hi = -Infinity; for (const i of keep) { lo = Math.min(lo, pts[i][a]); hi = Math.max(hi, pts[i][a]); } return (lo + hi) / 2; });
  const r = (i) => Math.hypot(pts[i][0] - mid[0], pts[i][1] - mid[1], pts[i][2] - mid[2]);
  keep.sort((a, b) => r(a) - r(b)); keep = keep.slice(0, keep.length - Math.floor(keep.length / 16)); return keep.sort((a, b) => a - b);
}

function fit(data, { mode = 'offsets', motor = false, field = data.field || null } = {}) {
  const idx = thin(data.pts, motor ? { grid: 20, max: 12 } : {}); if (idx.length < 10) throw Object.assign(new Error('nokta az'), { code: 'few_points' });
  const P = idx.map((i) => data.pts[i]); const I = idx.map((i) => data.mot[i]); const m = P.length; const useMot = motor && data.motKind > 0;
  const avg = P.reduce((s, p) => s + Math.hypot(...p), 0) / m; const mid = [0, 1, 2].map((a) => -(Math.max(...P.map((p) => p[a])) + Math.min(...P.map((p) => p[a]))) / 2);
  // q = [ofs3, R, (mot3), (dia3), (odi3)]; R sabit alan bilinmiyorsa küre uydurmasından
  const model = (q, out, R, nm, dia, odi) => { for (let i = 0; i < m; i++) { const k = I[i]; const x = P[i][0] + q[0]; const y = P[i][1] + q[1]; const z = P[i][2] + q[2]; const mx = nm ? q[nm] * k : 0; const my = nm ? q[nm + 1] * k : 0; const mz = nm ? q[nm + 2] * k : 0; const [dx, dy, dz] = dia ? [q[dia], q[dia + 1], q[dia + 2]] : [1, 1, 1]; const [ox, oy, oz] = odi ? [q[odi], q[odi + 1], q[odi + 2]] : [0, 0, 0]; out[i] = Math.hypot(dx * x + ox * y + oy * z + mx, ox * x + dy * y + oz * z + my, oy * x + oz * y + dz * z + mz) - (R ?? q[3]); } };
  let s = lm((q, o) => model(q, o, null, 0, 0, 0), [...mid, avg], m); if (useMot) s = lm((q, o) => model(q, o, null, 4, 0, 0), [...s.p, 0, 0, 0], m);
  const R = field && mode !== 'offsets' ? field : Math.abs(s.p[3]); let ofs = s.p.slice(0, 3); let mot = useMot ? s.p.slice(4, 7) : [0, 0, 0]; let dia = [1, 1, 1]; let odi = [0, 0, 0]; let rms = s.rms;
  if (mode !== 'offsets') {
    const nm = useMot ? 3 : 0; const nd = 3 + (useMot ? 3 : 0);
    // Yön kapsaması dar kayıtlarda çözüm uçup gitmesin: köşegenler 1'e, çapraz terimler 0'a zayıf bağlı (±0,1 ↔ 5 mGauss)
    const W = 50; const prior = (q, o, odd) => { for (let k = 0; k < 3; k++) { o[m + k] = (q[nd + k] - 1) * W; if (odd) o[m + 3 + k] = q[nd + 3 + k] * W; } };
    let e = lm((q, o) => { model(q, o, R, nm, nd, 0); prior(q, o, false); }, [...ofs, ...(useMot ? mot : []), 1, 1, 1], m + 3); if (mode === 'full') e = lm((q, o) => { model(q, o, R, nm, nd, nd + 3); prior(q, o, true); }, [...e.p, 0, 0, 0], m + 6);
    ofs = e.p.slice(0, 3); if (useMot) mot = e.p.slice(3, 6); dia = e.p.slice(nd, nd + 3); if (mode === 'full') odi = e.p.slice(nd + 3, nd + 6); rms = e.rms;
  }
  const { old } = data; const s2 = suf(data.index);
  const apply = (p, i, O, D, Q, T) => { const x = p[0] + O[0]; const y = p[1] + O[1]; const z = p[2] + O[2]; const k = data.mot[i]; return [D[0] * x + Q[0] * y + Q[1] * z + T[0] * k, Q[0] * x + D[1] * y + Q[2] * z + T[1] * k, Q[1] * x + Q[2] * y + D[2] * z + T[2] * k]; };
  const before = new Float64Array(data.pts.length); const after = new Float64Array(data.pts.length); const om = old.motct === data.motKind && data.motKind ? old.mot : [0, 0, 0];
  const cloud = []; const st = Math.max(1, Math.floor(data.pts.length / 1500));
  data.pts.forEach((p, i) => { const a = apply(p, i, old.ofs, old.dia, old.odi, om); const b = apply(p, i, ofs, dia, odi, mot); before[i] = Math.hypot(...a); after[i] = Math.hypot(...b); if (i % st === 0) cloud.push([...a, ...b]); });
  // Yön kapsaması: birim küre 18 bölgeye bölünür
  const bins = new Set(); for (const p of P) { const v = p.map((q, a) => q + ofs[a]); const n = Math.hypot(...v) || 1; bins.add(`${Math.min(2, Math.floor((v[2] / n + 1) * 1.5))},${Math.floor((Math.atan2(v[1], v[0]) / Math.PI + 1) * 3) % 6}`); }
  const r1 = (v, d) => Number(v.toFixed(d)); const params = { COMPASS_LEARN: 0 }; ['X', 'Y', 'Z'].forEach((a, k) => { params[`COMPASS_OFS${s2}_${a}`] = r1(ofs[k], 2); });
  if (mode !== 'offsets') ['X', 'Y', 'Z'].forEach((a, k) => { params[`COMPASS_DIA${s2}_${a}`] = r1(dia[k], 4); }); if (mode === 'full') ['X', 'Y', 'Z'].forEach((a, k) => { params[`COMPASS_ODI${s2}_${a}`] = r1(odi[k], 4); });
  if (useMot) { params.COMPASS_MOTCT = data.motKind; ['X', 'Y', 'Z'].forEach((a, k) => { params[`COMPASS_MOT${s2}_${a}`] = r1(mot[k], 3); }); }
  const sd = (y) => { const a = F.meanOf(y); let q = 0; for (const v of y) q += (v - a) ** 2; return Math.sqrt(q / y.length); };
  return { ofs, dia, odi, mot, radius: R, rms, points: m, coverage: bins.size / 18, params, time: Float64Array.from(data.time), before, after, cloud, sdBefore: sd(before), sdAfter: sd(after), suspect: (mode !== 'offsets' && bins.size < 9) || ofs.some((v) => Math.abs(v) > 1500) || dia.some((v) => v < 0.8 || v > 1.2) || odi.some((v) => Math.abs(v) > 0.2), motKind: useMot ? data.motKind : 0 };
}

module.exports = { sources, collect, fit, thin, lm, solve };
