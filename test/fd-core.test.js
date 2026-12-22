'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const FD = require('../src/renderer/pages/fd-core.js');
const MISSION = require('../src/mav/mission.js');

const src = (tm = {}, msgs = {}, d = {}, v = {}) => ({ v: { telemetry: tm, armed: false, mode: 'Loiter', sysid: 1, compid: 1, ...v }, m: new Map(Object.entries(msgs).map(([k, f]) => [k, { fields: f }])), d });
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);

test('alanlar: telemetri, MAVLink, dizi öğesi ve birim', () => {
  const s = src({ altRel: 100, vx: 10, vy: 0, vz: -2, voltage: 12, current: 5 }, { GPS_RAW_INT: { cog: 65535, epv: 120 }, BATTERY_STATUS: { voltages: [4100, 4000], current_consumed: 500 } }, { distTraveled: 2000 });
  assert.equal(FD.value('alt', s), 100);
  assert.equal(FD.value('groundcourse', s), undefined); // 65535 = bilinmiyor
  assert.equal(FD.value('gpsvdop', s), 1.2);
  assert.equal(FD.value('watts', s), 60);
  assert.equal(FD.value('glide_ratio', s), -5);
  assert.equal(FD.value('battery_mahperkm', s), 250);
  assert.equal(FD.value('BATTERY_STATUS.voltages[1]', s), 4000);
  assert.equal(FD.value('YOK.alan', s), undefined);
  assert.equal(FD.value('uydurma', s), undefined);
  assert.deepEqual(FD.show('alt', s, { alt: { k: 3.28084, unit: 'ft' } }), { v: 100, text: '328.1', unit: 'ft' });
  assert.equal(FD.show('satcount', s).text, '—');
  assert.ok(FD.rawFields(s.m).includes('BATTERY_STATUS.voltages[0]'));
  assert.equal(new Set(FD.FIELDS.map((f) => f.id)).size, FD.FIELDS.length);
});

test('koşullar: zincir ve eksik değer', () => {
  const s = src({ altRel: 10, groundspeed: 5 });
  assert.equal(FD.check({ field: 'alt', op: 'GT', value: 5, and: { field: 'groundspeed', op: 'LT', value: 6 } }, s), true);
  assert.equal(FD.check({ field: 'alt', op: 'GT', value: 5, and: { field: 'groundspeed', op: 'GT', value: 6 } }, s), false);
  assert.equal(FD.check({ field: 'satcount', op: 'LT', value: 6 }, s), false); // değer yoksa uyarı da yok
  assert.equal(FD.check({ field: 'alt', op: 'NONE', value: 0 }, s), false);
  assert.equal(FD.fill('{name} {value} / {warning}', { field: 'alt', value: 5 }, src({ altRel: 10.126 })), 'alt 10.13 / 5');
});

test('uyarı motoru: tekrar süresi', () => {
  const w = new FD.Warnings(); const r = [{ id: 'a', field: 'alt', op: 'LT', value: 5, text: 'x', repeat: 10 }];
  const low = src({ altRel: 1 });
  assert.equal(w.run(r, low, 1000).length, 1);
  assert.equal(w.run(r, low, 9000).length, 0);
  assert.equal(w.run(r, low, 11001).length, 1);
  assert.equal(w.run([{ ...r[0], off: true }], low, 99999).length, 0);
});

test('denetim listesi: Mission Planner XML gidiş dönüş, Child ve PARAM', () => {
  const xml = `<?xml version="1.0"?><ArrayOfCheckListItem><CheckListItem><TrueColor>Green</TrueColor><Description>GPS &amp; Fix</Description><Text>{value} &gt;= 3</Text><TriggerValue>3</TriggerValue><Name>gpsstatus</Name><ConditionType>GTEQ</ConditionType><Child><Description /><Text /><TriggerValue>5</TriggerValue><Name>satcount</Name><ConditionType>GT</ConditionType></Child></CheckListItem><CheckListItem><Description>Kanatlar?</Description><Text /><TriggerValue>0</TriggerValue><Name /><ConditionType>NONE</ConditionType></CheckListItem><CheckListItem><Description>{RTL_ALT}</Description><Text>{value}</Text><TriggerValue>1000</TriggerValue><Name>PARAM</Name><ConditionType>EQ</ConditionType></CheckListItem></ArrayOfCheckListItem>`;
  const l = FD.checklistFromXml(xml);
  assert.equal(l.length, 3);
  assert.deepEqual(l[0], { text: 'GPS & Fix', show: '{value} >= 3', field: 'gpsstatus', op: 'GTEQ', value: 3, and: { field: 'satcount', op: 'GT', value: 5 } });
  assert.deepEqual(l[1], { text: 'Kanatlar?', show: '' });
  assert.equal(l[2].field, 'param:RTL_ALT');
  assert.deepEqual(FD.checklistFromXml(FD.checklistToXml(l)), l);
});

