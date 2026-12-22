'use strict';
// Düzeltme akışı motoru: RTCM/SBP/UBX/NMEA'yı ayırır, sayar, baz konumunu ve uyduları izler, araca gönderilecek paketleri verir.
const { EventEmitter } = require('events');
const R = require('./rtcm');
const { UbxReader, decode } = require('./ubx');
const { SbpReader, NmeaReader } = require('./gnss');

const TTL = { G: 5000, R: 5000, E: 5000, C: 5000, Q: 5000, S: 5000, I: 5000, base: 20000 };

/** Olaylar: 'packet'(Buffer), 'base'({lat,lng,alt,…}), 'ubx'(çözülmüş) */
class Injector extends EventEmitter {
  constructor({ rawAfterMs = 10000 } = {}) {
    super();
    this.rtcm = new R.RtcmReader(); this.ubx = new UbxReader(); this.sbp = new SbpReader(); this.nmea = new NmeaReader();
    this.rawAfterMs = rawAfterMs; this.start = Date.now(); this.known = false;
    this.counts = {}; this.seen = {}; this.sats = {}; this.base = null; this.rx = 0; this.tx = 0; this.window = { rx: 0, tx: 0, at: Date.now() };
  }
  bump(name) { this.counts[name] = (this.counts[name] || 0) + 1; }
  out(p) { this.tx += p.length; this.window.tx += p.length; this.emit('packet', p); }
  resetExcept(keep) { for (const k of ['rtcm', 'ubx', 'sbp', 'nmea']) if (k !== keep) this[k].reset(); }

  onRtcm({ type, packet }, now = Date.now()) {
    this.known = true; this.bump(`RTCM ${type}`);
    const c = R.category(type); if (c) this.seen[c] = now;
    this.out(packet);
    const b = R.basePosition(packet);
    if (b) { this.base = { ...b, t: now }; this.emit('base', this.base); }
    const o = R.observations(packet);
    if (o && !o.noCn0 && o.sats.length) this.sats[o.sys] = { t: now, list: o.sats };
  }
  feed(chunk) {
    const now = Date.now();
    this.rx += chunk.length; this.window.rx += chunk.length;
    if (!this.known && now - this.start > this.rawAfterMs) this.out(Buffer.from(chunk)); // tanınmayan düzeltme biçimi: olduğu gibi ilet
    for (const byte of chunk) {
      const r = this.rtcm.push(byte);
      if (r) { this.resetExcept('rtcm'); this.onRtcm(r, now); continue; }
      const s = this.sbp.push(byte);
      if (s) { this.known = true; this.resetExcept('sbp'); this.bump(`SBP ${s.type.toString(16).toUpperCase().padStart(4, '0')}`); this.out(s.packet); continue; }
      const u = this.ubx.push(byte);
      if (u) {
        this.known = true; this.resetExcept('ubx');
        this.bump(`UBX ${u.cls.toString(16).toUpperCase().padStart(2, '0')}-${u.id.toString(16).toUpperCase().padStart(2, '0')}`);
        const d = decode(u); if (d) this.onUbx(d, now);
        continue;
      }
      const n = this.nmea.push(byte);
      if (n) { this.known = true; this.resetExcept('nmea'); this.bump(`NMEA ${n.type}`); }
    }
  }
  onUbx(d, now) {
    if (d.type === 'sat') { const by = {}; for (const s of d.sats) if (s.cn0 > 0) (by[s.sys] = by[s.sys] || []).push(s); this.ubxSats = { t: now, by }; }
    this.emit('ubx', d);
  }
  /** Bir saniyelik özet. */
  summary(now = Date.now()) {
    const dt = Math.max(1, now - this.window.at) / 1000;
    const rate = { rx: Math.round(this.window.rx * 8 / dt), tx: Math.round(this.window.tx * 8 / dt) };
    this.window = { rx: 0, tx: 0, at: now };
    const live = {}; for (const k of Object.keys(this.seen)) live[k] = now - this.seen[k] < (TTL[k] || 5000);
    const sats = []; const src = this.ubxSats && now - this.ubxSats.t < 5000 ? Object.values(this.ubxSats.by) : Object.values(this.sats).filter((s) => now - s.t < 5000).map((s) => s.list);
    for (const l of src) for (const s of l) sats.push({ sys: s.sys, prn: s.prn, cn0: Math.round(s.cn0) });
    return { rate, rx: this.rx, tx: this.tx, counts: this.counts, live, sats, base: this.base };
  }
  clear() { this.counts = {}; this.rx = 0; this.tx = 0; }
}
module.exports = { Injector };
