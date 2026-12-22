'use strict';

// Otomatik kayıt çözümlemesi. Sınamalar ve eşikler: Mission Planner LogAnalyzer/py2exe/tests/*.py.
//   analyze(log) → [{ id, status: 'good'|'warn'|'fail'|'unknown'|'na', msg: 'kod', args: {…}, t?: ilgili an (sn), rows?: ayrıntı }]
// Metinler arayüzde 'lg.m.<kod>' anahtarıyla çevrilir. Tek örnekli eski (IMU, IMU2) ve örnekli yeni (IMU[0], IMU[1]) kayıtlar aynı biçimde okunur.

const F = require('./flight');
const { bisect } = require('./store');

const { tb, pick } = F;
const f1 = (v, d = 2) => Number(v.toFixed(d));

// k. örneğin serisi: IMU[k] ya da eski adla IMU<k+1>
function nth(log, name, field, k = 0) {
  const T = tb(log, name);
  if (T && T.has(field)) { const ins = T.instances(); if (ins.length > 1 || T.inst) { if (ins[k] !== undefined) return T.series(field, ins[k]); } else if (k === 0) return T.series(field); }
  if (k > 0) { const T2 = tb(log, `${name}${k + 1}`); if (T2 && T2.has(field)) return T2.series(field); }
  return null;
}
const slice = (s, a, b) => { const i = bisect(s.x, a); const j = bisect(s.x, b); return { x: s.x.subarray(i, j), y: s.y.subarray(i, j) }; };
const mean = F.meanOf;
const std = (y) => { const m = mean(y); let s = 0; for (const v of y) s += (v - m) ** 2; return Math.sqrt(s / (y.length || 1)); };
const absMax = (y) => { let m = 0; for (const v of y) if (Math.abs(v) > m) m = Math.abs(v); return m; };
// Barometre yüksekliği (yere göre): CTUN.BAlt / BarAlt, yoksa BARO.Alt
function relAlt(log) { const C = tb(log, 'CTUN'); const f = C && pick(C, ['BAlt', 'BarAlt']); return f ? C.series(f) : nth(log, 'BARO', 'Alt'); }

