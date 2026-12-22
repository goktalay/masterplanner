'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { tmp, waitFor } = require('./helpers');
const M = require('../src/mav/mission');
const G = require('../src/fp/geo');
const grid = require('../src/fp/grid');
const pat = require('../src/fp/patterns');
const F = require('../src/fp/files');
const T = require('../src/fp/tools');
const { MavVehicle } = require('../src/mav/vehicle');
const { createSim } = require('./sim/vehicle-sim');
const DB = require('../src/data/fp-mavcmd.json');

const C = [39.9255, 32.8663]; const Z = 36; const c0 = G.toUTM(C[0], C[1]);
const at = (e, n) => G.fromUTM(c0.x + e, c0.y + n, Z); // UTM ızgarasında metre kayması
const xy = (q) => { const u = G.toUTM(q.lat !== undefined ? q.lat : q[0], q.lon !== undefined ? q.lon : q[1], Z); return [u.x - c0.x, u.y - c0.y]; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} ≈ ${b} (±${tol})`);
const wp = (lat, lon, alt = 50, frame = 'rel') => grid.mk(16, [], { lat, lon, alt, frame });
const doc = (o) => M.normalize({ home: { lat: C[0], lon: C[1], alt: 900 }, items: [], ...o });

test('coğrafya: UTM ve MGRS bilinen değerler, biçim çevrimleri', () => {
  const u = G.toUTM(43.642567, -79.387139); // CN Tower: 17T 630084 4833438
  assert.strictEqual(u.zone, 17); near(u.x, 630084, 1); near(u.y, 4833438, 1);
  for (const f of ['dd', 'dms', 'utm', 'mgrs']) for (const q of [C, [-33.8568, 151.2153]]) { const r = G.parse(G.format(q[0], q[1], f)); near(G.distance(q[0], q[1], r[0], r[1]), 0, 1.6, f); }
  assert.strictEqual(G.parse('merhaba'), null);
});

test('coğrafya: çokgen alanı ve öteleme', () => {
  const sq = [at(0, 0), at(100, 0), at(100, 100), at(0, 100)];
  near(G.area(sq), 10000, 20);
  near(G.area(G.offset(sq, 10)[0]), 14400, 30); near(G.area(G.offset(sq, -10)[0]), 6400, 20); assert.strictEqual(G.offset(sq, -60).length, 0);
  const H = [[0, 0], [100, 0], [100, 10], [60, 10], [60, 12], [100, 12], [100, 60], [0, 60], [0, 12], [40, 12], [40, 10], [0, 10]].map((q) => at(...q));
  assert.strictEqual(G.offset(H, -3).length >= 1, true);
});

test('Survey Grid: hatlar çokgenin içinde, hat ve fotoğraf aralığı, taşma, lead-in', () => {
  const poly = [at(0, 0), at(300, 0), at(300, 200), at(0, 200)];
  const g = grid.createGrid({ polygon: poly, distance: 40, spacing: 25, angle: 0, alt: 80, startFrom: 'BottomLeft', overshoot1: 15, overshoot2: 5, leadin1: 20, leadin2: 10 });
  const S = g.filter((q) => q.tag === 'S').map(xy); const SM = g.filter((q) => q.tag === 'SM').map(xy); const E = g.filter((q) => q.tag === 'E').map(xy); const ME = g.filter((q) => q.tag === 'ME').map(xy);
  assert.ok(S.length === 7 || S.length === 8, `hat sayısı ${S.length}`);
  for (let i = 1; i < SM.length; i++) near(Math.abs(SM[i][0] - SM[i - 1][0]), 40, 0.1, 'hat aralığı');
  assert.ok(SM[0][0] < 45, 'sol alttan başlar'); near(SM[0][1], 0, 0.1); near(S[0][1], -20, 0.1, 'lead-in 1'); near(E[0][1] - ME[0][1], 15, 0.1, 'overshoot 1');
  near(S[1][1], 210, 0.1, 'dönüş hattında lead-in 2'); near(E[1][1], -5, 0.1, 'overshoot 2');
  const ph = g.filter((q) => q.tag === 'M').map(xy); for (const q of ph) assert.ok(q[1] >= -0.01 && q[1] <= 200.01);
  const rows = new Set(ph.map((q) => Math.round(q[1] * 10) / 10)); assert.strictEqual(rows.size, 8, 'bütün hatlarda fotoğraflar aynı dik çizgide'); // 200/25
  assert.ok(g.every((q) => q.alt === 80));
});

test('Survey Grid: girintili çokgen hattı böler; hat atlama; çapraz; sınır durumları', () => {
  const U = [[0, 0], [300, 0], [300, 200], [200, 200], [200, 50], [100, 50], [100, 200], [0, 200]].map((q) => at(...q));
  const g = grid.createGrid({ polygon: U, distance: 20, spacing: 0, angle: 90, startFrom: 'BottomLeft' });
  for (let i = 0; i < g.length; i += 4) { const a = xy(g[i + 1]); const b = xy(g[i + 2]); if (a[1] > 51) assert.ok(Math.abs(a[0] - b[0]) < 101, 'oyuğun üstünden tek hat geçmez'); }
  const total = g.filter((_q, i) => i % 4 === 1).reduce((s, q, i) => s + Math.abs(xy(q)[0] - xy(g[i * 4 + 2])[0]), 0); near(total * 20, G.area(U), G.area(U) * 0.15, 'kapsama');
  const sq = [at(0, 0), at(300, 0), at(300, 300), at(0, 300)]; const skip = grid.createGrid({ polygon: sq, distance: 20, angle: 0, minLane: 1, startFrom: 'BottomLeft' }).filter((q) => q.tag === 'SM').map((q) => xy(q)[0]);
  const plain = grid.createGrid({ polygon: sq, distance: 20, angle: 0, startFrom: 'BottomLeft' }).filter((q) => q.tag === 'SM').map((q) => xy(q)[0]);
  assert.deepStrictEqual(skip.map(Math.round).sort((a, b) => a - b), plain.map(Math.round).sort((a, b) => a - b), 'hat atlama hat kaybetmez'); assert.ok(Math.abs(skip[1] - skip[0]) > 25);
  const x = grid.createCross({ polygon: sq, distance: 50, angle: 0, crossgrid: true, startFrom: 'BottomLeft' }); assert.ok(x.length > 1.8 * grid.createGrid({ polygon: sq, distance: 50, angle: 0 }).length);
  assert.deepStrictEqual(grid.createGrid({ polygon: sq.slice(0, 2) }), []); assert.deepStrictEqual(grid.createGrid({ polygon: sq, distance: 0.1, spacing: 0.1 }), []);
  near(grid.longestAngle([at(0, 0), at(500, 0), at(500, 100), at(0, 100)]) % 180, 90, 0.5);
});

test('kamera: GSD, ayak izi, aralıklar; ayak izi köşeleri', () => {
  const cam = { focal: 35, imageW: 6000, imageH: 4000, sensorW: 23.5, sensorH: 15.6 };
  const k = grid.camera(cam, 100, { overlap: 80, sidelap: 60 });
  near(k.footW, 67.14, 0.01); near(k.footH, 44.57, 0.01); near(k.gsd, 1.114, 0.001); near(k.spacing, 8.914, 0.01); near(k.distance, 26.857, 0.01); near(grid.altForGsd(cam, k.gsd), 100, 1e-6);
  const p = grid.camera(cam, 100, { overlap: 80, sidelap: 60, topDown: false }); near(p.spacing, 13.43, 0.01);
  const f = grid.footprint(C[0], C[1], 60, 40, 90).map(xy); near(Math.max(...f.map((q) => q[0])), 20, 0.05); near(Math.max(...f.map((q) => q[1])), 30, 0.05);
});

test('tarama görevi: tetikleme biçimleri, uçuşa bölme ve atlama hedefleri', () => {
  const poly = [at(0, 0), at(200, 0), at(200, 160), at(0, 160)]; const g = grid.createGrid({ polygon: poly, distance: 40, spacing: 25, angle: 0, alt: 60 });
  const cmds = (o) => grid.buildMission(g, o).map((it) => M.itemToMav(M.normalizeItem(it, { alt: 50, frame: 'rel' })));
  const lines = g.filter((q) => q.tag === 'S').length; const photos = g.filter((q) => q.tag === 'M').length;
  const whole = cmds({ trigger: 'dist', spacing: 25 }).filter((o) => o.command === 206); assert.deepStrictEqual(whole.map((o) => o.param1), [25, 0]);
  const brk = cmds({ trigger: 'dist', spacing: 25, breakTrigger: true }).filter((o) => o.command === 206).map((o) => o.param1); assert.strictEqual(brk.filter((v) => v === 25).length, lines); assert.strictEqual(brk[brk.length - 1], 0);
  const dig = cmds({ trigger: 'digicam' }).filter((o) => o.command === 203); assert.strictEqual(dig.length, photos); assert.ok(dig.every((o) => o.param1 === 1 && o.x === 1 && o.frame === 2), 'p5=1 deklanşör');
  assert.strictEqual(cmds({ trigger: 'repeatservo', repeat: { servo: 9, pwm: 1900, cycle: 1 } }).filter((o) => o.command === 184 && o.param1 === 9 && o.param2 === 1900).length, photos);
  assert.deepStrictEqual([...new Set(cmds({ trigger: 'setservo', servo: { no: 10, low: 1100, high: 1900 } }).filter((o) => o.command === 183).map((o) => o.param2))], [1100, 1900]);
  assert.strictEqual(cmds({ trigger: 'relay', relay: { no: 2 }, breakTrigger: true }).filter((o) => o.command === 181).length, lines * 2);
  const hh = cmds({ headingHold: 45, delay: 3 }); assert.ok(hh.filter((o) => o.command === 115).every((o) => o.param1 === 45)); assert.ok(hh.filter((o) => o.command === 16).every((o) => o.param1 === 3));
  const sp = cmds({ speed: 7, restoreSpeed: 5, speedType: 1 }).filter((o) => o.command === 178); assert.deepStrictEqual(sp.map((o) => [o.param1, o.param2]), [[1, 7], [1, 5]]);
  const split = grid.buildMission(g, { trigger: 'dist', spacing: 25, split: 2, takeoff: true, takeoffAlt: 20, land: 'rtl' });
  const jumps = split.filter((it) => it.type === 'jump'); assert.strictEqual(jumps.length, 2); for (const j of jumps) assert.strictEqual(split[j.p.item - 1].type, 'takeoff', 'atlama kalkışa gider');
  const single = grid.buildMission(g, {}).filter((it) => it.type === 'waypoint'); assert.strictEqual(split.filter((it) => it.type === 'waypoint').length, single.length, 'bölme nokta kaybetmez');
  assert.throws(() => grid.buildMission(g, { split: 2 }), /split_needs_land/);
});

test('koridor: tek hat ve üç hat, köşede sabit uzaklık', () => {
  const line = [at(0, 0), at(200, 0), at(200, 200)];
  assert.strictEqual(grid.createCorridor({ line, width: 10, distance: 20, spacing: 0 }).filter((q) => q.tag === 'E').length, 1);
  const g = grid.createCorridor({ line, width: 40, distance: 20, spacing: 25, alt: 70 }); assert.strictEqual(g.filter((q) => q.tag === 'E').length, 3);
  const corners = []; const legs = g.filter((q) => q.tag !== 'M').map(xy); for (const q of legs) if (Math.abs(q[0]) > 150 && Math.abs(q[1]) < 60) corners.push(q.map(Math.round).join());
  assert.ok(corners.includes('180,20') && corners.includes('200,0') && corners.includes('220,-20'), corners.join(' '));
});

test('sarmal: her tur içe kayar, çokgen bitince durur', () => {
  const poly = [at(0, 0), at(200, 0), at(200, 200), at(0, 200)]; const g = grid.createSpiral({ polygon: poly, distance: 30, laps: 50, startFrom: 'BottomLeft' });
  assert.strictEqual(g.length, 16); const last = g.slice(-4).map(xy); for (const q of last) assert.ok(q[0] > 89 && q[0] < 111);
});

test('cephe taraması: irtifa katları, yüze bakış, eğimli yüzde geri çekilme, dönüş yolu', () => {
  const line = [at(0, 0), at(100, 0)]; const g = grid.createFace({ line, height: 20, vertSpacing: 5, distance: 15, faceAngle: 90 });
  assert.deepStrictEqual([...new Set(g.map((q) => q.alt))], [0, 5, 10, 15, 20]); for (const q of g) near(xy(q)[1], -15, 0.05, 'yüze uzaklık'); // doğuya giden hattın sağı güneydir
  const y = grid.buildFace(g, { trigger: 'dist', spacing: 5, takeoff: true, land: 'rtl' }).filter((it) => it.type === 'yaw').map((it) => it.p.angle % 360); assert.ok(y.length > 5 && y.every((v) => v < 2 || v > 358), `kuzeye (yüze) bakar: ${y}`);
  const s = grid.createFace({ line, height: 20, vertSpacing: 5, distance: 15, faceAngle: 45, flip: true }); const top = s[s.length - 1]; near(xy(top)[1], 15 - top.alt, 0.1, '45° yüz: yükseldikçe yüze doğru kayar');
  const h = grid.createFace({ line, height: 20, vertSpacing: 5, distance: 15, faceAngle: 90, pathHome: true }); assert.strictEqual(h.filter((q) => q.tag === 'R').length, 4); near(G.distance(h[h.length - 1].lat, h[h.length - 1].lon, h[0].lat, h[0].lon), 0, 0.1, 'başa döner');
});

test('.grid dosyası: yaz-oku ve Mission Planner çıktısı', () => {
  const o = { polygon: [C, at(100, 0), at(0, 100)], camera: 'A & B <1>', alt: 120, angle: 45, topDown: true, distance: 30, spacing: 12, trigger: 'digicam', land: 'rtl', split: 2, crossgrid: true, startFrom: 'TopLeft' };
  const r = grid.fromGridXml(grid.toGridXml(o)); for (const k of ['camera', 'alt', 'angle', 'topDown', 'distance', 'spacing', 'trigger', 'land', 'split', 'crossgrid', 'startFrom']) assert.strictEqual(r[k], o[k], k); near(r.polygon[1][1], o.polygon[1][1], 1e-12);
  const mp = '<?xml version="1.0"?><GridData xmlns:xsi="x"><poly><PointLatLngAlt><Lat>1.5</Lat><Lng>2.5</Lng><Alt>0</Alt><Tag /></PointLatLngAlt></poly><camera>NX500</camera><alt>100</alt><camdir>true</camdir><setservo_no>6</setservo_no><trigdist>true</trigdist><autotakeoff>true</autotakeoff><autotakeoff_RTL>false</autotakeoff_RTL></GridData>';
  const q = grid.fromGridXml(mp); assert.deepStrictEqual([q.polygon, q.camera, q.alt, q.servoNo, q.trigger, q.land], [[[1.5, 2.5]], 'NX500', 100, 6, 'dist', 'land']); assert.throws(() => grid.fromGridXml('<x/>'), /not_grid/);
});

test('desenler: daire, helis, dairesel tarama, aramalar, yazı', () => {
  const c = pat.circle({ lat: C[0], lon: C[1], radius: 50, points: 20, direction: -1, alt: 30 }); assert.strictEqual(c.length, 21); for (const it of c) near(G.distance(C[0], C[1], it.lat, it.lon), 50, 0.2); near(G.bearing(C[0], C[1], c[5].lat, c[5].lon), 270, 0.5, 'ters yön');
  const s = pat.splineCircle({ lat: C[0], lon: C[1] }); assert.strictEqual(M.normalizeItem(s[0], {}).p.command, 201); const alts = s.slice(1).map((i) => i.alt); assert.strictEqual(alts[0], 5); assert.strictEqual(alts[alts.length - 1], 20); assert.ok(alts.every((v, i) => !i || v >= alts[i - 1]));
  const v = pat.circleSurvey({ lat: C[0], lon: C[1], photos: 4 }); assert.strictEqual(v.length, 1 + 6 * 5 * 2); assert.strictEqual(v[1].p.hold, 2);
  const q = pat.expandingSquare({ lat: C[0], lon: C[1], spacing: 50, legs: 5 }); const d = q.slice(1).map((it, i) => Math.round(G.distance(q[i].lat, q[i].lon, it.lat, it.lon))); assert.deepStrictEqual(d, [50, 50, 100, 100, 150]);
  const vs = pat.sector({ lat: C[0], lon: C[1], radius: 200 }); assert.strictEqual(vs.length, 10); for (let i = 1; i < vs.length; i++) near(G.distance(vs[i - 1].lat, vs[i - 1].lon, vs[i].lat, vs[i].lon), 200, 1);
  const t = pat.text({ lat: C[0], lon: C[1], text: 'Şİ1', size: 12 }).map(xy); assert.ok(t.length > 10); near(Math.max(...t.map((z) => z[1])), 12, 0.1); near(Math.min(...t.map((z) => z[1])), 0, 0.1); assert.strictEqual(pat.text({ lat: C[0], lon: C[1], text: 'şi' }).length, pat.text({ lat: C[0], lon: C[1], text: 'SI' }).length);
});

// ---- Dosyalar ----
test('KML: stil, çokgen, çizgi, nokta, bindirme görüntüsü; KMZ', () => {
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Style id="s"><LineStyle><color>ff0000ff</color><width>4</width></LineStyle></Style><StyleMap id="m"><Pair><key>normal</key><styleUrl>#s</styleUrl></Pair></StyleMap>
<Placemark><name><![CDATA[A & <b>]]></name><styleUrl>#m</styleUrl><MultiGeometry><LineString><coordinates>32,39,10 32.1,39.1,20</coordinates></LineString><Polygon><outerBoundaryIs><LinearRing><coordinates>1,2 3,2 3,4 1,2</coordinates></LinearRing></outerBoundaryIs></Polygon></MultiGeometry></Placemark>
<Placemark><name>P&#231;</name><Point><coordinates> 5,6,7 </coordinates></Point></Placemark><GroundOverlay><name>g</name><Icon><href>img/a.png</href></Icon><LatLonBox><north>2</north><south>1</south><east>4</east><west>3</west></LatLonBox></GroundOverlay></Document></kml>`;
  const r = F.parseKml(kml); assert.strictEqual(r.lines[0].color, '#ff0000'); assert.strictEqual(r.lines[0].name, 'A & <b>'); assert.deepStrictEqual(r.lines[0].pts[1], [39.1, 32.1, 20]); assert.strictEqual(r.polygons[0].pts.length, 3); assert.deepStrictEqual(r.points[0], { lat: 6, lon: 5, alt: 7, name: 'Pç' }); assert.deepStrictEqual(r.images[0].corners[0].map((v) => Math.round(v * 1e6) / 1e6), [1, 3]);
  // elle ZIP: biri sıkıştırılmış, biri saklanmış
  const part = (name, data, m) => { const n = Buffer.from(name); const d = m ? zlib.deflateRawSync(data) : data; const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(m, 8); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26); const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(m, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); return { n, l, c, d }; };
  const ps = [part('doc.kml', Buffer.from(kml), 8), part('img/a.png', Buffer.from('PNG!'), 0)]; let off = 0; const loc = []; const cen = []; for (const p of ps) { p.c.writeUInt32LE(off, 42); loc.push(p.l, p.n, p.d); cen.push(p.c, p.n); off += 30 + p.n.length + p.d.length; }
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(2, 10); e.writeUInt32LE(off, 16); const z = F.parseKmz(Buffer.concat([...loc, ...cen, e])); assert.strictEqual(z.images[0].url, `data:image/png;base64,${Buffer.from('PNG!').toString('base64')}`);
  assert.throws(() => F.parseKml('<gpx/>'), /not_kml/);
});

