'use strict';

// Kurulum sayfalarının saf hesapları (DOM ve ağ yok). Tarayıcıda globalThis.SuLogic, node'da module.exports.
// Formüller ve eşikler Mission Planner kaynağından: InitialParamsCalculator, MagCalib, ConfigFlightModes, ConfigHWIDs, ConfigSerial, ConfigRadioInput.
(function (root, make) {
  const x = make();
  if (typeof module === 'object' && module.exports) module.exports = x; else root.SuLogic = x;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  // ---- Yuvarlama (.NET Math.Round: tam yarımda çift sayıya) ----
  function roundEven(v, d = 0) {
    const k = 10 ** d; const x = v * k; const f = Math.floor(x); const r = x - f;
    const n = Math.abs(r - 0.5) < 1e-9 ? (f % 2 === 0 ? f : f + 1) : Math.round(x);
    return n / k;
  }
  const roundTo100 = (v) => { const x = v + 50; return roundEven(x - (x % 100)); };

  // ---- İlk uçuş parametreleri ----
  const CHEM = { lipo: [4.2, 3.3], lipohv: [4.35, 3.3], liion: [4.1, 2.8] };
  // o: { prop, cells, cellMax, cellMin, tmotor, suggested }  env: { plane, major, has(ad) → bool }
  function initialParams(o, env) {
    const { prop, cells, cellMax, cellMin } = o;
    if (!(prop > 0) || !(cells >= 1) || !(cellMax > cellMin) || !(cellMin > 0)) return null;
    const atc = env.plane ? 'Q_A' : 'ATC'; const mot = env.plane ? 'Q_M' : 'MOT';
    const out = [];
    const put = (n, v) => out.push({ name: n, value: Number(v.toFixed(6)) });
    const accY = Math.max(8000, roundTo100(-900 * prop + 36000));
    const accP = Math.max(10000, roundTo100(-2.613267 * prop ** 3 + 343.39216 * prop ** 2 - 15083.7121 * prop + 235771));
    const gyro = Math.max(20, roundEven(289.22 * prop ** -0.838));
    const flt = Math.max(10, gyro / 2);
    put('ACRO_YAW_P', 0.5 * accY / 4500);
    if (env.has(`${atc}_ACCEL_P_MAX`) || !env.has(`${atc}_ACC_P_MAX`)) { put(`${atc}_ACCEL_P_MAX`, accP); put(`${atc}_ACCEL_R_MAX`, accP); put(`${atc}_ACCEL_Y_MAX`, accY); } else { put(`${atc}_ACC_P_MAX`, accP / 100); put(`${atc}_ACC_R_MAX`, accP / 100); put(`${atc}_ACC_Y_MAX`, accY / 100); }
    if (env.major >= 4) {
      for (const a of ['PIT', 'RLL']) { put(`${atc}_RAT_${a}_FLTD`, flt); put(`${atc}_RAT_${a}_FLTE`, 0); put(`${atc}_RAT_${a}_FLTT`, flt); }
      put(`${atc}_RAT_YAW_FLTD`, 0); put(`${atc}_RAT_YAW_FLTE`, 2); put(`${atc}_RAT_YAW_FLTT`, flt);
    } else { put(`${atc}_RAT_PIT_FILT`, flt); put(`${atc}_RAT_RLL_FILT`, flt); put(`${atc}_RAT_YAW_FILT`, 2); }
    put(`${atc}_THR_MIX_MAN`, 0.1);
    put('INS_ACCEL_FILTER', 10); put('INS_GYRO_FILTER', gyro);
    put(`${mot}_THST_EXPO`, o.tmotor ? 0.2 : Math.min(roundEven(0.15686 * Math.log(prop) + 0.23693, 2), 0.8));
    put(`${mot}_THST_HOVER`, 0.2);
    if (o.tmotor) { put(`${mot}_PWM_MIN`, 1100); put(`${mot}_PWM_MAX`, 1940); }
    put(`${mot}_BAT_VOLT_MAX`, cellMax * cells); put(`${mot}_BAT_VOLT_MIN`, cellMin * cells);
    put('BATT_ARM_VOLT', (cells - 1) * 0.1 + (cellMin + 0.3) * cells);
    put('BATT_CRT_VOLT', (cellMin + 0.2) * cells); put('BATT_LOW_VOLT', (cellMin + 0.3) * cells);
    if (o.suggested && env.major >= 4 && !env.plane) for (const [n, v] of [['BATT_FS_CRT_ACT', 1], ['BATT_FS_LOW_ACT', 2], ['FENCE_ACTION', 3], ['FENCE_ALT_MAX', 120], ['FENCE_ENABLE', 1], ['FENCE_RADIUS', 150], ['FENCE_TYPE', 7]]) put(n, v);
    return out;
  }
  // İlk uçuştan sonra: asılı kalma gazı öğrenildikten sonraki kazançlar
  function afterFlight(hover, env) {
    const atc = env.plane ? 'Q_A' : 'ATC';
    const psc = env.plane ? 'Q_P' : 'PSC';
    const out = [{ name: `${atc}_THR_MIX_MAN`, value: 0.5 }];
    if (env.has(`${psc}_D_ACC_P`)) out.push({ name: `${psc}_D_ACC_P`, value: 0.1 * hover }, { name: `${psc}_D_ACC_I`, value: 0.2 * hover });
    else out.push({ name: `${psc}_ACCZ_P`, value: hover }, { name: `${psc}_ACCZ_I`, value: 2 * hover });
    return out.map((x) => ({ ...x, value: Number(x.value.toFixed(6)) }));
  }

  // ---- Donanım kimlikleri ----
  const BUS = ['UNKNOWN', 'I2C', 'SPI', 'DroneCAN', 'SITL', 'MSP', 'SERIAL'];
  const DEV = {
    compass: { 1: 'HMC5883_OLD', 7: 'HMC5883', 2: 'LSM303D', 4: 'AK8963', 5: 'BMM150', 6: 'LSM9DS1', 8: 'LIS3MDL', 9: 'AK09916', 10: 'IST8310', 11: 'ICM20948', 12: 'MMC3416', 13: 'QMC5883L', 14: 'MAG3110', 15: 'SITL', 16: 'IST8308', 17: 'RM3100', 18: 'RM3100_2', 19: 'MMC5983', 20: 'AK09918', 21: 'AK09915', 22: 'QMC5883P', 23: 'BMM350', 24: 'IIS2MDC', 25: 'LIS2MDL', 26: 'AF9838', 27: 'AK09940A' },
    imu: { 9: 'BMI160', 16: 'L3G4200D', 17: 'ACC_LSM303D', 18: 'ACC_BMA180', 19: 'ACC_MPU6000', 22: 'ACC_MPU9250', 23: 'ACC_IIS328DQ', 24: 'ACC_LSM9DS1', 33: 'GYR_MPU6000', 34: 'GYR_L3GD20', 36: 'GYR_MPU9250', 37: 'GYR_I3G4250D', 38: 'GYR_LSM9DS1', 39: 'ICM20789', 40: 'ICM20689', 41: 'BMI055', 42: 'SITL', 43: 'BMI088', 44: 'ICM20948', 45: 'ICM20648', 46: 'ICM20649', 47: 'ICM20602', 48: 'ICM20601', 49: 'ADIS1647X', 50: 'SERIAL', 51: 'ICM40609', 52: 'ICM42688', 53: 'ICM42605', 54: 'ICM40605', 55: 'IIM42652', 56: 'BMI270', 57: 'BMI085', 58: 'ICM42670', 59: 'ICM45686', 60: 'SCHA63T', 61: 'IIM42653', 62: 'LSM6DSV16X', 63: 'ASM330', 64: 'ADIS16607', 65: 'ZEROONE_FPGA_SCH16T', 66: 'LSM6DSV32X', 67: 'LSM6DSK320X', 68: 'ICM56686' },
    baro: { 1: 'SITL', 2: 'BMP085', 3: 'BMP280', 4: 'BMP388', 5: 'DPS280', 6: 'DPS310', 7: 'FBM320', 8: 'ICM20789', 9: 'KELLERLD', 10: 'LPS2XH', 11: 'MS5611', 12: 'SPL06', 13: 'DRONECAN', 14: 'MSP', 15: 'ICP101XX', 16: 'ICP201XX', 17: 'MS5607', 18: 'MS5837_30BA', 19: 'MS5637', 20: 'BMP390', 21: 'BMP581', 22: 'SPA06', 23: 'AUAV', 24: 'MS5837_02BA' },
    airspeed: { 1: 'SITL', 2: 'MS4525', 3: 'MS5525', 4: 'DLVR', 5: 'MSP', 6: 'SDP3X', 7: 'DRONECAN', 8: 'ANALOG', 9: 'NMEA', 10: 'ASP5033', 11: 'AUAV', 12: 'SCRIPTING' },
  };
  const kindOf = (name) => (/COMP/.test(name) ? 'compass' : /BARO/.test(name) ? 'baro' : /ASP|ARSP/.test(name) ? 'airspeed' : 'imu');
  function devId(id, name = '') {
    const v = Number(id) >>> 0;
    const bus = v & 7; const type = (v >>> 16) & 0xff; const kind = kindOf(name);
    return { id: v, busType: BUS[bus] || 'UNKNOWN', bus: (v >>> 3) & 0x1f, address: (v >>> 8) & 0xff, devtype: type, kind, chip: bus === 3 ? `SENSOR_ID#${type}` : DEV[kind][type] || `0x${type.toString(16).padStart(2, '0')}` };
  }
  const isIdParam = (n) => (/_ID/.test(n) || /_DEVID/.test(n)) && !/_IDX/.test(n) && !/FRSKY/.test(n) && /(DEV_?ID|ACC\d?_ID|GYR\d?_ID|PRIO\d_ID)/.test(n);

  // ---- Uçuş kipi anahtarı ----
  function modeSlot(pwm) { if (!(pwm > 0)) return -1; return pwm <= 1230 ? 0 : pwm <= 1360 ? 1 : pwm <= 1490 ? 2 : pwm <= 1620 ? 3 : pwm <= 1749 ? 4 : 5; }
  const SLOTS = ['0 – 1230', '1231 – 1360', '1361 – 1490', '1491 – 1620', '1621 – 1749', '1750 +'];
  const SIMPLE_OK = ['althold', 'auto', 'autotune', 'land', 'loiter', 'ofloiter', 'poshold', 'rtl', 'sport', 'stabilize', 'flowhold', 'zigzag'];
  const simpleAllowed = (label) => { const s = String(label || '').toLowerCase().replace(/[^a-z]/g, ''); return SIMPLE_OK.some((x) => s.includes(x)); };

  // ---- Kumanda kalibrasyonu ----
  class RcCal {
    constructor(n = 16) { this.n = n; this.min = Array(n).fill(null); this.max = Array(n).fill(null); this.last = Array(n).fill(null); this.started = false; }
    push(rc) {
      if (!(rc[0] > 800 && rc[0] < 2200)) return;
      for (let i = 0; i < this.n; i++) {
        const v = rc[i]; if (!(v > 800 && v < 2200)) continue;
        this.last[i] = v;
        this.min[i] = this.min[i] === null ? v : Math.min(this.min[i], v);
        this.max[i] = this.max[i] === null ? v : Math.max(this.max[i], v);
      }
    }
    // Hareket görmeyen kanal yazılmaz (min < max değilse); orta değer aralığa kırpılır
    result() {
      const mins = []; const maxs = []; const trims = [];
      for (let i = 0; i < this.n; i++) {
        const a = this.min[i]; const b = this.max[i];
        const good = a !== null && b !== null && a < b;
        mins.push(good ? a : null); maxs.push(good ? b : null); trims.push(good ? Math.min(b, Math.max(a, this.last[i])) : null);
      }
      return { mins, maxs, trims, count: mins.filter((x) => x !== null).length, suspect: mins.map((a, i) => (a !== null && maxs[i] - a < 200 ? i + 1 : 0)).filter(Boolean) };
    }
  }

  // ---- Seri port kuralları ----
  // Kural seçimi değişince önerilen yazımlar: MAVLink → 115200 ve seçenekler 0
  function serialRules(n, protocol, bauds) {
    const w = [];
    if (protocol === 1 && (!bauds || bauds.includes(115))) w.push([`SERIAL${n}_BAUD`, 115]);
    if (protocol === 1 || protocol === 2) w.push([`SERIAL${n}_OPTIONS`, 0]);
    return w;
  }
  const mavlinkPorts = (get) => { let c = 0; for (let i = 1; i < 10; i++) if ([1, 2].includes(get(`SERIAL${i}_PROTOCOL`))) c++; return c; };
  const parseUarts = (text) => { const m = {}; for (const line of String(text).split(/\r?\n/)) { const p = /^SERIAL(\d+)\s+(\S+)/.exec(line.trim()); if (p && Number(p[1]) > 0) m[p[1]] = p[2]; } return m; };

  // ---- Pusula önceliği ----
  // → [{ id, slot (1..3 ya da 0), missing, external, param }]; öncelikli olanlar üstte
  function compassList(get) {
    const dev = [];
    for (let i = 1; i <= 8; i++) { const n = `COMPASS_DEV_ID${i === 1 ? '' : i}`; const v = get(n); if (v) dev.push({ id: v, param: n }); }
    const out = [];
    for (let s = 1; s <= 3; s++) { const v = get(`COMPASS_PRIO${s}_ID`); if (!v) continue; const d = dev.find((x) => x.id === v); out.push({ id: v, slot: s, missing: !d, param: d ? d.param : '' }); }
    for (const d of dev) if (!out.some((x) => x.id === d.id)) out.push({ id: d.id, slot: 0, missing: false, param: d.param });
    return out;
  }
  const prioWrites = (ids) => [1, 2, 3].map((s) => [`COMPASS_PRIO${s}_ID`, ids[s - 1] || 0]);
  const offsetLevel = (o) => { if (!o || o.some((v) => !Number.isFinite(v))) return ''; const m = Math.hypot(...o); return m === 0 || m > 600 ? 'bad' : m > 400 ? 'warn' : 'ok'; };
  // Radyan ↔ derece + dakika (sapma açısı)
  const decToDm = (r) => { const s = r < 0 ? -1 : 1; let m = Math.round(Math.abs(r) * 180 / Math.PI * 60); const d = Math.floor(m / 60); m -= d * 60; return { neg: s < 0, deg: d, min: m }; };
  const dmToDec = ({ neg, deg, min }) => (neg ? -1 : 1) * (Math.abs(deg) + min / 60) * Math.PI / 180;

  // ---- Jeodezik kapsama (MAG_CAL_PROGRESS.completion_mask: 80 bölüm) ----
  const G = (1 + Math.sqrt(5)) / 2;
  const T = [
    [[-G, 1, 0], [-1, 0, -G], [-G, -1, 0]], [[-1, 0, -G], [-G, -1, 0], [0, -G, -1]], [[-G, -1, 0], [0, -G, -1], [0, -G, 1]], [[-1, 0, -G], [0, -G, -1], [1, 0, -G]], [[0, -G, -1], [0, -G, 1], [G, -1, 0]],
    [[0, -G, -1], [1, 0, -G], [G, -1, 0]], [[G, -1, 0], [1, 0, -G], [G, 1, 0]], [[1, 0, -G], [G, 1, 0], [0, G, -1]], [[1, 0, -G], [0, G, -1], [-1, 0, -G]], [[0, G, -1], [-G, 1, 0], [-1, 0, -G]],
  ];
  function geodesic() {
    const unit = (p) => { const l = Math.hypot(...p); return p.map((x) => x / l); };
    const mid = (p, q) => p.map((x, i) => (x + q[i]) / 2);
    const out = [];
    for (let i = 0; i < 20; i++) {
      const [a, b, c] = T[i % 10].map((p) => (i > 9 ? p.map((x) => -x) : p));
      const ma = mid(a, b); const mb = mid(b, c); const mc = mid(c, a);
      for (const t of [[ma, mb, mc], [a, ma, mc], [ma, b, mb], [mc, mb, c]]) out.push(t.map(unit));
    }
    return out;
  }
  const maskBits = (mask) => { const out = []; for (let i = 0; i < 80; i++) out.push(!!(((mask || [])[i >> 3] || 0) & (1 << (i & 7)))); return out; };
  // 80 bölümden v yönünü içereni (-1: yok)
  function sectionOf(v, tris = geodesic()) {
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return tris.findIndex(([a, b, c]) => { const s = Math.sign(dot(cross(a, b), c)); return [[a, b], [b, c], [c, a]].every(([p, q]) => dot(cross(p, q), v) * s >= -1e-9); });
  }

  // ---- Pusula uydurma ----
  const mulSym = (d, o, p) => [d[0] * p[0] + o[0] * p[1] + o[1] * p[2], o[0] * p[0] + d[1] * p[1] + o[2] * p[2], o[1] * p[0] + o[2] * p[1] + d[2] * p[2]];
  function solve(A, b) {
    const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-14) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  // Düzeltilmiş (araçta düzeltme uygulanmış) alan → ham ölçüm.  field = R·(raw + ofs)·scale
  function rawField(field, { ofs = [0, 0, 0], dia = [1, 1, 1], odi = [0, 0, 0], scale = 1 } = {}) {
    const d = dia.every((x) => !x) ? [1, 1, 1] : dia; const k = scale || 1;
    const r = solve([[d[0], odi[0], odi[1]], [odi[0], d[1], odi[2]], [odi[1], odi[2], d[2]]], field);
    return r ? r.map((x, i) => x / k - ofs[i]) : field;
  }
  // Levenberg–Marquardt (sayısal türev)
  function lm(fn, x0, data, iters = 100) {
    let x = x0.slice(); const n = x.length; let lambda = 1e-3;
    const cost = (p) => { let s = 0; for (const d of data) { const e = fn(p, d); s += e * e; } return s; };
    let c = cost(x);
    for (let it = 0; it < iters; it++) {
      const A = Array.from({ length: n }, () => Array(n).fill(0)); const g = Array(n).fill(0);
      const hs = x.map((v) => 1e-5 * Math.max(1, Math.abs(v)));
      const xs = x.map((v, i) => { const y = x.slice(); y[i] = v + hs[i]; return y; });
      for (const d of data) {
        const e = fn(x, d); const J = xs.map((y, i) => (fn(y, d) - e) / hs[i]);
        for (let i = 0; i < n; i++) { g[i] += J[i] * e; for (let j = 0; j <= i; j++) A[i][j] += J[i] * J[j]; }
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) A[j][i] = A[i][j];
      let better = false;
      for (let k = 0; k < 12 && !better; k++) {
        const s = solve(A.map((r, i) => r.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v))), g.map((v) => -v));
        if (s) { const y = x.map((v, i) => v + s[i]); const cy = cost(y); if (cy < c) { const gain = (c - cy) / (c || 1); x = y; c = cy; lambda = Math.max(1e-9, lambda / 8); better = true; if (gain < 1e-10) return { x, cost: c }; } }
        if (!better) lambda *= 6;
      }
      if (!better) break;
    }
    return { x, cost: c };
  }
  const len = (p) => Math.hypot(p[0], p[1], p[2]);
  const normDia = (d) => { const l = Math.hypot(...d) || 1; return d.map((x) => x / l * Math.sqrt(3)); };
  // Mission Planner süzgeci: 20 birimlik hücre başına en çok 3 örnek
  class MagBin {
    constructor(div = 20) { this.div = div; this.map = new Map(); this.data = []; }
    push(p) { const k = p.map((x) => Math.trunc(x / this.div)).join(); const c = (this.map.get(k) || 0) + 1; this.map.set(k, c); if (c > 3) return false; this.data.push(p); return true; }
  }
  // örnekler (ham) → { ofs, dia, odi, radius, rms, count } | { error }
  function magFit(samples, { ellipsoid = true } = {}) {
    if (samples.length < 10) return { error: 'su_few' };
    // Her eksende veri merkezin iki yanına da yayılmalı; yoksa uydurma anlamsız sonuç verir
    let data = samples.slice().sort((a, b) => len(a) - len(b));
    data = data.slice(0, data.length - Math.floor(data.length / 16));
    const r0 = data.reduce((s, p) => s + len(p), 0) / data.length;
    const sph = lm((x, p) => x[3] - Math.hypot(p[0] + x[0], p[1] + x[1], p[2] + x[2]), [0, 0, 0, r0], data);
    const [ox, oy, oz, rad] = sph.x;
    const span = [ox, oy, oz].every((o, i) => { const v = data.map((p) => p[i] + o); return Math.min(...v) < -rad * 0.2 && Math.max(...v) > rad * 0.2; });
    if (!span || !(rad > 0)) return { error: 'su_span' };
    let res = { ofs: [ox, oy, oz], dia: [1, 1, 1], odi: [0, 0, 0], radius: rad, rms: Math.sqrt(sph.cost / data.length) };
    if (ellipsoid && data.length >= 30) {
      const err = (x, p) => { const d = normDia([x[3], x[4], x[5]]); return x[6] - len(mulSym(d, [x[7] || 0, x[8] || 0, x[9] || 0], [p[0] + x[0], p[1] + x[1], p[2] + x[2]])); };
      const s1 = lm(err, [ox, oy, oz, 1, 1, 1, rad], data);
      const s2 = lm(err, [...s1.x, 0, 0, 0], data);
      const x = s2.x; const dia = normDia([x[3], x[4], x[5]]); const odi = x.slice(7);
      const rms = Math.sqrt(s2.cost / data.length);
      // ArduPilot'un kabul sınırları: köşegen 0.2–5, köşegen dışı ±1
      if (dia.every((d) => d > 0.2 && d < 5) && odi.every((d) => Math.abs(d) < 1) && rms <= res.rms) res = { ofs: x.slice(0, 3), dia, odi, radius: x[6], rms };
    }
    return { ...res, count: data.length };
  }
  // Küre üzerinde 20 yönün kaçında yeterli örnek var (MP'nin "nokta bul" denetimi)
  function magCoverage(samples, centre, radius) {
    const pts = [];
    for (let j = 0; j <= 3; j++) for (let i = 0; i <= 4; i++) { const th = Math.PI * (j + 0.5) / 3; const ph = 2 * Math.PI * i / 4; pts.push([Math.sin(th) * Math.cos(ph) * radius, Math.sin(th) * Math.sin(ph) * radius, Math.cos(th) * radius]); }
    const hit = pts.map((q) => samples.some((p) => Math.hypot(p[0] + centre[0] - q[0], p[1] + centre[1] - q[1], p[2] + centre[2] - q[2]) < radius / 3));
    return { hits: hit.filter(Boolean).length, total: pts.length };
  }

  // ---- GPS sırası (DroneCAN) ----
  function gpsRows(get) {
    const o = [get('GPS1_CAN_OVRIDE') || 0, get('GPS2_CAN_OVRIDE') || 0];
    const d = [get('GPS1_CAN_NODEID') ?? get('GPS_CAN_NODEID1') ?? 0, get('GPS2_CAN_NODEID') ?? get('GPS_CAN_NODEID2') ?? 0];
    const rows = o.map((id, i) => (id ? { id, order: i + 1, detected: d.includes(id) } : null)).filter(Boolean);
    for (const id of d) if (id && !rows.some((r) => r.id === id)) rows.push({ id, order: 0, detected: true });
    return rows;
  }

  // ---- Helikopter eğrileri ----
  const lerp = (xs, ys, x) => { if (x <= xs[0]) return ys[0]; for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]); return ys[ys.length - 1]; };
  const stabCol = (v, x) => lerp([0, 40, 60, 100], v, x);
  const acroCol = (expo, x) => { const c = (x - 50) / 50; return 50 + 50 * (expo * c ** 3 + (1 - expo) * c); };
  const thrCurve = (v, x) => lerp([0, 25, 50, 75, 100], v, x);

  // ---- Kurulum özeti ----
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  function firstOf(get, names) { for (const n of names) { const v = get(n); if (v !== undefined) return v; } return undefined; }
  // → [{ id, page, state: 'done'|'todo'|'warn'|'check', info }]; kind: copter|heli|plane|vtol|rover|sub
  function setupSteps(get, kind, manual = {}) {
    const out = []; const add = (id, page, state, info = '') => out.push({ id, page, state, info });
    const cls = kind === 'vtol' ? get('Q_FRAME_CLASS') : get('FRAME_CLASS');
    if (kind === 'copter' || kind === 'vtol') add('frame', 'su-frame', cls === undefined ? (get('FRAME') !== undefined ? 'done' : 'todo') : cls > 0 ? 'done' : 'todo');
    if (kind === 'rover' && cls !== undefined) add('frame', 'su-rover', cls > 0 ? 'done' : 'todo');
    if (kind === 'sub') add('frame', 'su-sub', get('FRAME_CONFIG') !== undefined ? 'done' : 'todo');
    if (kind === 'heli') add('heli', 'su-heli', manual.heli ? 'done' : 'check');
    const acc = ['X', 'Y', 'Z'].map((a) => firstOf(get, [`INS_ACCOFFS_${a}`, `INS1_ACCOFFS_${a}`]));
    add('accel', 'su-accel', acc.some((v) => v !== undefined && Math.abs(v) > 1e-6) ? 'done' : 'todo');
    if (get('COMPASS_ENABLE') === 0 || (get('COMPASS_USE') === 0 && !get('COMPASS_USE2') && !get('COMPASS_USE3'))) add('compass', 'su-compass', 'warn', 'off');
    else { const o = ['X', 'Y', 'Z'].map((a) => get(`COMPASS_OFS_${a}`)); const l = offsetLevel(o); add('compass', 'su-compass', !l || o.every((v) => v === 0) ? 'todo' : l === 'bad' ? 'warn' : 'done', l === 'bad' && o.some((v) => v !== 0) ? 'big' : ''); }
    const def = [1, 2, 3, 4].every((i) => { const a = get(`RC${i}_MIN`); const b = get(`RC${i}_MAX`); return a === undefined || (near(a, 1100) && near(b, 1900)) || (near(a, 1000) && near(b, 2000)); });
    add('radio', 'su-radio', def ? 'todo' : 'done');
    if (kind === 'plane' || kind === 'vtol') {
      const f = []; for (let i = 1; i <= 32; i++) { const v = get(`SERVO${i}_FUNCTION`); if (v) f.push(v); }
      const has = (...x) => x.some((v) => f.includes(v));
      add('surfaces', 'su-plane', has(4, 16, 24, 77) && has(19, 77, 79) && has(70, 73) ? (manual.surfaces ? 'done' : 'check') : 'todo');
    }
    const modes = [1, 2, 3, 4, 5, 6].map((i) => firstOf(get, [`FLTMODE${i}`, `MODE${i}`])); const ch = firstOf(get, ['FLTMODE_CH', 'MODE_CH']);
    if (kind !== 'sub') add('modes', 'su-modes', ch === 0 ? 'warn' : new Set(modes.filter((v) => v !== undefined)).size > 1 ? 'done' : 'todo', ch === 0 ? 'nochan' : '');
    const thr = firstOf(get, kind === 'plane' || kind === 'vtol' ? ['THR_FAILSAFE'] : ['FS_THR_ENABLE']); const bat = firstOf(get, ['BATT_FS_LOW_ACT', 'FS_BATT_ENABLE']);
    if (kind === 'sub') add('failsafe', 'su-failsafe', get('FS_LEAK_ENABLE') > 0 ? 'done' : 'warn', 'leakoff');
    else add('failsafe', 'su-failsafe', !thr ? 'todo' : bat ? 'done' : 'warn', !thr ? 'rcoff' : bat ? '' : 'batoff');
    if (kind === 'copter' || kind === 'vtol') {
      const vmax = firstOf(get, ['MOT_BAT_VOLT_MAX', 'Q_M_BAT_VOLT_MAX']);
      add('initparams', 'su-initparams', vmax > 0 ? 'done' : 'todo');
      add('esc', 'su-esc', manual.esc ? 'done' : 'check');
    }
    // Motoru sırayla deneyen komut düz uçakta yok (yalnız dikey kalkışlı uçakta)
    if (kind !== 'heli' && kind !== 'plane') add('motor', kind === 'sub' ? 'su-sub' : 'su-motor', manual.motor ? 'done' : 'check');
    return out;
  }

  // Motor test: rover'da çıkış numaraları (AP_MotorsUGV::motor_test_order)
  const ROVER_MOTORS = [{ n: 1, id: 'thr' }, { n: 2, id: 'steer' }, { n: 3, id: 'left' }, { n: 4, id: 'right' }];
  const motorCount = (cls) => ({ 1: 4, 2: 6, 3: 8, 4: 8, 5: 6, 6: 0, 7: 3, 11: 0, 12: 12, 13: 0, 14: 10 }[cls] ?? 4);

  return { roundEven, roundTo100, CHEM, initialParams, afterFlight, devId, kindOf, isIdParam, modeSlot, SLOTS, simpleAllowed, RcCal, serialRules, mavlinkPorts, parseUarts, compassList, prioWrites, offsetLevel, decToDm, dmToDec, geodesic, maskBits, sectionOf, rawField, magFit, magCoverage, MagBin, gpsRows, stabCol, acroCol, thrCurve, setupSteps, ROVER_MOTORS, motorCount };
});
