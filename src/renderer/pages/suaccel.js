'use strict';

// İvmeölçer kalibrasyonu: altı konum, düzleme, basit; jiroskop ve barometre (Mission Planner: ConfigAccelerometerCalibration)
(() => {
  const RAD = Math.PI / 180;
  const POSE = [[0, 0], [-90, 0], [90, 0], [0, -90], [0, 90], [180, 0]]; // düz, sol, sağ, burun aşağı, burun yukarı, ters
  const NAMES = () => [t('su.ac.p1'), t('su.ac.p2'), t('su.ac.p3'), t('su.ac.p4'), t('su.ac.p5'), t('su.ac.p6')];
  Planner.page({
    id: 'su-accel', section: 'setup', order: 4, icon: 'altitude', title: 'su.accel', desc: 'su.accelD', group: 'su.gMandatory',
    mount: SuUi.mount('su-accel', (el, ctx) => {
      const names = NAMES();
      let running = false; let step = 0;
      const c = Kit.card({ title: t('su.ac.full'), icon: 'altitude', cls: 'su-accel' });
      c.body.innerHTML = `<div class="su-acw"><div class="su-acv"><div class="su-acsvg"></div><small></small></div><div class="su-acr"><h3></h3><p></p><div class="k-row"></div></div></div><div class="su-poses">${POSE.map((p, i) => `<div data-p="${i + 1}">${SuUi.craftSvg(p[0] * RAD, p[1] * RAD)}<span>${esc(names[i])}</span></div>`).join('')}</div>`;
      const $ = (s) => c.body.querySelector(s);
      const start = Kit.btn(t('su.start'), { icon: 'play', cls: 'primary', online: true }, () => { ctx.call('calibrate', 'accel').then((r) => { if (r && !r.ok && r.error !== 'cancelled') { Kit.done(r); running = false; paint(); } }); running = true; step = 0; paint(); });
      const next = Kit.btn(t('su.ac.next'), { icon: 'check', cls: 'primary', online: true }, async () => { const p = step; const r = await ctx.call('calibrate', 'accelNext', p); if (!r.ok) Kit.done(r); else { $(`[data-p="${p}"]`).classList.add('done'); if (step === p) { step = -p; paint(); } } });
      const stop = Kit.btn(t('common.cancel'), { icon: 'x', online: true }, () => ctx.call('calibrate', 'cancel'));
      $('.k-row').append(start, next, stop);
      let live = null;
      function paint(text) {
        const at = Math.abs(step);
        start.classList.toggle('hidden', running); next.classList.toggle('hidden', !running || step <= 0); stop.classList.toggle('hidden', !running);
        $('h3').textContent = !running ? t('su.ac.intro') : step > 0 ? t('su.ac.step', { n: step, name: names[step - 1] }) : t('su.ac.wait');
        $('.su-acr p').textContent = text || (!running ? t('su.ac.introD') : step > 0 ? t('su.ac.hold') : '');
        c.body.querySelectorAll('.su-poses [data-p]').forEach((x) => { x.classList.toggle('on', running && Number(x.dataset.p) === at); if (!running && !text) x.classList.remove('done'); });
        attitude();
      }
      function attitude() { const pose = running && step ? POSE[Math.abs(step) - 1] : null; $('.su-acsvg').innerHTML = live ? SuUi.craftSvg(live[0], live[1]) : SuUi.craftSvg(...(pose || [0, 0]).map((x) => x * RAD)); $('.su-acv small').textContent = live ? t('su.ac.live', { r: Math.round(live[0] / RAD), p: Math.round(live[1] / RAD) }) : ''; }
      ctx.onMessage('ATTITUDE', (m) => { live = [m.fields.roll, m.fields.pitch]; attitude(); });
      ctx.on('calibration', (e) => {
        if (e.kind !== 'accel') return;
        if (e.state === 'started') { running = true; paint(); } else if (e.state === 'prompt') { running = true; step = e.position || step; paint(e.position ? '' : SuUi.calText(e)); } else if (e.state === 'progress') { if (SuUi.calText(e) && step <= 0) $('.su-acr p').textContent = SuUi.calText(e); } else {
          running = false; step = 0; paint(e.state === 'done' ? t('su.ac.ok') : e.state === 'cancelled' ? t('su.cancelled') : SuUi.calText(e) || t('pl.failed'));
          c.body.dataset.s = e.state;
          toast(e.state === 'done' ? t('su.ac.ok') : e.state === 'cancelled' ? t('su.cancelled') : t('pl.failed'), { type: e.state === 'done' ? 'ok' : e.state === 'cancelled' ? 'info' : 'err', sub: e.state === 'failed' ? SuUi.calText(e) : '' });
          if (e.state === 'done' && e.rebootRequired) SuUi.askReboot(ctx);
        }
      });
      paint(); el.appendChild(c);

      const px4 = ctx.vehicle && ctx.vehicle.firmware === 'px4';
      const small = (title, ic, note, k, run) => { const x = Kit.card({ title, icon: ic, note }); const b = Kit.btn(t('su.start'), { icon: 'play', online: true }, async () => { const r = await run(); Kit.done(r); }); x.body.append(b); if (k) SuUi.calPanel(ctx, x.body, k); return x; };
      el.appendChild(SuUi.grid(
        small(t('su.ac.level'), 'reconnect', t('su.ac.levelD'), 'level', () => ctx.call('calibrate', 'level')),
        px4 ? null : small(t('su.ac.simple'), 'bolt', t('su.ac.simpleD'), null, () => ctx.command('PREFLIGHT_CALIBRATION', [0, 0, 0, 0, 4, 0, 0], { timeoutMs: 15000 })),
        small(t('su.ac.gyro'), 'refresh', t('su.ac.gyroD'), 'gyro', () => ctx.call('calibrate', 'gyro')),
        px4 ? null : small(t('su.ac.baro'), 'gauge', t('su.ac.baroD'), 'baro', () => ctx.call('calibrate', 'baro'))));
      const adv = SuUi.fieldCard(ctx, { title: t('su.ac.board'), icon: 'gear' }, ['AHRS_ORIENTATION', 'SENS_BOARD_ROT', 'AHRS_TRIM_X', 'AHRS_TRIM_Y'], { compact: true });
      if (adv) { adv.classList.add('su-mt'); el.appendChild(adv); }
      return () => { if (running) ctx.call('calibrate', 'cancel'); };
    }),
  });
})();
