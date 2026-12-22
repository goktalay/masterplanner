'use strict';
// Bayt düzeyinde bağlantı noktası: seri, TCP ya da sınama için sahte uç. Zaman aşımlı okuma sağlar.
const { EventEmitter } = require('events');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const err = (code, detail) => Object.assign(new Error(detail || code), { code });

class BytePort extends EventEmitter {
  /** raw: { write(buf):Promise, setBaud?(b):Promise, close():Promise, baud } — gelen veri `push()` ile verilir. */
  constructor(raw) { super(); this.raw = raw; this.buf = Buffer.alloc(0); this.waiters = []; this.closed = false; }
  get baud() { return this.raw.baud; }
  push(chunk) { this.emit('data', chunk); if (this.streaming) return; this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk); this.wake(); }
  wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  lost(e) { if (this.closed) return; this.closed = true; this.wake(); this.emit('close', e); }
  /** Akış kipinde veri biriktirilmez, yalnız 'data' olayı verilir. */
  stream(on) { this.streaming = on; this.buf = Buffer.alloc(0); }
  flush() { this.buf = Buffer.alloc(0); }
  async write(d) { if (this.closed) throw err('link_closed'); this.emit('sent', d); return this.raw.write(Buffer.isBuffer(d) ? d : Buffer.from(d, 'latin1')); }
  async setBaud(b) { if (this.raw.setBaud) await this.raw.setBaud(b); this.raw.baud = b; }
  async close() { if (this.closed) return; this.closed = true; this.wake(); try { await this.raw.close(); } catch { /* zaten kapalı */ } this.emit('close'); }
  async more(until) {
    if (this.closed) throw err('link_closed');
    const left = until - Date.now();
    if (left <= 0) return false;
    let timer;
    await new Promise((r) => { this.waiters.push(r); timer = setTimeout(r, left); });
    clearTimeout(timer);
    if (this.closed) throw err('link_closed');
    return true;
  }
  /** Bayt ya da süre dolarsa -1. */
  async readByte(ms = 2000) {
    const until = Date.now() + ms;
    while (!this.buf.length) if (!(await this.more(until))) return -1;
    const b = this.buf[0]; this.buf = this.buf.subarray(1); return b;
  }
  /** '\n' ile biten satır (kırpılmış) ya da null. */
  async readLine(ms = 1000) {
    const until = Date.now() + ms;
    let i;
    while ((i = this.buf.indexOf(10)) < 0) if (!(await this.more(until))) return null;
    const s = this.buf.subarray(0, i).toString('latin1').replace(/\r/g, '').trim();
    this.buf = this.buf.subarray(i + 1);
    return s;
  }
  /** Belirteçlerden biri görülünce sırası; süre dolarsa -1. */
  async waitFor(tokens, ms) {
    const until = Date.now() + ms; const list = [].concat(tokens);
    for (;;) {
      const text = this.buf.toString('latin1');
      let best = -1; let end = Infinity;
      list.forEach((t, i) => { const p = text.indexOf(t); if (p >= 0 && p + t.length < end) { end = p + t.length; best = i; } });
      if (best >= 0) { this.buf = this.buf.subarray(end); return best; }
      if (!(await this.more(until))) return -1;
    }
  }
}

/** serialport paketi üzerinden açar. */
function openSerial({ path, baud, rtscts = false }) {
  let SerialPort;
  try { ({ SerialPort } = require('serialport')); } catch (e) { return Promise.reject(err('serial_unavailable', e.message)); }
  return new Promise((resolve, reject) => {
    const sp = new SerialPort({ path, baudRate: baud, rtscts, autoOpen: false });
    sp.open((e) => {
      if (e) { reject(err(/busy|lock|denied|access/i.test(e.message) ? 'port_in_use' : 'connect_failed', e.message)); return; }
      const raw = {
        baud,
        write: (b) => new Promise((ok, no) => sp.write(b, (x) => (x ? no(err('io', x.message)) : sp.drain(() => ok())))),
        setBaud: (b) => new Promise((ok, no) => sp.update({ baudRate: b }, (x) => (x ? no(err('io', x.message)) : ok()))),
        close: () => new Promise((ok) => (sp.isOpen ? sp.close(() => ok()) : ok())),
      };
      const port = new BytePort(raw);
      sp.on('data', (d) => port.push(d));
      sp.on('close', () => port.lost());
      sp.on('error', (x) => port.emit('fault', x));
      resolve(port);
    });
  });
}

/** TCP ucu (ağ üzerinden seri köprü). */
function openTcp({ host, port, timeoutMs = 8000 }) {
  const net = require('net');
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); reject(err('timeout')); }, timeoutMs);
    s.once('error', (e) => { clearTimeout(t); reject(err('connect_failed', e.message)); });
    s.once('connect', () => {
      clearTimeout(t); s.setNoDelay(true);
      const p = new BytePort({ baud: 0, write: (b) => new Promise((ok, no) => s.write(b, (e) => (e ? no(err('io', e.message)) : ok()))), close: async () => { s.destroy(); } });
      s.on('data', (d) => p.push(d)); s.on('close', () => p.lost()); s.on('error', () => {});
      resolve(p);
    });
  });
}

module.exports = { BytePort, openSerial, openTcp, sleep, err };
