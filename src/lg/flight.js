'use strict';

// Kayıttan uçuş bilgisi: iz, durum, kipler, olaylar, hatalar, iletiler, istatistik — üç biçim (df, tlog, ulog) için ortak.
//   zamanlar kayıt saniyesidir; UTC = log.utc0 + t*1000

const { bisect } = require('./store');
const { haversine } = require('./expr');
const { NAV } = require('./ulog');

const EVENTS = {7: 'AP_STATE', 9: 'INIT_SIMPLE_BEARING', 10: 'ARMED', 11: 'DISARMED', 15: 'AUTO_ARMED', 17: 'LAND_COMPLETE_MAYBE', 18: 'LAND_COMPLETE', 28: 'NOT_LANDED', 19: 'LOST_GPS', 21: 'FLIP_START', 22: 'FLIP_END', 25: 'SET_HOME', 26: 'SET_SIMPLE_ON', 27: 'SET_SIMPLE_OFF', 29: 'SET_SUPERSIMPLE_ON', 30: 'AUTOTUNE_INITIALISED', 31: 'AUTOTUNE_OFF', 32: 'AUTOTUNE_RESTART', 33: 'AUTOTUNE_SUCCESS', 34: 'AUTOTUNE_FAILED', 35: 'AUTOTUNE_REACHED_LIMIT', 36: 'AUTOTUNE_PILOT_TESTING', 37: 'AUTOTUNE_SAVEDGAINS', 38: 'SAVE_TRIM', 39: 'SAVEWP_ADD_WP', 41: 'FENCE_ENABLE', 42: 'FENCE_DISABLE', 43: 'ACRO_TRAINER_OFF', 44: 'ACRO_TRAINER_LEVELING', 45: 'ACRO_TRAINER_LIMITED', 46: 'GRIPPER_GRAB', 47: 'GRIPPER_RELEASE', 49: 'PARACHUTE_DISABLED', 50: 'PARACHUTE_ENABLED', 51: 'PARACHUTE_RELEASED', 52: 'LANDING_GEAR_DEPLOYED', 53: 'LANDING_GEAR_RETRACTED', 54: 'MOTORS_EMERGENCY_STOPPED', 55: 'MOTORS_EMERGENCY_STOP_CLEARED', 56: 'MOTORS_INTERLOCK_DISABLED', 57: 'MOTORS_INTERLOCK_ENABLED', 58: 'ROTOR_RUNUP_COMPLETE', 59: 'ROTOR_SPEED_BELOW_CRITICAL', 60: 'EKF_ALT_RESET', 61: 'LAND_CANCELLED_BY_PILOT', 62: 'EKF_YAW_RESET', 63: 'AVOIDANCE_ADSB_ENABLE', 64: 'AVOIDANCE_ADSB_DISABLE', 65: 'AVOIDANCE_PROXIMITY_ENABLE', 66: 'AVOIDANCE_PROXIMITY_DISABLE', 67: 'GPS_PRIMARY_CHANGED', 68: 'WINCH_RELAXED', 69: 'WINCH_LENGTH_CONTROL', 70: 'WINCH_RATE_CONTROL', 71: 'ZIGZAG_STORE_A', 72: 'ZIGZAG_STORE_B', 73: 'LAND_REPO_ACTIVE', 74: 'STANDBY_ENABLE', 75: 'STANDBY_DISABLE', 80: 'FENCE_FLOOR_ENABLE', 81: 'FENCE_FLOOR_DISABLE', 85: 'EK3_SOURCES_SET_TO_PRIMARY', 86: 'EK3_SOURCES_SET_TO_SECONDARY', 87: 'EK3_SOURCES_SET_TO_TERTIARY', 90: 'AIRSPEED_PRIMARY_CHANGED', 163: 'SURFACED', 164: 'NOT_SURFACED', 165: 'BOTTOMED', 166: 'NOT_BOTTOMED'};
const SUBSYS = {1: 'MAIN', 2: 'RADIO', 3: 'COMPASS', 4: 'OPTFLOW', 5: 'FAILSAFE_RADIO', 6: 'FAILSAFE_BATT', 7: 'FAILSAFE_GPS', 8: 'FAILSAFE_GCS', 9: 'FAILSAFE_FENCE', 10: 'FLIGHT_MODE', 11: 'GPS', 12: 'CRASH_CHECK', 13: 'FLIP', 14: 'AUTOTUNE', 15: 'PARACHUTES', 16: 'EKFCHECK', 17: 'FAILSAFE_EKFINAV', 18: 'BARO', 19: 'CPU', 20: 'FAILSAFE_ADSB', 21: 'TERRAIN', 22: 'NAVIGATION', 23: 'FAILSAFE_TERRAIN', 24: 'EKF_PRIMARY', 25: 'THRUST_LOSS_CHECK', 26: 'FAILSAFE_SENSORS', 27: 'FAILSAFE_LEAK', 28: 'PILOT_INPUT', 29: 'FAILSAFE_VIBE', 30: 'INTERNAL_ERROR', 31: 'FAILSAFE_DEADRECKON'};
const MODES = {
  copter: { 0: 'STABILIZE', 1: 'ACRO', 2: 'ALT_HOLD', 3: 'AUTO', 4: 'GUIDED', 5: 'LOITER', 6: 'RTL', 7: 'CIRCLE', 9: 'LAND', 11: 'DRIFT', 13: 'SPORT', 14: 'FLIP', 15: 'AUTOTUNE', 16: 'POSHOLD', 17: 'BRAKE', 18: 'THROW', 19: 'AVOID_ADSB', 20: 'GUIDED_NOGPS', 21: 'SMART_RTL', 22: 'FLOWHOLD', 23: 'FOLLOW', 24: 'ZIGZAG', 25: 'SYSTEMID', 26: 'AUTOROTATE', 27: 'AUTO_RTL', 28: 'TURTLE' },
  plane: { 0: 'MANUAL', 1: 'CIRCLE', 2: 'STABILIZE', 3: 'TRAINING', 4: 'ACRO', 5: 'FBWA', 6: 'FBWB', 7: 'CRUISE', 8: 'AUTOTUNE', 10: 'AUTO', 11: 'RTL', 12: 'LOITER', 13: 'TAKEOFF', 14: 'AVOID_ADSB', 15: 'GUIDED', 16: 'INITIALISING', 17: 'QSTABILIZE', 18: 'QHOVER', 19: 'QLOITER', 20: 'QLAND', 21: 'QRTL', 22: 'QAUTOTUNE', 23: 'QACRO', 24: 'THERMAL', 25: 'LOITERALTQLAND', 26: 'AUTOLAND', 27: 'GLIDE' },
  rover: { 0: 'MANUAL', 1: 'ACRO', 3: 'STEERING', 4: 'HOLD', 5: 'LOITER', 6: 'FOLLOW', 7: 'SIMPLE', 8: 'DOCK', 9: 'CIRCLE', 10: 'AUTO', 11: 'RTL', 12: 'SMART_RTL', 15: 'GUIDED', 16: 'INITIALISING' },
  sub: { 0: 'STABILIZE', 1: 'ACRO', 2: 'ALT_HOLD', 3: 'AUTO', 4: 'GUIDED', 7: 'CIRCLE', 9: 'SURFACE', 16: 'POSHOLD', 19: 'MANUAL', 20: 'MOTOR_DETECT', 21: 'SURFTRAK' },
  tracker: { 0: 'MANUAL', 1: 'STOP', 2: 'SCAN', 3: 'SERVO_TEST', 4: 'GUIDED', 10: 'AUTO', 16: 'INITIALISING' },
};
const PX4 = { 1: 'Manual', 2: 'Altitude', 3: 'Position', 5: 'Acro', 6: 'Offboard', 7: 'Stabilized', 10: 'Termination' };
const PX4_AUTO = { 1: 'Ready', 2: 'Takeoff', 3: 'Hold', 4: 'Mission', 5: 'Return', 6: 'Land', 8: 'Follow Me', 9: 'Precision Land', 10: 'VTOL Takeoff' };
const SEV = ['EMERGENCY', 'ALERT', 'CRITICAL', 'ERROR', 'WARNING', 'NOTICE', 'INFO', 'DEBUG'];

