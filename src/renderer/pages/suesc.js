'use strict';

// ESC kalibrasyonu ve motor çıkış ayarları (Mission Planner: ConfigESCCalibration)
(() => {
  Planner.page({
    id: 'su-esc', section: 'setup', order: 10, icon: 'power', title: 'su.esc', desc: 'su.escD', group: 'su.gMandatory',
    when: SuUi.only(['copter', 'vtol', 'heli'], { params: ['ESC_CALIBRATION', 'MOT_PWM_TYPE', 'Q_M_PWM_TYPE', 'Q_ESC_CAL'] }),
    mount: SuUi.mount('su-esc', (el, ctx) => {
      const p = ctx.hasParam('Q_M_PWM_TYPE') ? 'Q_M_' : 'MOT_';
      if (ctx.hasParam('ESC_CALIBRATION')) {
        const dig = () => [4, 5, 6, 7].includes(ctx.param(`${p}PWM_TYPE`));
        const c = Kit.card({ title: t('su.esc'), icon: 'power', actions: [SuUi.link('https://ardupilot.org/copter/docs/esc-calibration.html')] });
        c.body.innerHTML = `<div class="k-note err">${icon('alert')}<div>${esc(t('su.es.props'))}</div></div><ol class="su-ol"><li>${esc(t('su.es.s1'))}</li><li>${esc(t('su.es.s2'))}</li><li>${esc(t('su.es.s3'))}</li><li>${esc(t('su.es.s4'))}</li></ol>`;
        const st = h('<p class="su-lead"></p>'); const n = Kit.note(t('su.es.dshot'), { icon: 'info' });
        const paint = () => { const armed = ctx.param('ESC_CALIBRATION') === 3; st.textContent = armed ? t('su.es.ready') : ''; go.classList.toggle('hidden', armed); off.classList.toggle('hidden', !armed); n.classList.toggle('hidden', !dig()); };
        const go = Kit.btn(t('su.es.start'), { icon: 'power', cls: 'danger', online: true }, async () => {
          if (ctx.vehicle && ctx.vehicle.armed) { toast(t('su.mt.armed'), { type: 'err' }); return; }
          if (!(await SuUi.ask(t('su.esc'), esc(t('su.es.q')), { okText: t('su.es.start'), danger: true }))) return;
          Kit.done(await ctx.call('calibrate', 'esc'), t('su.es.ready')); paint();
        });
        const off = Kit.btn(t('su.es.undo'), { icon: 'undo', online: true }, async () => { Kit.done(await ctx.setParam('ESC_CALIBRATION', 0)); paint(); });
        const r = h('<div class="k-row"></div>'); r.append(go, off); c.body.append(n, st, r); paint(); ctx.onParam(['ESC_CALIBRATION', `${p}PWM_TYPE`], paint); el.appendChild(c);
      } else if (!ctx.hasParam(`${p}PWM_TYPE`)) { el.appendChild(SuUi.missing()); return; }
      el.appendChild(SuUi.grid(
        SuUi.fieldCard(ctx, { title: t('su.es.out'), icon: 'signal' }, [`${p}PWM_TYPE`, `${p}PWM_MIN`, `${p}PWM_MAX`, 'Q_ESC_CAL']),
        SuUi.fieldCard(ctx, { title: t('su.es.spin'), icon: 'refresh' }, [`${p}SPIN_ARM`, `${p}SPIN_MIN`, `${p}SPIN_MAX`])));
    }),
  });
})();