test('uyarı XML', () => {
  const [w] = FD.warningsFromXml('<ArrayOfCustomWarning><CustomWarning><Warning>10</Warning><Name>battery_voltage</Name><ConditionType>LT</ConditionType><Text>WARNING: {name}</Text><RepeatTime>12</RepeatTime><type>Coloring</type></CustomWarning></ArrayOfCustomWarning>');
  assert.equal(w.field, 'battery_voltage'); assert.equal(w.value, 10); assert.equal(w.op, 'LT'); assert.equal(w.repeat, 12); assert.equal(w.color, true);
});

test('konuşma metni', () => {
  const s = src({ altRel: 12.4, voltage: 11.107, batteryPct: 55 }, { MISSION_CURRENT: { seq: 0 } }, { timeInAir: 3725 });
  assert.equal(FD.speech('{wpn} {alt}{altunit} {batv} {batp} {mode} {timeinair} {bilinmeyen}', s), 'Home 12m 11.11 55 Loiter 01:02:05 {bilinmeyen}');
});

test('sesli bildirim kararları', () => {
  const cfg = { arm: true, mode: true, wp: true, alt: true, altHeight: 2, battery: true, batteryVolt: 9.6, batteryPct: 20 };
  const sp = new FD.Speaker(); const at = (tm, v, t, i) => sp.step(cfg, src(tm, { MISSION_CURRENT: { seq: v.wp || 0 } }, {}, v), t, i);
  assert.deepEqual(at({ altRel: 0, voltage: 12 }, { mode: 'A' }, 0), []); // ilk durum konuşulmaz
  assert.deepEqual(at({ altRel: 0, voltage: 12 }, { mode: 'B', armed: true }, 100), ['arm', 'mode']);
  assert.deepEqual(at({ altRel: 1, voltage: 12 }, { mode: 'B', armed: true, wp: 1 }, 200), ['wp']); // eşiğin üstüne hiç çıkmadı → irtifa uyarısı yok
  assert.deepEqual(at({ altRel: 10, voltage: 12 }, { mode: 'B', armed: true, wp: 1 }, 300), []);
  assert.deepEqual(at({ altRel: 1.5, voltage: 12 }, { mode: 'B', armed: true, wp: 1 }, 9000), ['alt']);
  assert.deepEqual(at({ altRel: 10, voltage: 9.5 }, { mode: 'B', armed: true, wp: 1 }, 40000), ['battery']);
  assert.deepEqual(at({ altRel: 10, voltage: 9.5 }, { mode: 'B', armed: true, wp: 1 }, 41000), []);
  assert.deepEqual(at({ altRel: 10, voltage: 12 }, { mode: 'B', armed: true, wp: 1 }, 50000, { silence: 4000, linkAge: 40000 }), ['nodata']);
  assert.deepEqual(at({ altRel: 0, voltage: 12 }, { mode: 'B', wp: 1 }, 51000), ['disarm']);
});

