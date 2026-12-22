'use strict';

// Kayıt modülleri: çözümleyiciler, ifadeler, çözümleme, FFT, pusula, PID, dışa aktarma, konumlama
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmp } = require('./helpers');
const { generate, DfWriter } = require('../src/lg/tools/gen-log');
const { openLog } = require('../src/lg/open');
const { BinParser } = require('../src/lg/dflog');
const F = require('../src/lg/flight');
const A = require('../src/lg/analyze');
const X = require('../src/lg/expr');
const FF = require('../src/lg/fft');
const M = require('../src/lg/magfit');
const P = require('../src/lg/pid');
const E = require('../src/lg/export');
const G = require('../src/lg/geo');
const exif = require('../src/lg/exif');
const ops = require('../src/lg/ops');
const { cut } = require('../src/lg/tlogtools');
const mav = require('../src/mav/mavlink');

const file = (n) => path.join(tmp, n);
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≈ ${b} (±${e})`);
let main; const flight = async () => { if (!main) { fs.writeFileSync(file('f.bin'), generate({ camEvery: 5 })); main = await openLog(file('f.bin')); } return main; };
const ev = (log, s) => X.parseSeries(s).map((q) => X.evaluate(q, log));

test('DataFlash: gerçek SITL kaydı pymavlink sonucuyla aynı', { skip: !fs.existsSync('/home/user/ardupilot/missionplanner/MissionPlannerTests/TestData/copter-sitl.bin') && 'örnek kayıt yok' }, async () => {
  const base = '/home/user/ardupilot/missionplanner/MissionPlannerTests/TestData/copter-sitl'; const log = await openLog(`${base}.bin`); const e = JSON.parse(fs.readFileSync(`${base}.expected.json`, 'utf8').replace(/\bNaN\b/g, '"NaN"')); let n = 0;
  for (const [k, c] of Object.entries(e.counts)) { const T = log.tables.get(k); assert.equal(T.n, c, k); for (const w of ['first', 'last']) for (const [f, v] of Object.entries(e[w][k])) { const g = T.value(w === 'first' ? 0 : T.n - 1, f); n++; if (typeof v === 'number') near(g, v, 1e-6 * Math.max(1, Math.abs(v)), `${k}.${f}`); else if (v === 'NaN') assert.ok(Number.isNaN(g)); else assert.equal(g, v, `${k}.${f}`); } }
  assert.ok(n > 100, `yalnız ${n} değer`);
});

test('DataFlash: parça sınırları ve bozuk baytlar kaydı bozmaz', async () => {
  const b = generate({ seconds: 20, batch: false }); const whole = new BinParser(); whole.push(b); const a = whole.end();
  const p = new BinParser(); for (let o = 0, k = 1; o < b.length; o += k, k = (k * 7 + 3) % 977 + 1) p.push(b.subarray(o, o + k)); const c = p.end();
  assert.equal(c.count, a.count); assert.deepEqual([...c.tables.get('ATT').col('Roll')], [...a.tables.get('ATT').col('Roll')]);
  const half = b.length >> 1; const q = new BinParser(); q.push(Buffer.concat([b.subarray(0, half), Buffer.from([1, 2, 0xa3, 9, 9, 0xa3, 0x95]), b.subarray(half)])); const d = q.end(); assert.ok(d.errors >= 1); assert.ok(a.count - d.count <= 3);
});

test('DataFlash: birim, örnek, kip, olay, özet', async () => {
  const log = await flight(); const f = log.tables.get('BAT').field('Curr'); assert.equal(f.unit, 'A'); assert.deepEqual(log.tables.get('IMU').instances(), [0, 1]);
  assert.deepEqual(F.modes(log).map((m) => m.name), ['STABILIZE', 'LOITER', 'AUTO', 'RTL']); assert.equal(log.vehicle, 'copter'); near(log.utc0 + 5000, Date.UTC(2026, 4, 12, 9, 30), 1100, 'saat');
  const s = F.stats(log); near(s.maxAlt, 30, 0.5); assert.ok(s.distance > 380 && s.distance < 440, `mesafe ${s.distance}`); assert.equal(F.errors(log)[0].name, 'FAILSAFE_RADIO-1'); near(s.armedTime, 116, 0.1);
});

test('ifadeler: aritmetik, koşul, örnek, eksen ve güvenlik', async () => {
  const log = await flight(); const T = log.tables.get('ATT'); const r = T.col('Roll'); const [a] = ev(log, 'abs(ATT.Roll)*2+1'); near(a.y[500], Math.abs(r[500]) * 2 + 1, 1e-9);
  const [c] = ev(log, 'ATT.Roll{ATT.Roll>5}'); assert.ok(c.y.length > 10 && c.y.every((v) => v > 5)); assert.equal(X.parseSeries('ATT.Roll:2 BAT[0].Volt')[0].axis, 'r');
  const [g] = ev(log, 'sqrt(IMU[1].AccX**2+IMU[1].AccY**2+IMU[1].AccZ**2)'); near(F.meanOf(g.y), 9.9, 0.4);
  const [h] = ev(log, 'lowpass(ATT.Roll,"k",0.9)'.replace(/"k"/, '0')); assert.equal(h.y.length, T.n); assert.ok(Math.max(...h.y) < Math.max(...r));
  for (const bad of ['process.exit()', 'ATT.Roll.constructor', 'require("fs")', 'ATT.__proto__', 'ATT.Roll;1', '(', 'ATT.Roll +']) assert.throws(() => ev(log, bad), undefined, bad);
  assert.throws(() => ev(log, 'YOK.x'), (e) => e.code === 'no_message'); assert.throws(() => ev(log, 'ATT.Yok'), (e) => e.code === 'no_field');
});

test('manyetik alan modeli bilinen yerlerde doğru', () => { const f = X.magField(39.93, 32.87); near(f.declination, 5.9, 0.8); near(f.inclination, 57.5, 1.5); near(f.intensity, 0.477, 0.015); });

test('çözümleme: sağlam uçuş ve bilerek bozulmuş kayıtlar', async () => {
  const get = (log, id) => A.analyze(log).find((x) => x.id === id); const log = await flight(); assert.equal(get(log, 'events').args.list, 'FS_THR'); for (const id of ['brownout', 'gps', 'vcc', 'imuMatch', 'gyroDrift', 'motorBalance', 'thrust', 'pitchRoll', 'performance', 'nan', 'dupe', 'empty', 'params', 'battery']) assert.equal(get(log, id).status, 'good', id);
  for (const r of A.analyze(log)) assert.ok(A.CODES.includes(r.msg), r.msg);
  const p = new BinParser(); const b = generate({ seconds: 60, disarm: false, params: { COMPASS_OFS_X: 0 } }); p.push(b.subarray(0, Math.floor(b.length * 0.6))); const cutOff = p.end(); const br = get(cutOff, 'brownout'); assert.equal(br.status, 'fail'); assert.ok(br.args.v > 3);
  const mk = (fn) => { const w = new DfWriter(); fn(w); const q = new BinParser(); q.push(w.done()); return q.end(); };
  const bad = mk((w) => { w.def('MSG', 'QZ', 'TimeUS,Message').def('IMU', 'Qffffff', 'TimeUS,GyrX,GyrY,GyrZ,AccX,AccY,AccZ').def('IMU2', 'Qffffff', 'TimeUS,GyrX,GyrY,GyrZ,AccX,AccY,AccZ').def('RCOU', 'QHHHH', 'TimeUS,C1,C2,C3,C4').def('POWR', 'Qf', 'TimeUS,Vcc').def('ATT', 'Qff', 'TimeUS,Roll,Pitch').def('CTUN', 'Qff', 'TimeUS,ThO,BAlt'); w.rec('MSG', [1, 'ArduCopter V4.3']); const at = []; for (let i = 0; i < 2000; i++) { const t = i * 20000 + 1; w.rec('IMU', [t, 0, 0, 0, 0, 0, -9.8]).rec('IMU2', [t, 0.06, 0, 0, 2.5, 0, -9.8]).rec('RCOU', [t, 1700, 1400, 1500, 1500]).rec('POWR', [t, i === 900 ? 4.4 : 5]); at[i] = i < 1000 ? Math.sin(i * 0.37) * 9 + (i % 7) : at[i - 1000]; w.rec('ATT', [t, i === 300 ? 80 : 0, at[i]]).rec('CTUN', [t, i === 5 ? NaN : 0.1, 20]); } });
  for (const [id, st] of [['imuMatch', 'fail'], ['gyroDrift', 'fail'], ['motorBalance', 'fail'], ['vcc', 'fail'], ['pitchRoll', 'fail'], ['dupe', 'fail'], ['nan', 'fail'], ['empty', 'fail']]) assert.equal(get(bad, id).status, st, id); near(get(bad, 'pitchRoll').t, 6, 0.1);
});

test('FFT: genlik, frekans, spektrogram ve çentik önerisi', async () => {
  const n = 8192; const t = Float64Array.from({ length: n }, (_, i) => i / 1000); const x = t.map((v) => 3 * Math.sin(2 * Math.PI * 125 * v) + 9.8); const s = { t, x, y: x, z: x, rate: 1000, breaks: [0, n] };
  const r = FF.spectrum(s, { size: 1024 }); const k = r.x.indexOf(Math.max(...r.x)); assert.equal(r.f[k], 125); near(r.x[k], 3, 0.02); near(r.x[1], 0, 0.01, 'sabit bileşen'); const g = FF.spectrogram(s, 'x', { size: 256 }); assert.equal(g.rows, 128); near(g.data[32], 20 * Math.log10(3), 0.1);
  const log = await flight(); const so = FF.sources(log); assert.equal(so[0].rate, 1000); const q = FF.samples(log, 'ISBH|0|1'); const o = FF.notch(log, q, FF.spectrum(q)); near(o.params.INS_HNTCH_FREQ, 82, 2); assert.equal(o.params.INS_HNTCH_MODE, 1); assert.equal(o.params.INS_HNTCH_HMNCS & 3, 3);
});

test('pusula: bilinen sapma, köşegen, çapraz ve motor payı geri bulunur', async () => {
  const pts = []; const mot = []; const T = { ofs: [60, -120, 35], dia: [1.06, 0.95, 1.01], odi: [0.03, -0.02, 0.015] }; const inv = (v) => M.solve([[T.dia[0], T.odi[0], T.odi[1]], [T.odi[0], T.dia[1], T.odi[2]], [T.odi[1], T.odi[2], T.dia[2]]], v);
  for (let i = 0; i < 1500; i++) { const z = 1 - 2 * (i + 0.5) / 1500; const a = i * 2.39996; const q = Math.sqrt(1 - z * z); pts.push(inv([470 * q * Math.cos(a), 470 * q * Math.sin(a), 470 * z]).map((v, k) => v - T.ofs[k])); mot.push(0); }
  const d = { pts, mot, motKind: 0, old: { ofs: [0, 0, 0], dia: [1, 1, 1], odi: [0, 0, 0], mot: [0, 0, 0], motct: 0 }, index: 1, time: pts.map((_, i) => i), field: 470 };
  const r = M.fit(d, { mode: 'full' }); T.ofs.forEach((v, k) => near(r.ofs[k], v, 1.5, 'ofs')); T.dia.forEach((v, k) => near(r.dia[k], v, 0.01, 'dia')); T.odi.forEach((v, k) => near(r.odi[k], v, 0.01, 'odi')); assert.equal(r.suspect, false); assert.ok(r.sdAfter < 2 && r.sdBefore > 50); assert.ok('COMPASS_OFS2_X' in r.params && 'COMPASS_ODI2_Z' in r.params);
  fs.writeFileSync(file('m.bin'), generate({ magMot: [3, -2, 1.5], magDia: [1, 1, 1], batch: false })); const log = await openLog(file('m.bin')); const q = M.fit(M.collect(log, '0'), { mode: 'offsets', motor: true }); near(q.ofs[0], 38, 2); near(q.ofs[1], -61, 2); near(q.mot[0], 3, 0.2); near(q.mot[1], -2, 0.2); assert.equal(q.params.COMPASS_MOTCT, 2);
});

test('PID: basamak yanıtı bilinen ikinci derece sistemi verir', async () => { const r = P.review(await flight(), 'PIDR'); near(r.overshoot, 9.5, 3); near(r.delay, 0.03, 0.006); near(r.final, 1, 0.06); });

// Bağımsız küçük MAT v5 okuyucu
function readMat(b) { const out = {}; const el = (o) => { const t = b.readUInt32LE(o); const n = b.readUInt32LE(o + 4); return { t, n, d: o + 8, next: o + 8 + n + ((8 - (n % 8)) % 8) }; }; const mx = (e) => { let q = el(e.d); const cls = b[q.d]; q = el(q.next); const dims = [b.readInt32LE(q.d), b.readInt32LE(q.d + 4)]; q = el(q.next); const name = b.toString('latin1', q.d, q.d + q.n); let v; const end = e.d + e.n; if (cls === 1) { v = []; let p = q.next; while (p < end) { const c = el(p); assert.equal(c.t, 14); v.push(mx(c).v); p = c.d + c.n; } assert.equal(v.length, dims[0] * dims[1]); } else { q = el(q.next); v = cls === 4 ? b.toString('utf16le', q.d, q.d + q.n) : Array.from({ length: q.n / 8 }, (_, i) => b.readDoubleLE(q.d + i * 8)); } return { name, dims, v }; }; let p = 128; while (p < b.length) { const e = el(p); assert.equal(e.t, 14); const m = mx(e); out[m.name] = m; p = e.d + e.n; } return out; }

test('dışa aktarma: MAT v5, metin, KML, GPX, görev, parametre', async () => {
  const log = await flight(); E.mat(log, file('f.mat')); const b = fs.readFileSync(file('f.mat')); assert.equal(b.toString('latin1', 126, 128), 'IM'); const m = readMat(b); const A2 = log.tables.get('ATT'); assert.deepEqual(m.ATT.dims, [A2.n, A2.fields.length + 1]); assert.equal(m.ATT_label.v[0], 'LineNo'); const ci = m.ATT_label.v.indexOf('Roll'); near(m.ATT.v[ci * A2.n + 100], A2.col('Roll')[100], 1e-9); assert.equal(m.PARM.dims[1], 2); assert.ok(m.PARM.v.includes('ANGLE_MAX')); assert.ok(m.MSG_Message_text.v.some((s) => s.startsWith('ArduCopter')));
  E.text(log, file('f.log')); const l2 = await openLog(file('f.log')); for (const T of log.list) if (T.name !== 'FMT') assert.equal((l2.tables.get(T.name) || { n: 0 }).n, T.n, T.name); near(l2.tables.get('GPS').col('Lat')[500], log.tables.get('GPS').col('Lat')[500], 1e-7);
  E.kml(log, file('f.kml')); const k = fs.readFileSync(file('f.kml'), 'utf8'); assert.equal((k.match(/<Placemark>/g) || []).length, (k.match(/<\/Placemark>/g) || []).length); assert.ok(/<name>LOITER<\/name>/.test(k)); E.gpx(log, file('f.gpx')); assert.ok(/<time>2026-05-12T09:/.test(fs.readFileSync(file('f.gpx'), 'utf8')));
  const [w] = E.writeMissions(log, file('f.waypoints')); const L = fs.readFileSync(w, 'utf8').trim().split('\n'); assert.equal(L[0], 'QGC WPL 110'); assert.equal(L.length, 6); assert.equal(L[3].split('\t')[3], '16'); E.params(log, file('f.param')); assert.ok(/^ANGLE_MAX,4500$/m.test(fs.readFileSync(file('f.param'), 'utf8')));
  assert.equal(E.cell('=1+1'), "'=1+1");
});

function tlog(list) { const o = []; let seq = 0; for (const [ms, name, f, src = [1, 1]] of list) { const h = Buffer.alloc(8); h.writeBigUInt64BE(BigInt(Math.round(ms * 1000))); o.push(h, mav.encode(name, f, { sysid: src[0], compid: src[1], seq: seq++ & 255, version: 2 })); } return Buffer.concat(o); }
const T0 = Date.UTC(2026, 5, 1, 10); const tdata = () => { const l = [[T0, 'HEARTBEAT', { type: 6, autopilot: 8, base_mode: 0, custom_mode: 0, system_status: 4, mavlink_version: 3 }, [255, 190]]]; for (let i = 0; i < 300; i++) { const t = T0 + i * 200; if (i % 5 === 0) l.push([t, 'HEARTBEAT', { type: 2, autopilot: 3, base_mode: i > 20 ? 209 : 81, custom_mode: i > 150 ? 6 : 5, system_status: 4, mavlink_version: 3 }]); l.push([t, 'GLOBAL_POSITION_INT', { time_boot_ms: i * 200, lat: 399255000 + i * 100, lon: 328663000, alt: 890000 + i * 100, relative_alt: i * 100, vx: 500, vy: 0, vz: 0, hdg: 0 }]); if (i < 6) l.push([t, 'PARAM_VALUE', { param_id: `P_${i}`, param_value: i * 1.5, param_type: 9, param_count: 6, param_index: i }]); if (i === 40) for (let s = 0; s < 3; s++) l.push([t, 'MISSION_ITEM_INT', { target_system: 255, target_component: 190, seq: s, frame: 6, command: 16, current: 0, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, x: 399255000, y: 328663000 + s, z: 20, mission_type: 0 }]); } l.push([T0 + 61000, 'STATUSTEXT', { severity: 4, text: Buffer.from('Low battery') }]); return tlog(l); };

test('tlog: kaynak ayrımı, kip, parametre, görev, bozuk çerçeve ve kesme', async () => {
  const b = tdata(); const at = 5000; const bad = Buffer.concat([b.subarray(0, at), Buffer.from([0xfd, 1, 2, 3, 4]), b.subarray(at)]); fs.writeFileSync(file('t.tlog'), b); fs.writeFileSync(file('bad.tlog'), bad); const log = await openLog(file('t.tlog'));
  assert.equal(log.errors, 0); assert.equal(log.tables.get('GLOBAL_POSITION_INT').n, 300); assert.ok(log.tables.has('HEARTBEAT@255.190')); assert.deepEqual(F.modes(log).map((m) => m.name), ['LOITER', 'RTL']); assert.equal(log.param('P_3'), 4.5); assert.equal(log.utc0, T0); near(F.stats(log).maxAlt, 29.9, 0.01); assert.equal(F.texts(log)[0].text, 'Low battery');
  const m = E.missions(log); assert.equal(m[0].items.length, 3); assert.equal(m[0].items[0].frame, 3); near(m[0].items[0].lat, 39.9255, 1e-7);
  const l2 = await openLog(file('bad.tlog')); assert.ok(l2.errors >= 1); assert.ok(log.count - l2.count <= 1);
  const r = await cut(file('t.tlog'), file('c.tlog'), { from: 10, to: 20 }); const c = await openLog(r.path); assert.equal(c.tables.get('GLOBAL_POSITION_INT').n, 51); assert.equal(c.param('P_5'), 7.5); near(c.range()[1], 10, 0.01); await assert.rejects(cut(file('t.tlog'), file('t.tlog'), { from: 1, to: 2 }), (e) => e.code === 'same_file'); assert.equal(fs.statSync(file('t.tlog')).size, b.length);
});

test('ULog: iç içe tür, dizi, çoklu örnek, parametre ve metin', async () => {
  const o = []; const h = Buffer.alloc(16); Buffer.from([0x55, 0x4c, 0x6f, 0x67, 1, 0x12, 0x35, 1]).copy(h); o.push(h); const msg = (t, d) => { const q = Buffer.alloc(3); q.writeUInt16LE(d.length); q[2] = t.charCodeAt(0); o.push(q, d); }; const s = (x) => Buffer.from(x, 'latin1'); const kv = (k, v) => Buffer.concat([Buffer.from([k.length]), s(k), v]);
  msg('F', s('pt:float x;float[2] y;')); msg('F', s('acc:uint64_t timestamp;pt p;uint8_t[4] _padding0;int16_t c;')); const f = Buffer.alloc(4); f.writeFloatLE(6.5); msg('P', kv('float MC_ROLL_P', f)); msg('I', kv('char[3] ver_sw', s('abc'))); for (const [k, id] of [[0, 1], [1, 2]]) msg('A', Buffer.concat([Buffer.from([k, id, 0]), s('acc')]));
  for (let i = 0; i < 20; i++) { const d = Buffer.alloc(2 + 26); d.writeUInt16LE(1 + (i & 1)); d.writeBigUInt64LE(BigInt(1e6 + i * 1e5), 2); d.writeFloatLE(i, 10); d.writeFloatLE(i * 2, 18); d.writeInt16LE(-i, 26); msg('D', d); } const L = Buffer.alloc(9); L[0] = 52; L.writeBigUInt64LE(2000000n, 1); msg('L', Buffer.concat([L, s('uyari')]));
  fs.writeFileSync(file('p.ulg'), Buffer.concat(o)); const log = await openLog(file('p.ulg')); const T = log.tables.get('acc'); assert.equal(T.n, 20); assert.deepEqual(T.instances(), [0, 1]); assert.equal(T.value(7, 'p.x'), 7); assert.equal(T.value(7, 'p.y[1]'), 14); assert.equal(T.value(7, 'c'), -7); assert.ok(!T.has('_padding0[0]')); assert.equal(log.param('MC_ROLL_P'), 6.5); assert.equal(F.texts(log)[0].text, 'uyari'); near(T.times()[3], 1.3, 1e-9);
  const [q] = ev(log, 'acc[1].p.x*2'); assert.deepEqual([...q.y.slice(0, 2)], [2, 6]);
});

const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b080002000301011100ffc40014000100000000000000000000000000000009ffda0008010100003f0054ffd9', 'hex');
// Kamera EXIF'i olan küçük JPEG (büyük uçlu; çekim zamanı ve üretici notu)
function photo(date) { const t = Buffer.alloc(120); t.write('MM', 0, 'latin1'); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4); t.writeUInt16BE(2, 8); const e = (o, tag, ty, n, v) => { t.writeUInt16BE(tag, o); t.writeUInt16BE(ty, o + 2); t.writeUInt32BE(n, o + 4); t.writeUInt32BE(v, o + 8); }; e(10, 0x10f, 2, 5, 90); e(22, 0x8769, 4, 1, 40); t.writeUInt16BE(1, 40); e(42, 0x9003, 2, 20, 60); t.write(`${date}\0`, 60, 'latin1'); t.write('Acme\0', 90, 'latin1'); const l = Buffer.alloc(2); l.writeUInt16BE(t.length + 8); return Buffer.concat([JPEG.subarray(0, 2), Buffer.from([0xff, 0xe1]), l, Buffer.from('Exif\0\0', 'latin1'), t, JPEG.subarray(2)]); }

test('EXIF: konum yazılır, eski etiketler ve görüntü korunur', () => {
  for (const src of [JPEG, photo('2026:05:12 12:31:07')]) { const w = exif.writeGps(src, { lat: -33.8688197, lon: 151.2092955, alt: -12.5, ms: Date.UTC(2026, 4, 12, 9, 31, 7, 250) }); const r = exif.read(w); near(r.lat, -33.8688197, 1e-8); near(r.lon, 151.2092955, 1e-8); near(r.alt, -12.5, 1e-3); assert.ok(w.subarray(-30).equals(src.subarray(-30))); assert.equal(r.width, 3); const again = exif.read(exif.writeGps(w, { lat: 1, lon: 2, alt: 3 })); near(again.lat, 1, 1e-8); }
  const w = exif.writeGps(photo('2026:05:12 12:31:07'), { lat: 1, lon: 2, alt: 3 }); assert.equal(exif.read(w).date, '2026:05:12 12:31:07'); assert.ok(w.includes(Buffer.from('Acme'))); assert.throws(() => exif.writeGps(Buffer.from('PNG?'), { lat: 1, lon: 2, alt: 3 }));
});

test('fotoğraf konumlama: saat farkı bulunur, eşleşir, özgün dosyalar değişmez', async () => {
  const log = await flight(); const cam = G.points(log, 'cam'); const dir = file('foto'); fs.mkdirSync(dir); const two = (n) => String(n).padStart(2, '0'); const OFF = 10803; // kamera saati UTC+3 ve 3 sn ileri
  cam.forEach((c, i) => { const d = new Date(Math.round((c.t + OFF * 1000) / 1000) * 1000); fs.writeFileSync(path.join(dir, `IMG_${two(i + 1)}.JPG`), photo(`${d.getUTCFullYear()}:${two(d.getUTCMonth() + 1)}:${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`)); });
  const ph = await G.photos(dir); assert.equal(ph.length, cam.length); const est = G.estimate(ph, cam, F.track(log), log.utc0); near(est.offset, OFF, 0.6); assert.equal(est.dropStart, 0);
  const miss = G.estimate(ph.slice(2), cam, F.track(log), log.utc0); assert.equal(miss.dropStart, 2); near(miss.offset, OFF, 0.6);
  const t = G.match(log, ph, { mode: 'time', offset: est.offset, window: 1 }); assert.ok(t.rows.every((r, i) => !r.error && G.haversine(r.lat, r.lng, cam[i].lat, cam[i].lng) < 5)); assert.ok(G.match(log, ph, { mode: 'time', offset: 0 }).rows.every((r) => r.error === 'out_of_log'));
  const c = G.match(log, ph.slice(1), { mode: 'cam' }); assert.equal(c.warn.photos, ph.length - 1); near(G.match(log, ph, { mode: 'cam' }).rows[3].lat, cam[3].lat, 1e-9); const lag = G.match(log, ph, { mode: 'cam', lagMs: 400 }).rows[5]; const d = G.haversine(lag.lat, lag.lng, cam[5].lat, cam[5].lng); near(d, 1.44, 0.5, 'gecikme');
  const before = fs.readFileSync(ph[0].path); const w = await G.writeAll(t.rows, dir, { offset: est.offset, fov: { hfov: 60, vfov: 45 }, track: F.track(log) }); assert.equal(w.tagged, ph.length); assert.ok(before.equals(fs.readFileSync(ph[0].path))); near(exif.read(fs.readFileSync(path.join(w.dir, 'IMG_04_geotag.JPG'))).lat, t.rows[3].lat, 1e-7); assert.equal(fs.readFileSync(path.join(w.dir, 'location.csv'), 'utf8').trim().split('\n').length, ph.length + 1);
  const f = G.footprint({ lat: 40, lng: 33, rel: 100, sAlt: 0, roll: 0, pitch: 0, yaw: 0 }, { hfov: 60, vfov: 45 }); near(G.haversine(f[0][1], f[0][0], f[1][1], f[1][0]), 2 * 100 * Math.tan(Math.PI / 6), 0.5); assert.ok(f[0][1] > 40, 'burun kuzeyde'); const roll = G.footprint({ lat: 40, lng: 33, rel: 100, sAlt: 0, roll: 20, pitch: 0, yaw: 0 }, {}); assert.ok((roll[0][0] + roll[1][0]) / 2 < 33, 'sağa yatışta kamera sola bakar');
});

test('işlemler: seyreltme uçları korur, tablo süzgeci ve grafik listesi', async () => {
  const x = Float64Array.from({ length: 1e5 }, (_, i) => i); const y = x.map((v) => (v === 54321 ? 99 : Math.sin(v))); const d = ops.decimate(x, y, null, null, 1000); assert.ok(d.y.length <= 1000 && Math.max(...d.y) === 99); assert.ok(d.x.every((v, i) => !i || v >= d.x[i - 1])); assert.equal(ops.decimate(x, y, 10, 20, 1000).full, true);
  await flight(); const s = await ops.run('open', { path: file('f.bin') }); assert.ok(s.graphs.length > 20, `grafik ${s.graphs.length}`); for (const g of s.graphs) { const [r] = await ops.run('series', { exprs: [g.e] }); assert.ok(!r.error, `${g.n}: ${r.detail}`); }
  // Arayüz "bütün kayıt" için null gönderir; aralık süzgeci bunu 0 saymamalı
  const all = { from: null, to: null }; assert.ok((await ops.run('magfit', { id: (await ops.run('magSources'))[0].id, mode: 'offsets', ...all })).points > 100); const pid = await ops.run('pid', { id: (await ops.run('pidSources'))[0].id, ...all }); assert.ok(pid.tar.x.length > 100 && pid.step); assert.ok((await ops.run('fft', { id: (await ops.run('fftSources'))[0].id, size: 1024, ...all })).windows > 1); assert.ok((await ops.run('stats', { exprs: ['CTUN.Alt'], ...all }))[0].n > 100);
  const r = await ops.run('rows', { table: 'GPS', filter: 'Status >= 3 && Spd > 3', limit: 50 }); assert.ok(r.total > 10 && r.rows.every((q) => q[11] > 3)); assert.ok((await ops.run('rows', { table: 'MSG', filter: 'failsafe' })).total >= 1); assert.equal((await ops.run('rows', { table: 'ATT', at: 30, limit: 100 })).offset % 100, 0); await assert.rejects(ops.run('constructor'), (e) => e.code === 'unsupported');
});
