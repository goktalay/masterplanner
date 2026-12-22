'use strict';

// Kayıt dosyası araçları: anonimleştirme, bölme, RTCM ayıklama, DashWare, klasörleme, iz, parametre geri yükleme
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmp } = require('./helpers');
const { generate, DfWriter } = require('../src/lg/tools/gen-log');
const { openLog } = require('../src/lg/open');
const { anonymize, shift } = require('../src/lg/anon');
const LT = require('../src/lg/logtools');
const E = require('../src/lg/export');
const mav = require('../src/mav/mavlink');

const dir = fs.mkdtempSync(path.join(tmp, 'lgtools-')); const file = (n) => path.join(dir, n);
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} ≈ ${b} (±${e})`);
const T0 = Date.UTC(2026, 5, 1, 10);
function tlog(list, o = {}) { const out = []; let seq = 0; for (const [ms, name, f, src = [1, 1], extra = {}] of list) { const h = Buffer.alloc(8); h.writeBigUInt64BE(BigInt(Math.round((T0 + ms) * 1000))); out.push(h, mav.encode(name, f, { sysid: src[0], compid: src[1], seq: seq++ & 255, version: 2, ...o, ...extra })); } return Buffer.concat(out); }
const hb = (type, autopilot = 3) => ({ type, autopilot, base_mode: 81, custom_mode: 5, system_status: 4, mavlink_version: 3 });
let bin; const sample = () => { if (!bin) { bin = file('u.bin'); fs.writeFileSync(bin, generate({ seconds: 40, params: { BRD_SERIAL_NUM: 77, SIM_OPOS_LAT: 39.9255 } })); } return bin; };

test('anonimleştirme .bin: bütün konumlar aynı kayar, diğer veriler birebir kalır, kimlik silinir', async () => {
  const src = fs.readFileSync(sample()); const r = await anonymize(sample(), file('a.bin'), { lat: 1.25, lng: -0.75 }); const a = await openLog(sample()); const b = await openLog(file('a.bin')); assert.ok(fs.readFileSync(sample()).equals(src), 'özgün dosya değişmedi');
  let coords = 0; for (const T of a.list) { const U = b.tables.get(T.name); assert.equal(U.n, T.n, T.name); for (const f of T.fields) { if (f.type === 'str' || T.name === 'PARM') continue; const x = T.col(f.name); const y = U.col(f.name); const d = /^Lat$/.test(f.name) ? 1.25 : /^Lng$/.test(f.name) ? -0.75 : 0; for (let i = 0; i < T.n; i++) { if (d && x[i]) { coords++; near(y[i], x[i] + d, 2e-7, `${T.name}.${f.name}`); } else assert.ok(Object.is(x[i], y[i]), `${T.name}.${f.name}`); } } }
  assert.ok(coords > 1000 && r.moved >= coords); assert.equal(b.param('BRD_SERIAL_NUM'), 0); near(b.param('SIM_OPOS_LAT'), 41.1755, 1e-4); assert.equal(b.param('ANGLE_MAX'), a.param('ANGLE_MAX'));
  await assert.rejects(anonymize(sample(), sample(), {}), (e) => e.code === 'same_file'); assert.ok(fs.readFileSync(sample()).equals(src));
});

test('anonimleştirme: rastgele kayma 0,5–2 derece; sınır taşmaz; metin kayıt ve kart kimliği', async () => {
  for (let i = 0; i < 20; i++) { const o = file(`r${i % 2}.tlog`); fs.writeFileSync(file('bir.tlog'), tlog([[0, 'HEARTBEAT', hb(2)]])); const r = await anonymize(file('bir.tlog'), o, {}); for (const v of [r.lat, r.lng]) assert.ok(Math.abs(v) >= 0.5 && Math.abs(v) <= 2); }
  near(shift(179.5, 1, 180), -179.5, 1e-9); assert.equal(shift(89.5, 1, 90), 90);
  const w = new DfWriter(); w.def('MSG', 'QZ', 'TimeUS,Message', undefined, 's-', 'F-'); w.def('GRXH', 'QB', 'TimeUS,V', undefined, 's-', 'F-'); w.def('ORGN', 'QBLLe', 'TimeUS,Type,Lat,Lng,Alt'); w.rec('MSG', [1e6, 'CubeOrange 0031002A 3131510A 30373237']).rec('GRXH', [1e6, 9]).rec('ORGN', [2e6, 0, -33.5, 151.2, 10]); const f = file('k.bin'); fs.writeFileSync(f, w.done());
  const r = await anonymize(f, file('k2.bin'), { lat: 1, lng: 1 }); const l = await openLog(file('k2.bin')); assert.equal(l.tables.get('MSG').value(0, 'Message'), 'CubeOrange 00000000 00000000 00000000'); assert.equal((l.tables.get('GRXH') || { n: 0 }).n, 0); assert.equal(r.dropped, 1); near(l.tables.get('ORGN').col('Lat')[0], -32.5, 1e-6);
  E.text(await openLog(sample()), file('m.log')); await anonymize(file('m.log'), file('m2.log'), { lat: -1, lng: 1 }); const a = await openLog(file('m.log')); const b = await openLog(file('m2.log')); assert.equal(a.count, b.count); const g = a.tables.get('GPS').col('Lat'); const h = b.tables.get('GPS').col('Lat'); near(h[100], g[100] - 1, 1e-6); assert.equal(h[0], 0); assert.equal(b.param('BRD_SERIAL_NUM'), 0);
});

test('anonimleştirme .tlog: konum, görev, komut, kimlik; gizli ve ham veri çıkarılır; sağlamalar geçerli', async () => {
  const key = Buffer.alloc(32, 7);
  const list = [[0, 'HEARTBEAT', hb(2)], [10, 'GLOBAL_POSITION_INT', { time_boot_ms: 1, lat: 399255000, lon: 328663000, alt: 890000, relative_alt: 5, vx: 1, vy: 2, vz: 3, hdg: 0 }], [20, 'GPS_RAW_INT', { fix_type: 3, lat: 399255000, lon: 0x7fffffff, alt: 1 }], [30, 'MISSION_ITEM_INT', { seq: 1, frame: 3, command: 16, x: 399255000, y: 328663000, z: 20 }], [40, 'MISSION_ITEM_INT', { seq: 2, frame: 1, command: 16, x: 1500, y: 2500, z: 20 }], [50, 'COMMAND_LONG', { command: 179, param5: 39.9255, param6: 32.8663, param7: 890 }], [60, 'COMMAND_LONG', { command: 400, param1: 1, param5: 3 }], [70, 'AUTOPILOT_VERSION', { uid: 123456789n, flight_sw_version: 5 }], [80, 'SETUP_SIGNING', { secret_key: [...key] }, [255, 190]], [90, 'GPS_RTCM_DATA', { flags: 0, len: 3, data: [0xd3, 0, 1] }, [255, 190]], [100, 'STATUSTEXT', { severity: 6, text: 'Pixhawk 0031002A 3131510A 30373237' }], [110, 'PARAM_VALUE', { param_id: 'BRD_SERIAL_NUM', param_value: 77, param_type: 9 }], [120, 'SIMSTATE', { roll: 1, lat: 399255000, lng: 328663000 }]];
  for (const version of [2, 1]) {
    fs.writeFileSync(file('t.tlog'), tlog(version === 1 ? list.filter((q) => q[1] !== 'SETUP_SIGNING') : list, { version })); const r = await anonymize(file('t.tlog'), file('t2.tlog'), { lat: 1, lng: -1 }); const l = await openLog(file('t2.tlog')); assert.equal(l.errors, 0); const c = (t, f, i = 0) => l.tables.get(t).col(f)[i];
    assert.equal(c('GLOBAL_POSITION_INT', 'lat'), 409255000); assert.equal(c('GLOBAL_POSITION_INT', 'lon'), 318663000); assert.equal(c('GLOBAL_POSITION_INT', 'vz'), 3); assert.equal(c('GPS_RAW_INT', 'lon'), 0x7fffffff); assert.equal(c('MISSION_ITEM_INT', 'x'), 409255000); assert.equal(c('MISSION_ITEM_INT', 'x', 1), 1500, 'yerel eksen kaymaz');
    near(c('COMMAND_LONG', 'param5'), 40.9255, 1e-4); assert.equal(c('COMMAND_LONG', 'param5', 1), 3, 'kurma komutu değişmez'); assert.equal(c('AUTOPILOT_VERSION', 'uid'), 0); assert.equal(c('AUTOPILOT_VERSION', 'flight_sw_version'), 5); assert.ok(![...l.tables.keys()].some((k) => /SETUP_SIGNING|RTCM/.test(k))); assert.ok(r.dropped >= 1); assert.equal(l.tables.get('STATUSTEXT').value(0, 'text'), 'Pixhawk 00000000 00000000 00000000'); assert.equal(l.param('BRD_SERIAL_NUM'), 0); assert.equal(c('SIMSTATE', 'lng'), 318663000); assert.equal(l.utc0, T0);
  }
});

test('bölme: parçalar kendi başına açılır, toplamı özgün kayda eşittir, var olan dosyaya dokunulmaz', async () => {
  const a = await openLog(sample()); const d = file('bol'); fs.mkdirSync(d); const r = await LT.split(sample(), d, 4); assert.equal(r.files.length, 4); const sum = {}; for (const f of r.files) { const l = await openLog(f); assert.equal(l.errors, 0); assert.equal(l.tables.get('FMTU').n, a.tables.get('FMTU').n); assert.equal(l.tables.get('PIDR').field('Tar').unit, a.tables.get('PIDR').field('Tar').unit); for (const T of l.list) sum[T.name] = (sum[T.name] || 0) + T.n; }
  for (const T of a.list) if (!/^(FMT|FMTU|UNIT|MULT)$/.test(T.name)) assert.equal(sum[T.name] || 0, T.n, T.name); const z = r.files.map((f) => fs.statSync(f).size); assert.ok(Math.max(...z) / Math.min(...z) < 1.1);
  await assert.rejects(LT.split(sample(), d, 2), (e) => e.code === 'exists'); await assert.rejects(LT.split(sample(), d, 1), (e) => e.code === 'bad_range');
  const l = []; for (let i = 0; i < 200; i++) l.push([i * 100, 'HEARTBEAT', hb(2)]); fs.writeFileSync(file('b.tlog'), tlog(l)); const t = await LT.split(file('b.tlog'), d, 3); assert.ok(Buffer.concat(t.files.map((f) => fs.readFileSync(f))).equals(fs.readFileSync(file('b.tlog'))));
});

test('RTCM: iki iletinin verisi sırayla, yalnız len kadar (sondaki sıfırlar dahil)', async () => {
  fs.writeFileSync(file('g.tlog'), tlog([[0, 'HEARTBEAT', hb(2)], [1, 'GPS_INJECT_DATA', { len: 4, data: [1, 2, 3, 4, 99] }, [255, 190]], [2, 'GPS_RTCM_DATA', { flags: 1, len: 5, data: [5, 6, 7, 0, 0] }, [255, 190]]])); const r = await LT.rtcm(file('g.tlog'), file('o.dat')); assert.deepEqual([...fs.readFileSync(file('o.dat'))], [1, 2, 3, 4, 5, 6, 7, 0, 0]); assert.equal(r.count, 2);
  await assert.rejects(LT.rtcm(file('b.tlog'), file('yok.dat')), (e) => e.code === 'no_rtcm'); assert.ok(!fs.existsSync(file('yok.dat')));
});

test('DashWare: sütun yerleri ve satır sayısı', async () => {
  const a = await openLog(sample()); LT.dashware(a, file('d.csv'), { types: ['ATT', 'GPS'] }); const L = fs.readFileSync(file('d.csv'), 'utf8').trimEnd().split('\r\n'); const h = L[0].split(','); assert.equal(h[0], 'GLOBAL_TimeMS'); assert.equal(L.length, 1 + a.tables.get('ATT').n + a.tables.get('GPS').n); const rows = L.slice(1).map((s) => s.split(',')); assert.ok(rows.every((q) => q.length === h.length));
  const i = h.indexOf('GPS_Lat'); const k = h.indexOf('ATT_Roll'); const g = rows.filter((q) => q[i] !== ''); assert.equal(g.length, a.tables.get('GPS').n); assert.ok(g.every((q) => q[k] === '')); near(Number(g[100][i]), a.tables.get('GPS').col('Lat')[100], 1e-7); near(Number(g[100][0]), a.tables.get('GPS').times()[100] * 1000, 0.01); assert.throws(() => LT.dashware(a, file('d2.csv'), { types: ['YOK'] }), (e) => e.code === 'no_message');
});

test('klasörleme: tür/sysid/kart, SITL, SMALL, BAD; üzerine yazılmaz; benzer adlı dosya taşınmaz', async () => {
  const d = file('sirala'); fs.mkdirSync(d); const many = (type, sys, x = []) => tlog([...x, ...Array.from({ length: 80 }, (_, i) => [i * 1000, 'HEARTBEAT', hb(type), [sys, 1]]), [90000, 'HEARTBEAT', hb(6, 8), [255, 1]]]);
  fs.copyFileSync(sample(), path.join(d, '1.bin')); fs.writeFileSync(path.join(d, '1.kml'), 'k'); fs.writeFileSync(path.join(d, '10.txt'), 'dokunma'); fs.writeFileSync(path.join(d, 'p.tlog'), many(1, 3)); fs.writeFileSync(path.join(d, 's.tlog'), many(2, 5, [[0, 'SIMSTATE', { roll: 1 }]])); fs.writeFileSync(path.join(d, 'k.tlog'), 'x'); fs.writeFileSync(path.join(d, 'q.tlog'), Buffer.alloc(3000)); fs.writeFileSync(path.join(d, 'canli.tlog'), many(2, 9)); fs.mkdirSync(path.join(d, 'FIXED_WING/3'), { recursive: true });
  const plan = await LT.sortPlan(d, { skip: [path.join(d, 'canli.tlog')] }); const to = Object.fromEntries(plan.map((p) => [p.name, p.to])); assert.deepEqual(to, { '1.bin': path.join('QUADROTOR', '1', '77'), 'p.tlog': path.join('FIXED_WING', '3'), 's.tlog': path.join('SITL', 'QUADROTOR', '5'), 'k.tlog': 'SMALL', 'q.tlog': 'BAD' }); assert.ok(fs.existsSync(path.join(d, 'p.tlog')), 'öneri hiçbir şeyi taşımaz');
  fs.writeFileSync(path.join(d, 'FIXED_WING/3/p.tlog'), 'eski'); const r = LT.sortApply(plan); assert.equal(r.moved, 4); assert.deepEqual(r.failed, ['p.tlog']); assert.equal(fs.readFileSync(path.join(d, 'FIXED_WING/3/p.tlog'), 'utf8'), 'eski'); assert.ok(fs.existsSync(path.join(d, 'p.tlog'))); assert.ok(fs.existsSync(path.join(d, 'QUADROTOR/1/77/1.kml'))); assert.ok(fs.existsSync(path.join(d, '10.txt')));
  const p2 = await LT.sortPlan(d, { skip: [path.join(d, 'canli.tlog')] }); assert.equal(p2.find((p) => p.name === 'p.tlog').why, 'exists'); assert.ok(p2.filter((p) => path.basename(p.name) !== 'p.tlog').every((p) => p.why === 'placed' && !p.moves.length));
});

test('iz: seyreltilir, uçlar korunur', async () => { const r = await LT.trace(sample(), 50); assert.ok(r.points.length > 20 && r.points.length <= 52); near(r.points[0][1], 39.9255, 1e-3); assert.equal(r.vehicle, 'copter'); });

test('parametre geri yükleme: önce ENABLE, kimlikler sıfırlanır, aynı olan atlanır, iptal', async () => {
  const v = new Map([['A', 1], ['B', 2], ['GRP_ENABLE', 0]]); const log = []; const set = async (n, x) => { log.push([n, x]); if (n === 'BOZUK') return { ok: false, error: 'timeout' }; if (n === 'GRP_X' && !v.get('GRP_ENABLE')) return { ok: false, error: 'timeout' }; v.set(n, x); return { ok: true }; }; const list = [{ name: 'A', value: 1 }, { name: 'B', value: 3 }, { name: 'BOZUK', value: 1 }, { name: 'COMPASS_DEV_ID', value: 97539 }, { name: 'GRP_X', value: 5 }, { name: 'GRP_ENABLE', value: 1 }];
  const r = await LT.restore(list, { set, get: (n) => v.get(n) }); assert.deepEqual(log[0], ['GRP_ENABLE', 1]); assert.deepEqual(log.filter((q) => q[0] === 'COMPASS_DEV_ID'), [['COMPASS_DEV_ID', 0], ['COMPASS_DEV_ID', 97539]]); assert.equal(v.get('GRP_X'), 5); assert.deepEqual(r, { written: 4, same: 1, failed: ['BOZUK'] });
  let k = 0; const c = await LT.restore(list.map((p) => ({ ...p, value: p.value + 10 })), { set, get: (n) => v.get(n), cancelled: () => ++k > 2 }); assert.ok(c.cancelled); const e = await LT.restore([{ name: 'Z', value: 1 }], { set: async () => ({ ok: false, error: 'disconnected' }), get: () => undefined }); assert.equal(e.error, 'disconnected');
});
