'use strict';

// GeoPackage: vektör tabloları → { points, lines, polygons, images } (fp/files.js ile aynı biçim); karo tabloları → raster.js kaynağı
const { openSqlite } = require('./sqlite');
const P = require('./proj');

const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
const tick = () => new Promise((r) => setImmediate(r));
const MERC = 20037508.342789244;

function projections(db) {
  const m = new Map(); for (const r of db.rows('gpkg_spatial_ref_sys')) m.set(r.get('srs_id'), { org: String(r.get('organization') || ''), code: r.get('organization_coordsys_id'), wkt: r.get('definition') });
  return (id) => { const s = m.get(id); if (!s || id === 0 || id === -1) throw fail('no_georef'); if (/^epsg$/i.test(s.org)) { try { return { ...P.fromEpsg(s.code), code: s.code }; } catch { /* WKT denenir */ } } return P.fromWkt(s.wkt); };
}

// GeoPackage ikili geometrisi (başlık + WKB): → { points, lines, polygons } ham koordinatlar
function geometry(b) {
  const out = { points: [], lines: [], polygons: [] }; if (!b || b.length < 13 || b[0] !== 0x47 || b[1] !== 0x50) return out; const fl = b[3]; if (fl & 0x10) return out;
  let o = 8 + [0, 32, 48, 48, 64][(fl >> 1) & 7]; if (!Number.isFinite(o)) return out;
  const read = (depth) => {
    if (depth > 8) throw fail('unreadable'); const le = b[o++] === 1; const u32 = () => { const v = le ? b.readUInt32LE(o) : b.readUInt32BE(o); o += 4; return v; }; const f = () => { const v = le ? b.readDoubleLE(o) : b.readDoubleBE(o); o += 8; return v; };
    let t = u32(); let z = false; let m = false; if (t & 0x80000000) z = true; if (t & 0x40000000) m = true; if (t & 0x20000000) o += 4; t &= 0xffff; const k = Math.floor(t / 1000); if (k === 1 || k === 3) z = true; if (k === 2 || k === 3) m = true; t %= 1000;
    const pt = () => { const p = [f(), f(), z ? f() : 0]; if (m) f(); return p; }; const seq = () => { const n = u32(); if (n * 16 > b.length) throw fail('unreadable'); return Array.from({ length: n }, pt); };
    if (t === 1) { const p = pt(); if (Number.isFinite(p[0])) out.points.push(p); } else if (t === 2) out.lines.push(seq()); else if (t === 3) { const n = u32(); const rings = Array.from({ length: n }, seq); if (rings[0]) out.polygons.push(rings); } else if (t >= 4 && t <= 7) { const n = u32(); for (let i = 0; i < n; i++) read(depth + 1); } // eğri türleri (8+) desteklenmez
  };
  read(0); return out;
}

// limit: toplam köşe sınırı; aşılırsa kalanı okunmaz ve truncated döner
function readVector(file, { limit = 200000 } = {}) {
  const db = openSqlite(file); try {
    if (!db.table('gpkg_contents')) throw fail('not_gpkg'); const proj = projections(db); const out = { points: [], lines: [], polygons: [], images: [] }; let n = 0; let tables = 0; let lastErr = null;
    for (const g of db.rows('gpkg_geometry_columns')) {
      const T = db.table(g.get('table_name')); if (!T) continue; let pr; try { pr = proj(g.get('srs_id')); } catch (e) { lastErr = e; continue; } tables++; if (pr.warn) out.warn = pr.warn;
      const geom = g.get('column_name'); const nameCol = ['name', 'title', 'ad', 'adi', 'isim', 'label'].map((q) => T.cols.find((c) => c.name.toLowerCase() === q)).find(Boolean); const conv = (q) => { const [la, lo] = pr.inv(q[0], q[1]); return [la, lo, q[2] || 0]; }; const ok = (q) => Math.abs(q[0]) <= 90 && Math.abs(q[1]) <= 180;
      for (const r of db.rows(T.name)) {
        if (n > limit) { out.truncated = true; break; } let s; try { s = geometry(r.get(geom)); } catch { continue; } const name = nameCol ? String(r.get(nameCol.name) ?? '') : '';
        for (const p of s.points) { const c = conv(p); if (ok(c)) { out.points.push({ lat: c[0], lon: c[1], alt: c[2], name }); n++; } }
        for (const l of s.lines) { const c = l.map(conv).filter(ok); if (c.length > 1) { out.lines.push({ name, color: '', width: 2, pts: c }); n += c.length; } }
        for (const rings of s.polygons) { const c = rings[0].map(conv).filter(ok); if (c.length > 1 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1]) c.pop(); if (c.length > 2) { out.polygons.push({ name, color: '', width: 2, pts: c }); n += c.length; } }
      }
    }
    if (!tables && lastErr) throw lastErr; out.tables = tables; return out;
  } finally { db.close(); }
}

