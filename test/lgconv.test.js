'use strict';

// Kayıt dönüştürme: KMZ, RINEX, telemetriden DataFlash
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmp } = require('./helpers');
const { generate, DfWriter } = require('../src/lg/tools/gen-log');
const { openLog } = require('../src/lg/open');
const { toBin } = require('../src/lg/tlog2bin');
const { rinex } = require('../src/lg/rinex');
const E = require('../src/lg/export');
const F = require('../src/lg/flight');
const FF = require('../src/fp/files');
const mav = require('../src/mav/mavlink');

const dir = fs.mkdtempSync(path.join(tmp, 'lgconv-')); const file = (n) => path.join(dir, n);
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≈ ${b} (±${e})`);
const T0 = Date.UTC(2026, 5, 1, 10);
function tlog(name, list) { const out = []; let seq = 0; for (const [ms, n, f, src = [1, 1]] of list) { const h = Buffer.alloc(8); h.writeBigUInt64BE(BigInt(Math.round((T0 + ms) * 1000))); out.push(h, mav.encode(n, f, { sysid: src[0], compid: src[1], seq: seq++ & 255, version: 2 })); } fs.writeFileSync(file(name), Buffer.concat(out)); return file(name); }

test('KMZ: Türkçe adlı içerik zip olarak geri okunur; uçuş kaydı KMZ’si KML ile aynı izi taşır', async () => {
  const z = FF.zip([['doc.kml', 'çğü'], ['alt/ö.txt', Buffer.alloc(5000, 65)]]); const u = FF.unzip(z); assert.equal(Buffer.from(u['doc.kml'] || u.get('doc.kml')).toString('utf8'), 'çğü');
  const f = file('a.bin'); fs.writeFileSync(f, generate({ seconds: 20, batch: false })); const log = await openLog(f); E.kml(log, file('a.kml')); E.kmz(log, file('a.kmz')); const a = FF.parseKml(fs.readFileSync(file('a.kml'), 'utf8')); const b = FF.parseKmz(fs.readFileSync(file('a.kmz'))); assert.deepEqual(b.lines, a.lines); assert.ok(b.lines.length && !fs.existsSync(file('a.kmz.tmp'))); assert.ok(fs.statSync(file('a.kmz')).size < fs.statSync(file('a.kml')).size / 2);
});

test('tlog → bin: tutum, konum, pil, kip, kurma, parametre ve ileti .bin’den aynı okunur', async () => {
  const l = []; const N = 200; const hb = (arm, mode) => ({ type: 2, autopilot: 3, base_mode: arm ? 209 : 81, custom_mode: mode, system_status: 4, mavlink_version: 3 });
  l.push([0, 'STATUSTEXT', { severity: 6, text: 'ArduCopter V4.5.7 (abc)' }], [5, 'PARAM_VALUE', { param_id: 'RTL_ALT', param_value: 1500, param_type: 9, param_count: 1, param_index: 0 }], [6, 'STATUSTEXT', { severity: 4, text: 'x'.repeat(50), id: 7, chunk_seq: 0 }], [7, 'STATUSTEXT', { severity: 4, text: 'y'.repeat(30), id: 7, chunk_seq: 1 }]);
  for (let i = 0; i < N; i++) {
    const t = 10 + i * 100; if (i % 10 === 0) l.push([t, 'HEARTBEAT', hb(i >= 50 && i < 150, i < 100 ? 5 : 6)], [t, 'HEARTBEAT', { type: 6, autopilot: 8, base_mode: 0, custom_mode: 0, system_status: 4, mavlink_version: 3 }, [255, 190]]);
    l.push([t + 1, 'NAV_CONTROLLER_OUTPUT', { nav_roll: 3, nav_pitch: -2, nav_bearing: -10, target_bearing: 90, wp_dist: 40, alt_error: 1, aspd_error: 0, xtrack_error: 0.5 }], [t + 2, 'ATTITUDE', { time_boot_ms: t, roll: 0.1, pitch: -0.05, yaw: -1, rollspeed: 0, pitchspeed: 0, yawspeed: 0 }], [t + 3, 'GLOBAL_POSITION_INT', { time_boot_ms: t, lat: 399255000 + i * 100, lon: 328663000, alt: 900000, relative_alt: 10000, vx: 0, vy: 0, vz: 25, hdg: 0 }],
      [t + 4, 'GPS_RAW_INT', { time_usec: 5, fix_type: 3, lat: 399255000 + i * 100, lon: 328663000, alt: 900000, eph: 80, epv: 100, vel: 1000, cog: 0, satellites_visible: 14 }], [t + 5, 'SYS_STATUS', { voltage_battery: 16200, current_battery: 1250, battery_remaining: 77 }], [t + 6, 'RAW_IMU', { time_usec: 0, xacc: 0, yacc: 0, zacc: -1000, xgyro: 100, ygyro: 0, zgyro: 0, xmag: 200, ymag: -40, zmag: 400 }]);
  }
  const src = await openLog(tlog('a.tlog', l)); const r = await toBin(src, file('a2.bin')); assert.equal(r.mode, 'converted'); const b = await openLog(r.path); assert.equal(b.kind, 'df'); assert.equal(b.errors, 0); assert.equal(b.vehicle, 'copter'); assert.match(b.firmware, /^ArduCopter V4\.5\.7/);
  const T = (n) => b.tables.get(n); const v = (n, f, i = 5) => T(n).col(f)[i]; near(v('ATT', 'Roll'), 5.7296, 1e-3); near(v('ATT', 'Yaw'), 302.704, 1e-2); near(v('ATT', 'DesYaw'), 350, 1e-6); near(v('IMU', 'AccZ'), -9.80665, 1e-4); near(v('IMU', 'GyrX'), 0.1, 1e-6); near(v('MAG', 'MagY'), -40, 1e-9); near(v('BAT', 'Curr'), 12.5, 1e-5); near(v('GPS', 'VZ'), 0.25, 1e-6); near(v('GPS', 'HDop'), 0.8, 1e-6); near(v('GPS', 'Lat'), 39.9255 + 5e-5, 1e-7);
  assert.equal(b.params.get('RTL_ALT').value ?? b.params.get('RTL_ALT'), 1500); assert.deepEqual(F.modes(b).map((m) => m.name), ['LOITER', 'RTL']); const s = F.stats(b); const s0 = F.stats(src); near(s.armedTime, s0.armedTime, 0.2); near(s.distance, s0.distance, 1.2); /* bir örnek 1,1 m */ near(b.utc0 + b.range()[1] * 1000, src.utc0 + src.range()[1] * 1000, 1100, 'saat');
  assert.ok(F.texts(b).map((q) => q.text).join('').includes(`${'x'.repeat(50)}${'y'.repeat(30)}`), 'parçalı ileti birleşir'); await assert.rejects(toBin(b, file('n.bin')), (e) => e.code === 'tlog_only');
});

test('tlog → bin: akıtılan kayıt bayt bayt geri kazanılır; yineleme zararsız, eksik blok sayılır', async () => {
  const df = generate({ seconds: 6, batch: false }); const n = Math.ceil(df.length / 200); const whole = Buffer.concat([df, Buffer.alloc(n * 200 - df.length)]); const block = (i) => [100 + i, 'REMOTE_LOG_DATA_BLOCK', { target_system: 255, target_component: 0, seqno: i, data: [...whole.subarray(i * 200, i * 200 + 200)] }];
  const hb = [0, 'HEARTBEAT', { type: 2, autopilot: 3, base_mode: 81, custom_mode: 5, system_status: 4, mavlink_version: 3 }]; const all = Array.from({ length: n }, (_, i) => block(i)); const mixed = [hb, ...all.slice(0, 40), ...all.slice(45, 60), all[3], ...all.slice(40, 45), ...all.slice(60)].map((q, i) => [i, q[1], q[2]]);
  const r = await toBin(await openLog(tlog('r.tlog', mixed)), file('r.bin')); assert.equal(r.mode, 'recovered'); assert.equal(r.missing, 0); assert.ok(fs.readFileSync(r.path).equals(whole));
  const cut = await toBin(await openLog(tlog('r2.tlog', [hb, ...all.filter((_q, i) => i !== 30 && i !== 31)])), file('r2.bin')); assert.equal(cut.missing, 2); const back = await openLog(cut.path); assert.ok(back.count > (await openLog(r.path)).count - 40);
});

function raw({ graw = false } = {}) {
  const w = new DfWriter(); const u = (n) => ['s'.padEnd(n, '-'), 'F'.padEnd(n, '-')]; w.def('MSG', 'QZ', 'TimeUS,Message', undefined, ...u(2)); w.rec('MSG', [1e6, 'ArduCopter V4.5.7']); const wk = 2421; const tow = 115200.6;
  if (graw) { w.def('GRAW', 'QIHBBddfBbB', 'TimeUS,WkMS,Week,numSV,sv,cpMes,prMes,doMes,mesQI,cno,lli', undefined, ...u(11)); for (let e = 0; e < 3; e++) { w.rec('GRAW', [1e6 + e * 2e5, 115200000 + e * 200, wk, 2, 7, 1.1e8, 2.1e7, -1200.5, 7, 45, 1]); w.rec('GRAW', [1e6 + e * 2e5, 115200000 + e * 200, wk, 2, 9, 1.2e8, 2.2e7, 5, 4, 20, 0]); } return w.done(); }
  w.def('GRXH', 'QdHbBB', 'TimeUS,rcvTime,week,leapS,numMeas,recStat', undefined, ...u(6)); w.def('GRXS', 'QddfBBBHBBBBB', 'TimeUS,prMes,cpMes,doMes,gnss,sv,freq,lock,cno,prD,cpD,doD,trk', undefined, ...u(13));
  const S = [[0, 5, 0], [6, 3, 5], [2, 11, 0], [3, 23, 0], [1, 123, 0], [5, 194, 0], [6, 255, 7], [4, 1, 0]];
  for (let e = 0; e < 4; e++) { w.rec('GRXH', [1e6 + e * 2e5, tow + e * 0.2, wk, 18, S.length, 1]); S.forEach(([g, sv, fr], i) => w.rec('GRXS', [1e6 + e * 2e5, 2e7 + i * 1000.123 + e, 1.05e8 + i + 0.456, -1234.5 + i, g, sv, fr, e === 2 && i === 0 ? 10 : 500 + e * 200, 47, 0, 0, 0, i === 3 ? 1 : i === 4 ? 3 : 7])); }
  return w.done();
}
test('RINEX: başlık, dönem, uydu adları, faz geçerliliği ve kayma işaretleri', async () => {
  const f = file('g.bin'); fs.writeFileSync(f, raw()); rinex(await openLog(f), file('g.obs')); const L = fs.readFileSync(file('g.obs'), 'utf8').split('\n'); const H = L.slice(0, L.findIndex((q) => q.includes('END OF HEADER')) + 1); assert.ok(H.every((q) => q.length <= 80 && q.length > 60)); assert.match(H[0], /^ {5}3\.03 {11}OBSERVATION DATA {4}M: MIXED/); const h = (n) => H.filter((q) => q.slice(60).trim() === n);
  assert.deepEqual(h('SYS / # / OBS TYPES').map((q) => q[0]), ['G', 'R', 'E', 'C', 'J', 'S']); assert.match(h('SYS / # / OBS TYPES')[3], /C2I L2I D2I S2I/); assert.match(h('GLONASS SLOT / FRQ #')[0], /^ {2}1 R03 -2/); assert.match(h('TIME OF FIRST OBS')[0], /^ {2}2026 {5}6 {5}1 {5}8 {5}0 {4}0\.6000000 {5}GPS/); assert.match(h('LEAP SECONDS')[0], /^ {4}18/);
  const B = L.slice(H.length); const ep = B.filter((q) => q[0] === '>'); assert.equal(ep.length, 4); assert.equal(ep[0], '> 2026 06 01 08 00  0.6000000  0  6'); assert.match(ep[3], / 08 00  1\.2000000/); const G = B.filter((q) => q.startsWith('G05')); assert.equal(G[0].slice(3, 17).trim(), '20000000.000'); assert.equal(G[0].slice(19, 33).trim(), '105000000.456'); assert.deepEqual(G.map((q) => q[33]), ['1', ' ', '1', ' '], 'kilit kısalınca kayma'); assert.equal(G[0][34], '7'); assert.equal(G[0].slice(35, 49).trim(), '-1234.500'); assert.equal(G[0].slice(51, 65).trim(), '47.000');
  assert.equal(B.find((q) => q.startsWith('C23')).slice(19, 35).trim(), '', 'geçersiz faz boş'); assert.equal(B.filter((q) => q.startsWith('S23'))[1][33], '2', 'yarım çevrim'); assert.ok(B.some((q) => q.startsWith('J02'))); assert.ok(!B.some((q) => /^R(25|55)/.test(q)));
  const f2 = file('w.bin'); fs.writeFileSync(f2, raw({ graw: true })); rinex(await openLog(f2), file('w.obs')); const W = fs.readFileSync(file('w.obs'), 'utf8').split('\n').filter((q) => /^G0/.test(q)); assert.equal(W.length, 6); assert.equal(W[0].slice(19, 33).trim(), '110000000.000'); assert.equal(W[1].slice(19, 33).trim(), '');
  const f3 = file('y.bin'); fs.writeFileSync(f3, generate({ seconds: 4, batch: false })); assert.throws(() => rinex({ ...{}, kind: 'df', tables: new Map() }, file('y.obs')), (e) => e.code === 'no_raw');
});
