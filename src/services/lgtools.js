'use strict';

// Klasör araçları ve parametre geri yükleme. Olaylar: 'progress' { op, p, name }, 'trace' { path, name, … }
const fs = require('fs');
const path = require('path');
const { LogWorker } = require('../lg/client');
const paths = require('../lg/paths');
const { restore } = require('../lg/logtools');
const { parseParams } = require('../renderer/pages/cf2-core');

exports.create = (ctx) => {
  const w = new LogWorker(); let plan = null; let run = 0; let file = null; let busy = false; let stop = false;
  const progress = (op) => ({ onProgress: (p) => ctx.emit('progress', { op, p }) });
  const live = () => { const f = ctx.session && ctx.session.tlog && ctx.session.tlog.file; return f ? [f] : []; };
  const pick = () => ctx.openFile({ directory: true, defaultPath: ctx.dirs.logs() });
  return {
    methods: {
      // Yalnız öneri: hiçbir dosya taşınmaz
      async sortPlan() { const dir = await pick(); if (!dir) return { ok: false, error: 'cancelled' }; plan = null; const list = await w.call('sortPlan', { dir, skip: live() }, progress('sort')); plan = { dir, list }; return { ok: true, dir, list: list.map(({ moves, ...q }) => ({ ...q, files: moves.length })) }; },
      // Taşınacaklar buradaki öneriden alınır; sayfadan yol kabul edilmez
      async sortApply() { if (!plan) return { ok: false, error: 'not_found' }; const p = plan; plan = null; const l = live(); return { ok: true, ...(await w.call('sortApply', { plan: p.list.filter((q) => q.moves.length && !l.includes(q.moves[0][0])) })) }; },
      async mapFolder() {
        const dir = await pick(); if (!dir) return { ok: false, error: 'cancelled' }; paths.allowDir(dir); const files = (await w.call('scan', { dir })).filter((f) => f.size > 1024 && !live().includes(f.path)); const my = ++run;
        (async () => { let k = 0; for (const f of files) { if (my !== run) return; let r; try { r = await w.call('trace', { path: f.path }); } catch (e) { if (e.code === 'cancelled') return; r = { points: [], error: e.code || 'error' }; } if (my !== run) return; k++; ctx.emit('trace', { path: f.path, name: path.relative(dir, f.path), done: k, total: files.length, ...r }); } })();
        return { ok: true, dir, total: files.length };
      },
      stopMap() { run++; w.stop(); return { ok: true }; },
      async paramOpen() {
        const f = await ctx.openFile({ filters: [{ name: 'Param', extensions: ['param', 'parm', 'params', 'txt'] }, { name: '*', extensions: ['*'] }] }); if (!f) return { ok: false, error: 'cancelled' }; if (fs.statSync(f).size > 5e6) return { ok: false, error: 'bad_params' };
        const list = [...parseParams(fs.readFileSync(f, 'utf8'))].map(([name, value]) => ({ name, value })); if (!list.length) return { ok: false, error: 'bad_params' }; file = list; return { ok: true, name: path.basename(f), list };
      },
      async paramRestore() {
        if (busy) return { ok: false, error: 'busy' }; if (!file) return { ok: false, error: 'not_found' }; const v = ctx.vehicle(); if (!v || !v.ready) return { ok: false, error: 'not_connected' }; if (ctx.session.replay) return { ok: false, error: 'replay' }; if (v.armed) return { ok: false, error: 'armed' };
        busy = true; stop = false; try { const r = await restore(file, { set: (n, x) => v.setParam(n, x), get: (n) => { const p = v.params.get(n); return p ? p.value : undefined; }, cancelled: () => stop || v.armed, onProgress: (p, name) => ctx.emit('progress', { op: 'params', p, name }) }); return { ok: !r.error, ...r }; } finally { busy = false; }
      },
      paramStop() { stop = true; return { ok: true }; },
    },
    dispose() { run++; stop = true; w.stop(); },
  };
};
