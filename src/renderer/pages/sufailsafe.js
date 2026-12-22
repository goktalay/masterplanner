'use strict';

// Güvenlik önlemleri (Mission Planner: ConfigFailSafe)
(() => {
  Planner.page({
    id: 'su-failsafe', section: 'setup', order: 9, icon: 'alert', title: 'su.failsafe', desc: 'su.failsafeD', group: 'su.gMandatory',
    mount: SuUi.mount('su-failsafe', (el, ctx) => {
      const k = SuUi.kindOf(ctx); const plane = k === 'plane' || k === 'vtol';
      const thrP = ['THR_FS_VALUE', 'FS_THR_VALUE'].find((n) => ctx.hasParam(n));
      el.appendChild(Kit.note(t('su.fs.props'), { type: 'warn', icon: 'alert' }));
      const live = Kit.card({ title: t('su.rc.live'), icon: 'signal', actions: k === 'sub' ? [] : [SuUi.link(plane ? 'https://ardupilot.org/plane/docs/advanced-failsafe-configuration.html' : k === 'rover' ? 'https://ardupilot.org/rover/docs/rover-failsafes.html' : 'https://ardupilot.org/copter/docs/failsafe-landing-page.html')] });
      live.body.innerHTML = `<div class="k-stats"></div><div class="su-two"><div><h4>${esc(t('su.fs.in'))}</h4><div class="su-bars one" data-i></div></div><div><h4>${esc(t('su.fs.out'))}</h4><div class="su-bars one" data-o></div></div></div>`;
      const st = { mode: Kit.stat(t('pl.mode'), '—'), arm: Kit.stat(t('su.fs.state'), '—'), gps: Kit.stat('GPS', '—'), thr: Kit.stat(t('su.fs.thr'), '—') };
      live.body.querySelector('.k-stats').append(...Object.values(st));
      const mk = (sel, lab) => Array.from({ length: 8 }, (_, i) => { const b = SuUi.bar(`<b>${i + 1}</b> ${lab(i + 1)}`); live.body.querySelector(sel).appendChild(b); return b; });
      const tc = ctx.param('RCMAP_THROTTLE') || 3;
      const ins = mk('[data-i]', (i) => (i === tc ? esc(t('su.throttle')) : '')); const outs = mk('[data-o]', () => '');
      const setS = (s, v, cls = '') => { s.querySelector('b').textContent = v; s.className = `k-stat ${cls}`; };
      let low = false;
      const mark = () => { const v = thrP ? ctx.param(thrP) : 0; ins[tc - 1].range(v, v, v); }; mark(); if (thrP) ctx.onParam(thrP, mark);
      function status() { const v = ctx.vehicle; if (!v) return; const tm = ctx.tm; setS(st.mode, v.mode || '—', low ? 'bad' : ''); setS(st.arm, t(v.armed ? 'pl.armed' : 'pl.disarmed'), v.armed ? 'warn' : 'ok'); setS(st.gps, tm.gpsFixName || '—', tm.gpsFix >= 3 ? 'ok' : 'warn'); }
      ctx.on('state', status); status();
      SuUi.rcLive(ctx, (rc) => { ins.forEach((b, i) => b.set(rc[i] || 0)); const v = rc[tc - 1]; low = !!thrP && v > 0 && v < ctx.param(thrP); setS(st.thr, v ? `${v}` : t('su.fs.noRc'), !v || low ? 'bad' : 'ok'); status(); });
      SuUi.servoLive(ctx, (s) => outs.forEach((b, i) => b.set(s[i])));
      el.appendChild(live);
      const o = { compact: false };
      const cards = [
        SuUi.fieldCard(ctx, { title: t('su.fs.radio'), icon: 'signal' }, ['FS_THR_ENABLE', 'FS_THR_VALUE', 'THR_FAILSAFE', 'THR_FS_VALUE', 'THR_FS_ACTION', 'FS_PILOT_INPUT', 'FS_PILOT_TIMEOUT', 'RC_FS_TIMEOUT', 'COM_RC_LOSS_T', 'NAV_RCL_ACT'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.batt'), icon: 'bolt' }, ['BATT_FS_LOW_ACT', 'FS_BATT_ENABLE', ...(ctx.hasParam('BATT_LOW_VOLT') ? ['BATT_LOW_VOLT'] : ['LOW_VOLT', 'FS_BATT_VOLTAGE']), 'BATT_LOW_MAH', 'FS_BATT_MAH', 'BATT_LOW_TIMER', 'BATT_FS_CRT_ACT', 'BATT_CRT_VOLT', 'BATT_CRT_MAH', 'BATT_FS_VOLTSRC', 'COM_LOW_BAT_ACT', 'BAT_LOW_THR', 'BAT_CRIT_THR'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.gcs'), icon: 'monitor' }, ['FS_GCS_ENABLE', 'FS_GCS_ENABL', 'FS_GCS_TIMEOUT', 'NAV_DLL_ACT', 'COM_DL_LOSS_T'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.act'), icon: 'land' }, ['FS_ACTION', 'FS_TIMEOUT', 'FS_SHORT_ACTN', 'FS_SHORT_TIMEOUT', 'FS_LONG_ACTN', 'FS_LONG_TIMEOUT', 'FS_OPTIONS'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.ekf'), icon: 'crosshair' }, ['FS_EKF_ACTION', 'FS_EKF_THRESH', 'FS_EKF_FILT', 'FS_CRASH_CHECK', 'FS_VIBE_ENABLE', 'FS_DR_ENABLE', 'FS_DR_TIMEOUT'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.sub'), icon: 'layers' }, ['FS_LEAK_ENABLE', 'FS_PRESS_ENABLE', 'FS_PRESS_MAX', 'FS_TEMP_ENABLE', 'FS_TEMP_MAX', 'FS_TERRAIN_ENAB'], o),
        SuUi.fieldCard(ctx, { title: t('su.fs.afs'), icon: 'lock' }, ctx.paramNames().filter((n) => n.startsWith('AFS_')).sort((a, b) => (b === 'AFS_ENABLE') - (a === 'AFS_ENABLE')), { compact: true }),
      ].filter(Boolean);
      const host = h('<div class="su-cols"></div>'); cards.forEach((x) => host.appendChild(x)); el.appendChild(cards.length ? host : SuUi.missing());
    }),
  });
})();
