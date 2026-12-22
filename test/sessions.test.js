'use strict';

// Planner oturumu: dört bağlantı türü, çevrimdışı durumu, yeniden deneme, parametre önbelleği, tlog kaydı ve oynatması

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const SCHEMA = require('../src/schema');
const { PlannerSession, logFolder } = require('../src/sessions');
const { createSim } = require('./sim/vehicle-sim');
const { tmp, waitFor, udpPort, tcpPort } = require('./helpers');

function open(conn, name = 'x') {
  const events = [];
  let cache = [];
  const dir = path.join(tmp, name);
  const s = new PlannerSession(SCHEMA.normalize({ name, ...conn }), { emit: (c, d) => events.push([c, d]), logDir: () => dir, offlineParams: { get: () => cache, set: (l) => { cache = l; } } });
  return { s, events, dir, cache: () => cache, setCache: (l) => { cache = l; } };
}

test('şema: dört tür, öntanımlılar, doğrulama ve MAVLink hattına çeviri', () => {
  assert.deepStrictEqual(SCHEMA.TYPE_IDS, ['serial', 'tcp', 'udp', 'udpci']);
  const link = (c) => SCHEMA.linkConfig(SCHEMA.normalize(c));
  assert.deepStrictEqual([link({ type: 'udp', localPort: 14551 }).type, link({ type: 'udpci', host: '1.2.3.4', port: 14550 }).type], ['udpin', 'udp']);
  assert.deepStrictEqual(SCHEMA.validate(SCHEMA.normalize({ name: 'a', type: 'tcp', host: '', port: 5760 })), ['host']);
  assert.deepStrictEqual(SCHEMA.validate(SCHEMA.normalize({ name: 'a', type: 'serial', serialPort: '' })), ['serialPort']);
  assert.deepStrictEqual(SCHEMA.validate(SCHEMA.normalize({ name: 'a', type: 'serial', serialPort: 'COM5' })), []);
});

test('bağlantı çalışmıyorsa çevrimdışı kalır, nedeni bildirir ve araç gelince kendiliğinden bağlanır', async () => {
  const port = await tcpPort();
  const x = open({ type: 'tcp', host: '127.0.0.1', port, loadParams: false, recordTlog: false }, 'off');
  const r = await x.s.connect();
  assert.strictEqual(r.ok, false);
  const st = x.s.snapshot();
  assert.strictEqual(st.status, 'offline');
  assert.ok(st.error, 'neden boş olmamalı');
  assert.strictEqual(st.retrying, true);
  assert.deepStrictEqual(await x.s.call('arm', [true]).then((q) => q.ok), false, 'çevrimdışıyken komut başarılı görünmemeli');
  const sim = createSim({ tcp: port });
  await sim.start();
  await waitFor(() => x.s.status === 'online', 12000, 'yeniden bağlanma');
  await sim.stop();
  await waitFor(() => x.s.status === 'offline', 12000, 'kopma');
  x.s.close();
});

for (const type of ['tcp', 'udp', 'udpci']) {
  test(`${type}: bağlanır, parametreleri okur ve önbelleğe yazar`, async () => {
    const port = type === 'tcp' ? await tcpPort() : await udpPort();
    const sim = createSim(type === 'tcp' ? { tcp: port } : type === 'udp' ? { udp: { host: '127.0.0.1', port } } : { udpListen: port });
    await sim.start();
    const x = open({ type, host: '127.0.0.1', port, localPort: port, recordTlog: false }, type);
    await x.s.connect();
    await waitFor(() => x.s.status === 'online', 8000, 'çevrimiçi');
    await waitFor(() => x.cache().length > 50, 30000, 'parametreler');
    assert.strictEqual(x.s.params().live, true);
    x.s.disconnect();
    assert.strictEqual(x.s.status, 'offline');
    const p = x.s.params();
    assert.ok(!p.live && p.list.length > 50, 'çevrimdışıyken önbellekten');
    x.s.close();
    await sim.stop();
  });
}

test('hiç kalp atışı gelmeyen UDP dinleme çevrimdışı olur', async () => {
  const x = open({ type: 'udp', localPort: await udpPort(), autoReconnect: false }, 'sessiz');
  await x.s.connect();
  await waitFor(() => x.s.status === 'offline', 8000, 'kalp atışı zaman aşımı');
  assert.strictEqual(x.s.error, 'no_heartbeat');
  x.s.close();
});

test('tlog kaydedilir; oynatılınca araç geri gelir ve kayda komut gönderilmez', async () => {
  const port = await tcpPort();
  const sim = createSim({ tcp: port });
  await sim.start();
  const x = open({ type: 'tcp', host: '127.0.0.1', port, loadParams: false }, 'tlog');
  await x.s.connect();
  await waitFor(() => x.s.status === 'online', 8000);
  await new Promise((r) => setTimeout(r, 2500));
  x.s.disconnect();
  await sim.stop();
  const file = await waitFor(() => { const f = fs.existsSync(x.dir) && fs.readdirSync(x.dir).find((n) => n.endsWith('.tlog')); return f && fs.statSync(path.join(x.dir, f)).size > 2000 && path.join(x.dir, f); }, 5000, 'tlog dosyası');
  const r = await x.s.startReplay(file);
  assert.ok(r.ok);
  await waitFor(() => x.s.vehicle && x.s.vehicle.linked, 5000, 'oynatma');
  assert.strictEqual((await x.s.call('arm', [true])).ok, false);
  const c = x.s.replayControl('seek', 0);
  assert.ok(c.ok && c.duration > 1);
  assert.strictEqual(fs.readdirSync(x.dir).filter((n) => n.endsWith('.tlog')).length, 1, 'oynatma yeni kayıt açmaz');
  x.s.close();
});

test('kayıt klasörü adı dosya sistemi için güvenli', () => {
  assert.strictEqual(logFolder('/r', '../a:b'), path.join('/r', '.._a_b'));
  assert.strictEqual(logFolder('/r', '..'), path.join('/r', 'vehicle'));
});
