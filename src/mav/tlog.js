'use strict';

// Telemetri kaydı (.tlog) — Mission Planner / MAVProxy ile aynı biçim:
//   her çerçevenin önünde 8 baytlık büyük uçlu (big-endian) mikrosaniye cinsinden Unix zamanı, ardından ham MAVLink çerçevesi.
//   TlogWriter: canlı kayıt.  readTlog(): dosyayı kayıtlara ayırır.  ReplayLink: kaydı canlı bağlantı gibi oynatır.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const p2 = (n) => String(n).padStart(2, '0');
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`; };

class TlogWriter {
  // dir: klasör. Dosya ilk çerçevede açılır (boş kayıt oluşmaz).
  constructor(dir) { this.dir = dir; this.out = null; this.file = null; this.bytes = 0; this.failed = false; }

  write(buf, ms = Date.now()) {
    if (this.failed) return;
    if (!this.out) {
      try {
        fs.mkdirSync(this.dir, { recursive: true });
        let file = path.join(this.dir, `${stamp(ms)}.tlog`);
        for (let n = 2; fs.existsSync(file); n++) file = path.join(this.dir, `${stamp(ms)}-${n}.tlog`);
        this.file = file;
        this.out = fs.createWriteStream(file);
        this.out.on('error', () => { this.failed = true; });
      } catch { this.failed = true; return; }
    }
    const head = Buffer.alloc(8);
    head.writeBigUInt64BE(BigInt(Math.round(ms * 1000)));
    this.out.write(head);
    this.out.write(buf);
    this.bytes += 8 + buf.length;
  }

  close() {
    const out = this.out;
    this.out = null;
    return new Promise((resolve) => { if (out) out.end(resolve); else resolve(); });
  }
}

function frameLength(b, p) {
  if (p + 3 > b.length) return 0;
  if (b[p] === 0xfd) return 12 + b[p + 1] + ((b[p + 2] & 1) ? 13 : 0);
  if (b[p] === 0xfe) return 8 + b[p + 1];
  return 0;
}

// → [{ t (ms), start, end }] — ham çerçeve sınırları; bozuk yerlerde bir sonraki geçerli çerçeveye atlar
function indexTlog(buf) {
  const out = [];
  let p = 0;
  let last = 0;
  while (p + 10 < buf.length) {
    const t = Number(buf.readBigUInt64BE(p)) / 1000;
    const len = frameLength(buf, p + 8);
    const sane = t > 946684800000 && t < 4102444800000; // 2000–2100
    if (!len || !sane || p + 8 + len > buf.length) { p++; continue; }
    out.push({ t: Math.max(t, last), start: p + 8, end: p + 8 + len });
    last = Math.max(last, t);
    p += 8 + len;
  }
  return out;
}

// Kaydı canlı bağlantı gibi oynatır: createLink ile aynı arayüz + play/pause/seek/setSpeed, 'progress' olayı
class ReplayLink extends EventEmitter {
  constructor(cfg) {
    super();
    this.on('error', () => {});
    this.cfg = cfg;
    this.isOpen = false;
    this.wanted = false;
    this.speed = Number(cfg.speed) || 1;
    this.playing = false;
    this.pos = 0;
    this.index = [];
    this.timer = null;
  }

  describe() { return path.basename(this.cfg.file || ''); }

  async open() {
    this.wanted = true;
    try { this.buf = await fs.promises.readFile(this.cfg.file); } catch (e) { this.wanted = false; throw Object.assign(new Error(e.message), { code: 'io' }); }
    this.index = indexTlog(this.buf);
    if (!this.index.length) { this.wanted = false; throw Object.assign(new Error('empty log'), { code: 'bad_log' }); }
    this.isOpen = true;
    this.emit('open');
    this.play();
  }

  get start() { return this.index.length ? this.index[0].t : 0; }

  get duration() { return this.index.length ? this.index[this.index.length - 1].t - this.start : 0; }

  progress() {
    const cur = this.index[Math.min(this.pos, this.index.length - 1)];
    return { file: this.cfg.file, playing: this.playing, speed: this.speed, position: cur ? cur.t - this.start : 0, duration: this.duration, startedAt: this.start, ended: this.pos >= this.index.length };
  }

  play() {
    if (!this.isOpen) return;
    if (this.pos >= this.index.length) this.pos = 0;
    this.playing = true;
    this._base();
    clearInterval(this.timer);
    this.timer = setInterval(() => this._tick(), 50);
    this.emit('progress', this.progress());
  }

  pause() { this.playing = false; clearInterval(this.timer); this.timer = null; this.emit('progress', this.progress()); }

  setSpeed(x) { this.speed = Math.min(50, Math.max(0.1, Number(x) || 1)); this._base(); this.emit('progress', this.progress()); }

  // ms: kaydın başından itibaren. Durum doğru kurulsun diye hedeften önceki son 3 saniye hızlıca işlenir.
  seek(ms) {
    const target = this.start + Math.min(Math.max(0, Number(ms) || 0), this.duration);
    let lo = 0; let hi = this.index.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.index[mid].t < target) lo = mid + 1; else hi = mid; }
    let from = lo;
    while (from > 0 && target - this.index[from - 1].t < 3000) from--;
    for (let i = from; i < lo; i++) this._emitFrame(i);
    this.pos = lo;
    this._base();
    this.emit('seek', { position: target - this.start });
    this.emit('progress', this.progress());
  }

  _base() { this.baseAt = Date.now(); const c = this.index[Math.min(this.pos, this.index.length - 1)]; this.baseT = c ? c.t : 0; }

  _emitFrame(i) { const r = this.index[i]; this.emit('data', this.buf.subarray(r.start, r.end)); }

  _tick() {
    const now = this.baseT + (Date.now() - this.baseAt) * this.speed;
    let n = 0;
    while (this.pos < this.index.length && this.index[this.pos].t <= now && n < 20000) { this._emitFrame(this.pos++); n++; }
    // Kayıtta uzun boşluk varsa (bağlantı kopması) bekleme: 2 saniyeden uzun boşluk atlanır
    if (this.pos < this.index.length && this.index[this.pos].t - now > 2000 * Math.max(1, this.speed)) this._base();
    if (!this.lastP || Date.now() - this.lastP > 200) { this.lastP = Date.now(); this.emit('progress', this.progress()); }
    if (this.pos >= this.index.length) this.pause();
  }

  write() { return true; } // kayda komut gönderilmez; sessizce yutulur

  close() {
    this.wanted = false;
    clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    if (this.isOpen) { this.isOpen = false; this.emit('close'); }
    this.buf = null;
  }
}

module.exports = { TlogWriter, ReplayLink, indexTlog, stamp };
