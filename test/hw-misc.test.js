'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const C = require('../src/renderer/pages/hw0core');
const odid = require('../src/hw/odid');
const can = require('../src/services/hwcan');
const id = require('../src/services/hwodid');
const cube = require('../src/services/hwcubeid');
const { FakeCanNode } = require('./sim/ext/hw');
const { tmp, waitFor, tcpPort } = require('./helpers');

function context(send, over = {}) {
  const session = new EventEmitter(); const events = []; const store = {}; const commands = [];
  const vehicle = { sysid: 1, compid: 1, send, command: async (c, p) => { commands.push([c, p]); return over.reply || { ok: true }; }, getParams: () => [] };
  return { session, vehicle: () => vehicle, sessions: () => [], events, store, commands, emit: (e, d) => events.push([e, d]), dirs: { logs: () => tmp }, load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = v; }, ...over };
}

test('batarya: çarpan hesabı, eski ve yeni adlar, hazır ayar tanıma', () => {
  assert.ok(Math.abs(C.rescale(15, 16.7, 10.1) - 9.0719) < 1e-3); assert.equal(C.rescale(15, 0, 10.1), null); assert.equal(C.rescale('', 12, 10.1), null);
  const has = (set) => (n) => set.includes(n);
  assert.equal(C.batteryNames(1, has(['VOLT_DIVIDER'])).mult, 'VOLT_DIVIDER'); assert.equal(C.batteryNames(3, has([])).mult, 'BATT3_VOLT_MULT');
  const s = C.SENSORS[3]; assert.equal(C.sensorOf(Math.fround(s[1]), Math.fround(s[2])), 3); assert.equal(C.sensorOf(1, 1), -1); assert.equal(C.boardOf(2, 3), 0);
});
test('ESP8266: metin ve IP bayt düzeni', () => {
  assert.equal(C.wordsToText(C.textToWords('ArduPilot')), 'ArduPilot'); assert.equal(C.textToWords('Ardu')[0], 0x75647241); assert.equal(C.wordsToText(C.textToWords('0123456789abcdefXYZ')), '0123456789abcdef');
  assert.equal(C.u32ToIp(C.ipToU32('192.168.4.1')), '192.168.4.1'); assert.equal(C.ipToU32('192.168.4.256'), null); assert.equal(C.ipToU32('1.2.3'), null); assert.equal(C.toU32(C.toFloat(0x01020304)), 0x01020304);
});
test('PX4Flow görüntüsü: tam kare gelir, eksik paketli kare atılır', () => {
  const a = new C.ImageAssembler(); const hs = { size: 500, width: 25, height: 20, packets: 2, payload: 253 }; const d = (seqnr, v) => ({ seqnr, data: new Uint8Array(253).fill(v) });
  a.feed('DATA_TRANSMISSION_HANDSHAKE', hs); assert.equal(a.feed('ENCAPSULATED_DATA', d(0, 7)), null); const f = a.feed('ENCAPSULATED_DATA', d(1, 9)); assert.equal(f.data.length, 500); assert.equal(f.data[252], 7); assert.equal(f.data[253], 9);
  a.feed('DATA_TRANSMISSION_HANDSHAKE', hs); assert.equal(a.feed('ENCAPSULATED_DATA', d(1, 9)), null);
  a.feed('DATA_TRANSMISSION_HANDSHAKE', { ...hs, size: 1e9 }); assert.equal(a.feed('ENCAPSULATED_DATA', d(0, 1)), null);
});
test('askı: işlev tek çıkışta kalır', () => {
  const P = { SERVO9_FUNCTION: 7, SERVO10_FUNCTION: 8, SERVO11_FUNCTION: 0 }; const n = Object.keys(P);
  assert.deepEqual(C.assignOutput(n, (x) => P[x], 7, 11), [['SERVO9_FUNCTION', 0], ['SERVO11_FUNCTION', 7]]); assert.deepEqual(C.assignOutput(n, (x) => P[x], 7, 0), [['SERVO9_FUNCTION', 0]]); assert.deepEqual(C.assignOutput(n, (x) => P[x], 7, 9), []); assert.equal(C.outputOf(n, (x) => P[x], 8), 10);
});
test('uzaktan kimlik: seri numarası denetimi, GGA, ileti alanları', () => {
  assert.equal(odid.validSerial('1ABC9QWERTY123'), true); assert.equal(odid.validSerial('1ABC8QWERTY123'), false); assert.equal(odid.validSerial('1ABO9QWERTY123'), false);
  const g = odid.fromGga('$GPGGA,120000,3955.5300,N,03251.9800,W,4,12,0.8,900.0,M,36.0,M,,'.slice(1).split(',')); assert.ok(Math.abs(g.lat - 39.9255) < 1e-9); assert.ok(g.lng < 0); assert.equal(g.alt, 936);
  const m = Object.fromEntries(odid.messages({ idType: 1, uaType: 2, uasId: 'X1', operatorId: 'TR1' }, { lat: 40, lng: 33, alt: 5 }, 1546300860000)); assert.equal(m.OPEN_DRONE_ID_SYSTEM.operator_latitude, 400000000); assert.equal(m.OPEN_DRONE_ID_SYSTEM.timestamp, 60); assert.equal(m.OPEN_DRONE_ID_BASIC_ID.uas_id.length, 20);
});
test('uzaktan kimlik hizmeti: boş kimlikte başlamaz, dört iletiyi sırayla yollar, durum iletisini izler', async () => {
  const sent = []; const ctx = context((n, f) => sent.push([n, f])); const s = id.create(ctx); const m = s.methods;
  assert.equal(m.start().error, 'hw_id_empty'); m.save({ uasId: '1ABC9QWERTY123', rate: 5, position: 'fixed', lat: 40, lng: 33, alt: 900 });
  ctx.session.emit('message', { name: 'OPEN_DRONE_ID_ARM_STATUS', compid: 42, fields: { status: 1, error: 'no op\0\0' } }); assert.equal(m.start().ok, true);
  await waitFor(() => sent.length >= 5, 5000); assert.equal(new Set(sent.map((x) => x[0])).size, 4); assert.equal(sent[0][1].target_component, 42); assert.equal(m.config().state.arm.error, 'no op');
  assert.equal(m.emergency(true, 'Pilot Emergency Status').config.descriptionType, 1); s.dispose(); const n = sent.length; await new Promise((r) => setTimeout(r, 150)); assert.equal(sent.length, n);
});
test('CubeID: istenen konumdan parça gönderir, sağlama ve boyut doğru', async () => {
  const image = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7) & 255)); const file = path.join(tmp, 'c.bin'); fs.writeFileSync(file, image);
  const got = Buffer.alloc(1000); let start = null; let ctx = null;
  const reply = (offset) => setImmediate(() => ctx.session.emit('message', { name: 'CUBEPILOT_FIRMWARE_UPDATE_RESP', fields: { offset } }));
  ctx = context((n, f) => { if (n === 'CUBEPILOT_FIRMWARE_UPDATE_START') { start = f; reply(0); } else { const at = f.seqnr * 252; Buffer.from(f.data).copy(got, at, 0, Math.min(252, 1000 - at)); reply(Math.min(1000, at + 252)); } }, { openFile: async () => file });
  const r = await cube.create(ctx).methods.flash('file'); assert.equal(r.ok, true); assert.deepEqual(got, image); assert.equal(start.size, 1000); assert.equal(start.crc, cube.crc32(image)); assert.equal(start.target_component, 236);
  assert.equal(cube.crc32(Buffer.from('123456789')), 0xCBF43926);
  const quiet = context(() => {}, { openFile: async () => file }); await assert.rejects(cube.create(quiet, { quietMs: 200 }).methods.flash('file'), (e) => (e.code || e.message) === 'hw_cubeid');
});