// Karo tabloları: → [{ name, … }]
async function openTiles(file, { decode } = {}) {
  const db = openSqlite(file); try {
    if (!db.table('gpkg_contents')) throw fail('not_gpkg'); const names = new Set(); for (const r of db.rows('gpkg_contents')) if (r.get('data_type') === 'tiles') names.add(r.get('table_name')); if (!names.size) { db.close(); return null; }
    const proj = projections(db); let set = null; for (const r of db.rows('gpkg_tile_matrix_set')) if (!set && names.has(r.get('table_name'))) set = { table: r.get('table_name'), srs: r.get('srs_id'), minx: r.get('min_x'), miny: r.get('min_y'), maxx: r.get('max_x'), maxy: r.get('max_y') }; if (!set || !db.table(set.table)) throw fail('unreadable');
    const pr = proj(set.srs); const T = db.table(set.table); const index = new Map(); const has = new Set(); let k = 0; let lim = [Infinity, Infinity, -Infinity, -Infinity]; let top = -1;
    for (const r of db.rows(set.table)) { const z = r.get('zoom_level'); const c = r.get('tile_column'); const w = r.get('tile_row'); index.set(`${z}/${c}/${w}`, r.id); has.add(z); if (z > top) { top = z; lim = [c, w, c, w]; } else if (z === top) lim = [Math.min(lim[0], c), Math.min(lim[1], w), Math.max(lim[2], c), Math.max(lim[3], w)]; if (++k % 2000 === 0) await tick(); } if (!index.size) throw fail('empty');
    const blob = (z, c, w) => { const id = index.get(`${z}/${c}/${w}`); if (id === undefined) return null; const r = db.byId(T.name, id); return r ? r.get('tile_data') : null; };
    const levels = []; for (const r of db.rows('gpkg_tile_matrix')) { if (r.get('table_name') !== set.table) continue; const z = r.get('zoom_level'); const px = r.get('pixel_x_size'); const py = r.get('pixel_y_size'); const bw = r.get('tile_width'); const bh = r.get('tile_height'); const nx = r.get('matrix_width'); const ny = r.get('matrix_height'); if (!(px > 0 && py > 0 && bw > 0 && bh > 0) || !has.has(z)) continue; levels.push({ z, w: nx * bw, h: ny * bh, bw, bh, nx, ny, spp: 4, bits: 8, fmt: 1, photo: 2, extra: null, nodata: null, a: [set.minx, px, 0, set.maxy, 0, -py] }); }
    levels.sort((a, b) => b.w - a.w); if (!levels.length) throw fail('unreadable'); const L0 = levels.find((l) => l.z === top) || levels[0]; const used = levels.slice(levels.indexOf(L0));
    // Standart harita karolarıyla birebir örtüşen basamaklar (karo çözülmeden verilir)
    const direct = new Map(); for (const l of used) { const z = Math.round(Math.log2((2 * MERC) / 256 / l.a[1])); if ([3857, 900913, 3785].includes(pr.code) && l.bw === 256 && l.bh === 256 && Math.abs((2 * MERC) / 256 / 2 ** z / l.a[1] - 1) < 1e-6) { const s = l.a[1] * 256; const cx = (set.minx + MERC) / s; const cy = (MERC - set.maxy) / s; if (Math.abs(cx - Math.round(cx)) < 1e-3 && Math.abs(cy - Math.round(cy)) < 1e-3) direct.set(z, { z: l.z, cx: Math.round(cx), cy: Math.round(cy) }); } }
    // Kapsam matris kümesinden değil, dolu karolardan alınır (küme çoğu dosyada bütün dünyadır)
    const a = L0.a; const ext = [a[0] + lim[0] * L0.bw * a[1], a[3] + (lim[3] + 1) * L0.bh * a[5], a[0] + (lim[2] + 1) * L0.bw * a[1], a[3] + lim[1] * L0.bh * a[5]]; const cs = [[ext[0], ext[1]], [ext[2], ext[1]], [ext[0], ext[3]], [ext[2], ext[3]]].map((q) => pr.inv(q[0], q[1]));
    return { name: set.table, levels: used, geo: { a, proj: pr }, warn: pr.warn, box: [Math.min(...cs.map((q) => q[0])), Math.max(...cs.map((q) => q[0])), Math.min(...cs.map((q) => q[1])), Math.max(...cs.map((q) => q[1]))],
      block(L, bx, by) { const b = blob(L.z, bx, by); if (!b) return null; const j = decode && decode(b); return j ? { data: j.rgba, w: j.w, h: j.h, spp: 4, rgba: true } : null; },
      direct(z, x, y) { const d = direct.get(z); return d ? { blob: blob(d.z, x - d.cx, y - d.cy) } : null; }, close: () => db.close() };
  } catch (e) { db.close(); throw e; }
}
module.exports = { readVector, openTiles, geometry };