test('SHP: UTM izdüşümü, dbf irtifa ve sıra, çokgen kapanış noktası; bilinmeyen izdüşüm reddedilir', () => {
  const prj = 'PROJCS["WGS_1984_UTM_Zone_36N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",33.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
  const head = Buffer.alloc(100); head.writeInt32BE(9994, 0); const rec = (i, b) => { const h = Buffer.alloc(8); h.writeInt32BE(i, 0); h.writeInt32BE(b.length / 2, 4); return Buffer.concat([h, b]); };
  const pt = (p) => { const b = Buffer.alloc(20); b.writeInt32LE(1, 0); b.writeDoubleLE(p[0], 4); b.writeDoubleLE(p[1], 12); return b; };
  const names = ['wp', 'alt']; const dbh = Buffer.alloc(32 + 64 + 1); dbh[0] = 3; dbh.writeUInt32LE(2, 4); dbh.writeUInt16LE(97, 8); dbh.writeUInt16LE(17, 10); names.forEach((n, i) => { dbh.write(n, 32 + i * 32); dbh.write('N', 43 + i * 32); dbh[48 + i * 32] = 8; }); dbh[96] = 13;
  const dbf = Buffer.concat([dbh, Buffer.from(`${' '}${'2'.padStart(8)}${'55.5'.padStart(8)}`), Buffer.from(`${' '}${'1'.padStart(8)}${'44'.padStart(8)}`)]);
  const r = F.parseShp(Buffer.concat([head, rec(1, pt([c0.x, c0.y])), rec(2, pt([c0.x + 100, c0.y]))]), { dbf, prj }); assert.deepStrictEqual(r.points.map((q) => q.alt), [44, 55.5]); near(G.distance(r.points[1].lat, r.points[1].lon, ...C), 0, 0.01);
  const ring = [[0, 0], [0, 50], [50, 50], [0, 0]]; const pb = Buffer.alloc(44 + 4 + ring.length * 16); pb.writeInt32LE(5, 0); pb.writeInt32LE(1, 36); pb.writeInt32LE(4, 40); ring.forEach((q, i) => { pb.writeDoubleLE(c0.x + q[0], 48 + i * 16); pb.writeDoubleLE(c0.y + q[1], 56 + i * 16); });
  const g = F.parseShp(Buffer.concat([head, rec(1, pb)]), { prj }); assert.strictEqual(g.polygons[0].pts.length, 3); near(G.area(g.polygons[0].pts), 1250, 3);
  assert.throws(() => F.parseShp(Buffer.concat([head, rec(1, pt([1, 2]))]), { prj: 'PROJCS["x",GEOGCS["g",DATUM["D_WGS_1984"]],PROJECTION["Lambert_Conformal_Conic"]]' }), /projection/); assert.throws(() => F.parseShp(Buffer.alloc(200)), /not_shp/);
});