const tb = (log, n) => { const T = log.tables.get(n); return T && T.n ? T : null; };
const pick = (T, names) => names.find((n) => T.has(n)) || null;

// → [{ t, name, num }] ardışık yinelenenler ayıklanmış
function modes(log) {
  const out = []; const push = (t, name, num) => { if (!out.length || out[out.length - 1].name !== name) out.push({ t, name, num }); };
  if (log.kind === 'df') {
    const M = tb(log, 'MODE'); if (!M) return out;
    const t = M.times(); const nf = pick(M, ['ModeNum', 'Mode']); const table = MODES[log.vehicle] || {};
    for (let i = 0; i < M.n; i++) { const v = M.value(i, nf); const n = Number(v); push(t[i], typeof v === 'string' && v && Number.isNaN(n) ? v.toUpperCase() : table[n] || (M.isText('Mode') && M.value(i, 'Mode')) || `MODE ${n}`, Number.isNaN(n) ? -1 : n); }
  } else if (log.kind === 'tlog') {
    const H = tb(log, 'HEARTBEAT'); if (!H) return out;
    const t = H.times(); const c = H.col('custom_mode'); const table = MODES[log.vehicle] || {};
    for (let i = 0; i < H.n; i++) push(t[i], log.px4 ? (((c[i] / 65536) & 255) === 4 ? PX4_AUTO[(c[i] / 16777216) & 255] : PX4[(c[i] / 65536) & 255]) || String(c[i]) : table[c[i]] || `MODE ${c[i]}`, c[i]);
  } else { const V = tb(log, 'vehicle_status'); if (V && V.has('nav_state')) { const t = V.times(); const c = V.col('nav_state'); for (let i = 0; i < V.n; i++) push(t[i], NAV[c[i]] || `NAV ${c[i]}`, c[i]); } }
  return out;
}

