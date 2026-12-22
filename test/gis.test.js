'use strict';

// Harita katmanları: GeoTIFF ve GeoPackage okuyucuları, ortak katman listesi, uçuş planına aktarma.
// test/fixtures/gis dosyaları GDAL ile üretilmiştir (bağımsız yazıcı): 192×192 dört renkli görüntü, 96×96 yükseklik, karo ve çizim paketleri
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmp } = require('./helpers');
const { createLayers } = require('../src/gis/layers');
const { openTiff } = require('../src/gis/tiff');
const { createRaster } = require('../src/gis/raster');
const { fromEpsg } = require('../src/gis/proj');
const { readVector } = require('../src/gis/gpkg');

const fx = (n) => path.join(__dirname, 'fixtures', 'gis', n);
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≈ ${b} (±${e})`);
const tileOf = (lat, lon, z) => { const n = 2 ** z; const s = Math.sin((lat * Math.PI) / 180); return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
async function pixel(r, lat, lon, z) { const [x, y] = tileOf(lat, lon, z); const t = await r.tile(z, Math.floor(x), Math.floor(y)); if (!t) return null; const i = (Math.floor((y % 1) * 256) * 256 + Math.floor((x % 1) * 256)) * 4; return [...t.subarray(i, i + 4)]; }

test('izdüşüm: UTM, TUREF 3 derece, Web Mercator; ters dönüşüm kapanır', () => {
  // Beklenen değerler pyproj (PROJ 9) çıktısıdır
  for (const [epsg, x, y] of [[32636, 488575.013, 4419497.056], [5255, 488570.441, 4421265.562], [3857, 3658659.780, 4855122.041]]) { const p = fromEpsg(epsg); const q = p.fwd(39.9255, 32.8663); near(q[0], x, 0.01, `${epsg} x`); near(q[1], y, 0.01, `${epsg} y`); }
  for (const epsg of [32636, 32736, 5255, 23036, 3857, 4326]) { const p = fromEpsg(epsg); const q = p.fwd(39.9255, 32.8663); const b = p.inv(q[0], q[1]); near(b[0], 39.9255, 1e-6, `${epsg} enlem`); near(b[1], 32.8663, 1e-6, `${epsg} boylam`); }
});

test('GeoTIFF: UTM görüntü yerine ve rengine göre karolanır, dışı saydamdır, uzak bakış küçük kopyadan', async () => {
  const s = openTiff(fx('rgb_utm36.tif'), {}); const r = createRaster(s); const p = fromEpsg(32636); const at = (e, n) => p.inv(488000 + e, 4419900 - n);
  for (const z of [18, 20]) {
    assert.deepEqual(await pixel(r, ...at(48, 48), z), [255, 0, 0, 255], `sol üst z${z}`); assert.deepEqual(await pixel(r, ...at(144, 48), z), [0, 255, 0, 255]); assert.deepEqual(await pixel(r, ...at(48, 144), z), [0, 0, 255, 255]); assert.deepEqual(await pixel(r, ...at(144, 144), z), [200, 200, 200, 255]);
    const out = await pixel(r, ...at(-30, 48), z); assert.ok(!out || out[3] === 0, 'görüntünün dışı saydam');
  }
  const far = await pixel(r, ...at(48, 48), 16); assert.ok(far[0] > 240 && far[1] < 15 && far[3] === 255, String(far)); assert.equal(await r.tile(18, 0, 0), null); r.close(); s.close();
});

test('yükseklik GeoTIFF: arazi sayılır, veri olmayan yer saydam, yüksek yer farklı renkte', async () => {
  const s = openTiff(fx('dem.tif'), {}); const r = createRaster(s); const p = fromEpsg(5255); const at = (e, n) => p.inv(488000 + e, 4419900 - n); assert.equal(r.terrain, true);
  const hole = await pixel(r, ...at(96, 20), 18); assert.ok(!hole || hole[3] === 0); const lo = await pixel(r, ...at(10, 120), 18); const hi = await pixel(r, ...at(180, 120), 18); assert.equal(lo[3], 255); assert.equal(hi[3], 255); assert.notDeepEqual(lo, hi); r.close(); s.close();
});

test('GeoPackage çizimleri: nokta, çizgi, alan, çoklu alan UTM’den WGS84’e; öznitelik adı', () => {
  const g = readVector(fx('vector.gpkg')); assert.deepEqual([g.points.length, g.lines.length, g.polygons.length], [1, 1, 3]); const q = g.points[0]; near(q.lat, 39.9255, 1e-7); near(q.lon, 32.8663, 1e-7); assert.equal(q.name, 'nokta');
  assert.equal(g.lines[0].pts.length, 3); near(g.lines[0].pts[1][0], 39.93, 1e-7); assert.deepEqual(g.polygons.map((x) => x.name).sort(), ['alan', 'çoklu', 'çoklu']);
});

test('katman listesi: ekle, sırala, değiştir, kaldır; yeniden açılışta sürer; bozuk ve konumsuz dosya reddedilir', async () => {
  let store = []; let n = 0; const make = () => { const l = createLayers(); l.configure({ load: () => store, save: (v) => { store = JSON.parse(JSON.stringify(v)); }, decode: null }); return l; }; const L = make(); L.onChange(() => n++);
  const [a] = await L.add(fx('rgb_utm36.tif')); const [b] = await L.add(fx('vector.gpkg')); const [c] = await L.add(fx('tiles.gpkg')); assert.deepEqual([a.kind, b.kind, c.kind], ['raster', 'vector', 'raster']); assert.ok(n >= 3);
  near(a.box[0], 39.92739, 1e-4); near(a.box[3], 32.86181, 1e-4); const [x, y] = tileOf((a.box[0] + a.box[1]) / 2, (a.box[2] + a.box[3]) / 2, 18); const t = await L.tile(a.id, 18, Math.floor(x), Math.floor(y)); assert.equal(t.subarray(1, 4).toString(), 'PNG'); const blank = await L.tile(a.id, 18, 0, 0); assert.ok(blank.length < 100, 'dışarıdaki karo boş görüntü'); assert.equal(await L.tile('ffffffffffff', 1, 0, 0), null);
  const fc = await L.features(b.id); assert.equal(fc.features.length, 5); near(fc.features.find((f) => f.geometry.type === 'Point').geometry.coordinates[0], 32.8663, 1e-6);
  // Özgün ızgaradaki paket karosu yeniden örneklenmeden verilir
  const [cx, cy] = tileOf((c.box[0] + c.box[1]) / 2, (c.box[2] + c.box[3]) / 2, 17); const direct = await L.tile(c.id, 17, Math.floor(cx), Math.floor(cy)); assert.equal(direct.subarray(1, 4).toString(), 'PNG');
  const ids = async () => (await L.list()).map((l) => l.id); const before = await ids(); L.move(before[0], 1); assert.deepEqual(await ids(), [before[1], before[0], before[2]]); L.update(a.id, { on: false, opacity: 0.4, path: '/etc/passwd' }); const u = (await L.list()).find((l) => l.id === a.id); assert.equal(u.on, false); assert.equal(u.opacity, 0.4); assert.equal(store.find((l) => l.id === a.id).path, fx('rgb_utm36.tif'), 'yol dışarıdan değişmez');
  await assert.rejects(L.add(fx('nogeo.tif')), (e) => e.code === 'no_georef'); const bad = path.join(tmp, 'bozuk.tif'); fs.writeFileSync(bad, 'II*\0çöp'); await assert.rejects(L.add(bad)); const badG = path.join(tmp, 'bozuk.gpkg'); fs.writeFileSync(badG, 'x'); await assert.rejects(L.add(badG)); assert.equal((await ids()).length, 3);
  L.remove(b.id); L.closeAll(); const M = make(); assert.deepEqual((await M.list()).map((l) => [l.name, l.on]), store.map((l) => [l.name, l.on])); assert.equal(store.length, 2); M.closeAll();
});

test('katman dosyası silinirse listede hatayla kalır', async () => {
  const f = path.join(tmp, 'gecici.tif'); fs.copyFileSync(fx('rgb_utm36.tif'), f); const L = createLayers(); L.configure({ load: () => [], save: () => {}, decode: null }); await L.add(f); L.closeAll(); fs.rmSync(f); const [l] = await L.list(); assert.equal(l.error, 'missing');
});

test('uçuş planı: GeoPackage çizimleri aktarılır, GeoTIFF harita katmanı olur', async () => {
  let pick = null; const gis = require('../src/gis/layers').layers; let store = []; gis.configure({ load: () => store, save: (v) => { store = v; }, decode: null });
  const S = require('../src/services/fp').create({ openFile: async () => pick, load: (_k, d) => d, save: () => {}, service: () => null, emit: () => {}, onVehicle: () => () => {}, vehicle: () => null, dirs: { data: (...a) => path.join(tmp, ...a), userData: () => tmp, logs: () => tmp }, saveFile: async (o) => { fs.writeFileSync(path.join(tmp, 'c.kmz'), o.data); return path.join(tmp, 'c.kmz'); } }).methods;
  pick = fx('vector.gpkg'); const v = await S.openGeo({ exts: ['gpkg'] }); assert.ok(v.ok, v.error); assert.equal(v.data.polygons.length, 3); assert.ok(!v.layer);
  pick = fx('rgb_utm36.tif'); const r = await S.openGeo({ exts: ['tif'] }); assert.ok(r.ok, r.error); assert.equal(r.layer.kind, 'raster'); assert.equal(store.length, 1); pick = fx('nogeo.tif'); assert.equal((await S.openGeo({ exts: ['tif'] })).error, 'no_georef');
  const k = await S.saveKmz('x', '<kml/>'); assert.ok(k.ok); assert.equal(fs.readFileSync(k.path).readUInt32LE(0), 0x04034b50); gis.closeAll();
});
