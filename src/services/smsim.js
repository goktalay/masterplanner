'use strict';

// Simülasyon hizmeti: ArduPilot SITL (indir, çalıştır, izle, durdur) ve indirme gerektirmeyen yerleşik deneme aracı.
// Mission Planner karşılığı: GCSViews/SITL.cs. Bağlanma: bu penceredeki oturum geçici olarak benzetime yönlendirilir (kayıtlı bağlantı
// değişmez, parametre önbelleği korunur), "geri dön" ile eski hâline getirilir.
//   olaylar: 'state' (durum) · 'log' [{ i, line }] · 'progress' { name, received, total } | null

const fs = require('fs');
const net = require('net');
const path = require('path');
const SITL = require('../sm/sitl');
const MANIFEST = require('../sm/manifest');
const SCHEMA = require('../schema');
const { createDownloader, isExe, mirrored } = require('../sm/download');
const { createSim } = require('../sm/vehicle-sim');

const DEFAULTS = { kind: 'copter', model: '+', channel: 'stable', home: { ...SITL.HOME }, speed: 1, wipe: false, extra: '', params: true, paramFiles: [], source: 'download', exe: {}, count: 1, link: 'multi', autoConnect: true, builtin: { count: 1 } };
const fail = (code, detail) => Object.assign(new Error(detail || code), { code });