// → [{ t, armed }]
function armChanges(log) {
  const out = []; const push = (t, a) => { if (!out.length ? a : out[out.length - 1].armed !== a) out.push({ t, armed: a }); };
  if (log.kind === 'df') {
    const E = tb(log, 'EV'); const A = tb(log, 'ARM');
    if (A && A.has('ArmState')) { const t = A.times(); const c = A.col('ArmState'); for (let i = 0; i < A.n; i++) push(t[i], c[i] === 1); } else if (E) { const t = E.times(); const c = E.col('Id'); for (let i = 0; i < E.n; i++) if (c[i] === 10 || c[i] === 11) push(t[i], c[i] === 10); }
  } else if (log.kind === 'tlog') { const H = tb(log, 'HEARTBEAT'); if (H) { const t = H.times(); const c = H.col('base_mode'); for (let i = 0; i < H.n; i++) push(t[i], (c[i] & 128) !== 0); } } else { const V = tb(log, 'vehicle_status'); if (V && V.has('arming_state')) { const t = V.times(); const c = V.col('arming_state'); for (let i = 0; i < V.n; i++) push(t[i], c[i] === 2); } }
  return out;
}

function events(log) {
  const E = log.kind === 'df' && tb(log, 'EV'); if (!E) return armChanges(log).map((a) => ({ t: a.t, name: a.armed ? 'ARMED' : 'DISARMED', id: a.armed ? 10 : 11 }));
  const t = E.times(); const c = E.col('Id'); return Array.from({ length: E.n }, (_, i) => ({ t: t[i], id: c[i], name: EVENTS[c[i]] || `EV ${c[i]}` }));
}
function errors(log) {
  const E = log.kind === 'df' && tb(log, 'ERR'); if (!E) return [];
  const t = E.times(); const s = E.col('Subsys'); const c = E.col('ECode'); return Array.from({ length: E.n }, (_, i) => ({ t: t[i], sub: s[i], code: c[i], name: `${SUBSYS[s[i]] || s[i]}-${c[i]}` }));
}
function texts(log) {
  const out = [];
  if (log.kind === 'df') { const M = tb(log, 'MSG'); if (M) { const t = M.times(); const f = pick(M, ['Message', 'Msg', 'Text']); if (f) for (let i = 0; i < M.n; i++) out.push({ t: t[i], text: M.value(i, f), sev: null }); } } else if (log.kind === 'tlog') {
    const S = tb(log, 'STATUSTEXT'); if (S) { const t = S.times(); const id = S.col('id'); const seq = S.col('chunk_seq'); for (let i = 0; i < S.n; i++) { const text = S.value(i, 'text'); if (id && id[i] > 0 && seq[i] > 0 && out.length && out[out.length - 1].id === id[i]) { out[out.length - 1].text += text; continue; } out.push({ t: t[i], text, sev: SEV[S.value(i, 'severity')] || null, id: id ? id[i] : 0 }); } }
  } else { const L = tb(log, 'logged_message'); if (L) { const t = L.times(); for (let i = 0; i < L.n; i++) out.push({ t: t[i], text: L.value(i, 'message'), sev: L.value(i, 'level') }); } }
  return out;
}

