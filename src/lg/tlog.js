'use strict';

// Telemetri kaydı (.tlog, .rlog) → Log: [8 bayt BE µs Unix zamanı][MAVLink çerçevesi]… Sağlaması (CRC) tutmayan çerçeveler alınmaz.
//   new TlogParser() .push(parça) .end()      frames(dosya…) kesme/dönüştürme araçları için ham çerçeveleri sırayla verir
// Tablolar ileti adıyla; asıl araç dışındaki kaynaklar (yer istasyonu, kamera…) AD@sysid.compid adıyla ayrı tutulur.

const fs = require('fs');
const { Table, Log } = require('./store');
const { MESSAGES_BY_ID, crcX25 } = require('../mav/mavlink');

const TYPE = { u8: 'u8', i8: 'i8', c: 'u8', u16: 'u16', i16: 'i16', u32: 'u32', i32: 'i32', f32: 'f32', f64: 'f64', u64: 'u64', i64: 'i64' };
// Aynı iletiyi numarayla ayıran alanlar
const INST = { BATTERY_STATUS: 'id', DISTANCE_SENSOR: 'id', SERVO_OUTPUT_RAW: 'port', ESC_INFO: 'index', ESC_STATUS: 'index', RAW_IMU: 'id', AIRSPEED: 'id', HYGROMETER_SENSOR: 'id', EFI_STATUS: null };

const cache = new Map();
function layout(def) {
  let f = cache.get(def.id);
  if (f) return f;
  f = [];
  for (const x of def.fields) {
    if (x.type === 'c' && x.length) f.push({ name: x.name, type: 'str', off: x.offset, len: x.length });
    else if (x.length) for (let k = 0; k < x.length; k++) f.push({ name: `${x.name}[${k}]`, type: TYPE[x.type], off: x.offset + k * x.size, len: x.size, arr: x.name });
    else f.push({ name: x.name, type: TYPE[x.type], off: x.offset, len: x.size });
  }
  cache.set(def.id, f);
  return f;
}

// Çerçeve bölücü: fn(tMs, tampon, çerçeveBaşı, çerçeveSonu, tanım | null, yükBaşı, yükBoyu, sysid, compid)
class Framer {
  constructor(fn) { this.fn = fn; this.rest = null; this.errors = 0; this.last = 0; this.bytes = 0; }
  push(chunk) {
    this.bytes += chunk.length;
    const b = this.rest && this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk; const n = b.length; let p = 0; this.rest = null;
    while (p + 20 <= n) {
      const m = b[p + 8]; const v2 = m === 0xfd;
      if (!v2 && m !== 0xfe) { this._bad(); p++; continue; }
      const t = (b.readUInt32BE(p) * 4294967296 + b.readUInt32BE(p + 4)) / 1000;
      if (!(t > 946684800000 && t < 4102444800000)) { this._bad(); p++; continue; } // 2000–2100
      const pl = b[p + 9]; const len = v2 ? 12 + pl + (b[p + 10] & 1 ? 13 : 0) : 8 + pl; const s = p + 8;
      if (s + len > n) break;
      const id = v2 ? b[s + 7] | (b[s + 8] << 8) | (b[s + 9] << 16) : b[s + 5]; const def = MESSAGES_BY_ID[id]; const head = v2 ? 10 : 6;
      if (def) {
        let c = crcX25(b, s + 1, s + head + pl); c = crcX25([def.crcExtra], 0, 1, c);
        if (c !== b.readUInt16LE(s + head + pl)) { this._bad(); p++; continue; }
      } else if (s + len + 8 < n && b[s + len + 8] !== 0xfd && b[s + len + 8] !== 0xfe) { this._bad(); p++; continue; } // tanınmayan ileti: sıradaki çerçeve yerinde olmalı
      this.bad = false;
      this.fn(t, b, s, s + len, def || null, s + head, pl, v2 ? b[s + 5] : b[s + 3], v2 ? b[s + 6] : b[s + 4]);
      p = s + len;
    }
    this.rest = p < n ? Buffer.from(b.subarray(p)) : null;
  }
  _bad() { if (!this.bad) { this.bad = true; this.errors++; } }
  end() { if (this.rest && this.rest.length) { const r = this.rest; this.rest = null; const pad = Buffer.alloc(20); const n = this.bytes; this.push(Buffer.concat([r, pad])); this.bytes = n; this.rest = null; } }
}