test('uçuş istatistikleri: yalnız kurulu ve GPS varken yol sayılır', () => {
  const st = new FD.Stats(); const v = (lat, armed, extra = {}) => ({ armed, telemetry: { lat, lon: 32, homeLat: 39, homeLon: 32, gpsFix: 3, groundspeed: 11, throttle: 40, altRel: 20, climb: -1, voltage: 12, ...extra } });
  st.step(v(39, false), 0); st.step(v(39.001, false), 1000);
  assert.equal(st.distTraveled, 0);
  st.step(v(39.001, true), 2000); st.step(v(39.002, true), 3000); st.step(v(39.003, true, { gpsFix: 1 }), 4000);
  near(st.distTraveled, FD.distance(39.001, 32, 39.002, 32), 0.01);
  assert.equal(st.timeInAir, 3); assert.equal(st.maxAlt, 20); assert.equal(st.maxSink, 1); assert.equal(st.flights, 1);
  st.step(v(39.003, false), 5000);
  assert.equal(st.endedAt, 5000);
});

test('bağlantı istatistikleri: pencere, kalite ve sıfırlama', () => {
  const l = new FD.LinkStats(); const p = (i) => ({ rxBytes: i * 1000, txBytes: i * 100, rxMsgs: i * 90, txMsgs: i, lost: i * 10 });
  for (let i = 0; i <= 10; i++) l.push(p(i), i * 1000);
  const g = l.get();
  assert.equal(g.rxRate, 1000); assert.equal(g.quality, 90); assert.equal(g.rxBytes, 10000);
  l.reset(); assert.equal(l.get().rxBytes, 0);
  l.push(p(1), 12000); assert.equal(l.get().rxBytes, 1000); // sayaç geri gitti: yeni bağlantı
});

test('EKF ve kurma öncesi durum', () => {
  const f = Object.fromEntries(FD.ekfFlags(831).map((x) => [x.name, x]));
  assert.equal(f.pos_horiz_abs.bad, false); assert.equal(FD.ekfFlags(0).filter((x) => x.bad).length, 3);
  assert.equal(FD.ekfFlags(128 | 2 | 16 | 32).find((x) => x.bad).name, 'const_pos_mode');
  assert.equal(FD.ekfLevel(0.5), 'ok'); assert.equal(FD.ekfLevel(0.51), 'warn'); assert.equal(FD.ekfLevel(0.81), 'bad');
  const sys = { onboard_control_sensors_present: 0x90000001, onboard_control_sensors_health: 0x90000000 }; // 32. bit doluyken işaret taşması olmamalı
  assert.deepEqual(FD.prearmState(sys), { known: true, ok: true });
  assert.deepEqual(FD.prearmState({ onboard_control_sensors_present: 1, onboard_control_sensors_health: 1 }), { known: false, ok: false });
  assert.deepEqual(FD.prearmTexts([{ t: 1, text: 'PreArm: eski' }, { t: 5, text: 'PreArm: GPS' }, { t: 6, text: 'PreArm: GPS' }, { t: 7, text: 'başka' }], 4), ['GPS']);
});

test('yakınlık: dilimler, çerçeve ve süre', () => {
  const p = new FD.Proximity();
  p.sensor({ id: 1, orientation: 2, min_distance: 20, max_distance: 1000, current_distance: 300 }, 0);
  assert.deepEqual(p.get(100).map((x) => [x.angle, x.dist]), [[90, 3]]);
  p.sensor({ id: 1, orientation: 2, min_distance: 20, max_distance: 1000, current_distance: 1000 }, 200);
  assert.equal(p.get(200).length, 0);
  const d = Array(72).fill(65535); d[0] = 150; d[2] = 5000; d[3] = 200;
  p.obstacle({ increment: 5, angle_offset: 0, frame: 12, min_distance: 20, max_distance: 1000, distances: d }, 0);
  assert.deepEqual(p.get(0).map((x) => x.angle), [0, 15]);
  p.obstacle({ increment: 0, increment_f: 7.5, angle_offset: 10, frame: 0, min_distance: 20, max_distance: 1000, distances: d }, 0, 90); // kuzeye göre → gövde
  assert.deepEqual(p.get(0).map((x) => x.angle), [280, 302.5]);
  assert.equal(p.get(5000).length, 0);
});

