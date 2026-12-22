'use strict';
// Hizmetlerin ortak seri port yardımcıları: planner'ın kullandığı portu bulur, 'tcp://sunucu:port' ucunu da açar.
const { openSerial, openTcp, err } = require('./port');

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
/** Portu tutan planner bağlantıları. */
const holders = (ctx, path) => ctx.sessions().filter((s) => { const c = s.session.conn || {}; return c.type === 'serial' && same(c.serialPort, path) && s.session.wanted; });

function portMethods(ctx) {
  return {
    /** Port başka bir planner bağlantısında mı? */
    portUse: (path) => ({ ok: true, used: holders(ctx, path).map((s) => ({ id: s.id, name: s.name })) }),
    /** Portu tutan bağlantıları keser. */
    async portFree(path) { const list = holders(ctx, path); for (const s of list) await s.session.disconnect(); if (list.length) await new Promise((r) => setTimeout(r, 400)); return { ok: true, count: list.length }; },
  };
}
async function openPort(ctx, { path, baud }) {
  if (!path) throw err('hw_no_port');
  const tcp = /^tcp:\/\/([^:/]+|\[[^\]]+\]):(\d+)$/i.exec(path);
  if (tcp) return openTcp({ host: tcp[1], port: Number(tcp[2]) });
  if (holders(ctx, path).length) throw err('hw_port_planner');
  return openSerial({ path, baud: Number(baud) || 57600 });
}
module.exports = { openPort, portMethods, holders };
