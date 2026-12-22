'use strict';

// Kayıt iş parçacığına çağrı: const c = new LogWorker(); await c.call('open', { path }, { onProgress }); c.stop()
// Bellek yetmez ya da iş parçacığı çökerse bekleyen çağrılar 'worker_lost' ile biter; sonraki çağrı yenisini başlatır.
const path = require('path');
const { Worker } = require('worker_threads');

class LogWorker {
  constructor({ onLost } = {}) { this.w = null; this.id = 0; this.wait = new Map(); this.onLost = onLost; }
  _start() {
    const w = new Worker(path.join(__dirname, 'worker.js'), { resourceLimits: { maxOldGenerationSizeMb: 4096 } }); this.w = w;
    w.on('message', (m) => { const c = this.wait.get(m.id); if (!c) return; if (m.progress !== undefined) { if (c.onProgress) c.onProgress(m.progress); return; } this.wait.delete(m.id); if (m.ok) c.resolve(m.value); else c.reject(Object.assign(new Error(m.detail), { code: m.code })); });
    const lost = (e) => { if (this.w !== w) return; this.w = null; for (const c of this.wait.values()) c.reject(Object.assign(new Error(String((e && e.message) || 'iş parçacığı kapandı')), { code: 'worker_lost' })); this.wait.clear(); if (this.onLost) this.onLost(); };
    w.on('error', lost); w.on('exit', () => lost()); w.unref();
  }
  call(op, args, { onProgress } = {}) { if (!this.w) this._start(); const id = ++this.id; return new Promise((resolve, reject) => { this.w.ref(); this.wait.set(id, { resolve: (v) => { this._idle(); resolve(v); }, reject: (e) => { this._idle(); reject(e); }, onProgress }); this.w.postMessage({ id, op, args }); }); }
  _idle() { if (!this.wait.size && this.w) this.w.unref(); }
  stop() { const w = this.w; this.w = null; for (const c of this.wait.values()) c.reject(Object.assign(new Error('iptal'), { code: 'cancelled' })); this.wait.clear(); if (w) w.terminate(); }
}
module.exports = { LogWorker };
