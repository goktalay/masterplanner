'use strict';

// HTTP sunucusu (Utilities/httpserver.cs): Google Earth KML'leri, JSON durum, WebSocket (JSON ve ham MAVLink).
// Yalnız GET okumaları açıktır; araca yazan uçlar (guided, websocket ham yazma) ayrıca izin ister ve başka sitelerden çağrılamaz.
const http = require('http');
const fs = require('fs');
const path = require('path');
const KML = require('../tl/kml');
const { upgrade } = require('../tl/ws');
const { csOf } = require('../tl/scriptapi');
const { plain } = require('../tl/decode');
const { MavParser } = require('../mav/mavlink');

const loop = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(h || ''));
module.exports = {
  name: 'tlhttp',
  create(ctx) {
    let srv = null; let port = 0; let hits = 0; const ws = new Set(); const socks = new Set(); const last = new Map(); let timer = null; let lastErr = '';
    let cfg = { port: 56781, lan: false, write: false, auto: false, ...(ctx.load('tl-http', {}) || {}) };
    const onMsg = (m) => { if (!srv) return; if (m.fields) { const e = last.get(m.name) || { index: 0 }; e.index++; e.fields = m.fields; e.t = Date.now(); last.set(m.name, e); } for (const w of ws) if (w.raw && w.c && m.raw) w.c.send(m.raw); }; ctx.session.on('message', onMsg);
    const wps = () => { const v = ctx.vehicle(); const t = v && v.telemetry; const m = v && v.mission; const home = (t && t.homeAlt) || 0; const out = []; if (t && Number.isFinite(t.homeLat)) out.push({ name: 'Home', lat: t.homeLat, lon: t.homeLon, alt: home }); ((m && m.items) || []).forEach((i, n) => { if (Number.isFinite(i.lat) && Number.isFinite(i.lon) && (i.lat || i.lon)) out.push({ name: `${n + 1} ${i.type}`, lat: i.lat, lon: i.lon, alt: (i.alt || 0) + (i.frame === 'amsl' ? 0 : home) }); }); return out; };
    const vehicles = () => ctx.sessions().map((s) => ({ s, v: s.session.vehicle })).filter((x) => x.v && Number.isFinite(x.v.telemetry.lat)).sort((a) => (a.s.id === ctx.connId ? -1 : 1)).map(({ s, v }) => ({ name: s.name || `#${v.sysid}`, ...v.telemetry }));
    const json = (res, o, code = 200) => { const b = JSON.stringify(o, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); };
    const kml = (res, s) => { res.writeHead(200, { 'Content-Type': 'application/vnd.google-earth.kml+xml', 'Cache-Control': 'no-store' }); res.end(s); };
    // DNS yeniden bağlama ve siteler arası istek koruması
    const local = (q) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(q.socket.remoteAddress); const same = (q) => { const o = q.headers.origin || q.headers.referer; if (!o) return true; try { return loop(new URL(o).host); } catch { return false; } };
    const mayWrite = (q) => cfg.write && local(q) && loop(q.headers.host) && same(q);
    async function guide(res, lat, lon, alt) { const v = ctx.vehicle(); if (![lat, lon, alt].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json(res, { ok: false, error: 'invalid' }, 400); if (!v || !v.ready || ctx.session.replay) return json(res, { ok: false, error: 'not_connected' }, 409); const r = await v.goto(lat, lon, alt); return json(res, { ok: !!r.ok, error: r.error }, r.ok ? 200 : 409); }
    async function handle(q, res) {
      hits++; const host = String(q.headers.host || ''); if (!cfg.lan && !loop(host)) { res.writeHead(403); res.end(); return; }
      const u = new URL(q.url, 'http://localhost'); const p = u.pathname; const base = `http://${/^[\w.:[\]-]+$/.test(host) ? host : `127.0.0.1:${port}`}`;
      if (p === '/guided' || p === '/guide') {
        if (!mayWrite(q)) return json(res, { ok: false, error: 'forbidden' }, 403);
        if (q.method === 'POST') { let b = ''; for await (const c of q) { b += c; if (b.length > 4096) return json(res, { ok: false }, 413); } let o = {}; try { o = JSON.parse(b); } catch { return json(res, { ok: false, error: 'invalid' }, 400); } return guide(res, Number(o.lat), Number(o.lon ?? o.lng), Number(o.alt)); }
        const g = (k) => (u.searchParams.get(k) === null ? NaN : Number(u.searchParams.get(k))); return guide(res, g('lat'), g('lng'), g('alt'));
      }
      if (q.method !== 'GET' && q.method !== 'HEAD') { res.writeHead(405); res.end(); return undefined; }
      if (p === '/network.kml') return kml(res, KML.network(base)); if (p === '/location.kml') return kml(res, KML.location(vehicles())); if (p === '/wps.kml') return kml(res, KML.waypoints(wps()));
      if (p === '/block_plane_0.dae') { res.writeHead(200, { 'Content-Type': 'model/vnd.collada+xml' }); fs.createReadStream(path.join(__dirname, '..', 'data', 'tl-plane.dae')).pipe(res); return undefined; }
      if (p === '/status.json') return json(res, csOf(ctx.vehicle())); if (p === '/wps.json') return json(res, wps());
      if (p === '/mavlink/' || p.startsWith('/mavlink/')) { const names = decodeURIComponent(p.slice(9)).split('+').filter(Boolean); const o = {}; for (const [n, e] of last) if (!names.length || names.includes(n)) o[n] = { msg: plain(e.fields), index: e.index, time_usec: e.t * 1000 }; const v = ctx.vehicle(); if (v && (!names.length || names.includes('META_LINKQUALITY'))) { const s = v.stats; const tot = s.rxMsgs; o.META_LINKQUALITY = { msg: { packets: tot, lost: s.lost, percent: tot + s.lost ? (100 * tot) / (tot + s.lost) : 0 }, index: 0, time_usec: Date.now() * 1000 }; } return json(res, o); }
      if (p === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(`<!doctype html><meta charset="utf-8"><title>Master Planner</title><style>body{font:15px system-ui;margin:32px;color-scheme:light dark}li{margin:6px 0}</style><h1>Master Planner</h1><ul>${['network.kml', 'location.kml', 'wps.kml', 'status.json', 'wps.json', 'mavlink/'].map((x) => `<li><a href="/${x}">/${x}</a></li>`).join('')}<li>ws /websocket/server</li><li>ws /websocket/raw</li></ul>`); return undefined; }
      res.writeHead(404); res.end(); return undefined;
    }
    function onUpgrade(q, sock) {
      const p = q.url.split('?')[0]; const raw = p === '/websocket/raw' || p === '/'; if ((!raw && p !== '/websocket/server') || ws.size >= 16 || !same(q) || (!cfg.lan && !loop(q.headers.host))) { sock.destroy(); return; }
      const me = { raw, c: null, p: new MavParser() }; me.c = upgrade(q, sock, (op, d) => { if (!raw || op !== 2 || !mayWrite(q) || ctx.session.replay) return; const v = ctx.vehicle(); if (v && v.ready) for (const m of me.p.push(d)) v.writeRaw(m.raw); }, () => ws.delete(me)); if (me.c) ws.add(me);
    }
    const view = () => ({ ok: true, on: !!srv, port, cfg, clients: ws.size, hits, error: lastErr });
    const stop = () => { clearInterval(timer); timer = null; for (const w of ws) if (w.c) w.c.close(); ws.clear(); if (srv) { srv.close(); for (const s of socks) s.destroy(); } srv = null; port = 0; last.clear(); };
    async function start() {
      if (srv) return { ok: true, port };
      const s = http.createServer((q, res) => { handle(q, res).catch(() => { try { res.writeHead(500); res.end(); } catch { /* yok */ } }); }); s.maxConnections = 64; s.headersTimeout = 10000; s.requestTimeout = 20000;
      s.on('connection', (k) => { socks.add(k); k.on('close', () => socks.delete(k)); }); s.on('upgrade', onUpgrade);
      try { await new Promise((ok, no) => { s.once('error', no); s.listen(cfg.port, cfg.lan ? '0.0.0.0' : '127.0.0.1', ok); }); } catch (e) { lastErr = e.code === 'EADDRINUSE' ? 'tl_port_used' : 'tl_port_denied'; return { ok: false, error: lastErr }; }
      lastErr = ''; srv = s; port = s.address().port; hits = 0; timer = setInterval(() => { let d = null; for (const w of ws) if (!w.raw && w.c) { d = d || JSON.stringify({ ...csOf(ctx.vehicle()), wps: wps() }); w.c.send(d); } }, 200); return { ok: true, port };
    }
    return {
      methods: {
        state: view,
        async set(c) { const p = Number(c.port ?? cfg.port); if (!Number.isInteger(p) || p < 0 || p > 65535) return { ok: false, error: 'tl_bad_port' }; const n = { port: p, lan: !!(c.lan ?? cfg.lan), write: !!(c.write ?? cfg.write), auto: !!(c.auto ?? cfg.auto) }; const re = srv && (n.port !== cfg.port || n.lan !== cfg.lan); cfg = n; ctx.save('tl-http', cfg); if (re) { stop(); const r = await start(); if (!r.ok) return r; } return view(); },
        start, stop: () => { stop(); },
        async open() { if (!srv) return { ok: false, error: 'tl_not_running' }; const f = path.join(ctx.dirs.temp(), 'masterplanner-live.kml'); await fs.promises.writeFile(f, KML.network(`http://127.0.0.1:${port}`)); const e = await ctx.shell.openPath(f); return e ? { ok: false, error: 'tl_no_app', detail: e } : { ok: true }; },
        async saveKml() { if (!srv) return { ok: false, error: 'tl_not_running' }; const f = await ctx.saveFile({ defaultPath: 'masterplanner-live.kml', filters: [{ name: 'KML', extensions: ['kml'] }], data: KML.network(`http://127.0.0.1:${port}`) }); return f ? { ok: true, file: f } : { ok: false, error: 'cancelled' }; },
        autostart: async () => (cfg.auto ? start() : { ok: true }),
      },
      dispose() { stop(); ctx.session.off('message', onMsg); },
    };
  },
};
