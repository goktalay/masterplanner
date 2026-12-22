'use strict';

// Grafik ifadeleri (mavgraph / pymavlink sözdizimi) için güvenli çözümleyici ve değerlendirici. eval KULLANMAZ.
//   parseSeries('ATT.Roll degrees(x):2 A.b{A.c==1}') → [{ src, label, axis: 'l' | 'r', ast, cond, refs }]
//   compile(series, log, opts) → { x: Float64Array, y: Float64Array, name }
// Bir ifade, içinde geçen iletilerden biri her geldiğinde yeniden hesaplanır (bütün iletiler en az bir kez gelmişse).
// Kaynak: Mission Planner mavextra.py ve DFLogScript.cs. lowpass/diff/delta gibi durumlu işlevler anahtara göre belleklenir.

class ExprError extends Error { constructor(msg, pos) { super(msg); this.code = 'bad_expr'; this.pos = pos; } }

// ---- Sözcükleme ----
const OPS = ['**', '//', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '<', '>', '&', '|', '^', '~', '!', '(', ')', '[', ']', '{', '}', ',', '.', ':'];
function lex(src) {
  const out = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    let m = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 64));
    if (m) { out.push({ k: 'num', v: Number(m[0]), p: i, e: i + m[0].length }); i += m[0].length; continue; }
    m = /^[A-Za-z_][A-Za-z0-9_]*(?:@\d+\.\d+)?/.exec(src.slice(i, i + 200));
    if (m) { out.push({ k: 'id', v: m[0], p: i, e: i + m[0].length }); i += m[0].length; continue; }
    if (c === '"' || c === "'") { const j = src.indexOf(c, i + 1); if (j < 0) throw new ExprError('kapanmayan tırnak', i); out.push({ k: 'str', v: src.slice(i + 1, j), p: i, e: j + 1 }); i = j + 1; continue; }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`beklenmeyen karakter: ${c}`, i);
    out.push({ k: 'op', v: op, p: i, e: i + op.length }); i += op.length;
  }
  return out;
}