test('DXF, GPX, GeoJSON / ED-269', () => {
  const dxf = (x, y) => ['0', 'SECTION', '2', 'ENTITIES', '0', 'LWPOLYLINE', '8', 'yol', '70', '1', '10', x, '20', y, '10', x + 10, '20', y, '10', x + 10, '20', y + 10, '0', 'LINE', '8', 'a', '10', x, '20', y, '11', x + 5, '21', y + 5, '0', 'ENDSEC', '0', 'EOF'].join('\r\n');
  const r = F.parseDxf(dxf(c0.x, c0.y), Z); assert.strictEqual(r.polygons[0].name, 'yol'); near(r.polygons[0].pts[0][0], C[0], 1e-7); assert.strictEqual(r.lines.length, 1); assert.throws(() => F.parseDxf(dxf(c0.x, c0.y), 0), /need_zone/);
  const g = F.parseGpx('<gpx><wpt lat="1" lon="2"><ele>3</ele><name>x</name></wpt><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.1" lon="2"><ele>9</ele></trkpt></trkseg></trk><rte><rtept lat="4" lon="5"/></rte></gpx>'); assert.deepStrictEqual([g.points[0].alt, g.lines.find((l) => !l.route).pts[1][2], g.lines.find((l) => l.route).pts[0][1]], [3, 9, 5]);
  const ed = F.parseGeoJson(JSON.stringify({ features: [{ name: 'Z1', geometry: [{ horizontalProjection: { type: 'Circle', center: [32, 39], radius: 1000 } }, { horizontalProjection: { type: 'Polygon', coordinates: [[[1, 1], [2, 1], [2, 2], [1, 1]]] } }] }] })); assert.strictEqual(ed.polygons.length, 2); near(G.distance(39, 32, ed.polygons[0].pts[7][0], ed.polygons[0].pts[7][1]), 1000, 5); assert.throws(() => F.parseGeoJson('{}'), /not_geojson/);
});

