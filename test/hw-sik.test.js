'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const fs = require('fs');
const path = require('path');
const sik = require('../src/hw/sik');
const { parseIhex } = require('../src/hw/ihex');
const { BytePort } = require('../src/hw/port');
const { Uploader, xmodemSend, xblock, xcrc } = require('../src/hw/sikboot');
const radio = require('../src/services/hwradio');
const bt = require('../src/services/hwbt');
const { fakeSik } = require('./sim/ext/hw.js');
const { tmp, tcpPort } = require('./helpers');

const hexLine = (type, addr, data) => { const b = Buffer.from([data.length, addr >> 8, addr & 255, type, ...data]); const c = (256 - (b.reduce((s, x) => s + x, 0) & 255)) & 255; return `:${b.toString('hex').toUpperCase()}${c.toString(16).padStart(2, '0').toUpperCase()}`; };

test('ayar satırı: eski ve seçenekli biçim, ölçek', () => {
  assert.deepEqual(sik.parseSetting('S2:AIR_SPEED=64'), { reg: 'S2', name: 'AIR_SPEED', raw: 'AIR_SPEED', value: 64 });
  const a = sik.parseSetting('S2:AIR_SPEED(L)[4..1000]=125{4,64,125,250,500,1000,}');
  assert.equal(a.max, 1000); assert.deepEqual(a.options.map((o) => o.value), [4, 64, 125, 250, 500, 1000]);
  const s = sik.parseSetting('S1:SERIAL_SPEED(L)[1..460]=57{1200,57600,115200,}'); assert.deepEqual(s.options.map((o) => o.value), [1, 57, 115]);
  const m = sik.parseSetting('S6:MAVLINK(N)[0..2]=1{RawData,Mavlink,LowLatency,}'); assert.equal(m.options[2].value, 2);
  assert.equal(sik.parseSetting('S9:RESERVED=0'), null); assert.equal(sik.parseSetting('OK'), null);
  assert.equal(sik.parseSetting('[1] S3:NETID=25').value, 25);
});
test('öntanımlı aralıklar kart ailesine göre', () => {
  assert.equal(sik.defaults('NETID', { board: 0x4E }).max, 499); assert.equal(sik.defaults('NETID', { board: 0x83 }).max, 65535); assert.equal(sik.defaults('NETID', { board: 0x83, version: 'SiK 3 ASYNC on RFD900x' }).max, 255);
  assert.equal(sik.defaults('MIN_FREQ', { freq: 0x43 }).min, 414000); assert.equal(sik.defaults('TXPOWER', { board: 0x43 }).max, 30);
  assert.equal(sik.describe({ reg: 'S5', name: 'ECC', value: 1 }, null, {}).flag, true);
});
test('RSSI satırı, dosya gidiş-dönüş, anahtar uzunluğu', () => {
  const r = sik.parseRssi('L/R RSSI: 12/3  L/R noise: 17/9 pkts: 5  txe=0 rxe=1 stx=0 srx=0 ecc=2/0 temp=61 dco=0');
  assert.deepEqual([r.rssi, r.remRssi, r.noise, r.remNoise, r.pkts, r.rxe, r.ecc, r.temp], [12, 3, 17, 9, 5, 1, 2, 61]);
  const f = sik.toFile([{ name: 'NETID', value: 30 }, { name: 'AIR_SPEED', value: 64 }], 'AB12'); assert.deepEqual(sik.fromFile(`; not\n${f}`), { AESKEY: 'AB12', AIR_SPEED: 64, NETID: 30 });
  assert.equal(sik.keyLength({ value: 1, options: [{ value: 1, label: '128b' }] }), 32); assert.equal(sik.keyLength({ value: 0 }), 0);
  assert.deepEqual(sik.check({ NETID: 1, MIN_FREQ: 5, MAX_FREQ: 4 }), ['freq']);
});
test('Intel HEX: birleştirme, bank, sağlama', () => {
  const h = parseIhex([hexLine(0, 0x400, [1, 2]), hexLine(0, 0x402, [3]), hexLine(4, 0, [0, 1]), hexLine(0, 0, [9]), hexLine(1, 0, [])].join('\n'));
  assert.equal(h.banked, true); assert.deepEqual(h.blocks.map((b) => [b.addr, [...b.data]]), [[0x400, [1, 2, 3]], [0x10000, [9]]]);
  assert.throws(() => parseIhex(':0100000001FF'), { code: 'hw_fw_file' });
});
function ports(o) { let p; const f = fakeSik({ ...o, write: (b) => setImmediate(() => p.push(b)) }); p = new BytePort({ baud: 57600, write: async (b) => f.feed(b), close: async () => {}, setBaud: async () => {} }); return { p, f }; }

