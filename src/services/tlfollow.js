'use strict';

// Beni izle (FollowMe.cs) ve hareketli üs (MovingBase.cs): seri/ağ NMEA ya da u-blox GPS'inden konum
const { createTransport, check } = require('../tl/transport');
const { LineReader, parseLine } = require('../tl/nmea');
const { UbxReader } = require('../tl/ubx');
const { guidedMessage } = require('../tl/guided');
const { distance, newpos } = require('../tl/geo');

module.exports = {
  name: 'tlfollow',
  create(ctx) {
    let t = null; let fix = null; let timer = null; let mode = 'idle'; let opts = {}; let sent = 0; let rally = 0; let bad = 0; let track = null; let push = null;
    const veh = () => { const v = ctx.vehicle(); return v && v.ready && !ctx.session.replay ? v : null; };
    const view = () => ({ ok: true, open: !!t, linked: !!(t && t.isOpen), rx: t ? t.rx : 0, bad, mode, sent, opts, fix: fix ? { ...fix, age: Date.now() - fix.t } : null, error: t ? t.error || '' : '' });
    const setFix = (f) => { if (!f.fix || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) { if (fix) fix.fix = 0; return; } fix = { ...f, t: Date.now(), course: track && Date.now() - track.t < 3000 ? track.course : null, speed: track && Date.now() - track.t < 3000 ? track.speed : null }; };
    const line = (l) => { const p = parseLine(l); if (!p) return; if (!p.ok) { bad++; return; } if (p.type === 'GGA') setFix({ lat: p.lat, lon: p.lon, alt: p.alt, sats: p.sats, hdop: p.hdop, fix: p.fix }); else if (p.type === 'RMC' && p.valid) track = { t: Date.now(), course: p.course, speed: p.speed }; };
    function tick() {
      const v = veh(); if (!v || !fix || !fix.fix || Date.now() - fix.t > 3000) return;
      if (mode === 'follow') {
        if (v.mode !== 'GUIDED') return;
        // İsteğe bağlı kaydırma: gidiş yönüne (bilinmiyorsa kuzeye) göre
        const p = opts.dist ? newpos(fix, (Number.isFinite(fix.course) ? fix.course : 0) + opts.angle, opts.dist) : fix;
        const m = guidedMessage(v, { lat: p.lat, lon: p.lon, alt: opts.alt }); if (m && v.send(...m).ok) sent++;
      } else if (mode === 'base' && opts.rally && Date.now() - rally > 5000) { // toplanma noktası 0 = üs + varsayılan yükseklik
        rally = Date.now(); const ground = (fix.alt || 0) - (v.telemetry.homeAlt || 0);
        const go = () => { if (v.send('RALLY_POINT', { idx: 0, count: 1, lat: Math.round(fix.lat * 1e7), lng: Math.round(fix.lon * 1e7), alt: Math.round(ground + opts.alt), break_alt: 0, land_dir: 0, flags: 0 }).ok) sent++; };
        const p = v.params.get('RALLY_TOTAL'); if (!p) return; if (p.value === 1) go(); else v.setParam('RALLY_TOTAL', 1).then((r) => { if (r.ok) go(); });
      }
    }
    const stop = () => { clearInterval(timer); timer = null; mode = 'idle'; };
    const close = () => { stop(); clearInterval(push); push = null; if (t) t.close(); t = null; fix = null; };
    return {
      methods: {
        state: view,
        async open(cfg) {
          const bad0 = check(cfg); if (bad0) return { ok: false, error: bad0 }; close(); bad = 0; const x = createTransport(cfg); try { await x.open(); } catch (e) { x.close(); return { ok: false, error: e.code, detail: e.message }; }
          t = x; const lr = new LineReader(line); const ubx = new UbxReader((f) => { if (f.type === 'NAV-PVT') { track = { t: Date.now(), course: f.course, speed: f.speed }; setFix({ lat: f.lat, lon: f.lon, alt: f.alt, sats: f.sats, hdop: f.pdop, fix: f.fix >= 2 ? 1 : 0 }); } }, (b) => lr.push(b));
          t.on('data', (b) => ubx.push(b)); push = setInterval(() => ctx.emit('state', view()), 500); ctx.save('tl-follow', cfg); return { ok: true };
        },
        close: () => { close(); ctx.emit('state', view()); },
        saved: () => ({ ok: true, cfg: ctx.load('tl-follow', null) }),
        async start(o) {
          const n = (x, a, b, d) => (Number.isFinite(Number(x)) ? Math.min(b, Math.max(a, Number(x))) : d);
          if (!t) return { ok: false, error: 'tl_no_gps' }; const v = veh(); if (o.mode === 'follow') { if (!v) return { ok: false, error: 'not_connected' }; if (!fix || !fix.fix) return { ok: false, error: 'tl_no_fix' }; }
          opts = { alt: n(o.alt, 0, 1000, 10), hz: n(o.hz, 0.1, 10, 2), dist: n(o.dist, 0, 500, 0), angle: n(o.angle, -360, 360, 0), rally: !!o.rally };
          if (o.mode === 'follow') { const d = Number.isFinite(v.telemetry.lat) ? distance(v.telemetry, fix) : 0; if (d > 2000) return { ok: false, error: 'tl_far', detail: `${Math.round(d)} m` }; if (v.mode !== 'GUIDED') { const r = await v.setMode('GUIDED'); if (!r.ok) return r; } }
          if (!t) return { ok: false, error: 'tl_no_gps' };
          stop(); mode = o.mode === 'base' ? 'base' : 'follow'; sent = 0; rally = 0; timer = setInterval(tick, 1000 / opts.hz); ctx.emit('state', view()); return { ok: true };
        },
        stop: () => { stop(); ctx.emit('state', view()); },
        position: () => (fix && fix.fix && Date.now() - fix.t < 5000 ? { ok: true, lat: fix.lat, lon: fix.lon, alt: fix.alt } : { ok: false, error: 'tl_no_fix' }),
      },
      dispose: close,
    };
  },
};
