'use strict';
// DroneCAN (UAVCAN v0) taşıma katmanı ve ileti kodlaması — Electron'dan bağımsız.
// Kaynak: ExtLibs/DroneCAN (CANFrame, CANPayload, TransferCRC, DroneCAN.PackageMessage/ProcessFrame).

const { types } = require('./dsdl.json');

const byMsgId = new Map();
const bySvcId = new Map();
for (const [name, d] of Object.entries(types)) {
  d.name = name;
  d.sigBytes = Buffer.from(d.sig, 'hex').reverse(); // LE
  if (d.id !== undefined) (d.kind === 'message' ? byMsgId : bySvcId).set(d.id, d);
}
const typeOf = (name) => { const d = types[name]; if (!d) throw new Error(`DSDL türü yok: ${name}`); return d; };

// ─── Aktarım CRC'si (CRC-16-CCITT-FALSE) ──────────────────────────────────────
function crc16(bytes, crc = 0xFFFF) {
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc;
}
const transferCrc = (sigBytes, payload) => crc16(payload, crc16(sigBytes));

// ─── CAN kimliği ──────────────────────────────────────────────────────────────
function makeId({ priority = 16, service = false, typeId, source, dest = 0, request = false, discriminator = 0 }) {
  let id = ((priority & 0x1F) << 24) >>> 0;
  if (service) id += ((typeId & 0xFF) << 16) + ((request ? 1 : 0) << 15) + ((dest & 0x7F) << 8) + 0x80;
  else if (!source) id += ((discriminator & 0x3FFF) << 10) + ((typeId & 3) << 8);
  else id += (typeId & 0xFFFF) << 8;
  return (id + (source & 0x7F)) >>> 0;
}
function parseId(raw) {
  const id = raw & 0x1FFFFFFF;
  const source = id & 0x7F;
  const priority = (id >>> 24) & 0x1F;
  if (id & 0x80) return { service: true, priority, source, typeId: (id >>> 16) & 0xFF, request: !!(id & 0x8000), dest: (id >>> 8) & 0x7F };
  if (!source) return { service: false, anonymous: true, priority, source, typeId: (id >>> 8) & 3, discriminator: (id >>> 10) & 0x3FFF };
  return { service: false, priority, source, typeId: (id >>> 8) & 0xFFFF };
}

// ─── Kuyruk baytı ─────────────────────────────────────────────────────────────
const tail = (sot, eot, toggle, tid) => (sot ? 0x80 : 0) | (eot ? 0x40 : 0) | (toggle ? 0x20 : 0) | (tid & 0x1F);
const parseTail = (b) => ({ sot: !!(b & 0x80), eot: !!(b & 0x40), toggle: !!(b & 0x20), tid: b & 0x1F });

const FD_LEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
const dlcToLen = (dlc) => FD_LEN[Math.min(15, dlc & 0xFF)];
const lenToDlc = (len) => FD_LEN.findIndex((l) => l >= len);

/** Yükü CAN çerçevelerinin veri bölümlerine böler. */
function split(payload, sigBytes, tid, fd = false) {
  const room = fd ? 63 : 7;
  if (payload.length <= room) return [Buffer.concat([payload, Buffer.from([tail(true, true, false, tid)])])];
  const crc = transferCrc(sigBytes, payload);
  const all = Buffer.concat([Buffer.from([crc & 0xFF, crc >> 8]), payload]);
  const out = [];
  let toggle = false;
  for (let i = 0; i < all.length; i += room) {
    out.push(Buffer.concat([all.subarray(i, i + room), Buffer.from([tail(i === 0, i + room >= all.length, toggle, tid)])]));
    toggle = !toggle;
  }
  return out;
}

