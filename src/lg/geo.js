'use strict';

// Fotoğraf konumlama. Kaynak: Mission Planner GeoRefImageBase.cs / georefimage.cs.
//   photos(klasör) → [{ name, path, ms, lat… }]       points(log, 'cam'|'trig') → [{ t (UTC ms), lat, lng, alt, rel, roll, pitch, yaw }]
//   estimate(fotoğraflar, noktalar | iz) → { offset (sn), dropStart, dropEnd, spread }
//   match(log, fotoğraflar, seçenek) → [{ …foto, lat, lng, alt, rel, roll, pitch, yaw, sAlt, t } | { …foto, error }]
//   writeAll(sonuçlar, klasör, seçenek) → yazılan dosyalar

const fs = require('fs');
const path = require('path');
const F = require('./flight');
const { bisect } = require('./store');
const { haversine } = require('./expr');
const exif = require('./exif');
const { write, xml, cell } = require('./export');

const R = 6378137; const RAD = Math.PI / 180;

async function photos(dir, { onProgress } = {}) {
  const list = (await fs.promises.readdir(dir)).filter((n) => /\.(jpe?g|tiff?)$/i.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); const out = [];
  for (let i = 0; i < list.length; i++) {
    const p = path.join(dir, list[i]); const e = { name: list[i], path: p, ms: null, lat: null, lon: null, writable: /\.jpe?g$/i.test(list[i]) };
    try { const fd = await fs.promises.open(p, 'r'); const b = Buffer.alloc(262144); const { bytesRead } = await fd.read(b, 0, b.length, 0); await fd.close(); const x = exif.read(b.subarray(0, bytesRead)); e.ms = x.ms; e.lat = x.lat; e.lon = x.lon; e.width = x.width; e.height = x.height; } catch (err) { e.error = err.code || 'bad_image'; }
    out.push(e); if (onProgress && !(i % 20)) onProgress(i / list.length);
  }
  return out;
}

