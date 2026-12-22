'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const R = require('../src/hw/rtcm');
const U = require('../src/hw/ubx');
const G = require('../src/hw/gnss');
const { Injector } = require('../src/hw/inject');
const rtk = require('../src/services/hwrtk');
const { tmp, tcpPort, udpPort, waitFor } = require('./helpers');

// RTCM 10403 belgesindeki örnek 1005 iletisi
const M1005 = Buffer.from('D300133ED7D30202980EDEEF34B4BD62AC0941986F33360B98', 'hex');
function put(b, pos, len, v) { for (let i = 0; i < len; i++) { const bit = Math.floor(v / 2 ** (len - 1 - i)) % 2; if (bit) b[(pos + i) >> 3] |= 1 << (7 - ((pos + i) & 7)); } }
/** MSM4 (1074): sats → [{prn, cn0}] tek sinyal */
function msm(type, sats) {
  const kind = type % 10; const satBits = { 4: 18, 7: 36 }[kind]; const [before, cn, after] = { 4: [42, 6, 0], 7: [55, 10, 15] }[kind];
  const bits = 169 + sats.length * (1 + satBits + before + cn + after); const p = Buffer.alloc(Math.ceil(bits / 8));
  put(p, 0, 12, type); let at = 73; for (const s of sats) put(p, at + s.prn - 1, 1, 1); at += 64; put(p, at + 1, 1, 1); at += 32;
  for (let i = 0; i < sats.length; i++) put(p, at++, 1, 1); at += sats.length * (satBits + before);
  for (const s of sats) { put(p, at, cn, kind === 4 ? s.cn0 : s.cn0 * 16); at += cn; } return R.frame(p);
}

