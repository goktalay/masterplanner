'use strict';

// Kurulum sihirbazı: hangi adım tamam, hangisi eksik; ilgili sayfaya götürür (Mission Planner: Wizard + InitialSetup özeti)
(() => {
  const ICON = { frame: 'grid', heli: 'gear', surfaces: 'layers', accel: 'altitude', compass: 'crosshair', radio: 'signal', modes: 'swap', failsafe: 'alert', initparams: 'bolt', esc: 'power', motor: 'refresh' };
  const TITLE = () => ({ frame: t('su.wz.frame'), heli: t('su.heli'), surfaces: t('su.plane'), accel: t('su.accel'), compass: t('su.compass'), radio: t('su.radio'), modes: t('su.modes'), failsafe: t('su.failsafe'), initparams: t('su.initparams'), esc: t('su.esc'), motor: t('su.motor') });
  const HINT = () => ({ frame: t('su.wz.hFrame'), heli: t('su.wz.hHeli'), surfaces: t('su.wz.hSurf'), accel: t('su.wz.hAccel'), compass: t('su.wz.hCompass'), radio: t('su.wz.hRadio'), modes: t('su.wz.hModes'), failsafe: t('su.wz.hFs'), initparams: t('su.wz.hInit'), esc: t('su.wz.hEsc'), motor: t('su.wz.hMotor') });
  const WHY = () => ({ off: t('su.wz.cOff'), big: t('su.wz.cBig'), nochan: t('su.wz.noChan'), rcoff: t('su.wz.rcOff'), batoff: t('su.wz.batOff'), leakoff: t('su.wz.leakOff') });
  const STATE = () => ({ done: t('su.wz.done'), todo: t('su.wz.todo'), warn: t('su.wz.warn'), check: t('su.wz.check') });

  Planner.page({
    id: 'su-wizard', section: 'setup', order: 1, icon: 'checkSquare', title: 'su.wizard', desc: 'su.wizardD', group: 'su.gMandatory',
    when: SuUi.only(null),
    mount: SuUi.mount('su-wizard', (el, ctx) => {
      const key = `su-wizard-${ctx.connection.id}`;
      let manual = {};
      const box = h('<div></div>'); el.appendChild(box);
      function paint() {
        const k = SuUi.kindOf(ctx) || 'copter';
        box.innerHTML = '';
        if (!ctx.hasParam('INS_ACCOFFS_X') && !ctx.hasParam('INS1_ACCOFFS_X') && ctx.paramNames().length < 50) { box.appendChild(SuUi.missing()); return; }
        const steps = SuLogic.setupSteps((n) => ctx.param(n), k, manual);
        const done = steps.filter((s) => s.state === 'done').length;
        const pct = done / steps.length;
        const next = steps.find((s) => s.state !== 'done');
        const T = TITLE(); const H = HINT(); const W = WHY(); const ST = STATE();
        const head = h(`<section class="k-card su-wzh"><svg viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="35"/><circle class="on" cx="42" cy="42" r="35" stroke-dasharray="${(pct * 219.9).toFixed(1)} 220" transform="rotate(-90 42 42)"/><text x="42" y="48">${done}/${steps.length}</text></svg><div><h2>${esc(next ? t('su.wz.next', { name: T[next.id] }) : t('su.wz.all'))}</h2><p>${esc(next ? H[next.id] : t('su.wz.allD'))}</p></div></section>`);
        if (next) head.appendChild(Kit.btn(t('su.wz.go'), { icon: 'arrowRight', cls: 'primary' }, () => ctx.open(next.page)));
        box.appendChild(head);
        const list = h('<div class="su-steps"></div>');
        steps.forEach((s, i) => {
          const row = h(`<div class="su-step ${s.state}"><span class="su-n">${s.state === 'done' ? icon('check') : i + 1}</span><span class="su-si">${icon(ICON[s.id])}</span><div><b>${esc(T[s.id])}</b><small>${esc(W[s.info] || H[s.id])}</small></div><em>${esc(ST[s.state])}</em></div>`);
          if (['esc', 'motor', 'surfaces', 'heli'].includes(s.id) && s.state !== 'todo') {
            const c = h(`<label class="su-man"><input type="checkbox" ${manual[s.id] ? 'checked' : ''}><span>${esc(t('su.wz.mark'))}</span></label>`);
            c.querySelector('input').onchange = (e) => { manual = { ...manual, [s.id]: e.target.checked }; ctx.save(key, manual); paint(); };
            row.appendChild(c);
          }
          row.appendChild(Kit.btn(t('common.open'), { cls: 'sm' }, () => ctx.open(s.page)));
          list.appendChild(row);
        });
        box.appendChild(list);
      }
      ctx.load(key).then((v) => { manual = v || {}; paint(); }, paint);
      let timer = null;
      ctx.onParam(/^(INS|COMPASS|RC\d_|FS_|FRAME|FLTMODE|MODE|MOT_|Q_|SERVO|THR_|BATT_)/, () => { clearTimeout(timer); timer = setTimeout(paint, 250); });
      return () => clearTimeout(timer);
    }),
  });
})();
