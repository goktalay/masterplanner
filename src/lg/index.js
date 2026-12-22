'use strict';

// Kayıt klasörü dizini: dosyaları bulur, her birinin özetini (süre, mesafe, araç, küçük iz) çıkarır. Kaynak: Mission Planner Log/LogIndex.cs
const fs = require('fs');
const path = require('path');
const { openLog } = require('./open');
const F = require('./flight');

const EXT = /\.(tlog|rlog|bin|log|ulg)$/i;
async function scan(dir, depth = 5) {
  const out = []; const walk = async (d, k) => { let l; try { l = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; } for (const e of l) { const p = path.join(d, e.name); if (e.isDirectory()) { if (k > 0 && !e.name.startsWith('.')) await walk(p, k - 1); } else if (e.isFile() && EXT.test(e.name)) { try { const s = await fs.promises.stat(p); out.push({ path: p, name: e.name, folder: path.relative(dir, d), size: s.size, mtime: s.mtimeMs, ext: path.extname(e.name).slice(1).toLowerCase() }); } catch { /* silinmiş */ } } } };
  await walk(dir, depth); return out.sort((a, b) => b.mtime - a.mtime);
}

// Küçük harita için izden en çok n nokta, 0…1 kutusuna ölçekli
function thumb(tr, n = 80) {
  const m = tr.t.length; if (m < 2) return null; const st = Math.max(1, Math.ceil(m / n)); const k = Math.cos(tr.lat[0] * Math.PI / 180); const p = []; for (let i = 0; i < m; i += st) p.push([tr.lng[i] * k, -tr.lat[i]]); const xs = p.map((q) => q[0]); const ys = p.map((q) => q[1]); const x0 = Math.min(...xs); const y0 = Math.min(...ys); const s = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 2e-5); const ox = (1 - (Math.max(...xs) - x0) / s) / 2; const oy = (1 - (Math.max(...ys) - y0) / s) / 2;
  return p.map(([x, y]) => [Number(((x - x0) / s + ox).toFixed(3)), Number(((y - y0) / s + oy).toFixed(3))]);
}
async function summarize(file, opts) {
  const log = await openLog(file, opts); const s = F.stats(log); const tr = F.track(log);
  return { kind: log.kind, vehicle: log.vehicle, firmware: log.firmware, sysid: log.info.sysid ?? log.param('SYSID_THISMAV') ?? log.param('MAV_SYSID') ?? null, start: s.start, duration: s.duration, airTime: s.airTime, distance: s.distance, maxAlt: s.maxAlt, cam: s.cam, home: s.home, thumb: thumb(tr) };
}
// Aynı uçuştan üretilmiş yan dosyalar (MP: .kml, .gpx, .param…)
async function companions(file) { const p = path.parse(file); const l = await fs.promises.readdir(p.dir); return l.filter((n) => n !== p.base && (n.startsWith(`${p.base}.`) || (path.parse(n).name === p.name && /\.(kml|kmz|gpx|param|waypoints|csv|mat|jpg)$/i.test(n)))).map((n) => path.join(p.dir, n)); }

module.exports = { scan, summarize, thumb, companions, EXT };