test('kamera izi', () => {
  const q = FD.footprint({ lat: 39, lon: 32, agl: 100 }, 90, 90);
  for (const c of q) near(FD.distance(39, 32, c[0], c[1]), 100 * Math.SQRT2, 0.05);
  assert.ok(q[0][0] > 39 && q[0][1] > 32 && q[2][0] < 39 && q[2][1] < 32);
  const e = FD.footprint({ lat: 39, lon: 32, agl: 100, yaw: 90 }, 90, 20); // geniş kenar kuzey-güney olur
  assert.ok(Math.abs(e[0][0] - e[1][0]) > 0.001 && Math.abs(e[0][1] - e[1][1]) < 1e-5);
  const p = FD.footprint({ lat: 39, lon: 32, agl: 100, pitch: 20 }, 40, 30); // burun yukarı → iz ileri kayar
  assert.ok((p[0][0] + p[2][0]) / 2 > 39);
  assert.equal(FD.footprint({ lat: 39, lon: 32, agl: 100, pitch: 80 }), null);
  const g = FD.lookAt(39, 32, 100, -45, 90); near(FD.distance(39, 32, g[0], g[1]), 100, 0.01);
  assert.equal(FD.lookAt(39, 32, 100, 10, 0), null);
});

test('gimbal yönü çerçeveye göre', () => {
  const q = [Math.cos(Math.PI / 8), 0, 0, Math.sin(Math.PI / 8)]; // yaw 45°
  near(FD.gimbalAngles({ q, flags: 32 }, 90).yaw, 135); near(FD.gimbalAngles({ q, flags: 64 }, 90).yaw, 45);
  near(FD.gimbalAngles({ q, flags: 16 }, 90).yaw, 45); near(FD.gimbalAngles({ q, flags: 0 }, 350).yaw, 35);
  near(FD.gimbalAngles({ q, flags: 64 }, 90).yawBody, -45);
});

test('POI dosyası', () => {
  const l = [{ lat: 39.1234567, lon: 32, name: 'A\tB' }, { lat: -5, lon: 170, name: 'Çeşme' }];
  const back = FD.poiFromText(FD.poiToText(l));
  assert.deepEqual(back, [{ lat: 39.1234567, lon: 32, name: 'A B' }, l[1]]);
  assert.equal(FD.poiFromText(FD.poiToText(l), back).length, 0); // aynı kayıt yeniden eklenmez
  assert.equal(FD.poiFromText('x\ty\tz\n1\t2\n95\t2\tq').length, 0);
});

