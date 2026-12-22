'use strict';

// Telemetri kaydı (.tlog) → DataFlash kaydı (.bin).
//   recover: araç günlüğü telemetriden akıtıyorsa (LOG_BACKEND_TYPE 2: REMOTE_LOG_DATA_BLOCK) bloklar birleştirilir; sonuç aracın kendi kaydıdır.
//     Kaynak: Mission Planner ExtLibs/ArduPilot/RemoteLog.cs; blok 200 bayt, dosyadaki yeri seqno × 200.
//   convert: akış yoksa telemetri iletileri ArduPilot tablolarına (ATT, GPS, POS, BAT…) çevrilir. Yalnız telemetride gerçekten bulunan
//     değerler yazılır; karşılığı olmayan sütun hiç açılmaz. Örnekleme hızı telemetrininkidir: FFT ve PID incelemesi için yeterli değildir.
const fs = require('fs');
const E = require('./export');
const F = require('./flight');
const { eachFrame } = require('./tlog');

const fail = (code) => Object.assign(new Error(code), { code });
const BLOCK = 200; const GPS_EPOCH = 315964800000; const LEAP = 18000; const WEEK = 604800000; const D = 180 / Math.PI; const G0 = 9.80665;

// ---- Gerçek kaydın geri kazanılması ----
async function recover(file, out, { onProgress } = {}) {
  const runs = []; let cur = null; let main = null;
  await eachFrame(file, (t, b, s, e, def, p, n, sys, comp) => {
    if (!def || def.name !== 'REMOTE_LOG_DATA_BLOCK') return; const src = sys * 256 + comp; if (main === null) main = src; if (src !== main) return;
    const pay = Buffer.alloc(def.length); b.copy(pay, 0, p, p + n); const at = (f) => def.fields.find((q) => q.name === f).offset; const seq = pay.readUInt32LE(at('seqno')); if (seq > 0x7fffff) return; const data = pay.subarray(at('data'), at('data') + BLOCK); // özel sıra numaraları (başlat/durdur) atlanır
    // Sıra numarası sıfırdan yeniden başladıysa yeni kayıttır (ilk blok farklıdır; aynıysa yineleme)
    if (!cur || (seq === 0 && cur.blocks.has(0) && !cur.blocks.get(0).equals(data))) { cur = { blocks: new Map(), max: -1 }; runs.push(cur); } if (!cur.blocks.has(seq)) cur.blocks.set(seq, data); cur.max = Math.max(cur.max, seq);
  }, { onProgress });
  const r = runs.sort((a, b) => b.blocks.size - a.blocks.size)[0]; if (!r || !r.blocks.has(0)) return null; // ilk blok yoksa ileti tanımları da yoktur
  // Eksik blok sıfırla doldurulur: okuyucu bozuk parçayı atlayıp sıradaki iletiden sürer
  E.write(out, (o) => { const zero = Buffer.alloc(BLOCK); for (let i = 0; i <= r.max; i++) o.w(r.blocks.get(i) || zero); });
  return { path: out, mode: 'recovered', bytes: (r.max + 1) * BLOCK, blocks: r.blocks.size, missing: r.max + 1 - r.blocks.size, runs: runs.length };
}