const T = {
  empty(log) {
    if (log.kind !== 'df') return null;
    const C = tb(log, 'CTUN'); const f = C && pick(C, ['ThO', 'ThrOut']);
    if (!f) return ['unknown', 'noData', { name: 'CTUN' }];
    const m = F.maxOf(C.col(f)); const lim = f === 'ThO' ? 0.2 : log.vehicle === 'copter' ? 200 : 20; const pct = m / lim * 20;
    return m < lim ? ['fail', 'emptyLog', { v: f1(pct, 0) }] : ['good', 'throttleMax', { v: f1(pct, 0) }];
  },
  params(log) {
    if (!log.params.size) return ['unknown', 'noData', { name: 'PARM' }];
    const bad = []; for (const [n, p] of log.params) if (Number.isNaN(p.value)) bad.push(n);
    if (bad.length) return ['fail', 'paramNaN', { names: bad.slice(0, 8).join(', ') }];
    if (log.vehicle === 'copter') {
      const w = (n, ok) => { const v = log.param(n); return v !== undefined && !ok(v) ? ['fail', 'paramBad', { name: n, v: f1(v, 3) }] : null; };
      const r = w('MAG_ENABLE', (v) => v === 1) || w('COMPASS_ENABLE', (v) => v === 1) || w('THR_MIN', (v) => v <= 200) || w('THR_MID', (v) => v >= 301 && v <= 699);
      if (r) return r;
    }
    return ['good', 'paramOk', { n: log.params.size }];
  },
  brownout(log) {
    if (log.kind !== 'df') return null;
    const arm = F.armChanges(log); if (!arm.length) return ['unknown', 'noArm', {}];
    const a = relAlt(log); if (!a) return ['unknown', 'noData', { name: 'CTUN' }];
    const armed = arm[arm.length - 1].armed; const alt = a.y[a.y.length - 1];
    return armed && alt > 3 ? ['fail', 'brownout', { v: f1(alt, 1) }, a.x[a.x.length - 1]] : ['good', 'brownoutOk', {}];
  },
  events(log) {
    if (log.kind !== 'df') return null;
    const NAMES = { '2/1': 'PPM', '3/1': 'COMPASS', '3/2': 'COMPASS', '5/1': 'FS_THR', '6/1': 'FS_BATT', '7/1': 'GPS', '8/1': 'GCS', '9/1': 'FENCE', '9/2': 'FENCE', '10/*': 'FLT_MODE', '11/2': 'GPS_GLITCH', '12/1': 'CRASH' };
    const seen = new Map(); let first;
    for (const e of F.errors(log)) {
      // Eski sınamanın bilmediği yeni alt sistemler de (EKF, titreşim, iç hata…) hata sayılır; 0 = hata düzeldi
      const n = NAMES[`${e.sub}/${e.code}`] || NAMES[`${e.sub}/*`] || (e.sub > 12 && e.code !== 0 ? F.SUBSYS[e.sub] || String(e.sub) : null);
      if (n) { seen.set(n, (seen.get(n) || 0) + 1); first ??= e.t; }
    }
    if (!seen.size) return ['good', 'eventsOk', {}];
    return [[...seen.keys()].every((k) => k === 'FENCE') ? 'warn' : 'fail', 'events', { list: [...seen].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ') }, first];
  },
  gps(log) {
    if (log.kind === 'df') { const g = F.errors(log).find((e) => e.sub === 11 && e.code === 2); if (g) return ['fail', 'gpsGlitch', {}, g.t]; }
    const src = { df: [['GPS'], ['NSats', 'NSat', 'numSV'], ['HDop', 'HDp', 'EPH'], 1, 'Status'], tlog: [['GPS_RAW_INT'], ['satellites_visible'], ['eph'], 0.01, 'fix_type'], ulog: [['vehicle_gps_position', 'sensor_gps'], ['satellites_used'], ['hdop'], 1, 'fix_type'] }[log.kind];
    const G = src[0].map((n) => tb(log, n)).find(Boolean); if (!G) return ['unknown', 'noData', { name: 'GPS' }];
    const fs = pick(G, src[1]); const fh = pick(G, src[2]); const st = G.has(src[4]) ? G.main(src[4]) : null; if (!fs || !fh) return ['unknown', 'noData', { name: 'GPS' }];
    const s = G.main(fs); const h = G.main(fh); let minS = Infinity; let maxH = 0; let at; let fixed = false;
    // Açılıştaki uydu arama dönemi sayılmaz: değerlendirme ilk 3B sabitlemeyle başlar
    for (let i = 0; i < s.y.length; i++) { if (!fixed && st && st.y[i] < 3) continue; fixed = true; const hd = h.y[i] * src[3]; if (s.y[i] < minS) { minS = s.y[i]; at = s.x[i]; } if (hd > maxH) maxH = hd; }
    if (!fixed) return ['fail', 'gpsNoFix', {}];
    const lv = minS < 5 || maxH > 10 ? 'fail' : minS < 6 || maxH > 3 ? 'warn' : 'good';
    return [lv, 'gps', { sats: minS, hdop: f1(maxH) }, lv === 'good' ? undefined : at];
  },
  compass(log) {
    const rows = []; let lv = 'good'; const up = (x) => { if (x === 'fail' || lv === 'good') lv = x; };
    const chk = (label, v) => { const m = Math.hypot(...v); if (m > 500) up('fail'); else if (m > 300) up('warn'); rows.push({ k: 'offset', name: label, v: f1(m, 0) }); };
    for (const k of ['', '2', '3']) { const v = ['X', 'Y', 'Z'].map((a) => log.param(`COMPASS_OFS${k}_${a}`)); if (v.every((x) => x !== undefined) && (k === '' || v.some((x) => x !== 0))) chk(`COMPASS_OFS${k}`, v); }
    const n = log.kind === 'df' ? 3 : 1; let any = false; let at;
    for (let k = 0; k < n; k++) {
      const m = log.kind === 'df' ? ['MagX', 'MagY', 'MagZ'].map((f) => nth(log, 'MAG', f, k)) : log.kind === 'tlog' && tb(log, 'RAW_IMU') ? ['xmag', 'ymag', 'zmag'].map((f) => tb(log, 'RAW_IMU').main(f)) : [null];
      if (m.some((x) => !x)) continue;
      let lo = Infinity; let hi = 0; let sum = 0; let c = 0; let zero = false;
      for (let i = 0; i < m[0].y.length; i++) { const r = Math.hypot(m[0].y[i], m[1].y[i], m[2].y[i]); if (r === 0) { zero = true; continue; } if (r < lo) lo = r; if (r > hi) { hi = r; at = m[0].x[i]; } sum += r; c++; }
      if (!c) { rows.push({ k: 'zeros', name: `MAG[${k}]` }); up('warn'); continue; }
      any = true; const ch = (hi - lo) / lo * 100; const avg = sum / c;
      if (ch > 35) up('fail'); else if (ch > 25) up('warn');
      if (avg < 120 || avg > 550) up('warn'); if (zero) up('warn');
      rows.push({ k: 'field', name: `MAG[${k}]`, min: f1(lo, 0), max: f1(hi, 0), avg: f1(avg, 0), v: f1(ch, 0) });
    }
    if (!any && !rows.length) return ['unknown', 'noData', { name: 'MAG' }];
    return [lv, lv === 'good' ? 'compassOk' : 'compass', { v: Math.max(0, ...rows.filter((r) => r.k === 'field').map((r) => r.v)), o: Math.max(0, ...rows.filter((r) => r.k === 'offset').map((r) => r.v)) }, lv === 'good' ? undefined : at, rows];
  },
  gyroDrift(log) {
    if (log.kind !== 'df') return null;
    const a = ['GyrX', 'GyrY', 'GyrZ'].map((f) => nth(log, 'IMU', f, 0)); const b = ['GyrX', 'GyrY', 'GyrZ'].map((f) => nth(log, 'IMU', f, 1));
    if (a.some((x) => !x)) return ['unknown', 'noData', { name: 'IMU' }]; if (b.some((x) => !x)) return ['na', 'oneImu', {}];
    const [t0, t1] = [a[0].x[0], a[0].x[a[0].x.length - 1]]; let worst = 0; let at;
    for (let s = 0; s < 10; s++) { const p = t0 + (t1 - t0) * s / 10; const q = t0 + (t1 - t0) * (s + 1) / 10; for (let k = 0; k < 3; k++) { const m = mean(slice(a[k], p, q).y); const n = mean(slice(b[k], p, q).y); if (m !== null && n !== null && Math.abs(m - n) > worst) { worst = Math.abs(m - n); at = p; } } }
    const lv = worst > 0.05 ? 'fail' : worst > 0.03 ? 'warn' : 'good';
    return [lv, 'gyroDrift', { v: f1(worst, 3) }, lv === 'good' ? undefined : at];
  },
  imuMatch(log) {
    if (log.kind !== 'df') return null;
    const g = (k) => ['AccX', 'AccY', 'AccZ'].map((f) => nth(log, 'IMU', f, k)); const a = g(0); const b = g(1);
    if (a.some((x) => !x)) return ['unknown', 'noData', { name: 'IMU' }]; if (b.some((x) => !x)) return ['na', 'oneImu', {}];
    let j = 0; const f = [0, 0, 0]; let last = null; let max = 0; let at;
    for (let i = 0; i < a[0].x.length; i++) {
      const t = a[0].x[i]; while (j < b[0].x.length - 1 && b[0].x[j] < t) j++;
      const dt = last === null ? 0.1 : Math.min(0.1, Math.max(0, t - last)); last = t; const al = dt / (5 + dt); // 5 s zaman sabitli alçak geçiren
      for (let k = 0; k < 3; k++) f[k] += ((a[k].y[i] - b[k].y[j]) - f[k]) * al;
      const m = Math.hypot(...f); if (m > max) { max = m; at = t; }
    }
    const lv = max > 1.5 ? 'fail' : max > 0.75 ? 'warn' : 'good';
    return [lv, 'imuMatch', { v: f1(max) }, lv === 'good' ? undefined : at];
  },
  motorBalance(log) {
    if (log.kind !== 'df') return null; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const R = tb(log, 'RCOU'); if (!R) return ['unknown', 'noData', { name: 'RCOU' }];
    const col = []; for (let i = 1; i <= 14; i++) { const fn = log.param(`SERVO${i}_FUNCTION`); const motor = fn === undefined ? i <= 8 : (fn >= 33 && fn <= 40) || (fn >= 82 && fn <= 85); const f = pick(R, [`C${i}`, `Ch${i}`, `Chan${i}`]); if (f && motor) { const c = R.col(f); if (c.some((v) => v > 0 && v < 3000)) col.push([i, c]); } }
    if (col.length < 2) return ['unknown', 'noData', { name: 'RCOU' }];
    const lo = log.param('MOT_PWM_MIN') ?? log.param('RC3_MIN') ?? 1000; const hi = log.param('MOT_PWM_MAX') ?? log.param('RC3_MAX') ?? 2000;
    const spin = (log.param('MOT_SPIN_MIN') ?? 0.15) + 0.03; const lim = (lo || 1000) + spin * ((hi || 2000) - (lo || 1000)); // motorlar boşta dönerken sayılmaz
    const sum = col.map(() => 0); let n = 0;
    for (let i = 0; i < R.n; i++) { let s = 0; for (const [, c] of col) s += c[i]; if (s / col.length <= lim) continue; n++; col.forEach(([, c], k) => { sum[k] += c[i]; }); }
    if (!n) return ['unknown', 'noFlight', {}];
    const avg = sum.map((s) => s / n); const d = Math.max(...avg) - Math.min(...avg);
    return [d > 150 ? 'fail' : d > 75 ? 'warn' : 'good', 'motorBalance', { v: f1(d, 0) }, undefined, col.map(([i], k) => ({ k: 'motor', name: `C${i}`, v: f1(avg[k], 0) }))];
  },
  vibration(log) {
    if (log.kind !== 'df') return null; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const s = ['AccX', 'AccY', 'AccZ'].map((f) => nth(log, 'IMU', f, 0)); if (s.some((x) => !x)) return ['unknown', 'noData', { name: 'IMU' }];
    const md = F.modes(log); const end = log.range()[1]; let best = null;
    md.forEach((m, i) => { if (m.name !== 'LOITER') return; const e = md[i + 1] ? md[i + 1].t : end; if (e - m.t > 10 && (!best || e - m.t > best[1] - best[0])) best = [m.t, e]; });
    if (!best) return ['unknown', 'noLoiter', {}];
    const [x, y, z] = s.map((q) => 2 * std(slice(q, ...best).y));
    return [x > 3 || y > 3 || z > 5 ? 'fail' : x > 1.5 || y > 1.5 || z > 2 ? 'warn' : 'good', 'vibration', { x: f1(x), y: f1(y), z: f1(z) }, best[0]];
  },
  thrust(log) {
    if (log.kind !== 'df') return null; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const C = tb(log, 'CTUN'); const A = tb(log, 'ATT'); if (!C || !A) return ['unknown', 'noData', { name: C ? 'ATT' : 'CTUN' }];
    const fo = pick(C, ['ThO', 'ThrOut']); const fc = pick(C, ['CRt', 'CRate']); if (!fo || !fc) return ['unknown', 'noData', { name: 'CTUN' }];
    const o = C.col(fo); const c = C.col(fc); const t = C.times(); const cf = C.field(fc); const k = cf.unit === 'm/s' ? cf.mult * 100 : 1; // cm/sn
    const lim = fo === 'ThO' ? 0.7 : 700; const at = A.times(); const r = A.col('Roll'); const p = A.col('Pitch'); let start = -1; let worst = null;
    const seg = (a, b) => { if (b - a <= 50) return; const m = mean(c.subarray(a, b)) * k; if (!worst || m < worst[0]) worst = [m, t[a], mean(o.subarray(a, b)) / lim * 70]; };
    for (let i = 0; i <= o.length; i++) { let hi = i < o.length && o[i] > lim; if (hi) { const q = Math.min(A.n - 1, bisect(at, t[i])); if (Math.abs(r[q]) > 20 || Math.abs(p[q]) > 20) hi = false; } if (hi) { if (start < 0) start = i; } else if (start >= 0) { seg(start, i); start = -1; } }
    if (!worst || worst[0] >= 100) return ['good', 'thrustOk', {}];
    return [worst[0] < 50 ? 'fail' : 'warn', 'thrust', { v: f1(worst[0], 0), thr: f1(worst[2], 0) }, worst[1]];
  },
  pitchRoll(log) {
    const A = F.attitude(log); if (!A) return ['unknown', 'noData', { name: 'ATT' }]; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const cd = log.param('ANGLE_MAX'); const dg = log.param('ATC_ANGLE_MAX'); const max = dg !== undefined ? dg : cd !== undefined ? cd / 100 : 45;
    const md = F.modes(log); const alt = log.kind === 'df' ? relAlt(log) : (() => { const tr = F.track(log); return { x: tr.t, y: tr.rel }; })(); let j = 0; let w = null;
    for (let i = 0; i < A.t.length; i++) {
      const t = A.t[i]; while (j + 1 < md.length && md[j + 1].t <= t) j++;
      if (md[j] && /^(ACRO|SPORT|FLIP|AUTOTUNE|THROW|TURTLE|Acro|Manual)$/.test(md[j].name)) continue;
      const v = Math.max(Math.abs(A.roll[i]), Math.abs(A.pitch[i])); if (v <= max + 10 || (w && v <= w[0])) continue;
      if (alt && !(F.hold(alt, t) > 2)) continue;
      w = [v, t, Math.abs(A.roll[i]) >= Math.abs(A.pitch[i]) ? 'Roll' : 'Pitch'];
    }
    return w ? ['fail', 'lean', { axis: w[2], v: f1(w[0], 1), max: f1(max, 0) }, w[1]] : ['good', 'leanOk', { max: f1(max, 0) }];
  },
  vcc(log) {
    let s = null; let k = 1;
    if (log.kind === 'df') { for (const [n, m] of [['POWR', 1], ['CURR', 0.001], ['MCU', 1]]) { const P = tb(log, n); const f = P && pick(P, n === 'MCU' ? ['MVolt'] : ['Vcc']); if (f && (n !== 'MCU')) { s = P.main(f); k = F.maxOf(s.y) > 100 ? 0.001 : m === 1 ? 1 : m; break; } } } else if (log.kind === 'tlog') { const P = tb(log, 'POWER_STATUS') || tb(log, 'HWSTATUS'); if (P) { s = P.main('Vcc'); k = 0.001; } } else { const P = tb(log, 'system_power'); if (P && P.has('voltage5v_v')) s = P.main('voltage5v_v'); }
    if (!s) return ['unknown', 'noData', { name: 'POWR' }];
    const y = s.y.filter((v) => v > 0); if (!y.length) return ['unknown', 'noData', { name: 'Vcc' }];
    const lo = F.minOf(y) * k; const hi = F.maxOf(y) * k;
    const lv = lo < 4.6 ? 'fail' : hi - lo > 0.3 ? 'warn' : 'good'; let at; if (lv !== 'good') at = s.x[s.y.indexOf(F.minOf(y))];
    return [lv, 'vcc', { min: f1(lo), diff: f1(hi - lo) }, at];
  },
  performance(log) {
    if (log.kind !== 'df') return null; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const P = tb(log, 'PM'); const a = P && pick(P, ['NLon', 'NL']); const b = P && pick(P, ['NLoop', 'NLoops', 'NL']); if (!a || !b || a === b) return ['unknown', 'noData', { name: 'PM' }];
    const n = P.col(a); const m = P.col(b); const t = P.times(); let slow = 0; let max = 0; let at;
    for (let i = 1; i < P.n; i++) { if (!m[i]) continue; const v = n[i] / m[i] * 100; if (v > 6) slow++; if (v > max) { max = v; at = t[i]; } } // ilk satır açılıştır
    const lv = max > 10 || slow > 6 ? 'fail' : max > 6 ? 'warn' : 'good';
    return [lv, 'performance', { v: f1(max, 1), n: slow }, lv === 'good' ? undefined : at];
  },
  nan(log) {
    const bad = []; for (const X of log.list) { if (!X.n || /^(PARM|FMT|FMTU|UNIT|MULT)$|^PARAM_VALUE/.test(X.name)) continue; for (const f of X.fields) if (/^f/.test(f.type)) { const ok = X.n > 200000 && !X.cols.has(f.name); const c = X.col(f.name); if (c.some(Number.isNaN)) bad.push(`${X.name}.${f.name}`); if (ok) X.cols.delete(f.name); if (bad.length > 11) break; } if (bad.length > 11) break; }
    // tlog ve ulog'da NaN "değer yok" demektir; hata sayılmaz
    if (log.kind !== 'df') return null;
    return bad.length ? ['fail', 'nan', { list: bad.join(', ') }] : ['good', 'nanOk', {}];
  },
  dupe(log) {
    const A = F.attitude(log); if (!A || A.t.length < 60) return ['unknown', 'noData', { name: 'ATT' }];
    const p = A.pitch; const n = p.length; const step = Math.floor(n / 11); const index = new Map();
    for (let i = 0; i < n; i++) { const l = index.get(p[i]); if (l) { if (l.length < 5000) l.push(i); } else index.set(p[i], [i]); }
    for (let k = 1; k <= 10; k++) {
      const s = k * step; if (s + 20 > n) break; let flat = true; for (let i = 1; i < 20; i++) if (p[s + i] !== p[s]) { flat = false; break; } if (flat) continue;
      for (const q of index.get(p[s]) || []) { if (q === s || q + 20 > n) continue; let same = true; for (let i = 0; i < 20; i++) if (p[q + i] !== p[s + i]) { same = false; break; } if (same) return ['fail', 'dupe', { a: f1(A.t[s], 1), b: f1(A.t[q], 1) }, A.t[s]]; }
    }
    return ['good', 'dupeOk', {}];
  },
  autotune(log) {
    if (log.kind !== 'df') return null; if (log.vehicle !== 'copter') return ['na', 'copterOnly', {}];
    const ses = []; for (const e of F.events(log)) { if (e.id === 30) ses.push({ t: e.t, r: null }); if (ses.length) { const s = ses[ses.length - 1]; if (e.id === 33 || e.id === 37) s.r = s.r === 'fail' ? 'fail' : 'good'; if (e.id === 34) s.r = 'fail'; if (e.id === 35) s.limit = true; } }
    if (!ses.length) return ['na', 'noAutotune', {}];
    const lv = ses.some((s) => s.r === 'fail') ? 'fail' : ses.some((s) => s.r === 'good') ? 'good' : 'unknown';
    return [lv, lv === 'good' ? 'autotuneOk' : lv === 'fail' ? 'autotuneFail' : 'autotuneOpen', { n: ses.length }, ses[0].t];
  },
  optFlow(log) {
    if (log.kind !== 'df') return null;
    const O = tb(log, 'OF'); const A = tb(log, 'ATT'); if (!O || !A || !O.has('flowX')) return ['na', 'noFlow', {}];
    const ft = O.times(); const q = O.col('Qual'); const at = A.times(); const out = {}; const std5 = [];
    for (const [ax, ang] of [['X', 'Roll'], ['Y', 'Pitch']]) {
      const r = A.col(ang); let a = null; let b = null; for (let i = 0; i < A.n; i++) if (Math.abs(r[i]) > 15) { if (a === null) a = at[i]; b = at[i]; }
      const i0 = a === null ? 0 : bisect(ft, a); const i1 = a === null ? 0 : bisect(ft, b); if (i1 - i0 <= 100) return ['na', 'flowNoCal', {}];
      const x = []; const y = []; const bx = O.col(`body${ax}`); const fx = O.col(`flow${ax}`); for (let i = i0; i < i1; i++) if (Math.abs(bx[i]) > 0 && Math.abs(bx[i]) < 2 && q[i] > 124) { x.push(bx[i]); y.push(fx[i]); }
      if (x.length < 100) return ['fail', 'flowPoor', {}];
      const mx = mean(x); const my = mean(y); let sxx = 0; let sxy = 0; for (let i = 0; i < x.length; i++) { sxx += (x[i] - mx) ** 2; sxy += (x[i] - mx) * (y[i] - my); } const k = sxy / sxx; let e = 0; for (let i = 0; i < x.length; i++) e += (y[i] - my - k * (x[i] - mx)) ** 2;
      std5.push(Math.sqrt(e / (x.length - 2) / sxx) * 1000); out[ax] = Math.trunc(1000 * ((1 + 0.001 * (log.param(`FLOW_F${ax}SCALER`) || 0)) / k - 1));
    }
    if (Math.max(...std5) > 5) return ['fail', 'flowPoor', {}];
    return [Math.abs(out.X) > 200 || Math.abs(out.Y) > 200 ? 'fail' : 'good', 'flow', { x: out.X, y: out.Y }];
  },
  battery(log) {
    const b = F.battery(log); if (!b || !b.volt) return ['unknown', 'noData', { name: 'BAT' }];
    const crt = log.param('BATT_CRT_VOLT') || 0; const low = log.param('BATT_LOW_VOLT') || 0; let m = Infinity; let at; const arm = F.armChanges(log); let on = false; let j = 0;
    for (let i = 0; i < b.volt.x.length; i++) { while (j < arm.length && arm[j].t <= b.volt.x[i]) on = arm[j++].armed; if (on && b.volt.y[i] > 1 && b.volt.y[i] < m) { m = b.volt.y[i]; at = b.volt.x[i]; } }
    if (m === Infinity) return ['na', 'noFlight', {}];
    return [crt && m < crt ? 'fail' : low && m < low ? 'warn' : 'good', 'battery', { v: f1(m), low: f1(low), crt: f1(crt) }, at];
  },
};
const ORDER = ['empty', 'params', 'brownout', 'events', 'gps', 'compass', 'vcc', 'battery', 'vibration', 'imuMatch', 'gyroDrift', 'motorBalance', 'thrust', 'pitchRoll', 'performance', 'autotune', 'optFlow', 'nan', 'dupe'];
const CODES = ['noData', 'emptyLog', 'throttleMax', 'paramNaN', 'paramBad', 'paramOk', 'noArm', 'brownout', 'brownoutOk', 'eventsOk', 'events', 'gpsGlitch', 'gpsNoFix', 'gps', 'compassOk', 'compass', 'oneImu', 'gyroDrift', 'imuMatch', 'copterOnly', 'noFlight', 'motorBalance', 'noLoiter', 'vibration', 'thrustOk', 'thrust', 'lean', 'leanOk', 'vcc', 'performance', 'nan', 'nanOk', 'dupe', 'dupeOk', 'noAutotune', 'autotuneOk', 'autotuneFail', 'autotuneOpen', 'noFlow', 'flowNoCal', 'flowPoor', 'flow', 'battery', 'error'];

function analyze(log) {
  const out = [];
  for (const id of ORDER) {
    let r; try { r = T[id](log); } catch (e) { r = ['unknown', 'error', { e: String(e.message) }]; }
    if (r) out.push({ id, status: r[0], msg: r[1], args: r[2], t: r[3], rows: r[4] });
  }
  return out;
}

// Titreşim raporu: VIBE (df), VIBRATION (tlog). Sınırlar Mission Planner titreşim göstergesindeki gibi 30 ve 60 m/s²
function vibration(log) {
  const V = log.kind === 'tlog' ? tb(log, 'VIBRATION') : log.kind === 'df' ? tb(log, 'VIBE') : null; if (!V) return { imus: [] };
  const names = log.kind === 'tlog' ? ['vibration_x', 'vibration_y', 'vibration_z'] : ['VibeX', 'VibeY', 'VibeZ']; const ins = V.instances(); const imus = [];
  for (const k of ins.length ? ins : [null]) {
    const ax = names.map((n) => { const y = V.series(n, k).y; const s = Float64Array.from(y).sort(); return { avg: mean(y), p95: s[Math.floor(s.length * 0.95)] ?? 0, max: s[s.length - 1] ?? 0 }; });
    const last = (n) => { if (!V.has(n)) return null; const y = V.series(n, k).y; return y[y.length - 1] - y[0]; };
    const clips = log.kind === 'tlog' ? [last('clipping_0'), last('clipping_1'), last('clipping_2')] : V.has('Clip') ? [last('Clip')] : [last('Clip0'), last('Clip1'), last('Clip2')].filter((c) => c !== null);
    const w = Math.max(...ax.map((a) => a.p95)); const cl = clips.reduce((a, b) => a + (b || 0), 0);
    imus.push({ inst: k, table: V.name, fields: names, axes: ax, clips, status: w > 60 || cl > 100 ? 'fail' : w > 30 || cl > 0 ? 'warn' : 'good' });
  }
  return { imus };
}

module.exports = { analyze, vibration, nth, slice, ORDER, CODES };
