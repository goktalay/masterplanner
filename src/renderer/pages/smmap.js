'use strict';

// Mission Planner ekranı → buradaki sayfa. Sol sütun Mission Planner'ın kendi (İngilizce) adlarıdır.
(() => {
  // [menü, ekran, kısayol, bölüm, sayfa kimlikleri (ilk bulunan açılır)]
  const M = [
    ['DATA', 'HUD, map, status', 'F2', 'flight', 'flight'], ['DATA', 'Quick', '', 'flight', 'flight'], ['DATA', 'Actions', '', 'flight', 'flight'], ['DATA', 'Gauges', '', 'flight', 'flight'], ['DATA', 'Status', '', 'flight', 'flight'], ['DATA', 'Messages', '', 'flight', 'flight'],
    ['DATA', 'PreFlight', '', 'flight', 'fdprearm', 'flight'], ['DATA', 'EKF Status', '', 'flight', 'fdekf'], ['DATA', 'Vibration', '', 'flight', 'fdekf'], ['DATA', 'Tuning graph', '', 'flight', 'fdtune'], ['DATA', 'Transponder', '', 'flight', 'fdxpdr'], ['DATA', 'Drone ID', '', 'setup', 'hw-odid'],
    ['DATA', 'Telemetry Logs', '', 'logs', 'lgfiles'], ['DATA', 'DataFlash Logs', '', 'logs', 'lgdownload'], ['DATA', 'Scripts', '', 'tools', 'tl-scripts'], ['DATA', 'Servo / Relay', '', 'flight', 'flight'], ['DATA', 'Payload Control', '', 'flight', 'flight'],
    ['PLAN', 'Flight Planner', 'F3', 'plan', 'plan'], ['PLAN', 'Survey (Grid)', '', 'plan', 'plan'], ['PLAN', 'GeoFence, Rally Points', '', 'plan', 'plan'], ['PLAN', 'Elevation Graph', '', 'plan', 'plan'],
    ['SETUP', 'Install Firmware', '', 'setup', 'smfw'], ['SETUP', 'Install Firmware Legacy', '', 'setup', 'smfw'], ['SETUP', 'Secure', '', 'setup', 'su-secure'],
    ['SETUP › Mandatory Hardware', 'Heli Setup', '', 'setup', 'su-heli'], ['SETUP › Mandatory Hardware', 'Frame Type', '', 'setup', 'su-frame'], ['SETUP › Mandatory Hardware', 'Initial Tune Parameter', '', 'setup', 'su-initparams'], ['SETUP › Mandatory Hardware', 'Accel Calibration', '', 'setup', 'su-accel'], ['SETUP › Mandatory Hardware', 'Compass', '', 'setup', 'su-compass'],
    ['SETUP › Mandatory Hardware', 'Radio Calibration', '', 'setup', 'su-radio'], ['SETUP › Mandatory Hardware', 'Servo Output', '', 'setup', 'su-servo'], ['SETUP › Mandatory Hardware', 'Serial Ports', '', 'setup', 'su-serial'], ['SETUP › Mandatory Hardware', 'ESC Calibration', '', 'setup', 'su-esc'], ['SETUP › Mandatory Hardware', 'Flight Modes', '', 'setup', 'su-modes'],
    ['SETUP › Mandatory Hardware', 'FailSafe', '', 'setup', 'su-failsafe'], ['SETUP › Mandatory Hardware', 'HW ID', '', 'setup', 'su-hwid'], ['SETUP › Mandatory Hardware', 'ADSB', '', 'setup', 'su-adsb'],
    ['SETUP › Optional Hardware', 'RTK/GPS Inject', 'Ctrl+F', 'setup', 'hw-rtk'], ['SETUP › Optional Hardware', 'CubeID Update', '', 'setup', 'hw-cubeid'], ['SETUP › Optional Hardware', 'Sik Radio', '', 'setup', 'hw-radio'], ['SETUP › Optional Hardware', 'CAN GPS Order', '', 'setup', 'su-gps'], ['SETUP › Optional Hardware', 'Battery Monitor', '', 'setup', 'hw-battery'],
    ['SETUP › Optional Hardware', 'DroneCAN/UAVCAN', '', 'setup', 'hw-can'], ['SETUP › Optional Hardware', 'Joystick', '', 'tools', 'tl-stick'], ['SETUP › Optional Hardware', 'Compass/Motor Calib', '', 'setup', 'hw-compassmot'], ['SETUP › Optional Hardware', 'Range Finder', '', 'setup', 'hw-rangefinder'], ['SETUP › Optional Hardware', 'Airspeed', '', 'setup', 'hw-airspeed'],
    ['SETUP › Optional Hardware', 'Optical Flow, PX4Flow', '', 'setup', 'hw-flow'], ['SETUP › Optional Hardware', 'OSD (MinimOSD)', '', 'setup', 'hw-osd'], ['SETUP › Optional Hardware', 'Camera Gimbal', '', 'setup', 'hw-mount'], ['SETUP › Optional Hardware', 'Antenna Tracker', '', 'setup', 'hw-tracker'], ['SETUP › Optional Hardware', 'Motor Test', '', 'setup', 'su-motor'],
    ['SETUP › Optional Hardware', 'Bluetooth Setup', '', 'setup', 'hw-bt'], ['SETUP › Optional Hardware', 'Parachute', '', 'setup', 'hw-parachute'], ['SETUP › Optional Hardware', 'ESP8266 Setup', '', 'setup', 'hw-esp'], ['SETUP › Optional Hardware', 'FFT Setup', '', 'setup', 'hw-fft'],
    ['SETUP › Advanced', 'Terminal', '', 'config', 'cf2term'], ['SETUP › Advanced', 'Script REPL', '', 'config', 'cf2lua'], ['SETUP', 'Wizard', '', 'setup', 'su-wizard'],
    ['CONFIG', 'Flight Modes', '', 'setup', 'su-modes'], ['CONFIG', 'GeoFence', '', 'config', 'cf2fence'], ['CONFIG', 'Basic Tuning', '', 'config', 'cf2basic'], ['CONFIG', 'Extended Tuning', '', 'config', 'cf2ext'], ['CONFIG', 'Heli Tuning', '', 'config', 'cf2heli'], ['CONFIG', 'Standard Params', '', 'config', 'cf2std'], ['CONFIG', 'Advanced Params', '', 'config', 'cf2std'],
    ['CONFIG', 'Onboard OSD', '', 'config', 'cf2osd'], ['CONFIG', 'MAVFtp', '', 'config', 'cf2files'], ['CONFIG', 'User Params', '', 'config', 'cf2user'], ['CONFIG', 'Full Parameter List', 'F5', 'config', 'cf2raw'], ['CONFIG', 'Full Parameter Tree', '', 'config', 'cf2raw'], ['CONFIG', 'Planner', '', 'config', 'cf2app'],
    ['SIMULATION', 'SITL', 'F4', 'sim', 'smsim'], ['SIMULATION', 'Swarm (Multi link / Single link)', '', 'sim', 'smsim'], ['SIMULATION', 'SIM_* parameters', '', 'sim', 'smfail'], ['HELP', 'Check for Updates', '', 'help', 'smabout'], ['HELP', 'Documentation', '', 'help', 'smhelp'],
    ['Ctrl+F', 'MAVLink Inspector', 'Ctrl+F', 'tools', 'tl-inspector'], ['Ctrl+F', 'MAVLink Signing', 'Ctrl+F', 'tools', 'tl-sign'], ['Ctrl+F', 'Warnings Manager', 'Ctrl+F', 'flight', 'fdwarn'], ['Ctrl+F', 'Proximity', 'Ctrl+F', 'flight', 'fdprox'], ['Ctrl+F', 'Swarm', 'Ctrl+F', 'tools', 'tl-swarm'], ['Ctrl+F', 'Follow the Leader', 'Ctrl+F', 'tools', 'tl-swarm'],
    ['Ctrl+F', 'Follow Me, Moving Base', 'Ctrl+F', 'tools', 'tl-follow'], ['Ctrl+F', 'MAVLink Mirror', 'Ctrl+F', 'tools', 'tl-outputs'], ['Ctrl+F', 'NMEA Output', 'Ctrl+G', 'tools', 'tl-outputs'], ['Ctrl+F', 'Cursor on Target (CoT/TAK)', 'Ctrl+F', 'tools', 'tl-outputs'], ['Ctrl+F', 'Message Interval', 'Ctrl+F', 'tools', 'tl-vehicle'],
    ['Ctrl+F', 'Update Bootloader', 'Ctrl+F', 'setup', 'smfw'], ['Ctrl+F', 'Embed Defaults in APJ', 'Ctrl+F', 'setup', 'smfw'], ['Ctrl+F', 'DFU Mode', 'Ctrl+F', 'setup', 'smfw'], ['Ctrl+F', 'Custom Command (COMMAND_LONG)', 'Ctrl+F', 'tools', 'tl-command'], ['Ctrl+F', 'Geo Ref Images', 'Ctrl+F', 'logs', 'lggeo'], ['DATA › DataFlash Logs', 'Review a Log', '', 'logs', 'lgview'], ['DATA › DataFlash Logs', 'Auto Analysis', '', 'logs', 'lganalysis'], ['Ctrl+F', 'Sort TLogs, Anonymise Log, Create KML', 'Ctrl+F', 'logs', 'lgtlog'], ['Ctrl+F', 'MagFit', 'Ctrl+F', 'logs', 'lgmagfit'],
    ['Ctrl+P', 'Plugins', 'Ctrl+P', 'tools', 'tl-plugins'], ['Ctrl+L', 'Spectrogram', 'Ctrl+L', 'logs', 'lgfft'], ['CONNECT', 'Link Stats', '', 'flight', 'fdlink'], ['CONNECT', 'Connection Options, multiple links', 'Ctrl+T', '', '@home'],
  ];

  Planner.page({ id: 'smmap', section: 'help', order: 2, icon: 'swap', title: 'sm.map.title', desc: 'sm.map.desc', mount(el, ctx) {
    const pages = Planner.pages; const of = (id) => pages.find((p) => p.id === id);
    const rows = [];
    for (const [menu, name, key, sec, ...ids] of M) {
      let page = ids.map(of).find(Boolean); let label; let exact = true;
      if (ids[0] === '@home') label = t('sm.map.home');
      else if (page) label = t(page.title);
      else { exact = false; page = pages.filter((p) => p.section === sec).sort((a, b) => (a.order || 0) - (b.order || 0))[0]; if (!page) continue; }
      const secName = sec ? tOpt(`sec.${sec}`, sec) : '';
      rows.push({ menu, name, key, label: exact ? label : secName, sec: exact ? secName : '', go: () => (ids[0] === '@home' ? window.api.showMain() : ctx.open(page.id)), s: `${menu} ${name} ${key} ${label || ''} ${secName}`.toLowerCase() });
    }
    const q = SmUI.input('', `type="search" spellcheck="false" placeholder="${esc(t('sm.map.find'))}"`);
    const bar = h('<div class="sm-findbar"></div>'); bar.appendChild(q);
    const table = Kit.table({ cols: [
      { title: 'Mission Planner', html: true, get: (r) => `<b>${esc(r.name)}</b><small>${esc(r.menu)}</small>` },
      { title: t('sm.help.keys'), html: true, width: '110px', get: (r) => (r.key ? `<kbd dir="ltr">${esc(r.key)}</kbd>` : '') },
      { title: t('sm.map.here'), html: true, get: (r) => `<b>${esc(r.label)}</b><small>${esc(r.sec)}</small>` },
      { title: '', width: '120px', get: (r) => Kit.btn(t('common.open'), { icon: 'arrowRight', cls: 'sm' }, r.go) },
    ], rows, empty: t('sm.map.empty') });
    const box = h('<div class="sm-mp"></div>'); box.appendChild(table);
    q.oninput = () => { const w = q.value.toLocaleLowerCase(LANG).split(/\s+/).filter(Boolean); const w2 = q.value.toLowerCase().split(/\s+/).filter(Boolean); table.setRows(rows.filter((r) => { const s = r.s; return w.every((x) => s.includes(x)) || w2.every((x) => s.includes(x)) || w.every((x) => `${r.label} ${r.sec} ${r.name}`.toLocaleLowerCase(LANG).includes(x)); })); };
    el.append(bar, box); q.focus();
  } });
})();