test('.poly, .fen, .ral, POI yaz-oku; KML ve GPX dışa aktarma geri okunur', () => {
  const p = [[1, 2], [3, 4], [5, 1]]; assert.deepStrictEqual(F.parsePoly(F.writePoly(p)), p); assert.deepStrictEqual(F.parseFen(F.writeFen([9, 9], p)), { ret: [9, 9], points: p }); assert.deepStrictEqual(F.parseRally(F.writeRally([{ lat: 1, lon: 2, alt: 30 }])), [{ lat: 1, lon: 2, alt: 30 }]); assert.deepStrictEqual(F.parsePoi(F.writePoi([{ lat: 1, lon: 2, name: 'a\tb' }, { lat: 1, lon: 2, name: 'yinelenen' }])), [{ lat: 1, lon: 2, name: 'a b' }]);
  const m = doc({ name: 'T <1>', items: [wp(...at(100, 0), 40), wp(...at(100, 100), 950, 'amsl')], fence: { polygons: [{ inclusion: true, points: [at(-50, -50), at(200, -50), at(200, 200)] }], circles: [] } });
  const k = F.parseKml(F.toKml(m)); assert.deepStrictEqual(k.lines[0].pts.map((q) => q[2]), [940, 950]); assert.strictEqual(k.polygons.length, 1); const g = F.parseGpx(F.toGpx(m)); assert.strictEqual(g.lines[0].pts.length, 2); assert.strictEqual(g.lines[0].pts[1][2], 950);
});

