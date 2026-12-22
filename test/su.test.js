'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const L = require('../src/renderer/pages/su0logic');
const { blake2b512 } = require('../src/su/blake2b');
const ed = require('../src/su/eddsa');
const fw = require('../src/su/securefw');
const maglog = require('../src/su/maglog');
const mav = require('../src/mav/mavlink');
const SCHEMA = require('../src/schema');
const { PlannerSession } = require('../src/sessions');
const { createSim } = require('./sim/vehicle-sim');
const { tmp, waitFor, tcpPort } = require('./helpers');

const close = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≉ ${b}`);

test('ilk parametreler: Mission Planner formülleri', () => {
  const env = { plane: false, major: 4, has: () => true };
  const get = (o, e = env) => Object.fromEntries(L.initialParams(o, e).map((x) => [x.name, x.value]));
  const base = { prop: 10, cells: 4, cellMax: 4.2, cellMin: 3.3 };
  const p = get(base);
  assert.equal(p.ATC_ACCEL_Y_MAX, 27000); assert.equal(p.ACRO_YAW_P, 3);
  assert.equal(p.ATC_ACCEL_P_MAX, 116700); // -2.613267·10³ + 343.39216·10² − 15083.7121·10 + 235771 = 116659.8 → yüzlüğe
  assert.equal(p.INS_GYRO_FILTER, 42); assert.equal(p.ATC_RAT_PIT_FLTD, 21); assert.equal(p.MOT_THST_EXPO, 0.6);
  close(p.MOT_BAT_VOLT_MAX, 16.8, 1e-9); close(p.BATT_LOW_VOLT, 14.4, 1e-9); close(p.BATT_CRT_VOLT, 14, 1e-9); close(p.BATT_ARM_VOLT, 14.7, 1e-9);
  assert.ok(!('FENCE_ENABLE' in p)); assert.equal(get({ ...base, suggested: true }).FENCE_RADIUS, 150);
  assert.equal(get({ ...base, tmotor: true }).MOT_PWM_MAX, 1940); assert.equal(get({ ...base, prop: 40 }).ATC_ACCEL_Y_MAX, 8000);
  assert.ok('Q_A_ACCEL_P_MAX' in get(base, { plane: true, major: 4, has: () => true }));
  assert.ok('ATC_RAT_YAW_FILT' in get(base, { plane: false, major: 3, has: () => true }));
  assert.equal(L.initialParams({ ...base, prop: 0 }, env), null); assert.equal(L.initialParams({ ...base, cellMin: 5 }, env), null);
  assert.deepEqual(L.afterFlight(0.3, { has: () => false }).map((x) => [x.name, x.value]), [['ATC_THR_MIX_MAN', 0.5], ['PSC_ACCZ_P', 0.3], ['PSC_ACCZ_I', 0.6]]);
});

test('donanım kimliği, kip dilimi, seri port ve pusula sırası', () => {
  const d = L.devId(1 | (1 << 3) | (0x0c << 8) | (9 << 16), 'COMPASS_DEV_ID');
  assert.deepEqual([d.busType, d.bus, d.address, d.chip], ['I2C', 1, 12, 'AK09916']);
  assert.equal(L.devId(3 | (124 << 8) | (1 << 16), 'COMPASS_DEV_ID').busType, 'DroneCAN'); assert.match(L.devId(2 | (52 << 16), 'INS_ACC_ID').chip, /ICM42688/);
  for (const n of ['COMPASS_DEV_ID2', 'COMPASS_PRIO1_ID', 'INS_ACC_ID', 'INS_GYR2_ID', 'BARO1_DEVID', 'ARSPD_DEVID']) assert.ok(L.isIdParam(n), n);
  for (const n of ['ADSB_ICAO_ID', 'GPS1_CAN_NODEID', 'COMPASS_ORIENT', 'SYSID_THISMAV']) assert.ok(!L.isIdParam(n), n);
  assert.deepEqual([0, 900, 1230, 1231, 1360, 1361, 1490, 1491, 1620, 1621, 1749, 1750, 2100].map(L.modeSlot), [-1, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  assert.ok(L.simpleAllowed('Loiter')); assert.ok(L.simpleAllowed('AltHold')); assert.ok(!L.simpleAllowed('Guided'));
  assert.deepEqual(L.serialRules(2, 1, [57, 115]), [['SERIAL2_BAUD', 115], ['SERIAL2_OPTIONS', 0]]); assert.deepEqual(L.serialRules(2, 5, [115]), []);
  assert.deepEqual(L.parseUarts('UARTV1\nSERIAL0 OTG1  TX*=1\nSERIAL1 UART7  TX*=1 RX*=2\nSERIAL12 USART3 x\n'), { 1: 'UART7', 12: 'USART3' });
  const p = { COMPASS_DEV_ID: 11, COMPASS_DEV_ID2: 22, COMPASS_DEV_ID4: 44, COMPASS_PRIO1_ID: 22, COMPASS_PRIO2_ID: 99 };
  assert.deepEqual(L.compassList((n) => p[n]).map((x) => [x.id, x.slot, x.missing]), [[22, 1, false], [99, 2, true], [11, 0, false], [44, 0, false]]);
  assert.deepEqual(L.prioWrites([5, 6]), [['COMPASS_PRIO1_ID', 5], ['COMPASS_PRIO2_ID', 6], ['COMPASS_PRIO3_ID', 0]]);
  assert.deepEqual([[0, 0, 0], [100, 50, 0], [450, 0, 0], [700, 0, 0]].map(L.offsetLevel), ['bad', 'ok', 'warn', 'bad']);
  const dm = L.decToDm(-0.1); close(L.dmToDec(dm), -0.1, 0.00015); assert.ok(dm.neg); assert.deepEqual(L.decToDm(59.9999 / 60 * Math.PI / 180), { neg: false, deg: 1, min: 0 });
});

test('kumanda kalibrasyonu: oynamayan kanal yazılmaz, orta değer kırpılır', () => {
  const c = new L.RcCal(4);
  c.push([1500, 1500, 1000, 0]); c.push([1100, 1450, 1900, 0]); c.push([1900, 1550, 990, 0]); c.push([70000, 1, 1, 1]); c.push([1510, 1500, 995, 0]);
  const r = c.result(); assert.deepEqual(r.mins, [1100, 1450, 990, null]); assert.deepEqual(r.maxs, [1900, 1550, 1900, null]); assert.deepEqual(r.trims, [1510, 1500, 995, null]);
  assert.equal(r.count, 3); assert.deepEqual(r.suspect, [2]);
});

test('jeodezik kapsama 80 bölümü boşluksuz kaplar', () => {
  const g = L.geodesic(); assert.equal(g.length, 80); const seen = new Set();
  for (let i = 0; i < 4000; i++) { const z = 1 - 2 * (i + 0.5) / 4000; const a = i * 2.39996; const r = Math.sqrt(1 - z * z); const s = L.sectionOf([r * Math.cos(a), r * Math.sin(a), z], g); assert.ok(s >= 0); seen.add(s); }
  assert.equal(seen.size, 80); const b = L.maskBits([1, 128, 0, 0, 0, 0, 0, 0, 0, 1]); assert.deepEqual(b.map((x, i) => (x ? i : -1)).filter((i) => i >= 0), [0, 15, 72]);
});

const sphere = (n, f) => Array.from({ length: n }, (_, i) => { const z = 1 - 2 * (i + 0.5) / n; const a = i * 2.39996; const r = Math.sqrt(1 - z * z); return f([r * Math.cos(a), r * Math.sin(a), z]); });
test('pusula uydurma: bilinen sapma ve ölçeği geri bulur, eksik veride susar', () => {
  const cal = { ofs: [40, -80, 120], dia: [1.05, 0.97, 0.98], odi: [0.03, -0.02, 0.01] };
  const raw = sphere(500, (v) => L.rawField(v.map((x) => x * 500), cal));
  const r = L.magFit(raw); assert.ok(!r.error); r.ofs.forEach((v, i) => close(v, cal.ofs[i], 0.5, 'ofs')); r.dia.forEach((v, i) => close(v, cal.dia[i], 0.01, 'dia')); r.odi.forEach((v, i) => close(v, cal.odi[i], 0.01, 'odi')); assert.ok(r.rms < 0.5);
  const s = L.magFit(raw, { ellipsoid: false }); assert.deepEqual(s.dia, [1, 1, 1]); assert.ok(s.rms > r.rms);
  assert.equal(L.magFit(raw.filter((p) => p[2] + 120 > 150)).error, 'su_span'); assert.equal(L.magFit(raw.slice(0, 5)).error, 'su_few');
  const c = L.magCoverage(raw, r.ofs, r.radius); assert.equal(c.hits, c.total);
});

test('kurulum adımları: eksik, tamam, uyarı', () => {
  const p = { FRAME_CLASS: 0, INS_ACCOFFS_X: 0, INS_ACCOFFS_Y: 0, INS_ACCOFFS_Z: 0, COMPASS_USE: 1, COMPASS_OFS_X: 0, COMPASS_OFS_Y: 0, COMPASS_OFS_Z: 0, RC1_MIN: 1100, RC1_MAX: 1900, FLTMODE1: 0, FLTMODE2: 0, FS_THR_ENABLE: 0, FLTMODE_CH: 5 };
  const s = (m) => Object.fromEntries(L.setupSteps((n) => p[n], 'copter', m).map((x) => [x.id, x.state]));
  assert.deepEqual(s(), { frame: 'todo', accel: 'todo', compass: 'todo', radio: 'todo', modes: 'todo', failsafe: 'todo', initparams: 'todo', esc: 'check', motor: 'check' });
  Object.assign(p, { FRAME_CLASS: 1, INS_ACCOFFS_X: 0.1, COMPASS_OFS_X: 900, RC1_MIN: 1080, FLTMODE2: 5, FS_THR_ENABLE: 1, MOT_BAT_VOLT_MAX: 16.8 });
  assert.deepEqual(s({ esc: 1, motor: 1 }), { frame: 'done', accel: 'done', compass: 'warn', radio: 'done', modes: 'done', failsafe: 'warn', initparams: 'done', esc: 'done', motor: 'done' });
});

test('eğriler ve GPS sırası', () => {
  assert.equal(L.stabCol([0, 40, 60, 100], 50), 50); assert.equal(L.thrCurve([25, 32, 38, 50, 100], 87.5), 75); assert.equal(L.acroCol(1, 100), 100); close(L.acroCol(1, 75), 56.25, 1e-9);
  const p = { GPS1_CAN_OVRIDE: 125, GPS2_CAN_OVRIDE: 7, GPS1_CAN_NODEID: 124, GPS2_CAN_NODEID: 125 };
  assert.deepEqual(L.gpsRows((n) => p[n]), [{ id: 125, order: 1, detected: true }, { id: 7, order: 2, detected: false }, { id: 124, order: 0, detected: true }]);
});

test('BLAKE2b ve EdDSA: ArduPilot monocypher vektörü', () => {
  if (crypto.getHashes().includes('blake2b512')) for (const n of [0, 1, 127, 128, 129, 1000]) { const b = crypto.randomBytes(n); assert.equal(blake2b512(b).toString('hex'), crypto.createHash('blake2b512').update(b).digest('hex')); }
  const seed = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 255)); const msg = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 13 + 1) & 255));
  assert.equal(ed.publicKey(seed).toString('hex'), '59c6a97319c5105ae4a65e362a5f5bd31abb264db6f9807affd83661dcbbdd13');
  const sig = ed.sign(seed, msg); assert.equal(sig.toString('hex'), '9725e2d7c04f4edc119fab7cafa4c7867a9d960b949e0d75bc2fe98d87b83ffb83ffb13f0c78902d82c50fa3da89c5b8883c6cf6428349537b5814344f6be90d');
  assert.ok(ed.verify(ed.publicKey(seed), msg, sig)); msg[5] ^= 1; assert.ok(!ed.verify(ed.publicKey(seed), msg, sig));
});

test('önyükleyici ve apj imzalama', () => {
  const seed = ed.generate(); const pub = ed.publicKey(seed);
  const key = fw.decodeKey(`${fw.encodeKey('PRIVATE', seed)}\n`); assert.equal(key.type, 'PRIVATE'); assert.ok(key.key.equals(seed)); assert.throws(() => fw.decodeKey('PRIVATE_KEYV1:AAAA'), { code: 'su_bad_key' });
  const bl = Buffer.concat([Buffer.alloc(64, 1), fw.BL_MARK, Buffer.alloc(320, 0xee), Buffer.alloc(16, 2)]); const out = fw.signBootloader(bl, [pub]);
  assert.equal(out.length, bl.length); assert.ok(out.subarray(72, 104).equals(pub)); assert.ok(out.subarray(104, 392).every((x) => x === 0)); assert.ok(out.subarray(392).equals(bl.subarray(392)));
  assert.throws(() => fw.signBootloader(Buffer.alloc(100), [pub]), { code: 'su_no_bl_mark' });
  // Tanım: işaret(8) + crc1 crc2 boyut + … + imza alanları; crc ve imza tanımın iki yanındaki gövdeden
  const img = crypto.randomBytes(3000); fw.FW_MARK.copy(img, 400); img.writeUInt32LE(3000, 408 + 8);
  const signed = JSON.parse(fw.signApj(JSON.stringify({ board_id: 9, image: zlib.deflateSync(img).toString('base64'), image_size: 3000, flash_total: 5000 }), seed));
  const o = zlib.inflateSync(Buffer.from(signed.image, 'base64')); const a = o.subarray(0, 408); const b = o.subarray(408 + fw.DESC_LEN);
  assert.equal(o.length, 3000); assert.equal(signed.flash_free, 2000); assert.equal(signed.signed_firmware, true);
  const crc = (d) => (zlib.crc32 ? (zlib.crc32(d, 0xffffffff) ^ 0xffffffff) >>> 0 : fw.crc32Small(d)); assert.equal(o.readUInt32LE(408), crc(a)); assert.equal(o.readUInt32LE(412), crc(b));
  assert.equal(o.readUInt32LE(408 + 16), 72); assert.equal(o.readBigUInt64LE(408 + 20), 30437n); assert.ok(ed.verify(pub, Buffer.concat([a, b]), o.subarray(408 + 28, 408 + 92)));
  assert.throws(() => fw.signApj('{}', seed), { code: 'su_bad_apj' }); assert.throws(() => fw.signApj(JSON.stringify({ image: zlib.deflateSync(Buffer.alloc(500)).toString('base64') }), seed), { code: 'su_no_fw_mark' });
});

function tlog(list) { let t = 1.7e15; let s = 0; return Buffer.concat(list.map(([n, f]) => { t += 20000; const h = Buffer.alloc(8); h.writeBigUInt64BE(BigInt(t)); return Buffer.concat([h, mav.encode(n, f, { sysid: 1, compid: 1, seq: s++ & 255, version: 2 })]); })); }
test('kayıttan pusula: tlog düzeltmeyi geri alır, gaz eşiği; bin', () => {
  const truth = [38, -62, 91]; const now = [10, 20, -30]; const mag = (v) => { const [xmag, ymag, zmag] = v.map((x, i) => Math.round(x * 480 - truth[i] + now[i])); return ['RAW_IMU', { xmag, ymag, zmag }]; };
  const buf = tlog([['HEARTBEAT', { type: 2, autopilot: 3 }], ...now.map((v, i) => ['PARAM_VALUE', { param_id: `COMPASS_OFS_${'XYZ'[i]}`, param_value: v, param_type: 9, param_count: 3, param_index: i }]), ['VFR_HUD', { throttle: 5 }], ['RAW_IMU', { xmag: 9999, ymag: 1, zmag: 1 }], ['VFR_HUD', { throttle: 50 }], ...sphere(400, mag)]);
  const r = maglog.fromTlog(buf, { throttle: 30 }); assert.equal(r.samples[0].length, 400); assert.ok(r.cal[0].known);
  const f = L.magFit(r.samples[0].map((p) => L.rawField(p, r.cal[0])), { ellipsoid: false }); f.ofs.forEach((v, i) => close(v, truth[i], 1, 'tlog'));
  assert.throws(() => maglog.fromTlog(Buffer.alloc(50)), { code: 'su_bad_log' });
  const cols = 'TimeUS,I,MagX,MagY,MagZ,OfsX,OfsY,OfsZ'; const fmt = Buffer.alloc(89); fmt.set([0xa3, 0x95, 128, 50, 24]); fmt.write('MAG', 5); fmt.write('QBhhhhhh', 9); fmt.write(cols, 25);
  const rec = sphere(400, (v) => { const b = Buffer.alloc(24); b.set([0xa3, 0x95, 50]); b[11] = 1; v.forEach((x, i) => { b.writeInt16LE(Math.round(x * 480 - truth[i] + now[i]), 12 + i * 2); b.writeInt16LE(now[i], 18 + i * 2); }); return b; });
  const q = maglog.fromBin(Buffer.concat([fmt, ...rec])); assert.equal(q.samples[1].length, 400); L.magFit(q.samples[1]).ofs.forEach((v, i) => close(v, truth[i], 1, 'bin'));
});

let nr = 0;
async function rig(simOpts = {}, files = {}) {
  const dir = path.join(tmp, `su${++nr}`); fs.mkdirSync(dir, { recursive: true }); const port = await tcpPort();
  const sim = createSim({ tcp: port, interactive: true, ...simOpts }); await sim.start();
  const session = new PlannerSession(SCHEMA.normalize({ name: 'S', type: 'tcp', host: '127.0.0.1', port, recordTlog: false }), { emit: () => {}, logDir: () => dir, offlineParams: { get: () => [], set: () => {} } });
  await session.connect(); await waitFor(() => session.vehicle && session.vehicle.ready, 15000, 'araç');
  const ctx = { session, vehicle: () => session.vehicle, t: (k) => k, dirs: { logs: () => dir }, service: () => (files.uarts ? { read: async (p) => ({ ok: p === '@SYS/uarts.txt', data: Buffer.from(files.uarts) }) } : null), openFile: async () => files.open, saveFile: async ({ data, defaultPath }) => { const f = path.join(dir, path.basename(defaultPath)); fs.writeFileSync(f, data); return f; } };
  const s = require('../src/services/su').create(ctx);
  return { sim, dir, files, m: s.methods, async close() { s.dispose(); session.close(); await sim.stop(); } };
}
test('hizmet: karttaki anahtarları imzalı komutlarla yönetir', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    assert.deepEqual((await x.m.boardKeys()).keys, []); assert.equal((await x.m.boardAdd('own')).error, 'su_need_private');
    assert.equal((await x.m.boardAdd('ardupilot')).error, 'su_own_first'); assert.equal(x.sim.su.keys.filter(Boolean).length, 0); // boş kart kilitlenmemeli
    const k = await x.m.keyGenerate(); assert.ok(k.ok); if (process.platform !== 'win32') assert.equal(fs.statSync(k.file).mode & 0o777, 0o600); /* Windows'ta izin biti yok */ assert.equal(fw.decodeKey(fs.readFileSync(k.pubFile, 'utf8')).key.toString('base64'), k.pub);
    let r = await x.m.boardAdd('own'); assert.deepEqual(r.keys.map((q) => [q.index, q.owner]), [[0, 'own']]);
    r = await x.m.boardAdd('ardupilot'); assert.deepEqual(r.keys.map((q) => q.owner), ['own', 'ardupilot', 'ardupilot', 'ardupilot']); // artık her komut imzalı olmalı
    r = await x.m.boardRemove(2); assert.deepEqual(r.keys.map((q) => q.index), [0, 1, 3]); assert.equal(x.sim.su.keys[2], null);
    x.m.keyForget(); assert.equal((await x.m.boardKeys()).error, 'su_denied');
    x.files.open = k.pubFile; assert.equal((await x.m.keyLoad()).error, 'su_need_private'); x.files.open = k.file; assert.equal((await x.m.keyLoad()).pub, k.pub); assert.equal((await x.m.boardKeys()).keys.length, 3);
    assert.deepEqual((await x.m.uarts()).names, {}); x.files.uarts = 'UARTV1\nSERIAL1 UART7 TX=1\n'; assert.deepEqual((await x.m.uarts()).names, { 1: 'UART7' });
  } finally { await x.close(); }
});
test('hizmet: güvenli komut yoksa anlaşılır hata', { timeout: 60000 }, async () => {
  const x = await rig({ suNoSecure: true }); try { const r = await x.m.boardKeys(); assert.equal(r.error, 'su_no_reply'); assert.equal(x.sim.su.secure.length, 3); } finally { await x.close(); }
});
