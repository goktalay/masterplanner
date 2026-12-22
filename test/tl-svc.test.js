'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const dgram = require('dgram');
const SCHEMA = require('../src/schema');
const mav = require('../src/mav/mavlink');
const { PlannerSession } = require('../src/sessions');
const { createSim } = require('./sim/vehicle-sim');
const { tmp, waitFor, tcpPort, udpPort } = require('./helpers');
const { sentence } = require('../src/tl/nmea');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let nr = 0;
// main.js serviceContext'in karşılığı; n araç, her biri kendi oturumunda
async function rig(n = 1, simOpts = {}) {
  const all = []; const store = {}; const dir = path.join(tmp, `tl${++nr}`); fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) {
    const port = await tcpPort(); const sim = createSim({ tcp: port, interactive: true, sysid: i + 1, home: { lat: 41 + i * 0.0002, lon: 29, alt: 100 }, ...simOpts }); await sim.start();
    const s = new PlannerSession(SCHEMA.normalize({ name: `A${i + 1}`, type: 'tcp', host: '127.0.0.1', port, recordTlog: false }), { emit: () => {}, logDir: () => dir, offlineParams: { get: () => [], set: () => {} } });
    await s.connect(); all.push({ id: `c${i + 1}`, name: `A${i + 1}`, session: s, sim });
  }
  const events = []; const made = {}; const me = all[0];
  const ctx = (name) => ({ connId: 'c1', session: me.session, vehicle: () => me.session.vehicle, onVehicle: (fn) => { if (me.session.vehicle) fn(me.session.vehicle); me.session.on('vehicle', fn); return () => me.session.off('vehicle', fn); }, emit: (e, d) => { events.push([name, e, d]); if (events.length > 5000) events.shift(); }, sessions: () => all, service: svc,
    dirs: { userData: () => dir, temp: () => dir }, load: (k, d) => (k in store ? JSON.parse(store[k]) : d), save: (k, v) => { store[k] = JSON.stringify(v); }, encrypt: (t) => `x:${Buffer.from(t).toString('hex')}`, decrypt: (t) => Buffer.from(t.slice(2), 'hex').toString(), mav, shell: {}, openFile: async () => null, saveFile: async () => null, t: (k) => k });
  function svc(name) { return (made[name] ||= require(path.join('..', 'src', 'services', name)).create(ctx(name))); }
  await waitFor(() => all.every((x) => x.session.vehicle && x.session.vehicle.ready && Number.isFinite(x.session.vehicle.telemetry.lat) && x.session.vehicle.params.size > 50 && !x.session.vehicle.paramLoading), 30000, 'araçlar');
  return { all, sim: me.sim, v: me.session.vehicle, session: me.session, events, store, dir, m: (name) => svc(name).methods, drop: (name) => { svc(name).dispose(); delete made[name]; }, async close() { for (const x of Object.values(made)) if (x.dispose) x.dispose(); for (const x of all) { x.session.close(); await x.sim.stop(); } } };
}
const get = (port, p, headers = {}, body) => new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port, path: p, headers, method: body ? 'POST' : 'GET' }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res({ code: r.statusCode, body: b })); }); q.on('error', rej); q.end(body); });

