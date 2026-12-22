'use strict';

// Aygıtlar: MinimOSD akışları, paraşüt, kamera askısı, anten izleyici, titreşim/FFT ve diğer çevre birimleri
// (Mission Planner: ConfigHWOSD, ConfigHWParachute, ConfigMount, ConfigAntennaTracker, ConfigFFT)
(() => {
  const { G, when, stats, done, row, fields, field, select, input } = HwUi;
  const S = (title, ic, params, extra = {}) => ({ title, icon: ic, params, ...extra });
  const pick = (ctx, re) => ctx.paramNames().filter((n) => re.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const outputs = (ctx) => pick(ctx, /^(SERVO|RC)\d+_FUNCTION$/).map((n) => Number(/\d+/.exec(n)[0])).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  /** Bir servo işlevini çıkışa bağlayan seçim + o çıkışın sınırları */
  function outputCard(ctx, { title, icon: ic, fn, extra = [], after }) {
    const c = Kit.card({ title, icon: ic }); const lim = h('<div></div>');
    const show = () => {
      const ch = HwCore.outputOf(ctx.paramNames(), ctx.param, fn);
      sel.value = String(ch); lim.innerHTML = '';
      if (ch) for (const s of ['MIN', 'MAX', 'TRIM', 'REVERSED', 'REV']) for (const p of [`SERVO${ch}_`, `RC${ch}_`]) if (ctx.hasParam(`${p}FUNCTION`) && ctx.hasParam(p + s)) lim.appendChild(Kit.paramField(ctx, p + s, { compact: true }));
      online();
    };
    const sel = select([[0, t('hw.off')], ...outputs(ctx).map((n) => [n, t('hw.output', { n })])], 0, async (v) => {
      for (const [n, x] of HwCore.assignOutput(ctx.paramNames(), ctx.param, fn, Number(v))) { const r = await ctx.setParam(n, x); if (!done(r, null)) break; }
      if (after) await after(Number(v)); show(); toast(t('pl.done'), { type: 'ok' });
    }, 'data-online');
    const online = () => c.querySelectorAll('[data-online]').forEach((x) => { x.disabled = !ctx.online; });
    c.body.append(field(t('hw.outputSel'), sel), lim); for (const n of extra) if (ctx.hasParam(n)) c.body.appendChild(Kit.paramField(ctx, n, { compact: true }));
    ctx.on('online', online); show(); return c;
  }
  const rebuild = (el, ctx, fn) => { const host = h('<div></div>'); el.appendChild(host); const refresh = Kit.needOnline(ctx, el); const go = () => { host.innerHTML = ''; fn(host); refresh(); }; ctx.on('paramlist', go); go(); };

  // ---- MinimOSD / telemetri OSD ----
  const STREAMS = ['EXT_STAT', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'POSITION', 'RAW_CTRL', 'RAW_SENS', 'RC_CHAN'];
  Planner.page({
    id: 'hw-osd', section: 'setup', order: 220, icon: 'monitor', title: 'hw.osd', desc: 'hw.osdD', group: G, when: when(/^(SR|MAV)\d_EXTRA1$/),
    mount(el, ctx) {
      rebuild(el, ctx, (host) => {
        const ports = [...new Set(pick(ctx, /^(SR|MAV)\d+_EXTRA1$/).map((n) => n.replace('_EXTRA1', '')))];
        if (!ports.length) { host.appendChild(Kit.note(t('pl.noParams'), { icon: 'alert' })); return; }
        const g = h('<div class="k-form cols"></div>'); host.appendChild(g);
        for (const p of ports) {
          const names = STREAMS.map((s) => `${p}_${s}`).filter((n) => ctx.hasParam(n));
          const c = Kit.card({ title: t('hw.osd.port', { n: p.replace(/\D/g, '') }), icon: 'monitor', actions: [Kit.btn(t('hw.osd.enable'), { icon: 'check', cls: 'sm', online: true }, async () => { for (const n of names) if (ctx.param(n) !== 2) { const r = await ctx.setParam(n, 2); if (!done(r, null)) return; } toast(t('pl.done'), { type: 'ok' }); })] });
          for (const n of names) c.body.appendChild(Kit.paramField(ctx, n, { compact: true })); g.appendChild(c);
        }
      });
    },
  });

  // ---- Paraşüt ----
  Planner.page({
    id: 'hw-parachute', section: 'setup', order: 222, icon: 'alert', title: 'hw.chute', desc: 'hw.chuteD', group: G, when: when(/^CHUTE_/),
    mount(el, ctx) {
      rebuild(el, ctx, (host) => {
        const g = h('<div class="k-grid hw-wide"></div>'); host.appendChild(g);
        const c = Kit.card({ title: t('hw.chute'), icon: 'alert' });
        for (const n of ['CHUTE_ENABLED', 'CHUTE_TYPE', 'CHUTE_ALT_MIN', 'CHUTE_CRT_SINK', 'CHUTE_DELAY_MS', 'CHUTE_OPTIONS']) if (ctx.hasParam(n)) c.body.appendChild(Kit.paramField(ctx, n));
        const o = outputCard(ctx, { title: t('hw.servoOut'), icon: 'swap', fn: HwCore.PARACHUTE, extra: ['CHUTE_SERVO_OFF', 'CHUTE_SERVO_ON'] });
        const x = Kit.card({ title: t('hw.test'), icon: 'power', note: t('hw.chute.testD') });
        const send = (v) => async () => { if (v === 2 && !(await confirmBox(t('hw.chute.release'), esc(t('hw.chute.q')), { okText: t('hw.chute.release'), danger: true }))) return; done(await ctx.command(208, [v])); };
        x.body.appendChild(row(Kit.btn(t('hw.chute.release'), { icon: 'power', cls: 'danger', online: true }, send(2)), Kit.btn(t('hw.enable'), { icon: 'check', online: true }, send(1)), Kit.btn(t('hw.disable'), { icon: 'x', online: true }, send(0))));
        g.append(c, o, x);
      });
    },
  });

  // ---- Kamera askısı ----
  Planner.page({
    id: 'hw-mount', section: 'setup', order: 224, icon: 'camera', title: 'hw.mount', desc: 'hw.mountD', group: G, when: when(/^MNT/),
    mount(el, ctx) {
      rebuild(el, ctx, (host) => {
        const units = [['MNT_', 1], ['MNT1_', 1], ['MNT2_', 2]].filter(([p]) => ctx.paramNames().some((n) => n.startsWith(p) && /_TYPE$|_MODE$/.test(n)));
        const mountUnit = (box, p, no) => {
          const g = h('<div class="k-grid hw-wide"></div>'); box.appendChild(g);
          const mode = async () => { for (const n of [`${p}MODE`, `${p}DEFLT_MODE`]) if (ctx.hasParam(n) && ctx.param(n) !== 3) await ctx.setParam(n, 3); }; // çıkış atanınca RC hedefleme (MP davranışı)
          const F = HwCore.MOUNT_FN[no]; const m = Kit.card({ title: t('hw.mount'), icon: 'camera' });
          for (const n of [`${p}TYPE`, `${p}DEFLT_MODE`, `${p}MODE`, `${p}RC_RATE`, `${p}JSTICK_SPD`, `${p}DEFLT_TILT`, `${p}LEAD_RLL`, `${p}LEAD_PTCH`, `${p}DEVID`, `${p}OPTIONS`, `${p}SYSID_DFLT`]) if (ctx.hasParam(n)) m.body.appendChild(Kit.paramField(ctx, n));
          g.append(m,
            outputCard(ctx, { title: t('hw.tilt'), icon: 'altitude', fn: F.pitch, after: mode, extra: [`${p}PITCH_MIN`, `${p}PITCH_MAX`, `${p}ANGMIN_TIL`, `${p}ANGMAX_TIL`, `${p}RC_IN_TILT`, `${p}STAB_TILT`] }),
            outputCard(ctx, { title: t('hw.roll'), icon: 'refresh', fn: F.roll, after: mode, extra: [`${p}ROLL_MIN`, `${p}ROLL_MAX`, `${p}ANGMIN_ROL`, `${p}ANGMAX_ROL`, `${p}RC_IN_ROLL`, `${p}STAB_ROLL`] }),
            outputCard(ctx, { title: t('hw.pan'), icon: 'swap', fn: F.yaw, after: mode, extra: [`${p}YAW_MIN`, `${p}YAW_MAX`, `${p}ANGMIN_PAN`, `${p}ANGMAX_PAN`, `${p}RC_IN_PAN`, `${p}STAB_PAN`] }));
          const pos = Kit.card({ title: t('hw.positions'), icon: 'crosshair' }); for (const k of ['NEUTRAL', 'RETRACT']) for (const a of 'XYZ') if (ctx.hasParam(`${p}${k}_${a}`)) pos.body.appendChild(Kit.paramField(ctx, `${p}${k}_${a}`, { compact: true })); if (pos.body.children.length) g.appendChild(pos);
          const test = Kit.card({ title: t('hw.test'), icon: 'move' }); const v = { pitch: 0, roll: 0, yaw: 0 };
          let sent = 0; const push = () => { sent = 0; ctx.command(205, [v.pitch, v.roll, v.yaw, 0, 0, 0, 2]).then((r) => { if (!r.ok) done(r); }); };
          for (const [k, label, lim] of [['pitch', t('hw.tilt'), 90], ['roll', t('hw.roll'), 90], ['yaw', t('hw.pan'), 180]]) { const r = h(`<label class="hw-slide"><span>${esc(label)}</span><input type="range" min="${-lim}" max="${lim}" value="0" data-online><output>0°</output></label>`); r.querySelector('input').oninput = (e) => { v[k] = Number(e.target.value); r.querySelector('output').textContent = `${v[k]}°`; clearTimeout(sent); sent = setTimeout(push, 150); }; test.body.appendChild(r); }
          ctx.cleanup(() => clearTimeout(sent));
          g.appendChild(test);
        };
        if (units.length > 1) { const tb = HwUi.tabs(units.map(([p, no]) => ({ id: p, label: t('hw.nth', { name: t('hw.mount'), n: no }), mount: (b) => mountUnit(b, p, no) }))); host.appendChild(tb); tb.start(); } else if (units.length) mountUnit(host, ...units[0]); else host.appendChild(Kit.note(t('pl.noParams'), { icon: 'alert' }));
        const cam = pick(ctx, /^CAM\d?_(TYPE|TRIGG_TYPE|DURATION|SERVO_ON|SERVO_OFF|TRIGG_DIST|RELAY_ON|FEEDBACK_PIN|FEEDBACK_POL|INTRVAL_MIN|MAX_ROLL)$/);
        if (cam.length) {
          const g2 = h('<div class="k-grid hw-wide hw-gap"></div>'); const c = Kit.card({ title: t('hw.camera'), icon: 'camera' }); for (const n of cam) c.body.appendChild(Kit.paramField(ctx, n, { compact: true }));
          c.querySelector('.k-acts').appendChild(Kit.btn(t('hw.shoot'), { icon: 'camera', cls: 'sm', online: true }, async () => done(await ctx.command(203, [0, 0, 0, 0, 1]))));
          g2.append(c, outputCard(ctx, { title: t('hw.shutter'), icon: 'camera', fn: HwCore.SHUTTER })); host.appendChild(g2);
        }
      });
    },
  });

  // ---- Anten izleyici ----
  Planner.page({
    id: 'hw-tracker', section: 'setup', order: 226, icon: 'signal', title: 'hw.track', desc: 'hw.trackD', group: G, when: (_v, st) => [...st.params.keys()].some((n) => /^YAW2SRV_P$|^PITCH2SRV_P$|^SERVO_YAW_TYPE$/.test(n)),
    mount(el, ctx) {
      const c = Kit.card({ title: t('hw.test'), icon: 'move', note: t('hw.track.testD') }); const outs = {};
      for (const [n, label] of [[1, t('hw.track.yaw')], [2, t('hw.track.pitch')]]) {
        const lo = ctx.param(`SERVO${n}_MIN`) ?? ctx.param(`RC${n}_MIN`) ?? 1000; const hi = ctx.param(`SERVO${n}_MAX`) ?? ctx.param(`RC${n}_MAX`) ?? 2000;
        const r = h(`<label class="hw-slide"><span>${esc(label)}</span><input type="range" min="${Math.min(lo, 1000)}" max="${Math.max(hi, 2000)}" value="${ctx.param(`SERVO${n}_TRIM`) ?? ctx.param(`RC${n}_TRIM`) ?? 1500}" data-online><output>—</output></label>`);
        r.querySelector('input').onchange = async (e) => { const x = await ctx.command(183, [n, Number(e.target.value)]); if (!x.ok) done(x); }; outs[n] = r.querySelector('output'); c.body.appendChild(r);
      }
      ctx.onMessage('SERVO_OUTPUT_RAW', ({ fields: f }) => { outs[1].textContent = `${f.servo1_raw} µs`; outs[2].textContent = `${f.servo2_raw} µs`; });
      el.appendChild(c); const p = h('<div></div>'); el.appendChild(p);
      const ax = (n) => ['MIN', 'MAX', 'TRIM', 'REVERSED', 'REV'].flatMap((s) => [`SERVO${n}_${s}`, `RC${n}_${s}`]);
      Kit.paramForm(ctx, p, [
        S(t('hw.track.yaw'), 'swap', ['SERVO_YAW_TYPE', ...ax(1), 'YAW_RANGE', 'YAW_SLEW_TIME', 'YAW2SRV_P', 'YAW2SRV_I', 'YAW2SRV_D', 'YAW2SRV_IMAX'].map((name) => ({ name, compact: true }))),
        S(t('hw.track.pitch'), 'altitude', ['SERVO_PITCH_TYPE', 'SERVO_PTCH_TYPE', ...ax(2), 'PITCH_RANGE', 'PITCH_MIN', 'PITCH_MAX', 'PITCH_SLEW_TIME', 'PITCH2SRV_P', 'PITCH2SRV_I', 'PITCH2SRV_D', 'PITCH2SRV_IMAX'].map((name) => ({ name, compact: true }))),
        S(t('hw.general'), 'gear', ['AHRS_ORIENTATION', 'ALT_SOURCE', 'MAV_UPDATE_RATE', 'STARTUP_DELAY', 'PROXY_MODE', 'DISTANCE_MIN', 'START_LATITUDE', 'START_LONGITUDE', 'INITIAL_MODE', 'SCAN_SPEED_YAW', 'SCAN_SPEED_PIT'])]);
    },
  });

  // ---- FFT / çentik süzgeci parametreleri ----
  Planner.page({
    id: 'hw-fft', section: 'setup', order: 228, icon: 'signal', title: 'hw.fft', desc: 'hw.fftD', group: G, when: when(/^INS_HNTCH_|^FFT_|^INS_LOG_BAT_/),
    mount(el, ctx) {
      const RAW = 19; // LOG_BITMASK: IMU_RAW (1<<19)
      const logCard = () => {
        const box = h('<div></div>'); const has = ctx.hasParam('INS_LOG_BAT_MASK'); if (!has) return box;
        const on = () => (ctx.param('INS_LOG_BAT_MASK') || 0) > 0;
        const b = Kit.btn('', { icon: 'record', online: true }, async () => { done(await ctx.setParam('INS_LOG_BAT_MASK', on() ? 0 : 1)); paint(); });
        const n = Kit.note(t('hw.fft.rawNote'), { icon: 'info' });
        const paint = () => { b.querySelector('span').textContent = t(on() ? 'hw.fft.off' : 'hw.fft.on'); n.classList.toggle('hidden', !(Math.floor((ctx.param('LOG_BITMASK') || 0) / 2 ** RAW) % 2)); };
        ctx.onParam(['INS_LOG_BAT_MASK', 'LOG_BITMASK'], paint); b.querySelector('span') || b.appendChild(h('<span></span>')); paint(); box.append(row(b), n); return box;
      };
      Kit.paramForm(ctx, el, () => [
        S(t('hw.fft.log'), 'record', ['INS_LOG_BAT_CNT', 'INS_LOG_BAT_MASK', 'INS_LOG_BAT_OPT', 'INS_LOG_BAT_LGIN', 'INS_LOG_BAT_LGCT'], ctx.hasParam('INS_LOG_BAT_MASK') ? { el: logCard } : {}),
        S(t('hw.fft.n1'), 'signal', pick(ctx, /^INS_HNTCH_/)), S(t('hw.fft.n2'), 'signal', pick(ctx, /^INS_HNTC2_/)), S(t('hw.fft.live'), 'chart', pick(ctx, /^FFT_/)), S(t('hw.fft.static'), 'layers', [...pick(ctx, /^INS_NOTCH_/), 'INS_GYRO_FILTER', 'INS_ACCEL_FILTER'])]);
    },
  });

  // ---- Diğer aygıtlar ----
  const cmd = (ctx, label, ic, id, p, opt = {}) => Kit.btn(label, { icon: ic, cls: opt.cls || '', online: true }, async () => { if (opt.ask && !(await confirmBox(label, esc(opt.ask), { okText: label, danger: true }))) return; done(await ctx.command(id, typeof p === 'function' ? p() : p)); });
  const DEV = [
    ['servo', 'swap', 'hw.d.servo', /^SERVO\d+_FUNCTION$/, (ctx) => { const o = outputs(ctx); let ch = o[0] || 1; const v = input(1500, null, 'type="number" min="500" max="2500" step="10" data-online'); return fields(field(t('hw.outputSel'), select(o.map((n) => [n, t('hw.output', { n })]), ch, (x) => { ch = Number(x); }, 'data-online')), field('PWM (µs)', v), field('\u00a0', cmd(ctx, t('hw.send'), 'arrowRight', 183, () => [ch, Math.min(2500, Math.max(500, Number(v.value) || 1500))], { ask: t('hw.d.moveQ') }))); }],
    ['relay', 'power', 'hw.d.relay', /^RELAY/, (ctx) => { let n = 0; return fields(field(t('hw.d.relay'), select([0, 1, 2, 3, 4, 5].map((x) => [x, x + 1]), 0, (x) => { n = Number(x); }, 'data-online')), field('\u00a0', row(cmd(ctx, t('hw.on'), 'power', 181, () => [n, 1], { ask: t('hw.d.moveQ') }), cmd(ctx, t('hw.off'), 'x', 181, () => [n, 0])))); }],
    ['gripper', 'crosshair', 'hw.d.gripper', /^GRIP_/, (ctx) => row(cmd(ctx, t('hw.d.grab'), 'check', 211, [1, 1]), cmd(ctx, t('hw.d.release'), 'arrowRight', 211, [1, 0], { ask: t('hw.d.releaseQ') }))],
    ['winch', 'download', 'hw.d.winch', /^WINCH_/, (ctx) => { const len = input(1, null, 'type="number" step="0.1" data-online'); const spd = input(0.5, null, 'type="number" step="0.1" min="0" data-online'); const st = stats([['line_length', t('hw.d.line'), 'm'], ['tension', t('hw.d.tension'), 'kg'], ['voltage', t('hw.voltage'), 'V']]); ctx.onMessage('WINCH_STATUS', ({ fields: f }) => { for (const k of ['line_length', 'tension', 'voltage']) st.set(k, Kit.num(f[k], 1)); }); const b = h('<div></div>'); b.append(st, fields(field(t('hw.d.length'), len), field(t('hw.d.rate'), spd)), row(cmd(ctx, t('hw.d.move'), 'arrowRight', 42600, () => [1, 1, Number(len.value) || 0, Number(spd.value) || 0], { ask: t('hw.d.moveQ') }), cmd(ctx, t('hw.d.relax'), 'x', 42600, [1, 0, 0, 0]), cmd(ctx, t('hw.stop'), 'stop', 42600, [1, 2, 0, 0]))); return b; }],
    ['sprayer', 'cloud', 'hw.d.spray', /^SPRAY_/, (ctx) => row(cmd(ctx, t('hw.start'), 'play', 216, [1], { ask: t('hw.d.moveQ') }), cmd(ctx, t('hw.stop'), 'stop', 216, [0]))],
    ['ice', 'bolt', 'hw.d.ice', /^ICE_/, (ctx) => row(cmd(ctx, t('hw.d.engStart'), 'play', 223, [1, 0, 0], { ask: t('hw.d.engQ'), cls: 'danger' }), cmd(ctx, t('hw.d.engStop'), 'stop', 223, [0, 0, 0]))],
    ['gen', 'bolt', 'hw.d.gen', /^GEN_/, (ctx) => { const K = [['generator_speed', t('hw.d.rpm'), 'rpm'], ['bus_voltage', t('hw.voltage'), 'V'], ['load_current', t('hw.current'), 'A'], ['generator_temperature', t('hw.temp'), '°C']]; const st = stats(K); ctx.onMessage('GENERATOR_STATUS', ({ fields: f }) => K.forEach(([k]) => st.set(k, Kit.num(f[k], 0)))); const b = h('<div></div>'); b.append(st, row(...[[0, 'hw.stop', 'stop'], [1, 'hw.d.idle', 'pause'], [2, 'hw.start', 'play']].map(([v, k, ic]) => cmd(ctx, t(k), ic, 218, [85, v], { ask: v ? t('hw.d.engQ') : '' })))); return b; }],
    ['efi', 'gauge', 'hw.d.efi', /^EFI_/, (ctx) => { const K = [['rpm', t('hw.d.rpm'), 'rpm'], ['engine_load', t('hw.d.load'), '%'], ['fuel_flow', t('hw.d.fuel'), 'cm³/min'], ['cylinder_head_temperature', t('hw.d.cht'), '°C'], ['exhaust_gas_temperature', t('hw.d.egt'), '°C']]; const st = stats(K); ctx.onMessage('EFI_STATUS', ({ fields: f }) => K.forEach(([k]) => st.set(k, Kit.num(f[k], 0)))); return st; }],
    ['rpm', 'refresh', 'hw.d.rpmSensor', /^RPM/, (ctx) => { const st = stats([['rpm1', 'RPM 1', ''], ['rpm2', 'RPM 2', '']]); ctx.onMessage('RPM', ({ fields: f }) => { st.set('rpm1', Kit.num(f.rpm1, 0)); st.set('rpm2', Kit.num(f.rpm2, 0)); }); return st; }],
    ['ntf', 'sun', 'hw.d.notify', /^NTF_/, null],
    ['btn', 'checkSquare', 'hw.d.button', /^BTN_/, null],
  ];
  Planner.page({
    id: 'hw-devices', section: 'setup', order: 230, icon: 'grid', title: 'hw.devices', desc: 'hw.devicesD', group: G, when: when(...DEV.map((d) => d[3])),
    mount(el, ctx) {
      rebuild(el, ctx, (host) => {
        const list = DEV.filter((d) => ctx.paramNames().some((n) => d[3].test(n)));
        if (!list.length) { host.appendChild(Kit.note(t('pl.noParams'), { icon: 'alert' })); return; }
        const tb = HwUi.tabs(list.map(([id, ic, title, re, control]) => ({ id, label: t(title), mount(b) {
          if (control) { const c = Kit.card({ title: t(title), icon: ic }); c.body.appendChild(control(ctx)); b.appendChild(c); }
          const names = id === 'servo' ? [] : pick(ctx, re); b.querySelectorAll('[data-online]').forEach((x) => { x.disabled = !ctx.online; }); if (!names.length) return; const p = h('<div class="k-form cols"></div>'); b.appendChild(p);
          const groups = names.length > 24 ? names.reduce((m, n) => { const k = n.replace(/_.*/, ''); (m[k] = m[k] || []).push(n); return m; }, {}) : { [t('hw.params')]: names };
          for (const [k, ns] of Object.entries(groups)) { const c = Kit.card({ title: k, icon: 'gear' }); for (const n of ns) c.body.appendChild(Kit.paramField(ctx, n, { compact: names.length > 12 })); p.appendChild(c); }
        } })), { key: 'hw.dev' });
        host.appendChild(tb); tb.start(ctx.arg);
      });
    },
  });
})();
