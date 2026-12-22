'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { MavFtp, OP, crc32, Ranges, parseEntries, pack, unpack } = require('../src/cf2/mavftp');
const pck = require('../src/cf2/parampck');
const { createSim } = require('./sim/vehicle-sim');
const { MavVehicle } = require('../src/mav/vehicle');
const { waitFor } = require('./helpers');

async function rig(simOpts = {}, ftpOpts = {}) {
  const sim = createSim({ tcp: 0, interactive: true, ...simOpts });
  await sim.start();
  const v = new MavVehicle({ type: 'tcp', host: '127.0.0.1', port: sim.tcpPort }, {});
  await v.connect();
  await waitFor(() => v.ready, 8000, 'bağlantı');
  const ftp = new MavFtp({ timeoutMs: 200, send: (payload) => v.send('FILE_TRANSFER_PROTOCOL', { target_network: 0, payload }).ok, ...ftpOpts });
  v.on('message', (m) => { if (m.name === 'FILE_TRANSFER_PROTOCOL') ftp.onPayload(m.fields.payload); });
  return { sim, v, ftp, close: async () => { v.disconnect(); await sim.stop(); } };
}

test('yük başlığı Mission Planner yapısıyla aynı yerleşimde', () => {
  const b = pack({ seq: 0x1234, session: 2, opcode: OP.WriteFile, offset: 0x01020304, data: Buffer.from('ab') });
  assert.equal(b.length, 251);
  assert.deepEqual([...b.subarray(0, 14)], [0x34, 0x12, 2, 7, 2, 0, 0, 0, 4, 3, 2, 1, 97, 98]);
  const u = unpack([...b.subarray(0, 14)]); // MAVLink 2 sondaki sıfırları kırpar
  assert.equal(u.offset, 0x01020304); assert.equal(u.data.toString(), 'ab');
});

test('dizin satırları: dosya, klasör, atlanan, zamanlı', () => {
  const e = parseEntries(Buffer.from('Fa b.BIN\t12\0Dlogs\0S\0'));
  assert.deepEqual(e.map((x) => [x.name, x.dir, x.size, !!x.skip]), [['a b.BIN', false, 12, false], ['logs', true, 0, false], ['', false, 0, true]]);
  const w = parseEntries(Buffer.from('Fx\t5\t1700000000\0Dd\t0\t0\0'), true);
  assert.equal(w[0].mtime, 1700000000000); assert.equal(w[1].name, 'd'); assert.equal(w[1].mtime, null);
});

test('aralık birleştirme eksik parçayı bulur', () => {
  const r = new Ranges(); r.add(0, 10); r.add(20, 30); r.add(28, 40);
  assert.deepEqual(r.gap(50), [10, 20]); r.add(10, 20); assert.deepEqual(r.gap(50), [40, 50]); r.add(40, 50); assert.equal(r.gap(50), null); assert.equal(r.total, 50);
});

test('MAVFTP: listele, oku, yaz, yeniden adlandır, sil, klasör', async () => {
  const x = await rig();
  try {
    const l = await x.ftp.list('/APM/');
    assert.ok(l.ok); assert.deepEqual(l.entries.map((e) => e.name).sort(), ['LOGS', 'TERRAIN', 'scripts']); // "." ve ".." gösterilmez
    const r = await x.ftp.read('/APM/LOGS/00000001.BIN');
    assert.ok(r.ok, r.error); assert.ok(r.data.equals(x.sim.ftp.files.get('/APM/LOGS/00000001.BIN')));
    assert.ok(!x.sim.ftp.stats[OP.ReadFile], 'kayıpsız hatta yalnız toplu okuma');
    const data = Buffer.alloc(5000, 'xyz');
    const w = await x.ftp.write('/APM/scripts/yeni.lua', data);
    assert.ok(w.ok && w.verified); assert.ok(x.sim.ftp.files.get('/APM/scripts/yeni.lua').equals(data));
    assert.equal((await x.ftp.crc('/APM/scripts/yeni.lua')).crc, crc32(data));
    assert.ok((await x.ftp.write('/APM/scripts/bos.txt', '')).ok);
    assert.ok((await x.ftp.rename('/APM/scripts/yeni.lua', '/APM/scripts/b.lua')).ok);
    assert.ok(!x.sim.ftp.files.has('/APM/scripts/yeni.lua'));
    assert.equal((await x.ftp.read('/APM/yok.txt')).error, 'ftp_not_found');
    assert.equal((await x.ftp.mkdir('/APM/scripts')).error, 'ftp_exists');
    assert.ok((await x.ftp.mkdir('/APM/scripts/modules')).ok);
    assert.equal((await x.ftp.rmdir('/APM/scripts')).ok, false);
    assert.ok((await x.ftp.rmdir('/APM/scripts', { recursive: true })).ok);
    assert.ok(![...x.sim.ftp.files.keys()].some((k) => k.startsWith('/APM/scripts')));
  } finally { await x.close(); }
});

