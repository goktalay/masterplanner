'use strict';
const test = require('node:test');
const assert = require('node:assert');
const dc = require('../src/hw/dronecan');
const slcan = require('../src/hw/slcan');
const { packMcast, parseMcast } = require('../src/hw/canlink');
const { CanNode, imageCrc } = require('../src/hw/cannode');
const { parseAll, signature } = require('../src/hw/dsdlparse');
const fw = require('../src/hw/periphfw');
const { FakeCanNode } = require('./sim/ext/hw.js');
const { waitFor } = require('./helpers');

test('DSDL: imza hesabı (NodeStatus bilinen değer) ve alan ayrıştırma', () => {
  assert.equal(dc.types['uavcan.protocol.NodeStatus'].sig, '0f0868d0c1a7c6f1');
  assert.equal(dc.types['uavcan.protocol.GetNodeInfo'].sig, 'ee468a8121c46a9e');
  assert.equal(typeof parseAll, 'function'); assert.equal(typeof signature, 'function');
});

test('CRC-16/CCITT-FALSE ve tail baytı', () => {
  assert.equal(dc.crc16(Buffer.from('123456789')), 0x29B1);
  assert.deepEqual(dc.parseTail(dc.tail(true, false, true, 9)), { sot: true, eot: false, toggle: true, tid: 9 });
  assert.equal(dc.dlcToLen(13), 32); assert.equal(dc.lenToDlc(33), 14);
});

test('tek çerçeve: NodeStatus gidiş-dönüş', () => {
  const value = { uptime_sec: 123456, health: 1, mode: 3, sub_mode: 0, vendor_specific_status_code: 65535 };
  const frames = dc.pack({ name: 'uavcan.protocol.NodeStatus', part: 'msg', value, source: 42, priority: 20, tid: 3 });
  assert.equal(frames.length, 1); assert.equal(frames[0].data.length, 8);
  const t = new dc.Assembler().feed(frames[0]);
  assert.equal(t.name, 'uavcan.protocol.NodeStatus'); assert.equal(t.source, 42);
  assert.deepEqual({ ...t.value }, value);
});

test('çok çerçeveli aktarım: bozulan bayt CRC ile yakalanır, araya giren başka düğüm karıştırmaz', () => {
  const mk = (source) => dc.pack({ name: 'uavcan.protocol.debug.LogMessage', part: 'msg', value: { level: { value: 2 }, source: 'gps', text: `düğüm ${source} uzun bir ileti metni` }, source, priority: 24, tid: 5 });
  const a = mk(10); const b = mk(11); assert.ok(a.length > 3);
  const asm = new dc.Assembler(); const out = [];
  for (let i = 0; i < a.length; i++) for (const f of [a[i], b[i]]) { const t = asm.feed(f); if (t) out.push(t); }
  assert.deepEqual(out.map((t) => t.source), [10, 11]);
  assert.match(Buffer.from(out[0].value.text).toString('utf8'), /düğüm 10/);
  const c = mk(12); c[1].data[2] ^= 1; let bad = null; for (const f of c) bad = asm.feed(f) || bad;
  assert.ok(bad && bad.error);
  // eksik çerçeve: aktarım tamamlanmaz, sonraki sağlam aktarım çözülür
  const d = mk(13); const e = dc.pack({ name: 'uavcan.protocol.debug.LogMessage', part: 'msg', value: { level: { value: 0 }, source: 'x', text: 'yeniden gelen metin parçası' }, source: 13, priority: 24, tid: 6 });
  let ok = null; for (const f of [...d.filter((_, i) => i !== 1), ...e]) { const t = asm.feed(f); if (t && !t.error) ok = t; }
  assert.equal(ok.tid, 6);
});

test('SLCAN biçimi ve bozuk satır', () => {
  const f = { id: 0x18015519, data: Buffer.from([1, 2, 3, 0xC0]), fd: false };
  assert.equal(slcan.format(f), 'T180155194010203C0\r');
  const p = slcan.parse(slcan.format(f)); assert.equal(p.id, f.id); assert.deepEqual([...p.data], [...f.data]);
  assert.equal(slcan.parse('T1801551'), null); assert.equal(slcan.parse('z'), null);
  const got = []; const r = new slcan.LineReader((l) => got.push(l)); r.feed('T18015519'); r.feed('4010203C0\rz\rT'); assert.equal(got.length, 2);
});

test('çoklu yayın paketi', () => {
  const f = { id: 0x155, data: Buffer.from([9, 8, 7]), fd: false }; const b = packMcast(f);
  const p = parseMcast(b); assert.equal(p.id, 0x155); assert.deepEqual([...p.data], [9, 8, 7]);
  b[11] ^= 1; assert.equal(parseMcast(b), null);
});

