'use strict';

// Kayıt dosyası araçları (Mission Planner temp.cs Ctrl+F penceresi): bölme (DFLogBuffer.SplitLog), RTCM ayıklama (but_gpsinj),
// DashWare CSV (DashWare.cs), türe göre klasörleme (LogSort.cs), iz haritası (LogMap.cs), parametre geri yükleme (but_paramrestore).
const fs = require('fs');
const path = require('path');
const { eachFrame, Framer } = require('./tlog');
const { eachRecord } = require('./dfraw');
const { openLog, detect } = require('./open');
const E = require('./export');
const F = require('./flight');
const IX = require('./index');
const { ENUMS } = require('../mav/mavlink');

const fail = (code, m) => Object.assign(new Error(m || code), { code });
const headOf = (file) => { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(512); return b.subarray(0, fs.readSync(fd, b, 0, 512, 0)); } finally { fs.closeSync(fd); } };

// ---- Eşit boyda parçalara bölme. DataFlash'ta her parçanın başına dosyanın bütün FMT/FMTU/UNIT/MULT kayıtları konur; parça kendi başına açılır ----
async function split(file, dir, pieces, { onProgress } = {}) {
  const n = Math.round(Number(pieces)); if (!(n >= 2 && n <= 100)) throw fail('bad_range'); const kind = detect(headOf(file), file); if (kind !== 'bin' && kind !== 'tlog') throw fail('unsupported');
  const size = fs.statSync(file).size; const base = path.parse(file).name; const names = Array.from({ length: n }, (_, i) => path.join(dir, `${base}_split${i}${path.extname(file)}`)); const old = names.find((f) => fs.existsSync(f)); if (old) throw fail('exists', path.basename(old));
  const head = []; const meta = new Set([128]);
  if (kind === 'bin') await eachRecord(file, (type, b, p, len, def) => { if (def && /^(FMTU|UNIT|MULT)$/.test(def.name)) meta.add(def.type); if (meta.has(type)) head.push(Buffer.from(b.subarray(p, p + len))); }, { onProgress: (q) => onProgress && onProgress(q / 2) });
  const H = Buffer.concat(head); const fds = []; const made = []; let cur = -1; let q = []; let qn = 0; const flush = () => { if (qn) { fs.writeSync(fds[cur], Buffer.concat(q)); q = []; qn = 0; } };
  const put = (at, b) => { const k = Math.min(n - 1, Math.floor(at / (size / n))); while (cur < k) { if (cur >= 0) flush(); cur++; fds[cur] = fs.openSync(names[cur], 'wx'); made.push(names[cur]); if (H.length) fs.writeSync(fds[cur], H); } q.push(b); qn += b.length; if (qn > 1048576) flush(); };
  try {
    if (kind === 'bin') await eachRecord(file, (type, b, p, len, def, at) => { if (!meta.has(type)) put(at, Buffer.from(b.subarray(p, p + len))); }, { onProgress: (v) => onProgress && onProgress(0.5 + v / 2) });
    else { let at = 0; await eachFrame(file, (t, b, s, e) => { put(at, Buffer.from(b.subarray(s - 8, e))); at += e - s + 8; }, { onProgress }); }
    if (cur < 0) throw fail('bad_log'); flush();
  } catch (e) { for (const fd of fds) try { fs.closeSync(fd); } catch { /* kapalı */ } for (const f of made) fs.rmSync(f, { force: true }); throw e; }
  for (const fd of fds) fs.closeSync(fd); return { files: made };
}

// ---- Yer istasyonunun gönderdiği GPS düzeltme verisi (GPS_INJECT_DATA, GPS_RTCM_DATA) ham akış olarak ----
async function rtcm(file, out, { onProgress } = {}) {
  const parts = []; let bytes = 0; let count = 0;
  await eachFrame(file, (t, b, s, e, def, p, n) => { const inj = def && def.name === 'GPS_INJECT_DATA'; if (!inj && !(def && def.name === 'GPS_RTCM_DATA')) return; const pay = Buffer.alloc(def.length); b.copy(pay, 0, p, p + n); const o = inj ? 3 : 2; const len = Math.min(pay[o - 1], def.length - o); parts.push(pay.subarray(o, o + len)); bytes += len; count++; }, { onProgress });
  if (!bytes) throw fail('no_rtcm'); fs.writeFileSync(out, Buffer.concat(parts)); return { path: out, bytes, count };
}