const finiteLL = (la, lo) => la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && !(la === 0 && lo === 0);
// İz: { t, lat, lng, alt (AMSL), rel (kalkışa göre), spd } diziler. src: 'gps' yalnız GPS, 'pos' önce süzülmüş konum
function track(log, src = 'pos') {
  let T = null; let S = null; let c = null; let inst = null;
  if (log.kind === 'df') {
    T = src === 'pos' ? tb(log, 'POS') : null; if (T) c = { la: 'Lat', lo: 'Lng', al: 'Alt', rel: pick(T, ['RelHomeAlt']) };
    if (!T) { T = tb(log, 'GPS'); if (T) { inst = T.instances()[0] ?? null; c = { la: 'Lat', lo: 'Lng', al: 'Alt', rel: null, spd: 'Spd' }; S = T.has('Status') ? ['Status', 3] : null; } }
  } else if (log.kind === 'tlog') {
    T = src === 'pos' ? tb(log, 'GLOBAL_POSITION_INT') : null; if (T) c = { la: 'lat', lo: 'lon', al: 'alt', rel: 'relative_alt', k: 1e-7, ka: 1e-3, v: ['vx', 'vy'] };
    if (!T) { T = tb(log, 'GPS_RAW_INT'); if (T) { c = { la: 'lat', lo: 'lon', al: 'alt', rel: null, k: 1e-7, ka: 1e-3, spd: 'vel', ks: 0.01 }; S = ['fix_type', 3]; } }
  } else {
    T = src === 'pos' ? tb(log, 'vehicle_global_position') : null; if (T) c = { la: 'lat', lo: 'lon', al: 'alt', rel: null };
    if (!T) { T = tb(log, 'vehicle_gps_position') || tb(log, 'sensor_gps'); if (T) { inst = T.instances()[0] ?? null; const n = T.has('latitude_deg'); c = n ? { la: 'latitude_deg', lo: 'longitude_deg', al: 'altitude_msl_m', rel: null, spd: 'vel_m_s' } : { la: 'lat', lo: 'lon', al: 'alt', rel: null, k: 1e-7, ka: 1e-3, spd: 'vel_m_s' }; S = ['fix_type', 3]; } }
  }
  const empty = { t: new Float64Array(0), lat: new Float64Array(0), lng: new Float64Array(0), alt: new Float64Array(0), rel: new Float64Array(0), spd: new Float64Array(0), table: null };
  if (!T || !T.has(c.la)) return src === 'pos' && T ? track(log, 'gps') : empty;
  const rows = inst !== null && T.inst ? T.rows(inst) : null; const n = rows ? rows.length : T.n;
  const la = T.col(c.la); const lo = T.col(c.lo); const al = T.col(c.al); const rl = c.rel ? T.col(c.rel) : null; const st = S ? T.col(S[0]) : null; const sp = c.spd && T.has(c.spd) ? T.col(c.spd) : null; const vx = c.v ? T.col(c.v[0]) : null; const vy = c.v ? T.col(c.v[1]) : null; const tt = T.times();
  const o = { t: new Float64Array(n), lat: new Float64Array(n), lng: new Float64Array(n), alt: new Float64Array(n), rel: new Float64Array(n), spd: new Float64Array(n), table: T.name }; let m = 0;
  const k = c.k || 1; const ka = c.ka || 1; let base = null;
  for (let j = 0; j < n; j++) {
    const i = rows ? rows[j] : j; const a = la[i] * k; const b = lo[i] * k;
    if ((st && st[i] < S[1]) || !finiteLL(a, b)) continue;
    o.t[m] = tt[i]; o.lat[m] = a; o.lng[m] = b; o.alt[m] = al[i] * ka; if (base === null) base = o.alt[m]; o.rel[m] = rl ? rl[i] * ka : o.alt[m] - base; o.spd[m] = sp ? sp[i] * (c.ks || 1) : vx ? Math.hypot(vx[i], vy[i]) * 0.01 : NaN; m++;
  }
  for (const key of ['t', 'lat', 'lng', 'alt', 'rel', 'spd']) o[key] = o[key].subarray(0, m);
  return m || src === 'gps' ? o : track(log, 'gps');
}

