'use strict';

// Ana akış uçtan uca (gerçek Electron): xvfb-run -a node test/e2e/app.js   (playwright gerekir)
//   giriş → bağlantı ekle (4 tür) → planner penceresi → çevrimdışı → araç gelince çevrimiçi → kurma → sil; ayrıca kayıtsız sunucuda hesapsız kullanım

const assert = require('node:assert');
const http = require('http');
const { launch } = require('../../scripts/e2e');
const { createSim } = require('../sim/vehicle-sim');
const { tcpPort, waitFor } = require('../helpers');

const step = (s) => console.log(`✔ ${s}`);

async function main() {
  const x = await launch({ connect: false, offline: true });
  const m = x.main;
  try {
    const add = async (type, fill, save = 'save') => {
      await m.click('#btnNew');
      await m.click(`[data-t=${type}]`);
      for (const [k, v] of Object.entries(fill)) await m.fill(`.modal [data-k="${k}"]`, String(v));
      await m.click(save === 'open' ? '.modal .btn.primary' : '.modal .btn:not(.primary):nth-last-child(2)');
    };
    await add('serial', { name: 'Seri araç', serialPort: '' });
    assert.ok(await m.isVisible('.modal .invalid'), 'boş seri port reddedilmeli');
    await m.fill('.modal [data-k=serialPort]', 'COM7');
    await m.click('.modal .btn:not(.primary):nth-last-child(2)');
    await add('udp', { name: 'UDP araç', localPort: 14551 });
    await add('udpci', { name: 'UDPCI araç', host: '10.0.0.5', port: 14550 });
    const port = await tcpPort();
    const opened = x.window((w) => w.url().includes('planner.html'));
    await add('tcp', { name: 'TCP araç', host: '127.0.0.1', port }, 'open');
    const p = await opened;
    await p.waitForFunction(() => window.plannerReady);
    const cards = await m.locator('.conn-card .card-title').allTextContents();
    assert.deepStrictEqual(cards.sort(), ['Seri araç', 'TCP araç', 'UDP araç', 'UDPCI araç'].sort());
    step('dört bağlantı türü eklenir, eksik bilgi reddedilir, "Kaydet ve aç" ayrı pencere açar');

    await p.waitForFunction(() => document.body.dataset.link === 'offline', null, { timeout: 15000 });
    assert.match(await p.textContent('#plStatus'), /ÇEVRİMDIŞI/);
    await m.waitForFunction(() => document.querySelector('.conn-card[data-state=offline]'));
    step('bağlantı çalışmayınca pencere ve kart ÇEVRİMDIŞI gösterir');

    const sim = createSim({ tcp: port, interactive: true });
    await sim.start();
    await p.waitForFunction(() => document.body.dataset.link === 'online', null, { timeout: 15000 });
    await p.click('#plArm');
    await p.click('.modal .btn.danger, .modal .btn.primary');
    await waitFor(() => sim.state.armed, 5000, 'kurma');
    step('araç gelince kendiliğinden ÇEVRİMİÇİ olur; kurma onayla araca gider');
    sim.state.armed = false;
    await sim.stop();
    await p.waitForFunction(() => document.body.dataset.link === 'offline', null, { timeout: 15000 });
    step('araç kaybolunca yeniden ÇEVRİMDIŞI');
    assert.deepStrictEqual(x.errors, []);
  } finally { await x.close(); }

  // Sunucuda uygulama kaydı yok (404): hesapsız kullanım sunulur
  const srv = http.createServer((q, r) => { r.writeHead(404, { 'Content-Type': 'application/json' }); r.end('{"detail":"Not Found"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const y = await launch({ login: false, offline: true, api: `http://127.0.0.1:${srv.address().port}` });
  try {
    assert.ok(!(await y.login.isVisible('#local')), 'başta görünmemeli');
    await y.login.fill('#email', 'a@example.com');
    await y.login.fill('#password', 'x1234567');
    await y.login.click('button[type=submit]');
    await y.login.waitForSelector('#local:not(.hidden)', { timeout: 10000 });
    await y.login.click('#local');
    const main2 = await y.window((w) => w.url().includes('index.html'));
    await main2.waitForSelector('#btnNew');
    step('sunucu uygulamayı tanımıyorsa hesapsız devam edilebilir');
  } finally { await y.close(); srv.close(); }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