// ---- DashWare: tek satırda bir ileti, sütunlar İLETİ_Alan; ilk sütun GLOBAL_TimeMS ----
function dashware(log, file, { types, onProgress } = {}) {
  if (log.kind !== 'df') throw fail('df_only'); const want = types && types.length ? new Set(types) : null; const cols = new Map(); let n = 1; const head = ['GLOBAL_TimeMS'];
  for (const T of log.list) { if (T.name === 'FMT' || (want && !want.has(T.name))) continue; const g = E.groupCols(T); cols.set(T.id, { at: n, g }); for (const c of g) head.push(`${T.name}_${c[0].arr || c[0].name}`); n += g.length; }
  if (!cols.size) throw fail('no_message'); const next = new Uint32Array(log.list.length); const total = log.count;
  return E.write(file, (o) => { o.w(`${head.join(',')},\r\n`); for (let s = 0; s < total; s++) { const T = log.list[log.order.a[s]]; const r = next[T.id]++; const c = cols.get(T.id); if (c) o.w(`${Number((T.times()[r] * 1000).toFixed(3))}${','.repeat(c.at)}${c.g.map((q) => (q.length > 1 ? E.cell(q.map((f) => E.val(T, r, f)).join(' ')) : q[0].type === 'str' ? E.cell(T.text(r, q[0]).trim()) : E.val(T, r, q[0]))).join(',')}${','.repeat(n - c.at - c.g.length + 1)}\r\n`); if (onProgress && !(s & 65535)) onProgress(s / total); } });
}

// ---- Klasörleme: [SITL/]TÜR/sysid[/kart no]; ≤1 KB → SMALL, kalp atışı yok → BAD ----
const typeName = (t) => String(ENUMS.MAV_TYPE[t] || `TYPE_${t}`).replace(/^MAV_TYPE_/, '');
async function whoTlog(file) {
  // Mission Planner gibi 100 kalp atışından sonra durur
  const hb = []; let sim = false; let brd = 0;
  const f = new Framer((t, b, s, e, def, p, n, sys, comp) => { if (!def || comp === 190) return; if (def.name === 'SIMSTATE' || def.name === 'HIL_CONTROLS') sim = true; else if (def.name === 'HEARTBEAT') hb.push({ sys, type: b[p + 4] }); else if (def.name === 'PARAM_VALUE' && n >= 20 && b.toString('latin1', p + 8, p + 24).replace(/\0.*$/s, '') === 'BRD_SERIAL_NUM') brd = Math.trunc(b.readFloatLE(p)); });
  const st = fs.createReadStream(file, { highWaterMark: 1048576 }); for await (const c of st) { f.push(c); if (hb.length > 100) break; } f.end(); if (!hb.length) return null;
  const v = hb.filter((h) => h.type !== 5 && h.type !== 6).pop() || hb[hb.length - 1]; return { sim, type: typeName(v.type), sysid: v.sys, brd };
}
async function whoDf(file) {
  const log = await openLog(file); const T = log.tables.get('SIM'); const id = Math.trunc(log.param('SYSID_THISMAV') ?? log.param('MAV_SYSID') ?? 0) >>> 0; const fr = String(log.info.frame || '').toLowerCase();
  const type = { copter: fr.includes('hexa') ? 'HEXAROTOR' : fr.includes('octo') ? 'OCTOROTOR' : fr.includes('heli') ? 'HELICOPTER' : 'QUADROTOR', plane: 'FIXED_WING', rover: 'GROUND_ROVER', sub: 'SUBMARINE', tracker: 'ANTENNA_TRACKER', blimp: 'AIRSHIP' }[log.vehicle] || null;
  return { sim: !!(T && T.n), type, sysid: id, brd: Math.trunc(log.param('BRD_SERIAL_NUM') ?? 0) };
}
async function sortPlan(dir, { skip = [], onProgress } = {}) {
  const files = (await IX.scan(dir)).filter((f) => f.ext !== 'ulg' && !skip.includes(f.path)); const plan = []; const taken = new Set(); let k = 0;
  for (const f of files) {
    let to = null; let why = null;
    if (f.size <= 1024) to = 'SMALL'; else { let w = null; try { const kind = detect(headOf(f.path), f.path); w = kind === 'tlog' ? await whoTlog(f.path) : await whoDf(f.path); } catch { w = null; } if (!w) { if (/^(tlog|rlog)$/.test(f.ext)) to = 'BAD'; else why = 'unreadable'; } else if (!w.type || (!w.sim && !w.sysid)) why = 'unknown'; else to = path.join(...(w.sim ? ['SITL'] : []), w.type, String(w.sysid), ...(w.brd ? [String(w.brd)] : [])); }
    if (to && path.join(dir, to) === path.dirname(f.path)) { to = null; why = 'placed'; }
    const moves = []; if (to) for (const p of [f.path, ...(await IX.companions(f.path)).filter((q) => !IX.EXT.test(q))]) { const d = path.join(dir, to, path.basename(p)); if (fs.existsSync(d) || taken.has(d)) { if (p === f.path) { why = 'exists'; break; } continue; } moves.push([p, d]); }
    if (why === 'exists') moves.length = 0; for (const m of moves) taken.add(m[1]);
    plan.push({ name: path.relative(dir, f.path), size: f.size, to, why, moves }); k++; if (onProgress) onProgress(k / files.length);
  }
  return plan;
}
// Var olan dosyanın üzerine hiçbir zaman yazılmaz (link hedef varsa hata verir)
function moveNew(from, to) { fs.mkdirSync(path.dirname(to), { recursive: true }); try { fs.linkSync(from, to); } catch (e) { if (e.code === 'EEXIST') throw e; if (fs.existsSync(to)) throw fail('exists'); fs.renameSync(from, to); return; } fs.unlinkSync(from); }
function sortApply(plan) { let moved = 0; const failed = []; for (const p of plan) { let first = true; for (const [a, b] of p.moves) { try { moveNew(a, b); if (first) moved++; } catch { failed.push(path.basename(a)); if (first) break; } first = false; } } return { moved, failed }; }

