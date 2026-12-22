'use strict';

// Uçuş planı hizmeti: harita dosyaları (KML/KMZ/GPX/SHP/DXF/GeoJSON), fotoğraf EXIF'i, havaalanları, uçuşa yasak bölgeler, yer arama, hızlı yazma, anten konumu.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const F = require('../fp/files');
const G = require('../fp/geo');
const partial = require('../fp/partial');
const { readVector } = require('../gis/gpkg');
const { layers } = require('../gis/layers');

const DATA = path.join(__dirname, '..', 'data');
const MAX = 64 * 1048576;
const EXT = ['kml', 'kmz', 'gpx', 'shp', 'dxf', 'json', 'geojson', 'gpkg', 'tif', 'tiff'];
const CODES = new Set(['not_kml', 'not_gpx', 'not_shp', 'not_dxf', 'not_geojson', 'not_zip', 'not_jpeg', 'projection', 'need_zone', 'too_large', 'bad_xml', 'not_gpkg', 'not_tiff', 'no_georef', 'compression']);
const TEXT = ['waypoints', 'txt', 'plan', 'mission', 'fen', 'poly', 'ral', 'grid'];
let airports = null; const kmz = new Map();

function readGeo(file, zone) {
  if (/\.gpkg$/i.test(file)) return readVector(file);
  if (fs.statSync(file).size > MAX) throw new Error('too_large');
  const b = fs.readFileSync(file); const ext = path.extname(file).slice(1).toLowerCase();
  if (ext === 'kmz') return F.parseKmz(b);
  if (ext === 'shp') { const side = (e) => { const base = file.slice(0, -4); for (const q of [e, e.toUpperCase()]) { try { return fs.readFileSync(`${base}.${q}`); } catch { /* yok */ } } return null; }; const prj = side('prj'); return F.parseShp(b, { dbf: side('dbf'), prj: prj ? prj.toString('utf8') : '' }); }
  const text = b.toString('utf8');
  return ext === 'kml' ? F.parseKml(text) : ext === 'gpx' ? F.parseGpx(text) : ext === 'dxf' ? F.parseDxf(text, zone || 0) : F.parseGeoJson(text);
}
const code = (e) => ({ ok: false, error: e instanceof SyntaxError ? 'not_geojson' : CODES.has(e.message) ? e.message : 'unreadable', detail: CODES.has(e.message) ? undefined : e.message });
// Çok ayrıntılı bölge sınırları: önceki noktaya 25 m'den yakın köşeler atılır (yalnız gösterim ve kaba denetim)
const slim = (pts) => { if (pts.length < 40) return pts; const out = [pts[0]]; for (const q of pts) { const a = out[out.length - 1]; if (Math.abs(q[0] - a[0]) + Math.abs(q[1] - a[1]) > 0.00025) out.push(q); } return out.length > 2 ? out : pts; };
const bounds = (pts) => { let s = 90; let n = -90; let w = 180; let e = -180; for (const q of pts) { s = Math.min(s, q[0]); n = Math.max(n, q[0]); w = Math.min(w, q[1]); e = Math.max(e, q[1]); } return [s, n, w, e]; };