test('önyükleyici: sil, yaz, doğrula; bozuk flash yakalanır', async () => {
  const { p, f } = ports(); f.mode = 'boot';
  const data = Array.from({ length: 300 }, (_, i) => (i * 3) & 255); const lines = []; for (let i = 0; i < 300; i += 16) lines.push(hexLine(0, 0x400 + i, data.slice(i, i + 16)));
  const up = new Uploader(p); up.eraseWait = 1; const steps = new Set();
  const dev = await up.upload(parseIhex(lines.join('\n')), (s) => steps.add(s)); assert.equal(dev.id, 0x4E); assert.deepEqual([...steps], ['erase', 'write', 'verify']);
  assert.deepEqual(data.map((_, i) => f.flash.get(0x400 + i)), data);
  f.mode = 'boot'; const set = f.flash.set.bind(f.flash); f.flash.set = (k, v) => set(k, k === 0x410 ? v ^ 1 : v);
  await assert.rejects(up.upload(parseIhex(lines.join('\n'))), { code: 'hw_verify' }); f.stop();
});
test('XMODEM-CRC: tekrar isteyen alıcı', async () => {
  assert.equal(xcrc(Buffer.from('123456789')), 0x31C3); assert.equal(xblock(Buffer.from([1]), 1)[131 - 1], 0x26);
  const got = []; let n = 0; let p;
  p = new BytePort({ write: async (b) => { if (b[0] === 4) { setImmediate(() => p.push(Buffer.from([6]))); return; } n++; if (n === 2) { setImmediate(() => p.push(Buffer.from([0x15]))); return; } got.push(b.subarray(3, 131)); setImmediate(() => p.push(Buffer.from([6]))); }, close: async () => {} });
  await xmodemSend(p, Buffer.alloc(300, 7)); assert.equal(got.length, 3); assert.deepEqual([...got[2].subarray(43, 46)], [7, 0x26, 0x26]);
});