test('görev dosyaları: Mission Planner WPL (tırtıklı satırlar, ham p5), çit/ralli WPL, .mission', () => {
  const { byId } = T.commands(DB, 'copter'); const geo = (id) => { const r = byId.get(id); return !r || T.hasPos(r) || T.hasAlt(r); };
  const wpl = 'QGC WPL 110\r\n# yorum\r\n0\t1\t0\t16\t0\t0\t0\t0\t39.9\t32.8\t900\t1\r\n1\t0\t3\t22\t15\t0\t0\t0\t0\t0\t30\t1\r\n2,0,3,16,0,0,0,0,39.901,32.801,50,1\r\n3 0 3 203 0 0 0 0 1 0 0 1\r\nbozuk\r\n4\t0\t3\t177\t2\t3\t0\t0\t0\t0\t0\t1';
  const m = F.readWpl(wpl, geo); assert.deepStrictEqual(m.items.map((i) => i.type), ['takeoff', 'waypoint', 'cmd', 'jump']); assert.deepStrictEqual(m.home, { lat: 39.9, lon: 32.8, alt: 900 }); assert.deepStrictEqual([m.items[2].lat, m.items[2].p.p5, m.items[3].p.item], [null, 1, 2]);
  const back = F.readWpl(F.writeWpl(m), geo); assert.deepStrictEqual(back.items, m.items); assert.throws(() => F.readWpl('x'), /not_wpl/);
  const f = doc({ fence: { polygons: [{ inclusion: false, points: [C, at(10, 0), at(0, 10)] }], circles: [{ inclusion: true, lat: C[0], lon: C[1], radius: 90 }] }, rally: [{ lat: 1, lon: 2, alt: 30 }] }); const g = F.readWpl(F.writeWpl(f, 'fence')); assert.strictEqual(g.items.length, 0); assert.deepStrictEqual(g.fence, f.fence); assert.deepStrictEqual(F.readWpl(F.writeWpl(f, 'rally')).rally, f.rally);
  assert.strictEqual(F.readWpl('QGC WPL 110\n1 0 3 16 0 0 0 0 1 2 3 1').items.length, 1, 'ev satırı yoksa ilk nokta kaybolmaz');
  const old = JSON.stringify({ groundStation: 'MissionPlanner', mission: { items: [{ command: 16, frame: 3, coordinate: [1, 2, 30], param1: 5, param2: 0, param3: 0, param4: 0, type: 'missionItem' }], plannedHomePosition: { coordinate: [3, 4, 5] } } }); const p = F.readPlan(old); assert.deepStrictEqual([p.items[0].lat, p.items[0].alt, p.items[0].p.hold, p.home.lat], [1, 30, 5, 3]); assert.deepStrictEqual(F.readPlan(JSON.stringify(M.toPlan(m))).items.length, 4); assert.throws(() => F.readPlan('{}'), /not_plan/);
  const raw = M.itemFromMav({ frame: 0, command: 203, param1: 0, param2: 0, param3: 0, param4: 0, x: 1, y: 0, z: 0 }); assert.deepStrictEqual([T.fixItem(raw, byId.get(203)).p.p5, T.fixItem(raw, byId.get(203)).lat], [1, null]);
});