// ---- Tek kaydın seyreltilmiş izi ----
async function trace(file, points = 600) { const log = await openLog(file); const tr = F.track(log); const s = F.stats(log); const m = tr.t.length; const pts = []; const k = Math.max(1, Math.ceil(m / points)); for (let i = 0; i < m; i += k) pts.push([tr.lng[i], tr.lat[i]]); if (m > 1 && (m - 1) % k) pts.push([tr.lng[m - 1], tr.lat[m - 1]]); return { points: pts, sim: log.tables.has('SIM') || log.tables.has('SIMSTATE') || log.tables.has('SIM_STATE'), vehicle: log.vehicle, start: s.start, duration: s.duration, distance: s.distance }; }

// ---- Parametre geri yükleme: önce ENABLE'lar (gizli gruplar açılsın), sonra hepsi; kimlik (_ID) parametreleri önce 0'lanır ----
//   set(ad, değer) → { ok }, get(ad) → değer | undefined
const near = (a, b) => a === b || Math.fround(a) === Math.fround(b);
async function restore(list, { set, get, cancelled = () => false, onProgress = () => {} }) {
  const enables = list.filter((p) => /enable/i.test(p.name)); const total = enables.length + list.length; let done = 0; let written = 0; let same = 0; const failed = []; const early = new Set();
  for (const p of enables) { if (cancelled()) return { cancelled: true, written, same, failed }; onProgress(done++ / total, p.name); const c = get(p.name); if (c !== undefined && near(c, p.value)) continue; const r = await set(p.name, p.value); if (r.ok) { written++; early.add(p.name); } else if (r.error === 'not_connected' || r.error === 'disconnected') return { error: r.error, written, same, failed }; }
  for (const p of list) {
    if (cancelled()) return { cancelled: true, written, same, failed }; onProgress(done++ / total, p.name); if (early.has(p.name)) continue; const c = get(p.name); if (c !== undefined && near(c, p.value)) { same++; continue; }
    if (/_id/i.test(p.name) && p.value !== 0) await set(p.name, 0); const r = await set(p.name, p.value); if (r.ok) written++; else if (r.error === 'not_connected' || r.error === 'disconnected') return { error: r.error, written, same, failed }; else failed.push(p.name);
  }
  onProgress(1, ''); return { written, same, failed };
}

module.exports = { split, rtcm, dashware, sortPlan, sortApply, trace, restore, typeName };