test('MAVFTP: paket kaybında dosya eksiksiz okunur ve yazılır', async () => {
  let n = 0;
  const x = await rig({ ftpDrop: () => (++n % 7) === 0, ftpBurst: 60 }, { timeoutMs: 80, retries: 8 });
  try {
    const r = await x.ftp.read('/APM/LOGS/00000001.BIN');
    assert.ok(r.ok, r.error); assert.ok(r.data.equals(x.sim.ftp.files.get('/APM/LOGS/00000001.BIN')));
    const data = Buffer.from(Array.from({ length: 9001 }, (_, i) => i & 255));
    const w = await x.ftp.write('/APM/a.bin', data);
    assert.ok(w.ok, w.error); assert.ok(x.sim.ftp.files.get('/APM/a.bin').equals(data));
  } finally { await x.close(); }
});

test('MAVFTP: eski yazılım (zamanlı liste ve toplu okuma yok), açık kalmış oturum, iptal', async () => {
  const x = await rig({ ftpNoBurst: true, ftpNoTime: true });
  try {
    assert.equal((await x.ftp.list('/')).entries.length, 3);
    await x.ftp._op(() => x.ftp._path(OP.OpenFileRO, '/APM/LOGS/LASTLOG.TXT')); // kapatılmayan oturum
    const r = await x.ftp.read('/APM/LOGS/LASTLOG.TXT');
    assert.equal(r.data.toString(), '1\r\n');
    const p = x.ftp.read('/APM/LOGS/00000001.BIN'); const q = x.ftp.list('/');
    setTimeout(() => x.ftp.cancel(), 30);
    assert.equal((await p).error, 'cancelled'); assert.equal((await q).error, 'cancelled');
    assert.ok((await x.ftp.read('/APM/scripts/hello.lua')).ok, 'iptalden sonra çalışmayı sürdürür');
  } finally { await x.close(); }
});

test('MAVFTP yoksa zaman aşımı döner', async () => {
  const x = await rig({ ftp: false }, { timeoutMs: 20, retries: 2 });
  try { assert.equal((await x.ftp.list('/')).error, 'timeout'); } finally { await x.close(); }
});

test('param.pck: MAVFTP ile okunur, değerler ve varsayılanlar doğru', async () => {
  const x = await rig({ ftpDrop: (r, i) => i === 9 });
  try {
    const r = await x.ftp.read('@PARAM/param.pck?withdefaults=1', { chunk: 110 });
    assert.ok(r.ok, r.error);
    const u = pck.unpack(r.data);
    assert.ok(u && u.withDefaults); assert.equal(u.params.length, x.sim.params.size);
    for (const p of u.params) { const q = x.sim.params.get(p.name); assert.ok(Math.abs(p.value - q.value) < 1e-4 * Math.max(1, Math.abs(q.value)), p.name); assert.equal(p.type, q.type); }
    const cap = u.params.find((p) => p.name === 'BATT_CAPACITY'); assert.equal(cap.value, 5200); assert.equal(cap.def, 3300);
    assert.equal(pck.unpack(r.data.subarray(0, r.data.length - 9)), null, 'kesik dosya kabul edilmez');
  } finally { await x.close(); }
});

const core = require('../src/renderer/pages/cf2-core');

test('MAVFTP: writeAt var olan dosyayı kesmeden sonuna ekler', async () => {
  const x = await rig();
  try {
    assert.ok((await x.ftp.writeAt('/APM/n.txt', Buffer.from('ab\n'), 0)).ok);
    assert.ok((await x.ftp.writeAt('/APM/n.txt', Buffer.from('cd\n'), 3)).ok);
    assert.equal(x.sim.ftp.files.get('/APM/n.txt').toString(), 'ab\ncd\n');
  } finally { await x.close(); }
});