test('EXIF: boyut, odak, algılayıcı ve konum', () => {
  const T0 = 0; const b = Buffer.alloc(400); b.write('II', T0); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4); const ent = (o, tag, type, n, v) => { b.writeUInt16LE(tag, o); b.writeUInt16LE(type, o + 2); b.writeUInt32LE(n, o + 4); b.writeUInt32LE(v, o + 8); }; const rat = (o, a, d) => { b.writeUInt32LE(a, o); b.writeUInt32LE(d, o + 4); };
  b.writeUInt16LE(3, 8); ent(10, 0x110, 2, 5, 300); b.write('CAM1\0', 300); ent(22, 0x8769, 4, 1, 60); ent(34, 0x8825, 4, 1, 140);
  b.writeUInt16LE(5, 60); ent(62, 0x920a, 5, 1, 310); rat(310, 16, 1); ent(74, 0xa002, 4, 1, 6000); ent(86, 0xa003, 4, 1, 4000); ent(98, 0xa405, 3, 1, 24); b.writeUInt16LE(24, 106); ent(110, 0x9999, 5, 1, 0xffffff);
  b.writeUInt16LE(4, 140); ent(142, 1, 2, 2, 0x4e); ent(154, 2, 5, 3, 320); ent(166, 3, 2, 2, 0x57); ent(178, 4, 5, 3, 344); rat(320, 39, 1); rat(328, 30, 1); rat(336, 0, 1); rat(344, 32, 1); rat(352, 0, 1); rat(360, 36, 1);
  const app = Buffer.alloc(10); app.writeUInt16BE(0xffe1, 0); app.writeUInt16BE(408, 2); app.write('Exif\0\0', 4); const e = F.parseExif(Buffer.concat([Buffer.from([0xff, 0xd8]), app, b, Buffer.from([0xff, 0xd9])]));
  assert.deepStrictEqual([e.name, e.focal, e.imageW, e.imageH], ['CAM1', 16, 6000, 4000]); near(e.sensorW, 24, 0.05); near(e.sensorH, 16, 0.05); near(e.lat, 39.5, 1e-9); near(e.lon, -32.01, 1e-9); assert.throws(() => F.parseExif(Buffer.from('PNG')), /not_jpeg/);
});

// ---- Tablo ----
test('komut verisi: her araçta temel komutlar, yinelenen kimlik yok', () => { for (const k of ['copter', 'plane', 'rover']) { const { list, byId } = T.commands(DB, k); assert.strictEqual(byId.size, list.length); assert.ok(byId.has(16) && list.every((r) => r.length === 9 && r[1])); } assert.strictEqual(T.commands(DB, 'sub').list, T.commands(DB, 'copter').list); });

test('tablo: her komutun her hücresi kayıpsız yazılıp okunur', () => {
  for (const veh of ['copter', 'plane', 'rover']) for (const row of T.commands(DB, veh).list) {
    let it = T.setCommand(wp(1, 2, 30), row[0], row, { alt: 40, frame: 'rel' }); assert.strictEqual(T.cells(it).command, row[0], row[1]); const pos = T.hasPos(row);
    if (pos) assert.deepStrictEqual(T.cells(it).v.slice(4, 6), [1, 2], `${row[1]} konumu korur`);
    const want = [3, 4, 5, 6, pos ? 10.5 : 7, pos ? 20.5 : 8, 9]; want.forEach((v, i) => { it = M.normalizeItem(T.setCell(it, i, v, row), { alt: 50, frame: 'rel' }); }); assert.deepStrictEqual(T.cells(it).v, want, row[1]);
  }
});

test('tablo: DO_JUMP hedefleri ekleme, silme, taşıma ve ters çevirmede izlenir', () => {
  const L = [wp(1, 1), wp(1, 2), wp(1, 3), grid.mk(177, [2, 3])]; const target = L[1];
  T.insert(L, 0, [wp(0, 0), grid.mk(177, [1, 1])]); assert.strictEqual(L[L.indexOf(target)], L[L[5].p.item - 1]); assert.strictEqual(L[1].p.item, 1);
  T.insert(L, 6, [wp(5, 5), grid.mk(177, [1, 1])]); assert.strictEqual(L[7].p.item, 7, 'eklenen kümenin kendi atlaması kayar');
  T.edit(L, (l) => l.splice(0, 1)); assert.strictEqual(L[L[4].p.item - 1], target); T.reverse(L); assert.strictEqual(L[L.find((x) => x.type === 'jump' && x.p.repeat === 3).p.item - 1], target);
});

test('irtifa: toplu değiştirme ve doğrulama yuvarlaması', () => {
  assert.deepStrictEqual(['20', '-5', '*2', '=33', 'x', ''].map((s) => T.modAlt(50, s)), [70, 45, 100, 33, null, null]);
  assert.strictEqual(T.verifyAlt('rel', 50, 912.6, 900), 63); assert.strictEqual(T.verifyAlt('amsl', 50, 912.6, 900), 963); assert.strictEqual(T.verifyAlt('terrain', 50, null, 900), 50); assert.strictEqual(T.verifyAlt('rel', 50, null, 900), null); assert.strictEqual(T.verifyAlt('rel', 0.5, 0, 3), -3);
});