test('çıkışlar: ayna iki yönde, yazma izni, NMEA UDP, CoT, kayıt ve kendiliğinden başlama', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const o = x.m('tlout'); const r = await o.save({ kind: 'mirror', to: { type: 'tcpserver', port: 0 }, write: false }); assert.ok(r.ok); assert.ok((await o.start(r.id)).ok); const port = o.list().rows[0].bound;
    const got = []; const p = new mav.MavParser(); const c = net.connect(port, '127.0.0.1'); c.on('data', (b) => got.push(...p.push(b))); await waitFor(() => got.some((m) => m.name === 'HEARTBEAT') && got.some((m) => m.name === 'ATTITUDE'), 8000, 'aynada akış');
    const pkt = mav.encode('LED_CONTROL', { target_system: 1, target_component: 1, custom_len: 3, custom_bytes: [1, 2, 3] }, { sysid: 200, compid: 1, seq: 0, version: 2 }); c.write(pkt); await sleep(400); assert.equal(x.sim.tl.LED_CONTROL.length, 0, 'yazma kapalıyken geçmez');
    await o.save({ ...o.list().rows[0], write: true }); assert.equal(o.list().rows[0].bound, port, 'izin değişince hat kopmaz'); c.write(pkt.subarray(0, 5)); await sleep(50); c.write(pkt.subarray(5)); await waitFor(() => x.sim.tl.LED_CONTROL.length === 1, 3000, 'yazma'); c.destroy();
    const rx = []; const u = dgram.createSocket('udp4'); u.on('message', (b) => rx.push(b.toString())); await new Promise((k) => { u.bind(0, '127.0.0.1', k); });
    const n = await o.save({ kind: 'nmea', to: { type: 'udp', host: '127.0.0.1', port: u.address().port }, hz: 10, types: ['GGA'], auto: true }); await o.start(n.id); await waitFor(() => rx.some((s) => s.startsWith('$GPGGA')), 4000, 'NMEA'); assert.ok(!rx.some((s) => s.includes('RMC')));
    const k = await o.save({ kind: 'cot', to: { type: 'udp', host: '127.0.0.1', port: u.address().port }, cot: { interval: 1, callsign: 'KUS' } }); await o.start(k.id); await waitFor(() => rx.some((s) => s.includes('callsign="KUS"')), 4000, 'CoT'); rx.length = 0; await o.remove(k.id); await waitFor(() => rx.filter((s) => s.includes('<event')).length >= 2, 3000, 'biten iz');
    assert.equal((await o.save({ kind: 'mirror', to: { type: 'udp', host: 'a b', port: 1 } })).error, 'tl_bad_host'); x.drop('tlout'); const again = x.m('tlout'); const a = await again.autostart(); assert.equal(a.running, 1); assert.equal(again.list().rows.find((q) => q.on).kind, 'nmea'); u.close();
  } finally { await x.close(); }
});

test('kumanda: devralma, düğme, girdi kesilince bırakma', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const s = x.m('tlstick'); s.get('pad'); s.set({ channels: [{ axis: 'a0' }], buttons: [{ btn: 0, fn: 'servo', p1: 9, p2: 1700 }, { btn: 1, fn: 'mountMode', p1: 2 }] }); assert.equal(s.enable().error, 'tl_no_stick');
    let v = 0; let b = [true, false]; const feed = setInterval(() => s.input({ id: 'pad', axes: [v], buttons: b, values: [], hat: [0, 0] }), 40); await sleep(100); assert.ok(s.enable().ok); const O = x.sim.tl.RC_CHANNELS_OVERRIDE;
    await waitFor(() => O.length > 5, 2000, 'devralma'); assert.ok(!x.sim.calls.some((c) => c.id === 183), 'açarken basılı düğme tetiklenmez'); v = 1; await waitFor(() => O[O.length - 1].chan1_raw > 1850, 2000, 'eksen'); assert.equal(O[O.length - 1].chan2_raw, 65535);
    b = [false, true]; await sleep(120); b = [true, true]; await waitFor(() => x.sim.calls.some((c) => c.id === 183 && c.params[1] === 1700), 3000, 'servo'); await waitFor(() => x.sim.params.get('MNT1_DEFLT_MODE').value === 2, 3000, 'gimbal kipi');
    clearInterval(feed); await waitFor(() => O[O.length - 1].chan1_raw === 0, 3000, 'bırakma'); assert.equal(O[O.length - 1].chan9_raw, 65534); assert.equal(s.state().on, false); assert.ok(x.events.some((e) => e[1] === 'state' && e[2].reason === 'lost')); await sleep(400); const n = O.length; await sleep(300); assert.equal(O.length, n, 'bırakınca gönderim durur'); assert.equal(s.get('pad').saved, true); assert.equal(s.get('baska').saved, false);
  } finally { await x.close(); }
});