function pair(o = {}) {
  let dev; let node;
  node = new CanNode({ sendFrame: (f) => setImmediate(() => dev.feed(f)), nodeId: 127 });
  dev = new FakeCanNode({ sendFrame: (f) => setImmediate(() => node.feed(f)), ...o });
  const t = setInterval(() => dev.tick(), 60);
  return { node, dev, done() { clearInterval(t); node.close(); } };
}

test('düğüm: kimlik dağıtımı (3 aşamalı benzersiz kimlik), bilgi, parametre, kaydet, yeniden başlat', async () => {
  const p = pair({ id: 0 });
  try {
    await waitFor(() => p.dev.id, 6000, 'kimlik'); assert.equal(p.dev.id, 125);
    const n = await waitFor(() => { const x = p.node.nodes.get(125); return x && x.info && x; }, 6000, 'bilgi');
    assert.equal(n.info.name, 'org.ardupilot.SimGPS'); assert.equal(n.info.sw, '1.4'); assert.equal(n.info.commit, 'ABCDEF12');
    const list = await p.node.getParams(125); assert.deepEqual(list.map((x) => [x.name, x.type]), [['CAN_NODE', 'int'], ['GPS_TYPE', 'int'], ['BARO_ALT_OFFSET', 'real'], ['LED_ENABLE', 'bool'], ['OWNER', 'string']]);
    assert.equal((await p.node.setParam(125, 'OWNER', 'string', 'Göktürk')).value, 'Göktürk');
    assert.equal((await p.node.setParam(125, 'GPS_TYPE', 'int', 99)).value, 25); // aygıt sınırladı
    assert.equal(await p.node.opcode(125, 'save'), true); assert.equal(p.dev.saved, 1);
    assert.equal(await p.node.restart(125), true); assert.equal(p.dev.restarts, 1);
  } finally { p.done(); }
});

test('düğüm: dosya listele/oku/yaz/sil ve yazılım güncelleme', async () => {
  const p = pair();
  try {
    await waitFor(() => p.node.nodes.get(25) && p.node.nodes.get(25).info, 6000, 'düğüm');
    assert.deepEqual((await p.node.listDir(25, '/')).map((e) => [e.name, e.dir]), [['logs', true], ['boot.cfg', false]]);
    assert.equal((await p.node.readFile(25, '/logs/log1.txt')).length, p.dev.files.get('/logs/log1.txt').length);
    const blob = Buffer.from(Array.from({ length: 700 }, (_, i) => i & 255));
    await p.node.writeFile(25, '/yeni.bin', blob); assert.deepEqual(p.dev.files.get('/yeni.bin'), blob);
    await p.node.deleteFile(25, '/yeni.bin'); await assert.rejects(p.node.readFile(25, '/yeni.bin'), { code: 'hw_can_file' });
    const image = Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 7) & 255)); const seen = [];
    const r = await p.node.updateFirmware(25, image, { onProgress: (a) => seen.push(a) });
    assert.equal(r.ok, true); assert.deepEqual(p.dev.firmware, image); assert.equal(seen.at(-1), 2048);
  } finally { p.done(); }
});

test('yanıt gelmezse zaman aşımı', async () => {
  const n = new CanNode({ sendFrame() {}, nodeId: 127 });
  try { await assert.rejects(n.request(9, 'uavcan.protocol.GetNodeInfo', {}, { timeoutMs: 10, retries: 1 }), { code: 'timeout' }); } finally { n.close(); }
});

test('yazılım arama: CubePilot adresi, ArduPilot listesi, zip', () => {
  assert.equal(fw.cubepilotUrl('com.hex.here3', 1, 0, false), 'https://firmware.cubepilot.org/UAVCAN/com.hex.here3/1.0/firmware.bin');
  assert.equal(fw.cubepilotUrl('org.ardupilot.f303', 1, 0), null); assert.equal(fw.cubepilotUrl('com.hex.../x', 1, 0), null);
  const e = (platform, format, type = 'OFFICIAL') => ({ vehicletype: 'AP_Periph', 'mav-type': 'CAN_PERIPHERAL', 'mav-firmware-version-type': type, format, platform, url: `https://x/${platform}.${format}` });
  assert.equal(fw.periphEntry({ firmware: [e('GPS', 'bin'), e('f303-GPS', 'zip'), e('f303-GPS', 'bin'), e('f303-GPS', 'bin', 'BETA')] }, 'org.ardupilot.f303-GPS').url, 'https://x/f303-GPS.bin');
  const zlib = require('zlib'); const body = Buffer.from('merhaba yazılım'); const z = zlib.deflateRawSync(body); const nm = Buffer.from('fw.bin');
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(nm.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(z.length, 20); ch.writeUInt32LE(body.length, 24); ch.writeUInt16LE(nm.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + nm.length + z.length, 16);
  assert.deepEqual(fw.firmwareImage('a.zip', Buffer.concat([lh, nm, z, ch, nm, end])), body);
  assert.equal(imageCrc(Buffer.alloc(64)), null);
});
