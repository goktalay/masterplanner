'use strict';

// Uygulamayı gerçek Electron penceresiyle açar (sahte hesap sunucusu + araç benzetimcisi). Geliştirme ve ekran görüntüsü aracı.
//   (MPL_E2E_APP=<paketlenmiş uygulama> verilirse kaynak yerine onu açar)
//   xvfb-run -a node scripts/e2e.js [--shots klasör] [--pages id,id | all] [--theme dark|light] [--lang tr] [--offline] [--wait ms]
// Modül olarak: const { launch } = require('./scripts/e2e'); const x = await launch({ offline: false }); … x.main, x.planner, x.app; await x.close();
// Her çalıştırma kendi kapılarını ve geçici klasörünü kullanır; aynı anda birkaç tanesi çalışabilir.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');
const { createMock } = require('../test/mock-server');
const { createSim } = require('../test/sim/vehicle-sim');
const { tcpPort } = require('../test/helpers');

const ROOT = path.join(__dirname, '..');

async function launch({ offline = false, theme = 'dark', lang = 'tr', sim: simOpts = {}, scale = 1, width = 1560, height = 960, login = true, connect = true, api = '', name = 'Tarla Dronu', packaged = process.env.MPL_E2E_APP || '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpl-e2e-'));
  const mock = createMock();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const port = await tcpPort();
  const sim = offline ? null : createSim({ tcp: port, interactive: true, quiet: true, ...simOpts });
  if (sim) await sim.start();
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ settings: { appTheme: theme, language: lang, logDir: path.join(dir, 'logs') } }));
  const env = { ...process.env, MPL_API: api || `http://127.0.0.1:${mock.server.address().port}`, MPL_USER_DATA: dir, XDG_CONFIG_HOME: dir };
  const app = await _electron.launch({ executablePath: packaged || path.join(ROOT, 'node_modules/electron/dist/electron'), args: [...(packaged ? [] : [ROOT]), '--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', `--force-device-scale-factor=${scale}`], env, colorScheme: theme === 'light' ? 'light' : 'dark' });
  const errors = [];
  const watch = (w) => { w.on('pageerror', (e) => errors.push(`[sayfa] ${e.stack || e.message}`)); w.on('console', (m) => { if (m.type() === 'error' && !/ERR_|Failed to load resource|GroupMarker/.test(m.text())) errors.push(`[konsol] ${m.text()}`); }); };
  app.on('window', watch);
  app.process().stderr.on('data', (d) => { const s = String(d); if (/Error|\[svc/.test(s) && !/ERROR:|dbus|gpu|libva|GL/i.test(s)) errors.push(`[ana] ${s.trim()}`); });
  const x = { app, sim, mock, dir, port, errors, main: null, planner: null, login: null };
  const until = async (test, ms = 20000) => { const t0 = Date.now(); for (;;) { for (const w of app.windows()) if (!w.isClosed() && test(w)) return w; if (Date.now() - t0 > ms) throw new Error('pencere açılmadı'); await new Promise((r) => setTimeout(r, 100)); } };
  x.window = until;
  x.close = async () => { try { await app.evaluate(({ app: a }) => a.exit(0)); } catch { /* kapandı */ } try { await app.close(); } catch { /* kapandı */ } mock.server.close(); if (sim) await sim.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  x.login = await until((w) => w.url().includes('login.html'));
  watch(x.login);
  await x.login.waitForLoadState('load');
  if (!login) return x;
  await x.login.fill('#email', 'test@example.com');
  await x.login.fill('#password', 'Test1234!');
  await x.login.click('button[type=submit]');
  x.main = await until((w) => w.url().includes('index.html'));
  await x.main.waitForSelector('#grid');
  if (!connect) return x;
  const r = await x.main.evaluate(([n, p]) => window.api.saveConnection({ name: n, type: 'tcp', host: '127.0.0.1', port: p, vehicle: 'auto' }), [name, port]);
  x.connId = r.id;
  await x.main.evaluate((id) => window.api.openConnection(id), r.id);
  x.planner = await until((w) => w.url().includes('planner.html'));
  await x.planner.waitForFunction(() => window.plannerReady, null, { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }, s) => { const w = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes('planner.html')); w.setContentSize(s.width, s.height); }, { width, height });
  if (!offline) await x.planner.waitForFunction(() => document.body.dataset.link === 'online', null, { timeout: 20000 });
  x.open = async (id, wait = 700) => { await x.planner.evaluate((p) => Planner.open(p), id); await x.planner.waitForTimeout(wait); };
  // Bütün parametreler gelene kadar bekle
  x.params = () => x.planner.waitForFunction(() => Planner.S.params.size > 50 && Planner.S.paramsLive, null, { timeout: 60000 });
  return x;
}
module.exports = { launch };

if (require.main === module) {
  (async () => {
    const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true; };
    const shots = arg('shots', null);
    const offline = !!arg('offline', false);
    const x = await launch({ offline, theme: arg('theme', 'dark'), lang: arg('lang', 'tr'), scale: Number(arg('scale', 1)) });
    if (!offline) await x.params();
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await x.main.waitForTimeout(500); await x.main.screenshot({ path: path.join(shots, 'main.png') }); }
    const all = await x.planner.evaluate(() => Planner.pages.map((p) => p.id));
    const want = arg('pages', 'all');
    for (const id of want === 'all' ? all : want.split(',')) {
      const n = x.errors.length;
      await x.open(id, Number(arg('wait', 900)));
      if (shots) await x.planner.screenshot({ path: path.join(shots, `${id}.png`) });
      const bad = await x.planner.evaluate(() => !!document.querySelector('.pg .k-note.err code'));
      console.log(`${bad || x.errors.length > n ? 'HATA ' : 'tamam'} ${id}`);
    }
    if (x.errors.length) console.log(x.errors.join('\n'));
    await x.close();
    process.exit(x.errors.length ? 1 : 0);
  })().catch((e) => { console.error(e); process.exit(1); });
}
