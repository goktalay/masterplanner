'use strict';

// MAVLink ile araçtan kayıt indirme (LOG_REQUEST_LIST / LOG_REQUEST_DATA). Kaynak: Mission Planner GetLogEntry / GetLog.
//   const d = new LogDownloader({ send(ad, alanlar), sysid, compid, timing? });  d.onMessage(m)  // LOG_ENTRY, LOG_DATA
//   await d.list() → [{ id, size, utc }]     await d.get(id, size, { write(ofs, buf), onProgress }) → { bytes, seconds, refetched }     d.cancel()
// Yöntem: kaydın tamamı 512 KB'lık pencerelerle istenir; akış kesilince ya da bitince eksik 90 baytlık parçalar aralık aralık yeniden istenir.

const CHUNK = 90;
const err = (code, m) => Object.assign(new Error(m || code), { code });

class LogDownloader {
  constructor({ send, sysid = 1, compid = 1, timing = {} }) { this.send = send; this.sysid = sysid; this.compid = compid; this.t = { entry: 5000, data: 3000, gap: 500, retries: 6, ...timing }; this.h = null; }
  target() { return { target_system: this.sysid, target_component: this.compid }; }
  onMessage(m) { if (this.h && m.sysid === this.sysid) this.h(m.name, m.fields); }
  cancel() { this.cancelled = true; if (this.wake) this.wake(); }
  _begin() { if (this.busy) throw err('busy'); this.busy = true; this.cancelled = false; }
  _end() { this.busy = false; this.h = null; this.wake = null; }
  _wait(ms) { return new Promise((r) => { const id = setTimeout(done, ms, false); const self = this; function done(v) { clearTimeout(id); self.wake = null; r(v !== false); } this.wake = done; }); }
  _check() { if (this.cancelled) throw err('cancelled'); }

  async list() {
    this._begin();
    try {
      const got = new Map(); let total = null; let last = 0; let first = 0;
      this.h = (n, f) => { if (n !== 'LOG_ENTRY') return; total = f.num_logs; last = f.last_log_num; if (f.num_logs) { got.set(f.id, { id: f.id, size: f.size, utc: f.time_utc || null }); } if (total === 0 || got.size >= total) { if (this.wake) this.wake(); } else this.fresh = true; };
      for (let tries = 0; tries < this.t.retries; tries++) {
        this.fresh = false; this.send('LOG_REQUEST_LIST', { ...this.target(), start: first, end: 0xffff });
        for (;;) { const woke = await this._wait(got.size ? Math.min(this.t.entry, 1500) : this.t.entry); this._check(); if (woke) break; if (!this.fresh) break; this.fresh = false; }
        if (total === 0) return []; if (total !== null && got.size >= total) break;
        // Eksik ilk numaradan yeniden iste
        if (total !== null) { first = 0; for (let i = Math.max(0, last - total + 1); i <= last; i++) if (!got.has(i)) { first = i; break; } }
      }
      if (total === null) throw err('timeout'); return [...got.values()].sort((a, b) => b.id - a.id);
    } finally { this._end(); }
  }

  async get(id, size, { write, onProgress = () => {} } = {}) {
    this._begin();
    try {
      const n = Math.ceil(size / CHUNK); const have = new Uint8Array(n); let count = 0; let bytes = 0; let refetched = 0; let end = size; const t0 = Date.now(); let lastP = 0; let mark = [t0, 0]; let speed = 0; let error = null; let seen = 0; let hi = 0; let target = 0; let dup = 0;
      this.h = (name, f) => {
        if (name !== 'LOG_DATA' || f.id !== id || error) return; const k = f.ofs / CHUNK; if (!Number.isInteger(k) || f.ofs < 0) return; seen++;
        if (f.count === 0) { if (f.ofs < end) end = f.ofs; if (this.wake) this.wake(); return; } if (k >= n) return;
        if (have[k]) { dup++; return; } const len = Math.min(f.count, CHUNK, size - f.ofs); if (len < CHUNK && f.ofs + len < size) end = Math.min(end, f.ofs + len); // kayıt bildirilenden kısa
        have[k] = 1; count++; bytes += len; if (f.ofs + len > hi) hi = f.ofs + len; try { write(f.ofs, Buffer.from(f.data).subarray(0, len)); } catch (e) { error = e; if (this.wake) this.wake(); return; }
        const now = Date.now(); if (now - mark[0] > 1000) { speed = (bytes - mark[1]) / (now - mark[0]) * 1000; mark = [now, bytes]; } if (now - lastP > 200) { lastP = now; onProgress({ received: bytes, total: size, speed, refetched }); }
        if (f.ofs + len >= Math.min(end, target) && this.wake) this.wake();
      };
      const lim = () => Math.min(n, Math.ceil(end / CHUNK)); const gaps = (max) => { const o = []; const e = lim(); for (let k = 0; k < e && o.length < max; k++) if (!have[k]) { let j = k; while (j + 1 < e && !have[j + 1]) j++; o.push([k, j]); k = j; } return o; };
      let idle = 0; let span = 0;
      while (!error) {
        const g = gaps(1)[0]; if (!g) break; this._check();
        const s = g[0] * CHUNK; const e = Math.min(end, (g[1] + 1) * CHUNK, s + 5825 * CHUNK); target = e; span = Math.min(0xffffffff, e - s); if (s < hi) refetched += Math.ceil(span / CHUNK);
        const before = count; this.send('LOG_REQUEST_DATA', { ...this.target(), id, ofs: s, count: span });
        // Pencerenin sonu geldi ya da akış durdu
        for (;;) { const c = seen; const woke = await this._wait(count === before ? this.t.data : this.t.gap); this._check(); if (error || woke || c === seen) break; }
        if (count === before) { if (++idle >= this.t.retries) throw err('timeout'); } else idle = 0;
      }
      if (error) throw error;
      const seconds = (Date.now() - t0) / 1000; onProgress({ received: bytes, total: size, speed: bytes / Math.max(0.001, seconds), refetched, done: true });
      return { bytes: Math.min(end, size), seconds, refetched, dup };
    } finally { try { this.send('LOG_REQUEST_END', this.target()); } catch { /* bağlantı koptu */ } this._end(); }
  }

  erase() { this.send('LOG_ERASE', this.target()); this.send('LOG_ERASE', this.target()); }
}

module.exports = { LogDownloader, CHUNK };