test('parametre dosyası: ayraçlar, açıklamalar, yok sayılanlar, QGC biçimi, gidiş-dönüş', () => {
  const m = core.parseParams('\ufeff#NOTE: x\r\nRTL_ALT,1500\r\nATC_RAT_RLL_P 0.135\nWPNAV_SPEED\t500 # not\nFORMAT_VERSION,120\n1\t1\tFENCE_ENABLE\t1\t2\nbozuk\nX,abc\n');
  assert.deepEqual([...m], [['RTL_ALT', 1500], ['ATC_RAT_RLL_P', 0.135], ['WPNAV_SPEED', 500], ['FENCE_ENABLE', 1]]);
  const text = core.formatParams([{ name: 'B', value: Math.fround(0.1) }, { name: 'A', value: 3 }]);
  assert.equal(text, 'A,3\r\nB,0.1\r\n');
});

test('karşılaştırma float32 yuvarlamasını fark saymaz; ENABLE en son yazılır', () => {
  const d = core.diffParams(new Map([['A', Math.fround(0.135)], ['B', 1], ['C', 2]]), new Map([['A', 0.135], ['B', 2], ['Z', 5]]));
  assert.deepEqual(d, { changed: [{ name: 'B', now: 1, next: 2 }], missing: [{ name: 'Z', next: 5 }], equal: 1 });
  assert.deepEqual(core.orderWrites(['FENCE_ENABLE', 'FENCE_ALT_MAX', 'INS_HNTCH_ENABLE', 'A']), ['FENCE_ALT_MAX', 'A', 'FENCE_ENABLE', 'INS_HNTCH_ENABLE']);
});

test('değer ifadesi', () => {
  for (const [s, v] of [['1,5*2', 3], ['(3+4)/2', 3.5], ['-2^2', -4], ['2^-1', 0.5], ['0x1F', 31], ['1e3+1', 1001], ['1--1', 2]]) assert.equal(core.evalExpr(s), v, s);
  for (const s of ['', 'abc', '1+', '(1', '1/0', 'alert(1)', '1 2 x']) assert.equal(core.evalExpr(s), null, s);
});

test('arama: joker ve çok parçalı', () => {
  assert.ok(core.matcher('atc*rll p')('ATC_RAT_RLL_P', 'Rate gain')); assert.ok(!core.matcher('atc*yaw')('ATC_RAT_RLL_P')); assert.ok(core.matcher('')('X')); assert.ok(core.matcher('a.b')('a.b') && !core.matcher('a.b')('axb'));
});

test('ad eşlemesi ve basit ayar ilişkileri', () => {
  const has = (l) => (n) => l.includes(n);
  assert.equal(core.resolve('VELXY_P', has(['PSC_NE_VEL_P'])), 'PSC_NE_VEL_P');
  assert.equal(core.resolve('RATE_RLL_FLTE', has(['ATC_RAT_RLL_FILT'])), 'ATC_RAT_RLL_FILT');
  assert.equal(core.resolve('ALT_P', has([])), null);
  assert.equal(core.pitchTwin('Q_A_RAT_RLL_IMAX'), 'Q_A_RAT_PIT_IMAX'); assert.equal(core.pitchTwin('ATC_ACCEL_R_MAX'), 'ATC_ACCEL_P_MAX'); assert.equal(core.pitchTwin('ATC_RAT_YAW_P'), null);
  assert.deepEqual(core.simpleWrites(core.SIMPLE[1], 'ATC_RAT_RLL_P', 0.2, has(['ATC_RAT_RLL_I', 'ATC_RAT_PIT_P'])), [['ATC_RAT_RLL_P', 0.2], ['ATC_RAT_RLL_I', 0.2], ['ATC_RAT_PIT_P', 0.2]]);
  assert.deepEqual(core.simpleWrites(core.SIMPLE[3], 'PSC_ACCZ_P', 0.5, () => true), [['PSC_ACCZ_P', 0.5], ['PSC_ACCZ_I', 1]]);
});

