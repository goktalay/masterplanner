'use strict';

// Kullanıcı katmanları (ana süreç, bütün pencerelerde ortak ve kalıcı): GeoTIFF/GeoPackage görüntüleri ve vektör dosyaları.
//   Görüntüler dosyadan okunur, kopyalanmaz: mpl://layer/<id>/<z>/<x>/<y> isteği geldikçe o karo üretilir (main.js → tile()).
//   configure({ load, save, decode }) bir kez kurulur; onChange(fn) her değişiklikte çağrılır.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openTiff } = require('./tiff');
const { createRaster } = require('./raster');
const gpkg = require('./gpkg');
const png = require('./png');
const F = require('../fp/files');

const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
const RASTER = ['tif', 'tiff', 'gtiff', 'gpkg']; const VECTOR = ['gpkg', 'kml', 'kmz', 'gpx', 'shp', 'geojson', 'json'];
const VERTICES = 20000; const FILE_MAX = 64 * 1048576; const KEEP = 160; // bellekte tutulan üretilmiş karo
const EMPTY = png.encode(new Uint8Array(4), 1, 1);
const extOf = (f) => path.extname(f).slice(1).toLowerCase();

// Vektör dosyası → { points, lines, polygons, images }
function readVector(file) {
  const ext = extOf(file); if (ext === 'gpkg') return gpkg.readVector(file, { limit: VERTICES * 10 }); if (fs.statSync(file).size > FILE_MAX) throw fail('too_large'); const b = fs.readFileSync(file);
  if (ext === 'kmz') return F.parseKmz(b);
  if (ext === 'shp') { const base = file.slice(0, -4); const side = (e) => { for (const q of [e, e.toUpperCase()]) { try { return fs.readFileSync(`${base}.${q}`); } catch { /* yok */ } } return null; }; const prj = side('prj'); return F.parseShp(b, { dbf: side('dbf'), prj: prj ? prj.toString('utf8') : '' }); }
  const text = b.toString('utf8'); return ext === 'kml' ? F.parseKml(text) : ext === 'gpx' ? F.parseGpx(text) : F.parseGeoJson(text);
}
// → GeoJSON; köşe sınırı aşılırsa çizgiler seyreltilir
function features(g) {
  const n = g.points.length + [...g.lines, ...g.polygons].reduce((a, l) => a + l.pts.length, 0); const step = Math.max(1, Math.ceil(n / VERTICES)); const thin = (pts) => (step === 1 || pts.length < 8 ? pts : pts.filter((_, i) => i % step === 0 || i === pts.length - 1)); const xy = (q) => [q[1], q[0]]; const out = [];
  for (const p of g.polygons) { const r = thin(p.pts).map(xy); if (r.length > 2) out.push({ type: 'Feature', properties: { name: p.name || '', color: p.color || undefined }, geometry: { type: 'Polygon', coordinates: [[...r, r[0]]] } }); }
  for (const l of g.lines) { const r = thin(l.pts).map(xy); if (r.length > 1) out.push({ type: 'Feature', properties: { name: l.name || '', color: l.color || undefined }, geometry: { type: 'LineString', coordinates: r } }); }
  for (const p of g.points.slice(0, 5000)) out.push({ type: 'Feature', properties: { name: p.name || '' }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
  return { type: 'FeatureCollection', features: out };
}
function boxOf(g) { let b = [90, -90, 180, -180]; const add = (la, lo) => { b = [Math.min(b[0], la), Math.max(b[1], la), Math.min(b[2], lo), Math.max(b[3], lo)]; }; for (const p of g.points) add(p.lat, p.lon); for (const l of [...g.lines, ...g.polygons]) for (const q of l.pts) add(q[0], q[1]); return b[0] <= b[1] ? b : null; }

function createLayers() {
  let opt = { load: () => [], save: () => {}, decode: null }; let list = null; const open = new Map(); const made = new Map(); const fns = new Set();
  const all = () => (list ||= (opt.load() || []).filter((l) => l && l.id && l.path)); const find = (id) => all().find((l) => l.id === id);
  const changed = () => { opt.save(all().map(({ id, path: p, name, kind, opacity, on }) => ({ id, path: p, name, kind, opacity, on }))); for (const fn of fns) fn(); };
  // Kaynağı açar; dosya sonradan değiştiyse yeniden açılır
  function source(l) {
    let st; try { st = fs.statSync(l.path); } catch { throw fail('missing'); } const sig = `${st.mtimeMs}|${st.size}`; const o = open.get(l.id); if (o && o.sig === sig) return o.p; if (o) shut(l.id);
    const p = (async () => {
      if (l.kind === 'vector') { const g = readVector(l.path); const box = boxOf(g); if (!box) throw fail('empty'); return { box, fc: features(g), warn: g.warn, truncated: g.truncated }; }
      const s = extOf(l.path) === 'gpkg' ? await gpkg.openTiles(l.path, { decode: opt.decode }) : openTiff(l.path, { decode: opt.decode }); if (!s) throw fail('empty');
      try { if (!s.geo || !s.geo.proj) throw fail('no_georef'); const r = createRaster(s); return { box: s.box || r.box, maxzoom: r.maxzoom, warn: s.geo.proj.warn, terrain: r.terrain, tile: r.tile, direct: s.direct, close() { r.close(); s.close(); } }; } catch (e) { s.close(); throw e; }
    })();
    const rec = { sig, p }; open.set(l.id, rec); p.then((v) => { rec.v = v; if (rec.dead && v.close) v.close(); }, () => {}); return p;
  }
  function shut(id) { const o = open.get(id); if (!o) return; open.delete(id); o.dead = true; if (o.v && o.v.close) o.v.close(); for (const k of [...made.keys()]) if (k.startsWith(`${id}/`)) made.delete(k); }
  const view = async (l) => { const q = { id: l.id, name: l.name, kind: l.kind, opacity: l.opacity, on: l.on, file: path.basename(l.path) }; try { const s = await source(l); Object.assign(q, { box: s.box, maxzoom: s.maxzoom, warn: s.warn, terrain: s.terrain, truncated: s.truncated, rev: open.get(l.id) ? open.get(l.id).sig : '' }); } catch (e) { q.error = e.code || e.message || 'unreadable'; } return q; };
  return {
    RASTER, VECTOR,
    configure(o) { opt = { ...opt, ...o }; },
    onChange(fn) { fns.add(fn); return () => fns.delete(fn); },
    list: () => Promise.all(all().map(view)),
    // Dosyadaki her tür (görüntü ve/veya vektör) ayrı katman olur; açılamayan dosya eklenmez
    async add(file, only = null) {
      const ext = extOf(file); const kinds = [...(RASTER.includes(ext) ? ['raster'] : []), ...(VECTOR.includes(ext) ? ['vector'] : [])].filter((k) => !only || only.includes(k)); if (!kinds.length) throw fail('format'); const added = []; let err = null;
      for (const kind of kinds) { const same = all().find((l) => l.path === file && l.kind === kind); if (same) { same.on = true; added.push(same); continue; } const l = { id: crypto.randomBytes(6).toString('hex'), path: file, name: path.basename(file).replace(/\.[^.]+$/, ''), kind, opacity: 1, on: true }; try { await source(l); all().push(l); added.push(l); } catch (e) { shut(l.id); err = !err || e.code !== 'empty' ? e : err; } }
      if (!added.length) throw err; changed(); return Promise.all(added.map(view));
    },
    update(id, patch) { const l = find(id); if (!l) throw fail('not_found'); if (typeof patch.on === 'boolean') l.on = patch.on; if (Number.isFinite(patch.opacity)) l.opacity = Math.max(0, Math.min(1, patch.opacity)); if (typeof patch.name === 'string' && patch.name.trim()) l.name = patch.name.trim().slice(0, 80); changed(); },
    move(id, d) { const a = all(); const i = a.findIndex((l) => l.id === id); const j = i + d; if (i < 0 || j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; changed(); },
    remove(id) { shut(id); const i = all().findIndex((l) => l.id === id); if (i >= 0) { list.splice(i, 1); changed(); } },
    async features(id) { const l = find(id); if (!l || l.kind !== 'vector') throw fail('not_found'); return (await source(l)).fc; },
    // → PNG/JPEG baytları; katman yoksa null. Kapsam dışı karo saydam döner (404 olsaydı üst basamağın büyütülmüşü çizilirdi)
    async tile(id, z, x, y) {
      const l = find(id); if (!l || l.kind !== 'raster') return null; const s = await source(l); const k = `${id}/${z}/${x}/${y}`; const hit = made.get(k); if (hit) { made.delete(k); made.set(k, hit); return hit; }
      const d = s.direct && s.direct(z, x, y); let b = d ? d.blob || EMPTY : null; if (!b) { const px = await s.tile(z, x, y); b = px ? png.encode(px, 256, 256) : EMPTY; } if (open.get(id)) made.set(k, b); if (made.size > KEEP) made.delete(made.keys().next().value); return b;
    },
    closeAll() { for (const id of [...open.keys()]) shut(id); },
  };
}
module.exports = { createLayers, layers: createLayers(), readVector, features, RASTER, VECTOR };
