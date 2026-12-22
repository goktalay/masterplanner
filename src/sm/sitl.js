'use strict';

// ArduPilot SITL: adresler, dosyalar, komut satırı, öntanımlı parametreler, sürü planı ve süreç yöneticisi.
// Kaynak: Mission Planner GCSViews/SITL.cs.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const BASE = 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/';
const VEHICLEINFO_URL = 'https://firmware.ardupilot.org/Tools/MissionPlanner/vehicleinfo.py';
const AUTOTEST_URL = 'https://raw.githubusercontent.com/ArduPilot/ardupilot/master/Tools/autotest/';
const CYGWIN = ['cygatomic-1.dll', 'cyggcc_s-1.dll', 'cyggcc_s-seh-1.dll', 'cyggomp-1.dll', 'cygiconv-2.dll', 'cygintl-8.dll', 'cygquadmath-0.dll', 'cygssp-0.dll', 'cygstdc++-6.dll', 'cygwin1.dll'];
const PORT = 5760;
const HOME = { lat: -35.3633515, lon: 149.1652412, alt: 584, heading: 353 };

// kind → Windows dosyası, kararlı sürüm klasörü, manifest türü, vehicleinfo anahtarı, modeller (ilk = öntanımlı)
const KINDS = {
  copter: { file: 'ArduCopter.elf', stable: 'CopterStable', type: 'Copter', info: 'ArduCopter', models: ['+', 'x', 'quad', 'hexa', 'octa', 'tri', 'y6', 'copter', 'firefly', 'singlecopter', 'coaxcopter', 'balloon', 'calibration', 'xplane', 'flightaxis', 'gazebo', 'last_letter', 'crrcsim', 'jsbsim'] },
  plane: { file: 'ArduPlane.elf', stable: 'PlaneStable', type: 'FIXED_WING', info: 'ArduPlane', models: ['plane', 'quadplane', 'plane-3d', 'plane-jet', 'firefly', 'xplane', 'flightaxis', 'gazebo', 'last_letter', 'crrcsim', 'jsbsim', 'calibration'] },
  rover: { file: 'ArduRover.elf', stable: 'RoverStable', type: 'GROUND_ROVER', info: 'Rover', models: ['rover', 'rover-skid', 'sailboat', 'motorboat', 'morse-rover', 'gazebo', 'calibration'] },
  heli: { file: 'ArduHeli.elf', stable: 'CopterStable', type: 'HELICOPTER', info: 'Helicopter', models: ['heli', 'heli-dual', 'heli-compound', 'xplane-heli', 'flightaxis'] },
  sub: { file: 'ArduSub.elf', stable: 'SubStable', type: 'SUBMARINE', info: 'ArduSub', models: ['vectored', 'vectored_6dof', 'gazebo'] },
};
// Masaüstünde başka bir uçuş benzetim programı isteyen modeller
const EXTERNAL = new Set(['xplane', 'xplane-heli', 'flightaxis', 'gazebo', 'last_letter', 'crrcsim', 'jsbsim', 'morse-rover']);

function windowsUrls(kind, channel) {
  const k = KINDS[kind];
  const dir = channel === 'stable' ? `${BASE}${k.stable}/` : channel === 'beta' ? `${BASE}Beta/` : BASE;
  return { exe: dir + k.file, dlls: CYGWIN.map((d) => ({ name: d, url: dir + encodeURIComponent(d).replace(/%2B/g, '+') })) };
}

// Kabuk gibi böl: boşluk ayırır, tırnak birleştirir
function splitArgs(text) {
  const out = []; let cur = ''; let q = ''; let has = false;
  for (const c of String(text || '')) {
    if (q) { if (c === q) q = ''; else cur += c; } else if (c === '"' || c === "'") { q = c; has = true; } else if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; } else cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}

const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
function homeArg(h) { return [num(h.lat, HOME.lat).toFixed(7), num(h.lon, HOME.lon).toFixed(7), num(h.alt, 0).toFixed(2), ((num(h.heading, 0) % 360) + 360) % 360].join(','); }

function buildArgs({ model, home, speed = 1, defaults = [], extra = '', wipe = false, instance = 0, serial2 = null }) {
  const a = [`-M${model}`, `-O${homeArg(home)}`, `-s${num(speed, 1)}`, '--instance', String(instance), '--serial0', 'tcp:0'];
  if (serial2) a.push('--serial2', serial2);
  if (defaults.length) a.push('--defaults', defaults.join(','));
  a.push(...splitArgs(extra));
  if (wipe) a.push('--wipe');
  return a;
}