exports.name = 'fp';
exports.create = (ctx) => {
  let last = null; // yalnız kullanıcının seçtiği dosya yeniden okunabilir (DXF dilimi için)
  const userDir = () => { const d = path.join(ctx.dirs.userData(), 'nofly'); fs.mkdirSync(d, { recursive: true }); return d; };
  const zonesOf = (file) => { const st = fs.statSync(file); const k = `${file}|${st.mtimeMs}`; if (!kmz.has(k)) kmz.set(k, (() => { const r = readGeo(file); return [...r.polygons.map((p) => ({ ...p, closed: true })), ...r.lines].map((p) => ({ name: p.name, closed: !!p.closed, pts: slim(p.pts.map((q) => [q[0], q[1]])), box: bounds(p.pts) })); })()); return kmz.get(k); };
  return { methods: {
    async openGeo({ title, exts } = {}) {
      const file = await ctx.openFile({ title, filters: [{ name: (exts || [...TEXT, ...EXT]).join(', '), extensions: exts || [...TEXT, ...EXT] }] }); if (!file) return { ok: true, canceled: true };
      last = file; const name = path.basename(file);
      const ext = path.extname(file).slice(1).toLowerCase();
      try {
        if (TEXT.includes(ext) || ext === 'json') { if (fs.statSync(file).size > MAX) throw new Error('too_large'); const text = fs.readFileSync(file, 'utf8'); if (ext !== 'json' || /"(plannedHomePosition|MAV_AUTOPILOT)"/.test(text)) return { ok: true, name, ext, text }; }
        // Görüntüler (GeoTIFF, GeoPackage karoları) ortak harita katmanı olur; GeoPackage'ın çizimleri ayrıca döner
        if (ext === 'tif' || ext === 'tiff' || ext === 'gpkg') {
          if (ctx.service) ctx.service('gis'); /* görüntü çözücüyü kurar */ let layer = null; let err = null; try { layer = (await layers.add(file, ['raster']))[0]; } catch (e) { err = e; } if (ext !== 'gpkg') { if (err) throw err; return { ok: true, name, ext, layer }; }
          const data = readGeo(file); const any = data.points.length + data.lines.length + data.polygons.length; if (!any && !layer && err && err.code !== 'empty') throw err; return { ok: true, name, ext, layer, data: any || !layer ? data : undefined };
        }
        return { ok: true, name, ext, data: readGeo(file) };
      } catch (e) { return { ...code(e), name }; }
    },
    async saveKmz(name, kml) { const f = await ctx.saveFile({ defaultPath: `${String(name).replace(/[\\/:*?"<>|]/g, '_')}.kmz`, filters: [{ name: 'KMZ', extensions: ['kmz'] }], data: F.toKmz(String(kml)) }); return f ? { ok: true, path: f } : { ok: true, canceled: true }; },
    reopen(zone) { if (!last) return { ok: false, error: 'unreadable' }; try { return { ok: true, name: path.basename(last), data: readGeo(last, Number(zone) || 0) }; } catch (e) { return code(e); } },
    async openPhoto({ title } = {}) {
      const file = await ctx.openFile({ title, filters: [{ name: 'JPEG', extensions: ['jpg', 'jpeg'] }] }); if (!file) return { ok: true, canceled: true };
      try { const fd = fs.openSync(file, 'r'); try { const n = Math.min(fs.fstatSync(fd).size, 2 * 1048576); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, 0); return { ok: true, name: path.basename(file), exif: F.parseExif(b) }; } finally { fs.closeSync(fd); } } catch (e) { return code(e); }
    },
    // kinds: 0 büyük, 1 orta, 2 küçük, 3 deniz, 4 helikopter
    airports({ box, kinds = [0, 1], limit = 600 } = {}) {
      if (!airports) airports = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, 'fp-airports.json.gz'))).toString('utf8'));
      const [s, n, w, e] = box; const k = new Set(kinds); const hit = airports.filter((a) => a[0] >= s && a[0] <= n && a[1] >= w && a[1] <= e && k.has(a[2]));
      return { ok: true, total: hit.length, list: hit.sort((a, b) => a[2] - b[2]).slice(0, limit) };
    },
    // Merkeze 100 km'den yakın bölgeler (Mission Planner ile gelen NL, ZA, PT, EG dosyaları + kullanıcının ekledikleri)
    nofly({ lat, lon, km = 100 } = {}) {
      const files = [...fs.readdirSync(DATA).filter((f) => /^fp-nofly-.*\.kmz$/.test(f)).map((f) => path.join(DATA, f)), ...fs.readdirSync(userDir()).map((f) => path.join(userDir(), f))];
      const dy = km / 111; const dx = dy / Math.max(0.05, Math.cos(lat * G.RAD)); const zones = []; const bad = [];
      for (const f of files) { let list; try { list = zonesOf(f); } catch { bad.push(path.basename(f)); continue; } for (const z of list) if (z.box[1] >= lat - dy && z.box[0] <= lat + dy && z.box[3] >= lon - dx && z.box[2] <= lon + dx) zones.push({ name: z.name, closed: z.closed, pts: z.pts }); }
      return { ok: true, zones: zones.slice(0, 1500), bad };
    },
    noflyFiles() { return { ok: true, files: fs.readdirSync(userDir()) }; },
    async noflyAdd({ title } = {}) {
      const file = await ctx.openFile({ title, filters: [{ name: 'KML / KMZ / GeoJSON / ED-269', extensions: ['kml', 'kmz', 'json', 'geojson'] }] }); if (!file) return { ok: true, canceled: true };
      try { const n = zonesOf(file).length; if (!n) return { ok: false, error: 'empty' }; fs.copyFileSync(file, path.join(userDir(), path.basename(file))); return { ok: true, name: path.basename(file), count: n }; } catch (e) { return code(e); }
    },
    noflyRemove(name) { const f = path.join(userDir(), path.basename(String(name))); if (fs.existsSync(f)) fs.unlinkSync(f); return { ok: true }; },
    // Yer adı arama (OpenStreetMap Nominatim)
    async geocode(q) {
      const s = String(q || '').trim(); if (!s) return { ok: true, list: [] };
      try { const r = await ctx.fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=${ctx.lang()}&q=${encodeURIComponent(s.slice(0, 200))}`, { headers: { 'User-Agent': 'MasterPlanner' }, signal: AbortSignal.timeout(12000) }); if (!r.ok) return { ok: false, error: 'network', detail: `HTTP ${r.status}` };
        return { ok: true, list: (await r.json()).map((x) => ({ name: String(x.display_name), lat: Number(x.lat), lon: Number(x.lon), box: (x.boundingbox || []).map(Number) })) }; } catch (e) { return { ok: false, error: 'network', detail: e.message }; }
    },
    async fastWrite(doc) { const v = ctx.vehicle(); return v ? partial.write(v, doc) : { ok: false, error: 'not_connected' }; },
    // Anten (tracker) konumu: anten izleyici ve görüş alanı için
    trackerHome(q) { if (q !== undefined) ctx.save('trackerHome', q && Number.isFinite(q.lat) && Number.isFinite(q.lon) ? { lat: q.lat, lon: q.lon, alt: Number(q.alt) || 0 } : null); return { ok: true, home: ctx.load('trackerHome', null) }; },
  } };
};
