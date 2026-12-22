'use strict';

// MAVFTP (FILE_TRANSFER_PROTOCOL) istemcisi — Electron'suz, taşıyıcıdan bağımsız.
// Kaynak: Mission Planner ExtLibs/ArduPilot/Mavlink/MAVFtp.cs ve ArduPilot GCS_FTP davranışı.
//
//   const ftp = new MavFtp({ send: (yük251Bayt) => boolean });
//   ftp.onPayload(gelenYük)         her FILE_TRANSFER_PROTOCOL iletisinde çağrılır
//   ftp.on('progress', ({ op, path, received, total }))
//   await ftp.list('/APM')          → { ok, entries: [{ name, dir, size, mtime }] }
//   await ftp.read(path)            → { ok, data: Buffer }     (toplu okuma + eksik parçaları tamamlama)
//   await ftp.write(path, data)     → { ok, size, crc }        (yazınca CRC ile doğrular)
//   remove, mkdir, rmdir(path, { recursive }), rename(a, b), crc(path) → { ok, crc }, truncate(path, boy), cancel()
// İşlemler sıraya girer (araçta tek oturum var). Söz hiç reddedilmez; hata { ok: false, error, errno? }.
//
// Yük (251 bayt): seq u16, session u8, opcode u8, size u8, req_opcode u8, burst_complete u8, padding u8, offset u32, data[239]

const { EventEmitter } = require('events');

const HEADER = 12;
const MAX_DATA = 239;
const PAYLOAD = HEADER + MAX_DATA;
const OP = { None: 0, TerminateSession: 1, ResetSessions: 2, ListDirectory: 3, OpenFileRO: 4, ReadFile: 5, CreateFile: 6, WriteFile: 7, RemoveFile: 8, CreateDirectory: 9, RemoveDirectory: 10, OpenFileWO: 11, TruncateFile: 12, Rename: 13, CalcFileCRC32: 14, BurstReadFile: 15, ListDirectoryWithTime: 16, Ack: 128, Nak: 129 };
const ERR = { Fail: 1, FailErrno: 2, InvalidDataSize: 3, InvalidSession: 4, NoSessionsAvailable: 5, EOF: 6, UnknownCommand: 7, FileExists: 8, FileProtected: 9, FileNotFound: 10 };
const ERR_NAME = { 1: 'ftp_fail', 2: 'ftp_fail', 3: 'ftp_invalid', 4: 'ftp_session', 5: 'ftp_session', 6: 'ftp_eof', 7: 'unsupported', 8: 'ftp_exists', 9: 'ftp_protected', 10: 'ftp_not_found' };
const ERRNO_NAME = { 1: 'ftp_protected', 2: 'ftp_not_found', 5: 'ftp_io', 13: 'ftp_protected', 17: 'ftp_exists', 28: 'ftp_no_space', 30: 'ftp_protected', 39: 'ftp_not_empty', 66: 'ftp_not_empty', 90: 'ftp_not_empty' };