test('betik: cs, komut, parametre, WaitFor, sonsuz döngüyü durdurma, ana süreçten yalıtım', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const s = x.m('tlscript'); const out = () => s.state().log; const done = async () => { await waitFor(() => !s.state().running, 20000, 'betik bitişi'); return out(); };
    s.run('a', `print(cs.mode, typeof cs.lat); Script.ChangeParam('RC1_TRIM', 1444); print(Script.GetParam('RC1_TRIM'), Script.GetParam('YOK_BOYLE')); Script.ChangeMode('GUIDED'); MAV.doARM(true); print(cs.armed, cs.mode); print(typeof require, typeof process, print.constructor === Function); try { print.constructor('return 1')(); } catch (e) { print('kapali'); } try { MAV.setMode('OLMAZ'); } catch (e) { print('hata'); }`);
    let l = (await done()).filter((e) => e[0] !== 'end' && e[0] !== 'start').map((e) => e[1]); assert.deepEqual(l.slice(1), ['1444 0', 'true GUIDED', 'undefined undefined true', 'kapali', 'hata'], JSON.stringify(l)); assert.match(l[0], /number$/);
    s.run('b', `print(Script.WaitFor('merhaba dunya', 8000)); print(Script.WaitFor('gelmez', 200));`); await sleep(400); x.sim.statustext('selam merhaba dunya'); l = (await done()).filter((e) => e[0] === 'out').map((e) => e[1]); assert.deepEqual(l, ['true', 'false']);
    s.run('c', 'Script.SendRC(1, 1600, true); while (true) {}'); assert.equal(s.run('d', '1').error, 'busy'); await waitFor(() => x.sim.tl.RC_CHANNELS_OVERRIDE.some((f) => f.chan1_raw === 1600), 5000, 'SendRC'); const t0 = Date.now(); s.stop(); await done(); assert.ok(Date.now() - t0 < 3000); await waitFor(() => { const q = x.sim.tl.RC_CHANNELS_OVERRIDE; return q[q.length - 1].chan1_raw === 0; }, 2000, 'durunca bırakır');
    s.run('e', 'let a = 1;\nyok();'); l = await done(); assert.ok(l.some((e) => e[0] === 'err' && /e\.js:2/.test(e[1])), JSON.stringify(l)); s.run('f', 'let n = 0; const t = setInterval(() => { print(++n); if (n === 3) clearInterval(t); }, 10);'); l = await done(); assert.equal(l.filter((e) => e[0] === 'out').length, 3);
    s.run('g', "MAV.setWPs([{ command: 'TAKEOFF', alt: 20 }, { command: 'WAYPOINT', lat: 41.001, lng: 29.001, alt: 20 }]); const w = MAV.getWPs(); print(w.length, w[1].command, w[1].lat);"); l = await done(); assert.equal(l.find((e) => e[0] === 'out')[1], '2 16 41.001');
    assert.equal(s.save('../../kac', 'x').name, 'kac.js'); assert.ok(fs.existsSync(path.join(x.dir, 'scripts', 'kac.js'))); for (const e of s.examples().list) assert.doesNotThrow(() => new (require('vm').Script)(e.code), e.id);
  } finally { await x.close(); }
});