function create(ctx) {
  const dir = (...a) => path.join(ctx.dirs.userData(), 'sitl', ...a);
  const dl = createDownloader({ fetch: (u, o) => ctx.fetch(mirrored(u), o) });
  let run = null;      // { mode: 'sitl' | 'builtin', phase: 'preparing' | 'starting' | 'running', kind, model, items: [{ i, port, sysid, child | sim, alive, note }], abort }
  let away = null;     // oturum benzetime bağlıyken: { old, wanted, params, port, conn }
  let error = null;
  let log = [];
  let logQueue = [];
  let logTimer = null;

  const settings = () => { const s = ctx.load('smsim', null) || {}; return { ...DEFAULTS, ...s, home: { ...DEFAULTS.home, ...(s.home || {}) }, exe: { ...(s.exe || {}) }, builtin: { ...DEFAULTS.builtin, ...(s.builtin || {}) } }; };
  const isAway = () => !!(away && ctx.session.conn === away.conn);
  function state() {
    return { ok: true, phase: run ? run.phase : 'idle', mode: run ? run.mode : null, kind: run ? run.kind : null, model: run ? run.model : null, chain: !!(run && run.chain), startedAt: run ? run.startedAt : 0,
      items: run ? run.items.map((x) => ({ i: x.i, port: x.port, sysid: x.sysid, alive: x.alive, note: x.note || '', pid: x.child ? x.child.pid : null })) : [],
      connected: isAway() ? away.port : null, back: isAway(), oldName: isAway() ? (ctx.connection() || {}).name || '' : '', error };
  }
  const push = () => ctx.emit('state', state());
  function say(i, line) {
    const e = { i, line: String(line).slice(0, 2000) };
    log.push(e); if (log.length > 4000) log = log.slice(-3000);
    logQueue.push(e);
    if (!logTimer) logTimer = setTimeout(() => { logTimer = null; const q = logQueue; logQueue = []; ctx.emit('log', q); }, 120);
  }

  // ---- Oturumu benzetime yönlendir / geri al ----
  async function connect(port) {
    const s = ctx.session;
    if (!isAway()) away = { old: s.conn, wanted: s.wanted, params: s.deps.offlineParams };
    let list = [];
    s.deps.offlineParams = { get: () => list, set: (l) => { list = l; } }; // gerçek aracın kayıtlı parametreleri ezilmesin
    away.port = port;
    away.conn = SCHEMA.normalize({ ...away.old, type: 'tcp', host: '127.0.0.1', port, vehicle: 'auto', autoReconnect: true });
    s.conn = away.conn;
    push();
    s.connect().catch(() => {});
    return { ok: true };
  }
  async function back() {
    if (!away) return { ok: true };
    const a = away; const mine = isAway();
    away = null;
    ctx.session.deps.offlineParams = a.params;
    if (mine) { ctx.session.disconnect(); ctx.session.conn = a.old; if (a.wanted) ctx.session.connect().catch(() => {}); }
    push();
    return { ok: true };
  }

  const portFree = (port) => new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });

  // ---- Dosyalar ----
  const progress = (name) => (p) => ctx.emit('progress', { name, ...p });
  async function need(url, file, name, opts = {}) {
    say(-1, `↓ ${url}`);
    const r = await dl.get(url, file, { signal: run.abort.signal, onProgress: progress(name), ...opts });
    if (!r.ok) throw fail(r.error === 'not_found' && opts.missing ? opts.missing : r.error, r.detail || url);
    if (r.stale) say(-1, `… ${name}: önbellek (offline)`);
    return r.file;
  }
  async function executable(o) {
    const k = SITL.KINDS[o.kind];
    if (o.source === 'file') {
      const f = o.exe[o.kind];
      if (!f || !fs.existsSync(f)) throw fail('smNoExe', f || '');
      return f;
    }
    const win = process.platform === 'win32';
    const file = dir('bin', o.channel, win ? k.file.replace(/\.elf$/, '.exe') : k.file.replace(/\.elf$/, '').toLowerCase());
    if (o.source === 'cache') { if (!fs.existsSync(file)) throw fail('smNoCache'); return file; }
    if (win) {
      const u = SITL.windowsUrls(o.kind, o.channel);
      const queue = u.dlls.slice();
      const worker = async () => { for (let d = queue.shift(); d; d = queue.shift()) await need(d.url, dir('bin', o.channel, d.name), d.name, { check: isExe('win32') }); };
      await Promise.all([worker(), worker()]);
      return need(u.exe, file, k.file, { check: isExe('win32'), missing: 'smNoBuild' });
    }
    if (process.platform !== 'linux') throw fail('smNoPlatform');
    const rows = await index(false);
    const row = MANIFEST.sitlRow(rows, { arch: process.arch, type: k.type, channel: o.channel });
    if (!row) throw fail('smNoBuild');
    await need(row.u, file, path.basename(file), { check: isExe('linux'), missing: 'smNoBuild' });
    fs.chmodSync(file, 0o755);
    return file;
  }
  // Yazılım listesi "Yazılım yükleme" ile ortak
  async function index(force) {
    const fw = ctx.service('smfw');
    const r = await fw.loadIndex({ force, signal: run && run.abort.signal, onProgress: progress('manifest.json.gz') });
    return r.rows;
  }
  async function vehicleInfo(online = true) {
    const file = dir('vehicleinfo.py');
    if (online) await dl.get(SITL.VEHICLEINFO_URL, file, { maxAgeMs: 86400000, signal: run ? run.abort.signal : undefined });
    try { return SITL.parsePyDict(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }
  async function defaultParams(o) {
    const out = [];
    if (o.params) {
      const info = await vehicleInfo(o.source !== 'cache');
      const files = info ? SITL.defaultFiles(info, o.kind, o.model) : [];
      if (!info) say(-1, '! vehicleinfo.py yok: öntanımlı parametre dosyası kullanılamadı');
      for (const f of files) {
        const local = dir('params', ...f.split('/'));
        if (o.source === 'cache') { if (fs.existsSync(local)) out.push(local); continue; }
        out.push(await need(SITL.AUTOTEST_URL + f, local, path.basename(f), { maxAgeMs: 3600000 }));
      }
    }
    for (const f of o.paramFiles) if (fs.existsSync(f)) out.push(f); else throw fail('smNoParamFile', f);
    if (out.length < 2 && !out.some((f) => f.includes(','))) return out;
    // --defaults virgülle ayırır; yol içinde virgül olabilir diye tek dosyada birleştirilir
    const merged = dir('defaults.parm');
    fs.writeFileSync(merged, out.map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
    return [merged];
  }

  async function startSitl(input) {
    if (run) throw fail('smBusy');
    const o = { ...settings(), ...input };
    if (!SITL.KINDS[o.kind]) throw fail('invalid');
    if (!/^[\w+.:-]+$/.test(o.model || '')) throw fail('smBadModel');
    if (![o.home.lat, o.home.lon].every(Number.isFinite) || Math.abs(o.home.lat) > 90 || Math.abs(o.home.lon) > 180) throw fail('smBadHome');
    ctx.save('smsim', { ...settings(), ...input });
    log = []; error = null;
    const chain = o.count > 1 && o.link === 'chain' && o.kind === 'copter';
    run = { mode: 'sitl', phase: 'preparing', kind: o.kind, model: o.model, chain, items: [], abort: new AbortController(), startedAt: Date.now() };
    const me = run;
    push();
    try {
      const plan = SITL.planSwarm({ count: o.count, home: o.home, chain });
      for (const x of plan) if (!(await portFree(x.port))) throw fail('smPortBusy', String(x.port));
      const exe = await executable(o);
      const defaults = await defaultParams(o);
      ctx.emit('progress', null);
      if (run !== me) return { ok: false, error: 'cancelled' };
      run.phase = 'starting'; push();
      const multi = plan.length > 1;
      // Tek hatta sıradaki aracın kapısı açık olmalı: sondan başa doğru başlatılır (Mission Planner ile aynı)
      for (const x of plan.slice().reverse()) {
        const cwd = dir('run', `${o.kind}-${o.model.replace(/[^\w-]/g, (c) => (c === '+' ? 'plus' : '_'))}${multi ? `-${x.sysid}` : ''}`);
        fs.mkdirSync(cwd, { recursive: true });
        const def = defaults.slice();
        if (multi) { const f = path.join(cwd, 'identity.parm'); fs.writeFileSync(f, SITL.identity(x.sysid)); def.push(f); }
        const args = SITL.buildArgs({ model: o.model, home: x.home, speed: multi ? 1 : o.speed, defaults: def.map((f) => path.relative(cwd, f)).map((f, i) => (f.includes(',') ? def[i] : f)), extra: o.extra, wipe: o.wipe, instance: x.instance, serial2: x.serial2 });
        const item = { i: x.instance, port: x.port, sysid: x.sysid, alive: true };
        me.items.unshift(item);
        say(x.instance, `$ ${path.basename(exe)} ${args.join(' ')}`);
        const r = await SITL.launch({ exe, args, cwd, env: { ...process.env, PATH: [path.dirname(exe), cwd, process.env.PATH || ''].join(path.delimiter), HOME: cwd }, onSpawn: (c) => { item.child = c; children.add(c); c.once('close', () => children.delete(c)); },
          onLine: (l) => say(x.instance, l),
          onExit: (code, signal) => { item.alive = false; item.note = String(signal || code); say(x.instance, `[${signal || code}]`); if (run === me && me.phase === 'running' && me.items.every((q) => !q.alive)) { error = { code: 'exited', detail: item.note }; finish(); } else if (run === me) push(); } });
        if (run !== me) return { ok: false, error: 'cancelled' };
        if (!r.ok) throw fail(r.error === 'exited' ? 'smExited' : 'smStartFailed', r.detail);
        push();
      }
      run.phase = 'running'; push();
      if (o.autoConnect) await connect(SITL.PORT);
      return state();
    } catch (e) {
      ctx.emit('progress', null);
      if (run === me) { error = e.code === 'cancelled' ? null : { code: e.code || 'error', detail: e.message }; await finish(); }
      say(-1, `✕ ${e.message}`);
      throw e;
    }
  }

  async function startBuiltin(input = {}) {
    if (run) throw fail('smBusy');
    const s = settings();
    const home = input.home || s.home; const speed = Number(input.speed) || s.speed; const count = Math.max(1, Math.min(10, Math.round(Number(input.count) || 1)));
    ctx.save('smsim', { ...s, home, speed, builtin: { count } });
    log = []; error = null;
    run = { mode: 'builtin', phase: 'starting', kind: 'copter', model: 'x', items: [], abort: new AbortController(), startedAt: Date.now() };
    const me = run;
    push();
    try {
      let port = SITL.PORT;
      for (const x of SITL.planSwarm({ count, home })) {
        while (!(await portFree(port))) { port += 10; if (port > SITL.PORT + 2000) throw fail('smPortBusy', String(SITL.PORT)); }
        const sim = createSim({ tcp: port, tcpHost: '127.0.0.1', interactive: true, sysid: x.sysid, home: { lat: x.home.lat, lon: x.home.lon, alt: x.home.alt }, heading: x.home.heading, simSpeed: speed });
        await sim.start();
        me.items.push({ i: x.instance, port, sysid: x.sysid, alive: true, sim });
        say(x.instance, `tcp 127.0.0.1:${port} · SYSID ${x.sysid}`);
        port += 10;
      }
      run.phase = 'running'; push();
      if (input.autoConnect !== false) await connect(me.items[0].port);
      return state();
    } catch (e) { error = { code: e.code || 'error', detail: e.message }; await finish(); throw e; }
  }

  // Hepsini kapat; oturum benzetimdeyse eski bağlantıya dön
  async function finish() {
    const r = run;
    run = null;
    if (r) { r.abort.abort(); await Promise.all(r.items.map((x) => (x.sim ? x.sim.stop() : SITL.stopChild(x.child)))); }
    ctx.emit('progress', null);
    if (away) await back();
    push();
  }

  const children = new Set();
  const killAll = () => { for (const c of children) { try { c.kill('SIGKILL'); } catch { /* yok */ } } };
  process.on('exit', killAll);

  return {
    methods: {
      state,
      log: () => ({ ok: true, log }),
      async options() {
        const info = await vehicleInfo(false);
        const kinds = {};
        for (const [k, v] of Object.entries(SITL.KINDS)) kinds[k] = { models: [...new Set([...v.models, ...Object.keys(SITL.infoFrames(info, k))])], external: v.models.filter((m) => SITL.EXTERNAL.has(m)) };
        return { ok: true, platform: process.platform, arch: process.arch, canDownload: process.platform === 'win32' || process.platform === 'linux', kinds, settings: settings(), folder: dir() };
      },
      save: (patch) => { ctx.save('smsim', { ...settings(), ...patch }); },
      start: startSitl,
      startBuiltin,
      async stop() { await finish(); return state(); },
      connect: (port) => { if (!run || !run.items.some((x) => x.port === port && x.alive)) throw fail('not_found'); return connect(port); },
      back,
      async pickExe(kind) {
        const file = await ctx.openFile({ title: ctx.t('sm.exe.pick'), filters: process.platform === 'win32' ? [{ name: 'SITL', extensions: ['exe', 'elf'] }] : [] });
        if (!file) return { ok: false, error: 'cancelled' };
        const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd);
        const script = b[0] === 0x23 && b[1] === 0x21; // betik de olabilir (sarmalayıcı)
        const mac = process.platform === 'darwin' && [0xcffaedfe, 0xcafebabe].includes(b.readUInt32BE(0));
        if (!script && !mac && isExe(process.platform)(b)) throw fail('smNotExe', file);
        if (process.platform !== 'win32') { try { fs.accessSync(file, fs.constants.X_OK); } catch { throw fail('smNotExecutable', file); } }
        const s = settings();
        ctx.save('smsim', { ...s, source: 'file', exe: { ...s.exe, [kind]: file } });
        return { ok: true, file };
      },
      async pickParams() {
        const files = await ctx.openFile({ title: ctx.t('sm.params.pick'), multi: true, filters: [{ name: 'Param', extensions: ['parm', 'param', 'params', 'txt'] }] });
        return files ? { ok: true, files } : { ok: false, error: 'cancelled' };
      },
      async openFolder() { fs.mkdirSync(dir(), { recursive: true }); const e = await ctx.shell.openPath(dir()); return e ? { ok: false, error: 'error', detail: e } : { ok: true }; },
    },
    dispose() {
      process.off('exit', killAll);
      clearTimeout(logTimer);
      const r = run; run = null;
      if (r) { r.abort.abort(); for (const x of r.items) { if (x.sim) x.sim.stop().catch(() => {}); else if (x.child) SITL.stopChild(x.child); } }
    },
  };
}

module.exports = { name: 'smsim', create };