test('satır türevleri: eğim, uzaklık, azimut; ROI atlanır, mutlak irtifa eve göredir', () => {
  const m = doc({ items: [wp(...at(0, 100), 100), grid.mk(201, [], { lat: 1, lon: 1, alt: 0 }), wp(...at(100, 100), 950, 'amsl')] }); const { byId } = T.commands(DB, 'copter'); const d = T.derive(m.items, m.home, (id) => byId.get(id));
  near(d[0].grad, 100, 0.2); near(d[0].angle, 45, 0.1); near(d[0].slope, 141.4, 0.2); near(Math.abs(((d[0].az + 180) % 360) - 180), 0, 1.5); assert.strictEqual(d[1], null); near(d[2].dAlt, -50, 0.01); near(d[2].az, 90, 1.5);
});

test('benzetim: hız, bekleme, atlama tekrarları, sonsuz döngü ve ara konum', () => {
  const m = doc({ defaults: { speed: 10, alt: 50 }, items: [grid.mk(22, [15], { alt: 25 }), wp(...at(100, 0), 25), wp(...at(200, 0), 25), grid.mk(177, [2, 1]), grid.mk(178, [1, 5, -1]), wp(...at(300, 0), 25)] });
  const t = T.timeline(m); near(t.duration, 10 + 10 + 10 + 10 + 10 + 20, 0.3); assert.strictEqual(t.endless, false); const q = T.at(t, 15); near(xy(q)[0], 50, 1); near(q.heading, 90, 1.5); assert.strictEqual(q.index, 1); near(T.at(t, 5).alt, 12.5, 0.1);
  assert.strictEqual(T.timeline(doc({ items: [wp(...at(1, 1)), grid.mk(177, [1, -1])] })).endless, true); assert.strictEqual(T.timeline(doc({ items: [grid.mk(177, [1, 5])] })).duration, 0);
});

test('profil: göreli, mutlak ve arazi çerçevesi; çakışma aralığı', () => {
  const m = doc({ items: [grid.mk(22, [15], { alt: 50 }), wp(...at(500, 0), 50), wp(...at(1000, 0), 950, 'amsl'), wp(...at(1500, 0), 60, 'terrain'), wp(...at(2000, 0), 60, 'terrain')] }); const s = T.sample(m, { step: 10 }); const hill = (x) => 900 + 60 * Math.max(0, 1 - Math.abs(x - 750) / 100); const g = s.map((q) => hill(q.d)); const p = T.profile(m, s, g, 900);
  near(p.find((q) => q.d > 499).plan, 950, 1); near(p.find((q) => q.d > 999).plan, 950, 1); near(p.find((q) => q.d >= 1499).plan, 960, 1); near(p[p.length - 1].plan, 960, 0.01); const c = T.conflicts(p, 10); assert.strictEqual(c.length, 1); near(c[0].min, -10, 1.5); near(c[0].from, 717, 12); near(c[0].to, 783, 12); assert.strictEqual(c[0].index, 2); assert.strictEqual(T.conflicts(p.map((q) => ({ ...q, gap: null })), 10).length, 0);
});

test('bölge kesişmesi ve çit ihlali', () => {
  const box = (x, y, r) => [at(x - r, y - r), at(x + r, y - r), at(x + r, y + r), at(x - r, y + r)]; const path0 = [C, at(500, 0)]; assert.deepStrictEqual(T.hits(path0, [{ pts: box(250, 0, 20) }, { pts: box(250, 100, 20) }, { pts: box(0, 0, 5000) }]), [0, 2]);
  const m = doc({ items: [wp(...at(100, 0)), wp(...at(400, 0))], fence: { polygons: [{ inclusion: true, points: box(0, 0, 200) }], circles: [{ inclusion: false, lat: at(50, 0)[0], lon: at(50, 0)[1], radius: 15 }] } }); assert.deepStrictEqual(T.fenceBreaches(m).map((q) => q.index), [0, 1]); assert.deepStrictEqual(T.fenceBreaches(doc({ items: m.items })), []);
});

test('araziye uydurma: sapma tol içinde, gereksiz ara nokta yok', async () => {
  const pts = [{ lat: C[0], lon: C[1], alt: 50, tag: 'S' }, (() => { const q = at(1000, 0); return { lat: q[0], lon: q[1], alt: 50, tag: 'E' }; })()]; const hill = (lat, lon) => 900 + 40 * Math.sin((xy([lat, lon])[0] / 1000) * Math.PI);
  const r = await T.terrainFit(pts, hill, 900, { step: 20, tol: 3 }); assert.ok(r.points.length > 3 && r.points.length < 15); for (let i = 1; i < r.points.length; i++) { const a = r.points[i - 1]; const b = r.points[i]; const lat = (a.lat + b.lat) / 2; const lon = (a.lon + b.lon) / 2; near((a.alt + b.alt) / 2, hill(lat, lon) - 900 + 50, 4); }
  assert.strictEqual((await T.terrainFit(pts, () => 900, 900)).points.length, 2); assert.strictEqual((await T.terrainFit(pts, () => null, 900)).missing > 0, true);
});

test('görüş alanı: düz arazide tam menzil, sırt gölge yapar, eksik arazi bildirilir', async () => {
  const o = { lat: C[0], lon: C[1], homeGround: 900, altAmsl: 950, range: 1000, azStep: 90, step: 20 }; const flat = await T.sight({ ...o, ground: () => 900 }); for (const q of flat.ring) near(G.distance(C[0], C[1], q[0], q[1]), 1000, 5); assert.strictEqual(flat.missing, false);
  const r = await T.sight({ ...o, ground: (la, lo) => { const x = xy([la, lo])[0]; return x > 280 && x < 320 ? 930 : 900; } }); near(G.distance(C[0], C[1], ...r.ring[1]), 440, 45, 'doğu gölgede'); near(G.distance(C[0], C[1], ...r.ring[3]), 1000, 5); assert.strictEqual((await T.sight({ ...o, ground: () => null })).missing, true);
});

