'use strict';
// RTCM 3 çerçeveleme (CRC24Q), gözlem/konum çözümü ve MAVLink parçalaması. Kaynak: ExtLibs/Utilities/rtcm3.cs,
// MAVLinkInterface.InjectGpsData, ConfigSerialInjectGPS.cs.

const CRC24 = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let c = i << 16; for (let j = 0; j < 8; j++) c = c & 0x800000 ? ((c << 1) ^ 0x1864CFB) & 0xFFFFFF : (c << 1) & 0xFFFFFF; CRC24[i] = c; }
function crc24q(b, len = b.length) { let c = 0; for (let i = 0; i < len; i++) c = ((c << 8) & 0xFFFFFF) ^ CRC24[((c >>> 16) ^ b[i]) & 0xFF]; return c; }

function bitu(b, pos, len) { let v = 0; for (let i = pos; i < pos + len; i++) v = v * 2 + ((b[i >> 3] >> (7 - (i & 7))) & 1); return v; }
function bits(b, pos, len) { const v = bitu(b, pos, len); return v >= 2 ** (len - 1) ? v - 2 ** len : v; }

/** Yükü RTCM 3 çerçevesine sarar. */
function frame(payload) {
  const b = Buffer.alloc(payload.length + 6);
  b[0] = 0xD3; b[1] = payload.length >> 8; b[2] = payload.length & 0xFF;
  Buffer.from(payload).copy(b, 3);
  b.writeUIntBE(crc24q(b, payload.length + 3), payload.length + 3, 3);
  return b;
}
const messageType = (f) => bitu(f, 24, 12);

/** Akış ayırıcı: push(bayt) → { type, packet } ya da null. Bozuk çerçevede bir sonraki 0xD3'ten sürer. */
class RtcmReader {
  constructor() { this.buf = []; this.bad = 0; }
  reset() { this.buf = []; }
  push(byte) {
    this.buf.push(byte);
    for (;;) {
      const b = this.buf;
      if (!b.length) return null;
      if (b[0] !== 0xD3 || (b.length > 1 && (b[1] & 0xFC))) { this.resync(); continue; }
      if (b.length < 3) return null;
      const len = ((b[1] & 3) << 8) | b[2];
      if (b.length < len + 6) return null;
      const packet = Buffer.from(b.slice(0, len + 6));
      if (crc24q(packet, len + 3) !== packet.readUIntBE(len + 3, 3)) { this.bad++; this.resync(); continue; }
      this.buf = b.slice(len + 6);
      if (len < 2) return null;
      return { type: messageType(packet), packet };
    }
  }
  resync() { const i = this.buf.indexOf(0xD3, 1); this.buf = i > 0 ? this.buf.slice(i) : []; }
}

// ─── Konum ────────────────────────────────────────────────────────────────────
const RE = 6378137; const FE = 1 / 298.257223563; const E2 = FE * (2 - FE);
/** ECEF (m) → { lat, lng (°), alt (m, elipsoit) } — RTKLIB ecef2pos. */
function ecefToLla(x, y, z) {
  const r2 = x * x + y * y;
  let zk = 0; let v = RE; let zi = z;
  while (Math.abs(zi - zk) >= 1e-4) { zk = zi; const s = zi / Math.sqrt(r2 + zi * zi); v = RE / Math.sqrt(1 - E2 * s * s); zi = z + v * E2 * s; }
  const lat = r2 > 1e-12 ? Math.atan(zi / Math.sqrt(r2)) : z > 0 ? Math.PI / 2 : -Math.PI / 2;
  const lng = r2 > 1e-12 ? Math.atan2(y, x) : 0;
  return { lat: lat * 180 / Math.PI, lng: lng * 180 / Math.PI, alt: Math.sqrt(r2 + zi * zi) - v };
}
function llaToEcef(lat, lng, alt) {
  const a = lat * Math.PI / 180; const o = lng * Math.PI / 180; const s = Math.sin(a); const v = RE / Math.sqrt(1 - E2 * s * s);
  return [(v + alt) * Math.cos(a) * Math.cos(o), (v + alt) * Math.cos(a) * Math.sin(o), (v * (1 - E2) + alt) * s];
}

/** 1005/1006 baz istasyonu. */
function basePosition(f) {
  const type = messageType(f);
  if (type !== 1005 && type !== 1006) return null;
  const at = 24 + 12;
  const x = bits(f, at + 22, 38) * 1e-4; const y = bits(f, at + 62, 38) * 1e-4; const z = bits(f, at + 102, 38) * 1e-4;
  if (!x && !y && !z) return null;
  const height = type === 1006 ? bitu(f, at + 140, 16) * 1e-4 : 0;
  return { station: bitu(f, at, 12), x, y, z, height, ...ecefToLla(x, y, z) };
}

