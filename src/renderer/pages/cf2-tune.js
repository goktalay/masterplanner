'use strict';

// Ayarlama sayfaları: temel ayar (ConfigSimplePids / ConfigArduplane / ConfigArdurover), gelişmiş ayar (ConfigArducopter ve QuadPlane),
// helikopter (ConfigTradHeli4), otomatik ayar, geofence (ConfigAC_Fence)
(() => {
  const U = CF2UI; const C = CF2;
  const TUNE = 'cf2.g.tune';

  // ---- Temel ayar ----
  function sliderCard(ctx, item, name) {
    const info = ctx.paramInfo(name) || {};
    const lim = (item.limits && item.limits[name]) || [item.min, item.max];
    const inv = (item.invert || []).includes(name);
    const card = Kit.card({ title: t(`cf2.s.${item.id}`), icon: { feel: 'gauge', rate: 'crosshair', hover: 'altitude', climb: 'up' }[item.id] });
    const el = h(`<div class="cf2-simple"><div class="cf2-ends"><span>${esc(t(`cf2.s.${item.id}Lo`))}</span><span>${esc(t(`cf2.s.${item.id}Hi`))}</span></div>
      <input type="range" data-online><div class="cf2-simple-v"><input class="input" type="text" inputmode="decimal" spellcheck="false" data-online><small></small></div><div class="cf2-chips"></div></div>`);
    const r = el.querySelector('[type=range]'); const n = el.querySelector('[type=text]'); const chips = el.querySelector('.cf2-chips');
    const show = () => {
      const v = ctx.param(name); if (v === undefined) return;
      const lo = Math.min(lim[0], v); const hi = Math.max(lim[1], v); // aralık, şimdiki değeri kapsayacak kadar genişler
      r.min = lo; r.max = hi; r.step = info.increment || (hi - lo) / 100; r.value = v; if (document.activeElement !== n) n.value = Kit.round(v);
      el.querySelector('small').textContent = info.units || '';
      chips.innerHTML = C.simpleWrites(item, name, v, ctx.hasParam).map(([p]) => `<code>${esc(p)} <b>${esc(Kit.round(ctx.param(p)))}</b></code>`).join('');
    };
    r.dir = inv ? 'rtl' : 'ltr';
    r.oninput = () => { n.value = Kit.round(Number(r.value)); };
    const write = async (v) => {
      if (v === null || !Number.isFinite(v)) { show(); return; }
      el.classList.add('busy');
      for (const [p, x] of C.simpleWrites(item, name, v, ctx.hasParam)) { const res = await ctx.setParam(p, x); if (!res.ok) { toast(t('pl.writeFailed', { name: p }), { type: 'err', sub: Planner.err(res) }); break; } }
      el.classList.remove('busy'); show();
    };
    r.onchange = () => write(Number(r.value));
    n.onchange = () => write(C.evalExpr(n.value));
    n.onkeydown = (e) => { if (e.key === 'Enter') n.blur(); };
    ctx.onParam(/./, (p) => { if (p.name === name || chips.textContent.includes(p.name)) show(); });
    card.body.appendChild(el); show();
    return card;
  }
  const BASIC = {
    copter: (ctx) => [
      { title: t('cf2.c.speeds'), icon: 'route', params: U.names(ctx, ['WP_SPEED', 'WP_SPEED_UP', 'WP_SPEED_DN', 'LOIT_SPEED', 'PILOT_SPEED_UP', 'PILOT_SPD_UP', 'PILOT_SPEED_DN', 'PILOT_SPD_DN']).map((name) => ({ name, compact: true })) },
      { title: t('cf2.c.feel'), icon: 'gauge', params: ['ATC_INPUT_TC', 'PILOT_Y_RATE', 'PILOT_Y_EXPO', 'ANGLE_MAX', 'ATC_ANGLE_MAX', 'LOIT_ANG_MAX'].map((name) => ({ name, compact: true })) },
    ],
    plane: () => [
      { title: t('cf2.c.roll'), icon: 'refresh', params: ['RLL_RATE_P', 'RLL_RATE_I', 'RLL_RATE_D', 'RLL_RATE_FF', 'RLL_RATE_IMAX', 'RLL2SRV_P', 'RLL2SRV_I', 'RLL2SRV_D', 'RLL2SRV_IMAX', 'RLL2SRV_TCONST', 'RLL2SRV_RMAX', 'LIM_ROLL_CD', 'ROLL_LIMIT_DEG'].map(c) },
      { title: t('cf2.c.pitch'), icon: 'altitude', params: ['PTCH_RATE_P', 'PTCH_RATE_I', 'PTCH_RATE_D', 'PTCH_RATE_FF', 'PTCH_RATE_IMAX', 'PTCH2SRV_P', 'PTCH2SRV_I', 'PTCH2SRV_D', 'PTCH2SRV_IMAX', 'PTCH2SRV_TCONST', 'PTCH2SRV_RMAX_UP', 'PTCH2SRV_RMAX_DN', 'PTCH2SRV_RLL', 'LIM_PITCH_MAX', 'LIM_PITCH_MIN', 'PTCH_LIM_MAX_DEG', 'PTCH_LIM_MIN_DEG'].map(c) },
      { title: t('cf2.c.yaw'), icon: 'swap', params: ['YAW2SRV_DAMP', 'YAW2SRV_IMAX', 'YAW2SRV_INT', 'YAW2SRV_RLL', 'YAW2SRV_SLIP', 'KFF_RDDRMIX'].map(c) },
      { title: t('cf2.c.throttle'), icon: 'bolt', params: ['TRIM_THROTTLE', 'THR_MIN', 'THR_MAX', 'THR_SLEWRATE', 'KFF_PTCH2THR', 'KFF_THR2PTCH'].map(c) },
      { title: t('cf2.c.airspeed'), icon: 'gauge', params: ['AIRSPEED_MIN', 'AIRSPEED_CRUISE', 'AIRSPEED_MAX', 'ARSPD_FBW_MIN', 'TRIM_ARSPD_CM', 'ARSPD_FBW_MAX', 'ARSPD_RATIO', 'FBWB_CLIMB_RATE'].map(c) },
      { title: t('cf2.c.tecs'), icon: 'layers', params: ['TECS_CLMB_MAX', 'TECS_SINK_MAX', 'TECS_SINK_MIN', 'TECS_TIME_CONST', 'TECS_PTCH_DAMP', 'TECS_THR_DAMP', 'TECS_INTEG_GAIN', 'TECS_SPDWEIGHT', 'ENRGY2THR_P', 'ENRGY2THR_I', 'ENRGY2THR_D', 'ENRGY2THR_IMAX', 'ALT2PTCH_P', 'ALT2PTCH_I', 'ALT2PTCH_D', 'ALT2PTCH_IMAX', 'ARSP2PTCH_P', 'ARSP2PTCH_I', 'ARSP2PTCH_D', 'ARSP2PTCH_IMAX'].map(c) },
      { title: t('cf2.c.nav'), icon: 'route', params: ['NAVL1_PERIOD', 'NAVL1_DAMPING', 'NAVL1_XTRACK_I', 'WP_RADIUS', 'WP_LOITER_RAD'].map(c) },
    ],
    rover: () => [
      { title: t('cf2.c.steer'), icon: 'swap', params: ['ATC_STR_RAT_P', 'ATC_STR_RAT_I', 'ATC_STR_RAT_D', 'ATC_STR_RAT_FF', 'ATC_STR_RAT_IMAX', 'ATC_STR_RAT_MAX', 'ATC_STR_ANG_P', 'STEER2SRV_P', 'STEER2SRV_I', 'STEER2SRV_D', 'STEER2SRV_IMAX', 'STEER2SRV_TCONST', 'STEER2SRV_MINSPD', 'TURN_RADIUS', 'ATC_TURN_MAX_G', 'TURN_MAX_G'].map(c) },
      { title: t('cf2.c.speedLoop'), icon: 'gauge', params: ['ATC_SPEED_P', 'ATC_SPEED_I', 'ATC_SPEED_D', 'ATC_SPEED_IMAX', 'ATC_ACCEL_MAX', 'ATC_DECEL_MAX', 'ATC_BRAKE', 'SPEED2THR_P', 'SPEED2THR_I', 'SPEED2THR_D', 'SPEED2THR_IMAX', 'CRUISE_SPEED', 'CRUISE_THROTTLE'].map(c) },
      { title: t('cf2.c.throttle'), icon: 'bolt', params: ['MOT_PWM_TYPE', 'MOT_THR_MIN', 'MOT_THR_MAX', 'MOT_SLEWRATE', 'THR_MIN', 'THR_MAX'].map(c) },
      { title: t('cf2.c.nav'), icon: 'route', params: ['WP_SPEED', 'WP_RADIUS', 'WP_OVERSHOOT', 'WP_ACCEL', 'WP_JERK', 'NAVL1_PERIOD', 'NAVL1_DAMPING', 'NAVL1_XTRACK_I'].map(c) },
      { title: t('cf2.c.avoid'), icon: 'signal', params: ['RNGFND_TRIGGR_CM', 'RNGFND_TURN_ANGL', 'RNGFND_TURN_TIME', 'RNGFND_DEBOUNCE'].map(c) },
      { title: t('cf2.c.switches'), icon: 'grid', params: ['RC7_OPTION', 'RC8_OPTION', 'RC9_OPTION', 'RC10_OPTION', 'CH7_OPTION'].map(c) },
    ],
  };
  function c(name) { return { name, compact: true }; }

  Planner.page({
    id: 'cf2basic', section: 'config', order: 10, icon: 'gauge', group: TUNE, title: 'cf2.p.basic', when: (v) => U.ardu(v) && v.vehicle !== 'sub' && v.vehicle !== 'tracker',
    mount(el, ctx) {
      U.needParams(ctx, el);
      const top = h('<div class="k-grid cf2-sliders"></div>'); el.appendChild(top);
      const k = () => { const x = U.kind(ctx.vehicle, Planner.S); return x === 'vtol' ? 'plane' : x === 'heli' ? 'copter' : BASIC[x] ? x : ctx.hasParam('ATC_RAT_RLL_P') ? 'copter' : ctx.hasParam('ATC_STR_RAT_P') ? 'rover' : 'plane'; };
      const build = () => { top.innerHTML = ''; if (k() === 'copter' && ctx.paramNames().length) for (const item of C.SIMPLE) { const name = item.names.find((n) => ctx.hasParam(n)); if (name) top.appendChild(sliderCard(ctx, item, name)); } top.classList.toggle('hidden', !top.children.length); };
      build(); ctx.on('paramlist', build);
      Kit.paramForm(ctx, el, () => BASIC[k()](ctx), { staged: false, emptyNote: false });
    },
  });

  // ---- Gelişmiş ayar: çoklu pervane ve QuadPlane ----
  Planner.page({
    id: 'cf2ext', section: 'config', order: 20, icon: 'layers', group: TUNE, title: 'cf2.p.ext', when: (v, S) => (U.is('copter', 'heli', 'vtol')(v, S) || (U.ardu(v) && S.params.has('Q_A_RAT_RLL_P'))) && (S.params.size === 0 || S.params.has('ATC_RAT_RLL_P') || S.params.has('Q_A_RAT_RLL_P') || S.params.has('RATE_RLL_P')),
    mount(el, ctx) {
      U.needParams(ctx, el);
      const has = ctx.hasParam; const R = (k) => C.resolve(k, has);
      const axes = ['RLL', 'PIT', 'YAW']; const axisNames = [t('cf2.roll'), t('cf2.pitch'), t('cf2.yaw')];
      // Yatış ve yunuslama değerleri zaten farklıysa (ya da helikopterse) kilit açık başlar
      const split = () => has('H_SWASH_TYPE') || has('H_SW_TYPE') || ['P', 'I', 'D', 'IMAX'].some((k) => { const a = R(`RATE_RLL_${k}`); const b = R(`RATE_PIT_${k}`); return a && b && !C.same(ctx.param(a), ctx.param(b)); });
      let locked = !split();
      const lock = h(`<label class="k-switch cf2-lock"><input type="checkbox" ${locked ? 'checked' : ''}><i></i><span>${esc(t('cf2.lockRP'))}</span></label>`);
      lock.querySelector('input').onchange = (e) => { locked = e.target.checked; };
      const mirror = (n) => { if (!locked) return []; const tw = C.pitchTwin(n); return tw ? [tw] : /_PIT_/.test(n) ? [n.replace('_PIT_', '_RLL_')] : /_P_MAX$/.test(n) ? [n.replace(/_P_MAX$/, '_R_MAX')] : []; };
      let form = null; const f = () => form || { pending: new Map() };
      const mx = (o) => () => U.matrix(ctx, f, { ...o, mirror });
      const RC = ['P', 'I', 'D', 'FF', 'IMAX', 'FLTT', 'FLTE', 'FLTD', 'SMAX'];
      form = Kit.paramForm(ctx, el, () => (!ctx.paramNames().length ? [] : [
        { title: t('cf2.c.rate'), icon: 'refresh', el: () => { const w = h('<div></div>'); w.append(lock, mx({ rows: axisNames, cols: RC, cells: axes.map((a) => RC.map((k) => R(`RATE_${a}_${k}`))) })()); return w; } },
        { title: t('cf2.c.angle'), icon: 'crosshair', el: mx({ rows: axisNames, cols: [t('cf2.angleP'), t('cf2.accelMax')], cells: axes.map((a, i) => [R(`ANG_${a}_P`), R(`ACCEL_${'RPY'[i]}`)]) }), params: [R('INPUT_TC')].filter(Boolean).map(c) },
        { title: t('cf2.c.posctl'), icon: 'pin', el: mx({ rows: [t('cf2.posXY'), t('cf2.velXY'), t('cf2.altHold'), t('cf2.climb'), t('cf2.accZ')], cols: ['P', 'I', 'D', 'IMAX'], cells: [[R('POSXY_P'), null, null, null], ['P', 'I', 'D', 'IMAX'].map((k) => R(`VELXY_${k}`)), [R('ALT_P'), null, null, null], [R('CLIMB_P'), null, null, null], ['P', 'I', 'D', 'IMAX'].map((k) => R(`ACCZ_${k}`))] }) },
        { title: t('cf2.c.speeds'), icon: 'route', params: U.names(ctx, ['WP_SPEED', 'WP_SPEED_UP', 'WP_SPEED_DN', 'WP_ACCEL', 'WP_RADIUS', 'LOIT_SPEED']).map(c) },
        { title: t('cf2.c.filters'), icon: 'chart', params: ['INS_GYRO_FILTER', 'INS_ACCEL_FILTER', 'INS_LOG_BAT_MASK', 'INS_LOG_BAT_OPT', 'INS_NOTCH_ENABLE', 'INS_NOTCH_FREQ', 'INS_NOTCH_BW', 'INS_NOTCH_ATT'].map(c) },
        { title: t('cf2.c.knob'), icon: 'edit', params: [...U.names(ctx, ['TUNE', 'TUNE_LOW', 'TUNE_HIGH']), ...[6, 7, 8, 9, 10].flatMap((n) => [`RC${n}_OPTION`, `CH${n}_OPT`])].map(c) },
      ]), { staged: true, emptyNote: false });
      ctx.on('paramlist', () => { locked = !split(); lock.querySelector('input').checked = locked; });
    },
  });

  // ---- Helikopter ----
  Planner.page({
    id: 'cf2heli', section: 'config', order: 25, icon: 'refresh', group: TUNE, title: 'cf2.p.heli', when: (v, S) => U.ardu(v) && (U.kind(v, S) === 'heli' || S.params.has('H_RSC_MODE')),
    mount(el, ctx) {
      U.needParams(ctx, el);
      let form = null; const f = () => form || { pending: new Map() };
      const CURVE = ['H_RSC_THRCRV_0', 'H_RSC_THRCRV_25', 'H_RSC_THRCRV_50', 'H_RSC_THRCRV_75', 'H_RSC_THRCRV_100'];
      const COL = ['IM_STB_COL_1', 'IM_STB_COL_2', 'IM_STB_COL_3', 'IM_STB_COL_4', 'IM_STAB_COL_1', 'IM_STAB_COL_2', 'IM_STAB_COL_3', 'IM_STAB_COL_4'];
      const charts = [];
      const curve = (names, xs) => () => {
        const list = names.filter(ctx.hasParam); if (list.length < 2) return h('<div></div>');
        const box = h('<div></div>'); const ch = new Kit.Chart(box, { height: 170, legend: false, yMin: 0, yMax: 100, xFormat: (x) => `${Math.round(x)} %` }); charts.push(ch);
        const draw = () => { const p = f().pending; const y = list.map((n) => Number((p.has(n) ? p.get(n) : ctx.param(n)) ?? 0)); ch.setSeries([{ key: 'c', name: '%', color: Kit.css('--accent'), x: xs.slice(0, list.length), y: y.some((v) => v > 100) ? y.map((v) => v / 10) : y }]); };
        setTimeout(draw); ctx.onParam(list, draw); box.redraw = draw; return box;
      };
      const srv = [1, 2, 3, 4, 5, 6, 7, 8];
      form = Kit.paramForm(ctx, el, () => (!ctx.paramNames().length ? [] : [
        { title: t('cf2.c.swash'), icon: 'refresh', params: ['H_SV_MAN', 'H_SW_TYPE', 'H_SWASH_TYPE', 'H_SW_COL_DIR', 'H_SW_LIN_SVO', 'H_FLYBAR_MODE', 'H_CYC_MAX', 'H_COL_MIN', 'H_COL_MID', 'H_COL_MAX', 'H_COL_ANG_MIN', 'H_COL_ANG_MAX', 'H_COL_ZERO_THRST', 'H_COL_LAND_MIN'].map(c) },
        { title: t('cf2.c.rsc'), icon: 'bolt', params: ['H_RSC_MODE', 'H_RSC_SETPOINT', 'H_RSC_CRITICAL', 'H_RSC_IDLE', 'H_RSC_RAMP_TIME', 'H_RSC_RUNUP_TIME', 'H_RSC_CLDWN_TIME'].map(c) },
        { title: t('cf2.c.thrCurve'), icon: 'chart', el: curve(CURVE, [0, 25, 50, 75, 100]), params: CURVE.map(c) },
        { title: t('cf2.c.gov'), icon: 'gauge', params: ['COMP', 'SETPNT', 'RPM', 'RANGE', 'DROOP', 'FF', 'TCGAIN', 'TORQUE', 'DISGAG'].map((k) => c(`H_RSC_GOV_${k}`)) },
        { title: t('cf2.c.collective'), icon: 'altitude', el: curve(COL, [0, 40, 60, 100]), params: COL.map(c) },
        { title: t('cf2.c.tail'), icon: 'swap', params: ['H_TAIL_TYPE', 'H_TAIL_SPEED', 'H_GYR_GAIN', 'H_GYR_GAIN_ACRO', 'H_COLYAW', 'H_COL2YAW'].map(c) },
        { title: t('cf2.c.servos'), icon: 'crosshair', el: () => U.matrix(ctx, f, { rows: srv.map((n) => `SERVO${n}`), cols: ['MIN', 'TRIM', 'MAX', 'REV'], cells: srv.map((n) => ['MIN', 'TRIM', 'MAX', 'REVERSED'].map((k) => (ctx.hasParam(`SERVO${n}_${k}`) ? `SERVO${n}_${k}` : null))) }) },
      ]), { staged: true, emptyNote: false });
      const ch = form.pending.changed; form.pending.changed = () => { ch(); el.querySelectorAll('.k-chart').forEach((x) => x.redraw && x.redraw()); };
      return () => charts.forEach((x) => x.destroy());
    },
  });

  // ---- Otomatik ayar (AutoTune) ----
  Planner.page({
    id: 'cf2auto', section: 'config', order: 40, icon: 'bolt', group: TUNE, title: 'cf2.p.auto', when: U.is('copter', 'heli', 'plane', 'vtol'),
    mount(el, ctx) {
      U.needParams(ctx, el);
      const vt = () => ctx.hasParam('Q_A_RAT_RLL_P'); const cop = () => ctx.hasParam('ATC_RAT_RLL_P');
      const mode = () => (cop() ? 'AutoTune' : vt() ? 'QAUTOTUNE' : 'AUTOTUNE');
      const grid = h('<div class="k-grid cf2-auto"></div>'); el.appendChild(grid);
      const live = Kit.card({ title: t('cf2.at.state'), icon: 'gauge' }); const log = Kit.card({ title: t('cf2.at.msgs'), icon: 'text' });
      const stats = h('<div class="k-stats"></div>'); const list = h('<div class="cf2-log"></div>');
      live.body.append(stats, Kit.btn(t('cf2.at.start'), { icon: 'play', cls: 'primary', online: true }, async () => {
        if (!(await confirmBox(t('cf2.at.start'), esc(t('cf2.at.confirm')), { okText: t('cf2.at.start'), danger: false }))) return;
        const r = await ctx.call('setMode', mode()); if (!r.ok) Kit.done(r);
      }));
      log.body.appendChild(list); grid.append(live, log);
      const upd = () => { const v = ctx.vehicle || {}; stats.replaceChildren(Kit.stat(t('cf2.at.mode'), v.mode || '—'), Kit.stat(t('cf2.at.armed'), v.armed ? t('cf2.yes') : t('cf2.no'), '', v.armed ? 'warn' : ''), Kit.stat(t('cf2.at.alt'), Kit.alt(ctx.tm.altRel))); };
      upd(); ctx.on('state', upd);
      const add = (m) => { if (!/tun(e|ing)|gain/i.test(m.text || '')) return; list.prepend(h(`<div><time>${esc(new Date(m.t || Date.now()).toLocaleTimeString(LANG))}</time><span>${esc(m.text)}</span></div>`)); while (list.children.length > 200) list.lastChild.remove(); list.classList.remove('none'); };
      list.classList.add('none'); list.dataset.empty = t('cf2.at.noMsgs');
      ctx.texts.slice(-300).forEach(add); ctx.on('text', add);

      const comp = Kit.card({ title: t('cf2.at.compare'), icon: 'swap', actions: [Kit.btn(t('cf2.at.snap'), { icon: 'copy', cls: 'sm' }, () => { snap(); toast(t('cf2.at.snapped'), { type: 'ok' }); }), Kit.btn(t('pl.readParams'), { icon: 'refresh', cls: 'sm', online: true }, () => U.readParams(ctx))] });
      grid.appendChild(comp); comp.classList.add('cf2-wide');
      const tab = Kit.table({ cols: [{ title: t('cf2.param'), get: (r) => r.n }, { title: t('cf2.before'), num: true, get: (r) => (r.a === undefined ? '—' : Kit.round(r.a)) }, { title: t('cf2.after'), num: true, get: (r) => Kit.round(r.b) }, { title: '%', num: true, get: (r) => (r.a && r.a !== r.b ? `${r.b > r.a ? '+' : ''}${Math.round((r.b / r.a - 1) * 100)}` : '') }] });
      comp.body.appendChild(tab);
      const GAINS = () => ctx.paramNames().filter((n) => /^(Q_A_|ATC_)(RAT_(RLL|PIT|YAW)_(P|I|D|FF|FLTE)|ANG_(RLL|PIT|YAW)_P|(ACCEL|ACC)_[RPY]_MAX)$|^(RLL|PTCH|YAW)(2SRV_(TCONST|RMAX|RMAX_UP|RMAX_DN|P|I|D)|_RATE_(P|I|D|FF))$/.test(n)).sort();
      const KEY = `cf2-autotune-${ctx.id}`; let before = null;
      const draw = () => tab.setRows(GAINS().map((n) => ({ n, a: before ? before[n] : undefined, b: ctx.param(n) })));
      const snap = () => { before = Object.fromEntries(GAINS().map((n) => [n, ctx.param(n)])); ctx.save(KEY, before); draw(); };
      ctx.load(KEY).then((s) => { before = s && typeof s === 'object' ? s : null; if (!before && GAINS().length) snap(); else draw(); });
      ctx.on('paramlist', () => { if (!before && GAINS().length) snap(); else draw(); }); ctx.onParam(/^(ATC|Q_A|RLL|PTCH|YAW)/, draw);

      Kit.paramForm(ctx, el, () => [{ title: t('cf2.at.options'), icon: 'gear', params: [...ctx.paramNames().filter((n) => /^(Q_)?AUTOTUNE_/.test(n)).sort()] }, { title: t('cf2.at.switch'), icon: 'grid', note: t('cf2.at.switchNote'), params: ctx.paramNames().filter((n) => /^RC\d+_OPTION$/.test(n)).sort((a, b) => parseInt(a.slice(2), 10) - parseInt(b.slice(2), 10)).slice(0, 12).map(c) }], { emptyNote: false });
    },
  });

  // ---- Sanal çit ----
  Planner.page({
    id: 'cf2fence', section: 'config', order: 5, icon: 'polygon', title: 'cf2.p.fence', when: (v, S) => S.params.size === 0 || S.params.has('FENCE_ENABLE') || S.params.has('GF_ACTION'),
    mount(el, ctx) {
      U.needParams(ctx, el);
      Kit.paramForm(ctx, el, () => [
        { title: t('cf2.f.general'), icon: 'polygon', params: ['FENCE_ENABLE', 'FENCE_AUTOENABLE', 'FENCE_TYPE', 'FENCE_ACTION', 'FENCE_OPTIONS', 'GF_ACTION', 'GF_SOURCE', 'GF_PREDICT'] },
        { title: t('cf2.f.limits'), icon: 'altitude', params: ['FENCE_ALT_MAX', 'FENCE_ALT_MIN', 'FENCE_RADIUS', 'FENCE_MARGIN', 'FENCE_NTF_FREQ', 'GF_MAX_HOR_DIST', 'GF_MAX_VER_DIST'] },
        { title: t('cf2.f.return'), icon: 'home', params: ['RTL_ALT', 'RTL_ALT_M', 'FENCE_RET_ALT', 'FENCE_RET_RALLY', 'RTL_ALTITUDE', 'RTL_RETURN_ALT'] },
      ], { emptyNote: false });
      ctx.onParam('FENCE_ENABLE', () => { if (ctx.param('FENCE_ENABLE') && !ctx.hasParam('FENCE_TYPE') && ctx.online) U.readParams(ctx); });
    },
  });
})();
