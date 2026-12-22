'use strict';

// Betik/eklenti iş parçacığı: kod ayrı bir vm bağlamında çalışır; dış dünyaya yalnız __call (eşzamanlı istek) ile ulaşır.
const { parentPort, workerData, receiveMessageOnPort } = require('worker_threads');
const vm = require('vm');

const { code, name, mode, flag, port, consts } = workerData;
const wait = new Int32Array(new SharedArrayBuffer(4));

// Ana süreçteki eşzamansız işi bekler (iş parçacığı uyur, uygulama donmaz). Yanıt JSON metnidir.
function call(method, args) {
  try {
    Atomics.store(flag, 0, 0);
    port.postMessage({ method: String(method), args: String(args) });
    Atomics.wait(flag, 0, 0);
    const m = receiveMessageOnPort(port);
    return m ? m.message : '{"error":"closed"}';
  } catch (e) { return JSON.stringify({ error: String((e && e.message) || e) }); }
}
const out = (line, err) => { parentPort.postMessage({ log: String(line).slice(0, 20000), err: !!err }); };
const sleep = (ms) => { const n = Number(ms); if (n > 0) Atomics.wait(wait, 0, 0, Math.min(n, 2147483647)); };
const timers = new Map();
let hooks = null;
const guard = (fn) => { try { fn(); } catch (e) { report(e); if (mode === 'script') process.exit(1); } };
const timer = (id, ms, repeat) => { const h = repeat ? setInterval(() => guard(() => hooks.fire(id)), Math.max(10, ms)) : setTimeout(() => { timers.delete(id); guard(() => hooks.fire(id)); }, Math.max(0, ms)); timers.set(id, h); };
const untimer = (id) => { const h = timers.get(id); clearTimeout(h); clearInterval(h); timers.delete(id); };
const event = (json) => { try { parentPort.postMessage({ event: JSON.parse(String(json)) }); } catch { /* yok */ } };

function report(e) {
  let s = ''; try { s = String((e && e.stack) || e); } catch { s = 'error'; }
  // Sarmalayıcının kaynak satırı gösterilmez; kullanıcının kendi satırı kalır
  if (/^(tl-api\.js|node:)/.test(s)) s = s.slice(Math.max(0, s.search(/^\w*Error\b/m)));
  const lines = s.split('\n').filter((l) => !/node:|sandbox-worker|\btl-api\.js/.test(l));
  out(lines.slice(0, 8).join('\n'), true);
}

