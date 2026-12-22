'use strict';

// Çıkış/giriş hatları: seri, TCP istemci, TCP sunucu, UDP istemci, UDP dinleme, çok noktaya yayın (TAK).
// Kendi açtığımız dinleyiciler öntanımlı yalnız bu bilgisayara (127.0.0.1) açıktır; lan: true ise 0.0.0.0.
//   const t = createTransport({ type, host, port, path, baud, lan }); await t.open(); t.write(buf); t.on('data', fn(buf, yanıtla, kaynak)); t.close()
const { EventEmitter } = require('events');
const net = require('net');
const dgram = require('dgram');
const { createLink } = require('../mav/link');

const TYPES = ['serial', 'tcp', 'tcpserver', 'udp', 'udpserver', 'multicast'];
const code = (e) => ({ EADDRINUSE: 'tl_port_used', EACCES: 'tl_port_denied', EADDRNOTAVAIL: 'tl_addr', ENOTFOUND: 'connect_failed', ECONNREFUSED: 'connect_failed' }[e && e.code] || (e && e.code && !/^E[A-Z]+$/.test(e.code) ? e.code : 'connect_failed'));
const fail = (e) => Object.assign(new Error(String((e && e.message) || e)), { code: code(e) });

function check(c) {
  if (!TYPES.includes(c.type)) return 'invalid';
  if (c.type === 'serial') return c.path ? null : 'tl_no_port';
  const p = Number(c.port); if (!Number.isInteger(p) || p < (/server$/.test(c.type) ? 0 : 1) || p > 65535) return 'tl_bad_port';
  if ((c.type === 'tcp' || c.type === 'udp' || c.type === 'multicast') && !/^[\w.:-]+$/.test(String(c.host || ''))) return 'tl_bad_host';
  return null;
}

class Transport extends EventEmitter {
  constructor(cfg) { super(); this.on('error', () => {}); this.cfg = cfg; this.isOpen = false; this.rx = 0; this.tx = 0; this.dropped = 0; this.closed = false; this.link = null; this.server = null; this.sock = null; this.clients = new Set(); this.peers = new Map(); this.port = Number(cfg.port) || 0; }

  get count() { return this.server ? this.clients.size : this.cfg.type === 'udpserver' ? this.peers.size : this.isOpen ? 1 : 0; }

  _data(b, reply, who = this) { this.rx += b.length; this.emit('data', b, reply, who); }

  async open() {
    const bad = check(this.cfg); if (bad) throw Object.assign(new Error(bad), { code: bad });
    const c = this.cfg; const bindTo = c.lan ? '0.0.0.0' : '127.0.0.1';
    if (c.type === 'serial' || c.type === 'tcp') {
      const l = createLink(c.type === 'serial' ? { type: 'serial', path: c.path, baud: Number(c.baud) || 57600 } : { type: 'tcp', host: c.host, port: Number(c.port), retryInitial: true });
      this.link = l;
      l.on('data', (b) => this._data(b, (r) => this.write(r)));
      l.on('open', () => { this.isOpen = true; this.emit('status'); }); l.on('close', () => { this.isOpen = false; this.emit('status'); });
      l.on('error', (e) => { this.error = code(e); this.emit('status'); });
      if (c.type === 'serial') { try { await l.open(); } catch (e) { throw fail(e); } this.isOpen = true; } else l.open().catch(() => {}); // TCP karşı uç gelene dek arka planda denenir
      return;
    }
    if (c.type === 'tcpserver') {
      await new Promise((resolve, reject) => {
        const s = net.createServer((k) => {
          if (this.clients.size >= 16) { k.destroy(); return; }
          this.clients.add(k); k.setNoDelay(true);
          k.on('data', (b) => this._data(b, (r) => { try { k.write(r); } catch { /* yok */ } }, k));
          k.on('error', () => {}); k.on('close', () => { this.clients.delete(k); this.emit('status'); }); this.emit('status');
        });
        s.once('error', (e) => reject(fail(e))); s.listen(Number(c.port), bindTo, () => { this.server = s; this.port = s.address().port; s.on('error', () => {}); resolve(); });
      });
      this.isOpen = true; return;
    }
    await new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: false }); let up = false;
      s.on('error', (e) => { if (up) { this.error = code(e); return; } reject(fail(e)); try { s.close(); } catch { /* yok */ } });
      s.on('message', (b, r) => { if (c.type === 'udpserver') { const k = `${r.address}:${r.port}`; if (!this.peers.has(k) && this.peers.size >= 16) return; const old = this.peers.get(k); const fresh = !old; this.peers.set(k, { address: r.address, port: r.port, at: Date.now(), key: old ? old.key : {} }); if (fresh) this.emit('status'); } this._data(b, (x) => s.send(x, r.port, r.address, () => {}), c.type === 'udpserver' ? this.peers.get(`${r.address}:${r.port}`).key : this); });
      s.bind(c.type === 'udpserver' ? Number(c.port) : 0, c.type === 'udpserver' ? bindTo : undefined, () => { up = true; this.sock = s; if (c.type === 'udpserver') this.port = s.address().port; if (c.type === 'multicast') { try { s.setMulticastTTL(Number(c.ttl) || 1); if (c.iface) s.setMulticastInterface(c.iface); } catch (e) { try { s.close(); } catch { /* yok */ } this.sock = null; reject(fail(e)); return; } } resolve(); });
    });
    this.isOpen = true;
  }

  write(data) {
    const b = Buffer.isBuffer(data) ? data : Buffer.from(data); if (this.closed) return false; let ok = false;
    if (this.link) ok = this.link.write(b);
    else if (this.server) for (const k of this.clients) { if (k.writableLength > 1048576) { this.dropped += b.length; continue; } try { k.write(b); ok = true; } catch { /* yok */ } } // yavaş istemci belleği doldurmasın
    else if (this.sock) { const now = Date.now(); const to = this.cfg.type === 'udpserver' ? [...this.peers.entries()].filter(([k, p]) => { if (now - p.at < 60000) return true; this.peers.delete(k); return false; }).map(([, p]) => p) : [{ address: this.cfg.host, port: Number(this.cfg.port) }]; for (const p of to) { try { this.sock.send(b, p.port, p.address, (e) => { if (e) this.error = code(e); }); ok = true; } catch (e) { this.error = code(e); } } }
    if (ok) this.tx += b.length; return ok;
  }

  close() {
    this.closed = true; this.isOpen = false;
    if (this.link) this.link.close(); for (const k of this.clients) k.destroy(); this.clients.clear();
    if (this.server) try { this.server.close(); } catch { /* yok */ } if (this.sock) try { this.sock.close(); } catch { /* yok */ }
    this.link = null; this.server = null; this.sock = null;
  }
}
module.exports = { createTransport: (c) => new Transport(c), check, TYPES };