test('eklentiler: onaysız çalışmaz, içerik değişince onay düşer, düğme/kısayol/ileti', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const p = x.m('tlplugins'); for (const e of p.examples().list) assert.ok(p.addExample(e.id).ok); assert.equal(p.addExample('leds').error, 'tl_exists'); assert.ok(p.list().list.every((q) => !q.enabled && !q.running)); const one = (f) => p.list().list.find((q) => q.file === f);
    assert.equal(p.enable('leds.js', 'yanlis').error, 'tl_changed'); assert.ok(p.enable('leds.js', p.source('leds.js').hash).ok); await waitFor(() => one('leds.js').actions.length === 4, 5000, 'düğmeler'); p.action('leds.js', 'Red'); await waitFor(() => x.sim.tl.LED_CONTROL.length, 3000, 'LED'); assert.deepEqual([...x.sim.tl.LED_CONTROL[0].custom_bytes].slice(0, 3), [255, 0, 0]);
    p.enable('shortcuts.js', p.source('shortcuts.js').hash); await waitFor(() => one('shortcuts.js').keys.includes('alt+g'), 5000, 'kısayol'); p.key('alt+g'); await waitFor(() => x.v.mode === 'LOITER', 5000, 'kip'); p.enable('trace.js', p.source('trace.js').hash); await waitFor(() => /ATTITUDE/.test(one('trace.js').text), 6000, 'ileti akışı');
    fs.appendFileSync(path.join(x.dir, 'plugins', 'leds.js'), '\n// x'); x.drop('tlplugins'); const q = x.m('tlplugins'); q.autostart(); await sleep(500); const l = Object.fromEntries(q.list().list.map((e) => [e.file, e])); assert.equal(l['leds.js'].running, false); assert.equal(l['leds.js'].changed, true); assert.equal(l['trace.js'].running, true); q.disable('trace.js'); assert.equal(q.list().list.find((e) => e.file === 'trace.js').running, false);
  } finally { await x.close(); }
});

test('HTTP: KML/JSON, yazma koruması, WebSocket', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const h = x.m('tlhttp'); await h.set({ port: 0 }); const { port } = await h.start(); const st = JSON.parse((await get(port, '/status.json')).body); assert.ok(Math.abs(st.lat - 41) < 0.01); assert.ok((await get(port, '/network.kml')).body.includes(`http://127.0.0.1:${port}/location.kml`)); assert.ok((await get(port, '/location.kml')).body.includes('<Model>')); assert.ok((await get(port, '/block_plane_0.dae')).body.length > 40000); await sleep(1200); const ml = JSON.parse((await get(port, '/mavlink/HEARTBEAT+META_LINKQUALITY')).body); assert.deepEqual(Object.keys(ml).sort(), ['HEARTBEAT', 'META_LINKQUALITY']);
    assert.equal((await get(port, '/status.json', { host: 'evil.example' })).code, 403, 'DNS rebinding'); assert.equal((await get(port, '/guided?lat=41&lng=29&alt=5')).code, 403); await h.set({ write: true }); assert.equal((await get(port, '/guided?lat=41&lng=29&alt=5', { origin: 'http://evil.example' })).code, 403); assert.equal((await get(port, '/guided?lat=x')).code, 400); assert.equal((await get(port, '/guide', {}, '{"lat":41.0001,"lon":29,"alt":12}')).code, 409, 'yerdeki araç reddeder'); assert.ok(x.sim.calls.some((c) => c.id === 192)); assert.equal((await get(port, '/yok')).code, 404);
    const W = require('../src/tl/ws'); const s = net.connect(port, '127.0.0.1'); let b = Buffer.alloc(0); s.on('data', (d) => { b = Buffer.concat([b, d]); }); s.write(`GET /websocket/server HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`); await waitFor(() => b.includes('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=') && b.includes('"battery_voltage"'), 4000, 'ws json'); s.destroy(); assert.ok(W);
    const r = net.connect(port, '127.0.0.1'); r.on('data', () => {}); r.write(`GET /websocket/raw HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`); await sleep(200); const pk = mav.encode('LED_CONTROL', { target_system: 1, target_component: 1 }, { sysid: 200, compid: 1, seq: 0, version: 2 }); r.write(Buffer.concat([Buffer.from([0x82, 0x80 | pk.length, 0, 0, 0, 0]), pk])); await waitFor(() => x.sim.tl.LED_CONTROL.length, 3000, 'ws ham yazma'); r.destroy(); h.stop(); await assert.rejects(get(port, '/'));
  } finally { await x.close(); }
});