class TlogParser {
  constructor() {
    this.log = new Log('tlog'); this.src = new Map(); this.main = null; this.t0 = null; this.last = 0; this.tl = 0;
    this.f = new Framer((t, b, s, e, def, p, n, sys, comp) => this._msg(t, b, def, p, n, sys, comp));
  }
  push(chunk) { this.f.push(chunk); }
  _msg(t, b, def, p, n, sys, comp) {
    if (!def) { this.unknown = (this.unknown || 0) + 1; return; }
    if (this.t0 === null) this.t0 = t;
    let x = (t - this.t0) / 1000; if (x < this.last && this.last - x < 5) x = this.last; this.last = x;
    const key = sys * 256 + comp; let S = this.src.get(key);
    if (!S) { S = { sys, comp, n: 0, vehicle: false, tables: new Map() }; this.src.set(key, S); }
    S.n++;
    if (def.name === 'HEARTBEAT' && !S.vehicle && b[p + 5] !== 8 && b[p + 4] !== 6) { S.vehicle = true; S.type = b[p + 4]; S.ap = b[p + 5]; }
    let T = S.tables.get(def.id);
    if (!T) { T = new Table(`${def.name}@${sys}.${comp}`, layout(def), def.length); T.msg = def.name; T.inst = INST[def.name] && T.has(INST[def.name]) ? INST[def.name] : null; S.tables.set(def.id, T); this.log.add(T); }
    this.log.push(T, b, p, n, x);
  }
  end() {
    this.f.end();
    const log = this.log; log.size = this.f.bytes; log.errors = this.f.errors; log.info.unknown = this.unknown || 0;
    const all = [...this.src.values()];
    const pri = (s) => (s.vehicle ? 1e12 : 0) + (s.comp === 1 ? 1e11 : 0) + s.n;
    const main = all.sort((a, b) => pri(b) - pri(a))[0];
    log.tables.clear();
    for (const S of all) for (const T of S.tables.values()) { if (S === main) T.name = T.msg; log.tables.set(T.name, T); }
    log.info.sources = all.map((s) => ({ sysid: s.sys, compid: s.comp, count: s.n, type: s.type ?? null }));
    log.utc0 = this.t0;
    if (main) {
      log.info.sysid = main.sys; log.info.type = main.type; log.px4 = main.ap === 12;
      log.vehicle = { 1: 'plane', 2: 'copter', 3: 'copter', 4: 'copter', 5: 'tracker', 10: 'rover', 11: 'rover', 12: 'sub', 13: 'copter', 14: 'copter', 15: 'copter', 19: 'plane', 20: 'plane', 21: 'plane', 22: 'plane', 23: 'plane', 24: 'plane', 25: 'plane', 29: 'copter' }[main.type] || null;
      const P = log.tables.get('PARAM_VALUE');
      if (P) {
        const t = P.times(); const v = P.col('param_value'); const ty = P.col('param_type'); const f = P.field('param_value');
        for (let i = 0; i < P.n; i++) {
          let val = v[i];
          // PX4 tamsayıları bayt bayt koyar (MAV_PROTOCOL_CAPABILITY_PARAM_ENCODE_BYTEWISE)
          if (log.px4 && ty[i] !== 9) { const d = P.views[i >> 8]; const o = (i & 255) * P.recLen + f.off; val = ty[i] === 6 ? d.getInt32(o, true) : ty[i] === 5 ? d.getUint32(o, true) : ty[i] === 4 ? d.getInt16(o, true) : ty[i] === 3 ? d.getUint16(o, true) : ty[i] === 2 ? d.getInt8(o) : ty[i] === 1 ? d.getUint8(o) : val; }
          log.setParam(P.value(i, 'param_id'), val, t[i]);
        }
      }
      const X = log.tables.get('STATUSTEXT'); if (X) for (let i = 0; i < X.n; i++) { const s = X.value(i, 'text'); if (/^(ArduCopter|ArduPlane|ArduRover|ArduSub|AntennaTracker|Blimp|APM:|PX4)/i.test(s)) { log.firmware = s; break; } }
    }
    return log;
  }
}

// Dosyayı akışla okuyup çerçeveleri sırayla verir; fn söz verirse beklenir
async function eachFrame(file, fn, { onProgress } = {}) {
  const f = new Framer(fn); const size = (await fs.promises.stat(file)).size; let done = 0;
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 * 1048576 })) { f.push(c); done += c.length; if (onProgress) onProgress(done / size); }
  f.end();
  return { errors: f.errors, bytes: size };
}

module.exports = { TlogParser, Framer, eachFrame, layout };
