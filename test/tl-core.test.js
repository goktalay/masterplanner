'use strict';

const test = require('node:test');
const assert = require('node:assert');
const mav = require('../src/mav/mavlink');
const geo = require('../src/tl/geo');
const nmea = require('../src/tl/nmea');
const cot = require('../src/tl/cot');
const md = require('../src/tl/md');
const T = require('../src/tl/tracker');
const K = require('../src/tl/stick');
const S = require('../src/tl/swarm');
const { Convoy } = require('../src/tl/convoy');
const D = require('../src/tl/decode');
const U = require('../src/tl/ubx');
const W = require('../src/tl/ws');
const G = require('../src/tl/signkey');
const KML = require('../src/tl/kml');
const { guidedMessage } = require('../src/tl/guided');

const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≉ ${b} (±${e})`);

test('geo: uzaklık/yön, UTM, MGRS, metin çözümü, jeoit', () => {
  const a = { lat: 41, lon: 29 }; const p = geo.newpos(a, 90, 1000); near(geo.distance(a, p), 1000, 0.5); near(geo.bearing(a, p), 90, 0.1);
  const o = geo.offset(a, 100, -50); const d = geo.delta(a, o); near(d.east, 100, 0.3); near(d.north, -50, 0.3);
  const u = geo.toUtm(41, 29); assert.equal(u.zone, 35); const b = geo.fromUtm(u); near(b.lat, 41, 1e-7); near(b.lon, 29, 1e-7);
  // Eyfel Kulesi: 31U 448251.8 5411932.7 (yayımlanmış değer)
  const e = geo.toUtm(48.8582, 2.2945); assert.equal(e.zone, 31); near(e.east, 448252, 2); near(e.north, 5411943, 12);
  const m = geo.toMgrs(48.8582, 2.2945); assert.match(m.replace(/\s/g, ''), /^31UDQ/); const back = geo.fromMgrs(m); near(back.lat, 48.8582, 2e-5); near(back.lon, 2.2945, 2e-5);
  for (const t of ['41.5 29.25', '41.5, 29.25', '41°30\'00"N 29°15\'00"E', '41 30.0 N 29 15.0 E']) { const r = geo.parse(t); assert.ok(r, t); near(r.lat, 41.5, 1e-6, t); near(r.lon, 29.25, 1e-6, t); }
  const s = geo.parse('33 51 54 S 151 12 34 E'); near(s.lat, -33.865, 1e-3); near(s.lon, 151.20944, 1e-3); assert.equal(geo.parse('merhaba'), null);
  near(geo.undulation(38.6281550, 269.7791550), -31.628, 0.05); near(geo.undulation(-14.6212170, 305.0211140), -2.969, 0.05);
});

test('NMEA: bilinen sağlama, üretilen cümleler kendi çözücümüzde aynı değeri verir', () => {
  assert.equal(nmea.checksum('GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'), '47');
  const tm = { lat: -33.9999999, lon: 18.5, altMsl: 120.5, gpsFix: 3, sats: 11, hdop: 0.8, heading: 90, groundspeed: 10, roll: 1, pitch: 2, yaw: 90 };
  const l = nmea.generate(tm, { types: ['GGA', 'RMC', 'VTG', 'GLL'], date: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)), geoid: 30 });
  const g = nmea.parseLine(l[0]); assert.ok(g.ok); near(g.lat, tm.lat, 1e-6); near(g.lon, 18.5, 1e-6); assert.equal(g.alt, 120.5); assert.equal(g.fix, 1); assert.ok(!/60\.0/.test(l[0]), 'dakika 60 olmaz');
  for (const x of l) { assert.ok(nmea.parseLine(x).ok); assert.ok(x.endsWith('\r\n')); } const rmc = l.map(nmea.parseLine).find((x) => x.type === 'RMC'); near(rmc.speed, 10, 0.05); assert.equal(rmc.date, '020126');
  assert.equal(nmea.parseLine('$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*48').ok, false);
  const seen = []; const r = new nmea.LineReader((x) => seen.push(x)); r.push('$A,1'); r.push('*00\r\n$B'); assert.deepEqual(seen, ['$A,1*00']);
});

test('CoT: XML kaçışı, zamanlar, biten iz', () => {
  const now = Date.UTC(2026, 0, 1); const v = { sysid: 3, lat: 41.1, lon: 29.2, altMsl: 100, speed: 5, course: 45 };
  const x = cot.event(v, { callsign: 'A<&">', now, interval: 10, takv: true }); assert.ok(x.includes('A&lt;&amp;&quot;&gt;')); assert.ok(/<takv ?\/>/.test(x)); assert.ok(x.includes('stale="2026-01-01T00:02:00')); assert.ok(x.includes('lat="41.1')); assert.ok(x.includes('start="2025-12-31T23:59:55'));
  const e = cot.event(v, { now, interval: 10, ended: true }); const st = /stale="([^"]+)"/.exec(e)[1]; assert.ok(Date.parse(st) <= now);
  assert.ok(cot.event(v, { now, interval: 100 }).includes('stale="2026-01-01T00:05:00'));
});

test('MD: her satırın sağlaması tutar', () => { const l = md.lines({ lat: 41, lon: 29, altMsl: 10, altRel: 5, roll: 1, pitch: 2, yaw: 3, heading: 3, groundspeed: 4, gpsFix: 3, sats: 9, hdop: 1, voltage: 12, rc: [1500], servo: [1500] }, { counter: 1, now: Date.now() }); assert.ok(l.length); for (const x of [].concat(l)) assert.ok(!/undefined|NaN|null/.test(x), x); });

test('İzleyici: Maestro PWM, 180° dönüş, ArduTracker satırı, yön bulma', () => {
  const c = { ...T.DEFAULTS, panRange: 180, tiltRange: 90 }; const o = T.command(45, 0, c); assert.deepEqual(o.out, { pan: 1750, tilt: 1500 }); // 1000/180*45+1500
  const b = o.buf; assert.equal(b.length, 8); assert.equal(b[4], 0x84); assert.equal(b[5], 0); assert.equal(b[6] | (b[7] << 7), 1750 * 4);
  assert.equal(T.command(170, 0, c).out.pan, 2000, 'sınırda durur'); assert.equal(T.command(45, 0, { ...c, panReverse: true }).out.pan, 1250);
  const w = { ...c, tiltRange: 180 }; const back = T.command(180, 30, w).out; assert.equal(back.pan, 1500, 'arka yarı: pan karşıya'); assert.equal(back.tilt, Math.trunc((1000 / 180) * 150 + 1500) > 2000 ? 2000 : Math.trunc((1000 / 180) * 150 + 1500));
  assert.equal(T.command(90, 45, { ...T.DEFAULTS, type: 'ardutracker' }).buf.toString(), '!!!PAN:1750,TLT:2000\n'); assert.equal(T.command(12.34, -5, { type: 'degree' }).buf.toString(), '!!!PAN:0123,TLT:-0050\n');
  assert.equal(T.validate({ panRange: 0, tiltRange: 1 }), 'tl_pan_range');
  const h = { lat: 41, lon: 29, alt: 0 }; for (const az of [0.5, 90, 200, 310]) { const p = geo.newpos(h, az, 500); const a = T.aim(h, { ...p, alt: 500 }); near(a.az, az, 0.6); near(a.el, 45, 0.2); }
  const it = T.findSteps(0, 360); let r = it.next(); while (!r.done) r = it.next(60 - Math.abs(r.value - 37)); near(r.value.pan, 37, 1);
});

test('Kumanda: eğri, ters, trim, elevon, devralma alanları', () => {
  assert.equal(K.expo(0, 30, 1100, 1900, 1520), 1520); assert.equal(K.expo(500, 30, 1100, 1900, 1520), 1900); assert.equal(K.expo(-500, 30, 1100, 1900, 1520), 1100); assert.ok(K.expo(250, 50, 1000, 2000, 1500) < 1750);
  const cfg = K.cleanConfig({ channels: [{ axis: 'a0' }, { axis: 'a1', reverse: true }, { axis: 'a2' }, { axis: 'pass' }, { axis: 'b7' }] }); const m = new K.Mixer(cfg, () => ({ min: 1100, max: 1900, trim: 1500 }));
  const ch = m.channels({ axes: [1, 1, 0], values: { 7: 1 }, buttons: [] }); assert.deepEqual(ch.slice(0, 6), [1900, 1100, 1500, 1500, 1900, null]);
  const f = K.overrideFields(ch); assert.equal(f.chan1_raw, 1900); assert.equal(f.chan6_raw, 65535, 'seçilmeyen kanala dokunulmaz'); assert.equal(f.chan9_raw, 0); assert.equal(Object.keys(f).length, 18);
  const r = K.releaseFields(); assert.equal(r.chan1_raw, 0); assert.equal(r.chan9_raw, 65534);
  const half = new K.Mixer(K.cleanConfig({ channels: [{ axis: 'a0', rate: 50 }] }), () => ({ min: 1000, max: 2000, trim: 1500 })); assert.equal(half.channel(0, { axes: [1] }), 1750);
  const e = new K.Mixer(K.cleanConfig({ elevons: true, channels: [{ axis: 'a0' }, { axis: 'a1' }] })); assert.deepEqual(e.channels({ axes: [1, 0] }).slice(0, 2), [1250, 1750]);
  const h = new K.Mixer(K.cleanConfig({ channels: [{ axis: 'hatx' }] })); for (let i = 0; i < 200; i++) h.tick({ hat: [1, 0] }, 50); assert.equal(h.channel(0, {}), 2000);
  const man = new K.Mixer(K.cleanConfig({ protocol: 'manual', channels: [{ axis: 'a0' }] })); const mf = K.manualFields(man.channels({ axes: [-1] }), 5); assert.deepEqual(mf, { x: -1000, y: 32767, z: 32767, r: 32767, buttons: 5 });
  assert.equal(K.cleanConfig({ on: true }).on, false, 'kayıttan açık gelmez');
});

test('Sürü: hedef/ofset gidiş-dönüş, lider değişimi, iz, uçak denetimi', () => {
  const l = { lat: 41, lon: 29, alt: 20, yaw: 90 }; const t = S.target(l, { x: 10, y: 0, z: 5 }); near(geo.bearing(l, t), 180, 1, 'sağ taraf: doğuya bakan liderde güney'); near(geo.distance(l, t), 10, 0.05); assert.equal(t.alt, 25);
  const o = S.offsetOf({ ...l, yaw: 37 }, S.target({ ...l, yaw: 37 }, { x: -7, y: 12, z: 1 })); near(o.x, -7, 0.05); near(o.y, 12, 0.05); near(o.z, 1, 1e-9);
  assert.deepEqual(S.rebase({ a: { x: 0, y: 0, z: 0 }, b: { x: 5, y: 1, z: 2 } }, 'b'), { a: { x: -5, y: -1, z: -2 }, b: { x: 0, y: 0, z: 0 } });
  const tr = new S.Trail(2); for (let i = 0; i <= 30; i++) tr.add({ ...geo.newpos(l, 0, i * 0.7), alt: 10 }); const p = tr.plan(); assert.ok(p.length >= 9); near(geo.distance(p[0], geo.newpos(l, 0, 21)), 2.1, 0.02); near(geo.distance(p[0], p[1]), 2.1, 0.02); assert.ok(p[0].lat > p[1].lat, 'geriye doğru sıralanır');
  const q = S.quat312(0, 0, 90); near(q[0], Math.SQRT1_2, 1e-9); near(q[3], Math.SQRT1_2, 1e-9); const q2 = S.quat312(20, 10, 0); near(q2.reduce((a, v) => a + v * v, 0), 1, 1e-9); assert.ok(q2[1] > 0 && q2[2] > 0);
  const me = { ...geo.newpos(l, 270, 200), alt: 15, yaw: 90, groundspeed: 20, roll: 0 }; const a = S.plane({ ...l, groundspeed: 20, roll: 0 }, me, S.target(l, { x: 0, y: 0, z: 0 }), 0, S.planeState()); assert.ok(a.pitch > 0, 'alçaktaysa burun kalkar'); near(a.roll, 0, 1); assert.ok(a.thrust >= 0.1 && a.thrust <= 1); assert.equal(a.type_mask, 0x38);
  const left = S.plane({ ...l, groundspeed: 20, roll: 0 }, { ...me, yaw: 130 }, S.target(l, { x: 0, y: 0, z: 0 }), 0, S.planeState()); assert.ok(left.roll < -10, 'hedef soldaysa sola yatar');
});

test('Konvoy: yol, diziliş, çarpışma ve durum sırası', () => {
  const home = { lat: 41, lon: 29 }; const w1 = geo.newpos(home, 0, 30); const w2 = geo.newpos(home, 0, 130); const wps = [{ ...home, alt: 0 }, { command: 16, ...w1, alt: 20 }, { command: 16, ...w2, alt: 20 }]; const path = S.genPath(wps); near(path.length, 1300, 5);
  const at = S.along(path, geo.newpos(home, 0, 50), 20, 5); near(geo.distance(home, at[0]), 70, 0.4); near(geo.distance(home, at[5]), 45, 0.4); assert.ok(S.along(path, w2, 5, 5).length === 0); near(S.offPath(wps, geo.offset(geo.newpos(home, 0, 60), 12, 0)), 12, 0.2);
  const u = (id, d, x) => ({ id, ...geo.newpos(home, 0, d), alt: 20, armed: true, vx: 0, vy: 0, mode: 'GUIDED', ...x }); assert.equal(S.collisions([u('a', 0), u('b', 10)], 5, 2), null); assert.equal(S.collisions([u('a', 0), u('b', 1, { alt: 20.5 })], 5, 2)[0].id, 'b'); assert.equal(S.collisions([u('a', 0), u('b', 1, { armed: false })], 5, 2), null);
  const units = new Map([['air', u('air', 0, { alt: 0, armed: false, mode: 'STABILIZE' })], ['w', u('w', 0, { alt: 0, armed: false, mode: 'STABILIZE' })], ['g', u('g', 40, { alt: 0, armed: false })]]); const states = []; const calls = [];
  const c = new Convoy({ lead: 20 }, (id, what, d) => { calls.push([id, what, d]); const x = units.get(id); if (what === 'mode') { x.mode = d; if (d === 'RTL') x.armed = false; } else if (what === 'arm') x.armed = true; else if (what === 'takeoff') x.alt = d; else if (what === 'go') Object.assign(x, { lat: d.lat, lon: d.lon, alt: d.alt }); });
  assert.equal(c.start(wps, [...units.values()], 'air', 'g'), null); let now = 1e6;
  for (let i = 0; i < 4000 && c.state !== 'idle'; i++) { now += 100; c.tick([...units.values()], now); if (states[states.length - 1] !== c.state) states.push(c.state); if (c.state === 'followuser' && i % 5 === 0) Object.assign(units.get('g'), i < 300 ? geo.newpos(home, 0, 40 + i / 10) : geo.offset(geo.newpos(home, 0, 70), 40, 0)); }
  assert.deepEqual(states.filter((x) => x !== 'takeoff'), ['flytouser', 'followuser', 'rth', 'landalt', 'land', 'idle']); assert.ok(!calls.some((x) => x[0] === 'g'), 'yer liderine komut gitmez'); const first = calls.findIndex((x) => x[1] === 'go'); assert.ok(calls.findIndex((x) => x[1] === 'takeoff') < first);
  assert.equal(new Convoy({}, () => {}).start([{ ...home, alt: 0 }], [], 'a', 'b'), 'tl_no_path');
});

test('Çözücü: bayt metni, sağlama hatası, sensör kimliği, tanımlar', () => {
  const b = mav.encode('ATTITUDE', { roll: 1 }, { sysid: 7, compid: 1, seq: 3, version: 2 }); const hex = b.toString('hex');
  for (const t of [hex, hex.match(/../g).map((x) => `0x${x}`).join(' '), [...b].join(', ')]) { const f = D.frames(D.parseBytes(t)); assert.equal(f.length, 1); assert.equal(f[0].name, 'ATTITUDE'); assert.equal(f[0].fields.roll, 1); assert.equal(f[0].sysid, 7); assert.ok(!f[0].error); }
  const bad = Buffer.from(b); bad[12] ^= 1; assert.equal(D.frames(bad)[0].error, 'crc'); assert.equal(D.frames(b.subarray(0, 15))[0].error, 'short'); assert.equal(D.parseBytes('zz'), null); assert.equal(D.parseBytes('300 1'), null);
  const two = D.frames(Buffer.concat([Buffer.from([1, 2]), b, mav.encode('HEARTBEAT', {}, { sysid: 1, compid: 1, seq: 0, version: 1 })])); assert.deepEqual(two.map((x) => [x.name, x.version]), [['ATTITUDE', 2], ['HEARTBEAT', 1]]);
  const d = D.devid(0x090e01 | (3 << 3) | 0, 'COMPASS_DEV_ID'); assert.equal(d.bus, 'I2C'); assert.equal(d.busNo, 3); assert.equal(d.address, 0x0e); assert.deepEqual(d.names, [['compass', 'AK09916']]);
  assert.equal(D.devids('COMPASS_DEV_ID,590081\nINS_ACC_ID 2753028').length, 2); const defs = D.definitions(); assert.ok(defs.messages.length > 300 && defs.commands.length > 100);
});

test('u-blox: PVT ve karışık akış', () => {
  const p = Buffer.alloc(92); p.writeUInt16LE(2026, 4); p[6] = 1; p[7] = 2; p[20] = 3; p[23] = 14; p.writeInt32LE(290000000, 24); p.writeInt32LE(410000000, 28); p.writeInt32LE(123456, 36); const f = U.frame(1, 7, p); const got = []; const other = [];
  const r = new U.UbxReader((x) => got.push(x), (b) => other.push(b.toString('latin1'))); const s = Buffer.concat([Buffer.from('$GPA*00\r\n'), f, Buffer.from('$GPB*00\r\n')]); for (let i = 0; i < s.length; i += 7) r.push(s.subarray(i, i + 7));
  assert.equal(got.length, 1); assert.equal(got[0].type, 'NAV-PVT'); assert.equal(got[0].lat, 41); assert.equal(got[0].alt, 123.456); assert.equal(other.join(''), '$GPA*00\r\n$GPB*00\r\n'); const x = Buffer.from(f); x[20] ^= 1; r.push(x); assert.equal(got.length, 1);
});

test('WebSocket: RFC örneği, maskeli ve parçalı çerçeve, maskesiz ret', () => {
  assert.equal(W.accept('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo='); const got = []; const r = new W.Reader((o, d) => got.push([o, d.toString()]));
  const hello = Buffer.from([0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58]); for (const b of hello) assert.ok(r.push(Buffer.from([b]))); assert.deepEqual(got, [[1, 'Hello']]);
  const m = (h, t) => Buffer.from([h, 0x80 | t.length, 0, 0, 0, 0, ...Buffer.from(t)]); r.push(Buffer.concat([m(0x01, 'ab'), m(0x89, 'p'), m(0x80, 'cd')])); assert.deepEqual(got.slice(1), [[9, 'p'], [1, 'abcd']]); assert.equal(new W.Reader(() => {}).push(Buffer.from([0x81, 1, 65])), false);
  assert.equal(W.frame('x'.repeat(200)).readUInt16BE(2), 200);
});

test('İmzalama anahtarı', () => {
  assert.equal(G.fromPass('abc').toString('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'); assert.equal(G.fromBase64('aGk='), null); assert.ok(G.fromBase64(G.fromPass('x').toString('base64'))); assert.equal(G.strength('abc').level, 'weak'); assert.equal(G.strength('Tr0ub4dor&3xYz!').level, 'strong');
  const s = G.setup(G.fromPass('abc'), Date.UTC(2015, 0, 1) + 1000); assert.equal(s.initial_timestamp, 100000n); const m = new mav.MavParser().push(mav.encode('SETUP_SIGNING', { ...s, target_system: 1, target_component: 1 }, { sysid: 255, compid: 190, version: 2 }))[0]; assert.deepEqual([...m.fields.secret_key], s.secret_key);
});

test('KML kaçışı ve yönlendirme iletileri', () => {
  const k = KML.location([{ name: '<b>&', lat: 41, lon: 29, altMsl: 5, pitch: 3, roll: 2, heading: 9 }]); assert.ok(k.includes('&lt;b&gt;&amp;')); assert.ok(k.includes('<tilt>-3</tilt>')); assert.ok(!KML.location([{ name: 'x', lat: null, lon: null }]).includes('Placemark')); assert.ok(KML.waypoints([{ name: 'a', lat: 1, lon: 2, alt: 3 }]).includes('2,1,3'));
  assert.equal(guidedMessage({ sysid: 2, compid: 1, vehicle: 'plane' }, { lat: 1, lon: 2, alt: 3 })[1].current, 2); const g = guidedMessage({ sysid: 2, compid: 1, vehicle: 'copter' }, { lat: 1, lon: 2, alt: 3, vx: 1, vy: 0, vz: 0 }); assert.equal(g[1].type_mask, 0xdc0); assert.equal(g[1].target_system, 2); assert.equal(guidedMessage({ vehicle: 'copter' }, { lat: 0, lon: 0 }), null);
});