// ---- Hizmet ve hızlı yazma ----
test('hızlı yazma: yalnız değişen aralık; sayı değişince tamamı; desteklenmeyen araçta tam yazma', async (t) => {
  for (const noPartial of [false, true]) {
    const sim = await createSim({ tcp: 0, heartbeatMs: 100, noPartial }).start(); const v = new MavVehicle({ type: 'tcp', host: '127.0.0.1', port: sim.tcpPort }, { missionRetryMs: 200, missionItemTimeoutMs: 600 }); t.after(async () => { v.disconnect(); await sim.stop(); }); assert.deepStrictEqual(await v.connect(), { ok: true }); await waitFor(() => v.ready, 8000, 'hazır');
    const partial = require('../src/fp/partial'); const m = doc({ items: [0, 1, 2, 3, 4, 5].map((i) => wp(...at(i * 50, 50), 50)) }); assert.strictEqual((await partial.write(v, m)).count, 6); assert.strictEqual(sim.partialWrites.length, 0, 'ilk yazma tam');
    const n = structuredClone(m); n.items[2].alt = 77; n.items[4].alt = 88; const r = await partial.write(v, n); assert.strictEqual(r.ok, true); assert.deepStrictEqual(sim.partialWrites, noPartial ? [] : [[3, 5]]); assert.deepStrictEqual([sim.mission[0][3].z, sim.mission[0][5].z, sim.mission[0].length], [77, 88, 7]); assert.strictEqual(v.mission.items[2].alt, 77);
    assert.deepStrictEqual(await partial.write(v, n), { ok: true, count: 0, partial: true }); n.items.pop(); const f = await partial.write(v, n); assert.ok(f.ok && !f.partial); assert.strictEqual(sim.mission[0].length, 6);
  }
});

test('hizmet: havaalanları, yasak bölgeler, dosya açma ve ekleme', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'fp-')); let pick = null; const mem = {}; const s = require('../src/services/fp').create({ dirs: { userData: () => dir }, openFile: async () => pick, load: (k, d) => (k in mem ? mem[k] : d), save: (k, v) => { mem[k] = v; }, lang: () => 'tr', vehicle: () => null, fetch: async () => { throw new Error('ağ yok'); } }).methods;
  const a = s.airports({ box: [40, 40.3, 32.7, 33.3] }); assert.ok(a.list.some((q) => q[3] === 'LTAC'), 'Esenboğa'); assert.ok(a.list.every((q) => q[2] < 2));
  const pt = s.nofly({ lat: 38.78, lon: -9.13 }); assert.ok(pt.zones.length > 20 && !pt.bad.length); assert.strictEqual(s.nofly({ lat: 0, lon: -150 }).zones.length, 0);
  pick = path.join(dir, 'z.geojson'); fs.writeFileSync(pick, JSON.stringify({ type: 'Polygon', coordinates: [[[32, 39], [32.1, 39], [32, 39.1], [32, 39]]] })); assert.strictEqual((await s.noflyAdd()).count, 1); assert.strictEqual(s.nofly({ lat: 39, lon: 32 }).zones.length, 1); s.noflyRemove('../nofly/z.geojson'); assert.strictEqual(s.nofly({ lat: 39, lon: 32 }).zones.length, 0);
  assert.strictEqual((await s.openGeo()).data.polygons.length, 1); fs.writeFileSync(pick, 'x'); assert.strictEqual((await s.openGeo()).error, 'not_geojson'); pick = null; assert.strictEqual((await s.openGeo()).canceled, true); assert.strictEqual((await s.geocode('ankara')).error, 'network'); assert.strictEqual((await s.fastWrite({})).error, 'not_connected'); s.trackerHome({ lat: 1, lon: 2 }); assert.deepStrictEqual(s.trackerHome().home, { lat: 1, lon: 2, alt: 0 });
});

test('cephe taraması: digicam için hat boyunca fotoğraf noktası', () => {
  const home = [39.92, 32.86]; const line = [home, G.newpos(39.92, 32.86, 90, 100)];
  const pts = grid.createFace({ line, height: 20, vertSpacing: 10, distance: 20, faceAngle: 90, camPitch: 0 });
  const r = grid.facePhotos(pts, 10); const strips = pts.filter((q) => q.tag === 'SM').length; assert.ok(strips >= 2);
  assert.ok(r.photos >= strips * 11 && r.photos <= strips * 13, String(r.photos));
  const shots = grid.buildFace(r.points, { trigger: 'digicam', spacing: 10 }).filter((i) => i.type === 'cmd' ? i.p.command === 203 : i.type === 'camPhoto').length; assert.equal(shots, r.photos);
  for (let i = 1; i < r.points.length; i++) if (r.points[i].tag === 'M') assert.ok(G.distance(r.points[i - 1].lat, r.points[i - 1].lon, r.points[i].lat, r.points[i].lon) <= 10.01);
});

test('tek tek eklenen DO_JUMP görevin satırına atlar', () => {
  const wp = (n) => M.normalizeItem({ type: 'waypoint', lat: n, lon: 1, alt: 10 }, {}); const jump = (item) => M.normalizeItem({ type: 'jump', p: { item, repeat: 2 } }, {});
  const a = [wp(1), wp(2), wp(3)]; T.insertAbs(a, 3, [jump(1)]); assert.equal(a[3].p.item, 1);
  const b = [wp(1), wp(2), wp(3)]; T.insertAbs(b, 1, [jump(3)]); assert.equal(b[1].p.item, 4); assert.equal(b[b[1].p.item - 1].lat, 3); // hedef nokta aynı kalır
  const c = [wp(1), wp(2), jump(1)]; T.insertAbs(c, 3, [jump(1)]); assert.deepEqual([c[2].p.item, c[3].p.item], [1, 1]);
});