// ─── Bit akışı ────────────────────────────────────────────────────────────────
class BitWriter {
  constructor() { this.bytes = []; this.bits = 0; }
  bit(b) { if ((this.bits & 7) === 0) this.bytes.push(0); if (b) this.bytes[this.bits >> 3] |= 0x80 >> (this.bits & 7); this.bits++; }
  /** n bitlik değer: baytlar küçük uçlu, bayt içi büyük bit önce. */
  uint(v, n) {
    if (n <= 32) {
      v >>>= 0;
      for (let done = 0; done < n; done += 8) { const w = Math.min(8, n - done); const b = (v >>> done) & 0xFF; for (let i = w - 1; i >= 0; i--) this.bit((b >> i) & 1); }
      return;
    }
    let big = BigInt.asUintN(n, BigInt(v));
    for (let left = n; left > 0; left -= 8) { const w = Math.min(8, left); const b = Number(big & 0xFFn); big >>= 8n; for (let i = w - 1; i >= 0; i--) this.bit((b >> i) & 1); }
  }
  toBuffer() { return Buffer.from(this.bytes); }
}
class BitReader {
  constructor(buf) { this.buf = buf; this.pos = 0; }
  get left() { return this.buf.length * 8 - this.pos; }
  bit() { const p = this.pos++; const b = this.buf[p >> 3]; return b === undefined ? 0 : (b >> (7 - (p & 7))) & 1; }
  uint(n) {
    if (n <= 32) {
      let v = 0;
      for (let done = 0; done < n; done += 8) { const w = Math.min(8, n - done); let b = 0; for (let i = 0; i < w; i++) b = (b << 1) | this.bit(); v += b * 2 ** done; }
      return v;
    }
    let v = 0n;
    for (let done = 0; done < n; done += 8) { const w = Math.min(8, n - done); let b = 0; for (let i = 0; i < w; i++) b = (b << 1) | this.bit(); v |= BigInt(b) << BigInt(done); }
    return v;
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** float32 → yarım duyarlık (canardConvertNativeFloatToFloat16 ile aynı yuvarlama). */
function toF16(x) {
  if (Number.isNaN(x)) return 0x7E00;
  f32[0] = x;
  const sign = (u32[0] >>> 16) & 0x8000;
  const a = Math.abs(f32[0]);
  if (a >= 65520) return sign | 0x7C00;
  if (a < 2 ** -14) return sign | Math.round(a * 2 ** 24);
  let e = Math.floor(Math.log2(a));
  if (2 ** e > a) e--; else if (2 ** (e + 1) <= a) e++;
  let m = Math.round((a / 2 ** e - 1) * 1024);
  if (m === 1024) { m = 0; e++; }
  return sign | ((e + 15) << 10) | m;
}
function fromF16(h) {
  const s = h & 0x8000 ? -1 : 1; const e = (h >> 10) & 0x1F; const m = h & 0x3FF;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

const kindOf = (t) => ({ k: t[0], n: Number(t.slice(1)) });
const lenBits = (max) => Math.ceil(Math.log2(max + 1));
const tagBits = (n) => Math.max(1, Math.ceil(Math.log2(n)));
/** Öğe en az 8 bit mi (kuyruk dizi eniyilemesi koşulu). */
const minBits = (t) => {
  if (typeof t === 'object') return t.a !== undefined ? t.a * minBits(t.of) : lenBits(t.d);
  if (t[0] === '@') { const b = types[t.slice(1)].msg; return b.u ? tagBits(b.f.length) : b.f.reduce((s, f) => s + minBits(f[1]), 0); }
  return kindOf(t).n;
};
const clampInt = (v, lo, hi) => { const n = Math.trunc(Number(v) || 0); return n < lo ? lo : n > hi ? hi : n; };

function encType(w, t, v, tao) {
  if (typeof t === 'object') {
    const src = typeof v === 'string' ? Buffer.from(v, 'utf8') : v || [];
    if (t.a !== undefined) { for (let i = 0; i < t.a; i++) encType(w, t.of, src[i], tao && i === t.a - 1); return; }
    const n = Math.min(src.length, t.d);
    if (!(tao && minBits(t.of) >= 8)) w.uint(n, lenBits(t.d));
    for (let i = 0; i < n; i++) encType(w, t.of, src[i], false);
    return;
  }
  if (t[0] === '@') { encBody(w, types[t.slice(1)].msg, v || {}, tao); return; }
  const { k, n } = kindOf(t);
  if (k === 'v') { w.uint(0, n); return; }
  if (k === 'b') { w.uint(v ? 1 : 0, n); return; }
  if (k === 'f') {
    const x = Number(v) || (Number.isNaN(v) ? NaN : 0);
    if (n === 16) w.uint(toF16(x), 16);
    else if (n === 32) { f32[0] = x; w.uint(u32[0], 32); }
    else { const b = Buffer.alloc(8); b.writeDoubleLE(x); w.uint(b.readBigUInt64LE(), 64); }
    return;
  }
  if (n > 32) { let b; try { b = BigInt(typeof v === 'number' ? Math.trunc(v) : v || 0); } catch { b = 0n; } w.uint(b, n); return; }
  if (k === 'u') w.uint(clampInt(v, 0, 2 ** n - 1), n);
  else w.uint(clampInt(v, -(2 ** (n - 1)), 2 ** (n - 1) - 1), n);
}
function encBody(w, b, v, tao) {
  if (b.u) {
    const i = Math.max(0, b.f.findIndex(([name]) => v[name] !== undefined));
    w.uint(i, tagBits(b.f.length));
    encType(w, b.f[i][1], v[b.f[i][0]], tao);
    return;
  }
  b.f.forEach(([name, t], i) => encType(w, t, v[name], tao && i === b.f.length - 1));
}

const unbig = (b) => (b >= BigInt(Number.MIN_SAFE_INTEGER) && b <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : String(b));
function decType(r, t, tao) {
  if (typeof t === 'object') {
    const out = [];
    if (t.a !== undefined) { for (let i = 0; i < t.a; i++) out.push(decType(r, t.of, tao && i === t.a - 1)); return out; }
    if (tao && minBits(t.of) >= 8) { const m = minBits(t.of); while (r.left >= m && out.length < t.d) out.push(decType(r, t.of, false)); return out; }
    const n = Math.min(r.uint(lenBits(t.d)), t.d);
    for (let i = 0; i < n; i++) out.push(decType(r, t.of, false));
    return out;
  }
  if (t[0] === '@') return decBody(r, types[t.slice(1)].msg, tao);
  const { k, n } = kindOf(t);
  const v = r.uint(n);
  if (k === 'v') return undefined;
  if (k === 'b') return v === 1;
  if (k === 'f') {
    if (n === 16) return fromF16(v);
    if (n === 32) { u32[0] = v; return f32[0]; }
    const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b.readDoubleLE();
  }
  if (n > 32) return unbig(k === 'i' ? BigInt.asIntN(n, v) : v);
  return k === 'i' && v >= 2 ** (n - 1) ? v - 2 ** n : v;
}
function decBody(r, b, tao) {
  const o = {};
  if (b.u) {
    const i = r.uint(tagBits(b.f.length));
    if (!b.f[i]) throw new Error('birleşim etiketi geçersiz');
    o[b.f[i][0]] = decType(r, b.f[i][1], tao);
    return o;
  }
  b.f.forEach(([name, t], i) => { const v = decType(r, t, tao && i === b.f.length - 1); if (name) o[name] = v; });
  return o;
}

/** part: 'msg' | 'req' | 'res' */
function encode(name, value = {}, part = 'msg', fd = false) {
  const w = new BitWriter();
  encBody(w, typeOf(name)[part], value, !fd);
  return w.toBuffer();
}
const decode = (name, buf, part = 'msg', fd = false) => decBody(new BitReader(buf), typeOf(name)[part], !fd);

/** İletiyi CAN çerçevelerine çevirir → [{ id, data }] */
function pack({ name, part = 'msg', value, source, dest = 0, priority = 30, tid = 0, fd = false }) {
  const d = typeOf(name);
  const payload = encode(name, value, part, fd);
  const id = makeId({ priority, service: d.kind === 'service', typeId: d.id, source, dest, request: part === 'req', discriminator: source ? 0 : crc16(payload) & 0x3FFF });
  if (!source && payload.length > 7) throw new Error('adsız aktarım tek çerçeve olmalı');
  return split(payload, d.sigBytes, tid, fd).map((data) => ({ id, data, fd }));
}

/** Çerçeveleri aktarıma birleştirir. feed() → null | { …kimlik, tid, name, part, value, size } | { error } */
class Assembler {
  constructor({ timeoutMs = 2000 } = {}) { this.map = new Map(); this.timeoutMs = timeoutMs; }
  feed(frame, now = Date.now()) {
    const data = frame.data;
    if (!data || !data.length) return null;
    const info = parseId(frame.id);
    const t = parseTail(data[data.length - 1]);
    const body = Buffer.from(data.subarray(0, data.length - 1));
    const key = frame.id & 0x1FFFFFFF;
    let payload = body;
    if (!(t.sot && t.eot)) {
      if (info.anonymous) return { ...info, error: 'anon' };
      if (t.sot) {
        if (t.toggle) return { ...info, error: 'toggle' };
        this.map.set(key, { tid: t.tid, toggle: true, chunks: [body], at: now });
        return null;
      }
      const st = this.map.get(key);
      if (!st || st.tid !== t.tid || now - st.at > this.timeoutMs) { this.map.delete(key); return st ? { ...info, error: 'start' } : null; }
      if (st.toggle !== t.toggle) { this.map.delete(key); return { ...info, error: 'toggle' }; }
      st.toggle = !st.toggle; st.at = now; st.chunks.push(body);
      if (!t.eot) return null;
      this.map.delete(key);
      payload = Buffer.concat(st.chunks);
    } else this.map.delete(key);
    const d = info.service ? bySvcId.get(info.typeId) : byMsgId.get(info.typeId);
    const part = info.service ? (info.request ? 'req' : 'res') : 'msg';
    const base = { ...info, tid: t.tid, part };
    if (!d) return { ...base, name: null, size: payload.length, raw: payload };
    if (!(t.sot && t.eot)) {
      if (payload.length < 3) return { ...base, name: d.name, error: 'short' };
      const want = payload[0] | (payload[1] << 8);
      payload = payload.subarray(2);
      if (transferCrc(d.sigBytes, payload) !== want) return { ...base, name: d.name, error: 'crc' };
    }
    try { return { ...base, name: d.name, size: payload.length, value: decode(d.name, payload, part, !!frame.fd) }; }
    catch (e) { return { ...base, name: d.name, error: 'decode', detail: e.message }; }
  }
}

const str = (a) => Buffer.from(a || []).toString('utf8').replace(/\0+$/, '');
const constants = (name, part = 'msg') => typeOf(name)[part].c || {};

module.exports = { types, typeOf, byMsgId, bySvcId, crc16, transferCrc, makeId, parseId, tail, parseTail, dlcToLen, lenToDlc, split, encode, decode, pack, Assembler, toF16, fromF16, str, constants };
