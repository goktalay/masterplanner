'use strict';

// MAVLink tanımları, ham ileti gönderme, çözücü ve hesap araçları (MAVLinkInspector, temp.cs küçük araçları)
const mav = require('../mav/mavlink');
const { definitions, parseBytes, frames, devids, plain } = require('../tl/decode');
const geo = require('../tl/geo');
const nmea = require('../tl/nmea');

module.exports = {
  name: 'tldefs',
  create(ctx) {
    const inspect = { on: false, map: new Map(), tx: false, timer: null, off: null };
    // İleti sayaçları burada tutulur: pencereye her ileti değil, saniyede üç özet gider
    const add = (m, dir) => {
      const k = `${dir}${m.sysid}/${m.compid}/${m.msgid}`; let e = inspect.map.get(k);
      if (!e) { if (inspect.map.size > 3000) return; e = { k, tx: dir === 't', sysid: m.sysid, compid: m.compid, msgid: m.msgid, name: m.name || '', n: 0, bytes: 0, times: [], first: Date.now(), fields: null }; inspect.map.set(k, e); }
      const t = Date.now(); e.n++; e.bytes += m.raw.length; e.t = t; e.fields = m.fields; e.dirty = true; e.times.push([t, m.raw.length]); if (e.times.length > 2000) e.times.splice(0, 500);
      if (e.watch && m.fields) e.watch(m);
    };
    const parser = new mav.MavParser();
    const onMsg = (m) => add(m, 'r'); const onTx = (b) => { if (inspect.tx) for (const m of parser.push(b)) add(m, 't'); };
    const bind = (v) => { v.on('message', onMsg); v.on('tx', onTx); };
    let watch = new Map(); let points = [];
    const veh = () => { const v = ctx.vehicle(); if (!v || !v.ready) throw Object.assign(new Error('not connected'), { code: 'not_connected' }); if (ctx.session.replay) throw Object.assign(new Error('replay'), { code: 'not_connected' }); return v; };
    const stop = () => { clearInterval(inspect.timer); if (inspect.off) inspect.off(); const v = ctx.vehicle(); if (v) { v.off('message', onMsg); v.off('tx', onTx); } inspect.off = null; inspect.on = false; inspect.map.clear(); watch = new Map(); points = []; };
    return {
      methods: {
        definitions: () => definitions(),
        inspectStart({ tx = false } = {}) {
          inspect.tx = !!tx; if (inspect.on) return { ok: true }; inspect.on = true; inspect.off = ctx.onVehicle(bind);
          inspect.timer = setInterval(() => {
            const now = Date.now(); const list = [];
            for (const e of inspect.map.values()) {
              const win = 5000; while (e.times.length && e.times[0][0] < now - win) e.times.shift();
              const span = Math.max(1000, Math.min(win, now - e.first)) / 1000; const hz = e.times.length / span; const bps = e.times.reduce((a, x) => a + x[1], 0) / span;
              list.push([e.k, e.tx ? 1 : 0, e.sysid, e.compid, e.msgid, e.name, hz, bps, e.n, e.t, e.dirty && e.fields ? plain(e.fields) : null]); e.dirty = false;
            }
            ctx.emit('inspect', { list, points }); points = [];
          }, 333);
        },
        inspectStop: () => stop(),
        inspectClear: () => { inspect.map.clear(); },
        // Grafiğe eklenen alanlar: her örnek kaçırılmadan iletilir. keys: ["r1/1/30|roll|"]
        graph(keys) { for (const e of inspect.map.values()) e.watch = null; watch = new Map(); for (const k of keys) { const [m, f, i] = k.split('|'); if (!watch.has(m)) watch.set(m, []); watch.get(m).push([k, f, i === '' || i === undefined ? null : Number(i)]); } for (const [m, l] of watch) { const e = inspect.map.get(m); if (e) e.watch = (msg) => { for (const [k, f, i] of l) { const v = i === null ? msg.fields[f] : (msg.fields[f] || [])[i]; if (Number.isFinite(Number(v)) && points.length < 5000) points.push([k, Date.now(), Number(v)]); } }; } },
        // Ham ileti. fields sayı/metin/dizi; targets verilmezse seçili araç
        send(name, fields) {
          const d = mav.MESSAGES[name]; if (!d) return { ok: false, error: 'unknown_message' };
          const o = {}; for (const f of d.fields) { const v = (fields || {})[f.name]; if (v === undefined || v === '') continue; if (f.length && f.type !== 'c') { const a = Array.isArray(v) ? v : String(v).split(/[\s,;]+/).filter(Boolean); if (a.length > f.length || a.some((x) => !Number.isFinite(Number(x)))) return { ok: false, error: 'invalid', detail: f.name }; o[f.name] = a.map(Number); } else if (f.type === 'c') o[f.name] = String(v); else { const x = /^nan$/i.test(String(v).trim()) ? NaN : Number(v); if (Number.isNaN(x) && !/^nan$/i.test(String(v).trim())) return { ok: false, error: 'invalid', detail: f.name }; o[f.name] = f.type === 'u64' || f.type === 'i64' ? BigInt(Math.round(x || 0)) : x; } }
          return veh().send(name, o);
        },
        // Başka sistem kimliğine komut: yanıt o sistemin COMMAND_ACK iletisinden beklenir
        async command({ id, params = [], int = false, frame = 3, sysid, compid }) {
          const v = veh(); const p = Array.from({ length: 7 }, (_, i) => { const x = params[i]; return x === '' || x === null || x === undefined ? 0 : /^nan$/i.test(String(x)) ? NaN : Number(x); });
          if (p.some((x, i) => Number.isNaN(x) && !/^nan$/i.test(String(params[i])))) return { ok: false, error: 'invalid' };
          const s = Number(sysid) || v.sysid; const c = compid === '' || compid === undefined || compid === null ? v.compid : Number(compid);
          if (s === v.sysid && c === v.compid) return v.command(Number(id), p, int ? { int: { frame: Number(frame) } } : {});
          const wait = new Promise((res) => { const h = setTimeout(() => { v.off('message', on); res({ ok: false, error: 'timeout' }); }, 3000); function on(m) { if (m.name === 'COMMAND_ACK' && m.sysid === s && m.fields.command === Number(id) && m.fields.result !== 5) { clearTimeout(h); v.off('message', on); const r = m.fields.result; res({ ok: r === 0, error: r === 0 ? undefined : 'rejected', result: r, resultName: mav.enumName('MAV_RESULT', r) }); } } v.on('message', on); });
          const loc = [1, 4, 7, 8, 9, 12, 13].includes(Number(frame)) ? 1e4 : 1e7; const base = { target_system: s, target_component: c, command: Number(id), param1: p[0], param2: p[1], param3: p[2], param4: p[3] };
          const r = int ? v.send('COMMAND_INT', { ...base, frame: Number(frame), current: 0, autocontinue: 0, x: Math.round((p[4] || 0) * loc), y: Math.round((p[5] || 0) * loc), z: p[6] }) : v.send('COMMAND_LONG', { ...base, confirmation: 0, param5: p[4], param6: p[5], param7: p[6] });
          return r.ok ? wait : r;
        },
        decode(text) { const b = parseBytes(text); if (!b) return { ok: false, error: 'tl_bytes' }; return { ok: true, bytes: b.length, frames: frames(b) }; },
        encode(name, fields, o = {}) { const b = mav.encode(name, fields || {}, { sysid: 255, compid: 190, version: 2, ...o }); return { ok: true, hex: b.toString('hex') }; },
        devids: (text) => ({ ok: true, list: devids(text) }),
        nmea(text) { return { ok: true, list: String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 200).map((l) => { const body = l.replace(/^\$/, '').replace(/\*.*$/, ''); return { line: l, sum: nmea.checksum(body), full: nmea.sentence(body).trim(), parsed: nmea.parseLine(l) }; }) }; },
        coords(text) { const p = typeof text === 'object' && text ? text : geo.parse(text); if (!p) return { ok: false, error: 'tl_coords' }; const u = geo.toUtm(p.lat, p.lon); const e = geo.ecef(p.lat, p.lon, 0); return { ok: true, lat: p.lat, lon: p.lon, dm: `${geo.toDm(p.lat, 'N', 'S')}  ${geo.toDm(p.lon, 'E', 'W')}`, dms: `${geo.toDms(p.lat, 'N', 'S')}  ${geo.toDms(p.lon, 'E', 'W')}`, utm: u ? `${u.zone}${u.band} ${u.east.toFixed(2)} ${u.north.toFixed(2)}` : '', mgrs: geo.toMgrs(p.lat, p.lon) || '', ecef: `${e.x.toFixed(2)} ${e.y.toFixed(2)} ${e.z.toFixed(2)}`, geoid: geo.undulation(p.lat, p.lon) }; },
        measure(a, b) { const p = geo.parse(a); const q = geo.parse(b); if (!p || !q) return { ok: false, error: 'tl_coords' }; return { ok: true, dist: geo.distance(p, q), bearing: geo.bearing(p, q), back: geo.bearing(q, p) }; },
      },
      dispose: stop,
    };
  },
};