function canSetup(t, over) {
  let node = null; let ctx = null;
  const frame = (f) => setImmediate(() => { const data = Buffer.alloc(8); Buffer.from(f.data).copy(data); ctx.session.emit('message', { name: 'CAN_FRAME', fields: { bus: 0, id: (f.id | 0x80000000) >>> 0, len: f.data.length, data } }); });
  ctx = context((n, f) => { if (n === 'CAN_FRAME') node.feed({ id: (f.id & 0x1FFFFFFF) >>> 0, data: Buffer.from(f.data).subarray(0, f.len), fd: false, ext: true }); }, over);
  node = new FakeCanNode({ sendFrame: frame }); const s = can.create(ctx); const tick = setInterval(() => node.tick(), 1000);
  t.after(() => { clearInterval(tick); s.dispose(); }); return { ctx, node, m: s.methods };
}
test('DroneCAN hizmeti (MAVLink iletimi): düğüm, parametre, dosya, yazılım, kayıt, tünel', async (x) => {
  const image = path.join(tmp, 'node.bin'); fs.writeFileSync(image, Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 13) & 255)));
  const { ctx, m } = canSetup(x, { openFile: async () => image });
  assert.equal((await m.start({ transport: 'mavlink', bus: 1 })).running, true); assert.deepEqual(ctx.commands[0], [32000, [1]]);
  await waitFor(() => m.nodes().nodes.some((n) => n.id === 25 && n.info), 12000); assert.equal(m.nodes().nodes[0].info.name, 'org.ardupilot.SimGPS');
  const log = m.logStart(); const p = await m.params(25); assert.ok(p.params.length >= 5);
  assert.equal((await m.setParam(25, 'GPS_TYPE', 'int', 9)).param.value, 9); assert.equal((await m.setParam(25, 'OWNER', 'string', 'abc')).ok, true); assert.equal((await m.opcode(25, 'save')).ok, true);
  assert.ok((await m.listDir(25, '/')).entries.some((e) => e.name === 'boot.cfg'));
  assert.equal((await m.update(25, 'file')).ok, true); assert.ok(ctx.events.some(([e, d]) => e === 'fw' && d.stage === 'done'));
  const port = await tcpPort(); const t = await m.tunnelStart({ id: 25, kind: 'rtcm', port }); assert.equal(t.port, port);
  const c = net.connect(port, '127.0.0.1'); await waitFor(() => m.state().tunnels[0].clients >= 1, 3000); c.destroy(); m.tunnelStop(25); assert.equal(m.state().tunnels.length, 0);
  m.watch(null); assert.ok(m.watch(null).rows.some((r) => r.name === 'uavcan.protocol.NodeStatus'));
  m.logStop(); await waitFor(() => fs.existsSync(log.path) && fs.statSync(log.path).size > 100, 3000); assert.match(fs.readFileSync(log.path, 'utf8').split('\n')[0].trim(), /^T[0-9A-F]{9}/);
  await m.stop(); assert.equal(m.state().running, false);
});
test('DroneCAN hizmeti: iletim desteklenmiyorsa açık hata, seri olmayan bağlantıda köprü reddi', async (x) => {
  const { m, ctx } = canSetup(x, { reply: { ok: false, error: 'unsupported' } });
  await assert.rejects(m.start({ transport: 'mavlink', bus: 1 }), (e) => (e.code || e.message) === 'hw_can_forward'); assert.equal(m.state().running, false);
  ctx.session.conn = { type: 'tcp' }; assert.equal((await m.bridge(1)).error, 'hw_need_serial');
});