function pack({ seq = 0, session = 0, opcode = 0, size, reqOpcode = 0, burstComplete = 0, offset = 0, data = null }) {
  const b = Buffer.alloc(PAYLOAD);
  b.writeUInt16LE(seq & 0xffff, 0);
  b[2] = session; b[3] = opcode; b[4] = size === undefined ? (data ? data.length : 0) : size; b[5] = reqOpcode; b[6] = burstComplete ? 1 : 0;
  b.writeUInt32LE(offset >>> 0, 8);
  if (data) Buffer.from(data).copy(b, HEADER, 0, MAX_DATA);
  return b;
}
function unpack(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < PAYLOAD) b = Buffer.concat([b, Buffer.alloc(PAYLOAD - b.length)]);
  const size = Math.min(b[4], MAX_DATA);
  return { seq: b.readUInt16LE(0), session: b[2], opcode: b[3], size, reqOpcode: b[5], burstComplete: b[6] === 1, offset: b.readUInt32LE(8), data: b.subarray(HEADER, HEADER + size) };
}
function nakError(r) {
  const code = r.data[0] || ERR.Fail;
  if (code === ERR.FailErrno) { const errno = r.data[1] || 0; return { ok: false, error: ERRNO_NAME[errno] || 'ftp_fail', code, errno }; }
  return { ok: false, error: ERR_NAME[code] || 'ftp_fail', code };
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
// ArduPilot'un crc_crc32'si: başlangıç 0, sonda ters çevirme yok (zlib CRC32'den farklı)
function crc32(buf, crc = 0) { let c = crc >>> 0; for (let i = 0; i < buf.length; i++) c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0; return c; }

// Dizin yanıtı: ardışık "F<ad>\t<boy>[\t<zaman>]\0", "D<ad>[\t0\t<zaman>]\0", "S\0"
function parseEntries(data, withTime = false) {
  const out = [];
  let i = 0;
  while (i < data.length) {
    let e = data.indexOf(0, i);
    if (e < 0) e = data.length;
    const s = data.toString('utf8', i, e);
    i = e + 1;
    if (!s) continue;
    const kind = s[0];
    const f = s.slice(1).split('\t');
    const mt = withTime ? Number(f[2]) : NaN;
    const mtime = mt > 0 && mt <= 0xffffffff ? mt * 1000 : null;
    if (kind === 'F') out.push({ name: f[0], dir: false, size: Number(f[1]) || 0, mtime });
    else if (kind === 'D') out.push({ name: withTime ? f[0] : s.slice(1), dir: true, size: 0, mtime });
    else out.push({ name: '', dir: false, size: 0, mtime: null, skip: true });
  }
  return out;
}

// Alınan aralıklar: örtüşenler birleştirilir
class Ranges {
  constructor() { this.list = []; }

  add(a, b) {
    if (b <= a) return;
    const out = [];
    for (const [x, y] of this.list) { if (y < a || x > b) out.push([x, y]); else { a = Math.min(a, x); b = Math.max(b, y); } }
    out.push([a, b]);
    this.list = out.sort((p, q) => p[0] - q[0]);
  }

  get total() { return this.list.reduce((s, [a, b]) => s + b - a, 0); }

  // İlk eksik aralık [baş, son) ya da null
  gap(end) {
    let at = 0;
    for (const [a, b] of this.list) { if (a > at) return at < end ? [at, Math.min(a, end)] : null; at = Math.max(at, b); }
    return at < end ? [at, end] : null;
  }
}

const cleanPath = (p) => { const s = String(p || '/').replace(/\/{2,}/g, '/'); return s.length > 1 ? s.replace(/\/+$/, '') : s; };

class MavFtp extends EventEmitter {
  // timeoutMs: tek istek için bekleme, retries: yeniden deneme, chunk: okuma/yazma parça boyu, window: yolda bekleyen yazma sayısı
  constructor({ send, timeoutMs = 1500, retries = 5, crcTimeoutMs = 30000, chunk = MAX_DATA, window = 4 } = {}) {
    super();
    this.sendRaw = send;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.crcTimeoutMs = crcTimeoutMs;
    this.chunk = Math.min(MAX_DATA, chunk);
    this.window = window;
    this.seq = 0;
    this.chain = Promise.resolve();
    this.pending = 0;
    this.handler = null;     // o an yanıt bekleyen işlem
    this.abort = null;       // sürmekte olan beklemeyi 'cancelled' ile bitirir
    this.generation = 0;     // cancel() artırır; sıradakiler de iptal olur
    this.noTime = false;     // araç ListDirectoryWithTime bilmiyor
    this.noBurst = false;
  }

  get busy() { return this.pending > 0; }

  onPayload(payload) { if (this.handler) this.handler(unpack(payload)); }

  cancel(reason = 'cancelled') { this.generation++; if (this.abort) this.abort(reason); return { ok: true }; }

  _op(fn) {
    const gen = this.generation;
    this.pending++;
    const run = this.chain.then(async () => {
      if (gen !== this.generation) return { ok: false, error: 'cancelled' };
      this.gen = gen;
      try { return await fn(); } catch (e) { return { ok: false, error: 'error', detail: String((e && e.message) || e) }; }
    });
    this.chain = run.then(() => { this.pending--; });
    return run;
  }

  _progress(op, path, received, total) { this.emit('progress', { op, path, received, total }); }

  _send(p) { return this.sendRaw(pack(p)) !== false; }

  _next() { const s = this.seq; this.seq = (this.seq + 1) & 0xffff; return s; }

  // Tek istek–tek yanıt. Yeniden denemede aynı seq kullanılır: araç aynı isteği ikinci kez işlemez, son yanıtını yineler.
  _request(p, { timeoutMs = this.timeoutMs, retries = this.retries } = {}) {
    return new Promise((resolve) => {
      if (this.gen !== this.generation) { resolve({ ok: false, error: 'cancelled' }); return; }
      const seq = this._next();
      const want = (seq + 1) & 0xffff;
      let timer = null; let left = retries;
      const done = (r) => { clearTimeout(timer); this.handler = null; this.abort = null; resolve(r); };
      this.abort = (why) => done({ ok: false, error: why });
      this.handler = (r) => {
        if (r.seq !== want || r.reqOpcode !== p.opcode) return;
        this.seq = want;
        if (r.opcode === OP.Ack) done({ ok: true, r }); else if (r.opcode === OP.Nak) done(nakError(r));
      };
      const go = () => {
        if (left-- < 0) { done({ ok: false, error: 'timeout' }); return; }
        if (!this._send({ ...p, seq })) { done({ ok: false, error: 'not_connected' }); return; }
        timer = setTimeout(go, timeoutMs);
      };
      go();
    });
  }

  _reset() { return this._request({ opcode: OP.ResetSessions }, { retries: 2 }); }

  _path(opcode, path, extra = {}, opts) {
    const data = Buffer.from(path, 'utf8');
    if (data.length >= MAX_DATA) return Promise.resolve({ ok: false, error: 'ftp_invalid' });
    return this._request({ opcode, data, ...extra }, opts);
  }

  // Oturum isteyen açma: "boş oturum yok" gelirse oturumlar sıfırlanıp yinelenir
  async _open(opcode, path) {
    let r = await this._path(opcode, path);
    if (!r.ok && r.code === ERR.NoSessionsAvailable) { await this._reset(); r = await this._path(opcode, path); }
    return r;
  }

  list(path) { return this._op(() => this._list(path)); }

  async _list(path) {
    const dir = cleanPath(path);
    for (const opcode of this.noTime ? [OP.ListDirectory] : [OP.ListDirectoryWithTime, OP.ListDirectory]) {
      const withTime = opcode === OP.ListDirectoryWithTime;
      const all = [];
      for (;;) {
        const r = await this._path(opcode, dir, { offset: all.length });
        if (!r.ok) {
          if (r.code === ERR.EOF) return { ok: true, entries: all.filter((e) => !e.skip && e.name && e.name !== '.' && e.name !== '..') };
          if (withTime && !all.length && (r.code === ERR.UnknownCommand || r.code === ERR.Fail)) { this.noTime = r.code === ERR.UnknownCommand || this.noTime; break; }
          return r;
        }
        const got = parseEntries(r.r.data, withTime);
        if (!got.length) return { ok: true, entries: all.filter((e) => !e.skip && e.name && e.name !== '.' && e.name !== '..') };
        all.push(...got);
        this._progress('list', dir, all.length, 0);
      }
    }
    return { ok: false, error: 'unsupported' };
  }

  // chunk: küçük parça isteği (param.pck 110 bayt sınırına göre dolgulanır)
  read(path, { chunk } = {}) { return this._op(() => this._read(cleanPath(path), Math.min(MAX_DATA, chunk || this.chunk))); }

  async _read(path, chunk) {
    const o = await this._open(OP.OpenFileRO, path);
    if (!o.ok) return o;
    const session = o.r.session;
    const size = o.r.data.length >= 4 ? o.r.data.readUInt32LE(0) : 0;
    const f = { path, session, size, chunk, buf: Buffer.alloc(Math.min(size, 1 << 20)), ranges: new Ranges(), eof: null };
    this._progress('read', path, 0, size);
    let r = { ok: true };
    if (size > 0) {
      if (!this.noBurst) r = await this._burst(f);
      if (r.ok) r = await this._fill(f);
    }
    if (r.error !== 'not_connected') await this._terminate(session);
    if (!r.ok) return r;
    const len = f.eof === null ? size : f.eof;
    this._progress('read', path, len, len);
    return { ok: true, data: Buffer.from(f.buf.subarray(0, len)) };
  }

  async _terminate(session) {
    // İptalden sonra da oturum kapatılmalı; yanıt beklenmez
    if (this.gen !== this.generation) { this._send({ opcode: OP.TerminateSession, session, seq: this._next() }); return; }
    await this._request({ opcode: OP.TerminateSession, session }, { retries: 1 });
  }

  _store(f, offset, data) {
    const end = offset + data.length;
    if (offset > f.size || end > f.size + MAX_DATA) return;
    if (end > f.buf.length) { const n = Buffer.alloc(Math.max(end, Math.min(f.size, f.buf.length * 2))); f.buf.copy(n); f.buf = n; }
    data.copy(f.buf, offset);
    f.ranges.add(offset, end);
    const now = Date.now();
    if (!f.at || now - f.at > 100) { f.at = now; this._progress('read', f.path, f.ranges.total, f.size); }
  }

  // Toplu okuma: araç tek istekle yüzlerce parça gönderir. Dosya sonuna gelince biter; aradaki kayıplar _fill'e kalır.
  _burst(f) {
    return new Promise((resolve) => {
      if (this.gen !== this.generation) { resolve({ ok: false, error: 'cancelled' }); return; }
      let timer = null; let stalls = 0; let reqSeq = 0; let last = 0;
      const done = (r) => { clearTimeout(timer); this.handler = null; this.abort = null; resolve(r); };
      this.abort = (why) => done({ ok: false, error: why });
      const ask = (offset) => {
        reqSeq = this._next();
        if (!this._send({ opcode: OP.BurstReadFile, session: f.session, offset, size: f.chunk, seq: reqSeq })) { done({ ok: false, error: 'not_connected' }); return; }
        arm();
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (++stalls > this.retries) { done(f.ranges.total ? { ok: true } : { ok: false, error: 'timeout' }); return; }
          ask(f.ranges.list.length ? f.ranges.list[f.ranges.list.length - 1][1] : 0);
        }, this.timeoutMs);
      };
      this.handler = (r) => {
        if (r.reqOpcode !== OP.BurstReadFile) return;
        const d = (r.seq - reqSeq) & 0xffff;
        if (!d || d > 0x7fff) return; // önceki isteğin geciken paketi
        this.seq = r.seq;
        if (r.opcode === OP.Nak) {
          const code = r.data[0];
          if (code === ERR.EOF) { if (f.eof === null && r.offset > 0 && r.offset >= last) f.eof = r.offset; done({ ok: true }); return; }
          if (code === ERR.UnknownCommand) { this.noBurst = true; done({ ok: true }); return; }
          done(nakError(r)); return;
        }
        if (r.opcode !== OP.Ack) return;
        stalls = 0;
        this._store(f, r.offset, r.data);
        last = Math.max(last, r.offset + r.size);
        if (r.size < f.chunk) { f.eof = r.offset + r.size; done({ ok: true }); return; }
        if (last >= f.size) { done({ ok: true }); return; }
        if (r.burstComplete) ask(last); else arm();
      };
      ask(0);
    });
  }

  async _fill(f) {
    for (;;) {
      const gap = f.ranges.gap(f.eof === null ? f.size : f.eof);
      if (!gap) return { ok: true };
      const r = await this._request({ opcode: OP.ReadFile, session: f.session, offset: gap[0], size: Math.min(f.chunk, gap[1] - gap[0]) });
      if (!r.ok) { if (r.code === ERR.EOF) { f.eof = gap[0]; return { ok: true }; } return r; }
      if (!r.r.size) { f.eof = gap[0]; return { ok: true }; }
      this._store(f, gap[0], r.r.data);
    }
  }

  write(path, data, { verify = true } = {}) { return this._op(() => this._write(cleanPath(path), Buffer.isBuffer(data) ? data : typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data || []), verify)); }

  async _write(path, data, verify) {
    const o = await this._open(OP.CreateFile, path);
    if (!o.ok) return o;
    const session = o.r.session;
    this._progress('write', path, 0, data.length);
    const r = data.length ? await this._pour(path, session, data) : { ok: true };
    if (r.error !== 'not_connected') await this._terminate(session);
    if (!r.ok) return r;
    this._progress('write', path, data.length, data.length);
    const crc = crc32(data);
    if (verify) {
      const c = await this._crc(path);
      if (c.ok && c.crc !== crc) return { ok: false, error: 'ftp_verify' };
      if (!c.ok && c.error !== 'unsupported' && c.code === undefined) return c;
      return { ok: true, size: data.length, crc, verified: c.ok };
    }
    return { ok: true, size: data.length, crc, verified: false };
  }

  // Var olan dosyaya kesmeden yazar (OpenFileWO); dosya yoksa oluşturur. Lua REPL girişi gibi büyüyen dosyalar için
  writeAt(path, data, offset = 0) {
    return this._op(async () => {
      const p = cleanPath(path); const b = Buffer.from(data);
      let o = await this._open(OP.OpenFileWO, p);
      if (!o.ok && o.error === 'ftp_not_found') o = await this._open(OP.CreateFile, p);
      if (!o.ok) return o;
      const session = o.r.session; let at = 0; let r = { ok: true };
      while (r.ok && at < b.length) { const part = b.subarray(at, at + this.chunk); r = await this._request({ opcode: OP.WriteFile, session, offset: offset + at, data: part }); at += part.length; }
      if (r.error !== 'not_connected') await this._terminate(session);
      return r.ok ? { ok: true, size: b.length } : r;
    });
  }

  // Kayan pencereyle yazma: onaylanmayan parça süresi dolunca yeniden gönderilir
  _pour(path, session, data) {
    return new Promise((resolve) => {
      if (this.gen !== this.generation) { resolve({ ok: false, error: 'cancelled' }); return; }
      const flight = new Map(); // offset -> { at, tries }
      let next = 0; let acked = 0; let timer = null; let last = 0;
      const done = (r) => { clearInterval(timer); this.handler = null; this.abort = null; resolve(r); };
      this.abort = (why) => done({ ok: false, error: why });
      const put = (offset, tries) => {
        const part = data.subarray(offset, Math.min(data.length, offset + this.chunk));
        flight.set(offset, { at: Date.now(), tries, len: part.length });
        if (!this._send({ opcode: OP.WriteFile, session, offset, data: part, seq: this._next() })) { done({ ok: false, error: 'not_connected' }); return false; }
        return true;
      };
      const pump = () => { while (flight.size < this.window && next < data.length) { const at = next; next += this.chunk; if (!put(at, 0)) return; } };
      this.handler = (r) => {
        if (r.reqOpcode !== OP.WriteFile) return;
        if (r.opcode === OP.Nak) { done(nakError(r)); return; }
        const x = flight.get(r.offset);
        if (!x || r.opcode !== OP.Ack) return;
        flight.delete(r.offset);
        acked += x.len;
        if (Date.now() - last > 100) { last = Date.now(); this._progress('write', path, acked, data.length); }
        if (acked >= data.length) { done({ ok: true }); return; }
        pump();
      };
      timer = setInterval(() => {
        const now = Date.now();
        for (const [offset, x] of [...flight]) if (now - x.at >= this.timeoutMs) { if (x.tries >= this.retries) { done({ ok: false, error: 'timeout' }); return; } if (!put(offset, x.tries + 1)) return; }
      }, Math.max(20, this.timeoutMs / 5));
      pump();
    });
  }

  _simple(opcode, path, opts) { return this._op(async () => { const r = await this._path(opcode, cleanPath(path), {}, opts); return r.ok ? { ok: true } : r; }); }

  remove(path) { return this._simple(OP.RemoveFile, path); }

  mkdir(path) { return this._simple(OP.CreateDirectory, path); }

  truncate(path, size = 0) { return this._op(async () => { const r = await this._path(OP.TruncateFile, cleanPath(path), { offset: size }); return r.ok ? { ok: true } : r; }); }

  // Araç yalnız boş klasörü siler; recursive: önce içindekiler
  rmdir(path, { recursive = false } = {}) { return this._op(() => (recursive ? this._rmTree(cleanPath(path)) : this._path(OP.RemoveDirectory, cleanPath(path)).then((r) => (r.ok ? { ok: true } : r)))); }

  async _rmTree(dir) {
    if (dir === '/' || dir === '') return { ok: false, error: 'ftp_protected' };
    const l = await this._list(dir);
    if (!l.ok) return l;
    for (const e of l.entries) {
      const p = `${dir}/${e.name}`;
      this._progress('remove', p, 0, 0);
      const r = e.dir ? await this._rmTree(p) : await this._path(OP.RemoveFile, p);
      if (!r.ok) return r;
    }
    const r = await this._path(OP.RemoveDirectory, dir);
    return r.ok ? { ok: true } : r;
  }

  rename(a, b) {
    return this._op(async () => {
      const data = Buffer.concat([Buffer.from(cleanPath(a), 'utf8'), Buffer.from([0]), Buffer.from(cleanPath(b), 'utf8')]);
      if (data.length >= MAX_DATA) return { ok: false, error: 'ftp_invalid' };
      const r = await this._request({ opcode: OP.Rename, data });
      return r.ok ? { ok: true } : r;
    });
  }

  crc(path) { return this._op(() => this._crc(cleanPath(path))); }

  async _crc(path) {
    const r = await this._path(OP.CalcFileCRC32, path, {}, { timeoutMs: this.crcTimeoutMs, retries: 2 });
    if (!r.ok) return r;
    return r.r.data.length >= 4 ? { ok: true, crc: r.r.data.readUInt32LE(0) } : { ok: false, error: 'ftp_fail' };
  }
}

module.exports = { MavFtp, OP, ERR, pack, unpack, parseEntries, crc32, Ranges, MAX_DATA, PAYLOAD };
