'use strict';

// Motor testi (Mission Planner: ConfigMotorTest)
(() => {
  Planner.page({
    id: 'su-motor', section: 'setup', order: 20, icon: 'refresh', title: 'su.motor', desc: 'su.motorD', group: 'su.gTest',
    when: (v, S) => { const k = SuUi.kind(v, S); return !['heli', 'sub'].includes(k) && !(k === 'plane' && !(S.params.get('Q_ENABLE') || {}).value); },
    mount: SuUi.mount('su-motor', (el, ctx) => {
      const k = SuUi.kindOf(ctx); const rover = k === 'rover'; const px4 = ctx.vehicle && ctx.vehicle.firmware === 'px4';
      let pct = 5; let secs = 2; let safe = false; let active = null; let timer = null;
      const RN = { thr: t('su.throttle'), steer: t('su.steering'), left: t('su.mt.left'), right: t('su.mt.right') };
      el.appendChild(Kit.note(t('su.mt.warn'), { type: 'err', icon: 'alert' }));
      const wrap = h('<div class="su-mtw"></div>'); el.appendChild(wrap);
      const pic = Kit.card({ title: t('su.mt.layout'), icon: 'grid', actions: rover ? [] : [SuUi.link('https://ardupilot.org/copter/docs/connect-escs-and-motors.html#motor-order-diagrams')] });
      const ctl = Kit.card({ title: t('su.mt.controls'), icon: 'sidebar' }); wrap.append(pic, ctl);
      function motors() {
        if (rover) return SuLogic.ROVER_MOTORS.map((m) => ({ n: m.n, testOrder: m.n, name: RN[m.id] }));
        const f = ctx.vehicle && ctx.vehicle.frame;
        if (f && f.motors.length) return f.motors.slice().sort((a, b) => a.testOrder - b.testOrder);
        const c = ctx.param('FRAME_CLASS') ?? ctx.param('Q_FRAME_CLASS');
        return Array.from({ length: SuLogic.motorCount(c) }, (_, i) => ({ n: i + 1, testOrder: i + 1 }));
      }
      const tag = (m) => (rover ? m.name : `${String.fromCharCode(64 + m.testOrder)} · ${t('su.mt.motor', { n: m.n })}`);
      ctl.body.innerHTML = `<label class="su-safe"><input type="checkbox"><span>${icon('alert')}${esc(t('su.mt.safe'))}</span></label>
        <div class="su-sl"><label>${esc(t('su.throttle'))}<b data-v="p"></b></label><input type="range" name="p" min="1" max="100" value="5"></div>
        <div class="su-sl"><label>${esc(t('su.mt.time'))}<b data-v="s"></b></label><input type="range" name="s" min="1" max="${px4 ? 3 : 30}" value="2"></div><div class="su-mbtns"></div><div class="k-row su-mt"></div><div class="su-msg"></div>`;
      const $ = (s) => ctl.body.querySelector(s); const btns = $('.su-mbtns'); const row = $('.k-row');
      const vals = () => { $('[data-v=p]').textContent = `%${pct}`; $('[data-v=s]').textContent = t('su.sec1', { n: secs }); $('[name=p]').classList.toggle('hot', pct > 30); };
      $('[name=p]').oninput = (e) => { pct = Number(e.target.value); vals(); }; $('[name=s]').oninput = (e) => { secs = Number(e.target.value); vals(); };
      $('.su-safe input').onchange = (e) => { safe = e.target.checked; lock(); };
      const lock = () => { el.classList.toggle('su-locked', !safe); [...btns.querySelectorAll('button'), seq].forEach((b) => { b.inert = !safe; }); };
      function light(order) { active = order; pic.body.querySelectorAll('.su-mot').forEach((x) => x.classList.toggle('on', Number(x.dataset.m) === order)); btns.querySelectorAll('button').forEach((x) => x.classList.toggle('on', Number(x.dataset.m) === order)); }
      const ready = () => { if (!safe) { toast(t('su.mt.needSafe'), { type: 'err' }); return false; } if (ctx.vehicle && ctx.vehicle.armed) { toast(t('su.mt.armed'), { type: 'err' }); return false; } return true; };
      async function spin(m) {
        if (!ready()) return;
        if (pct > 30 && !(await SuUi.ask(t('su.motor'), esc(t('su.mt.high', { p: pct })), { okText: t('su.start'), danger: true }))) return;
        clearTimeout(timer); light(m.testOrder);
        const r = await ctx.call('motorTest', { motor: px4 ? m.n : m.testOrder, throttlePct: pct, seconds: secs });
        if (!r.ok) { light(null); Kit.done(r); return; }
        timer = setTimeout(() => light(null), secs * 1000);
      }
      const seq = Kit.btn(t('su.mt.seq'), { icon: 'play', online: true }, async () => {
        if (!ready()) return;
        if (pct > 30 && !(await SuUi.ask(t('su.motor'), esc(t('su.mt.high', { p: pct })), { okText: t('su.start'), danger: true }))) return;
        const list = motors(); clearTimeout(timer);
        const r = await ctx.call('motorTest', { motor: 1, throttlePct: pct, seconds: secs, count: list.length });
        if (!r.ok) { Kit.done(r); return; }
        // ArduCopter ardışık testte motorlar arasında yarım test süresi kadar bekler
        let i = 0; const next = () => { if (i >= list.length) { light(null); return; } light(list[i++].testOrder); timer = setTimeout(() => { light(null); timer = setTimeout(next, secs * 500); }, secs * 1000); }; next();
      });
      const stop = Kit.btn(t('su.mt.stop'), { icon: 'stop', cls: 'danger', online: true }, async () => { clearTimeout(timer); light(null); Kit.done(await ctx.call('motorStop'), t('su.mt.stopped')); });
      row.append(...(px4 ? [] : [seq]), stop);
      let shape = '';
      function paint() {
        const list = motors(); const f = ctx.vehicle && ctx.vehicle.frame; const s = JSON.stringify([list, f && f.name]); if (s === shape) return; shape = s;
        pic.body.innerHTML = '';
        if (!rover && list.some((m) => m.x !== undefined)) { const d = h(`<div class="su-frbig">${SuUi.frameSvg(list, { letters: true })}</div>`); d.onclick = (e) => { const g = e.target.closest('.su-mot'); const m = g && list.find((x) => x.testOrder === Number(g.dataset.m)); if (m && ctx.online && !ctx.replay) spin(m); }; pic.body.append(d, h(`<p class="su-frn"><b>${esc(f.name)}</b></p>`), h(`<div class="su-legend"><span class="cw">${esc(t('su.cw'))}</span><span class="ccw">${esc(t('su.ccw'))}</span></div>`), h(`<p class="hint">${esc(t('su.mt.click'))}</p>`)); } else pic.body.appendChild(h(`<p class="hint">${esc(rover ? t('su.mt.rover') : t('su.mt.noLayout'))}</p>`));
        btns.innerHTML = '';
        for (const m of list) { const b = Kit.btn('', { online: true }, () => spin(m)); b.dataset.m = m.testOrder; b.innerHTML = `<span>${esc(tag(m))}</span>${m.dir ? `<small class="${m.dir}">${esc(m.dir === 'cw' ? t('su.cw') : t('su.ccw'))}</small>` : ''}`; btns.appendChild(b); }
        lock(); ctx.refresh();
      }
      ctx.onMessage('STATUSTEXT', (m) => { if (/motor/i.test(m.fields.text)) $('.su-msg').textContent = m.fields.text; }, { every: true });
      ctx.on('state', paint); paint(); vals(); lock();

      const pre = ['MOT_', 'Q_M_'].find((p) => ctx.hasParam(`${p}SPIN_ARM`));
      if (pre) {
        const c = Kit.card({ title: t('su.mt.spin'), icon: 'gauge', note: t('su.mt.spinD') }); const r = h('<div class="k-row"></div>');
        const ask = (name, def) => async () => {
          const v = await prompt(name, { label: `${t('su.throttle')} %`, value: String(def()) }); if (v === null || v === undefined || v === '') return;
          const n = Number(String(v).replace(',', '.')); if (!(n > 0 && n < 20)) { toast(t('su.mt.spinBad'), { type: 'err' }); return; }
          Kit.done(await ctx.setParam(name, n / 100), t('pl.written', { name }));
        };
        r.append(Kit.btn(t('su.mt.setArm'), { icon: 'upload', online: true }, ask(`${pre}SPIN_ARM`, () => pct + 2)), Kit.btn(t('su.mt.setMin'), { icon: 'upload', online: true }, ask(`${pre}SPIN_MIN`, () => Math.round((ctx.param(`${pre}SPIN_ARM`) * 100 + 3) * 10) / 10)));
        c.body.append(r); SuUi.fields(ctx, c.body, [`${pre}SPIN_ARM`, `${pre}SPIN_MIN`], { compact: true }); el.appendChild(c);
      }
      return () => { clearTimeout(timer); if (active !== null) ctx.call('motorStop'); };
    }),
  });
})();