// ─── Gözlemler (uydu başına en iyi C/N0) ──────────────────────────────────────
const MSM_SYS = { 107: 'G', 108: 'R', 109: 'E', 110: 'S', 111: 'Q', 112: 'C', 113: 'I' };
const MSM_SAT = { 1: 10, 2: 10, 3: 10, 4: 18, 5: 36, 6: 18, 7: 36 };
const MSM_SIG = { 4: [42, 6, 0, 1], 5: [42, 6, 15, 1], 6: [55, 10, 0, 1 / 16], 7: [55, 10, 15, 1 / 16] };

function observations(f) {
  const type = messageType(f);
  const end = (f.length - 3) * 8;
  if ([1002, 1004, 1010, 1012].includes(type)) {
    const glo = type >= 1010; const n = bitu(f, 24 + (glo ? 52 : 55), 5);
    let p = 24 + (glo ? 61 : 64);
    const size = { 1002: 74, 1004: 125, 1010: 79, 1012: 130 }[type]; const cn = glo ? 71 : 66;
    const sats = [];
    for (let i = 0; i < n && p + size <= end; i++, p += size) { const prn = bitu(f, p, 6); sats.push({ sys: glo ? 'R' : prn >= 40 ? 'S' : 'G', prn, cn0: bitu(f, p + cn, 8) * 0.25 }); }
    return { sys: glo ? 'R' : 'G', sats };
  }
  const sys = MSM_SYS[Math.trunc(type / 10)]; const kind = type % 10;
  if (!sys || kind < 1 || kind > 7) return null;
  let p = 24 + 73;
  const sats = []; for (let i = 1; i <= 64; i++) if (bitu(f, p++, 1)) sats.push(i);
  let nsig = 0; for (let i = 0; i < 32; i++) nsig += bitu(f, p++, 1);
  if (sats.length * nsig > 64) return null;
  const cells = []; for (const s of sats) for (let k = 0; k < nsig; k++) if (bitu(f, p++, 1)) cells.push(s);
  const res = sats.map((prn) => ({ sys, prn, cn0: 0 }));
  const sig = MSM_SIG[kind];
  if (!sig) return { sys, sats: res, noCn0: true };
  p += sats.length * MSM_SAT[kind] + cells.length * sig[0];
  if (p + cells.length * (sig[1] + sig[2]) > end) return null;
  cells.forEach((prn, i) => { const o = res.find((x) => x.prn === prn); o.cn0 = Math.max(o.cn0, bitu(f, p + i * sig[1], sig[1]) * sig[3]); });
  return { sys, sats: res };
}

/** Gösterge: ileti hangi sisteme/baza ait (seenRTCM). */
function category(type) {
  if (type >= 1001 && type <= 1004) return 'G';
  if (type >= 1009 && type <= 1012) return 'R';
  if (type === 1005 || type === 1006 || type === 4072) return 'base';
  return MSM_SYS[Math.trunc(type / 10)] || null;
}

// ─── MAVLink ──────────────────────────────────────────────────────────────────
const CHUNK = 180;
/** GPS_RTCM_DATA parçaları; 4×180 bayttan uzunsa null. */
function fragments(data, seq) {
  if (data.length > CHUNK * 4) return null;
  const n = Math.min(4, Math.trunc(data.length / CHUNK) + 1);
  return Array.from({ length: n }, (_, i) => {
    const part = data.subarray(i * CHUNK, (i + 1) * CHUNK);
    const buf = Buffer.alloc(CHUNK); part.copy(buf);
    return { flags: (n > 1 ? 1 : 0) | ((i & 3) << 1) | ((seq & 0x1F) << 3), len: part.length, data: buf };
  });
}
/** Alıcı tarafı: parçaları birleştirir (sınama ve simülatör için). */
class Reassembler {
  constructor() { this.parts = []; this.seq = -1; }
  push({ flags, len, data }) {
    const d = Buffer.from(data).subarray(0, len);
    if (!(flags & 1)) return d;
    const seq = flags >> 3; const i = (flags >> 1) & 3;
    if (seq !== this.seq) { this.seq = seq; this.parts = []; }
    this.parts[i] = d;
    const last = this.parts.findIndex((x) => x && x.length < CHUNK);
    const n = last >= 0 ? last + 1 : this.parts.length === 4 ? 4 : 0;
    if (!n || this.parts.slice(0, n).filter(Boolean).length !== n) return null;
    const out = Buffer.concat(this.parts.slice(0, n)); this.parts = []; this.seq = -1; return out;
  }
}
/** Eski araçlar: GPS_INJECT_DATA (110 bayt). */
function injectChunks(data) { const o = []; for (let i = 0; i < data.length; i += 110) { const p = data.subarray(i, i + 110); const b = Buffer.alloc(110); p.copy(b); o.push({ len: p.length, data: b }); } return o; }

module.exports = { crc24q, bitu, bits, frame, messageType, RtcmReader, ecefToLla, llaToEcef, basePosition, observations, category, fragments, Reassembler, injectChunks };