// Sürü: her araç başlangıç yönünde 4 m arayla. chain → tek hat (hepsi 5760 üzerinden), değilse araç başına bir kapı.
function planSwarm({ count = 1, home, chain = false, spacing = 4 }) {
  const n = Math.max(1, Math.min(50, Math.round(num(count, 1))));
  const hdg = (num(home.heading, 0) * Math.PI) / 180;
  return Array.from({ length: n }, (_, i) => {
    const d = i * spacing;
    return { instance: i, sysid: i + 1, port: PORT + 10 * i,
      home: { ...home, lat: home.lat + (d * Math.cos(hdg)) / 111319.5, lon: home.lon + (d * Math.sin(hdg)) / (111319.5 * Math.cos((home.lat * Math.PI) / 180)) },
      serial2: chain && i < n - 1 ? `tcpclient:127.0.0.1:${PORT + 12 + 10 * i}` : null };
  });
}
const identity = (sysid) => ['SERIAL0_PROTOCOL 2', 'SERIAL1_PROTOCOL 2', `SYSID_THISMAV ${sysid}`, `MAV_SYSID ${sysid}`, 'SIM_TERRAIN 0', 'TERRAIN_ENABLE 0', 'SCHED_LOOP_RATE 50', 'SIM_RATE_HZ 400', 'SIM_DRIFT_SPEED 0', 'SIM_DRIFT_TIME 0', ''].join('\n');

// ---- vehicleinfo.py: Python sözlüğünü oku ----
function parsePyDict(text) {
  const s = String(text); let i = s.indexOf('{');
  const bad = () => Object.assign(new Error('vehicleinfo'), { code: 'bad_file' });
  if (i < 0) throw bad();
  const ws = () => { for (;;) { while (/\s/.test(s[i] || '')) i++; if (s[i] === '#') { while (i < s.length && s[i] !== '\n') i++; } else return; } };
  const str = () => { let out = ''; for (;;) { const q = s[i]; if (q !== '"' && q !== "'") return out; i++; while (s[i] !== q) { if (i >= s.length) throw bad(); if (s[i] === '\\') i++; out += s[i++]; } i++; ws(); } };
  const val = () => {
    ws();
    const c = s[i];
    if (c === '{') { i++; const o = {}; for (;;) { ws(); if (s[i] === '}') { i++; return o; } const k = String(val()); ws(); if (s[i++] !== ':') throw bad(); o[k] = val(); ws(); if (s[i] === ',') i++; else if (s[i] !== '}') throw bad(); } }
    if (c === '[' || c === '(') { const end = c === '[' ? ']' : ')'; i++; const a = []; for (;;) { ws(); if (s[i] === end) { i++; return a; } a.push(val()); ws(); if (s[i] === ',') i++; else if (s[i] !== end) throw bad(); } }
    if (c === '"' || c === "'") return str();
    const m = /^[\w.+-]+/.exec(s.slice(i, i + 80));
    if (!m) throw bad();
    i += m[0].length;
    return m[0] === 'True' ? true : m[0] === 'False' ? false : m[0] === 'None' ? null : Number.isNaN(Number(m[0])) ? m[0] : Number(m[0]);
  };
  return val();
}
const infoFrames = (info, kind) => { const v = info && info[KINDS[kind].info]; return (v && v.frames) || {}; };
// Modelin öntanımlı parametre dosyaları (autotest klasörüne göre)
function defaultFiles(info, kind, model) {
  const fr = infoFrames(info, kind)[model];
  const f = fr && fr.default_params_filename;
  return (Array.isArray(f) ? f : f ? [f] : []).map(String).filter((x) => /^[\w./+-]+$/.test(x) && !x.includes('..') && !x.startsWith('/'));
}

// ---- Süreçler ----
// Bir SITL süreci: çıktısını satır satır iletir; kapıyı açtığını bildirince (ya da 2 sn sonra yaşıyorsa) hazır sayılır.
function launch({ exe, args, cwd, env, readyMs = 2000, onLine, onExit, onSpawn }) {
  fs.mkdirSync(cwd, { recursive: true });
  return new Promise((resolve) => {
    let child; let done = false; let tail = ''; const last = [];
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => finish({ ok: true, child }), readyMs);
    try { child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { finish({ ok: false, error: 'start_failed', detail: e.message }); return; }
    if (onSpawn) onSpawn(child);
    const line = (l) => { last.push(l); if (last.length > 5) last.shift(); onLine(l); if (/waiting for connection|bind port \d+ for/i.test(l)) setTimeout(() => finish({ ok: true, child }), 100); };
    const feed = (d) => { tail += d.toString('utf8'); const parts = tail.split(/\r?\n/); tail = parts.pop().slice(-4000); for (const p of parts) line(p); };
    child.stdout.on('data', feed); child.stderr.on('data', feed);
    child.on('error', (e) => { finish({ ok: false, error: 'start_failed', detail: e.message }); });
    child.on('close', (code, signal) => { if (tail) line(tail); finish({ ok: false, error: 'exited', detail: `${last.join(' · ') || ''} (${signal || code})`.trim() }); onExit(code, signal); });
  });
}
function stopChild(child, ms = 1500) {
  if (!child || child.exitCode !== null || child.signalCode) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* yok */ } }, ms);
    child.once('close', () => { clearTimeout(t); resolve(); });
    try { child.kill(); } catch { clearTimeout(t); resolve(); }
  });
}

module.exports = { KINDS, EXTERNAL, CYGWIN, PORT, HOME, BASE, VEHICLEINFO_URL, AUTOTEST_URL, windowsUrls, splitArgs, homeArg, buildArgs, planSwarm, identity, parsePyDict, infoFrames, defaultFiles, launch, stopChild };