// ---- DataFlash yazıcı ----
const SIZE = { b: 1, B: 1, M: 1, h: 2, H: 2, i: 4, I: 4, f: 4, d: 8, q: 8, Q: 8, c: 2, C: 2, e: 4, E: 4, L: 4, n: 4, N: 16, Z: 64 };
const clamp = (v, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : 0);
const PUT = {
  b: (b, v, o) => b.writeInt8(clamp(v, -128, 127), o), B: (b, v, o) => b.writeUInt8(clamp(v, 0, 255), o), M: (b, v, o) => b.writeUInt8(clamp(v, 0, 255), o), h: (b, v, o) => b.writeInt16LE(clamp(v, -32768, 32767), o), H: (b, v, o) => b.writeUInt16LE(clamp(v, 0, 65535), o),
  i: (b, v, o) => b.writeInt32LE(clamp(v, -2147483648, 2147483647), o), I: (b, v, o) => b.writeUInt32LE(clamp(v, 0, 4294967295), o), f: (b, v, o) => b.writeFloatLE(v, o), d: (b, v, o) => b.writeDoubleLE(v, o), Q: (b, v, o) => b.writeBigUInt64LE(BigInt(clamp(v, 0, Number.MAX_SAFE_INTEGER)), o),
  c: (b, v, o) => PUT.h(b, v * 100, o), C: (b, v, o) => PUT.H(b, v * 100, o), e: (b, v, o) => PUT.i(b, v * 100, o), E: (b, v, o) => PUT.I(b, v * 100, o), L: (b, v, o) => PUT.i(b, v * 1e7, o),
  n: (b, v, o) => b.write(String(v), o, 4, 'latin1'), N: (b, v, o) => b.write(String(v), o, 16, 'latin1'), Z: (b, v, o) => b.write(String(v), o, 64, 'latin1'),
};
const UNITS = { '-': '', s: 's', d: 'deg', D: 'deglatitude', U: 'deglongitude', h: 'degheading', m: 'm', n: 'm/s', o: 'm/s/s', E: 'rad/s', k: 'deg/s', G: 'Gauss', v: 'V', A: 'A', a: 'Ah', S: 'satellites', Y: 'us', '#': 'instance', '%': '%', P: 'Pa', O: 'degC', q: 'rpm', z: 'Hz' };
const MULTS = { '-': 0, 0: 1, A: 0.1, B: 0.01, C: 0.001, F: 0.000001, G: 0.0000001 };
// Ad → [biçim, sütunlar, birimler, çarpanlar]. Sütun adları ArduPilot'unkilerle aynıdır (azaltılmış olabilir)
const DEF = {
  PARM: ['QNf', 'TimeUS,Name,Value', 's--', 'F--'], MSG: ['QZ', 'TimeUS,Message', 's-', 'F-'], MODE: ['QMBB', 'TimeUS,Mode,ModeNum,Rsn', 's---', 'F---'], ARM: ['QBIBB', 'TimeUS,ArmState,ArmChecks,Forced,Method', 's----', 'F----'], EV: ['QB', 'TimeUS,Id', 's-', 'F-'],
  GPS: ['QBBIHBCLLefff', 'TimeUS,I,Status,GMS,GWk,NSats,HDop,Lat,Lng,Alt,Spd,GCrs,VZ', 's#-s-S-DUmnhn', 'F--C-0BGGB000'], GPA: ['QBfff', 'TimeUS,I,HAcc,VAcc,SAcc', 's#mmn', 'F-000'], POS: ['QLLff', 'TimeUS,Lat,Lng,Alt,RelHomeAlt', 'sDUmm', 'FGG00'],
  ATT: ['Qffffff', 'TimeUS,DesRoll,Roll,DesPitch,Pitch,DesYaw,Yaw', 'sddddhh', 'F000000'], BAT: ['QBfffb', 'TimeUS,I,Volt,Curr,CurrTot,RemPct', 's#vAa%', 'F-00C0'], BARO: ['QBffc', 'TimeUS,I,Alt,Press,Temp', 's#mPO', 'F-00B'],
  IMU: ['QBffffff', 'TimeUS,I,GyrX,GyrY,GyrZ,AccX,AccY,AccZ', 's#EEEooo', 'F-000000'], MAG: ['QBhhh', 'TimeUS,I,MagX,MagY,MagZ', 's#GGG', 'F-CCC'], VIBE: ['QBfffI', 'TimeUS,IMU,VibeX,VibeY,VibeZ,Clip', 's#----', 'F-----'],
  RCIN: ['QHHHHHHHHHHHHHH', 'TimeUS,C1,C2,C3,C4,C5,C6,C7,C8,C9,C10,C11,C12,C13,C14', 'sYYYYYYYYYYYYYY', 'F--------------'], RCOU: ['QHHHHHHHHHHHHHH', 'TimeUS,C1,C2,C3,C4,C5,C6,C7,C8,C9,C10,C11,C12,C13,C14', 'sYYYYYYYYYYYYYY', 'F--------------'],
  CTUN: ['Qffh', 'TimeUS,ThO,Alt,CRt', 's-mn', 'F-0B'], ARSP: ['QBf', 'TimeUS,I,Airspeed', 's#n', 'F-0'], NTUN: ['Qfffff', 'TimeUS,WpDist,TarBrg,NavBrg,AltE,XT', 'smddmm', 'F00000'], XKF4: ['QBcccccH', 'TimeUS,C,SV,SP,SH,SM,SVT,SS', 's#------', 'F-------'],
  RFND: ['QBC', 'TimeUS,Instance,Dist', 's#m', 'F-B'], POWR: ['QffH', 'TimeUS,Vcc,VServo,Flags', 'svv-', 'F00-'], RAD: ['QBBBBBHH', 'TimeUS,RSSI,RemRSSI,TxBuf,Noise,RemNoise,RxErrors,Fixed', 's-------', 'F-------'], ORGN: ['QBLLe', 'TimeUS,Type,Lat,Lng,Alt', 's-DUm', 'F-GGB'],
  CAM: ['QBHIHLLeeefff', 'TimeUS,I,Img,GPSTime,GPSWeek,Lat,Lng,Alt,RelAlt,GPSAlt,R,P,Y', 's#-s-DUmmmddd', 'F--C-GGBBB000'], CMD: ['QHHHffffLLfB', 'TimeUS,CTot,CNum,CId,Prm1,Prm2,Prm3,Prm4,Lat,Lng,Alt,Frame', 's-------DUm-', 'F-------GG0-'], ESC: ['QBeffff', 'TimeUS,Instance,RPM,Volt,Curr,Temp,CTot', 's#qvAOa', 'F-B000C'],
};
class Writer {
  constructor(o) {
    this.o = o; this.types = new Map(); this.next = 130; this.n = 0;
    this._fmt('FMT', 'BBnNZ', 'Type,Length,Name,Format,Columns', 128); for (const [n, f, c] of [['UNIT', 'QbZ', 'TimeUS,Id,Label'], ['MULT', 'Qbd', 'TimeUS,Id,Mult'], ['FMTU', 'QBNN', 'TimeUS,FmtType,UnitIds,MultIds']]) this._fmt(n, f, c);
    for (const [k, v] of Object.entries(UNITS)) this.put('UNIT', [0, k.charCodeAt(0), v]); for (const [k, v] of Object.entries(MULTS)) this.put('MULT', [0, k.charCodeAt(0), v]);
  }
  _fmt(name, format, cols, type = this.next++) { const len = 3 + [...format].reduce((a, c) => a + SIZE[c], 0); this.types.set(name, { type, format, len }); this.put('FMT', [type, len, name, format, cols]); return type; }
  put(name, v) { const d = this.types.get(name); const b = Buffer.alloc(d.len); b[0] = 0xa3; b[1] = 0x95; b[2] = d.type; let p = 3; for (let i = 0; i < d.format.length; i++) { PUT[d.format[i]](b, v[i], p); p += SIZE[d.format[i]]; } this.o.w(b); }
  rec(name, v) { if (!this.types.has(name)) { const [f, c, u, m] = DEF[name]; const type = this._fmt(name, f, c); this.put('FMTU', [0, type, u, m]); } this.put(name, v); this.n++; }
}

