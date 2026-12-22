'use strict';

// Aracın seri kapısına ağ üzerinden erişim (Comms/MAVLinkSerialPort): SERIAL_CONTROL ↔ TCP
const { createTransport } = require('../tl/transport');

const FLAG = { REPLY: 1, RESPOND: 2, EXCLUSIVE: 4, BLOCKING: 8, MULTI: 16 };
module.exports = {
  name: 'tlserial',
  create(ctx) {
    let t = null; let cfg = null; let timer = null; let push = null; let rx = 0; let tx = 0; let queue = Buffer.alloc(0); let seen = 0; let log = [];
    const veh = () => { const v = ctx.vehicle(); return v && v.ready && !ctx.session.replay ? v : null; };
    const ctl = (data, flags, baud = 0) => { const v = veh(); if (!v) return false; const d = [...data]; while (d.length < 70) d.push(0); return v.send('SERIAL_CONTROL', { device: cfg.device, flags, timeout: 10, baudrate: baud, count: data.length, data: d }).ok; };
    const onMsg = (m) => { if (!t || m.name !== 'SERIAL_CONTROL' || !(m.fields.flags & FLAG.REPLY) || m.fields.device !== cfg.device) return; seen = Date.now(); const b = Buffer.from(m.fields.data.slice(0, m.fields.count)); if (!b.length) return; rx += b.length; t.write(b); note('rx', b); };
    const note = (dir, b) => { log.push([dir, b.toString('latin1')]); if (log.length > 200) log.shift(); };
    ctx.session.on('message', onMsg);
    const view = () => ({ ok: true, on: !!t, cfg, port: t ? t.port : 0, clients: t ? t.count : 0, rx, tx, replying: Date.now() - seen < 3000, log: log.splice(0) });
    const close = () => { clearInterval(timer); clearInterval(push); timer = null; push = null; if (t) { ctl([], 0, 0); t.close(); } t = null; };
    return {
      methods: {
        state: view,
        async start(c) { if (!veh()) return { ok: false, error: 'not_connected' }; close(); cfg = { device: Math.max(0, Math.min(255, Number(c.device) || 0)), baud: Math.max(0, Number(c.baud) || 0), port: Number(c.port), lan: !!c.lan }; const x = createTransport({ type: 'tcpserver', port: cfg.port, lan: cfg.lan }); try { await x.open(); } catch (e) { x.close(); return { ok: false, error: e.code, detail: e.message }; } t = x; rx = 0; tx = 0; queue = Buffer.alloc(0); log = [];
          t.on('data', (b) => { if (queue.length < 65536) queue = Buffer.concat([queue, b]); }); ctl([], FLAG.RESPOND | FLAG.EXCLUSIVE, cfg.baud);
          timer = setInterval(() => { const n = queue.subarray(0, 70); queue = queue.subarray(n.length); if (n.length) { tx += n.length; note('tx', n); } ctl(n, FLAG.RESPOND | FLAG.EXCLUSIVE | FLAG.MULTI); }, 50); push = setInterval(() => ctx.emit('state', view()), 400); return { ok: true, port: t.port }; },
        type(text) { if (!t) return { ok: false, error: 'tl_not_running' }; queue = Buffer.concat([queue, Buffer.from(String(text), 'latin1')]); return { ok: true }; },
        stop: () => { close(); ctx.emit('state', view()); },
      },
      dispose() { close(); ctx.session.off('message', onMsg); },
    };
  },
};
