'use strict';

// ArduPilot DataFlash kaydı (.bin ikili, .log metin) → Log. Kaynak: Mission Planner BinaryLog.cs, DFLogBuffer.cs.
//   const p = new BinParser(); p.push(parça)…; const log = p.end();     (akış: dosyanın tamamı bellekte gerekmez)
// Başlık A3 95 <tür>; tür 128 (FMT) gövdesi 86 bayt: tür, boy, ad[4], biçim[16], sütunlar[64].

const { Table, Log } = require('./store');

// Biçim harfi → [tür, bayt, ölçek]
const FORMAT = {
  b: ['i8', 1], B: ['u8', 1], M: ['u8', 1], h: ['i16', 2], H: ['u16', 2], g: ['f16', 2], i: ['i32', 4], I: ['u32', 4], f: ['f32', 4], d: ['f64', 8], q: ['i64', 8], Q: ['u64', 8],
  c: ['i16', 2, 0.01], C: ['u16', 2, 0.01], e: ['i32', 4, 0.01], E: ['u32', 4, 0.01], L: ['i32', 4, 1e-7], n: ['str', 4], N: ['str', 16], Z: ['str', 64], a: ['i16', 64],
};
const FMT_BODY = 86;
const MAX_TEXT = 256;
const cstr = (b, o, n) => { let e = o; while (e < o + n && b[e]) e++; return Buffer.from(b.buffer, b.byteOffset + o, e - o).toString('latin1'); };

// SI öneki: çarpanı birim etiketinde gösterir (0.001 + "V" → "mV")
const PREFIX = { '1e-9': 'n', '0.000001': 'µ', '0.001': 'm', '0.01': 'c', '1000': 'k', '1000000': 'M' };
function unitText(unit, mult) { if (!unit) return ''; if (!mult || mult === 1) return unit; const p = PREFIX[String(mult)]; return p ? p + unit : `${unit}×${mult}`; }

function makeTable(name, format, columns, bodyLen) {
  const names = columns.split(',').map((s) => s.trim()); const fields = []; let off = 0;
  for (let i = 0; i < format.length; i++) {
    const f = FORMAT[format[i]];
    if (!f) return null; // tanınmayan biçim: boyu bilinmez
    const fname = names[i] || `F${i + 1}`;
    if (format[i] === 'a') for (let k = 0; k < 32; k++) fields.push({ name: `${fname}[${k}]`, type: 'i16', off: off + k * 2, len: 2, fmt: 'a', col: i, arr: fname }); else fields.push({ name: fname, type: f[0], off, len: f[1], scale: f[2], fmt: format[i], col: i });
    off += f[1];
  }
  if (off > bodyLen) return null;
  const T = new Table(name, fields, Math.max(1, off));
  T.format = format; T.columns = names;
  const time = T.has('TimeUS') ? ['TimeUS', 1e-6] : name !== 'GPS' && T.has('TimeMS') ? ['TimeMS', 1e-3] : name === 'GPS' && T.has('T') ? ['T', 1e-3] : null;
  T.time = time ? { f: T.field(time[0]), k: time[1] } : null;
  return T;
}

// FMTU/UNIT/MULT → alan birimleri, çarpanları ve örnek alanı
function applyUnits(log) {
  const get = (n) => log.tables.get(n);
  const U = get('UNIT'); const M = get('MULT'); const F = get('FMTU');
  if (!F) { for (const T of log.list) guessInstance(T); return; }
  const units = new Map(); const mults = new Map();
  if (U) for (let i = 0; i < U.n; i++) units.set(U.value(i, 'Id'), U.value(i, 'Label'));
  if (M) for (let i = 0; i < M.n; i++) mults.set(M.value(i, 'Id'), M.value(i, 'Mult'));
  for (let i = 0; i < F.n; i++) {
    const T = log.byType.get(F.value(i, 'FmtType'));
    if (!T) continue;
    const u = F.value(i, 'UnitIds'); const m = F.value(i, 'MultIds');
    for (const f of T.fields) {
      const id = u.charCodeAt(f.col); const mid = m.charCodeAt(f.col);
      if (u[f.col] === '#') { T.inst = f.name; continue; }
      const label = units.get(id); f.unit = !label || /^(UNKNOWN|-|satellites|instance)$/i.test(label) ? '' : label.replace(/^deg(latitude|longitude|heading)$/, 'deg');
      let k = mults.get(mid); if (!k || m[f.col] === '-' || m[f.col] === '?') k = 1;
      // c C e E L biçimleri zaten ölçeklidir: çarpan bir daha uygulanmaz
      f.mult = f.scale ? 1 : Number(k.toPrecision(7));
    }
  }
  for (const T of log.list) if (!T.inst) guessInstance(T);
}
function guessInstance(T) { if (/^(IMU|MAG|BARO|GPS|XKF\d|NKF\d|XKQ|VIBE|ESC|BAT|BCL|RFND|ISBH)$/.test(T.name)) for (const n of ['I', 'C', 'Instance', 'Inst', 'IMU']) if (T.has(n) && !T.isText(n)) { T.inst = n; return; } }