test('CRC24Q ve 1005: belge örneği', () => {
  assert.equal(R.crc24q(M1005, M1005.length - 3), 0x360B98);
  const b = R.basePosition(M1005); assert.equal(b.station, 2003);
  for (const [k, v] of [['x', 1114104.5999], ['y', -4850729.7108], ['z', 3975521.4643]]) assert.ok(Math.abs(b[k] - v) < 1e-3, k);
  const e = R.llaToEcef(b.lat, b.lng, b.alt); assert.ok(Math.hypot(e[0] - b.x, e[1] - b.y, e[2] - b.z) < 1e-3);
});
test('okuyucu: gürültü, sahte 0xD3, bozuk çerçeve sonrası toparlanma', () => {
  const r = new R.RtcmReader(); const bad = Buffer.from(M1005); bad[6] ^= 4; const out = [];
  for (const x of Buffer.concat([Buffer.from([0, 0xD3, 0x00, 0x05]), M1005, bad, M1005, M1005])) { const m = r.push(x); if (m) out.push(m.type); }
  for (let i = 0; i < 40; i++) r.push(0);
  assert.deepEqual(out, [1005, 1005, 1005]); assert.ok(r.bad >= 1);
});
test('MSM C/N0', () => {
  assert.deepEqual(R.observations(msm(1074, [{ prn: 5, cn0: 41 }, { prn: 29, cn0: 38 }])), { sys: 'G', sats: [{ sys: 'G', prn: 5, cn0: 41 }, { sys: 'G', prn: 29, cn0: 38 }] });
  assert.equal(R.observations(msm(1097, [{ prn: 11, cn0: 44.5 }])).sats[0].cn0, 44.5); assert.equal(R.observations(M1005), null);
  assert.equal(R.category(1127), 'C'); assert.equal(R.category(4072), 'base');
});
test('GPS_RTCM_DATA parçalama ↔ birleştirme (sınır boyları)', () => {
  for (const n of [1, 179, 180, 181, 360, 539, 719, 720]) {
    const d = Buffer.from(Array.from({ length: n }, (_, i) => i & 255)); const f = R.fragments(d, 37); const j = new R.Reassembler(); let out = null; for (const x of f) out = j.push(x) || out;
    assert.deepEqual(out, d, `${n}`); assert.equal(f[0].flags >> 3, 5); assert.equal(f.every((x) => x.data.length === 180), true);
  }
  assert.equal(R.fragments(Buffer.alloc(721), 0), null); assert.deepEqual(R.injectChunks(Buffer.alloc(150)).map((c) => c.len), [110, 40]);
});
test('UBX: sağlama, TMODE3, NAV-SVIN', () => {
  assert.equal(U.poll(0x0A, 0x04).toString('hex'), 'b5620a0400000e34');
  const s = U.tmodeSurvey(90, 1.5); assert.equal(s.readUInt16LE(4), 40); assert.equal(s.readUInt32LE(6 + 24), 90); assert.equal(s.readUInt32LE(6 + 28), 15000);
  const rd = new U.UbxReader(); let m = null; for (const b of Buffer.concat([Buffer.from([0xB5, 1, 0xB5]), U.tmodeFixed(39.92551234567, -32.8663, 891.237)])) m = rd.push(b) || m;
  const t = U.decode(m); assert.equal(t.mode, 2); assert.ok(Math.abs(t.lat - 39.92551234567) < 2e-9); assert.ok(Math.abs(t.lng + 32.8663) < 2e-9); assert.ok(Math.abs(t.alt - 891.237) < 1e-3);
  const p = Buffer.alloc(40); p.writeUInt32LE(61, 8); const e = R.llaToEcef(40, 33, 900); e.forEach((v, i) => p.writeInt32LE(Math.round(v * 100), 12 + i * 4)); p.writeUInt32LE(18000, 28); p[36] = 1;
  const v = U.decode({ cls: 1, id: 0x3B, payload: p }); assert.equal(v.acc, 1.8); assert.equal(v.valid, true); assert.ok(Math.abs(v.lat - 40) < 1e-6);
  const seven = U.setupMessages(false).map((x) => x.toString('hex')); const four = U.setupMessages(true).map((x) => x.toString('hex')); assert.ok(seven.includes(U.cfgMsg(0xF5, 0x4D, 1).toString('hex'))); assert.ok(four.includes(U.cfgMsg(0xF5, 0x4A, 1).toString('hex')));
});
test('SBP, NMEA, GGA, adres ve NTRIP', () => {
  const body = Buffer.from([0x0B, 0x01, 0x34, 0x12, 3, 1, 2, 3]); const crc = Buffer.alloc(2); crc.writeUInt16LE(G.crcX(body)); let s = null; const r = new G.SbpReader(); for (const b of Buffer.concat([Buffer.from([0x55]), body, crc])) s = r.push(b) || s; assert.equal(s.type, 0x010B);
  const line = G.gga({ lat: 39.9255, lng: -32.8663, alt: 890, fixType: 6, sats: 17, hdop: 0.7 }, new Date(Date.UTC(2024, 0, 2, 3, 4, 5, 60))); assert.match(line, /^\$GPGGA,030405\.06,3955\.5300,N,03251\.9780,W,4,17,0\.7,890\.00,M,0,M,0\.0,0\*[0-9A-F]{2}\r\n$/);
  const n = new G.NmeaReader(); let m = null; for (const b of Buffer.from(line)) m = n.push(b) || m; assert.equal(m.type, 'GPGGA');
  assert.deepEqual(G.parseUrl('ntrip://ali@x.com:p%40s@caster.org:2101/BAZ1'), { tls: false, host: 'caster.org', port: 2101, user: 'ali@x.com', pass: 'p@s', mount: 'BAZ1' }); assert.equal(G.parseUrl('https://h/').port, 443);
  assert.throws(() => G.ntripRequest({ host: 'h\r\nX: 1', port: 1 })); assert.match(G.ntripRequest({ host: 'h', port: 2101, mount: 'M', user: 'u', pass: 'p' }), /^GET \/M HTTP\/1\.1\r\nHost: h:2101\r\nNtrip-Version: Ntrip\/2\.0\r\n[\s\S]*Basic dTpw\r\n/);
  const c = new G.NtripReader(); const all = Buffer.from('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n4\r\ndefg\r\n0\r\n\r\n'); let out = ''; let st; for (const b of all) { const x = c.push(Buffer.from([b])); if (x.status) st = x.status; out += x.body; } assert.equal(st.code, 200); assert.equal(out, 'abcdefg');
  const icy = new G.NtripReader().push(Buffer.from('ICY 200 OK\r\n\r\nXYZ')); assert.equal(icy.status.code, 200); assert.equal(String(icy.body), 'XYZ');
  assert.equal(G.septentrio.portOf('x\r\nUSB1> '), 'USB1'); assert.equal(G.septentrio.output('USB1', 'full', ['G', 'E']), 'setRTCMv3Output,USB1,RTCM1006+RTCM1033+RTCM1230+RTCM1077+RTCM1097\n');
});
test('motor: tanınmayan akış gecikmeyle ham, tanınınca yalnız geçerli paket', () => {
  const i = new Injector({ rawAfterMs: -1 }); const out = []; i.on('packet', (p) => out.push(p)); i.feed(Buffer.from([1, 2, 3])); assert.equal(out.length, 1);
  i.feed(Buffer.concat([M1005, msm(1074, [{ prn: 3, cn0: 40 }])])); i.feed(Buffer.from([9, 9])); const s = i.summary();
  assert.equal(s.counts['RTCM 1005'], 1); assert.equal(s.live.base, true); assert.equal(s.live.G, true); assert.deepEqual(s.sats, [{ sys: 'G', prn: 3, cn0: 40 }]); assert.equal(out.at(-1).length > 3, true); assert.equal(s.base.station, 2003);
});

