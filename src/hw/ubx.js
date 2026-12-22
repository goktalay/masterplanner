'use strict';
// u-blox UBX çerçeveleme ve M8P/F9P baz istasyonu yapılandırması. Kaynak: ExtLibs/Utilities/ubx_m8p.cs.
const { ecefToLla } = require('./rtcm');

function checksum(b, from, to) { let a = 0; let c = 0; for (let i = from; i < to; i++) { a = (a + b[i]) & 0xFF; c = (c + a) & 0xFF; } return [a, c]; }
function packet(cls, id, payload = []) {
  const p = Buffer.from(payload); const b = Buffer.alloc(p.length + 8);
  b[0] = 0xB5; b[1] = 0x62; b[2] = cls; b[3] = id; b.writeUInt16LE(p.length, 4); p.copy(b, 6);
  const [x, y] = checksum(b, 2, b.length - 2); b[b.length - 2] = x; b[b.length - 1] = y;
  return b;
}

class UbxReader {
  constructor() { this.buf = []; }
  reset() { this.buf = []; }
  push(byte) {
    this.buf.push(byte);
    const b = this.buf;
    if (b[0] !== 0xB5 || (b.length > 1 && b[1] !== 0x62)) { this.buf = byte === 0xB5 ? [0xB5] : []; return null; }
    if (b.length < 6) return null;
    const len = b[4] | (b[5] << 8);
    if (len > 8192) { this.buf = []; return null; }
    if (b.length < len + 8) return null;
    this.buf = [];
    const p = Buffer.from(b); const [x, y] = checksum(p, 2, len + 6);
    if (x !== p[len + 6] || y !== p[len + 7]) return null;
    return { cls: p[2], id: p[3], payload: p.subarray(6, 6 + len) };
  }
}

// ─── Yapılandırma ─────────────────────────────────────────────────────────────
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return [...b]; };
/** CFG-PRT: UART1 hız, 8N1, giriş/çıkış ubx+nmea+rtcm3 (0x23). */
const cfgPort = (baud) => packet(0x06, 0x00, [0x01, 0, 0, 0, 0xD0, 0x08, 0, 0, ...u32(baud), 0x23, 0, 0x23, 0, 0, 0, 0, 0]);
const cfgUsb = () => packet(0x06, 0x00, [0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x23, 0, 0x23, 0, 0, 0, 0, 0]);
const cfgRate = (ms = 1000) => packet(0x06, 0x08, [ms & 0xFF, ms >> 8, 1, 0, 1, 0]);
/** CFG-NAV5: sabit (stationary) model. */
const cfgNav5 = () => packet(0x06, 0x24, [0xFF, 0xFF, 0x02, 0x03, 0, 0, 0, 0, 0x10, 0x27, 0, 0, 0x0F, 0, 0xFA, 0, 0xFA, 0, 0x64, 0, 0x2C, 0x01, 0, 0, 0, 0x23, 0x10, 0x27, 0, 0, 0, 0, 0, 0, 0, 0]);
const cfgMsg = (cls, id, every) => packet(0x06, 0x01, [cls, id, 0, every, 0, every, 0, 0]);
const poll = (cls, id) => packet(cls, id);
const BAUDS = [9600, 38400, 57600, 115200, 230400, 460800];
const TARGET_BAUD = 460800;

/** Kurulum ileti listesi; msm4: M8P 1.30+ için MSM7 yerine MSM4. */
function setupMessages(msm4 = false) {
  const out = [cfgRate(1000), cfgNav5()];
  for (let a = 0; a <= 0xF; a++) if (a !== 0xB && a !== 0xC && a !== 0xE) out.push(cfgMsg(0xF0, a, 0)); // NMEA kapalı
  const r7 = msm4 ? 0 : 1; const r4 = msm4 ? 1 : 0;
  out.push(poll(0x0A, 0x04), cfgMsg(0x01, 0x3B, 1), cfgMsg(0x01, 0x07, 1), cfgMsg(0xF5, 0x05, 5));
  for (const [four, seven] of [[0x4A, 0x4D], [0x54, 0x57], [0x5E, 0x61], [0x7C, 0x7F]]) out.push(cfgMsg(0xF5, four, r4), cfgMsg(0xF5, seven, r7));
  out.push(cfgMsg(0xF5, 0xFE, 0), cfgMsg(0xF5, 0xE6, 5), cfgMsg(0x01, 0x12, 1), cfgMsg(0x01, 0x35, 1), cfgMsg(0x02, 0x15, 1), cfgMsg(0x02, 0x13, 2), cfgMsg(0x0A, 0x09, 2));
  return out;
}
const i8 = (v) => Math.max(-128, Math.min(127, Math.trunc(v)));
function tmode3(o) {
  const b = Buffer.alloc(40);
  b.writeUInt16LE(o.flags, 2);
  if (o.pos) { o.pos.forEach((v, i) => { b.writeInt32LE(v[0], 4 + i * 4); b.writeInt8(v[1], 16 + i); }); }
  b.writeUInt32LE(o.acc || 0, 20); b.writeUInt32LE(o.dur || 0, 24); b.writeUInt32LE(o.limit || 0, 28);
  return packet(0x06, 0x71, b);
}
const tmodeDisable = () => tmode3({ flags: 0 });
const tmodeSurvey = (seconds = 60, accuracyM = 2) => tmode3({ flags: 1, dur: seconds, limit: Math.round(accuracyM * 10000) });
const hp = (v, scale) => { const n = Math.trunc(v * scale); return [n, i8(Math.round((v * scale - n) * 100))]; };
const tmodeFixed = (lat, lng, alt) => tmode3({ flags: 258, pos: [hp(lat, 1e7), hp(lng, 1e7), hp(alt, 100)], acc: 1, dur: 60, limit: 2000 });
/** Ayarları kaydet + yalnız GNSS'i yeniden başlat. */
const saveConfig = () => packet(0x06, 0x09, [0, 0, 0, 0, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0x01]);
const resetGnss = () => packet(0x06, 0x04, [0x14, 0xFF, 2, 0]);