class BinParser {
  constructor() {
    this.log = new Log('df'); this.log.byType = new Map(); this.lens = new Uint16Array(256);
    this.rest = null; this.t = 0; this.bytes = 0; this.fmtTable = makeTable('FMT', 'BBnNZ', 'Type,Length,Name,Format,Columns', FMT_BODY); this.fmtTable.timed = false;
    this.log.add(this.fmtTable); this.log.byType.set(128, this.fmtTable); this.lens[128] = FMT_BODY + 3; this.garbage = 0;
  }

  push(chunk) {
    this.bytes += chunk.length;
    let b = chunk;
    if (this.rest && this.rest.length) { b = Buffer.concat([this.rest, chunk]); }
    this.rest = null;
    const n = b.length; const lens = this.lens; let p = 0;
    while (p + 3 <= n) {
      if (b[p] !== 0xa3 || b[p + 1] !== 0x95) { this._skip(); p++; continue; }
      const type = b[p + 2]; const len = lens[type];
      if (!len) { this._skip(); p++; continue; }
      if (p + len > n) break;
      this.bad = false;
      if (type === 128) this._fmt(b, p + 3); else this._rec(this.log.byType.get(type), b, p + 3, len - 3);
      p += len;
    }
    this.rest = p < n ? Buffer.from(b.subarray(p)) : null;
  }
  _skip() { this.garbage++; if (!this.bad) { this.bad = true; this.log.errors++; } }

  _fmt(b, p) {
    const type = b[p]; const len = b[p + 1]; const name = cstr(b, p + 2, 4); const format = cstr(b, p + 6, 16); const cols = cstr(b, p + 22, 64);
    this.log.push(this.fmtTable, b, p, FMT_BODY, this.t);
    if (type === 128 || len < 3 || !/^[A-Za-z0-9_]{1,4}$/.test(name)) return;
    const old = this.log.byType.get(type);
    if (old && old.name === name && old.format === format) return; // kayıt içinde FMT yinelenir
    const T = makeTable(name, format, cols, len - 3);
    this.lens[type] = len;
    if (!T) { this.log.byType.delete(type); return; }
    if (this.log.tables.has(name)) { const o = this.log.tables.get(name); if (o.n === 0) this.log.list[o.id].name = `${name}_eski`; else T.name = `${name}_${type}`; }
    this.log.byType.set(type, this.log.add(T));
  }

  _rec(T, b, p, len) {
    if (!T) return;
    let t = this.t;
    if (T.time) {
      const o = p + T.time.f.off;
      const raw = T.time.f.type === 'u64' || T.time.f.type === 'i64' ? b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296 : b.readUInt32LE(o);
      const v = raw * T.time.k;
      // Bozuk kayıt: bir saatten fazla ileri sıçrama yok sayılır (ilk kayıtlar dışında)
      if (this.log.count < 2000 || Math.abs(v - this.t) < 3600) { t = v; if (v > this.t || this.t - v > 5) this.t = v; } else { this.jump = (this.jump || 0) + 1; if (this.jump > 200) { this.t = t = v; this.jump = 0; } }
    }
    this.log.push(T, b, p, len, t);
  }

  end() { return finish(this.log, this.bytes); }
}

// ---- Metin kayıt (.log): "FMT, 128, 89, FMT, BBnNZ, …" satırları ----
class TextParser {
  constructor() { this.log = new Log('df'); this.log.byType = new Map(); this.log.text = true; this.rest = ''; this.t = 0; this.bytes = 0; this.dec = new (require('string_decoder').StringDecoder)('latin1'); }
  push(chunk) {
    this.bytes += chunk.length;
    const lines = (this.rest + this.dec.write(chunk)).split('\n'); this.rest = lines.pop();
    for (const l of lines) this._line(l);
  }
  _line(raw) {
    const line = raw.replace(/\r$/, ''); if (!line) return;
    const it = line.split(/,\s?/); const name = it[0].trim();
    if (name === 'FMT') {
      if (it.length < 6) return;
      const type = Number(it[1]); const n = it[3].trim(); const format = it[4].trim(); const cols = it.slice(5).map((s) => s.trim());
      if (!this.log.tables.has(n) && n !== 'FMT') {
        let off = 0; const fields = [];
        cols.forEach((c, i) => { const s = 'nNZMa'.includes(format[i] || 'Z'); const len = s ? (format[i] === 'M' ? 16 : MAX_TEXT) : 8; fields.push({ name: c || `F${i + 1}`, type: s ? 'str' : 'f64', off, len, fmt: format[i], col: i }); off += len; });
        const T = new Table(n, fields, Math.max(1, off)); T.format = format; T.columns = cols; T.buf = Buffer.alloc(T.recLen);
        this.log.byType.set(type, this.log.add(T));
      }
      return;
    }
    const T = this.log.tables.get(name);
    if (!T) { this.log.errors++; return; }
    T.buf.fill(0);
    const last = T.fields.length - 1;
    T.fields.forEach((f, i) => { const v = i === last && f.type === 'str' ? it.slice(i + 1).join(', ') : it[i + 1]; if (v === undefined) return; if (f.type === 'str') T.buf.write(v.trim(), f.off, f.len - 1, 'utf8'); else T.buf.writeDoubleLE(v.trim() === '' ? NaN : Number(v), f.off); });
    const tf = T.has('TimeUS') ? [T.field('TimeUS'), 1e-6] : name !== 'GPS' && T.has('TimeMS') ? [T.field('TimeMS'), 1e-3] : name === 'GPS' && T.has('T') ? [T.field('T'), 1e-3] : null;
    if (tf) { const v = T.buf.readDoubleLE(tf[0].off) * tf[1]; if (Number.isFinite(v)) this.t = v; }
    this.log.push(T, T.buf, 0, T.recLen, this.t);
  }
  end() { if (this.rest) this._line(this.rest); return finish(this.log, this.bytes); }
}

