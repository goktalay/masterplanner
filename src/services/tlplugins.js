'use strict';

// Eklentiler: userData/plugins/*.js. Yalnız kullanıcı açıkça izin verirse çalışır; izin dosyanın içeriğine (SHA-256) bağlıdır.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { run } = require('../tl/sandbox');
const { createApi } = require('../tl/scriptapi');
const EXAMPLES = require('../tl/examples');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const meta = (code, k) => { const m = new RegExp(`^\\s*(?://|\\*)\\s*@${k}\\s+(.+)$`, 'm').exec(code.slice(0, 4000)); return m ? m[1].trim().slice(0, 200) : ''; };
module.exports = {
  name: 'tlplugins',
  create(ctx) {
    const dir = path.join(ctx.dirs.userData(), 'plugins'); const live = new Map(); const errors = new Map(); let started = false; let closed = false;
    const allow = () => ctx.load('tl-plugins', {}) || {};
    const read = () => { let l = []; try { l = fs.readdirSync(dir).filter((f) => f.endsWith('.js')); } catch { /* klasör yok */ } return l.sort().map((file) => { try { const code = fs.readFileSync(path.join(dir, file), 'utf8'); return { file, code, hash: sha(code) }; } catch { return null; } }).filter(Boolean); };
    const view = () => { const a = allow(); return { ok: true, dir, list: read().map((p) => { const x = live.get(p.file); return { file: p.file, name: meta(p.code, 'name') || p.file, desc: meta(p.code, 'desc'), size: p.code.length, enabled: a[p.file] === p.hash, changed: !!a[p.file] && a[p.file] !== p.hash, running: !!x, actions: x ? x.actions : [], keys: x ? x.keys : [], text: x ? x.text : '', log: (x ? x.log : errors.get(p.file) || []).slice(-60) }; }) }; };
    const push = () => { if (!closed) ctx.emit('list', view()); }; let timer = null; const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; push(); }, 120); };
    function start(p) {
      if (live.has(p.file)) return; const api = createApi(ctx, `plugin-${p.file.replace(/\W/g, '_')}`); const x = { api, actions: [], keys: [], subs: [], text: '', log: [], busy: 0 }; live.set(p.file, x);
      const log = (l, e) => { x.log.push([e ? 1 : 0, l]); if (x.log.length > 200) x.log.shift(); soon(); };
      x.h = run({ code: p.code, name: p.file, mode: 'plugin', api: api.handle, onLog: log, onEvent: (m) => { if (m.type === 'actions') x.actions = m.list.slice(0, 40); else if (m.type === 'keys') x.keys = m.list.slice(0, 40); else if (m.type === 'subs') { x.subs = m.list; return; } else if (m.type === 'show') x.text = String(m.text).slice(0, 2000); else if (m.type === 'toast') { ctx.emit('toast', { file: p.file, text: String(m.text).slice(0, 300), kind: m.kind }); return; } soon(); }, onExit: () => { api.dispose(); errors.set(p.file, x.log); if (live.get(p.file) === x) live.delete(p.file); soon(); } });
    }
    const stop = (f) => { const x = live.get(f); if (!x) return; live.delete(f); x.api.dispose(); x.h.stop(); };
    const all = (o) => { for (const x of live.values()) x.h.post(o); };
    const onMsg = (m) => { for (const x of live.values()) if (x.subs.length && (x.subs.includes('*') || x.subs.includes(m.name))) x.h.post({ type: 'message', data: { name: m.name, sysid: m.sysid, compid: m.compid, fields: m.fields, raw: m.raw ? m.raw.toString('hex') : '' } }); };
    const onText = (m) => all({ type: 'text', data: { text: m.text, severity: m.severity } }); const onOn = () => all({ type: 'online', data: {} }); const onOff = () => all({ type: 'offline', data: {} });
    ctx.session.on('message', onMsg); ctx.session.on('text', onText); ctx.session.on('online', onOn); ctx.session.on('offline', onOff);
    return {
      methods: {
        list: view, examples: () => ({ ok: true, list: EXAMPLES.plugins.map(({ id, name }) => ({ id, name })) }),
        addExample(id) { const e = EXAMPLES.plugins.find((x) => x.id === id); if (!e) return { ok: false, error: 'not_found' }; fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `${e.id}.js`); if (fs.existsSync(f)) return { ok: false, error: 'tl_exists' }; fs.writeFileSync(f, e.code); push(); return { ok: true }; },
        source(file) { const p = read().find((x) => x.file === file); return p ? { ok: true, code: p.code, hash: p.hash } : { ok: false, error: 'not_found' }; },
        // hash: kullanıcının gördüğü sürüm; arada dosya değiştiyse izin verilmez
        enable(file, hash) { const p = read().find((x) => x.file === file); if (!p) return { ok: false, error: 'not_found' }; if (p.hash !== hash) return { ok: false, error: 'tl_changed' }; const a = allow(); a[file] = p.hash; ctx.save('tl-plugins', a); start(p); push(); return { ok: true }; },
        disable(file) { const a = allow(); delete a[file]; ctx.save('tl-plugins', a); stop(file); push(); return { ok: true }; },
        restart(file) { const p = read().find((x) => x.file === file); if (!p || allow()[file] !== p.hash) return { ok: false, error: 'tl_changed' }; stop(file); start(p); push(); return { ok: true }; },
        action(file, label) { const x = live.get(file); if (!x) return { ok: false, error: 'tl_not_running' }; x.h.post({ type: 'action', label }); return { ok: true }; },
        key(combo) { let n = 0; for (const x of live.values()) if (x.keys.includes(combo)) { x.h.post({ type: 'key', combo }); n++; } return { ok: true, n }; },
        folder() { fs.mkdirSync(dir, { recursive: true }); ctx.shell.openPath(dir); },
        autostart() { if (!started) { started = true; const a = allow(); for (const p of read()) if (a[p.file] === p.hash) start(p); } return view(); },
      },
      dispose() { closed = true; clearTimeout(timer); ctx.session.off('message', onMsg); ctx.session.off('text', onText); ctx.session.off('online', onOn); ctx.session.off('offline', onOff); for (const f of [...live.keys()]) stop(f); },
    };
  },
};
