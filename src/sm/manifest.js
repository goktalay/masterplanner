'use strict';

// ArduPilot yazılım listesi (firmware.ardupilot.org/manifest.json.gz). Kaynak: Mission Planner ExtLibs/ArduPilot/APFirmware.cs + FirmwareFilter.cs.
// Liste çok büyüktür; ayrı iş parçacığında açılıp küçük bir dizine çevrilir (buildIndex) ve diske yazılır.
//   dizin satırı: { b: board_id, t: araç türü, p: platform, f: biçim, u: adres, v: sürüm, c: kanal (OFFICIAL|BETA|DEV|STABLE-x.y.z…), l: güncel mi, usb: [], bl: [], g: git, m: marka }

const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const MANIFEST_URL = 'https://firmware.ardupilot.org/manifest.json.gz';
const PERIPH_URL = 'https://raw.githubusercontent.com/CubePilot/periph-manifest/main/manifest.json';

// Araç türleri: Mission Planner'daki sırayla; notes = sürüm notları dosyası
const TYPES = {
  Copter: { dir: 'ArduCopter', notes: 'ReleaseNotes.txt' }, HELICOPTER: { dir: 'ArduCopter', notes: 'ReleaseNotes.txt' }, FIXED_WING: { dir: 'ArduPlane', notes: 'ReleaseNotes.txt' },
  GROUND_ROVER: { dir: 'Rover', notes: 'ReleaseNotes.txt' }, SUBMARINE: { dir: 'ArduSub', notes: 'ReleaseNotes.txt' }, ANTENNA_TRACKER: { dir: 'AntennaTracker', notes: 'ReleaseNotes.txt' },
};
const notesUrl = (type) => (TYPES[type] ? `https://raw.githubusercontent.com/ArduPilot/ardupilot/master/${TYPES[type].dir}/${TYPES[type].notes}` : null);

const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
function buildIndex(json) {
  if (!json || !Array.isArray(json.firmware)) throw Object.assign(new Error('manifest'), { code: 'bad_file' });
  const rows = [];
  for (const f of json.firmware) {
    if (!f || typeof f.url !== 'string' || !/^https?:\/\//.test(f.url)) continue;
    rows.push({ b: Number(f.board_id) || 0, t: String(f['mav-type'] || f.vehicletype || ''), p: String(f.platform || ''), f: String(f.format || ''), u: f.url, v: String(f['mav-firmware-version'] || ''), c: String(f['mav-firmware-version-type'] || ''), l: Number(f.latest) ? 1 : 0,
      usb: arr(f.USBID).map((x) => x.toLowerCase()), bl: arr(f.bootloader_str), g: String(f['git-sha'] || '').slice(0, 10), m: String(f.brand_name || '') });
  }
  return rows;
}
const readManifest = (file) => { const b = fs.readFileSync(file); return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b).toString('utf8')); };

// Dosyalar → dizin dosyası; iş parçacığında (pencere donmasın), açılamazsa burada
function indexFiles(files, out) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    let w;
    try { w = new Worker(path.join(__dirname, 'manifest.js'), { workerData: { smManifest: true, files, out } }); } catch (e) { reject(e); return; }
    let answer = null;
    w.once('message', (m) => { answer = m; });
    w.once('error', reject);
    w.once('exit', () => { if (answer && answer.ok) resolve(answer.count); else reject(Object.assign(new Error((answer && answer.detail) || 'worker'), { code: 'bad_file' })); });
  });
}
function writeIndex(files, out) {
  const rows = files.flatMap((f, i) => { try { return buildIndex(readManifest(f)); } catch (e) { if (i === 0) throw e; return []; } }); // ek listeler isteğe bağlı
  fs.writeFileSync(`${out}.part`, JSON.stringify(rows));
  fs.renameSync(`${out}.part`, out);
  return rows.length;
}

// "4.5.7" > "4.5.7-beta1"? Sürüm karşılaştırma: sayılar sırayla
function compareVersions(a, b) {
  const p = (s) => (String(s).match(/\d+/g) || []).map(Number);
  const x = p(a); const y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

const bare = (s) => String(s || '').replace(/-bl$/i, '').replace(/[\s_]+$/, '');
const usbKey = (vid, pid) => (vid && pid ? `0x${String(vid).padStart(4, '0')}/0x${String(pid).padStart(4, '0')}`.toLowerCase() : '');
const FLASHABLE = new Set(['apj', 'px4']);

// USB'den görünen karta uyan platformlar. port: { vendorId, productId, pnpId, friendlyName, manufacturer }
//   ad eşleşmesi (kart adını USB ürün adında bildirir: "CubeOrange", "CubeOrange-BL") → kesin; yoksa VID/PID → aday listesi
function matchBoard(rows, port) {
  const names = new Set();
  const pnp = String(port.pnpId || '');
  const m = /^usb-(.+?)_([^_]+(?:_[^_]+)*?)_[0-9A-Za-z]+-if\d+/.exec(pnp); // Linux: usb-<üretici>_<ürün>_<seri>-if00
  if (m) { names.add(m[2]); names.add(`${m[1]}_${m[2]}`); }
  for (const s of [port.friendlyName, port.product]) if (s) names.add(String(s).replace(/\s*\((?:COM|tty)[^)]*\)\s*$/i, ''));
  const want = new Set([...names].map((s) => bare(s).toLowerCase()).filter(Boolean));
  const raw = pnp.toLowerCase();
  const byName = new Set(); const byUsb = new Set();
  const key = usbKey(port.vendorId, port.productId);
  for (const r of rows) {
    if (!FLASHABLE.has(r.f) || !r.b) continue;
    const pl = r.p.toLowerCase();
    if (want.has(pl) || r.bl.some((x) => want.has(bare(x).toLowerCase())) || (pl.length > 3 && (raw.includes(`_${pl}_`) || raw.includes(`_${pl}-bl_`)))) byName.add(r.p);
    else if (key && r.usb.includes(key)) byUsb.add(r.p);
  }
  return { exact: byName.size > 0, platforms: [...(byName.size ? byName : byUsb)].sort(), bootloader: [...names].some((s) => /-bl$/i.test(s)) || /-bl_/i.test(pnp) };
}