const FW = { copter: 'ArduCopter', plane: 'ArduPlane', rover: 'ArduRover', sub: 'ArduSub', tracker: 'AntennaTracker' };
function convert(log, out, { onProgress } = {}) {
  if (log.kind !== 'tlog') throw fail('tlog_only'); if (log.px4 || !F.tb(log, 'HEARTBEAT')) throw fail('ardupilot_only'); if (!F.tb(log, 'ATTITUDE') && !F.tb(log, 'GLOBAL_POSITION_INT') && !F.tb(log, 'GPS_RAW_INT')) throw fail('no_message');
  let recs = 0;
  E.write(out, (o) => {
    const w = new Writer(o); const gps = (ms) => { const g = ms - GPS_EPOCH + LEAP; const wk = Math.floor(g / WEEK); return [Math.round(g - wk * WEEK), wk]; };
    const on = {}; const last = { mah: new Map() }; let us = 1e6; // TimeUS sıfırdan büyük başlar: 0 "bilinmiyor" sayılır
    const T = (name) => log.tables.get(name); const c = (name) => { const t = T(name); const m = new Map(); return (r, f) => { let a = m.get(f); if (a === undefined) { a = t.has(f) ? t.col(f) : null; m.set(f, a); } return a ? a[r] : NaN; }; };
    const h = (name, fn) => { if (F.tb(log, name)) on[name] = fn(c(name)); };
    const abs = (r, v) => (v('time_usec') > 1e15 ? v('time_usec') / 1000 : log.utc0 + r * 1000); // alıcı saati yoksa kaydın saati
    const fix = (name, i) => h(name, (v) => (r, t) => { const [ms, wk] = gps(abs(t, (f) => v(r, f))); const no = (q) => q === 65535; w.rec('GPS', [us, i, v(r, 'fix_type'), ms, wk, v(r, 'satellites_visible') === 255 ? 0 : v(r, 'satellites_visible'), no(v(r, 'eph')) ? 99.99 : v(r, 'eph') / 100, v(r, 'lat') / 1e7, v(r, 'lon') / 1e7, v(r, 'alt') / 1000, no(v(r, 'vel')) ? NaN : v(r, 'vel') / 100, no(v(r, 'cog')) ? NaN : v(r, 'cog') / 100, last.vz === undefined || i ? NaN : last.vz]);
      if (v(r, 'h_acc') > 0) w.rec('GPA', [us, i, v(r, 'h_acc') / 1000, v(r, 'v_acc') / 1000, v(r, 'vel_acc') / 1000]); });
    fix('GPS_RAW_INT', 0); fix('GPS2_RAW', 1);
    h('NAV_CONTROLLER_OUTPUT', (v) => (r) => { last.nav = [v(r, 'nav_roll'), v(r, 'nav_pitch'), v(r, 'nav_bearing')]; w.rec('NTUN', [us, v(r, 'wp_dist'), v(r, 'target_bearing'), v(r, 'nav_bearing'), v(r, 'alt_error'), v(r, 'xtrack_error')]); });
    h('ATTITUDE', (v) => (r) => { const n = last.nav || [NaN, NaN, NaN]; const y = v(r, 'yaw') * D; w.rec('ATT', [us, n[0], v(r, 'roll') * D, n[1], v(r, 'pitch') * D, (n[2] + 360) % 360, y < 0 ? y + 360 : y]); });
    h('GLOBAL_POSITION_INT', (v) => (r) => { last.vz = v(r, 'vz') / 100; last.rel = v(r, 'relative_alt') / 1000; if (v(r, 'lat') || v(r, 'lon')) w.rec('POS', [us, v(r, 'lat') / 1e7, v(r, 'lon') / 1e7, v(r, 'alt') / 1000, last.rel]); });
    h('VFR_HUD', (v) => (r) => { w.rec('CTUN', [us, v(r, 'throttle') / 100, last.rel === undefined ? NaN : last.rel, v(r, 'climb') * 100]); if (v(r, 'airspeed') > 0) w.rec('ARSP', [us, 0, v(r, 'airspeed')]); });
    h('BATTERY_STATUS', (v) => (r) => { const id = v(r, 'id'); const used = v(r, 'current_consumed'); last.mah.set(id, used < 0 ? NaN : used); if (!id) return; let mv = 0; for (let k = 0; k < 10; k++) { const q = v(r, `voltages[${k}]`); if (q > 0 && q < 65535) mv += q; } const a = v(r, 'current_battery'); w.rec('BAT', [us, id, mv ? mv / 1000 : NaN, a < 0 ? NaN : a / 100, used < 0 ? NaN : used, v(r, 'battery_remaining')]); });
    h('SYS_STATUS', (v) => (r) => { const mv = v(r, 'voltage_battery'); const a = v(r, 'current_battery'); if (mv && mv !== 65535) w.rec('BAT', [us, 0, mv / 1000, a < 0 ? NaN : a / 100, last.mah.has(0) ? last.mah.get(0) : NaN, v(r, 'battery_remaining')]); });
    ['SCALED_PRESSURE', 'SCALED_PRESSURE2', 'SCALED_PRESSURE3'].forEach((n, i) => { let p0 = null; h(n, (v) => (r) => { const p = v(r, 'press_abs'); if (!(p > 0)) return; const tc = v(r, 'temperature') / 100; p0 ||= [p, tc + 273.15]; w.rec('BARO', [us, i, 153.8462 * p0[1] * (1 - Math.exp(0.190259 * Math.log(p / p0[0]))), p * 100, tc]); }); });
    ['RAW_IMU', 'SCALED_IMU2', 'SCALED_IMU3'].forEach((n, i) => h(n, (v) => (r) => { w.rec('IMU', [us, i, ...['xgyro', 'ygyro', 'zgyro'].map((f) => v(r, f) / 1000), ...['xacc', 'yacc', 'zacc'].map((f) => (v(r, f) / 1000) * G0)]); const m = ['xmag', 'ymag', 'zmag'].map((f) => v(r, f)); if (m[0] || m[1] || m[2]) w.rec('MAG', [us, i, ...m]); }));
    h('VIBRATION', (v) => (r) => w.rec('VIBE', [us, 0, v(r, 'vibration_x'), v(r, 'vibration_y'), v(r, 'vibration_z'), v(r, 'clipping_0')]));
    h('RC_CHANNELS', (v) => (r) => w.rec('RCIN', [us, ...Array.from({ length: 14 }, (_, k) => { const q = v(r, `chan${k + 1}_raw`); return q === 65535 ? 0 : q; })])); h('SERVO_OUTPUT_RAW', (v) => (r) => { if (!v(r, 'port')) w.rec('RCOU', [us, ...Array.from({ length: 14 }, (_, k) => v(r, `servo${k + 1}_raw`))]); });
    h('EKF_STATUS_REPORT', (v) => (r) => w.rec('XKF4', [us, 0, v(r, 'velocity_variance'), v(r, 'pos_horiz_variance'), v(r, 'pos_vert_variance'), v(r, 'compass_variance'), v(r, 'airspeed_variance'), v(r, 'flags')]));
    h('RANGEFINDER', (v) => (r) => w.rec('RFND', [us, 0, v(r, 'distance')])); h('POWER_STATUS', (v) => (r) => w.rec('POWR', [us, v(r, 'Vcc') / 1000, v(r, 'Vservo') / 1000, v(r, 'flags')]));
    h('RADIO_STATUS', (v) => (r) => w.rec('RAD', [us, ...['rssi', 'remrssi', 'txbuf', 'noise', 'remnoise', 'rxerrors', 'fixed'].map((f) => v(r, f))]));
    h('CAMERA_FEEDBACK', (v) => (r, t) => { const [ms, wk] = gps(abs(t, (f) => v(r, f))); w.rec('CAM', [us, v(r, 'cam_idx'), v(r, 'img_idx'), ms, wk, v(r, 'lat') / 1e7, v(r, 'lng') / 1e7, v(r, 'alt_msl'), v(r, 'alt_rel'), v(r, 'alt_msl'), v(r, 'roll'), v(r, 'pitch'), v(r, 'yaw')]); });
    h('HOME_POSITION', (v) => { let k = ''; return (r) => { const q = [v(r, 'latitude') / 1e7, v(r, 'longitude') / 1e7, v(r, 'altitude') / 1000]; if (q.join() !== k) { k = q.join(); w.rec('ORGN', [us, 1, ...q]); } }; });
    ['ESC_TELEMETRY_1_TO_4', 'ESC_TELEMETRY_5_TO_8', 'ESC_TELEMETRY_9_TO_12'].forEach((n, b) => h(n, (v) => (r) => { for (let k = 0; k < 4; k++) if (v(r, `count[${k}]`)) w.rec('ESC', [us, b * 4 + k, v(r, `rpm[${k}]`), v(r, `voltage[${k}]`) / 100, v(r, `current[${k}]`) / 100, v(r, `temperature[${k}]`), v(r, `totalcurrent[${k}]`)]); }));
    h('HEARTBEAT', (v) => { let mode = -1; let arm = null; return (r) => { const m = v(r, 'custom_mode'); const a = (v(r, 'base_mode') & 128) !== 0; if (m !== mode) { mode = m; w.rec('MODE', [us, m, m, 0]); } if (a !== arm) { if (arm !== null || a) { w.rec('ARM', [us, a ? 1 : 0, 0, 0, 0]); w.rec('EV', [us, a ? 10 : 11]); } arm = a; } }; });
    const P = F.tb(log, 'PARAM_VALUE'); if (P) { const val = P.col('param_value'); const was = new Map(); on.PARAM_VALUE = (r) => { const n = P.value(r, 'param_id'); if (was.get(n) !== val[r]) { was.set(n, val[r]); w.rec('PARM', [us, n, val[r]]); } }; }
    // Parçalı iletiler birleştirilmiş olarak ilk parçanın yerine yazılır
    const S = F.tb(log, 'STATUSTEXT'); if (S) { const by = new Map(); for (const q of F.texts(log)) { if (!by.has(q.t)) by.set(q.t, []); by.get(q.t).push(q.text); } on.STATUSTEXT = (r, t) => { const l = by.get(t); if (l) { by.delete(t); for (const s of l) for (let i = 0; i < Math.max(1, s.length); i += 64) w.rec('MSG', [us, s.slice(i, i + 64)]); } }; }

    // Başlık: okuyucular araç türünü ilk iletiden anlar
    w.rec('MSG', [us, log.firmware || FW[log.vehicle] || 'ArduPilot']); w.rec('MSG', [us, 'Converted from telemetry log by Master Planner']); for (const m of E.missions(log).slice(0, 1)) for (const q of m.items) w.rec('CMD', [us, m.items.length, q.seq, q.cmd, ...q.p, q.lat, q.lng, q.alt, q.frame]);
    const n = log.count; const next = new Uint32Array(log.list.length); const run = log.list.map((t) => (log.tables.get(t.name) === t ? on[t.name] : null) || null); const times = log.list.map((t) => t.times());
    for (let s = 0; s < n; s++) { const id = log.order.a[s]; const r = next[id]++; if (run[id]) { const t = times[id][r]; us = Math.max(us, Math.round(t * 1e6) + 1e6); run[id](r, t); } if (onProgress && !(s & 65535)) onProgress(s / n); }
    recs = w.n;
  });
  return { path: out, mode: 'converted', bytes: fs.statSync(out).size, records: recs };
}

async function toBin(log, out, opts = {}) { if (log.kind !== 'tlog') throw fail('tlog_only'); return (F.tb(log, 'REMOTE_LOG_DATA_BLOCK') && await recover(log.path, out, opts)) || convert(log, out, opts); }
module.exports = { toBin, recover, convert };
