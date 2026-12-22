'use strict';

// Uçuş planı: dosya biçimleri (saf). Okunan coğrafi dosyaların ortak sonucu:
//   { points: [{ lat, lon, alt, name }], lines: [{ name, color, width, pts: [[lat, lon, alt]…] }], polygons: [aynı], images: [{ name, href, corners: [KB, KD, GD, GB] }], warn? }
//   KML/KMZ, GPX, SHP (+DBF, PRJ), DXF, GeoJSON / ED-269; .poly, .fen, .ral, POI; JPEG EXIF; KML ve GPX yazma.
(function (root) {
  const node = typeof module !== 'undefined' && module.exports;
  const G = node ? require('./geo') : root.FP.geo;
  const M = node ? require('../mav/mission') : root.MISSION;
  const okLL = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180;
  const empty = () => ({ points: [], lines: [], polygons: [], images: [] });
  const xesc = (s) => String(s === undefined || s === null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---- Küçük XML okuyucu: { name (ad alanı öneki atılır), attrs, kids, text } ----
  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => { if (e[0] !== '#') return ENT[e] !== undefined ? ENT[e] : m; const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; });
  function parseXml(src) {
    const s = String(src).replace(/^\ufeff/, ''); const top = { name: '', attrs: {}, kids: [], text: '' }; const stack = [top]; let i = 0;
    while (i < s.length) {
      const lt = s.indexOf('<', i); const cur = stack[stack.length - 1];
      if (lt < 0) break;
      if (lt > i) cur.text += unesc(s.slice(i, lt));
      if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); cur.text += s.slice(lt + 9, e < 0 ? s.length : e); i = e < 0 ? s.length : e + 3; continue; }
      if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt); i = e < 0 ? s.length : e + 3; continue; }
      if (s[lt + 1] === '!' || s[lt + 1] === '?') { const e = s.indexOf('>', lt); i = e < 0 ? s.length : e + 1; continue; }
      let e = lt + 1; let q = ''; while (e < s.length && (q || s[e] !== '>')) { if (q) { if (s[e] === q) q = ''; } else if (s[e] === '"' || s[e] === "'") q = s[e]; e++; }
      const tag = s.slice(lt + 1, e); i = e + 1;
      if (tag[0] === '/') { const n = tag.slice(1).trim().replace(/^.*:/, ''); for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === n) { stack.length = k; break; } continue; }
      const m = /^([^\s/>]+)/.exec(tag); if (!m) continue;
      const el = { name: m[1].replace(/^.*:/, ''), attrs: {}, kids: [], text: '' };
      for (const a of tag.slice(m[1].length).matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) el.attrs[a[1].replace(/^.*:/, '')] = unesc(a[3] !== undefined ? a[3] : a[4]);
      cur.kids.push(el);
      if (!/\/\s*$/.test(tag)) { if (stack.length > 200) throw new Error('bad_xml'); stack.push(el); }
    }
    return top;
  }
  const kid = (el, n) => el.kids.find((k) => k.name === n);
  const val = (el, ...path) => { let e = el; for (const n of path) { e = e && kid(e, n); } return e ? e.text.trim() : ''; };
  function find(el, n, out = []) { for (const k of el.kids) { if (k.name === n) out.push(k); find(k, n, out); } return out; }

  // ---- KML ----
  const kmlColor = (c) => (/^[0-9a-f]{8}$/i.test(c) ? `#${c.slice(6, 8)}${c.slice(4, 6)}${c.slice(2, 4)}` : '');
  const coords = (t) => t.trim().split(/\s+/).map((p) => p.split(',').map(Number)).filter((p) => okLL(p[1], p[0])).map((p) => [p[1], p[0], Number.isFinite(p[2]) ? p[2] : 0]);
  const open = (r) => { const a = r[0]; const z = r[r.length - 1]; return r.length > 1 && a[0] === z[0] && a[1] === z[1] ? r.slice(0, -1) : r; };
  function parseKml(text) {
    const doc = parseXml(text); if (!find(doc, 'kml').length && !find(doc, 'Placemark').length) throw new Error('not_kml');
    const styles = {}; const out = empty();
    const styleOf = (s) => { const l = kid(s, 'LineStyle'); return { color: l ? kmlColor(val(l, 'color')) : '', width: l ? Number(val(l, 'width')) || 2 : 2 }; };
    for (const s of find(doc, 'Style')) if (s.attrs.id) styles[s.attrs.id] = styleOf(s);
    for (const s of find(doc, 'StyleMap')) { const p = s.kids.find((k) => k.name === 'Pair' && val(k, 'key') === 'normal'); if (s.attrs.id && p) { const r = styles[val(p, 'styleUrl').replace(/^.*#/, '')]; if (r) styles[s.attrs.id] = r; } }
    for (const pm of find(doc, 'Placemark')) {
      const own = kid(pm, 'Style'); const st = own ? styleOf(own) : styles[val(pm, 'styleUrl').replace(/^.*#/, '')] || { color: '', width: 2 }; const name = val(pm, 'name');
      const walk = (g) => {
        if (g.name === 'Point') { const c = coords(val(g, 'coordinates'))[0]; if (c) out.points.push({ lat: c[0], lon: c[1], alt: c[2], name }); }
        else if (g.name === 'LineString' || g.name === 'LinearRing') { const p = coords(val(g, 'coordinates')); if (p.length > 1) out.lines.push({ name, ...st, pts: p }); }
        else if (g.name === 'Polygon') { const p = open(coords(val(g, 'outerBoundaryIs', 'LinearRing', 'coordinates'))); if (p.length > 2) out.polygons.push({ name, ...st, pts: p }); }
        else if (g.name === 'Track') { const p = g.kids.filter((k) => k.name === 'coord').map((k) => k.text.trim().split(/\s+/).map(Number)).filter((p2) => okLL(p2[1], p2[0])).map((p2) => [p2[1], p2[0], p2[2] || 0]); if (p.length > 1) out.lines.push({ name, ...st, pts: p }); }
        else if (g.name === 'MultiGeometry' || g.name === 'MultiTrack') g.kids.forEach(walk);
      };
      pm.kids.forEach(walk);
    }
    for (const go of find(doc, 'GroundOverlay')) {
      const href = val(go, 'Icon', 'href'); const quad = kid(go, 'LatLonQuad'); const box = kid(go, 'LatLonBox'); let corners = null;
      if (quad) corners = coords(val(quad, 'coordinates')).map((c) => [c[0], c[1]]);
      else if (box) {
        const [n, s, e, w] = ['north', 'south', 'east', 'west'].map((k) => Number(val(box, k))); const r = (Number(val(box, 'rotation')) || 0) * G.RAD; const cy = (n + s) / 2; const cx = (e + w) / 2; const k = Math.cos(cy * G.RAD);
        corners = [[s, w], [s, e], [n, e], [n, w]].map(([la, lo]) => { const x = (lo - cx) * k; const y = la - cy; return [cy + x * Math.sin(r) + y * Math.cos(r), cx + (x * Math.cos(r) - y * Math.sin(r)) / k]; });
      }
      if (href && corners && corners.length === 4 && corners.every((c) => okLL(c[0], c[1]))) out.images.push({ name: val(go, 'name'), href, corners });
    }
    return out;
  }

  function parseGpx(text) {
    const doc = parseXml(text); if (!find(doc, 'gpx').length) throw new Error('not_gpx');
    const out = empty(); const pt = (e) => [Number(e.attrs.lat), Number(e.attrs.lon), Number(val(e, 'ele')) || 0]; const good = (p) => okLL(p[0], p[1]);
    for (const w of find(doc, 'wpt')) { const p = pt(w); if (good(p)) out.points.push({ lat: p[0], lon: p[1], alt: p[2], name: val(w, 'name') }); }
    for (const r of find(doc, 'rte')) { const p = find(r, 'rtept').map(pt).filter(good); if (p.length) out.lines.push({ name: val(r, 'name'), color: '', width: 2, pts: p, route: true }); }
    for (const tr of find(doc, 'trk')) for (const s of find(tr, 'trkseg')) { const p = find(s, 'trkpt').map(pt).filter(good); if (p.length > 1) out.lines.push({ name: val(tr, 'name'), color: '', width: 2, pts: p }); }
    return out;
  }

  // ---- ESRI Shapefile ----
  function parsePrj(wkt) {
    const s = String(wkt || ''); const num = (n) => { const m = new RegExp(`PARAMETER\\["${n}",\\s*(-?[\\d.eE+-]+)`, 'i').exec(s); return m ? Number(m[1]) : 0; };
    const sph = /SPHEROID\["[^"]*",\s*([\d.]+),\s*([\d.]+)/i.exec(s); const el = sph ? { a: Number(sph[1]), f: Number(sph[2]) ? 1 / Number(sph[2]) : 0 } : undefined;
    const datum = (/DATUM\["([^"]+)"/i.exec(s) || [])[1] || ''; const warn = datum && !/WGS|ETRS|NAD_?(19)?83|GDA|ITRF|TUREF|RGF|GRS/i.test(datum) ? 'datum' : '';
    if (!/PROJCS\[/i.test(s)) return { inv: (x, y) => [y, x], warn };
    const units = [...s.matchAll(/UNIT\["[^"]*",\s*([\d.eE+-]+)/gi)]; const u = units.length ? Number(units[units.length - 1][1]) : 1;
    const kind = (/PROJECTION\["([^"]+)"/i.exec(s) || [])[1] || '';
    if (/Transverse_Mercator|Gauss_Kruger/i.test(kind)) { const pr = { lon0: num('Central_Meridian'), lat0: num('Latitude_Of_Origin'), k0: num('Scale_Factor') || 1, fe: num('False_Easting') * u, fn: num('False_Northing') * u, el }; return { inv: (x, y) => G.tmInverse(x * u, y * u, pr), warn }; }
    if (/Mercator/i.test(kind) && !/Oblique/i.test(kind)) return { inv: (x, y) => [(2 * Math.atan(Math.exp((y * u) / 6378137)) - Math.PI / 2) / G.RAD, (x * u) / 6378137 / G.RAD], warn };
    throw new Error('projection');
  }
  const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  function parseDbf(buf) {
    if (!buf || buf.length < 33) return []; const v = view(buf); const n = v.getUint32(4, true); const hl = v.getUint16(8, true); const rl = v.getUint16(10, true); const cols = []; let at = 1; const dec = new TextDecoder('utf-8');
    for (let o = 32; o + 32 <= hl && buf[o] !== 0x0d; o += 32) { cols.push({ name: dec.decode(buf.subarray(o, o + 11)).replace(/\0.*$/, '').trim(), at, len: buf[o + 16] }); at += buf[o + 16]; }
    const rows = []; for (let i = 0; i < n && hl + (i + 1) * rl <= buf.length; i++) { const r = {}; for (const c of cols) r[c.name] = dec.decode(buf.subarray(hl + i * rl + c.at, hl + i * rl + c.at + c.len)).trim(); rows.push(r); }
    return rows;
  }
  function parseShp(shp, { dbf, prj } = {}) {
    const v = view(shp); if (shp.length < 100 || v.getInt32(0) !== 9994) throw new Error('not_shp');
    const pr = parsePrj(prj); const rows = parseDbf(dbf); const out = empty(); if (pr.warn) out.warn = pr.warn; let o = 100; let i = -1;
    const f = (r, ...k) => { for (const n of k) { const c = Object.keys(r).find((q) => q.toLowerCase() === n); if (c && r[c] !== '' && Number.isFinite(Number(r[c]))) return Number(r[c]); } return null; };
    const conv = (x, y) => { const q = pr.inv(x, y); return okLL(q[0], q[1]) ? q : null; };
    while (o + 12 <= shp.length) {
      const len = v.getInt32(o + 4) * 2; const p = o + 8; o = p + len; i++; if (o > shp.length || len < 4) break;
      const type = v.getInt32(p, true); const row = rows[i] || {}; const name = String(row.name || row.NAME || row.Name || '');
      const D8 = (q) => v.getFloat64(q, true); const base = type % 10; const hasZ = type > 10 && type < 20;
      if (base === 1) { const c = conv(D8(p + 4), D8(p + 12)); let z = f(row, 'elevation', 'alt'); if (z === null) z = hasZ ? D8(p + 20) : null; if (c) out.points.push({ lat: c[0], lon: c[1], alt: z || 0, name, order: f(row, 'wp') }); }
      else if (base === 8) { const n = v.getInt32(p + 36, true); if (p + 40 + n * 16 > o) break; for (let k = 0; k < n; k++) { const c = conv(D8(p + 40 + k * 16), D8(p + 48 + k * 16)); if (c) out.points.push({ lat: c[0], lon: c[1], alt: hasZ ? D8(p + 40 + n * 16 + 16 + k * 8) : 0, name }); } }
      else if (base === 3 || base === 5) {
        const np = v.getInt32(p + 36, true); const n = v.getInt32(p + 40, true); const pts = p + 44 + np * 4; if (np < 0 || n < 0 || pts + n * 16 > o) break;
        for (let k = 0; k < np; k++) {
          const a = v.getInt32(p + 44 + k * 4, true); const b = k + 1 < np ? v.getInt32(p + 48 + k * 4, true) : n; let r = [];
          for (let q = a; q < b; q++) { const c = conv(D8(pts + q * 16), D8(pts + q * 16 + 8)); if (c) r.push([c[0], c[1], hasZ ? D8(pts + n * 16 + 16 + q * 8) || 0 : 0]); }
          if (base === 5) { r = open(r); if (r.length > 2) out.polygons.push({ name, color: '', width: 2, pts: r, hole: G.signedArea(r.map((q) => ({ x: q[1], y: q[0] }))) > 0 && np > 1 }); } else if (r.length > 1) out.lines.push({ name, color: '', width: 2, pts: r });
        }
      }
    }
    if (out.points.some((q) => Number.isFinite(q.order) && q.order !== null)) out.points.sort((a, b) => a.order - b.order);
    return out;
  }

  // ---- DXF (metin). zone: UTM dilimi (güney eksi); 0: x = boylam, y = enlem ----
  function parseDxf(text, zone = 0) {
    const L = String(text).split(/\r\n|\n|\r/); const g = []; for (let i = 0; i + 1 < L.length; i += 2) g.push([Number(L[i].trim()), L[i + 1].trim()]);
    const s = g.findIndex((q, i) => q[0] === 2 && q[1] === 'ENTITIES' && i && g[i - 1][1] === 'SECTION'); if (s < 0) throw new Error('not_dxf');
    const out = empty(); let bad = 0; const conv = (x, y, z) => { const q = zone ? G.fromUTM(x, y, zone) : [y, x]; if (!okLL(q[0], q[1])) { bad++; return null; } return [q[0], q[1], z || 0]; };
    const ents = []; for (let i = s + 1; i < g.length; i++) { if (g[i][0] === 0) { if (g[i][1] === 'ENDSEC') break; ents.push({ t: g[i][1], c: [] }); } else if (ents.length) ents[ents.length - 1].c.push(g[i]); }
    const n = (e, k, d = 0) => { const q = e.c.find((r) => r[0] === k); return q ? Number(q[1]) : d; };
    const push = (pts, closed, name) => { const p = pts.map((q) => conv(...q)).filter(Boolean); if (closed && p.length > 2) out.polygons.push({ name, color: '', width: 2, pts: open(p) }); else if (p.length > 1) out.lines.push({ name, color: '', width: 2, pts: p }); };
    let poly = null;
    for (const e of ents) {
      const layer = (e.c.find((r) => r[0] === 8) || [])[1] || '';
      if (e.t === 'LINE') push([[n(e, 10), n(e, 20), n(e, 30)], [n(e, 11), n(e, 21), n(e, 31)]], false, layer);
      else if (e.t === 'POINT') { const q = conv(n(e, 10), n(e, 20), n(e, 30)); if (q) out.points.push({ lat: q[0], lon: q[1], alt: q[2], name: layer }); }
      else if (e.t === 'TEXT' || e.t === 'MTEXT') { const q = conv(n(e, 10), n(e, 20), 0); if (q) out.points.push({ lat: q[0], lon: q[1], alt: 0, name: (e.c.find((r) => r[0] === 1) || [])[1] || '' }); }
      else if (e.t === 'LWPOLYLINE') { const z = n(e, 38); const p = []; for (const r of e.c) { if (r[0] === 10) p.push([Number(r[1]), 0, z]); else if (r[0] === 20 && p.length) p[p.length - 1][1] = Number(r[1]); } push(p, (n(e, 70) & 1) === 1, layer); }
      else if (e.t === 'POLYLINE') poly = { p: [], closed: (n(e, 70) & 1) === 1, layer };
      else if (e.t === 'VERTEX' && poly) poly.p.push([n(e, 10), n(e, 20), n(e, 30)]);
      else if (e.t === 'SEQEND' && poly) { push(poly.p, poly.closed, poly.layer); poly = null; }
      else if (e.t === 'CIRCLE' || e.t === 'ARC') { const r = n(e, 40); const a = e.t === 'ARC' ? n(e, 50) : 0; let b = e.t === 'ARC' ? n(e, 51) : 360; if (b <= a) b += 360; const k = Math.max(4, Math.ceil((b - a) / 10)); push(Array.from({ length: k + 1 }, (_, i) => { const w = (a + ((b - a) * i) / k) * G.RAD; return [n(e, 10) + r * Math.cos(w), n(e, 20) + r * Math.sin(w), n(e, 30)]; }), e.t === 'CIRCLE', layer); }
    }
    if (bad && !out.points.length && !out.lines.length && !out.polygons.length) throw new Error('need_zone');
    return out;
  }

  // GeoJSON; Avrupa ED-269 (UASZone: features[].geometry[].horizontalProjection) ve Hong Kong (GeoJSON) uçuşa yasak bölge dosyaları
  function parseGeoJson(text) {
    const j = typeof text === 'string' ? JSON.parse(text.replace(/^\ufeff/, '')) : text; const out = empty(); if (!j || typeof j !== 'object') throw new Error('not_geojson');
    const c3 = (c) => (Array.isArray(c) && okLL(Number(c[1]), Number(c[0])) ? [Number(c[1]), Number(c[0]), Number(c[2]) || 0] : null); const list = (a) => (Array.isArray(a) ? a.map(c3).filter(Boolean) : []);
    const geom = (g, name) => {
      if (!g) return;
      if (g.type === 'Point') { const p = c3(g.coordinates); if (p) out.points.push({ lat: p[0], lon: p[1], alt: p[2], name }); }
      else if (g.type === 'MultiPoint') g.coordinates.forEach((q) => geom({ type: 'Point', coordinates: q }, name));
      else if (g.type === 'LineString') { const p = list(g.coordinates); if (p.length > 1) out.lines.push({ name, color: '', width: 2, pts: p }); }
      else if (g.type === 'MultiLineString') g.coordinates.forEach((q) => geom({ type: 'LineString', coordinates: q }, name));
      else if (g.type === 'Polygon') { const p = open(list((g.coordinates || [])[0])); if (p.length > 2) out.polygons.push({ name, color: '', width: 2, pts: p }); }
      else if (g.type === 'MultiPolygon') g.coordinates.forEach((q) => geom({ type: 'Polygon', coordinates: q }, name));
      else if (g.type === 'GeometryCollection') (g.geometries || []).forEach((q) => geom(q, name));
      else if (g.type === 'Circle' && Array.isArray(g.center) && okLL(Number(g.center[1]), Number(g.center[0]))) out.polygons.push({ name, color: '', width: 2, pts: Array.from({ length: 48 }, (_, i) => [...G.newpos(Number(g.center[1]), Number(g.center[0]), i * 7.5, Number(g.radius) || 0), 0]) });
    };
    const feats = Array.isArray(j.features) ? j.features : j.type ? [j] : null; if (!feats) throw new Error('not_geojson');
    for (const f of feats) { const pr = f.properties || {}; const name = String(f.name || pr.name || pr.Name || pr.title || ''); if (Array.isArray(f.geometry)) f.geometry.forEach((q) => geom(q.horizontalProjection || q, name)); else geom(f.type === 'Feature' || f.geometry ? f.geometry : f, name); }
    return out;
  }

  // ---- ZIP (KMZ): → Map(ad → Buffer); yalnız Node ----
  function unzip(buf, { max = 256 * 1048576 } = {}) {
    const zlib = require('zlib'); const v = view(buf); let e = buf.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw new Error('not_zip');
    const n = v.getUint16(e + 10, true); let o = v.getUint32(e + 16, true); const out = new Map(); let total = 0;
    for (let i = 0; i < n && o + 46 <= buf.length && v.getUint32(o, true) === 0x02014b50; i++) {
      const method = v.getUint16(o + 10, true); const cs = v.getUint32(o + 20, true); const us = v.getUint32(o + 24, true); const nl = v.getUint16(o + 28, true); const xl = v.getUint16(o + 30, true); const cl = v.getUint16(o + 32, true); const lo = v.getUint32(o + 42, true);
      const name = buf.subarray(o + 46, o + 46 + nl).toString('utf8'); o += 46 + nl + xl + cl; if (name.endsWith('/')) continue; total += us; if (total > max) throw new Error('too_large');
      const at = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true); const raw = buf.subarray(at, at + cs);
      if (method === 0) out.set(name, raw); else if (method === 8) out.set(name, zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1024, us + 1024) }));
    }
    return out;
  }
  // [ad, metin | bayt] çiftleri → ZIP; yalnız Node
  function zip(entries) {
    const zlib = require('zlib'); const { crc32 } = require('../gis/png'); const parts = []; const dir = []; let at = 0; const now = new Date(); const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1); const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    for (const [n, d] of entries) {
      const name = Buffer.from(n, 'utf8'); const raw = Buffer.from(d); const body = zlib.deflateRawSync(raw, { level: 9 }); const m = Buffer.alloc(26); m.writeUInt16LE(20, 0); m.writeUInt16LE(0x0800, 2); m.writeUInt16LE(8, 4); m.writeUInt16LE(time, 6); m.writeUInt16LE(date, 8); m.writeUInt32LE(crc32(raw), 10); m.writeUInt32LE(body.length, 14); m.writeUInt32LE(raw.length, 18); m.writeUInt16LE(name.length, 22);
      const lh = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), m, name, body]); const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10); dir.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), m, tail, name])); parts.push(lh); at += lh.length;
    }
    const cd = Buffer.concat(dir); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length, 8); e.writeUInt16LE(dir.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16); return Buffer.concat([...parts, cd, e]);
  }
  const toKmz = (kml) => zip([['doc.kml', kml]]);
  function parseKmz(buf) {
    const z = unzip(buf); const key = [...z.keys()].find((k) => /^doc\.kml$/i.test(k)) || [...z.keys()].find((k) => /\.kml$/i.test(k)); if (!key) throw new Error('not_kml');
    const out = parseKml(z.get(key).toString('utf8')); const dir = key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
    out.images = out.images.map((im) => { const f = z.get(dir + im.href.replace(/^\.\//, '')) || z.get(im.href); const mt = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[(/\.(\w+)$/.exec(im.href) || [])[1]?.toLowerCase()]; return f && mt ? { ...im, url: `data:${mt};base64,${f.toString('base64')}` } : im; });
    return out;
  }

  // ---- Basit metin biçimleri ----
  const rows = (t) => String(t).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  function parsePoly(text) { const p = rows(text).map((l) => l.split(/[\s,;]+/).map(Number)).filter((c) => okLL(c[0], c[1])).map((c) => [c[0], c[1]]); if (!p.length) throw new Error('not_poly'); return open(p); }
  const ll = (q) => `${q[0]} ${q[1]}`;
  const writePoly = (pts) => ['#saved by Master Planner', ...pts.map(ll), ll(pts[0]), ''].join('\r\n');
  // .fen: ilk nokta dönüş noktası, kalanı kapalı çokgen
  function parseFen(text) { const p = rows(text).map((l) => l.split(/[\s,;]+/).map(Number)).filter((c) => okLL(c[0], c[1])).map((c) => [c[0], c[1]]); if (p.length < 4) throw new Error('not_fen'); return { ret: p[0], points: open(p.slice(1)) }; }
  const writeFen = (ret, pts) => ['#saved by Master Planner', ll(ret), ...pts.map(ll), ll(pts[0]), ''].join('\r\n');
  function parseRally(text) { const r = rows(text).map((l) => l.split(/[\t ]+/)).filter((c) => /^RALLY/i.test(c[0]) && okLL(Number(c[1]), Number(c[2]))).map((c) => ({ lat: Number(c[1]), lon: Number(c[2]), alt: Number(c[3]) || 0 })); if (!r.length) throw new Error('not_rally'); return r; }
  const writeRally = (list) => ['#saved by Master Planner', ...list.map((q) => ['RALLY', q.lat, q.lon, q.alt, 0, 0, 0].join('\t')), ''].join('\r\n');
  function parsePoi(text) { const out = []; for (const l of rows(text)) { const c = l.split('\t'); const q = { lat: Number(c[0]), lon: Number(c[1]), name: (c[2] || '').slice(0, 80) }; if (c.length > 1 && okLL(q.lat, q.lon) && !out.some((x) => x.lat === q.lat && x.lon === q.lon)) out.push(q); } if (!out.length) throw new Error('not_poi'); return out; }
  const writePoi = (list) => list.map((q) => `${q.lat}\t${q.lon}\t${String(q.name).replace(/[\t\r\n]/g, ' ')}\r\n`).join('');

  // ---- KML / GPX yazma ----
  const alt = (it, home) => (it.frame === 'amsl' ? ['absolute', it.alt] : it.frame === 'terrain' ? ['relativeToGround', it.alt] : ['absolute', (home ? home.alt || 0 : 0) + it.alt]);
  function toKml(m) {
    const path = M.path(m).filter((q) => q.index >= 0); const pos = m.items.map((it, i) => ({ it, i })).filter(({ it }) => it.lat !== null && it.lon !== null);
    const L = (q) => `${q.lon},${q.lat},${alt({ frame: m.items[q.index].frame, alt: q.alt }, m.home)[1]}`; const ring = (pts) => [...pts, pts[0]].map((q) => `${q[1]},${q[0]},0`).join(' ');
    const P = (name, inner, style = '') => `    <Placemark><name>${xesc(name)}</name>${style ? `<styleUrl>#${style}</styleUrl>` : ''}${inner}</Placemark>`;
    const circ = (c) => Array.from({ length: 48 }, (_, i) => G.newpos(c.lat, c.lon, i * 7.5, c.radius));
    return ['<?xml version="1.0" encoding="UTF-8"?>', '<kml xmlns="http://www.opengis.net/kml/2.2">', '  <Document>', `    <name>${xesc(m.name || 'Mission')}</name>`,
      '    <Style id="path"><LineStyle><color>ff24bffb</color><width>3</width></LineStyle></Style>', '    <Style id="inc"><LineStyle><color>ff99d334</color><width>2</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>', '    <Style id="exc"><LineStyle><color>ff5e3ff4</color><width>2</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>',
      ...(m.home ? [P('Home', `<Point><coordinates>${m.home.lon},${m.home.lat},${m.home.alt || 0}</coordinates></Point>`)] : []),
      ...(path.length > 1 ? [P(m.name || 'Path', `<LineString><altitudeMode>absolute</altitudeMode><coordinates>${path.map(L).join(' ')}</coordinates></LineString>`, 'path')] : []),
      ...pos.map(({ it, i }) => { const a = alt(it, m.home); return P(String(i + 1), `<Point><altitudeMode>${a[0]}</altitudeMode><coordinates>${it.lon},${it.lat},${a[1]}</coordinates></Point>`); }),
      ...m.fence.polygons.map((g, i) => P(`Fence ${i + 1}`, `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ring(g.points)}</coordinates></LinearRing></outerBoundaryIs></Polygon>`, g.inclusion ? 'inc' : 'exc')),
      ...m.fence.circles.map((c, i) => P(`Fence circle ${i + 1}`, `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ring(circ(c))}</coordinates></LinearRing></outerBoundaryIs></Polygon>`, c.inclusion ? 'inc' : 'exc')),
      ...m.rally.map((q, i) => P(`Rally ${i + 1}`, `<Point><coordinates>${q.lon},${q.lat},${q.alt}</coordinates></Point>`)), '  </Document>', '</kml>', ''].join('\n');
  }
  function toGpx(m) {
    const pos = m.items.map((it, i) => ({ it, i })).filter(({ it }) => it.lat !== null && it.lon !== null); const roi = ({ it }) => it.type === 'roi' || (it.type === 'cmd' && it.p.command > 95);
    const e = (it) => `<ele>${alt(it, m.home)[1]}</ele>`;
    return ['<?xml version="1.0" encoding="UTF-8"?>', '<gpx version="1.1" creator="Master Planner" xmlns="http://www.topografix.com/GPX/1/1">', ...(m.home ? [`  <wpt lat="${m.home.lat}" lon="${m.home.lon}"><ele>${m.home.alt || 0}</ele><name>Home</name></wpt>`] : []),
      ...pos.filter(roi).map(({ it, i }) => `  <wpt lat="${it.lat}" lon="${it.lon}">${e(it)}<name>${i + 1}</name></wpt>`), `  <rte><name>${xesc(m.name || 'Mission')}</name>`, ...pos.filter((q) => !roi(q)).map(({ it, i }) => `    <rtept lat="${it.lat}" lon="${it.lon}">${e(it)}<name>${i + 1}</name></rtept>`), '  </rte>', '</gpx>', ''].join('\n');
  }

  // ---- Görev dosyaları (hoşgörülü okuma) ----
  // geo(komut) → komutun konum ya da irtifa sütunu var mı (yoksa p5/p6 ham sayıdır; Mission Planner bunları da frame 3 ile yazar)
  function readWpl(text, geo = () => true) {
    const L = String(text).replace(/^\ufeff/, '').split(/\r?\n/); if (!/^\s*QGC WPL \d+/.test(L[0] || '')) throw new Error('not_wpl');
    const sets = { mission: [], fence: [], rally: [] }; let first = true;
    for (const l of L.slice(1)) {
      if (/^\s*(#|$)/.test(l)) continue; const c = l.trim().split(/[\t ,]+/).map(Number); if (c.length <= 9 || !Number.isFinite(c[3])) continue;
      const cmd = c[3] === 99 ? 0 : c[3]; const kind = cmd >= 5000 && cmd <= 5004 ? 'fence' : cmd === 5100 ? 'rally' : 'mission';
      if (kind === 'mission' && first && c[0] !== 0) sets.mission.push({ seq: -1, frame: 0, command: 16, x: 0, y: 0, z: 0 }); if (kind === 'mission') first = false;
      const raw = c[2] === 2 || (sets.mission.length > 0 && kind === 'mission' && !geo(cmd)); const k = raw ? 1 : 1e7;
      sets[kind].push({ seq: sets[kind].length, frame: raw ? 2 : c[2], command: cmd, param1: c[4], param2: c[5], param3: c[6], param4: c[7], x: Math.round(c[8] * k * 1e3) / 1e3, y: Math.round(c[9] * k * 1e3) / 1e3, z: c[10] || 0 });
    }
    for (const q of [...sets.mission, ...sets.fence, ...sets.rally]) if (q.frame !== 2) { q.x = Math.round(q.x); q.y = Math.round(q.y); }
    sets.mission.forEach((q, i) => { q.seq = i; });
    const m = M.fromMav(sets, { firmware: 'ardupilot' }); m.items.forEach((it) => { if (it.type === 'waypoint' && it.p.yaw === 0) it.p.yaw = null; }); return m;
  }
  // Çit ve toplanma noktaları da WPL olarak (Mission Planner çit/ralli kiplerindeki kayıt)
  function writeWpl(m, kind = 'mission') {
    if (kind === 'mission') return M.toWpl(m);
    return ['QGC WPL 110', ...M.toMav(m)[kind].map((o, i) => [i, 0, o.frame, o.command, o.param1, o.param2, o.param3, o.param4, o.x / 1e7, o.y / 1e7, o.z, 1].join('\t'))].join('\n') + '\n';
  }
  // QGC .plan, eski .mission (fileType yok) ve Mission Planner .mission
  function readPlan(text) {
    const j = JSON.parse(String(text).replace(/^\ufeff/, '')); const ms = j && (j.mission || (Array.isArray(j.items) ? j : null)); if (!ms || !Array.isArray(ms.items)) throw new Error('not_plan');
    const items = ms.items.map((it) => (it && !it.type && Number.isFinite(it.command) ? { ...it, type: 'SimpleItem', params: it.params || [it.param1, it.param2, it.param3, it.param4, ...(it.coordinate || [0, 0, 0])] } : it && it.type === 'missionItem' ? { ...it, type: 'SimpleItem', params: [it.param1, it.param2, it.param3, it.param4, ...(it.coordinate || [0, 0, 0])] } : it));
    const h = ms.plannedHomePosition; const home = Array.isArray(h) ? h : h && Array.isArray(h.coordinate) ? h.coordinate : null;
    return M.fromPlan({ ...j, fileType: 'Plan', mission: { ...ms, items, plannedHomePosition: home } });
  }

  // ---- JPEG: boyut, odak, algılayıcı kestirimi ve konum ----
  function parseExif(b) {
    if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error('not_jpeg');
    const v = view(b); const out = {}; let o = 2; let tiff = -1;
    while (o + 4 <= b.length && b[o] === 0xff) { const m = b[o + 1]; if (m === 0xff) { o++; continue; } if (m === 0xda || m === 0xd9) break; const len = v.getUint16(o + 2); if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m) && o + 9 <= b.length) { out.imageH = v.getUint16(o + 5); out.imageW = v.getUint16(o + 7); } if (m === 0xe1 && tiff < 0 && b[o + 4] === 0x45 && b[o + 5] === 0x78 && b[o + 6] === 0x69 && b[o + 7] === 0x66) tiff = o + 10; o += 2 + len; }
    if (tiff > 0 && tiff + 8 < b.length) {
      const le = b[tiff] === 0x49; const u16 = (q) => (q + 2 <= b.length ? v.getUint16(q, le) : 0); const u32 = (q) => (q + 4 <= b.length ? v.getUint32(q, le) : 0);
      const ifd = (at) => { const t = {}; if (at <= tiff || at + 2 > b.length) return t; const n = u16(at); for (let i = 0; i < n && at + 14 + i * 12 <= b.length; i++) { const e = at + 2 + i * 12; const type = u16(e + 2); const cnt = u32(e + 4); const sz = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 1; const p = sz * cnt > 4 ? tiff + u32(e + 8) : e + 8; if (cnt > 65536 || p + sz * cnt > b.length) continue;
        t[u16(e)] = type === 2 ? String.fromCharCode(...b.subarray(p, p + Math.min(cnt, 200))).replace(/\0.*$/, '').trim() : Array.from({ length: Math.min(cnt, 8) }, (_, k) => (type === 5 || type === 10 ? (type === 10 ? v.getInt32(p + k * 8, le) / v.getInt32(p + k * 8 + 4, le) : u32(p + k * 8) / u32(p + k * 8 + 4)) : type === 3 ? u16(p + k * 2) : type === 4 || type === 9 ? u32(p + k * 4) : b[p + k])); } return t; };
      const t0 = ifd(tiff + u32(tiff + 4)); const ex = t0[0x8769] ? ifd(tiff + t0[0x8769][0]) : {}; const gps = t0[0x8825] ? ifd(tiff + t0[0x8825][0]) : {};
      out.name = [t0[0x10f], t0[0x110]].filter(Boolean).join(' '); const n = (k) => (ex[k] && Number.isFinite(ex[k][0]) && ex[k][0] > 0 ? ex[k][0] : 0);
      if (n(0xa002)) out.imageW = n(0xa002); if (n(0xa003)) out.imageH = n(0xa003); if (n(0x920a)) out.focal = n(0x920a);
      const unit = { 2: 25.4, 3: 10, 4: 1, 5: 0.001 }[n(0xa210) || 2]; const f35 = n(0xa405);
      if (n(0xa20e) && n(0xa20f) && out.imageW) { out.sensorW = (out.imageW / n(0xa20e)) * unit; out.sensorH = (out.imageH / n(0xa20f)) * unit; }
      if ((!out.sensorW || out.sensorW > 80 || out.sensorW < 1) && f35 && out.focal && out.imageW) { const diag = (43.267 * out.focal) / f35; const k = diag / Math.hypot(out.imageW, out.imageH); out.sensorW = out.imageW * k; out.sensorH = out.imageH * k; }
      if (out.sensorW) { out.sensorW = Math.round(out.sensorW * 100) / 100; out.sensorH = Math.round(out.sensorH * 100) / 100; }
      const dms = (a, r) => (Array.isArray(a) && a.length > 2 ? (a[0] + a[1] / 60 + a[2] / 3600) * (/[SW]/.test(r || '') ? -1 : 1) : NaN); const la = dms(gps[2], gps[1]); const lo = dms(gps[4], gps[3]); if (okLL(la, lo)) { out.lat = la; out.lon = lo; if (gps[6]) out.alt = gps[6][0] * (gps[5] && gps[5][0] === 1 ? -1 : 1); }
    }
    return out;
  }

  const api = { parseXml, parseKml, parseKmz, parseGpx, parseShp, parseDbf, parsePrj, parseDxf, parseGeoJson, unzip, zip, toKmz, parsePoly, writePoly, parseFen, writeFen, parseRally, writeRally, parsePoi, writePoi, toKml, toGpx, readWpl, writeWpl, readPlan, parseExif };
  if (node) module.exports = api; else (root.FP = root.FP || {}).files = api;
})(typeof self !== 'undefined' ? self : this);