function ctxFor(events, over = {}) { return { sessions: () => [], emit: (e, d) => events.push([e, d]), dirs: { logs: () => tmp }, load: (_k, d) => d, save() {}, ...over }; }
async function serve(o) {
  const port = await tcpPort(); let f; const srv = net.createServer((s) => { f = fakeSik({ ...o, write: (b) => { if (!s.destroyed) s.write(b); } }); s.on('data', (d) => f.feed(d)); s.on('error', () => {}); s.on('close', () => f.stop()); });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r)); return { path: `tcp://127.0.0.1:${port}`, get f() { return f; }, close: () => srv.close() };
}
test('hizmet: yükle, yalnız değişeni yaz (uzak önce), RSSI, sıfırla, yazılım yükle', async () => {
  const s = await serve(); const ev = []; const hex = path.join(tmp, 'r.ihx'); fs.writeFileSync(hex, [hexLine(0, 0x400, Array(64).fill(0xA5)), hexLine(1, 0, [])].join('\n'));
  const svc = radio.create(ctxFor(ev, { openFile: async () => hex })).methods;
  try {
    assert.equal((await svc.open({ path: s.path, baud: 57600 })).open, true);
    const r = await svc.load(); assert.equal(r.local.settings.length, 16); assert.equal(r.remote.version, 'SiK 2.0 on HM-TRP'); assert.equal(r.local.freq, 433);
    assert.equal(r.local.settings.find((x) => x.name === 'MIN_FREQ').max, 460000);
    assert.deepEqual(await svc.save({ local: [{ name: 'MIN_FREQ', reg: 'S8', value: 435000 }] }), { ok: false, error: 'hw_freq' });
    const w = await svc.save({ local: [{ name: 'NETID', reg: 'S3', value: 77 }], remote: [{ name: 'NETID', reg: 'S3', value: 77 }] }); assert.equal(w.ok, true, JSON.stringify(w));
    assert.equal(s.f.local.get('S3').value, 77); assert.equal(s.f.remote.get('S3').value, 77); assert.deepEqual(s.f.saved, { AT: 1, RT: 1 });
    assert.ok(s.f.sent.indexOf('RTS3=77') < s.f.sent.indexOf('ATS3=77')); assert.ok(!s.f.sent.some((c) => /S1=/.test(c)));
    assert.equal((await svc.rssiStart()).ok, true); await new Promise((q) => setTimeout(q, 700)); assert.ok(ev.some(([e, d]) => e === 'rssi' && d.rssi >= 200)); await svc.stopStream();
    assert.equal((await svc.reset(true)).ok, true); assert.equal(s.f.local.get('S3').value, 25);
    const fl = await svc.flash({ source: 'file' }); assert.equal(fl.ok, true); assert.equal(s.f.flash.size, 64);
  } finally { await svc.close(); s.close(); }
});
test('hizmet: uzak telsiz yoksa yalnız yerel gelir; planner portu tutuyorsa açılmaz', async () => {
  const s = await serve({ remote: false }); const svc = radio.create(ctxFor([], { sessions: () => [{ id: 'a', name: 'İHA', session: { wanted: true, conn: { type: 'serial', serialPort: 'COM5' } } }] })).methods;
  try {
    await assert.rejects(svc.open({ path: 'com5' }), { code: 'hw_port_planner' }); assert.equal(svc.portUse('COM5').used[0].name, 'İHA');
    await svc.open({ path: s.path }); const r = await svc.load(); assert.equal(r.remote, null); assert.ok(r.local);
  } finally { await svc.close(); s.close(); }
});
test('yazılım adresleri', () => {
  assert.equal(radio.firmwareUrl(0x4E, false), 'https://firmware.ardupilot.org/SiK/stable/radio~hm_trp.ihx'); assert.match(radio.firmwareUrl(0x83), /RFDSiK%20V2\.60%20rfd900x\.bin$/); assert.equal(radio.firmwareUrl(0x50), null);
});
test('Bluetooth: doğru hızda bulur, iki aileye de komut gönderir', async () => {
  const port = await tcpPort(); let n = 0; const got = [];
  const srv = net.createServer((s) => { s.on('error', () => {}); s.on('data', (d) => { const x = d.toString(); got.push(x); if (x === 'AT' && ++n >= 3) s.write('OK'); }); }); await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const svc = bt.create(ctxFor([]), { gap: 5, guard: 30 }).methods;
  try {
    assert.deepEqual(await svc.apply({ path: 'x', name: 'a b', pin: '12', baud: 57600 }), { ok: false, error: 'hw_bt_input' });
    const r = await svc.apply({ path: `tcp://127.0.0.1:${port}`, name: 'KUS', pin: '1234', baud: 57600 }); assert.deepEqual(r, { ok: true, baud: 9600 });
    const all = got.join('|'); for (const c of ['AT+NAME=KUS', 'AT+NAMEKUS', 'AT+BAUD7', 'AT+PIN1234', 'AT+RESET']) assert.ok(all.includes(c), c);
  } finally { srv.close(); }
});