function service(over = {}) {
  const session = new EventEmitter(); const sent = []; const events = []; const store = {}; session.vehicle = { send: (n, f) => sent.push([n, f]) };
  const ctx = { session, vehicle: () => session.vehicle, sessions: () => [{ id: '1', name: '', session }], emit: (e, d) => events.push([e, d]), dirs: { logs: () => tmp }, load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, encrypt: (s) => `x${s}`, decrypt: (s) => s.slice(1), ...over };
  const s = rtk.create(ctx); return { s, m: s.methods, sent, events, store, session };
}
test('hizmet: NTRIP kaynak tablosu, kimlik hatası, akış → araca, GGA', async () => {
  const port = await tcpPort(); const heads = []; let extra = '';
  const srv = net.createServer((c) => { c.on('error', () => {}); let got = ''; c.on('data', (d) => { if (heads.at(-1) === c) { extra += d; return; } got += d; if (!got.includes('\r\n\r\n')) return; if (heads.at(-1) !== c) { heads.push(c); const path = got.split(' ')[1]; if (path === '/') c.end('SOURCETABLE 200 OK\r\nContent-Type: text/plain\r\n\r\nSTR;BAZ1;Ankara;RTCM 3.2;1005(1);2;GPS+GLO;NET;TUR;39.92;32.86;1;0;x;none;B;N;9600;\r\nENDSOURCETABLE\r\n'); else if (!got.includes('Basic dTpw')) c.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); else { c.write('ICY 200 OK\r\n\r\n'); c.write(M1005); } got = ''; } }); });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r)); const x = service();
  try {
    x.m.saveConfig({ source: 'ntrip', nhost: '127.0.0.1', nport: port, mount: 'BAZ1', user: 'u', pass: 'yanlis', gga: true, record: false }); assert.equal(x.m.config().config.pass, undefined); assert.equal(x.m.config().config.hasPass, true);
    const t = await x.m.sourceTable(); assert.equal(t.list[0].mount, 'BAZ1'); assert.equal(t.list[0].nmea, true); assert.equal(t.list[0].bitrate, 9600);
    await assert.rejects(x.m.start(), { code: 'hw_ntrip_auth' }); assert.equal(x.m.state().running, false);
    x.session.emit('message', { name: 'GPS_RAW_INT', fields: { fix_type: 3, lat: 399255000, lon: 328663000, alt: 890000, satellites_visible: 12, eph: 80 } });
    x.m.saveConfig({ pass: 'p' }); assert.equal((await x.m.start()).running, true); await waitFor(() => x.sent.length, 3000); assert.equal(x.sent[0][0], 'GPS_RTCM_DATA'); assert.equal(x.sent[0][1].len, M1005.length); assert.deepEqual(x.sent[0][1].data.subarray(0, 25), M1005);
    await waitFor(() => /GPGGA/.test(extra), 3000); assert.equal(x.m.saveBase('Baz').ok, true); assert.equal(x.store['hwrtk-bases'][0].name, 'Baz');
  } finally { await x.m.stop(); x.s.dispose(); srv.close(); }
});
test('hizmet: UDP dinleme 127.0.0.1, eski GPS_INJECT_DATA', async () => {
  const port = await udpPort(); const x = service(); x.m.saveConfig({ source: 'udpin', localPort: port, legacy: true, record: false });
  try { await x.m.start(); const u = dgram.createSocket('udp4'); u.send(M1005, port, '127.0.0.1'); await waitFor(() => x.sent.length, 3000); u.close(); assert.equal(x.sent[0][0], 'GPS_INJECT_DATA'); } finally { await x.m.stop(); x.s.dispose(); }
});
test('hizmet: TCP u-blox yapılandırması kayıtlı baz ile', async () => {
  const port = await tcpPort(); const got = []; const srv = net.createServer((c) => { const r = new U.UbxReader(); c.on('error', () => {}); c.on('data', (d) => { for (const b of d) { const m = r.push(b); if (m) got.push(m); } }); }); await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const x = service(); try {
    x.m.saveBase('A', { lat: 39.9, lng: 32.8, alt: 900 }); const id = x.store['hwrtk-bases'][0].id; await x.m.useBase(id); x.m.saveConfig({ source: 'tcp', host: '127.0.0.1', port, auto: true, record: false }); await x.m.start();
    const t = await waitFor(() => got.find((m) => m.cls === 6 && m.id === 0x71 && m.payload.length === 40), 4000); assert.equal(t.payload.readUInt16LE(2), 258); assert.equal(t.payload.readInt32LE(4), 399000000); assert.equal(x.m.updateBase(id, { lat: 200 }).error, 'hw_pos');
  } finally { await x.m.stop(); x.s.dispose(); srv.close(); }
});
