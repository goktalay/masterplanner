'use strict';

// Araca özel kurulum: helikopter (ConfigTradHeli, ConfigTradHeli4), uçak kumanda yüzeyleri, kara/deniz aracı, denizaltı
(() => {
  const seq = (n) => Array.from({ length: n }, (_, i) => i + 1);

  // ---------------- Helikopter ----------------
  Planner.page({
    id: 'su-heli', section: 'setup', order: 30, icon: 'gear', title: 'su.heli', desc: 'su.heliD', group: 'su.gVehicle',
    when: SuUi.only(['heli'], { params: ['H_COL_MIN'] }),
    mount: SuUi.mount('su-heli', (el, ctx) => {
      if (!ctx.hasParam('H_COL_MIN')) { el.appendChild(SuUi.missing()); return undefined; }
      let manual = false;
      const test = Kit.card({ title: t('su.he.manual'), icon: 'eyeTarget', note: t('su.he.manualD') });
      const row = h('<div class="seg su-seg"></div>'); test.body.appendChild(row);
      const MODES = [[0, t('su.he.auto')], [1, t('su.he.pass')], [2, t('su.he.max')], [3, t('su.he.mid')], [4, t('su.he.min')], [5, t('su.he.test')]];
      const showM = () => { const v = ctx.param('H_SV_MAN'); manual = v > 0; row.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === v)); };
      for (const [v, name] of MODES) { const b = h(`<button type="button" data-online data-v="${v}">${esc(name)}</button>`); b.onclick = async () => { if (v && ctx.vehicle && ctx.vehicle.armed) { toast(t('su.mt.armed'), { type: 'err' }); return; } if (v && !manual && !(await SuUi.ask(t('su.he.manual'), esc(t('su.he.q')), { okText: t('su.start'), danger: true }))) return; const r = await ctx.setParam('H_SV_MAN', v); if (!r.ok) Kit.done(r); showM(); }; row.appendChild(b); }
      showM(); ctx.onParam('H_SV_MAN', showM); if (ctx.hasParam('H_SV_MAN')) el.appendChild(test);

      const sv = Kit.card({ title: t('su.sv.outputs'), icon: 'rows' });
      const bars = SuUi.servoTable(ctx, sv.body, seq(8)); if (bars.size) el.appendChild(sv);

      // Kolektif ve gaz eğrileri
      const stab = ['IM_STB_COL_', 'IM_STAB_COL_'].map((p) => seq(4).map((i) => `${p}${i}`)).find((l) => ctx.hasParam(l[0]));
      const thr = [0, 25, 50, 75, 100].map((x) => `H_RSC_THRCRV_${x}`);
      const svg = (paths, cls) => { const P = (f) => Array.from({ length: 51 }, (_, i) => `${i ? 'L' : 'M'} ${20 + i * 5.2} ${150 - f(i * 2) * 1.4}`).join(' '); return `<svg class="su-curve ${cls || ''}" viewBox="0 0 290 172">${[0, 25, 50, 75, 100].map((v) => `<line x1="20" x2="280" y1="${150 - v * 1.4}" y2="${150 - v * 1.4}"/><text x="16" y="${153 - v * 1.4}" class="e">${v}</text><text x="${20 + v * 2.6}" y="166">${v}</text>`).join('')}${paths.map((f, i) => `<path class="c${i}" d="${P(f)}"/>`).join('')}<circle class="hidden" r="4.5"/></svg>`; };
      const cc = Kit.card({ title: t('su.he.colCurve'), icon: 'chart' }); const tc = Kit.card({ title: t('su.he.thrCurve'), icon: 'chart' });
      const paint = () => {
        const s = stab && stab.map((n) => ctx.param(n)); const ex = ctx.param('IM_ACRO_COL_EXP');
        cc.g.innerHTML = svg([...(s ? [(x) => SuLogic.stabCol(s, x)] : []), ...(ex !== undefined ? [(x) => SuLogic.acroCol(ex, x)] : [])]) + `<div class="su-legend">${s ? `<span class="c0">Stabilize</span>` : ''}${ex !== undefined ? '<span class="c1">Acro</span>' : ''}</div>`;
        if (ctx.hasParam(thr[0])) tc.g.innerHTML = svg([(x) => SuLogic.thrCurve(thr.map((n) => ctx.param(n)), x)]);
      };
      cc.g = h('<div></div>'); tc.g = h('<div></div>'); cc.body.appendChild(cc.g); tc.body.appendChild(tc.g); paint();
      // Kumandadaki kolektif: 6. kanal çıkışı H_COL_MIN–MAX arasında (Mission Planner'daki işaretçi)
      function mark(v) { const c = cc.g.querySelector('circle'); if (!c) return; const rc = ctx.tm.rc && ctx.tm.rc[(ctx.param('RCMAP_THROTTLE') || 3) - 1]; const lo = ctx.param('RC3_MIN') || 1000; const hi = ctx.param('RC3_MAX') || 2000; if (!rc || !stab || !v) { c.classList.add('hidden'); return; } const x = Math.min(100, Math.max(0, (rc - lo) / (hi - lo) * 100)); c.classList.remove('hidden'); c.setAttribute('cx', 20 + x * 2.6); c.setAttribute('cy', 150 - SuLogic.stabCol(stab.map((n) => ctx.param(n)), x) * 1.4); }
      ctx.onParam(/^(IM_|H_RSC_THRCRV)/, paint);
      SuUi.servoLive(ctx, (v) => { bars.forEach((b, k) => b.set(v[k - 1])); mark(v); });
      const cF = SuUi.fields(ctx, cc.body, [...(stab || []), 'IM_ACRO_COL_EXP'], { compact: true }); const tF = SuUi.fields(ctx, tc.body, thr, { compact: true });
      el.appendChild(SuUi.grid(cF && cc, tF && tc));

      const o = { compact: true };
      const host = h('<div class="su-cols su-mt"></div>');
      [SuUi.fieldCard(ctx, { title: t('su.he.swash'), icon: 'gear' }, ['H_SWASH_TYPE', 'H_SW_TYPE', 'H_SW_COL_DIR', 'H_COL_CTRL_DIR', 'H_SW_LIN_SVO', 'H_FLYBAR_MODE', 'H_SW_H3_ENABLE', 'H_SW_H3_PHANG', 'H_SW_H3_SV1_POS', 'H_SW_H3_SV2_POS', 'H_SW_H3_SV3_POS', 'H_PHANG', 'H_SV1_POS', 'H_SV2_POS', 'H_SV3_POS', 'H_CYC_MAX', 'H_SV_TEST', 'H_DUAL_MODE'], o),
        SuUi.fieldCard(ctx, { title: t('su.he.col'), icon: 'altitude' }, ['H_COL_MAX', 'H_COL_MID', 'H_COL_MIN', 'H_COL_ANG_MIN', 'H_COL_ANG_MAX', 'H_COL_ZERO_THRST', 'H_COL_LAND_MIN', 'H_LAND_COL_MIN', 'H_COL_HOVER', 'H_HOVER_LEARN'], o),
        SuUi.fieldCard(ctx, { title: t('su.he.rsc'), icon: 'bolt' }, ['H_RSC_MODE', 'H_RSC_CRITICAL', 'H_RSC_RAMP_TIME', 'H_RSC_RUNUP_TIME', 'H_RSC_CLDWN_TIME', 'H_RSC_SETPOINT', 'H_RSC_IDLE', 'H_RSC_SLEWRATE', 'H_RSC_MIN', 'H_RSC_MAX', 'H_RSC_REV', 'H_RSC_PWM_MIN', 'H_RSC_PWM_MAX', 'H_RSC_PWM_REV', 'H_RSC_POWER_LOW', 'H_RSC_POWER_HIGH'], o),
        SuUi.fieldCard(ctx, { title: t('su.he.gov'), icon: 'gauge' }, ctx.paramNames().filter((n) => n.startsWith('H_RSC_GOV_')).sort(), o),
        SuUi.fieldCard(ctx, { title: t('su.he.tail'), icon: 'reconnect' }, ['H_TAIL_TYPE', 'H_TAIL_SPEED', 'H_GYR_GAIN', 'H_GYR_GAIN_ACRO', 'H_COLYAW', 'H_COL2YAW', 'H_YAW_TRIM', 'ATC_PIRO_COMP', 'ATC_HOVR_ROL_TRM'], o)].filter(Boolean).forEach((x) => host.appendChild(x));
      el.appendChild(host);
      return () => { if (manual) ctx.setParam('H_SV_MAN', 0); }; // sayfadan çıkınca servolar uçuş denetimine döner
    }),
  });

  // ---------------- Uçak ----------------
  const PLANE = { classic: [[1, 4], [2, 19], [3, 70], [4, 21]], elevon: [[1, 77], [2, 78], [3, 70], [4, 21]], vtail: [[1, 4], [2, 79], [3, 70], [4, 80]] };
  const SURF = [2, 3, 4, 16, 17, 19, 21, 24, 25, 26, 70, 73, 74, 77, 78, 79, 80, 86, 87, 110];
  Planner.page({
    id: 'su-plane', section: 'setup', order: 31, icon: 'layers', title: 'su.plane', desc: 'su.planeD', group: 'su.gVehicle',
    when: SuUi.only(['plane', 'vtol']),
    mount: SuUi.mount('su-plane', (el, ctx) => {
      if (!ctx.hasParam('SERVO1_FUNCTION')) { el.appendChild(SuUi.missing()); return; }
      const fn = (i) => ctx.param(`SERVO${i}_FUNCTION`);
      const PN = { classic: t('su.pn.classic'), elevon: t('su.pn.elevon'), vtail: t('su.pn.vtail') };
      const has = (f) => seq(32).some((i) => fn(i) === f);
      const kind = () => (has(77) ? 'elevon' : has(79) ? 'vtail' : has(4) ? 'classic' : '');
      const pre = Kit.card({ title: t('su.pn.layout'), icon: 'layers', note: t('su.pn.layoutD') });
      const tiles = h('<div class="su-tiles"></div>'); pre.body.appendChild(tiles); el.appendChild(pre);
      const art = { classic: 'M60 14 L64 46 L112 54 L112 64 L64 64 L63 92 L80 98 L80 104 L40 104 L40 98 L57 92 L56 64 L8 64 L8 54 L56 46 Z', elevon: 'M60 20 L112 86 L112 96 L70 88 L50 88 L8 96 L8 86 Z', vtail: 'M60 14 L64 46 L112 54 L112 64 L64 64 L62 88 L82 106 L74 110 L60 98 L46 110 L38 106 L58 88 L56 64 L8 64 L8 54 L56 46 Z' };
      const drawTiles = () => { tiles.innerHTML = ''; for (const id of Object.keys(PLANE)) { const on = kind() === id; const b = h(`<button type="button" class="su-tile ${on ? 'on' : ''}" data-online data-preset="${id}"><svg viewBox="0 0 120 120" class="su-pl"><path d="${art[id]}"/></svg><span>${esc(PN[id])}</span>${on ? `<i>${icon('check')}</i>` : ''}</button>`); b.onclick = async () => { const w = PLANE[id].map(([n, f]) => [`SERVO${n}_FUNCTION`, f]); if (!(await SuUi.ask(PN[id], esc(t('su.pn.q', { list: w.map(([n, f]) => `${n} = ${f}`).join(', ') })), { okText: t('su.fr.apply') }))) return; SuUi.wrote(await SuUi.writeAll(ctx, w)); drawTiles(); }; tiles.appendChild(b); } ctx.refresh(); };
      drawTiles(); ctx.onParam(/^SERVO\d+_FUNCTION$/, drawTiles);

      const test = Kit.card({ title: t('su.pn.test'), icon: 'eyeTarget', note: t('su.pn.testD') });
      const view = h('<div class="su-plv"></div>'); test.body.appendChild(view);
      const man = Kit.btn(t('su.pn.manual'), { icon: 'swap', online: true }, async () => Kit.done(await ctx.call('setMode', 'MANUAL')));
      test.body.appendChild(man);
      const st = (rc, name, d) => { const c = ctx.param(name) || d; const v = rc[c - 1]; if (!v) return 0; const p = (s) => ctx.param(`RC${c}_${s}`); const tr = p('TRIM') || 1500; const r = v >= tr ? (v - tr) / Math.max(1, (p('MAX') || 1900) - tr) : (v - tr) / Math.max(1, tr - (p('MIN') || 1100)); const rev = ctx.param(`RC${c}_REVERSED`) === 1 || ctx.param(`RC${c}_REV`) === -1; return Math.max(-1, Math.min(1, rev ? -r : r)); };
      function draw(roll, pitch, yaw) {
        const k = kind(); const D = 17; const flap = (x, w, v, lab) => `<g><rect class="su-fl ${Math.abs(v) > 0.1 ? 'on' : ''}" x="${x}" y="${v >= 0 ? 78 - v * D : 78}" width="${w}" height="${Math.max(3, Math.abs(v) * D)}" rx="1.5"/><text x="${x + w / 2}" y="${v >= 0.1 ? 78 - v * D - 6 : 101}">${lab} ${v > 0.1 ? '↑' : v < -0.1 ? '↓' : '–'}</text></g>`;
        const cl = (v) => Math.max(-1, Math.min(1, v));
        let s = '<path class="su-w" d="M14 76 H 286 V 81 H 14 Z"/><circle class="su-fu" cx="150" cy="76" r="15"/>';
        if (k === 'elevon') s += flap(30, 80, cl(pitch - roll), t('su.pn.left')) + flap(190, 80, cl(pitch + roll), t('su.pn.right'));
        else {
          s += flap(24, 62, -roll, t('su.pn.left')) + flap(214, 62, roll, t('su.pn.right'));
          if (k === 'vtail') { const fin = (x1, x2, v) => `<line class="su-w2" x1="${x1}" y1="62" x2="${x2}" y2="22"/><circle class="su-fl ${Math.abs(v) > 0.1 ? 'on' : ''}" cx="${x2}" cy="${20 - v * 9}" r="5"/><text x="${x2}" y="${8 - Math.max(0, v) * 6}">${v > 0.1 ? '↑' : v < -0.1 ? '↓' : '–'}</text>`; s += fin(142, 112, cl(pitch + yaw)) + fin(158, 188, cl(pitch - yaw)); } else s += `<rect class="su-w" x="112" y="42" width="76" height="3"/><rect class="su-fl ${Math.abs(pitch) > 0.1 ? 'on' : ''}" x="114" y="${pitch >= 0 ? 42 - pitch * 12 : 45}" width="72" height="${Math.max(2, Math.abs(pitch) * 12)}"/><line class="su-w2" x1="150" y1="61" x2="150" y2="16"/><line class="su-fl2 ${Math.abs(yaw) > 0.1 ? 'on' : ''}" x1="150" y1="28" x2="${150 + yaw * 22}" y2="28"/><text x="${150 + (yaw >= 0 ? 32 : -32)}" y="24">${yaw > 0.1 ? '→' : yaw < -0.1 ? '←' : ''}</text>`;
        }
        view.innerHTML = `<svg viewBox="0 0 300 112">${s}</svg><p>${esc([Math.abs(roll) > 0.1 ? t(roll > 0 ? 'su.pn.rr' : 'su.pn.rl') : '', Math.abs(pitch) > 0.1 ? t(pitch > 0 ? 'su.pn.pu' : 'su.pn.pd') : '', Math.abs(yaw) > 0.1 ? t(yaw > 0 ? 'su.pn.yr' : 'su.pn.yl') : ''].filter(Boolean).join(' · ') || t('su.pn.move'))}</p>`;
      }
      draw(0, 0, 0);
      SuUi.rcLive(ctx, (rc) => draw(st(rc, 'RCMAP_ROLL', 1), st(rc, 'RCMAP_PITCH', 2), st(rc, 'RCMAP_YAW', 4)));
      const out = Kit.card({ title: t('su.pn.servos'), icon: 'rows', note: t('su.pn.servosD') });
      const use = seq(16).filter((i) => i <= 4 || SURF.includes(fn(i)));
      const bars = SuUi.servoTable(ctx, out.body, use); SuUi.servoLive(ctx, (v) => bars.forEach((b, k) => b.set(v[k - 1])));
      el.append(test, out);
      const o = { compact: true };
      el.appendChild(SuUi.grid(SuUi.fieldCard(ctx, { title: t('su.pn.mix'), icon: 'swap' }, ['MIXING_GAIN', 'MIXING_OFFSET', 'KFF_RDDRMIX', 'RUDD_DT_GAIN', 'DSPOILER_CROW_W1', 'DSPOILER_CROW_W2', 'DSPOILER_AILMTCH', 'DSPOILR_RUD_RATE', 'DSPOILER_OPTS'], o),
        SuUi.fieldCard(ctx, { title: t('su.pn.flaps'), icon: 'layers' }, ['FLAP_1_PERCNT', 'FLAP_1_SPEED', 'FLAP_2_PERCNT', 'FLAP_2_SPEED', 'FLAP_SLEWRATE'], o),
        SuUi.fieldCard(ctx, { title: t('su.throttle'), icon: 'bolt' }, ['THR_MIN', 'THR_MAX', 'THR_SLEWRATE', 'TRIM_THROTTLE', 'THR_PASS_STAB', 'SERVO_AUTO_TRIM', 'GROUND_STEER_ALT'], o)));
    }),
  });

  // ---------------- Kara / deniz aracı ----------------
  Planner.page({
    id: 'su-rover', section: 'setup', order: 32, icon: 'route', title: 'su.rover', desc: 'su.roverD', group: 'su.gVehicle',
    when: SuUi.only(['rover']),
    mount: SuUi.mount('su-rover', (el, ctx) => {
      if (!ctx.hasParam('SERVO1_FUNCTION')) { el.appendChild(SuUi.missing()); return; }
      const has = (f) => seq(16).some((i) => ctx.param(`SERVO${i}_FUNCTION`) === f);
      const kind = () => (has(73) || has(74) ? 'skid' : has(26) ? 'ack' : '');
      const D = { ack: [t('su.rv.ack'), t('su.rv.ackD'), [[1, 26], [3, 70]]], skid: [t('su.rv.skid'), t('su.rv.skidD'), [[1, 73], [3, 74]]] };
      const c = Kit.card({ title: t('su.rv.drive'), icon: 'route' }); const tiles = h('<div class="su-tiles wide"></div>'); c.body.appendChild(tiles); el.appendChild(c);
      const wheel = (x, y, a, on) => `<rect class="${on ? 'on' : ''}" x="${x - 7}" y="${y - 14}" width="14" height="28" rx="4" transform="rotate(${a} ${x} ${y})"/>`;
      const art = { ack: `<rect class="b" x="42" y="22" width="36" height="76" rx="9"/>${wheel(32, 34, 20, 1)}${wheel(88, 34, 20, 1)}${wheel(32, 88, 0)}${wheel(88, 88, 0)}`, skid: `<rect class="b" x="42" y="22" width="36" height="76" rx="9"/>${wheel(32, 34, 0, 1)}${wheel(88, 34, 0, 1)}${wheel(32, 88, 0, 1)}${wheel(88, 88, 0, 1)}` };
      const paint = () => { tiles.innerHTML = ''; for (const [id, [name, desc, w]] of Object.entries(D)) { const on = kind() === id; const b = h(`<button type="button" class="su-tile ${on ? 'on' : ''}" data-online data-preset="${id}"><svg viewBox="0 0 120 120" class="su-rvr">${art[id]}</svg><span>${esc(name)}</span><small>${esc(desc)}</small>${on ? `<i>${icon('check')}</i>` : ''}</button>`); b.onclick = async () => { const l = w.map(([n, f]) => [`SERVO${n}_FUNCTION`, f]); if (!(await SuUi.ask(name, esc(t('su.pn.q', { list: l.map(([n, f]) => `${n} = ${f}`).join(', ') })), { okText: t('su.fr.apply') }))) return; SuUi.wrote(await SuUi.writeAll(ctx, l)); paint(); }; tiles.appendChild(b); } ctx.refresh(); };
      paint(); ctx.onParam(/^SERVO\d+_FUNCTION$/, paint);
      const out = Kit.card({ title: t('su.sv.outputs'), icon: 'rows', actions: [Kit.btn(t('su.motor'), { icon: 'refresh', cls: 'sm ghost' }, () => ctx.open('su-motor'))] });
      const bars = SuUi.servoTable(ctx, out.body, seq(8)); SuUi.servoLive(ctx, (v) => bars.forEach((b, k) => b.set(v[k - 1]))); el.appendChild(out);
      const o = { compact: true }; const host = h('<div class="su-cols"></div>');
      [SuUi.fieldCard(ctx, { title: t('su.frame'), icon: 'grid', note: t('pl.reboot') }, ['FRAME_CLASS', 'FRAME_TYPE', 'PILOT_STEER_TYPE'], o),
        SuUi.fieldCard(ctx, { title: t('su.motor'), icon: 'power' }, ctx.paramNames().filter((n) => n.startsWith('MOT_')).sort(), o),
        SuUi.fieldCard(ctx, { title: t('su.rv.cruise'), icon: 'gauge' }, ['CRUISE_SPEED', 'CRUISE_THROTTLE', 'TURN_RADIUS', 'ATC_STR_RAT_MAX', 'ATC_ACCEL_MAX', 'ATC_DECEL_MAX'], o),
        SuUi.fieldCard(ctx, { title: t('su.rv.balance'), icon: 'altitude' }, ['BAL_PITCH_MAX', 'BAL_PITCH_TRIM'], o)].filter(Boolean).forEach((x) => host.appendChild(x));
      el.appendChild(host);
    }),
  });

  // ---------------- Denizaltı ----------------
  const SUB_N = { 0: 6, 1: 6, 2: 8, 3: 8, 4: 3, 5: 4, 6: 5 };
  Planner.page({
    id: 'su-sub', section: 'setup', order: 33, icon: 'altitude', title: 'su.sub', desc: 'su.subD', group: 'su.gVehicle',
    when: SuUi.only(['sub']),
    mount: SuUi.mount('su-sub', (el, ctx) => {
      if (!ctx.hasParam('FRAME_CONFIG')) { el.appendChild(SuUi.missing()); return undefined; }
      const f = Kit.card({ title: t('su.frame'), icon: 'grid', note: t('pl.reboot'), actions: [SuUi.rebootBtn(ctx)] }); SuUi.fields(ctx, f.body, ['FRAME_CONFIG', 'MOT_PWM_TYPE', 'MOT_PWM_MIN', 'MOT_PWM_MAX'], { compact: true }); el.appendChild(f);
      el.appendChild(Kit.note(t('su.sb.warn'), { type: 'warn', icon: 'alert' }));
      const c = Kit.card({ title: t('su.sb.test'), icon: 'refresh', note: t('su.sb.testD') }); el.appendChild(c);
      const sl = h(`<div class="su-sl"><label>${esc(t('su.sb.power'))}<b></b></label><input type="range" min="-50" max="50" value="10"></div>`); const inp = sl.querySelector('input'); const show = () => { sl.querySelector('b').textContent = `${inp.value > 0 ? '+' : ''}${inp.value} %`; }; inp.oninput = show; show();
      const arm = Kit.btn('', { icon: 'power', online: true }, () => Kit.toggleArm(ctx)); const row = h('<div class="k-row"></div>'); row.appendChild(arm);
      const msg = h('<div class="su-msg"></div>'); const list = h('<div class="su-thr"></div>'); c.body.append(row, sl, list, msg);
      let hold = null;
      const stop = () => { if (!hold) return; clearInterval(hold.timer); hold.b.classList.remove('on'); const m = hold.m; hold = null; ctx.command('DO_MOTOR_TEST', [m, 0, 50, 0, 0, 2, 0], { retries: 0, timeoutMs: 800 }); };
      // ArduSub motor testini en az saniyede iki kez yinelenmesini bekler; motor numarası sıfırdan başlar, %50 = durma
      function press(b, m) {
        if (!ctx.online || ctx.replay) return;
        if (!ctx.vehicle.armed) { toast(t('su.sb.needArm'), { type: 'err' }); return; }
        stop(); const send = async () => { const r = await ctx.command('DO_MOTOR_TEST', [m, 0, 50 + Number(inp.value) / 2, 1, 0, 2, 0], { retries: 0, timeoutMs: 800 }); if (!r.ok && hold && hold.m === m) { stop(); Kit.done(r); } };
        b.classList.add('on'); hold = { b, m, timer: setInterval(send, 200) }; send();
      }
      let shown = -1;
      function paint() {
        const n = SUB_N[ctx.param('FRAME_CONFIG')] || seq(12).filter((i) => ctx.hasParam(`MOT_${i}_DIRECTION`)).length || 8; if (n === shown) return; shown = n; list.innerHTML = '';
        for (const i of seq(n)) {
          const p = `MOT_${i}_DIRECTION`; const r = h(`<div class="su-thrr"><b class="su-n">${i}</b></div>`);
          const b = h(`<button type="button" class="btn" data-online>${icon('play')}<span>${esc(t('su.sb.hold'))}</span></button>`); b.onpointerdown = (e) => { b.setPointerCapture(e.pointerId); press(b, i - 1); }; b.onpointerup = stop; b.onpointercancel = stop; b.onkeydown = (e) => { if (e.key === ' ' && !e.repeat) { e.preventDefault(); press(b, i - 1); } }; b.onkeyup = stop; b.onblur = stop; r.appendChild(b);
          if (ctx.hasParam(p)) { const sw = h(`<label class="k-switch"><input type="checkbox" data-online><i></i><span>${esc(t('su.reverse'))}</span></label>`); const x = sw.querySelector('input'); const sh = () => { x.checked = ctx.param(p) < 0; }; sh(); x.onchange = async () => { const q = await ctx.setParam(p, x.checked ? -1 : 1); if (!q.ok) Kit.done(q); sh(); }; ctx.onParam(p, sh); r.appendChild(sw); }
          list.appendChild(r);
        }
        ctx.refresh();
      }
      paint(); ctx.onParam('FRAME_CONFIG', paint);
      const armed = () => { const a = ctx.vehicle && ctx.vehicle.armed; arm.innerHTML = `${icon('power')}<span>${esc(t(a ? 'pl.disarm' : 'pl.arm'))}</span>`; arm.classList.toggle('danger', !!a); }; armed(); ctx.on('state', armed);
      ctx.onMessage('STATUSTEXT', (m) => { if (/motor|safety/i.test(m.fields.text)) msg.textContent = m.fields.text; }, { every: true });
      return stop;
    }),
  });
})();