// ─── Çözüm ────────────────────────────────────────────────────────────────────
const SYS = ['G', 'S', 'E', 'C', 'I', 'Q', 'R'];
function decode({ cls, id, payload: p }) {
  if (cls === 0x01 && id === 0x3B && p.length >= 40) {
    const c = (i) => p.readInt32LE(12 + i * 4) / 100 + p.readInt8(24 + i) * 1e-4;
    const [x, y, z] = [c(0), c(1), c(2)];
    return { type: 'svin', dur: p.readUInt32LE(8), acc: p.readUInt32LE(28) / 10000, obs: p.readUInt32LE(32), valid: p[36] === 1, active: p[37] === 1, ...(x || y || z ? ecefToLla(x, y, z) : {}) };
  }
  if (cls === 0x01 && id === 0x07 && p.length >= 84) return { type: 'pvt', fix: p[20], ok: !!(p[21] & 1), carrier: p[21] >> 6, sats: p[23], lng: p.readInt32LE(24) / 1e7, lat: p.readInt32LE(28) / 1e7, alt: p.readInt32LE(32) / 1000, hAcc: p.readUInt32LE(40) / 1000, vAcc: p.readUInt32LE(44) / 1000 };
  if (cls === 0x01 && id === 0x35 && p.length >= 8) {
    const sats = [];
    for (let i = 0; i < p[5] && 8 + i * 12 + 12 <= p.length; i++) { const o = 8 + i * 12; sats.push({ sys: SYS[p[o]] || '?', prn: p[o + 1], cn0: p[o + 2], used: !!(p[o + 8] & 8) }); }
    return { type: 'sat', sats };
  }
  if (cls === 0x05) return { type: id === 1 ? 'ack' : 'nack', cls: p[0], id: p[1] };
  if (cls === 0x0A && id === 0x04) { const s = (a, b) => p.subarray(a, b).toString('latin1').replace(/\0.*$/s, ''); const ext = []; for (let i = 40; i + 30 <= p.length; i += 30) ext.push(s(i, i + 30)); return { type: 'ver', sw: s(0, 30), hw: s(30, 40), ext }; }
  if (cls === 0x0A && id === 0x09 && p.length >= 60) return { type: 'hw', noise: p.readUInt16LE(16), agc: p.readUInt16LE(18) / 8191 * 100, jam: p[45] / 255 * 100, jamState: (p[22] >> 2) & 3 };
  if (cls === 0x06 && id === 0x71 && p.length >= 40) {
    const flags = p.readUInt16LE(2); const o = { type: 'tmode', flags, mode: flags & 0xFF };
    if ((flags & 0xFF) === 2) { const v = (i, s) => (p.readInt32LE(4 + i * 4) + p.readInt8(16 + i) / 100) / s; if (flags & 256) Object.assign(o, { lat: v(0, 1e7), lng: v(1, 1e7), alt: v(2, 100) }); else Object.assign(o, ecefToLla(v(0, 100), v(1, 100), v(2, 100))); }
    return o;
  }
  return null;
}

module.exports = { packet, UbxReader, decode, cfgPort, cfgUsb, cfgRate, cfgMsg, poll, setupMessages, tmodeDisable, tmodeSurvey, tmodeFixed, saveConfig, resetGnss, BAUDS, TARGET_BAUD };