const isChannel = (r, ch) => (ch === 'stable' ? r.c === 'OFFICIAL' : ch === 'beta' ? r.c === 'BETA' : ch === 'dev' ? r.c === 'DEV' : true);

// Karta ve kanala uygun en yeni yazılım, araç türü başına bir tane
function latestFor(rows, { platform, boardId, channel = 'stable' }) {
  const best = {};
  for (const r of rows) {
    if (!FLASHABLE.has(r.f) || !TYPES[r.t] || !isChannel(r, channel)) continue;
    if (platform ? r.p !== platform : boardId ? r.b !== boardId : true) continue;
    const o = best[r.t];
    const d = o ? compareVersions(r.v, o.v) : 1;
    if (d > 0 || (d === 0 && r.l > o.l) || (d === 0 && r.l === o.l && r.f === 'apj' && o.f !== 'apj')) best[r.t] = r;
  }
  return Object.keys(TYPES).filter((k) => best[k]).map((k) => best[k]);
}

// "Bütün sürümler": süzgeçler + her alan için kalan seçenekler
function query(rows, { platform = '', type = '', channel = '', format = '', text = '', flashable = true, limit = 300 } = {}) {
  const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
  const tests = {
    platform: (r) => !platform || r.p === platform, type: (r) => !type || r.t === type, channel: (r) => !channel || r.c === channel, format: (r) => !format || r.f === format,
    base: (r) => (!flashable || (FLASHABLE.has(r.f) && r.b)) && words.every((w) => `${r.p} ${r.t} ${r.v} ${r.c} ${r.m} ${r.g} ${r.b}`.toLowerCase().includes(w)),
  };
  const options = { platform: new Set(), type: new Set(), channel: new Set(), format: new Set() };
  const out = [];
  for (const r of rows) {
    if (!tests.base(r)) continue;
    const ok = { platform: tests.platform(r), type: tests.type(r), channel: tests.channel(r), format: tests.format(r) };
    const failed = Object.keys(ok).filter((k) => !ok[k]);
    if (!failed.length) out.push(r);
    const col = { platform: 'p', type: 't', channel: 'c', format: 'f' };
    for (const k of Object.keys(options)) if (!failed.length || (failed.length === 1 && failed[0] === k)) options[k].add(r[col[k]]);
  }
  out.sort((a, b) => compareVersions(b.v, a.v) || a.p.localeCompare(b.p) || a.t.localeCompare(b.t));
  const opt = {}; for (const k of Object.keys(options)) opt[k] = [...options[k]].filter(Boolean).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  return { total: out.length, rows: out.slice(0, limit), options: opt };
}

const platforms = (rows) => { const m = new Map(); for (const r of rows) if (FLASHABLE.has(r.f) && r.b && !m.has(r.p)) m.set(r.p, { platform: r.p, boardId: r.b, brand: r.m }); return [...m.values()].sort((a, b) => a.platform.localeCompare(b.platform, 'en', { sensitivity: 'base' })); };

// Linux SITL ikilisi (Mission Planner BundledPath/manifest yolu)
function sitlRow(rows, { arch, type, channel }) {
  const platform = arch === 'x64' ? 'SITL_x86_64_linux_gnu' : 'SITL_arm_linux_gnueabihf';
  let best = null;
  for (const r of rows) if (r.p === platform && r.t === type && isChannel(r, channel) && (!best || compareVersions(r.v, best.v) > 0 || (compareVersions(r.v, best.v) === 0 && r.l > best.l))) best = r;
  return best;
}

module.exports = { MANIFEST_URL, PERIPH_URL, TYPES, notesUrl, buildIndex, indexFiles, writeIndex, compareVersions, matchBoard, latestFor, query, platforms, sitlRow, usbKey };

const wt = require('worker_threads');
if (!wt.isMainThread && wt.workerData && wt.workerData.smManifest) {
  try { wt.parentPort.postMessage({ ok: true, count: writeIndex(wt.workerData.files, wt.workerData.out) }); } catch (e) { wt.parentPort.postMessage({ ok: false, detail: String((e && e.message) || e) }); }
}
