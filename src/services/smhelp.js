'use strict';

// Yardım hizmeti: tanılama raporu için bilgisayar ve oturum bilgisi. Kişisel bilgi (kullanıcı adı, bilgisayar adı, yol, konum, seri no) verilmez.

const os = require('os');

module.exports = {
  name: 'smhelp',
  create(ctx) {
    return { methods: {
      info() {
        const s = ctx.session; const v = s.vehicle ? s.vehicle.snapshot() : null;
        return { ok: true, os: `${os.type()} ${os.release()} ${os.arch()}`, platform: process.platform, cpu: (os.cpus()[0] || {}).model || '', cores: os.cpus().length, memory: Math.round(os.totalmem() / 1073741824), node: process.versions.node, lang: ctx.lang(),
          link: s.conn.type, baud: s.conn.type === 'serial' ? s.conn.baud : null, status: s.status, error: s.error,
          vehicle: v ? { firmware: v.firmware, type: v.vehicle, version: v.version, sysid: v.sysid, frame: v.frame, params: v.params, stats: v.stats } : null };
      },
    } };
  },
};
