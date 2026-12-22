'use strict';

// NMEA / u-blox okuyucu: seri ya da ağdan gelen GPS verisini çözer
const { createTransport, check } = require('../tl/transport');
const { LineReader, parseLine, sentence } = require('../tl/nmea');
const { UbxReader } = require('../tl/ubx');

module.exports = {
  name: 'tlread',
  create(ctx) {
    let t = null; let timer = null; let lines = []; let sum = new Map(); let pos = {}; let sats = new Map(); let bad = 0; let file = [];
    const add = (type, text, ok) => { const s = sum.get(type) || { n: 0, bad: 0 }; s.n++; if (!ok) { s.bad++; bad++; } s.t = Date.now(); sum.set(type, s); lines.push([text, ok]); if (lines.length > 400) lines.splice(0, 200); };
    const line = (l) => { file.push(l); if (file.length > 200000) file.shift(); const p = parseLine(l); if (!p) return; add(p.talker + p.type, l, p.ok); if (!p.ok) return; for (const k of ['lat', 'lon', 'alt', 'geoid', 'sats', 'hdop', 'vdop', 'pdop', 'fix', 'speed', 'course', 'heading', 'time', 'date', 'inView']) if (p[k] !== undefined && p[k] !== '' && !Number.isNaN(p[k])) pos[k] = p[k]; if (p.sv) for (const s of p.sv) sats.set(`${p.talker}${s.prn}`, { id: `${p.talker} ${s.prn}`, snr: s.snr, el: s.el, az: s.az, t: Date.now() }); };
    const frame = (f) => { const { type, len, sv, ...r } = f; add(type, `${type} (${len}) ${Object.entries(r).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(' ') : typeof v === 'number' ? Number(v.toFixed(7)) : v}`).join(' ')}`, true); for (const k of ['lat', 'lon', 'alt', 'sats', 'hdop', 'vdop', 'pdop', 'fix', 'speed', 'course', 'hAcc', 'vAcc', 'utc']) if (r[k] !== undefined) pos[k] = r[k]; if (r.altEllipsoid !== undefined && r.alt !== undefined) pos.geoid = r.altEllipsoid - r.alt; if (sv) for (const s of sv) sats.set(`u${s.gnss}-${s.prn}`, { id: `${['GPS', 'SBAS', 'GAL', 'BDS', 'IMES', 'QZSS', 'GLO', 'NavIC'][s.gnss] || s.gnss} ${s.prn}`, snr: s.snr, el: s.el, az: s.az, used: s.used, t: Date.now() }); };
    const push = () => { const now = Date.now(); for (const [k, s] of sats) if (now - s.t > 10000) sats.delete(k); ctx.emit('data', { open: !!(t && t.isOpen), rx: t ? t.rx : 0, bad, lines: lines.splice(0), sum: [...sum].map(([k, s]) => [k, s.n, s.bad, now - s.t]), pos, sats: [...sats.values()] }); };
    const close = () => { clearInterval(timer); timer = null; if (t) t.close(); t = null; };
    return {
      methods: {
        async open(cfg) { const b = check(cfg); if (b) return { ok: false, error: b }; close(); lines = []; sum = new Map(); pos = {}; sats = new Map(); bad = 0; file = []; const x = createTransport(cfg); try { await x.open(); } catch (e) { x.close(); return { ok: false, error: e.code, detail: e.message }; } t = x; const lr = new LineReader(line); const u = new UbxReader(frame, (d) => lr.push(d)); t.on('data', (d) => u.push(d)); timer = setInterval(push, 250); ctx.save('tl-read', cfg); return { ok: true }; },
        close: () => { close(); push(); },
        state: () => ({ ok: true, open: !!t, cfg: ctx.load('tl-read', null) }),
        send(text) { if (!t) return { ok: false, error: 'tl_no_port' }; const b = String(text || '').trim().replace(/^\$/, '').replace(/\*.*$/, ''); if (!b) return { ok: false, error: 'invalid' }; return t.write(sentence(b)) ? { ok: true } : { ok: false, error: 'connect_failed' }; },
        text: () => ({ ok: true, text: file.join('\r\n') }),
      },
      dispose: close,
    };
  },
};