test('imzalama: anahtar yazılır, giden paketler imzalanır, yeniden açılışta geri gelir', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const g = x.m('tlsign'); const { id } = g.add('ev', 'gizli'); assert.equal(g.add('ev', 'a').error, 'tl_exists'); assert.ok(!JSON.stringify(x.store).includes(g.reveal(id).key), 'anahtar açık saklanmaz'); const tx = []; x.v.on('tx', (b) => tx.push(b)); assert.ok(g.use(id).ok); await waitFor(() => x.sim.tl.SETUP_SIGNING.length === 2, 3000, 'SETUP_SIGNING'); assert.deepEqual(Buffer.from(x.sim.tl.SETUP_SIGNING[0].secret_key), Buffer.from(g.reveal(id).key, 'base64'));
    tx.length = 0; x.v.send('HEARTBEAT', {}); assert.equal(tx[tx.length - 1][2] & 1, 1); assert.equal(g.remove(id).error, 'tl_key_used'); x.session.signingKey = null; x.v.setSigning(null); x.drop('tlsign'); assert.equal(x.m('tlsign').restore().active, id); assert.ok(x.v.signer); assert.ok(x.m('tlsign').disable().ok); assert.equal(x.v.signer, null);
  } finally { await x.close(); }
});

test('beni izle + hareketli üs, NMEA okuyucu ve seri geçiş', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const port = await udpPort(); const f = x.m('tlfollow'); assert.ok((await f.open({ type: 'udpserver', port })).ok); assert.equal((await f.start({ mode: 'follow', alt: 12, hz: 5 })).error, 'tl_no_fix'); const u = dgram.createSocket('udp4'); let fix = 1; const gps = setInterval(() => u.send(sentence(`GPGGA,120000,4100.0300,N,02900.0000,E,${fix},09,0.9,105.0,M,30,M,,`), port, '127.0.0.1'), 100); await waitFor(() => f.state().fix, 3000, 'GPS');
    assert.ok((await f.start({ mode: 'follow', alt: 12, hz: 5 })).ok); assert.equal(x.v.mode, 'GUIDED'); const T = x.sim.tl.SET_POSITION_TARGET_GLOBAL_INT; await waitFor(() => T.length > 2, 3000, 'hedef'); assert.equal(T[T.length - 1].alt, 12); assert.equal(T[T.length - 1].lat_int, 410005000); await x.v.setMode('LOITER'); await sleep(300); const n = T.length; await sleep(600); assert.equal(T.length, n, 'pilot kip değiştirince hedef gönderilmez'); clearInterval(gps); f.close(); fix = 0;
    const p2 = await udpPort(); const r = x.m('tlread'); await r.open({ type: 'udpserver', port: p2 }); u.send('$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n$GPGGA,1*00\r\n', p2, '127.0.0.1'); const d = await waitFor(() => { const e = x.events.filter((q) => q[0] === 'tlread' && q[2].bad === 1); return e[e.length - 1]; }, 3000, 'okuyucu'); assert.equal(d[2].pos.alt, 545.4); r.close(); u.close();
    const s = x.m('tlserial'); const sc = []; const sp = new mav.MavParser(); x.v.on('tx', (q) => { for (const m of sp.push(q)) if (m.name === 'SERIAL_CONTROL') sc.push(m.fields); }); const st = await s.start({ device: 10, baud: 38400, port: 0 }); assert.ok(st.ok); const c = net.connect(st.port, '127.0.0.1'); let b = ''; c.on('data', (q) => { b += q; }); c.write('uname\r'); await waitFor(() => b.includes('NuttX'), 4000, 'kabuk yanıtı'); s.stop(); assert.equal(sc[0].baudrate, 38400); assert.equal(sc[0].flags & 1, 0); assert.equal(sc[sc.length - 1].flags, 0, 'kapı bırakılır'); c.destroy();
  } finally { await x.close(); }
});