test('KML ve KMZ', async () => {
  const kml = '<kml><Placemark><name><![CDATA[Bölge <1>]]></name><Snippet/><MultiGeometry><Polygon><outerBoundaryIs><LinearRing><coordinates>32,39,0 33,39,0\n33,40,0 32,39,0</coordinates></LinearRing></outerBoundaryIs><innerBoundaryIs><LinearRing><coordinates>1,1 2,2 3,3</coordinates></LinearRing></innerBoundaryIs></Polygon><Polygon><outerBoundaryIs><LinearRing><coordinates>10,10 11,10 11,11</coordinates></LinearRing></outerBoundaryIs></Polygon></MultiGeometry></Placemark><Placemark><LineString><coordinates>1,2 3,4</coordinates></LineString></Placemark></kml>';
  const r = FD.parseKml(kml);
  assert.deepEqual(r.map((x) => [x.kind, x.name, x.points.length]), [['polygon', 'Bölge <1>', 4], ['polygon', 'Bölge <1>', 3], ['line', '', 2]]);
  assert.deepEqual(r[0].points[1], [39, 33]);
  assert.equal(FD.inside(39.2, 32.8, r[0].points), true); assert.equal(FD.inside(39.8, 32.2, r[0].points), false);
  const raw = Buffer.from(kml); const z = zlib.deflateRawSync(raw); const name = Buffer.from('doc.kml');
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(7, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(z.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(7, 28);
  const eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(30 + 7 + z.length, 16);
  assert.equal(await FD.kmzToKml(Buffer.concat([lh, name, z, cd, name, eo])), kml);
  await assert.rejects(FD.kmzToKml(Buffer.from('bozuk dosya, zip değil, kısa')));
});

test('görevi sürdür: kalkış ve DO komutları kalır, konumlar atılır, atlama yeniden numaralanır', () => {
  const doc = MISSION.normalize({ home: { lat: 39, lon: 32, alt: 890 }, items: [
    { type: 'takeoff', alt: 20, p: {} }, { type: 'waypoint', lat: 39.001, lon: 32, alt: 30, p: {} }, { type: 'speed', p: { speed: 7 } }, { type: 'waypoint', lat: 39.002, lon: 32, alt: 40, p: {} }, { type: 'waypoint', lat: 39.003, lon: 32, alt: 50, p: {} }, { type: 'jump', p: { item: 4, repeat: 2 } }, { type: 'rtl', p: {} }] });
  const r = FD.resumeMission(doc, 4, MISSION);
  assert.deepEqual(r.doc.items.map((i) => i.type), ['takeoff', 'speed', 'waypoint', 'waypoint', 'jump', 'rtl']);
  assert.equal(r.alt, 40); assert.equal(r.dropped, 1);
  assert.equal(r.doc.items[4].p.item, 3); // hâlâ aynı noktaya döner
  assert.equal(FD.resumeMission(doc, 1, MISSION).dropped, 0);
});

test('komutlar, güvenlik anahtarı, transponder, koordinat', () => {
  const cal = FD.ACTIONS.find((a) => a.id === 'preflightcal');
  assert.deepEqual(FD.actionParams(cal, { vehicle: 'copter' }), [1, 0, 1]); assert.deepEqual(FD.actionParams(cal, { vehicle: 'plane' }), [0, 0, 1]);
  assert.equal(FD.safetyFields({ onboard_control_sensors_enabled: 0x8000 }).custom_mode, 1); assert.equal(FD.safetyFields({ onboard_control_sensors_enabled: 0x7fff }).custom_mode, 0);
  const c = FD.xpdrControl({ modes: FD.XMODE.on, ident: true, squawk: '7000', flight: 'tc-abc 12345' });
  assert.deepEqual([c.state, c.squawk, c.flight_id], [216, 7000, 'TCABC 12']);
  assert.equal(FD.xpdrStatus({ state: 240 | 1, NIC_NACp: 0x98, fault: 16 }).mode, 'alt');
  assert.equal(FD.xpdrStatus({ NIC_NACp: 0x98 }).nic, '<0.1NM'); assert.equal(FD.xpdrStatus({ NIC_NACp: 0x98 }).nacp, '<30m');
  assert.equal(FD.validSquawk('7780'), false); assert.equal(FD.validSquawk('0021'), true);
  assert.deepEqual(FD.parseCoords('39.5; 32.1 ;100'), { lat: 39.5, lon: 32.1, alt: 100 }); assert.deepEqual(FD.parseCoords('39.5, 32.1'), { lat: 39.5, lon: 32.1, alt: null });
  assert.equal(FD.parseCoords('99;1'), null); assert.equal(FD.parseCoords('1'), null);
});

test('JPEG ayırıcı: parçalı akış', () => {
  const j = (n) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0x00, n, 0xff, 0xd9]);
  const all = Uint8Array.from([1, 2, ...j(5), 45, 45, ...j(6), 0xff]);
  const s = new FD.JpegSplitter(); const out = [];
  for (const b of all) out.push(...s.push(Uint8Array.of(b)));
  assert.deepEqual(out.map((x) => [...x]), [[...j(5)], [...j(6)]]);
  assert.equal(new FD.JpegSplitter().push(all).length, 2);
});

test('ADS-B: süre ve konumsuz kayıt', () => {
  const a = new FD.Adsb(); const f = { ICAO_address: 7, lat: 390000000, lon: 320000000, altitude: 1000000, heading: 9000, hor_velocity: 5000, ver_velocity: -100, callsign: 'THY1\0\0', flags: 1 };
  a.vehicle(f, 0); a.vehicle({ ...f, ICAO_address: 8, lat: 0, lon: 0, flags: 0 }, 0);
  const [p] = a.get(1000); assert.equal(a.get(1000).length, 1); assert.deepEqual([p.callsign, p.alt, p.heading, p.speed], ['THY1', 1000, 90, 50]);
  assert.equal(a.get(31000).length, 0);
});