// ---- Çözümleme (Python önceliği) ----
const BIN = [['or', '||'], ['and', '&&'], ['==', '!=', '<', '>', '<=', '>='], ['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '//', '%']];
class Parser {
  constructor(src) { this.src = src; this.t = lex(src); this.i = 0; }
  get cur() { return this.t[this.i]; }
  is(v) { const c = this.cur; return !!c && (c.k === 'op' || c.k === 'id') && c.v === v; }
  eat(v) { if (!this.is(v)) { const c = this.cur; throw new ExprError(c ? `beklenen ${v}, gelen ${c.v}` : `beklenen ${v}, ifade bitti`, c ? c.p : this.src.length); } return this.t[this.i++]; }
  binary(lv = 0) {
    if (lv === 2 && this.is('not')) { this.i++; return { t: 'un', op: 'not', a: this.binary(2) }; }
    if (lv === BIN.length) return this.unary();
    let a = this.binary(lv + 1);
    while (this.cur && this.cur.k !== 'num' && this.cur.k !== 'str' && BIN[lv].includes(this.cur.v)) {
      const c = this.cur;
      // Serileri boşluk ayırır: "A.x -B.y" iki seridir, "A.x - B.y" ve "A.x-B.y" bir ifadedir
      if (this.depth === 0 && (c.v === '-' || c.v === '+') && this.i > 0 && c.p > this.t[this.i - 1].e && this.t[this.i + 1] && this.t[this.i + 1].p === c.e) break;
      this.i++;
      a = { t: 'bin', op: c.v, a, b: this.binary(lv + 1) };
    }
    return a;
  }
  unary() {
    if (this.is('-') || this.is('+') || this.is('~') || this.is('!')) { const op = this.t[this.i++].v; return { t: 'un', op, a: this.unary() }; }
    const a = this.postfix();
    if (this.is('**')) { this.i++; return { t: 'bin', op: '**', a, b: this.unary() }; }
    return a;
  }
  postfix() {
    const c = this.cur;
    if (!c) throw new ExprError('ifade eksik', this.src.length);
    let a;
    if (c.k === 'num') { this.i++; return { t: 'num', v: c.v }; }
    if (c.k === 'str') { this.i++; return { t: 'str', v: c.v }; }
    if (this.is('(')) { this.i++; const d = this.depth; this.depth = 1; a = this.binary(); this.eat(')'); this.depth = d; } else if (c.k === 'id') {
      this.i++;
      if (this.is('(')) {
        this.i++; const d = this.depth; this.depth = 1; const args = [];
        while (!this.is(')')) { args.push(this.binary()); if (!this.is(')')) this.eat(','); }
        this.eat(')'); this.depth = d;
        a = { t: 'call', f: c.v, args, p: c.p };
      } else a = { t: 'id', v: c.v, p: c.p };
    } else throw new ExprError(`beklenmeyen: ${c.v}`, c.p);
    // .alan ve [dizin] arada boşluk olmadan gelir
    while (this.cur && this.cur.p === this.t[this.i - 1].e && (this.is('.') || this.is('['))) {
      if (this.is('.')) { this.i++; const f = this.cur; if (!f || f.k !== 'id') throw new ExprError('alan adı eksik', this.src.length); this.i++; a = { t: 'mem', a, f: f.v }; } else { this.i++; const n = this.cur; if (!n || n.k !== 'num') throw new ExprError('dizin sayı olmalı', n ? n.p : this.src.length); this.i++; this.eat(']'); a = { t: 'idx', a, n: n.v }; }
    }
    return a;
  }
}

// İleti başvurusu: AD, AD[n], AD.alan, AD[n].alan, AD.alan[k], AD.alan.alt…  → { t: 'ref', msg, inst, field }
function fold(n, inCond, refs) {
  if (n.t === 'id' || n.t === 'mem' || n.t === 'idx') {
    const chain = []; let x = n;
    while (x.t === 'mem' || x.t === 'idx') { chain.unshift(x); x = x.a; }
    if (x.t === 'id') {
      let inst = null; let field = '';
      for (const c of chain) {
        if (c.t === 'idx') { if (!field && inst === null) inst = c.n; else field += `[${c.n}]`; } else field += field ? `.${c.f}` : c.f;
      }
      if (!chain.length && CONST[x.v] !== undefined) return { t: 'num', v: CONST[x.v] };
      const r = { t: 'ref', msg: x.v, inst, field: field || null, any: inCond && inst === null };
      refs.push(r);
      return r;
    }
    if (n.t === 'mem') return { ...n, a: fold(n.a, inCond, refs) };
    throw new ExprError('dizin yalnız iletilerde kullanılabilir', 0);
  }
  if (n.t === 'bin') return { ...n, a: fold(n.a, inCond, refs), b: fold(n.b, inCond, refs) };
  if (n.t === 'un') return { ...n, a: fold(n.a, inCond, refs) };
  if (n.t === 'call') { if (!Object.prototype.hasOwnProperty.call(FN, n.f)) throw new ExprError(`bilinmeyen işlev: ${n.f}`, n.p); return { ...n, args: n.args.map((a) => fold(a, inCond, refs)) }; }
  return n;
}

function parseSeries(src) {
  const p = new Parser(String(src || '')); const out = [];
  if (p.src.length > 4000) throw new ExprError('ifade çok uzun', 0);
  while (p.cur) {
    const start = p.cur.p; p.depth = 0;
    const raw = p.binary();
    let cond = null; let axis = 'l';
    if (p.is('{')) { p.i++; p.depth = 1; cond = p.binary(); p.eat('}'); }
    let end = p.t[p.i - 1].e;
    if (p.is(':')) { p.i++; const n = p.cur; if (!n) throw new ExprError('eksen eksik', p.src.length); p.i++; if (n.k === 'num' && n.v === 2) axis = 'r'; }
    if (p.is('{') && !cond) { p.i++; p.depth = 1; cond = p.binary(); end = p.t[p.i].e; p.eat('}'); }
    const refs = [];
    const ast = fold(raw, false, refs);
    if (cond) cond = fold(cond, true, refs);
    if (!refs.length) throw new ExprError('ifadede ileti alanı yok', start);
    out.push({ src: src.slice(start, end), axis, ast, cond, refs });
  }
  if (!out.length) throw new ExprError('boş ifade', 0);
  return out;
}

// ---- Vektör / dönüş dizeyi (pymavlink rotmat.from_euler) ----
const D2R = Math.PI / 180; const R2D = 180 / Math.PI;
const vec = (x, y, z) => ({ x, y, z });
function euler(r, p, y) {
  const cp = Math.cos(p); const sp = Math.sin(p); const sr = Math.sin(r); const cr = Math.cos(r); const sy = Math.sin(y); const cy = Math.cos(y);
  return [[cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy], [cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy], [-sp, sr * cp, cr * cp]];
}
const mul = (m, v) => vec(m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z, m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z, m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z);
const mulT = (m, v) => vec(m[0][0] * v.x + m[1][0] * v.y + m[2][0] * v.z, m[0][1] * v.x + m[1][1] * v.y + m[2][1] * v.z, m[0][2] * v.x + m[1][2] * v.y + m[2][2] * v.z);

// ---- Beklenen yer manyetik alanı (10° ızgara, iki yönlü doğrusal ara değer) ----
let MAG = null;
function magField(lat, lon) {
  if (!(lat >= -90 && lat < 90 && lon >= -180 && lon < 180)) return null;
  if (!MAG) MAG = require('../data/lgmag.json');
  const la = Math.floor(lat / 10); const lo = Math.floor(lon / 10); const i = la + 9; const j = lo + 18; const fy = lat / 10 - la; const fx = lon / 10 - lo;
  const at = (t) => { const a = t[i][j] + fx * (t[i][j + 1] - t[i][j]); const b = t[i + 1][j] + fx * (t[i + 1][j + 1] - t[i + 1][j]); return a + fy * (b - a); };
  return { declination: at(MAG.declination), inclination: at(MAG.inclination), intensity: at(MAG.intensity) };
}
// NED bileşenleri, mGauss
function earthField(lat, lon) { const f = magField(lat, lon); return f ? { ...f, ef: mul(euler(0, -f.inclination * D2R, f.declination * D2R), vec(f.intensity * 1000, 0, 0)) } : null; }

// ---- İşlevler. m: ileti görünümü ({ get(alan), has(alan) }), S: durum ({ mem, t, param }) ----
const has = (m, f) => m.has(f);
const attRad = (m) => (has(m, 'roll') ? [m.get('roll'), m.get('pitch'), m.get('yaw')] : [m.get('Roll') * D2R, m.get('Pitch') * D2R, m.get('Yaw') * D2R]);
const rot = (m) => euler(...attRad(m));
function latlon(m) {
  if (has(m, 'Lat')) return [m.get('Lat'), m.get('Lng'), has(m, 'Alt') ? m.get('Alt') : 0];
  const k = Math.abs(m.get('lat')) > 1000 || has(m, 'cog') || has(m, 'relative_alt') ? 1e-7 : 1;
  return [m.get('lat') * k, m.get(has(m, 'lon') ? 'lon' : 'lng') * k, has(m, 'alt') ? m.get('alt') * 0.001 : 0];
}
function haversine(la1, lo1, la2, lo2) {
  const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.sin((lo2 - lo1) * D2R / 2) ** 2 * Math.cos(la1 * D2R) * Math.cos(la2 * D2R);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
const fix = (m) => (has(m, 'fix_type') ? m.get('fix_type') : has(m, 'Status') ? m.get('Status') : 3);
function heading(mx, my, mz, r, decl) {
  const c = r[2]; const cp2 = 1 - c[0] * c[0];
  const hy = my * c[2] - mz * c[1]; const hx = mx * cp2 - c[0] * (my * c[1] + mz * c[2]);
  const h = Math.atan2(-hy, hx) * R2D + decl;
  return h < 0 ? h + 360 : h;
}
const magXyz = (m) => (has(m, 'MagX') ? [m.get('MagX'), m.get('MagY'), m.get('MagZ')] : [m.get('xmag'), m.get('ymag'), m.get('zmag')]);
const accXyz = (m) => (has(m, 'AccX') ? vec(m.get('AccX'), m.get('AccY'), m.get('AccZ')) : vec(m.get('xacc') * 9.81e-3, m.get('yacc') * 9.81e-3, m.get('zacc') * 9.81e-3));
const decl = (S, d) => (d === undefined ? (S.param('COMPASS_DEC') || 0) * R2D : d);
function ef(S, gps) { if (S.ef) return S.ef; if (fix(gps) < 3) return null; const [la, lo] = latlon(gps); S.ef = earthField(la, lo); return S.ef; }
const NAN3 = vec(NaN, NaN, NaN);
function delta(S, v, key, tus, angle) {
  const t = tus === undefined ? S.t : tus * 1e-6; const k = `δ${key}`; const l = S.mem.get(k); let ret = 0;
  if (l) { if (l[1] === t) return l[2]; let d = v - l[0]; if (angle) { if (d > 180) d -= 360; if (d < -180) d += 360; } ret = d / (t - l[1]); }
  S.mem.set(k, [v, t, ret]);
  return ret;
}
function quat(m) { const [a, b, c, d] = has(m, 'Q1') ? [m.get('Q1'), m.get('Q2'), m.get('Q3'), m.get('Q4')] : has(m, 'q[0]') ? [0, 1, 2, 3].map((i) => m.get(`q[${i}]`)) : [m.get('q1'), m.get('q2'), m.get('q3'), m.get('q4')]; return [Math.atan2(2 * (a * b + c * d), 1 - 2 * (b * b + c * c)), Math.asin(Math.max(-1, Math.min(1, 2 * (a * c - d * b)))), Math.atan2(2 * (a * d + b * c), 1 - 2 * (c * c + d * d))]; }
function gpsVel(m) {
  if (has(m, 'Spd')) return vec(m.get('Spd') * Math.cos(m.get('GCrs') * D2R), m.get('Spd') * Math.sin(m.get('GCrs') * D2R), has(m, 'VZ') ? m.get('VZ') : 0);
  if (has(m, 'vx')) return vec(m.get('vx') * 0.01, m.get('vy') * 0.01, m.get('vz') * 0.01);
  return vec(m.get('vel') * 0.01 * Math.cos(m.get('cog') * 1e-2 * D2R), m.get('vel') * 0.01 * Math.sin(m.get('cog') * 1e-2 * D2R), 0);
}
function expected(S, gps, att, yaw, adj) { const f = ef(S, gps); if (!f) return NAN3; const [r, p, y] = attRad(att); return mulT(euler(r + (adj[0] || 0) * D2R, p + (adj[1] || 0) * D2R, (yaw === null ? y : yaw) + (adj[2] || 0) * D2R), f.ef); }

const m1 = (f) => (S, x) => f(x);
const FN = {
  degrees: m1((x) => x * R2D), radians: m1((x) => x * D2R), sqrt: m1(Math.sqrt), sin: m1(Math.sin), cos: m1(Math.cos), tan: m1(Math.tan), asin: m1(Math.asin), acos: m1(Math.acos), atan: m1(Math.atan),
  exp: m1(Math.exp), log: m1(Math.log), log10: m1(Math.log10), abs: m1(Math.abs), fabs: m1(Math.abs), floor: m1(Math.floor), ceil: m1(Math.ceil), round: m1(Math.round), int: m1(Math.trunc), float: m1(Number), sign: m1(Math.sign),
  atan2: (S, a, b) => Math.atan2(a, b), pow: (S, a, b) => a ** b, hypot: (S, ...a) => Math.hypot(...a), min: (S, ...a) => Math.min(...a), max: (S, ...a) => Math.max(...a), constrain: (S, v, a, b) => Math.min(b, Math.max(a, v)),
  kmh: m1((x) => x * 3.6), wrap_360: m1((a) => (a > 360 ? a - 360 : a < 0 ? a + 360 : a)), wrap_180: m1((a) => (a > 180 ? a - 360 : a < -180 ? a + 360 : a)), angle_diff: (S, a, b) => { const r = a - b; return r > 180 ? r - 360 : r < -180 ? r + 360 : r; },
  lowpass(S, v, key, f) { const k = `lp${key}`; const l = S.mem.get(k); const r = l === undefined || Number.isNaN(l) ? v : f * l + (1 - f) * v; S.mem.set(k, r); return r; },
  diff(S, v, key) { const k = `Δ${key}`; const l = S.mem.get(k); S.mem.set(k, v); return l === undefined ? 0 : v - l; },
  delta: (S, v, key, tus) => delta(S, v, key, tus, false), delta_angle: (S, v, key, tus) => delta(S, v, key, tus, true),
  average(S, v, key, N) { const k = `av${key}`; let l = S.mem.get(k); if (!l) { l = new Array(Math.max(1, Math.min(100000, N | 0))).fill(v); S.mem.set(k, l); return v; } l.shift(); l.push(v); return l.reduce((a, b) => a + b, 0) / l.length; },
  second_derivative_5(S, v, key) { const k = `d5${key}`; const l = S.mem.get(k); if (!l) { S.mem.set(k, [S.t, new Array(5).fill(v)]); return 0; } const dt = S.t - l[0]; l[1].shift(); l[1].push(v); l[0] = S.t; return (l[1][4] + l[1][0] - 2 * l[1][2]) / (4 * dt * dt); },
  mag_heading: (S, m, att, d) => heading(...magXyz(m), rot(att), decl(S, d)), mag_heading_df: (S, m, att, d) => heading(...magXyz(m), rot(att), decl(S, d)),
  mag_field: (S, m) => Math.hypot(...magXyz(m)), mag_field_df: (S, m) => Math.hypot(...magXyz(m)),
  gravity: (S, m) => { const a = accXyz(m); return Math.hypot(a.x, a.y, a.z); },
  altitude(S, m, gp, gt) { const p0 = gp !== undefined ? gp : S.param('GND_ABS_PRESS') ?? S.param('BARO1_GND_PRESS'); if (p0 === undefined) return 0; const t0 = gt !== undefined ? gt : S.param('GND_TEMP') || 0; return Math.log(p0 / (m.get('press_abs') * 100)) * (t0 + 273.15) * 29.271267; },
  altitude2(S, m, gp, gt) { const p0 = gp !== undefined ? gp : S.param('GND_ABS_PRESS') ?? S.param('BARO1_GND_PRESS'); if (p0 === undefined) return 0; const t0 = gt !== undefined ? gt : S.param('GND_TEMP') || 0; return 153.8462 * (t0 + 273.15) * (1 - Math.exp(0.190259 * Math.log(m.get('press_abs') * 100 / p0))); },
  distance_home(S, m) { if (fix(m) < 2) return 0; const p = latlon(m); if (!S.first) { S.first = p; return 0; } return haversine(p[0], p[1], S.first[0], S.first[1]); },
  distance_two(S, a, b) { const p = latlon(a); const q = latlon(b); return haversine(p[0], p[1], q[0], q[1]); },
  distance_from(S, m, la, lo) { const p = latlon(m); return haversine(p[0], p[1], la, lo); }, distance_lat_lon: (S, a, b, c, d) => haversine(a, b, c, d),
  rotation_df: (S, m) => rot(m),
  earth_accel_df: (S, imu, att) => mul(rot(att), accXyz(imu)), earth_accel: (S, imu, att) => mul(rot(att), accXyz(imu)),
  earth_accel2_df(S, a, b, att) { const p = accXyz(a); const q = accXyz(b); return mul(rot(att), vec((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2)); },
  earth_gyro: (S, imu, att) => mul(rot(att), has(imu, 'GyrX') ? vec(imu.get('GyrX'), imu.get('GyrY'), imu.get('GyrZ')) : vec(imu.get('xgyro') * 1e-3, imu.get('ygyro') * 1e-3, imu.get('zgyro') * 1e-3)),
  gps_velocity_df: (S, m) => gpsVel(m), gps_velocity: (S, m) => gpsVel(m), gps_velocity_old: (S, m) => gpsVel(m), gps_vel_body: (S, m, att) => mulT(rot(att), gpsVel(m)), gps_velocity_body: (S, m, att) => mulT(rot(att), gpsVel(m)),
  // Optik akıştan yer hızı: gövde hızı = (akış − gövde dönüşü) × mesafe, sonra yer eksenine çevrilir
  flow_vel_ef(S, of, rf, att) { const d = has(rf, 'Dist1') ? rf.get('Dist1') : rf.get('Dist'); return mul(rot(att), vec((of.get('flowY') - of.get('bodyY')) * d, -(of.get('flowX') - of.get('bodyX')) * d, 0)); },
  expected_earth_field: (S, gps) => { const f = ef(S, gps); return f ? f.ef : NAN3; },
  expected_mag: (S, gps, att, ...adj) => expected(S, gps, att, null, adj),
  expected_mag_yaw(S, gps, att, mag, ...adj) { const f = ef(S, gps); return f ? expected(S, gps, att, heading(...magXyz(mag), rot(att), f.declination) * D2R, adj) : NAN3; },
  mag_yaw(S, gps, att, mag) { const f = ef(S, gps); return f ? heading(...magXyz(mag), rot(att), f.declination) : NaN; },
  earth_field_error(S, gps, k2) { const f = ef(S, gps); return f ? vec(k2.get('MN') - f.ef.x, k2.get('ME') - f.ef.y, k2.get('MD') - f.ef.z) : NAN3; },
  sim_body_rates(S, m) {
    const T = m.get('TimeUS'); const phi = m.get('Roll') * D2R; const th = m.get('Pitch') * D2R;
    const pd = delta(S, m.get('Roll'), 'sbr', T) * D2R; const td = delta(S, m.get('Pitch'), 'sbp', T) * D2R; const sd = delta(S, m.get('Yaw'), 'sby', T) * D2R;
    return vec(pd - sd * Math.sin(th), Math.cos(phi) * td + Math.sin(phi) * sd * Math.cos(th), Math.cos(phi) * sd * Math.cos(th) - Math.sin(phi) * td);
  },
  roll_rate: (S, m) => rates(m)[0], pitch_rate: (S, m) => rates(m)[1], yaw_rate: (S, m) => rates(m)[2],
  qroll: (S, m) => quat(m)[0] * R2D, qpitch: (S, m) => quat(m)[1] * R2D, qyaw: (S, m) => quat(m)[2] * R2D,
  armed: (S, m) => (m.get('base_mode') & 128 ? 1 : 0), mode: (S, m) => (m.get('type') === 6 ? NaN : m.get('custom_mode')),
  airspeed_estimate(S, g, w) { const d = w.get('direction') * D2R; return Math.hypot(g.get('vx') * 0.01 + w.get('speed') * Math.cos(d), g.get('vy') * 0.01 + w.get('speed') * Math.sin(d)); },
};
function rates(m) { const p = m.get('rollspeed'); const q = m.get('pitchspeed'); const r = m.get('yawspeed'); const phi = m.get('roll'); const th = m.get('pitch'); const k = q * Math.sin(phi) + r * Math.cos(phi); return [p + Math.tan(th) * k, q * Math.cos(phi) - r * Math.sin(phi), k / Math.cos(th)]; }
const CONST = { pi: Math.PI, e: Math.E, True: 1, False: 0 };

// ---- Değerlendirme ----
const small = (a, b) => a >= 0 && b >= 0 && a < 0x7fffffff && b < 0x7fffffff;
const big = (x) => (Number.isFinite(x) ? BigInt(Math.trunc(x)) : null);
const BINF = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '//': (a, b) => Math.floor(a / b), '%': (a, b) => a - b * Math.floor(a / b), '**': (a, b) => a ** b,
  '<': (a, b) => (a < b ? 1 : 0), '>': (a, b) => (a > b ? 1 : 0), '<=': (a, b) => (a <= b ? 1 : 0), '>=': (a, b) => (a >= b ? 1 : 0), '==': (a, b) => (a === b ? 1 : 0), '!=': (a, b) => (a !== b ? 1 : 0),
  '&': (a, b) => (small(a, b) ? a & b : big(a) === null || big(b) === null ? NaN : Number(big(a) & big(b))), '|': (a, b) => (small(a, b) ? a | b : big(a) === null || big(b) === null ? NaN : Number(big(a) | big(b))), '^': (a, b) => (small(a, b) ? a ^ b : big(a) === null || big(b) === null ? NaN : Number(big(a) ^ big(b))), '<<': (a, b) => a * 2 ** b, '>>': (a, b) => Math.floor(a / 2 ** b),
};
const VEC = { '+': (a, b) => vec(a.x + b.x, a.y + b.y, a.z + b.z), '-': (a, b) => vec(a.x - b.x, a.y - b.y, a.z - b.z) };
function build(n, S, bind) {
  switch (n.t) {
    case 'num': case 'str': { const { v } = n; return () => v; }
    case 'ref': return bind(n);
    case 'un': { const a = build(n.a, S, bind); return n.op === '-' ? () => -a() : n.op === '+' ? a : n.op === '~' ? () => ~a() : () => (a() ? 0 : 1); }
    case 'mem': { const a = build(n.a, S, bind); const f = n.f; return () => { const v = a(); return v && typeof v === 'object' ? v[f] : NaN; }; }
    case 'call': { const f = FN[n.f]; const args = n.args.map((x) => build(x, S, bind)); if (args.length === 1) { const [a] = args; return () => f(S, a()); } return () => f(S, ...args.map((a) => a())); }
    case 'bin': {
      const a = build(n.a, S, bind); const b = build(n.b, S, bind);
      if (n.op === 'and' || n.op === '&&') return () => a() && b();
      if (n.op === 'or' || n.op === '||') return () => a() || b();
      const f = BINF[n.op]; const v = VEC[n.op];
      return () => { const p = a(); const q = b(); return typeof p === 'object' && v ? v(p, q) : f(p, q); };
    }
    default: throw new ExprError('iç hata');
  }
}

// Serideki iletiler kayıtta var mı (hazır grafik seçimi için)
function available(series, log) {
  return series.every((s) => s.refs.every((r) => {
    const T = log.tables.get(r.msg); if (!T || !T.n) return false;
    if (r.inst !== null && !T.instances().includes(r.inst)) return false;
    return r.field === null || r.field === '_timestamp' || T.has(r.field);
  }));
}

function evaluate(s, log) {
  const src = new Map(); // "msg|inst" → { rows, p, row }
  for (const r of s.refs) {
    const T = log.tables.get(r.msg);
    if (!T || !T.n) throw Object.assign(new ExprError(`kayıtta yok: ${r.msg}`), { code: 'no_message', detail: r.msg });
    if (r.field && r.field !== '_timestamp' && !T.has(r.field)) throw Object.assign(new ExprError(`alan yok: ${r.msg}.${r.field}`), { code: 'no_field', detail: `${r.msg}.${r.field}` });
    const insts = T.instances();
    const inst = r.inst !== null ? r.inst : r.any || !insts.length ? null : insts[0];
    if (r.inst !== null && !insts.includes(r.inst)) throw Object.assign(new ExprError(`örnek yok: ${r.msg}[${r.inst}]`), { code: 'no_message', detail: `${r.msg}[${r.inst}]` });
    const key = `${r.msg}|${inst}`;
    if (!src.has(key)) src.set(key, { T, rows: inst === null ? null : T.rows(inst), n: inst === null ? T.n : T.rows(inst).length, p: 0, row: -1, seq: T.seqs(), t: T.times() });
    r.s = src.get(key);
  }
  const list = [...src.values()];
  const S = { mem: new Map(), t: 0, first: null, ef: null, param: (n) => log.param(n) };
  const bind = (r) => {
    const c = r.s;
    if (r.field === null) { const cols = new Map(); const col = (f) => { let v = cols.get(f); if (v === undefined) { v = c.T.has(f) ? c.T.col(f) : null; cols.set(f, v); } return v; }; const m = { has: (f) => c.T.has(f), get: (f) => { const v = col(f); return v ? v[c.row] : NaN; } }; return () => m; }
    if (r.field === '_timestamp') return () => c.t[c.row];
    if (c.T.isText(r.field)) return () => c.T.value(c.row, r.field);
    const v = c.T.col(r.field);
    return () => v[c.row];
  };
  const f = build(s.ast, S, bind); const g = s.cond ? build(s.cond, S, bind) : null;
  let total = 0; for (const c of list) total += c.n;
  const x = new Float64Array(total); const y = new Float64Array(total); let n = 0; let waiting = list.length;
  for (let k = 0; k < total; k++) {
    let best = null; let bs = Infinity;
    for (const c of list) if (c.p < c.n) { const q = c.seq[c.rows ? c.rows[c.p] : c.p]; if (q < bs) { bs = q; best = c; } }
    if (best.row < 0) waiting--;
    best.row = best.rows ? best.rows[best.p] : best.p; best.p++;
    // Aynı iletinin birden çok görünümü (örn. genel + [0]) varsa hepsi aynı anda ilerler
    for (const c of list) if (c !== best && c.p < c.n && c.seq[c.rows ? c.rows[c.p] : c.p] === bs) { if (c.row < 0) waiting--; c.row = c.rows ? c.rows[c.p] : c.p; c.p++; k++; }
    if (waiting) continue;
    S.t = best.t[best.row];
    if (g && !g()) continue;
    const v = f();
    if (typeof v !== 'number') { if (typeof v === 'object') throw Object.assign(new ExprError('sonuç vektör; .x .y .z ekleyin'), { code: 'expr_vector' }); continue; }
    x[n] = S.t; y[n++] = v;
  }
  return { x: x.subarray(0, n), y: y.subarray(0, n) };
}

module.exports = { parseSeries, evaluate, available, ExprError, functions: Object.keys(FN).sort(), magField, earthField, haversine, euler, mul, mulT };