// Hız izde yoksa (POS) GPS'ten alınır
function speedAt(log) {
  if (log.kind === 'df') { const G = tb(log, 'GPS'); return G && G.has('Spd') ? G.main('Spd') : null; }
  if (log.kind === 'tlog') { const V = tb(log, 'VFR_HUD'); return V ? V.main('groundspeed') : null; }
  const L = tb(log, 'vehicle_local_position'); if (!L || !L.has('vx')) return null;
  const vx = L.main('vx'); const vy = L.main('vy'); return { x: vx.x, y: vx.y.map((v, i) => Math.hypot(v, vy.y[i])) };
}

// Yuvarlanma/yunuslama/sapma (derece) serileri
function attitude(log) {
  if (log.kind === 'df') { const A = tb(log, 'ATT'); return A ? { t: A.times(), roll: A.col('Roll'), pitch: A.col('Pitch'), yaw: A.col('Yaw') } : null; }
  const d = (c) => c.map((v) => v * 180 / Math.PI);
  if (log.kind === 'tlog') { const A = tb(log, 'ATTITUDE'); return A ? { t: A.times(), roll: d(A.col('roll')), pitch: d(A.col('pitch')), yaw: d(A.col('yaw')).map((v) => (v < 0 ? v + 360 : v)) } : null; }
  const A = tb(log, 'vehicle_attitude'); if (!A || !A.has('q[0]')) return null;
  const q = [0, 1, 2, 3].map((i) => A.col(`q[${i}]`)); const n = A.n; const o = { t: A.times(), roll: new Float64Array(n), pitch: new Float64Array(n), yaw: new Float64Array(n) };
  for (let i = 0; i < n; i++) { const [a, b, c, e] = [q[0][i], q[1][i], q[2][i], q[3][i]]; o.roll[i] = Math.atan2(2 * (a * b + c * e), 1 - 2 * (b * b + c * c)); o.pitch[i] = Math.asin(Math.max(-1, Math.min(1, 2 * (a * c - e * b)))); o.yaw[i] = Math.atan2(2 * (a * e + b * c), 1 - 2 * (c * c + e * e)); }
  return { t: o.t, roll: d(o.roll), pitch: d(o.pitch), yaw: d(o.yaw).map((v) => (v < 0 ? v + 360 : v)) };
}

// Son bilinen değer (basamak)
const hold = (s, t) => { const i = bisect(s.x, t); const j = i < s.x.length && s.x[i] === t ? i : i - 1; return j >= 0 ? s.y[j] : NaN; };