// Bağlamın içinde çalışan sarmalayıcı: kullanıcıya görünen bütün nesneler o bağlama aittir
const BOOT = `(function (call, out, sleep, timer, untimer, event, consts, mode) {
  'use strict';
  let snap = null; let at = 0; // cs 20 ms önbelleklenir; her istek ve bekleme önbelleği düşürür
  const rpc = (m, ...a) => { snap = null; const r = JSON.parse(call(m, JSON.stringify(a))); if (r.error) throw new Error(m + ': ' + r.error); return r.value; };
  const text = (v) => { if (typeof v === 'string') return v; if (v instanceof Error) return v.stack || v.message; if (typeof v === 'function') return '[function]'; try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); } };
  const print = (...a) => out(a.map(text).join(' '), false);
  const messages = { get list() { return rpc('messages'); }, get length() { return this.list.length; }, Clear() { rpc('clearMessages'); }, clear() { rpc('clearMessages'); }, includes(s) { return this.list.some((x) => x.includes(s)); } };
  const cs = new Proxy({}, {
    get(_t, k) { if (typeof k !== 'string') return undefined; if (k === 'messages') return messages; if (k === 'toJSON') return () => rpc('cs'); const n = Date.now(); if (!snap || n - at > 20) { snap = rpc('cs'); at = n; } if (!(k in snap)) throw new Error('cs.' + k + ' ?'); return snap[k]; },
    has(_t, k) { return k in rpc('cs'); }, ownKeys() { return Object.keys(rpc('cs')); }, getOwnPropertyDescriptor() { return { enumerable: true, configurable: true }; },
  });
  const ok = (r) => r;
  const Script = Object.freeze({
    Sleep: (ms) => { snap = null; sleep(ms); }, ChangeParam: (n, v) => ok(rpc('setParam', n, v)), GetParam: (n) => rpc('getParam', n) ?? 0, ChangeMode: (m) => rpc('setMode', m),
    WaitFor: (m, t) => rpc('waitFor', m, t), SendRC: (c, p, now) => rpc('sendRC', c, p, now !== false), ReleaseRC: () => rpc('releaseRC'),
  });
  const cmd = (id) => { if (typeof id === 'number') return id; const k = String(id).replace(/^MAV_CMD_(NAV_)?/, ''); const v = MAV_CMD[k]; if (v === undefined) throw new Error('MAV_CMD ' + id + ' ?'); return v; };
  const MAV_CMD = Object.freeze({ ...consts.commands });
  const MAV = Object.freeze({
    get param() { return rpc('params'); }, get sysid() { return rpc('cs').sysid; }, get compid() { return rpc('cs').compid; },
    setParam: (n, v) => rpc('setParam', n, v), getParam: (n) => rpc('getParam', n), setMode: (m) => rpc('setMode', m), doARM: (on, force) => rpc('arm', !!on, !!force),
    doCommand: (id, ...p) => rpc('command', cmd(id), p.flat(), false), doCommandInt: (id, ...p) => rpc('command', cmd(id), p.flat(), true),
    sendPacket: (n, f) => rpc('send', n, f || {}), write: (b) => rpc('write', Array.from(b)), getPacketLast: (n) => rpc('last', n),
    setGuidedModeWP: (p) => rpc('goto', p.lat, p.lng ?? p.lon, p.alt), getWPs: () => rpc('getMission'), setWPs: (l) => rpc('setMission', l.map((w) => ({ ...w, command: w.command === undefined ? 16 : cmd(w.command) }))),
  });
  const cbs = new Map(); let n = 0;
  const add = (fn, ms, rep, a) => { if (typeof fn !== 'function') throw new TypeError('function expected'); const id = ++n; cbs.set(id, { fn, rep, a }); timer(id, Number(ms) || 0, rep); return id; };
  const setTimeout = (fn, ms, ...a) => add(fn, ms, false, a); const setInterval = (fn, ms, ...a) => add(fn, ms, true, a); const clear = (id) => { cbs.delete(id); untimer(id); };
  const subs = []; const acts = new Map(); const keys = new Map();
  const mp = Object.freeze({
    log: print, toast: (t, type) => event(JSON.stringify({ type: 'toast', text: text(t), kind: String(type || '') })), show: (t) => event(JSON.stringify({ type: 'show', text: text(t) })),
    action: (label, fn) => { acts.set(String(label), fn); event(JSON.stringify({ type: 'actions', list: [...acts.keys()] })); },
    key: (combo, fn) => { keys.set(String(combo).toLowerCase().replace(/\\s/g, ''), fn); event(JSON.stringify({ type: 'keys', list: [...keys.keys()] })); },
    on: (ev, a, b) => { const fn = b || a; const names = b ? [].concat(a) : null; if (typeof fn !== 'function') throw new TypeError('function expected'); subs.push({ ev, names, fn }); event(JSON.stringify({ type: 'subs', list: subs.filter((s) => s.ev === 'message').flatMap((s) => s.names || ['*']) })); },
    every: (ms, fn) => setInterval(fn, ms), load: (k) => rpc('load', k), save: (k, v) => rpc('save', k, v), links: () => rpc('links'), sendTo: (link, nme, f) => rpc('sendTo', link, nme, f || {}), forward: (link, raw) => rpc('forward', link, raw),
  });
  const g = { cs, MAV, Script, MAV_CMD, print, console: Object.freeze({ log: print, info: print, warn: print, error: (...a) => out(a.map(text).join(' '), true) }), setTimeout, setInterval, clearTimeout: clear, clearInterval: clear };
  if (mode === 'plugin') g.mp = mp;
  for (const k of Object.keys(g)) Object.defineProperty(globalThis, k, { value: g[k], enumerable: true });
  return {
    fire(id) { const c = cbs.get(id); if (!c) return; if (!c.rep) cbs.delete(id); c.fn(...c.a); },
    event(json) { const m = JSON.parse(json); if (m.type === 'action') { const f = acts.get(m.label); if (f) f(); } else if (m.type === 'key') { const f = keys.get(m.combo); if (f) f(); } else for (const s of subs) if (s.ev === m.type && (!s.names || s.names.includes(m.data.name))) s.fn(m.data); },
  };
})`;

const ctx = vm.createContext(Object.create(null), { name, codeGeneration: { strings: false, wasm: false } });
hooks = vm.runInContext(BOOT, ctx, { filename: 'tl-api.js' })(call, out, sleep, timer, untimer, event, consts, mode);
if (mode === 'plugin') parentPort.on('message', (m) => guard(() => hooks.event(m)));
try {
  vm.runInContext(code, ctx, { filename: name });
  parentPort.postMessage({ ready: true });
} catch (e) { report(e); process.exitCode = 1; if (mode === 'plugin') process.exit(1); }