test('sürü: iki oturum, ofset, toplu iş ve düzen', { timeout: 60000 }, async () => {
  const x = await rig(2); try {
    const s = x.m('tlswarm'); await waitFor(() => s.state().units.filter((u) => u.pos).length === 2, 5000, 'birimler'); assert.equal(s.start('formation').error, 'tl_no_leader'); s.setLeader('c1:1'); assert.ok(s.capture().ok); const o = s.state().st.offsets['c2:2']; assert.ok(Math.abs(Math.hypot(o.x, o.y) - 22.2) < 1.5, JSON.stringify(o)); s.setOffset('c2:2', { x: 5, y: -5, z: 2 }); const a = await s.action('takeoff'); assert.equal(a.ok, false, 'motor kapalıyken kalkış reddi bildirilir');
    assert.ok((await s.action('GUIDED')).ok); assert.ok((await s.action('arm')).ok); assert.ok((await s.action('takeoff')).ok); await waitFor(() => x.all[1].session.vehicle.telemetry.altRel > 2, 10000, 'kalkış'); assert.ok(s.start('formation').ok); const T = x.all[1].sim.tl.SET_POSITION_TARGET_GLOBAL_INT; await waitFor(() => T.length > 5, 3000, 'hedefler'); assert.equal(x.sim.tl.SET_POSITION_TARGET_GLOBAL_INT.length, 0, 'lidere komut gitmez'); assert.equal(s.setLeader('c2:2').error, 'tl_running'); s.stop(); await sleep(150); const n = T.length; await sleep(400); assert.equal(T.length, n);
    assert.equal(s.start('convoy').error, 'tl_no_ground'); assert.ok(s.layoutSave('kare').ok); assert.equal(s.stepRun().error, 'tl_guided'); await x.v.setMode('GUIDED'); await waitFor(() => s.stepRun().ok, 4000, 'adım'); assert.equal(s.stepRun().error, 'tl_no_step');
  } finally { await x.close(); }
});

test('izleyici ve tanım hizmeti', { timeout: 60000 }, async () => {
  const x = await rig(); try {
    const t = x.m('tltrack'); assert.equal((await t.open()).error, 'tl_no_port'); assert.equal(t.set({ panRange: 0 }).error, 'tl_pan_range'); assert.ok(t.set({ base: 'custom', lat: 41, lon: 29.01, alt: 100 }).ok); await waitFor(() => t.state().aim, 3000, 'yön'); assert.ok(Math.abs(t.state().aim.az - 270) < 1);
    const d = x.m('tldefs'); assert.equal(d.send('COMMAND_LONG', { param1: 'abc' }).error, 'invalid'); assert.ok(d.send('LED_CONTROL', { custom_bytes: '1 2 3', custom_len: 3 }).ok); await waitFor(() => x.sim.tl.LED_CONTROL.length, 2000, 'ham ileti'); assert.ok((await d.command({ id: 512, params: [148] })).ok); assert.equal((await d.command({ id: 512, params: [148], sysid: 77 })).error, 'timeout'); d.inspectStart(); await waitFor(() => x.events.some((e) => e[1] === 'inspect' && e[2].list.some((l) => l[5] === 'ATTITUDE' && l[6] > 1)), 5000, 'Hz'); d.graph(['r1/1/30|roll|']); await waitFor(() => x.events.some((e) => e[1] === 'inspect' && e[2].points.length > 0), 4000, 'grafik örnekleri'); d.inspectStop(); assert.equal(d.coords('41 29').mgrs, '35T PF 68207 40683'); assert.equal(d.nmea('$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,').list[0].sum, '47');
  } finally { await x.close(); }
});