function battery(log) {
  const one = (T, v, i, m, kv = 1, ki = 1) => (T ? { volt: T.has(v) ? scale(T.main(v), kv) : null, curr: T.has(i) ? scale(T.main(i), ki) : null, mah: T.has(m) ? T.main(m) : null } : null);
  const scale = (s, k) => (k === 1 ? s : { x: s.x, y: s.y.map((q) => q * k) });
  if (log.kind === 'df') return one(tb(log, 'BAT'), 'Volt', 'Curr', 'CurrTot') || one(tb(log, 'CURR'), 'Volt', 'Curr', 'CurrTot');
  if (log.kind === 'tlog') { const S = tb(log, 'SYS_STATUS'); const b = one(S, 'voltage_battery', 'current_battery', '', 0.001, 0.01); if (b) { const B = tb(log, 'BATTERY_STATUS'); b.mah = B ? B.main('current_consumed') : null; } return b; }
  return one(tb(log, 'battery_status'), 'voltage_v', 'current_a', 'discharged_mah');
}
const maxOf = (y) => { let m = -Infinity; for (let i = 0; i < y.length; i++) if (y[i] > m) m = y[i]; return m === -Infinity ? null : m; };
const minOf = (y) => { let m = Infinity; for (let i = 0; i < y.length; i++) if (y[i] < m) m = y[i]; return m === Infinity ? null : m; };
const meanOf = (y) => { let s = 0; let n = 0; for (let i = 0; i < y.length; i++) if (!Number.isNaN(y[i])) { s += y[i]; n++; } return n ? s / n : null; };

// Uçuş özeti. Havada: hız > 0.2 m/s ya da kalkış yüksekliğinden 2 m yukarıda (Mission Planner LogIndex ile aynı ölçüt)
function stats(log) {
  const [a, b] = log.range(); const tr = track(log); const sp = speedAt(log); let dist = 0; let air = 0; let maxDist = 0; let lp = null; let lt = null; let climb = 0;
  for (let i = 0; i < tr.t.length; i++) {
    if (lt !== null && tr.t[i] - lt < 1) continue;
    const dt = lt === null ? 0 : tr.t[i] - lt; lt = tr.t[i];
    if (lp !== null) { const d = haversine(tr.lat[lp], tr.lng[lp], tr.lat[i], tr.lng[i]); if (d < 5000) dist += d; climb = Math.max(climb, dt > 0 ? (tr.alt[i] - tr.alt[lp]) / dt : 0); }
    const v = Number.isNaN(tr.spd[i]) ? (sp ? hold(sp, tr.t[i]) : 0) : tr.spd[i];
    if (dt < 10 && (v > 0.2 || tr.rel[i] > 2)) air += dt;
    maxDist = Math.max(maxDist, haversine(tr.lat[0], tr.lng[0], tr.lat[i], tr.lng[i])); lp = i;
  }
  const bt = battery(log); const cam = ['CAM', 'CAMERA_FEEDBACK', 'camera_capture'].map((n) => tb(log, n)).find(Boolean);
  let armed = 0; let on = null; for (const c of armChanges(log)) { if (c.armed) on = c.t; else if (on !== null) { armed += c.t - on; on = null; } } if (on !== null) armed += b - on;
  const has = tr.t.length > 0;
  return {
    duration: b - a, start: log.utc0 === null ? null : log.utc0 + a * 1000, airTime: air, armedTime: armed, distance: dist, maxDistance: maxDist, home: has ? [tr.lat[0], tr.lng[0], tr.alt[0]] : null,
    maxAlt: has ? maxOf(tr.rel) : null, maxAltAmsl: has ? maxOf(tr.alt) : null, maxSpeed: maxOf(Number.isNaN(tr.spd[0] ?? NaN) ? (sp ? sp.y : []) : tr.spd), maxClimb: has ? climb : null,
    voltMax: bt && bt.volt ? maxOf(bt.volt.y) : null, voltMin: bt && bt.volt ? minOf(bt.volt.y) : null, currMax: bt && bt.curr ? maxOf(bt.curr.y) : null, currAvg: bt && bt.curr ? meanOf(bt.curr.y) : null, mah: bt && bt.mah ? maxOf(bt.mah.y) : null,
    cam: cam ? cam.n : 0, points: tr.t.length,
  };
}

function modeAt(list, t) { let r = null; for (const m of list) { if (m.t > t) break; r = m; } return r || list[0] || null; }

module.exports = { modes, armChanges, events, errors, texts, track, attitude, battery, speedAt, stats, hold, modeAt, tb, pick, maxOf, minOf, meanOf, EVENTS, SUBSYS, MODES };
