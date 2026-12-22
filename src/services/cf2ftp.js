'use strict';

// MAVFTP hizmeti: aracın dosya sistemi (SD kart, @PARAM, @SYS, @ROMFS). Protokol: src/cf2/mavftp.js
// Başka hizmetler:  const ftp = ctx.service('cf2ftp'); const r = await ftp.read('/APM/LOGS/00000001.BIN');
//   list(path) → { ok, entries: [{ name, dir, size, mtime }] }   read(path) → { ok, data: Buffer }   write(path, data) → { ok, size, crc }
//   remove, mkdir, rmdir(path, { recursive }), rename(a, b), crc(path) → { ok, crc }, cancel()
//   onProgress(fn) → kaldırma işlevi     (yalnız ana süreçten; pencereler 'progress' olayını dinler)
// Pencereye olaylar: 'progress' { op, path, received, total }
// Sayfalar için ek: download(path | [path…]) (dosya/klasör seçtirip kaydeder), upload(klasör) (dosya seçtirir), text(path)

const fs = require('fs');
const path = require('path');
const { MavFtp, crc32 } = require('../cf2/mavftp');

const join = (dir, name) => (dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`);
// Araçtan gelen ad diske yazılırken güvenli dosya adına çevrilir
const safeName = (n) => String(n || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'dosya';

exports.create = (ctx) => {
  let ftp = null;
  const listeners = new Set();
  const explain = (r) => {
    if (r && r.ok === false && /^ftp_/.test(r.error || '')) return { ...r, detail: ctx.t(`cf2.err.${r.error}`) };
    return r;
  };
  const progress = (p) => { ctx.emit('progress', p); for (const fn of listeners) { try { fn(p); } catch { /* dinleyicinin sorunu */ } } };

  ctx.onVehicle((v) => {
    if (ftp) ftp.cancel('disconnected');
    const serial = v.linkCfg ? v.linkCfg.type === 'serial' : false;
    const mine = new MavFtp({ chunk: serial ? 110 : 239, send: (payload) => { const r = v.send('FILE_TRANSFER_PROTOCOL', { target_network: 0, payload }); return !!(r && r.ok); } });
    mine.on('progress', progress);
    ftp = mine;
  });
  ctx.session.on('message', (m) => {
    const v = ctx.vehicle();
    if (m.name === 'FILE_TRANSFER_PROTOCOL' && ftp && v && m.sysid === v.sysid && (v.compid === null || m.compid === v.compid)) ftp.onPayload(m.fields.payload);
  });

  const run = (fn) => async (...a) => {
    const v = ctx.vehicle();
    if (!ftp || !v || !v.ready || ctx.session.replay) return { ok: false, error: 'not_connected' };
    return explain(await fn(...a));
  };

  const m = {
    list: run((p) => ftp.list(p)),
    read: run((p, o) => ftp.read(p, o || {})),
    write: run((p, data, o) => ftp.write(p, data, o || {})),
    writeAt: run((p, data, offset) => ftp.writeAt(p, data, offset)),
    remove: run((p) => ftp.remove(p)),
    mkdir: run((p) => ftp.mkdir(p)),
    rmdir: run((p, o) => ftp.rmdir(p, o || {})),
    rename: run((a, b) => ftp.rename(a, b)),
    crc: run((p) => ftp.crc(p)),
    cancel: () => (ftp ? ftp.cancel() : { ok: true }),
    status: () => ({ ok: true, busy: !!(ftp && ftp.busy) }),

    text: run(async (p, max = 2 * 1048576) => { const r = await ftp.read(p); return r.ok ? { ok: true, size: r.data.length, text: r.data.subarray(0, max).toString('utf8'), binary: r.data.subarray(0, 4000).includes(0) } : r; }),

    // Bir ya da birkaç dosyayı bilgisayara indir
    download: run(async (paths) => {
      const list = [].concat(paths);
      let dir = null; let file = null;
      if (list.length === 1) { file = await ctx.saveFile({ defaultPath: path.join(ctx.dirs.logs(), safeName(list[0].split('/').pop())) }); if (!file) return { ok: false, error: 'cancelled' }; } else { dir = await ctx.openFile({ directory: true, defaultPath: ctx.dirs.logs() }); if (!dir) return { ok: false, error: 'cancelled' }; }
      let bytes = 0;
      for (const p of list) {
        const r = await ftp.read(p);
        if (!r.ok) return { ...r, path: p };
        await fs.promises.writeFile(file || path.join(dir, safeName(p.split('/').pop())), r.data);
        bytes += r.data.length;
      }
      return { ok: true, path: file || dir, count: list.length, bytes };
    }),

    // Seçilen dosyaları araçtaki klasöre yükle (files verilirse seçim sorulmaz: sürükle-bırak [{ name, data }])
    upload: run(async (dir, files, filters) => {
      let list = files;
      if (!list) { const sel = await ctx.openFile({ multi: true, filters }); if (!sel) return { ok: false, error: 'cancelled' }; list = []; for (const f of sel) list.push({ name: path.basename(f), data: await fs.promises.readFile(f) }); }
      const done = [];
      for (const f of list) { const r = await ftp.write(join(dir, f.name.replace(/[/\\]/g, '_')), Buffer.from(f.data)); if (!r.ok) return { ...r, path: f.name, done }; done.push({ name: f.name, size: r.size, crc: r.crc, verified: r.verified }); }
      return { ok: true, count: done.length, done };
    }),
  };
  return { methods: m, ...m, onProgress: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, crc32 };
};
