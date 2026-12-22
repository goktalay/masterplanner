'use strict';

// Yardım: kısayollar ve belgeler, Mission Planner → Master Planner sayfa eşlemesi, sürüm + tanılama. Mission Planner: GCSViews/Help.cs, Updater, ChangeLog.
(() => {
  const AP = 'https://ardupilot.org';
  // Belge sayfalarının adları ArduPilot sitesindeki (İngilizce) başlıklardır
  const DOCS = [
    ['sec.setup', 'crosshair', [['Loading Firmware', '/planner/docs/common-loading-firmware-onto-pixhawk.html'], ['Autopilot Hardware Options', '/copter/docs/common-autopilots.html'], ['Accelerometer Calibration', '/copter/docs/common-accelerometer-calibration.html'], ['Compass Calibration', '/copter/docs/common-compass-calibration-in-mission-planner.html'], ['Radio Control Calibration', '/copter/docs/common-radio-control-calibration.html'], ['Connect ESCs and Motors', '/copter/docs/connect-escs-and-motors.html'], ['Pre-Arm Safety Checks', '/copter/docs/common-prearm-safety-checks.html']]],
    ['sec.flight', 'gauge', [['Copter Flight Modes', '/copter/docs/flight-modes.html'], ['Plane Flight Modes', '/plane/docs/flight-modes.html'], ['Rover Control Modes', '/rover/docs/rover-control-modes.html'], ['Copter Failsafes', '/copter/docs/failsafe-landing-page.html'], ['Plane Advanced Failsafe', '/plane/docs/advanced-failsafe-configuration.html'], ['Simple and Super Simple Modes', '/copter/docs/simpleandsuper-simple-modes.html']]],
    ['sec.plan', 'route', [['Planning a Mission with Waypoints and Events', '/copter/docs/common-planning-a-mission-with-waypoints-and-events.html'], ['Mission Commands', '/copter/docs/common-mavlink-mission-command-messages-mav_cmd.html'], ['Geofencing', '/copter/docs/common-geofencing-landing-page.html'], ['Rally Points', '/copter/docs/common-rally-points.html']]],
    ['sec.config', 'gear', [['Copter Parameter List', '/copter/docs/parameters.html'], ['Plane Parameter List', '/plane/docs/parameters.html'], ['Rover Parameter List', '/rover/docs/parameters.html'], ['Copter Tuning Process', '/copter/docs/tuning-process-instructions.html'], ['Copter AutoTune', '/copter/docs/autotune.html'], ['QuadPlane Support', '/plane/docs/quadplane-support.html'], ['Lua Scripts', '/copter/docs/common-lua-scripts.html']]],
    ['sec.logs', 'chart', [['Logs', '/copter/docs/common-logs.html'], ['Diagnosing Problems Using Logs', '/copter/docs/common-diagnosing-problems-using-logs.html'], ['Measuring Vibration', '/copter/docs/common-measuring-vibration.html']]],
    ['sec.sim', 'monitor', [['Mission Planner Simulation', '/planner/docs/mission-planner-simulation.html'], ['SITL Simulator', '/dev/docs/sitl-simulator-software-in-the-loop.html'], ['Using SITL', '/dev/docs/using-sitl-for-ardupilot-testing.html']]],
    ['sm.help.sites', 'globe', [['ArduPilot', '/'], ['Copter', '/copter/'], ['Plane', '/plane/'], ['Rover', '/rover/'], ['Sub', '/sub/'], ['Antenna Tracker', '/antennatracker/'], ['Developer Guide', '/dev/'], ['ArduPilot Forum', 'https://discuss.ardupilot.org/'], ['MAVLink', 'https://mavlink.io/en/'], ['Firmware Server', 'https://firmware.ardupilot.org/'], ['PX4 User Guide', 'https://docs.px4.io/']]],
  ];
  const KEYS = [['Ctrl + 1 … 8', 'sm.key.sections'], ['Ctrl + K', 'sm.key.search'], ['F5', 'sm.key.params'], ['Enter', 'sm.key.enter'], ['Esc', 'sm.key.esc']];
  const MOUSE = [['sm.mouse.right', 'sm.key.popout'], ['sm.mouse.wheel', 'sm.key.zoom'], ['sm.mouse.drag', 'sm.key.pan'], ['sm.mouse.shift', 'sm.key.area'], ['sm.mouse.dbl', 'sm.key.reset']];

  Planner.page({ id: 'smhelp', section: 'help', order: 1, icon: 'info', title: 'sm.help.title', desc: 'sm.help.desc', mount(el) {
    const search = SmUI.input('', `type="search" spellcheck="false" placeholder="${esc(t('sm.help.find'))}"`);
    const bar = h('<div class="sm-findbar"></div>'); bar.appendChild(search);
    const grid = h('<div class="sm-hgrid"></div>');
    const keys = Kit.card({ title: t('sm.help.keys'), icon: 'terminal' });
    keys.body.appendChild(h(`<div class="sm-keys">${KEYS.map(([k, d]) => `<div><span>${esc(t(d))}</span><kbd dir="ltr">${esc(k)}</kbd></div>`).join('')}</div>`));
    const mouse = Kit.card({ title: t('sm.help.mouse'), icon: 'cursor' });
    mouse.body.appendChild(h(`<div class="sm-keys">${MOUSE.map(([k, d]) => `<div><span>${esc(t(d))}</span><kbd>${esc(t(k))}</kbd></div>`).join('')}</div>`));
    grid.append(keys, mouse);
    const links = [];
    for (const [title, ic, list] of DOCS) {
      const c = Kit.card({ title: t(title), icon: ic }); const box = h('<div class="sm-links"></div>');
      for (const [name, u] of list) { const url = u.startsWith('http') ? u : AP + u; const b = h(`<button type="button" title="${esc(url)}"><span>${esc(name)}</span>${icon('open')}</button>`); b.onclick = () => window.api.openUrl(url); box.appendChild(b); links.push({ b, c, s: `${name} ${t(title)}`.toLowerCase() }); }
      c.body.appendChild(box); grid.appendChild(c);
    }
    search.oninput = () => {
      const w = search.value.toLowerCase().split(/\s+/).filter(Boolean); const seen = new Set();
      for (const l of links) { const ok = w.every((x) => l.s.includes(x)); l.b.classList.toggle('hidden', !ok); if (ok) seen.add(l.c); }
      for (const l of links) l.c.classList.toggle('hidden', !seen.has(l.c));
      keys.classList.toggle('hidden', !!w.length); mouse.classList.toggle('hidden', !!w.length);
    };
    el.append(bar, grid);
  } });

  // --- Sürüm, lisanslar, tanılama ---
  const OSS = [['ArduPilot Mission Planner', 'GPL-3.0', 'https://github.com/ArduPilot/MissionPlanner'], ['ArduPilot', 'GPL-3.0', 'https://github.com/ArduPilot/ardupilot'], ['MAVLink', 'LGPL-3.0 / MIT', 'https://github.com/mavlink/mavlink'], ['CesiumJS', 'Apache-2.0', 'https://github.com/CesiumGS/cesium'], ['Electron', 'MIT', 'https://github.com/electron/electron'], ['Node SerialPort', 'MIT', 'https://github.com/serialport/node-serialport'], ['ssh2', 'MIT', 'https://github.com/mscdex/ssh2'], ['@napi-rs/keyring', 'MIT', 'https://github.com/Brooooooklyn/keyring-node']];

  Planner.page({ id: 'smabout', section: 'help', order: 3, icon: 'monitor', title: 'sm.about.title', desc: 'sm.about.desc', async mount(el, ctx) {
    const about = await window.api.about();
    const ver = Kit.card({ title: 'Master Planner', icon: 'download' });
    const res = h('<span class="sm-dim" style="margin:0"></span>');
    const row = h('<div class="k-row"></div>');
    row.append(Kit.btn(t('about.checkUpdate'), { icon: 'refresh', cls: 'primary' }, async () => {
      res.textContent = t('about.checking');
      const r = await window.api.checkUpdate();
      res.textContent = !r.ok ? t('about.checkFailed', { msg: r.message || r.code }) : r.newer ? `${t('update.available', { version: r.latest })} — ${t('update.hint')}` : t('about.upToDate');
    }), res);
    ver.body.append(h(`<dl class="sm-kv"><dt>${esc(t('sm.fw.version'))}</dt><dd>${esc(about.version)}</dd><dt>Electron</dt><dd>${esc(about.electron)}</dd><dt>Chromium</dt><dd>${esc(about.chrome)}</dd></dl>`), row);

    const diag = Kit.card({ title: t('sm.diag'), icon: 'copy', note: t('sm.diagNote') });
    const pre = h('<pre class="sm-diag"></pre>');
    const build = async () => {
      const i = await ctx.svc('smhelp').info(); const v = i.vehicle;
      // Araç iletilerinden yalnız sürüm/kart satırları; konum ve seri numarası içermez
      const texts = [...new Set((ctx.texts || []).map((x) => x.text).filter((x) => /^(ArduCopter|ArduPlane|Ardu|Rover|Blimp|Antenna|ChibiOS|PX4|Frame:|PreArm)/i.test(x)))].slice(-15);
      return [`Master Planner ${about.version} (Electron ${about.electron}, Chromium ${about.chrome})`, `OS: ${i.os}`, `CPU: ${i.cpu} × ${i.cores} · ${i.memory} GB`, `Language: ${i.lang}`,
        `Link: ${i.link}${i.baud ? ` ${i.baud}` : ''} · ${i.status}${i.error ? ` (${i.error})` : ''}`,
        ...(v ? [`Vehicle: ${v.firmware || '?'} ${v.type || '?'} ${v.version || '?'} · SYSID ${v.sysid ?? '?'}`, `Parameters: ${v.params.received} / ${v.params.total}`, `MAVLink: rx ${v.stats.rxMsgs} · lost ${v.stats.lost} · ${Math.round(v.stats.msgRate)} msg/s`] : ['Vehicle: —']),
        ...(texts.length ? ['', ...texts] : [])].join('\n');
    };
    const paint = async () => { pre.textContent = await build(); };
    const acts = h('<div class="k-row"></div>');
    acts.append(Kit.btn(t('sm.diagCopy'), { icon: 'copy', cls: 'primary' }, async () => { await paint(); window.api.copyText(pre.textContent); toast(t('pl.done'), { type: 'ok' }); }), Kit.btn(t('common.save'), { icon: 'file' }, async () => { await paint(); await Kit.saveText('master-planner-report.txt', pre.textContent, ['txt']); }), Kit.btn(t('sm.logDir'), { icon: 'folder' }, () => window.api.openLogDir()));
    diag.body.append(pre, acts);
    await paint();

    const oss = Kit.card({ title: t('about.licenses'), icon: 'file', note: t('about.gpl') });
    oss.body.append(Kit.table({ cols: [{ title: t('sm.component'), get: (x) => x[0] }, { title: t('sm.license'), get: (x) => x[1] }, { title: '', get: (x) => { const b = Kit.btn('', { icon: 'open', cls: 'sm', title: x[2] }, () => window.api.openUrl(x[2])); return b; }, width: '50px' }], rows: OSS }), h('<div class="k-row sm-foot"></div>'));
    oss.body.lastChild.append(Kit.btn(t('about.chromium'), { icon: 'file' }, () => window.api.openLicenses()));
    const g = h('<div class="sm-cols"></div>'); const a = h('<div></div>'); const b = h('<div></div>'); a.append(ver, oss); b.append(diag); g.append(a, b); el.appendChild(g);
  } });
})();
