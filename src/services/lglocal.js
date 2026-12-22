'use strict';

// Yerel kayıtlar: klasördeki kayıtların dizini. Özetler dosya boyu+zamanıyla önbelleklenir. Olay: 'item' { path, sum }
const fs = require('fs');
const path = require('path');
const { LogWorker } = require('../lg/client');
const paths = require('../lg/paths');

exports.create = (ctx) => {
  const w = new LogWorker(); let run = 0; const cache = ctx.load('lg-index', {}); let dirty = false; const VER = 1;
  const dirOf = () => { const d = ctx.load('lg-dir', null); return typeof d === 'string' && fs.existsSync(d) ? d : ctx.dirs.logs(); };
  const key = (f) => `${f.path}|${f.size}|${Math.round(f.mtime)}|${VER}`;
  const save = () => { if (!dirty) return; dirty = false; const k = Object.keys(cache); if (k.length > 4000) for (const x of k.slice(0, k.length - 4000)) delete cache[x]; ctx.save('lg-index', cache); };
  const guard = (p) => paths.check(p, dirOf());
  return {
    methods: {
      async list() {
        const dir = dirOf(); fs.mkdirSync(dir, { recursive: true }); const my = ++run; const files = await w.call('scan', { dir });
        const live = ctx.session && ctx.session.tlog && ctx.session.tlog.file; const out = files.map((f) => ({ ...f, sum: cache[key(f)] || null, live: !!live && f.path === live }));
        (async () => { for (const f of out) { if (my !== run) return; if (f.sum || f.live) continue; let sum; try { sum = f.size < 4096 ? { small: true } : await w.call('summarize', { path: f.path }); } catch (e) { if (e.code === 'cancelled') return; sum = { error: e.code || 'error' }; } if (Date.now() - f.mtime > 5000 && !(sum.error === 'worker_lost')) { cache[key(f)] = sum; dirty = true; } if (my === run) ctx.emit('item', { path: f.path, sum }); } save(); })();
        return { ok: true, dir, custom: dir !== ctx.dirs.logs(), files: out };
      },
      async chooseDir() { const d = await ctx.openFile({ directory: true, defaultPath: dirOf() }); if (!d) return { ok: false, error: 'cancelled' }; ctx.save('lg-dir', d); return { ok: true, dir: d }; },
      defaultDir() { ctx.save('lg-dir', null); return { ok: true }; },
      openFolder() { fs.mkdirSync(dirOf(), { recursive: true }); ctx.shell.openPath(dirOf()); return { ok: true }; },
      allow(p) { guard(p); paths.allow(p); return { ok: true }; },
      reveal(p) { guard(p); ctx.shell.showItemInFolder(p); return { ok: true }; },
      async companions(list) { const o = []; for (const p of list) { guard(p); o.push(...await w.call('companions', { path: p })); } return { ok: true, files: o.filter((f) => !list.includes(f)) }; },
      // Dosyalar kalıcı silinmez, çöp kutusuna taşınır
      async remove(list, withCompanions) {
        const done = []; const failed = [];
        for (const p of list) { guard(p); if (!/\.(tlog|rlog|bin|log|ulg)$/i.test(p)) { failed.push(path.basename(p)); continue; } const all = [p, ...(withCompanions ? await w.call('companions', { path: p }) : [])]; for (const f of all) { if (f !== p && list.includes(f)) continue; if (f !== p && /\.(tlog|rlog|bin|log|ulg)$/i.test(f)) continue; try { await ctx.shell.trashItem(f); done.push(f); } catch { failed.push(path.basename(f)); } } }
        return { ok: true, removed: done.length, failed };
      },
    },
    dispose() { run++; save(); w.stop(); },
  };
};
