'use strict';

// Çıkışlar: MAVLink aynası (SerialOutputPass), NMEA (SerialOutputNMEA), CoT (SerialOutputCoT), MD (SerialOutputMD), SerialSupportProxy.
// Satırlar bağlantı başına saklanır; "kendiliğinden başlat" işaretliler pencere açılınca çalışır.
const os = require('os');
const { createTransport, check } = require('../tl/transport');
const { MavParser } = require('../mav/mavlink');
const nmea = require('../tl/nmea');
const cot = require('../tl/cot');
const md = require('../tl/md');
const { undulation } = require('../tl/geo');

const KINDS = ['mirror', 'nmea', 'cot', 'md', 'ssp'];
module.exports = {
  name: 'tlout',
  create(ctx) {
    const key = `tl-out-${ctx.connId}`; const run = new Map(); let nextId = 1; let auto = false;
    const num = (v, a, b, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(b, Math.max(a, Number(v))) : d);
    const clean = (r) => {
      const t = r.to || {}; const kind = KINDS.includes(r.kind) ? r.kind : 'mirror';
      const to = kind === 'ssp' ? { type: t.type === 'tcp' ? 'tcp' : 'udp', host: String(t.host || 'support.ardupilot.org'), port: num(t.port, 1, 65535, 1) } : { type: String(t.type || 'udp'), host: String(t.host || '127.0.0.1').trim(), port: num(t.port, 0, 65535, 14550), path: String(t.path || ''), baud: num(t.baud, 300, 4000000, 57600), lan: !!t.lan, iface: String(t.iface || '') };
      return { id: String(r.id || ''), kind, to, auto: !!r.auto, write: kind === 'ssp' ? true : !!r.write, hz: num(r.hz, 0.1, 50, 5), types: (r.types || nmea.DEFAULT_TYPES).filter((x) => nmea.TYPES.includes(x)),
        cot: { interval: num((r.cot || {}).interval, 1, 600, 10), uid: String((r.cot || {}).uid || ''), type: String((r.cot || {}).type || cot.DEFAULT_TYPE), callsign: String((r.cot || {}).callsign || ''), endpoint: String((r.cot || {}).endpoint || ''), vmf: String((r.cot || {}).vmf || ''), takv: !!(r.cot || {}).takv, indent: !!(r.cot || {}).indent } };
    };
    let rows = (ctx.load(key, []) || []).map(clean); for (const r of rows) nextId = Math.max(nextId, Number(r.id) + 1 || 1);
    const persist = () => ctx.save(key, rows);
    const view = () => rows.map((r) => { const x = run.get(r.id); return { ...r, on: !!x, open: !!(x && x.t.isOpen), peers: x ? x.t.count : 0, tx: x ? x.t.tx : 0, rx: x ? x.t.rx : 0, dropped: x ? x.t.dropped : 0, error: x ? x.t.error || '' : '', bound: x ? x.t.port : 0 }; });
    const push = () => ctx.emit('rows', view());
    const tick = setInterval(() => { if (run.size) push(); }, 1000);

    // Son bilinen hız yönü, pusula ve GPS doğruluğu (telemetride olmayan alanlar)
    const extra = new Map();
    const onMsg = (m) => { if (!run.size) return; const f = m.fields; const e = extra.get(m.sysid) || {}; if (m.name === 'GPS_RAW_INT') { e.cog = f.cog === 65535 ? undefined : f.cog / 100; e.hAcc = f.h_acc / 1000; e.vAcc = f.v_acc / 1000; } else if (m.name === 'RAW_IMU') { e.mag = { x: f.xmag, y: f.ymag, z: f.zmag }; } else if (m.name === 'SCALED_PRESSURE') e.temp = f.temperature / 100; else return; extra.set(m.sysid, e); };
    ctx.session.on('message', onMsg);

    function mirror(row, t) {
      const parsers = new WeakMap(); let v0 = null;
      const fwd = (m) => { if (m.raw) t.write(m.raw); };
      const off = ctx.onVehicle((v) => { if (v0) v0.off('message', fwd); v0 = v; v.on('message', fwd); });
      // Gelen baytlar çerçeve çerçeve aktarılır; kendi gönderimlerimizle iç içe girip bozulmaz
      t.on('data', (b, _reply, who) => {
        const cur = rows.find((r) => r.id === row.id); const v = ctx.vehicle(); if (!cur || !cur.write || !v || ctx.session.replay) return;
        let p = parsers.get(who); if (!p) { p = new MavParser(); parsers.set(who, p); } // istemci başına ayrı çözücü
        for (const m of p.push(b)) v.writeRaw(m.raw);
      });
      return () => { off(); if (v0) v0.off('message', fwd); };
    }
    const live = () => { const v = ctx.vehicle(); return v && v.linked && Number.isFinite(v.telemetry.lat) ? v : null; };
    function timer(fn, ms) { const h = setInterval(() => { try { fn(); } catch (e) { console.error('[tlout]', e.message); } }, ms); return () => clearInterval(h); }
    function nmeaOut(row, t) { let n = 0; return timer(() => { const v = live(); if (!v) return; const tm = v.telemetry; const e = extra.get(v.sysid) || {}; t.write(nmea.generate(tm, { types: row.types, course: e.cog, geoid: undulation(tm.lat, tm.lon), home: n % 20 === 0 }).join('')); n++; }, 1000 / row.hz); }
    function mdOut(row, t) { let n = 0; return timer(() => { const v = live(); if (!v) return; const e = extra.get(v.sysid) || {}; t.write(md.lines(v.telemetry, { counter: n++, course: e.cog, mag: e.mag, temp: e.temp }).join('')); }, 100); }
    function cotOut(row, t) {
      const sent = new Map(); const c = row.cot;
      const opts = (p, more) => ({ uid: p.self && c.uid ? c.uid : c.uid ? `${c.uid}-${p.sysid}` : '', type: c.type, callsign: p.self ? c.callsign : c.callsign ? `${c.callsign}-${p.sysid}` : '', endpoint: c.endpoint, vmf: c.vmf, takv: c.takv, indent: c.indent, interval: c.interval, ...more });
      const go = () => {
        if (ctx.session.replay) return; const v = ctx.vehicle(); const now = Date.now(); const seen = new Set();
        if (v && v.linked) for (const p of v.peerList()) {
          const self = p.sysid === v.sysid; const tm = v.telemetry; const lat = self ? tm.lat : p.lat; const lon = self ? tm.lon : p.lon;
          if (p.autopilot === 8 || !Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon) || now - p.lastSeen > 10000) continue; // 8: MAV_AUTOPILOT_INVALID (uçuş denetleyicisi değil)
          const e = extra.get(p.sysid) || {}; const sp = self ? tm.groundspeed : Math.hypot(p.vx || 0, p.vy || 0);
          const d = { self, sysid: p.sysid, lat, lon, altMsl: self ? tm.altMsl : p.altMsl, speed: sp, course: e.cog ?? (self ? tm.heading : p.heading) ?? 0, hAcc: e.hAcc, vAcc: e.vAcc };
          seen.add(p.sysid); sent.set(p.sysid, { d, ended: 0 }); t.write(cot.event(d, opts(d)));
        }
        // Biten iz iki kez "süresi geçmiş" olarak yollanır ki TAK ekranından kalksın
        for (const [id, s] of sent) if (!seen.has(id)) { t.write(cot.event(s.d, opts(s.d, { ended: true }))); if (++s.ended >= 2) sent.delete(id); }
      };
      go(); const off = timer(go, c.interval * 1000);
      return () => { off(); const last = [...sent.values()].map((s) => cot.event(s.d, opts(s.d, { ended: true }))); for (const x of last) t.write(x); if (last.length) { setTimeout(() => { for (const x of last) t.write(x); }, 400); return 600; } return 0; };
    }
    async function start(id) {
      const row = rows.find((r) => r.id === id); if (!row) return { ok: false, error: 'not_found' }; if (run.has(id)) return { ok: true };
      const t = createTransport(row.to); const x = { t, stop: () => {} }; run.set(id, x);
      try { await t.open(); } catch (e) { run.delete(id); t.close(); push(); return { ok: false, error: e.code, detail: e.message }; }
      if (run.get(id) !== x) { t.close(); return { ok: true }; }
      t.on('status', push);
      x.stop = { mirror, ssp: mirror, nmea: nmeaOut, md: mdOut, cot: cotOut }[row.kind](row, t); push(); return { ok: true };
    }
    function stop(id, now = false) { const x = run.get(id); if (!x) return; run.delete(id); const d = x.stop() || 0; if (d && !now) setTimeout(() => x.t.close(), d); else x.t.close(); if (!now) push(); }
    return {
      methods: {
        list: () => ({ ok: true, rows: view(), ifaces: Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address) }),
        async save(r) { const c = clean(r); const bad = check(c.to); if (bad) return { ok: false, error: bad }; const i = rows.findIndex((x) => x.id === c.id); const was = run.has(c.id); if (i >= 0) { const old = rows[i]; rows[i] = c; if (was && JSON.stringify({ ...old, auto: 0, write: 0 }) !== JSON.stringify({ ...c, auto: 0, write: 0 })) { stop(c.id); persist(); const s = await start(c.id); return { ...s, id: c.id }; } } else { c.id = String(nextId++); rows.push(c); } persist(); push(); return { ok: true, id: c.id }; },
        remove(id) { stop(id); rows = rows.filter((r) => r.id !== id); persist(); push(); },
        start: (id) => start(id), stop: (id) => { stop(id); },
        // Pencere açılınca bir kez çağrılır
        async autostart() { if (auto) return { ok: true }; auto = true; const bad = []; for (const r of rows.filter((x) => x.auto)) { const s = await start(r.id); if (!s.ok) bad.push({ id: r.id, kind: r.kind, error: s.error }); } return { ok: true, failed: bad, running: run.size }; },
      },
      dispose() { clearInterval(tick); ctx.session.off('message', onMsg); for (const id of [...run.keys()]) stop(id, true); },
    };
  },
};
