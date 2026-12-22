'use strict';

// u-blox UBX çerçeve çözücü (GNSS okuyucu): ad + sık kullanılan iletilerin alanları
const CLS = { 0x01: 'NAV', 0x02: 'RXM', 0x04: 'INF', 0x05: 'ACK', 0x06: 'CFG', 0x0a: 'MON', 0x0b: 'AID', 0x0d: 'TIM', 0x10: 'ESF', 0x13: 'MGA', 0x21: 'LOG', 0x27: 'SEC', 0x28: 'HNR', 0xf5: 'RTCM3' };
const IDS = { 0x0101: 'POSECEF', 0x0102: 'POSLLH', 0x0103: 'STATUS', 0x0104: 'DOP', 0x0106: 'SOL', 0x0107: 'PVT', 0x0112: 'VELNED', 0x0120: 'TIMEGPS', 0x0121: 'TIMEUTC', 0x0130: 'SVINFO', 0x0132: 'SBAS', 0x0135: 'SAT', 0x013b: 'SVIN', 0x013c: 'RELPOSNED', 0x0213: 'SFRBX', 0x0215: 'RAWX', 0x0501: 'ACK', 0x0500: 'NAK', 0x0a04: 'VER', 0x0a09: 'HW', 0x0a38: 'RF' };
function checksum(b, from, to) { let a = 0; let c = 0; for (let i = from; i < to; i++) { a = (a + b[i]) & 0xff; c = (c + a) & 0xff; } return [a, c]; }
function frame(cls, id, payload = Buffer.alloc(0)) { const b = Buffer.alloc(8 + payload.length); b[0] = 0xb5; b[1] = 0x62; b[2] = cls; b[3] = id; b.writeUInt16LE(payload.length, 4); payload.copy(b, 6); const [x, y] = checksum(b, 2, 6 + payload.length); b[6 + payload.length] = x; b[7 + payload.length] = y; return b; }
function decode(cls, id, p) {
  const key = (cls << 8) | id; const r = { type: `${CLS[cls] || `0x${cls.toString(16)}`}-${IDS[key] || `0x${id.toString(16).padStart(2, '0')}`}`, len: p.length };
  if (key === 0x0107 && p.length >= 84) Object.assign(r, { fix: p[20] === 3 || p[20] === 4 ? 3 : p[20] === 2 ? 2 : 0, rtk: p[21] >> 6, sats: p[23], lon: p.readInt32LE(24) / 1e7, lat: p.readInt32LE(28) / 1e7, altEllipsoid: p.readInt32LE(32) / 1000, alt: p.readInt32LE(36) / 1000, hAcc: p.readUInt32LE(40) / 1000, vAcc: p.readUInt32LE(44) / 1000, speed: p.readInt32LE(60) / 1000, course: p.readInt32LE(64) / 1e5, pdop: p.readUInt16LE(76) / 100, utc: `${p.readUInt16LE(4)}-${String(p[6]).padStart(2, '0')}-${String(p[7]).padStart(2, '0')} ${String(p[8]).padStart(2, '0')}:${String(p[9]).padStart(2, '0')}:${String(p[10]).padStart(2, '0')}` });
  else if (key === 0x0102 && p.length >= 28) Object.assign(r, { lon: p.readInt32LE(4) / 1e7, lat: p.readInt32LE(8) / 1e7, altEllipsoid: p.readInt32LE(12) / 1000, alt: p.readInt32LE(16) / 1000, hAcc: p.readUInt32LE(20) / 1000, vAcc: p.readUInt32LE(24) / 1000 });
  else if (key === 0x0104 && p.length >= 18) Object.assign(r, { pdop: p.readUInt16LE(6) / 100, vdop: p.readUInt16LE(10) / 100, hdop: p.readUInt16LE(12) / 100 });
  else if (key === 0x013b && p.length >= 40) Object.assign(r, { svinTime: p.readUInt32LE(8), svinAcc: p.readUInt32LE(28) / 10000, svinValid: !!p[36], svinActive: !!p[37] });
  else if (key === 0x0135 && p.length >= 8) { r.sv = []; for (let i = 8; i + 12 <= p.length; i += 12) r.sv.push({ gnss: p[i], prn: p[i + 1], snr: p[i + 2], el: p.readInt8(i + 3), az: p.readInt16LE(i + 4), used: !!(p[i + 8] & 8) }); } else if (key === 0x0a04 && p.length >= 40) { const s = (a, b) => p.subarray(a, b).toString('latin1').replace(/\0.*$/s, ''); r.sw = s(0, 30); r.hw = s(30, 40); r.ext = []; for (let i = 40; i + 30 <= p.length; i += 30) r.ext.push(s(i, i + 30)); }
  return r;
}
// Karışık akış: UBX çerçevelerini ayırır, kalan baytları (NMEA) onOther'a verir
class UbxReader {
  constructor(onFrame, onOther) { this.buf = Buffer.alloc(0); this.onFrame = onFrame; this.onOther = onOther || (() => {}); }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const i = this.buf.indexOf(0xb5);
      if (i < 0) { if (this.buf.length) this.onOther(this.buf); this.buf = Buffer.alloc(0); return; }
      if (i > 0) { this.onOther(this.buf.subarray(0, i)); this.buf = this.buf.subarray(i); }
      if (this.buf.length < 2) return;
      if (this.buf[1] !== 0x62) { this.onOther(this.buf.subarray(0, 1)); this.buf = this.buf.subarray(1); continue; }
      if (this.buf.length < 6) return;
      const len = this.buf.readUInt16LE(4);
      if (len > 8192) { this.buf = this.buf.subarray(2); continue; }
      if (this.buf.length < len + 8) return;
      const [a, b] = checksum(this.buf, 2, 6 + len);
      if (a !== this.buf[6 + len] || b !== this.buf[7 + len]) { this.buf = this.buf.subarray(2); continue; }
      this.onFrame(decode(this.buf[2], this.buf[3], this.buf.subarray(6, 6 + len)), this.buf.subarray(0, len + 8));
      this.buf = this.buf.subarray(len + 8);
    }
  }
}
module.exports = { UbxReader, frame, decode, checksum };
