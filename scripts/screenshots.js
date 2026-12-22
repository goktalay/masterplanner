// Tanıtım ekran görüntüleri: benzetimci + gerçek pencereler.
// Kullanım: xvfb-run -a -s "-screen 0 2000x1300x24" node scripts/screenshots.js
// Çıktı: docs/screenshots/*.png (Türkçe), docs/screenshots/en/*.png
const path = require('path');
const fs = require('fs');
const { launch } = require('./e2e');

const ROOT = path.join(__dirname, '..', 'docs', 'screenshots');
const { generate } = require('../src/lg/tools/gen-log');
const MISSION = [[-35.3612, 149.1640], [-35.3598, 149.1662], [-35.3609, 149.1689], [-35.3634, 149.1694], [-35.3648, 149.1668]];

async function run(lang, theme) {
  const out = lang === 'tr' ? ROOT : path.join(ROOT, lang);
  fs.mkdirSync(out, { recursive: true });
  const T = theme === 'dark' ? 'gece' : 'gunduz';
  const x = await launch({ lang, theme, scale: 2, name: lang === 'tr' ? 'Tarla Dronu' : 'Field drone', width: 1480, height: 900 });
  const shot = async (page, name) => {
    await page.evaluate(() => { for (const m of window.SHOT_MAPS || []) if (!m.removed) m.w.resolutionScale = 2; }); await page.waitForTimeout(page === x.planner ? 3000 : 600); await page.screenshot({ path: path.join(out, `${name}-${T}.png`) }); };
  try {
    // Harita karoları her ortamda inmeyebilir: altta ızgara kalır, uyarı gösterilmez; çekimden hemen önce tam çözünürlük (ekran kartsız makinede baştan açılırsa karolar yetişmiyor)
    await x.planner.evaluate(() => {
      const fire = GlobeMap.prototype._fire; GlobeMap.prototype._fire = function (n, e) { if (n === 'error') return; (window.SHOT_MAPS ||= new Set()).add(this); return fire.call(this, n, e); };
    });
    await x.open('su-compass', 500);
    await x.params();
    if (theme === 'dark') {
      await x.main.evaluate(async (tr) => {
        await window.api.saveConnection({ name: 'Pixhawk USB', type: 'serial', serialPort: 'COM5', baud: 115200, vehicle: 'plane' });
        await window.api.saveConnection({ name: 'Rover', type: 'udp', localPort: 14550, vehicle: 'rover' });
        await window.api.saveConnection({ name: tr ? 'Sualtı' : 'Submarine', type: 'udpci', host: '192.168.2.2', port: 14550, vehicle: 'sub' });
      }, lang === 'tr');
      await shot(x.main, '01-ana-ekran');
      const wpl = ['QGC WPL 110', '0\t1\t0\t16\t0\t0\t0\t0\t-35.3633515\t149.1652412\t584\t1', '1\t0\t3\t22\t0\t0\t0\t0\t0\t0\t40\t1', ...MISSION.map(([lat, lon], i) => `${i + 2}\t0\t3\t16\t0\t0\t0\t0\t${lat}\t${lon}\t${50 + i * 5}\t1`), '7\t0\t3\t20\t0\t0\t0\t0\t0\t0\t0\t1'].join('\n');
      const up = await x.planner.evaluate((s) => window.api.plannerCall('uploadMission', window.MISSION.fromWpl(s)), wpl);
      if (!up.ok) throw new Error(`görev yüklenemedi: ${JSON.stringify(up)}`);
      await x.planner.evaluate(() => window.api.plannerCall('takeoff', 40)); await x.planner.waitForTimeout(12000);
      await x.planner.evaluate(() => window.api.plannerCall('startMission'));
      await x.open('flight', 14000); await shot(x.planner, '03-ucus-verisi');
      await x.open('plan', 3000); await x.planner.evaluate((s) => window.FP.E.load(window.MISSION.fromWpl(s)), wpl); await x.planner.waitForTimeout(8000); await shot(x.planner, '04-ucus-plani');
      await x.open('su-compass', 2500); await shot(x.planner, '05-pusula');
      const logs = (await x.planner.evaluate(() => window.api.svc('lglocal', 'list'))).dir; const log = path.join(logs, '00000042.BIN'); fs.writeFileSync(log, generate({ seconds: 240 }));
      await x.open('lgview', 1000); const o = await x.planner.evaluate((p) => window.api.svc('lglog', 'open', p), log); if (!o.ok) throw new Error(`kayıt açılmadı: ${JSON.stringify(o)}`);
      await x.planner.waitForTimeout(2500); await shot(x.planner, '07-kayit');
      await x.open('smsim', 6000); await shot(x.planner, '08-simulator');
    } else {
      await x.main.locator('#btnNew').first().click(); await shot(x.main, '02-baglanti-ekle');
      await x.open('cf2raw', 2500); await shot(x.planner, '06-parametreler');
    }
    if (x.errors.length) { console.error(x.errors.join('\n')); process.exitCode = 1; }
  } finally { await x.close(); }
}

(async () => { for (const lang of ['tr', 'en']) for (const theme of ['dark', 'light']) await run(lang, theme); })().then(() => process.exit(), (e) => { console.error(e); process.exit(1); });
