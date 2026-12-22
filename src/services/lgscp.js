'use strict';

// Yardımcı bilgisayardan (Raspberry Pi, Linux otopilot kartı) SSH ile kayıt indirme. Araç bağlantısı gerekmez.
//   Olaylar: 'progress' (lgdown ile aynı biçim), 'busy'. Sunucu anahtarı ilk bağlantıda kullanıcı onayıyla saklanır (host_new → trust).
//   Parola yalnız istenirse ve işletim sistemi şifreleyebiliyorsa saklanır; arayüze geri verilmez.
const fs = require('fs');
const path = require('path');
const { connect } = require('../lg/ssh');
const { finish, safe } = require('../lg/filing');
const { LogWorker } = require('../lg/client');

exports.name = 'lgscp';
exports.create = (ctx) => {
  const KEY = `ssh-${ctx.connId}`; let busy = false; let stop = false; let conn = null; let listed = new Map(); let pass = null; const worker = new LogWorker();
  const load = () => ctx.load(KEY, {}); const known = () => ctx.load('ssh-known', {});
  const fail = (code) => Object.assign(new Error(code), { code }); const err = (e) => ({ ok: false, error: e.code && /^[a-z_]+$/.test(e.code) ? e.code : 'error', detail: e.detail || (e.code ? undefined : String(e.message)), fingerprint: e.fingerprint, old: e.old, host: e.host });
  const guard = async (fn) => { if (busy) return { ok: false, error: 'busy' }; stop = false; busy = true; ctx.emit('busy', true); try { return await fn(); } catch (e) { return err(e); } finally { busy = false; if (conn) { conn.close(); conn = null; } ctx.emit('busy', false); } };
  const secret = (c) => (c.secret ? ctx.decrypt(c.secret) : ''); const idOf = (c) => `${c.host}:${c.port}`;
  async function open() {
    const c = load(); if (!c.host || !c.user) throw fail('ssh_config'); let q;
    try { q = await connect({ ...c, password: pass !== null ? pass : secret(c) }, { known: known()[idOf(c)] || null, timeout: ctx.sshTimeout }); } catch (e) { e.host = idOf(c); throw e; }
    if (stop) { q.close(); throw fail('cancelled'); } conn = q; return conn;
  }
  // Bağlantı ayarındaki adres ilk değer olur
  function suggest() { const c = ctx.connection ? ctx.connection() || {} : {}; const v = ctx.vehicle && ctx.vehicle(); const l = (v && v.linkCfg) || c; return ['tcp', 'udpci'].includes(l.type) && l.host && !/^(127\.|localhost|0\.0\.0\.0)/.test(l.host) ? l.host : ''; }
  const view = () => { const c = load(); return { ok: true, host: c.host || suggest(), port: c.port || 22, user: c.user || '', auth: c.auth || 'password', keyFile: c.keyFile || '', dir: c.dir || '', remember: !!c.secret, hasSecret: !!c.secret || pass !== null, dest: ctx.dirs.logs(), busy }; };

  const methods = {
    config: view,
    // password: '' değişmedi demektir
    setConfig(o) {
      const host = String(o.host || '').trim(); const port = Number(o.port) || 22; const user = String(o.user || '').trim(); if (!host || /[\s/@]/.test(host) || !user || port < 1 || port > 65535) return { ok: false, error: 'ssh_config' };
      const old = load(); const same = old.host === host && old.user === user && (old.auth || 'password') === o.auth && (old.keyFile || '') === (o.auth === 'key' ? String(o.keyFile || '') : ''); const c = { host, port, user, auth: o.auth === 'key' ? 'key' : 'password', keyFile: o.auth === 'key' ? String(o.keyFile || '') : '', dir: String(o.dir || '').trim() };
      if (o.password) pass = String(o.password); else if (!same) pass = null; else if (pass === null && old.secret) pass = secret(old); // hedef değiştiyse eski parola başka sunucuya gönderilmez
      let kept = true; if (o.remember && pass) { const e = ctx.encrypt(pass); if (e.startsWith('enc:')) c.secret = e; else kept = false; } ctx.save(KEY, c); listed = new Map(); return { ...view(), kept };
    },
    async pickKey() { const f = await ctx.openFile({ title: 'SSH', defaultPath: path.join(require('os').homedir(), '.ssh') }); return f ? { ok: true, path: f } : { ok: false, error: 'cancelled' }; },
    trust(host, fingerprint) { if (!/^SHA256:[\w+/]{43}$/.test(fingerprint || '') || !host) return { ok: false, error: 'error' }; ctx.save('ssh-known', { ...known(), [host]: fingerprint }); return { ok: true }; },
    list: () => guard(async () => { const s = await open(); const r = await s.list(load().dir); r.logs.sort((a, b) => (b.utc || 0) - (a.utc || 0) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true })); listed = new Map(r.logs.map((l) => [l.path, l])); return { ok: true, ...r, method: s.method }; }),
    download: (items, opts = {}) => guard(async () => {
      const s = await open(); const dir = ctx.dirs.logs(); fs.mkdirSync(dir, { recursive: true }); const res = [];
      for (const q of Array.isArray(items) ? items : []) {
        if (stop) break; const it = listed.get(q.path); if (!it) { res.push({ id: q.id, ok: false, error: 'denied' }); continue; }
        const part = path.join(dir, `.${safe(it.id)}-${Date.now()}.part`); const t0 = Date.now(); let mark = [t0, 0]; let speed = 0; let last = 0; let r;
        const report = (n, all) => { const now = Date.now(); if (now - mark[0] > 800) { speed = ((n - mark[1]) / (now - mark[0])) * 1000; mark = [now, n]; } if (now - last < 150) return; last = now; const total = all || it.size; ctx.emit('progress', { id: it.id, state: 'download', received: n, total, speed, eta: speed > 0 ? (total - n) / speed : null }); };
        try { report(0); await s.get(it.path, part, { onProgress: report }); if (stop) throw fail('cancelled'); if (fs.statSync(part).size < it.size) throw fail('ssh_short'); ctx.emit('progress', { id: it.id, state: 'check', received: it.size, total: it.size }); r = { id: it.id, ...(await finish({ part, dir, worker, item: it, opts })), seconds: (Date.now() - t0) / 1000, method: s.method }; } catch (e) { fs.rmSync(part, { force: true }); r = { id: it.id, ...err(stop ? fail('cancelled') : e) }; }
        res.push(r); ctx.emit('progress', { id: it.id, state: r.ok ? 'done' : 'error', result: r }); if (['cancelled', 'ssh_lost'].includes(r.error)) break;
      }
      return { ok: true, results: res };
    }),
    remove: (items) => guard(async () => { const s = await open(); let n = 0; for (const q of items) { if (!listed.has(q.path)) continue; try { await s.remove(q.path); } catch (e) { return { ...err(e), removed: n }; } listed.delete(q.path); n++; } return { ok: true, removed: n }; }),
    cancel() { stop = true; if (conn) conn.close(); return { ok: true }; },
  };
  return { methods, dispose() { stop = true; if (conn) conn.close(); worker.stop(); } };
};
