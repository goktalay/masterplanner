'use strict';

// Küçük WebSocket sunucu ucu (RFC 6455): el sıkışma, metin/ikili çerçeve, ping/pong, parçalı iletiler
const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const accept = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');
function frame(data, op) {
  const p = Buffer.isBuffer(data) ? data : Buffer.from(data); const o = op || (Buffer.isBuffer(data) ? 2 : 1); const n = p.length;
  const h = n < 126 ? Buffer.from([0x80 | o, n]) : n < 65536 ? Buffer.from([0x80 | o, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | o; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
  return Buffer.concat([h, p]);
}
class Reader { // istemciden gelen (maskeli) çerçeveler
  constructor(on, max = 1 << 20) { this.buf = Buffer.alloc(0); this.on = on; this.max = max; this.parts = []; this.op = 0; }

  push(b) { // false: protokol hatası
    this.buf = this.buf.length ? Buffer.concat([this.buf, b]) : b;
    for (;;) {
      const d = this.buf; if (d.length < 2) return true; let n = d[1] & 127; let at = 2;
      if (!(d[1] & 128)) return false;
      if (n === 126) { if (d.length < 4) return true; n = d.readUInt16BE(2); at = 4; } else if (n === 127) { if (d.length < 10) return true; const big = d.readBigUInt64BE(2); if (big > BigInt(this.max)) return false; n = Number(big); at = 10; }
      if (n > this.max) return false; if (d.length < at + 4 + n) return true;
      const mask = d.subarray(at, at + 4); const p = Buffer.from(d.subarray(at + 4, at + 4 + n)); for (let i = 0; i < n; i++) p[i] ^= mask[i & 3];
      const fin = !!(d[0] & 128); const op = d[0] & 15; this.buf = d.subarray(at + 4 + n);
      if (op >= 8) { this.on(op, p); continue; }
      if (op) { this.op = op; this.parts = []; } this.parts.push(p); if (this.parts.reduce((a, x) => a + x.length, 0) > this.max) return false;
      if (fin) { this.on(this.op, Buffer.concat(this.parts)); this.parts = []; }
    }
  }
}
// on(op, veri): 1 metin, 2 ikili. Döner { send(veri), close(), open }
function upgrade(req, socket, on, onClose = () => {}) {
  const key = req.headers['sec-websocket-key']; if (!key) { socket.destroy(); return null; }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(key)}\r\n\r\n`); socket.setNoDelay(true); socket.setTimeout(0);
  const w = { open: true, send(d) { if (!w.open || socket.writableLength > 1048576) return false; socket.write(frame(d)); return true; }, close() { if (!w.open) return; w.open = false; try { socket.end(frame(Buffer.alloc(0), 8)); } catch { /* yok */ } setTimeout(() => socket.destroy(), 200); } };
  const r = new Reader((op, p) => { if (op === 8) w.close(); else if (op === 9) socket.write(frame(p, 10)); else if (op !== 10) on(op, p); });
  socket.on('data', (b) => { if (!r.push(b)) socket.destroy(); }); socket.on('error', () => {}); socket.on('close', () => { w.open = false; onClose(); });
  return w;
}
module.exports = { accept, frame, Reader, upgrade };