// CAM / TRIG / CAMERA_FEEDBACK olayları
function points(log, kind = 'cam') {
  const T = kind === 'trig' ? F.tb(log, 'TRIG') : F.tb(log, 'CAM') || F.tb(log, 'CAMERA_FEEDBACK'); if (!T) return []; const out = []; const ts = T.times();
  if (T.name === 'CAMERA_FEEDBACK') { for (let i = 0; i < T.n; i++) out.push({ t: T.value(i, 'time_usec') > 1e15 ? T.value(i, 'time_usec') / 1000 : log.utc0 + ts[i] * 1000, x: ts[i], lat: T.value(i, 'lat') * 1e-7, lng: T.value(i, 'lng') * 1e-7, alt: T.value(i, 'alt_msl'), rel: T.value(i, 'alt_rel'), roll: T.value(i, 'roll'), pitch: T.value(i, 'pitch'), yaw: T.value(i, 'yaw') }); return out; }
  const g = (i, ...n) => { const f = F.pick(T, n); return f ? T.value(i, f) : NaN; };
  for (let i = 0; i < T.n; i++) out.push({ t: log.utc0 === null ? NaN : log.utc0 + ts[i] * 1000, x: ts[i], lat: g(i, 'Lat'), lng: g(i, 'Lng'), alt: g(i, 'Alt'), gpsAlt: g(i, 'GPSAlt'), rel: g(i, 'RelAlt'), roll: g(i, 'R', 'Roll'), pitch: g(i, 'P', 'Pitch'), yaw: g(i, 'Y', 'Yaw') });
  return out;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
// Saat farkı = fotoğraf saati − kayıt saati (sn). CAM varsa aralıkların deseninden; yoksa fotoğraflar uçuşun içine düşecek en yakın çeyrek saat
function estimate(ph, pts, track, utc0) {
  const p = ph.filter((x) => x.ms !== null); if (!p.length) throw Object.assign(new Error('fotoğraf saati yok'), { code: 'no_time' });
  if (pts && pts.length >= 2 && p.length >= 2) {
    let best = null; const short = Math.min(p.length, pts.length); const max = Math.abs(p.length - pts.length) + Math.min(5, short >> 2);
    for (let s = -max; s <= max; s++) { const d = []; for (let i = 0; i < p.length; i++) { const q = pts[i + s]; if (q) d.push((p[i].ms - q.t) / 1000); } if (d.length < Math.max(2, short * 0.6)) continue; const m = median(d); const e = median(d.map((v) => Math.abs(v - m))) + (Math.max(...d) - Math.min(...d)) * 0.01 + (p.length - d.length) * 0.3 + Math.abs(s) * 1e-4; if (!best || e < best.e) best = { e, s, m, n: d.length }; }
    if (best) return { offset: Math.round(best.m * 10) / 10, dropStart: Math.max(0, best.s), dropEnd: Math.max(0, pts.length - p.length - best.s), spread: best.e, matched: best.n };
  }
  if (!track.t.length || utc0 === null) throw Object.assign(new Error('konum yok'), { code: 'no_track' });
  const a = utc0 + track.t[0] * 1000; const b = utc0 + track.t[track.t.length - 1] * 1000; const t0 = p[0].ms; const c = Math.round((median(p.map((x) => x.ms)) - (a + b) / 2) / 900000) * 900; let best = null;
  for (let k = -4; k <= 4; k++) { const o = c + k * 900; const n = p.filter((x) => x.ms - o * 1000 >= a && x.ms - o * 1000 <= b).length; if (!best || n > best.n || (n === best.n && Math.abs(k) < Math.abs(best.k))) best = { n, o, k }; }
  return { offset: best.n ? best.o : Math.round((t0 - a) / 1000), matched: best.n, dropStart: 0, dropEnd: 0, spread: null };
}

// İz üzerinde t (kayıt sn) anındaki konum; en yakın örnek pencereden uzaksa null
function locator(log, { window = 1 } = {}) {
  const tr = F.track(log); const A = F.attitude(log); const rf = log.kind === 'df' ? (F.tb(log, 'RFND') ? (F.tb(log, 'RFND').has('Dist1') ? F.tb(log, 'RFND').main('Dist1') : F.tb(log, 'RFND').has('Dist') ? F.tb(log, 'RFND').main('Dist') : null) : null) : F.tb(log, 'RANGEFINDER') ? F.tb(log, 'RANGEFINDER').main('distance') : null;
  const h = A && { r: { x: A.t, y: A.roll }, p: { x: A.t, y: A.pitch }, y: { x: A.t, y: A.yaw } };
  return (t) => {
    const n = tr.t.length; if (!n) return null; const j = bisect(tr.t, t); const a = Math.max(0, j - 1); const b = Math.min(n - 1, j); if (Math.min(Math.abs(tr.t[a] - t), Math.abs(tr.t[b] - t)) > window) return null;
    const d = tr.t[b] - tr.t[a]; const f = d > 0 && d < window * 4 ? Math.max(0, Math.min(1, (t - tr.t[a]) / d)) : Math.abs(tr.t[a] - t) <= Math.abs(tr.t[b] - t) ? 0 : 1; const mix = (y) => y[a] + (y[b] - y[a]) * f;
    return { x: t, lat: mix(tr.lat), lng: mix(tr.lng), alt: mix(tr.alt), rel: mix(tr.rel), roll: h ? F.hold(h.r, t) || 0 : 0, pitch: h ? F.hold(h.p, t) || 0 : 0, yaw: h ? F.hold(h.y, t) || 0 : 0, sAlt: rf ? F.hold(rf, t) || 0 : 0 };
  };
}

function match(log, ph, { mode = 'time', offset = 0, window = 1, dropStart = 0, dropEnd = 0, lagMs = 0, minShutter = 0.5, gpsAlt = false } = {}) {
  const loc = locator(log, { window }); const nn = (v) => (Number.isFinite(v) ? v : 0);
  if (mode === 'time') { if (log.utc0 === null) throw Object.assign(new Error('kayıtta GPS saati yok'), { code: 'no_time' }); return { warn: null, rows: ph.map((p) => { if (p.ms === null) return { ...p, error: 'no_time' }; const t = (p.ms - offset * 1000 - log.utc0) / 1000; const l = loc(t); return l ? { ...p, ...l, t: log.utc0 + t * 1000 } : { ...p, error: 'out_of_log' }; }) }; }
  let pts = points(log, mode); if (!pts.length) throw Object.assign(new Error('ileti yok'), { code: mode === 'trig' ? 'no_trig' : 'no_cam' });
  const all = pts.length; const keep = []; for (const p of pts) if (!keep.length || p.x - keep[keep.length - 1].x >= minShutter) keep.push(p); pts = keep.slice(dropStart, keep.length - dropEnd || undefined);
  const rows = ph.map((p, i) => {
    const c = pts[i]; if (!c) return { ...p, error: 'no_event' }; let l = { x: c.x, lat: c.lat, lng: c.lng, alt: gpsAlt && Number.isFinite(c.gpsAlt) ? c.gpsAlt : c.alt, rel: nn(c.rel), roll: nn(c.roll), pitch: nn(c.pitch), yaw: nn(c.yaw) };
    const near = loc(c.x + lagMs / 1000); l.sAlt = near ? near.sAlt : 0; if (lagMs && near) l = { ...near, alt: gpsAlt ? near.alt : near.alt + (c.alt - (loc(c.x) || near).alt) }; // gecikme: konum CAM anından sonraya kayar
    return { ...p, ...l, t: Number.isFinite(c.t) ? c.t + lagMs : p.ms };
  });
  return { warn: pts.length !== ph.length ? { photos: ph.length, events: pts.length, all } : null, rows };
}

const shift = (lat, lng, e, n) => [lng + e / (R * Math.cos(lat * RAD)) / RAD, lat + n / R / RAD];
// Yere iz düşümü (düz zemin): kamera aşağı bakar, araç durumu uygulanır. Ufka bakan köşe varsa null
function footprint(r, { hfov = 60, vfov = 45, rot = 0 } = {}) {
  const h = r.sAlt > 1 ? r.sAlt : r.rel; if (!(h > 1)) return null; const tx = Math.tan(hfov * RAD / 2); const ty = Math.tan(vfov * RAD / 2); const cr = Math.cos(r.roll * RAD); const sr = Math.sin(r.roll * RAD); const cp = Math.cos(r.pitch * RAD); const sp = Math.sin(r.pitch * RAD); const y = r.yaw * RAD; const c = rot * RAD; const out = [];
  for (const [u, v] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) { const bx0 = v * ty; const by0 = u * tx; const bx = bx0 * Math.cos(c) - by0 * Math.sin(c); const by = bx0 * Math.sin(c) + by0 * Math.cos(c); const bz = 1; // gövde: x ileri, y sağ, z aşağı
    const y1 = by * cr - bz * sr; const z1 = by * sr + bz * cr; const x2 = bx * cp + z1 * sp; const z2 = -bx * sp + z1 * cp; if (z2 < 0.15) return null; const k = h / z2; const n = (x2 * Math.cos(y) - y1 * Math.sin(y)) * k; const e = (x2 * Math.sin(y) + y1 * Math.cos(y)) * k; out.push(shift(r.lat, r.lng, e, n)); }
  out.push(out[0]); return out;
}

const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
// Özgün fotoğraflara dokunulmaz: etiketli kopyalar "geotagged" alt klasörüne, listeler ayrı "geotagged" klasörüne yazılır
async function writeAll(rows, dir, { tag = true, reports = true, offset = 0, fov = null, track = null, onProgress } = {}) {
  const ok = rows.filter((r) => !r.error); if (!ok.length) throw Object.assign(new Error('eşleşen fotoğraf yok'), { code: 'no_match' });
  const out = path.join(dir, 'geotagged'); await fs.promises.mkdir(out, { recursive: true }); const written = []; const skipped = [];
  if (tag) for (let i = 0; i < ok.length; i++) { const r = ok[i]; if (!r.writable) { skipped.push({ name: r.name, error: 'tiff' }); continue; } const p = path.parse(r.name); const f = path.join(out, `${p.name}_geotag${p.ext}`); try { await fs.promises.writeFile(f, exif.writeGps(await fs.promises.readFile(r.path), { lat: r.lat, lon: r.lng, alt: r.alt, ms: Number.isFinite(r.t) ? r.t : null })); written.push(f); } catch (e) { skipped.push({ name: r.name, error: e.code || 'error' }); } if (onProgress) onProgress(i / ok.length); }
  const files = [];
  if (reports) {
    const n = (v, d = 2) => (Number.isFinite(v) ? v : 0).toFixed(d); const ll = (v) => v.toFixed(8); const add = (name, fn) => files.push(write(path.join(out, name), fn));
    add('location.csv', (o) => { o.w('filename,lat,lon,alt,yaw,pitch,roll\n'); for (const r of ok) o.w(`${cell(r.name)},${ll(r.lat)},${ll(r.lng)},${n(r.alt)},${n(r.yaw)},${n(r.pitch)},${n(r.roll)}\n`); });
    add('location.txt', (o) => { o.w('#name latitude/Y longitude/X height/Z yaw pitch roll SAlt\n'); for (const r of ok) o.w(`${r.name.replace(/\s/g, '_')} ${ll(r.lat)} ${ll(r.lng)} ${n(r.alt)} ${n(r.yaw)} ${n(r.pitch)} ${n(r.roll)} ${n(r.sAlt)}\n`); });
    add('location.geo', (o) => { o.w('EPSG:4326\n'); for (const r of ok) o.w(`${r.name.replace(/\s/g, '_')} ${ll(r.lng)} ${ll(r.lat)} ${n(r.alt)} ${n(r.yaw)} ${n(r.pitch)} ${n(r.roll)}\n`); });
    add('location.tel', (o) => { o.w(`version=1\n#seconds offset - ${offset}\n#longitude and latitude - in degrees\n#name\tutc\tlongitude\tlatitude\theight\n`); for (const r of ok) o.w(`${r.name}\t${Number.isFinite(r.t) ? stamp(r.t) : ''}\t${ll(r.lng)}\t${ll(r.lat)}\t${n(r.alt)}\n`); });
    add('location.gpx', (o) => { o.w('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Master Planner" xmlns="http://www.topografix.com/GPX/1/1">\n'); for (const r of ok) o.w(`<wpt lat="${ll(r.lat)}" lon="${ll(r.lng)}"><ele>${n(r.alt)}</ele>${Number.isFinite(r.t) ? `<time>${new Date(r.t).toISOString()}</time>` : ''}<name>${xml(r.name)}</name></wpt>\n`); o.w('</gpx>\n'); });
    add('location.kml', (o) => {
      o.w('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Style id="f"><LineStyle><color>ffff9030</color><width>1</width></LineStyle><PolyStyle><color>30ff9030</color></PolyStyle></Style><Folder><name>Pins</name>\n');
      if (track && track.t.length) { o.w('<Placemark><name>path</name><LineString><altitudeMode>absolute</altitudeMode><coordinates>'); const st = Math.max(1, Math.floor(track.t.length / 20000)); for (let i = 0; i < track.t.length; i += st) o.w(`${ll(track.lng[i])},${ll(track.lat[i])},${n(track.alt[i])} `); o.w('</coordinates></LineString></Placemark>\n'); }
      for (const r of ok) o.w(`<Placemark><name>${xml(r.name)}</name><description><![CDATA[<img src="${encodeURIComponent(r.writable && tag ? `${path.parse(r.name).name}_geotag${path.parse(r.name).ext}` : `../${r.name}`).replace(/%2F/g, '/')}" width="600"/>]]></description><Point><altitudeMode>absolute</altitudeMode><coordinates>${ll(r.lng)},${ll(r.lat)},${n(r.alt)}</coordinates></Point></Placemark>\n`);
      o.w('</Folder>\n'); if (fov) { o.w('<Folder><name>Footprints</name>\n'); for (const r of ok) { const p = footprint(r, fov); if (p) o.w(`<Placemark><name>${xml(r.name)}</name><styleUrl>#f</styleUrl><Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${p.map((q) => `${ll(q[0])},${ll(q[1])},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>\n`); } o.w('</Folder>\n'); } o.w('</Document></kml>\n');
    });
  }
  return { dir: out, tagged: written.length, skipped, files };
}

module.exports = { photos, points, estimate, match, footprint, writeAll, locator, haversine };