test('çentik filtresi: merkezde istenen zayıflatma, uzakta birim kazanç', () => {
  const { A, Q } = core.notchQ(80, 40, 40);
  const f = core.notch(1000, 80, A, Q); const g = (hz) => 20 * Math.log10(Math.hypot(...f((2 * Math.PI * hz) / 1000)));
  assert.ok(Math.abs(g(80) + 40) < 0.01, String(g(80))); assert.ok(Math.abs(g(2)) < 0.1); assert.ok(Math.abs(g(450)) < 0.5);
  const lp = core.lowpass2(1000, 20); assert.ok(Math.abs(20 * Math.log10(Math.hypot(...lp((2 * Math.PI * 20) / 1000))) + 3.01) < 0.05, 'kesimde −3 dB');
  const h = core.harmonicNotch(1000, { freq: 80, bw: 40, att: 40, harmonics: 0b1011, opts: 0 }); assert.deepEqual(h.centers, [80, 160, 320]); assert.equal(h.filters.length, 3);
  assert.equal(core.harmonicNotch(1000, { freq: 80, bw: 40, att: 40, harmonics: 1, opts: 16 }).filters.length, 3);
  assert.equal(core.harmonicNotch(1000, { freq: 0, bw: 40, att: 40 }).filters.length, 0);
  assert.equal(core.throttleFreq(80, 0.25, 1), 160); assert.equal(core.throttleFreq(80, 0.25, 0.01, 0.7), 56);
  const r = core.response(h.filters, 1000, 490); assert.equal(r.x.length, 600); assert.ok(Math.min(...r.gain) < -30);
});

test('OSD düzeni: üçü de olan öğeler, ekran ve genel seçenekler, çakışma', () => {
  const l = core.osdLayout(['OSD_TYPE', 'OSD1_ENABLE', 'OSD1_RSSI_EN', 'OSD1_RSSI_X', 'OSD1_RSSI_Y', 'OSD1_FOO_X', 'OSD5_PARAM1_EN', 'OSD5_PARAM1_X', 'OSD5_PARAM1_Y', 'RTL_ALT']);
  assert.deepEqual(l.general, ['OSD_TYPE']); assert.deepEqual([...l.screens.keys()], [1, 5]);
  assert.deepEqual(l.screens.get(1).options, ['OSD1_ENABLE', 'OSD1_FOO_X']); assert.deepEqual([...l.screens.get(1).items.keys()], ['RSSI']);
  assert.deepEqual([...core.osdOverlaps([{ name: 'A', x: 1, y: 1, len: 3 }, { name: 'B', x: 3, y: 1, len: 2 }, { name: 'C', x: 9, y: 1, len: 2 }])], ['A', 'B']);
});

test('terminal çıktısı ve PID izleme özeti', () => {
  assert.equal(core.applyOutput('nsh> hel', '\b\b\x1b[Kelp\r\nok\0'), 'nsh> help\nok');
  const t = Array.from({ length: 200 }, (_, i) => i * 20); const d = t.map((x) => Math.sin(x / 300)); const a = t.map((x) => Math.sin((x - 100) / 300));
  const s = core.trackStats(t, d, a); assert.ok(Math.abs(s.lag - 100) <= 20, String(s.lag)); assert.ok(s.rms > 0.1 && s.rms < 0.4); assert.equal(core.trackStats([1], [1], [1]), null);
});

test('PID izleme: örnekleme aralığından kısa gecikme de ölçülür', () => {
  const t = []; const d = []; const a = [];
  for (let i = 0; i < 200; i++) { const s = i * 0.1; t.push(s * 1000); d.push(40 * Math.sin(s * 2)); a.push(40 * Math.sin((s - 0.06) * 2)); }
  const r = core.trackStats(t, d, a); assert.ok(Math.abs(r.lag - 60) < 8, String(r.lag));
  assert.strictEqual(core.trackStats(t, d.map(() => 1), a).lag, null);
});

test('QuadPlane: kazanç adları Q_ önekli parametrelere çözülür', () => {
  const set = new Set(['Q_A_RAT_RLL_P', 'Q_A_ANG_PIT_P', 'Q_P_POSXY_P', 'Q_P_ACCZ_I']); const has = (n) => set.has(n);
  assert.deepStrictEqual(['RATE_RLL_P', 'ANG_PIT_P', 'POSXY_P', 'ACCZ_I'].map((k) => core.resolve(k, has)), [...set]);
});