// Hafta + ms (GPS) → Unix ms. Artık saniye tablosu 2008'den bu yana.
const LEAPS = [[Date.UTC(2017, 0, 1), 18], [Date.UTC(2015, 6, 1), 17], [Date.UTC(2012, 6, 1), 16], [Date.UTC(2009, 0, 1), 15], [Date.UTC(2006, 0, 1), 14], [0, 13]];
function gpsToUtc(week, ms) { const g = Date.UTC(1980, 0, 6) + week * 604800000 + ms; return g - LEAPS.find(([d]) => g >= d)[1] * 1000; }

function finish(log, bytes) {
  log.size = bytes;
  applyUnits(log);
  const P = log.tables.get('PARM');
  if (P && P.has('Name')) { const t = P.times(); const v = P.col('Value'); const d = P.has('Default') ? P.col('Default') : null; for (let i = 0; i < P.n; i++) log.setParam(P.value(i, 'Name'), v[i], t[i], d && !Number.isNaN(d[i]) ? d[i] : undefined); }
  const texts = []; const M = log.tables.get('MSG');
  if (M) { const f = M.has('Message') ? 'Message' : M.has('Msg') ? 'Msg' : null; if (f) for (let i = 0; i < Math.min(M.n, 400); i++) texts.push(M.value(i, f)); }
  const V = log.tables.get('VER'); if (V && V.n && V.has('FWS')) texts.unshift(V.value(0, 'FWS'));
  const KIND = [[/ArduCopter|APM:Copter/i, 'copter'], [/ArduPlane|APM:Plane/i, 'plane'], [/ArduRover|APM:Rover/i, 'rover'], [/ArduSub|APM:Sub/i, 'sub'], [/AntennaTracker/i, 'tracker'], [/Blimp/i, 'blimp']];
  for (const s of texts) { const k = KIND.find(([re]) => re.test(s)); if (k) { log.vehicle = k[1]; log.firmware = s; break; } }
  if (!log.vehicle) log.vehicle = log.params.has('H_SWASH_TYPE') || log.params.has('ATC_RAT_RLL_P') ? 'copter' : log.params.has('TRIM_THROTTLE') || log.params.has('RLL2SRV_TCONST') || log.params.has('RLL_RATE_P') ? 'plane' : log.params.has('CRUISE_SPEED') ? 'rover' : null;
  const fr = texts.find((s) => /^Frame: /i.test(s)); if (fr) log.info.frame = fr.replace(/^Frame:\s*/i, '');
  const board = texts.find((s) => /^(ChibiOS|PX4|NuttX):/i.test(s)); if (board) log.info.os = board;
  // UTC: 3B sabitlenmiş ilk GPS kaydı
  const G = log.tables.get('GPS'); const wk = G && ['GWk', 'Week', 'GPSWeek'].find((f) => G.has(f)); const ms = G && ['GMS', 'GPSTimeMS'].concat(G.has('T') ? ['TimeMS', 'Time'] : ['Time']).find((f) => G.has(f));
  if (wk && ms) { const w = G.col(wk); const m = G.col(ms); const s = G.has('Status') ? G.col('Status') : null; const t = G.times(); for (let i = 0; i < G.n; i++) if (w[i] > 1000 && (!s || s[i] >= 3)) { log.utc0 = gpsToUtc(w[i], m[i]) - t[i] * 1000; break; } }
  return log;
}

module.exports = { BinParser, TextParser, FORMAT, gpsToUtc, unitText, makeTable };
