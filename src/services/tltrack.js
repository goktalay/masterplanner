'use strict';

// Anten izleyici (Antenna/TrackerUI.cs): Maestro, ArduTracker, DegreeTracker; seri çıkış
const T = require('../tl/tracker');
const { createTransport, check } = require('../tl/transport');

module.exports = {
  name: 'tltrack',
  create(ctx) {
    const key = 'tl-tracker'; let cfg = { ...T.DEFAULTS, path: '', baud: 57600, base: 'home', lat: null, lon: null, alt: 0, ...(ctx.load(key, {}) || {}) };
    let t = null; let mode = 'idle'; let timer = null; let man = { az: 0, el: 0 }; let last = null; let snr = null; let finding = null; let out = null;
    const onMsg = (m) => { if (m.name === 'RADIO_STATUS' || m.name === 'RADIO') snr = m.fields.rssi - m.fields.noise; }; ctx.session.on('message', onMsg);
    function base() {
      if (cfg.base === 'custom') return Number.isFinite(cfg.lat) && Number.isFinite(cfg.lon) ? { lat: cfg.lat, lon: cfg.lon, alt: cfg.alt || 0 } : null;
      if (cfg.base === 'gps') { const s = ctx.service('tlfollow'); const p = s && s.methods.position(); return p && p.ok ? p : null; }
      const v = ctx.vehicle(); const x = v && v.telemetry; return x && Number.isFinite(x.homeLat) ? { lat: x.homeLat, lon: x.homeLon, alt: x.homeAlt || 0 } : null;
    }
    function aim() { const v = ctx.vehicle(); const b = base(); const x = v && v.telemetry; if (!b || !x || !Number.isFinite(x.lat)) return null; return T.aim(b, { lat: x.lat, lon: x.lon, alt: x.altMsl || 0 }); }
    const point = (az, el) => { const c = T.command(az, el, cfg); out = { az, el, pan: c.out.pan, tilt: c.out.tilt }; if (t) t.write(c.buf); };
    const view = () => ({ ok: true, cfg, open: !!(t && t.isOpen), mode, aim: last, out, snr, hasBase: !!base() });
    const loop = () => { last = aim(); if (mode === 'track' && last && last.dist >= 1) point(last.az, last.el); else if (mode === 'manual') point(man.az, man.el); };
    timer = setInterval(loop, 100); const push = setInterval(() => ctx.emit('state', view()), 250);
    const stop = () => { mode = 'idle'; if (finding) finding.cancel = true; };
    const close = () => { stop(); if (t) t.close(); t = null; };
    return {
      methods: {
        state: view,
        set(c) { const n = { ...cfg, ...c }; for (const k of ['panRange', 'tiltRange', 'trimPan', 'trimTilt', 'panPwm', 'tiltPwm', 'panCenter', 'tiltCenter', 'panSpeed', 'tiltSpeed', 'panAccel', 'tiltAccel', 'baud', 'alt']) { n[k] = Number(n[k]); if (!Number.isFinite(n[k])) return { ok: false, error: 'invalid', detail: k }; } n.lat = n.lat === null || n.lat === '' ? null : Number(n.lat); n.lon = n.lon === null || n.lon === '' ? null : Number(n.lon); const bad = n.type === 'degree' ? null : T.validate(n); if (bad) return { ok: false, error: bad }; cfg = n; ctx.save(key, cfg); if (t && cfg.type === 'maestro') t.write(T.setup(cfg)); return { ok: true, cfg }; },
        async open() { const c = { type: 'serial', path: cfg.path, baud: cfg.baud }; const bad = check(c); if (bad) return { ok: false, error: bad }; close(); const x = createTransport(c); try { await x.open(); } catch (e) { x.close(); return { ok: false, error: e.code, detail: e.message }; } t = x; const s = T.setup(cfg); if (s.length) t.write(s); return { ok: true }; },
        close: () => { close(); },
        track() { if (!t) return { ok: false, error: 'tl_no_port' }; if (!base()) return { ok: false, error: 'tl_no_base' }; stop(); mode = 'track'; return { ok: true }; },
        manual(az, el) { if (!t) return { ok: false, error: 'tl_no_port' }; if (mode !== 'manual') stop(); mode = 'manual'; man = { az: Number(az) || 0, el: Number(el) || 0 }; return { ok: true }; },
        stop: () => { stop(); },
        // Yerel telsiz sinyaliyle yön bulma; araç sabit dururken kullanılır
        async find() {
          if (!t) return { ok: false, error: 'tl_no_port' }; if (snr === null) return { ok: false, error: 'tl_no_rssi' }; stop(); const me = { cancel: false }; finding = me; mode = 'find';
          const it = T.findSteps(cfg.trimPan, cfg.panRange); const wait = (ms) => new Promise((r) => { setTimeout(r, ms); }); let first = true; let r = it.next();
          while (!r.done && !me.cancel && t) { point(r.value, 0); await wait(first ? 4000 : 2000); first = false; ctx.emit('find', { pan: r.value, snr }); r = it.next(snr); }
          if (finding === me) finding = null; if (me.cancel || !t) return { ok: false, error: 'cancelled' }; mode = 'idle'; point(r.value.pan, 0); cfg.trimPan = Math.round(r.value.pan); ctx.save(key, cfg); return { ok: true, pan: cfg.trimPan, snr: r.value.snr };
        },
      },
      dispose() { close(); clearInterval(timer); clearInterval(push); ctx.session.off('message', onMsg); },
    };
  },
};
