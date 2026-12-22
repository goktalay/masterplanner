'use strict';

// Betik konsolu (ScriptConsole.cs): userData/scripts içindeki .js dosyaları ayrı iş parçacığında çalışır
const fs = require('fs');
const path = require('path');
const { run } = require('../tl/sandbox');
const { createApi } = require('../tl/scriptapi');
const EXAMPLES = require('../tl/examples');

const fine = (n) => { const s = path.basename(String(n || '').trim()).replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 80); return !s || s.startsWith('.') ? '' : /\.js$/i.test(s) ? s : `${s}.js`; };
module.exports = {
  name: 'tlscript',
  create(ctx) {
    const dir = path.join(ctx.dirs.userData(), 'scripts'); let job = null; let log = []; let pend = []; let timer = null; let seq = 0;
    const flush = () => { timer = null; if (pend.length) ctx.emit('log', pend.splice(0)); };
    const add = (text, kind) => { const e = [kind || 'out', String(text), Date.now()]; log.push(e); if (log.length > 2000) log.splice(0, 500); pend.push(e); if (pend.length > 1000) pend.splice(0, 500); if (!timer) timer = setTimeout(flush, 60); };
    const list = () => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort((a, b) => a.localeCompare(b)); } catch { return []; } };
    const view = () => ({ ok: true, files: list(), dir, running: job ? job.name : null, log: log.slice(-800) });
    const stop = () => { if (!job) return; const j = job; j.stopped = true; j.api.dispose(); j.h.stop(); };
    return {
      methods: {
        state: view, examples: () => ({ ok: true, list: EXAMPLES.scripts.map((x) => ({ id: x.id, name: x.name, code: x.code })) }),
        read(n) { const f = fine(n); if (!f) return { ok: false, error: 'tl_name' }; return { ok: true, name: f, code: fs.readFileSync(path.join(dir, f), 'utf8') }; },
        save(n, code) { const f = fine(n); if (!f) return { ok: false, error: 'tl_name' }; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, f), String(code)); return { ok: true, name: f, files: list() }; },
        remove(n) { const f = fine(n); if (!f) return { ok: false, error: 'tl_name' }; fs.rmSync(path.join(dir, f), { force: true }); return { ok: true, files: list() }; },
        folder() { fs.mkdirSync(dir, { recursive: true }); ctx.shell.openPath(dir); },
        run(name, code) {
          if (job) return { ok: false, error: 'busy' }; const api = createApi(ctx, 'script'); const me = { name: fine(name) || 'script.js', api, id: ++seq }; job = me; log = []; add(me.name, 'start');
          me.h = run({ code, name: me.name, mode: 'script', api: api.handle, onLog: (l, e) => add(l, e ? 'err' : 'out'), onExit: (c) => { api.dispose(); if (job === me) job = null; add(me.stopped ? 'stopped' : c ? 'failed' : 'done', 'end'); ctx.emit('state', { running: null }); } });
          ctx.emit('state', { running: me.name }); return { ok: true };
        },
        stop: () => { stop(); }, clear: () => { log = []; pend = []; },
      },
      dispose() { stop(); clearTimeout(timer); },
    };
  },
};
