'use strict';

// Kumanda kalibrasyonu (ConfigRadioInput) ve servo çıkışları (ConfigRadioOutput)
(() => {
  const revOf = (ctx, i) => [`RC${i}_REVERSED`, `RC${i}_REV`].find((n) => ctx.hasParam(n));
  const isRev = (ctx, n) => (n.endsWith('_REV') ? ctx.param(n) === -1 : ctx.param(n) === 1);

  Planner.page({
    id: 'su-radio', section: 'setup', order: 6, icon: 'signal', title: 'su.radio', desc: 'su.radioD', group: 'su.gMandatory',
    mount: SuUi.mount('su-radio', (el, ctx) => {
      const map = {}; const fn = { RCMAP_ROLL: t('su.roll'), RCMAP_PITCH: t('su.pitch'), RCMAP_THROTTLE: t('su.throttle'), RCMAP_YAW: t('su.yaw') };
      const rover = SuUi.kindOf(ctx) === 'rover';
      const chan = { RCMAP_ROLL: 1, RCMAP_PITCH: 2, RCMAP_THROTTLE: 3, RCMAP_YAW: 4 };
      for (const k of Object.keys(fn)) { const ch = ctx.param(k) || ctx.param({ RCMAP_ROLL: 'RC_MAP_ROLL', RCMAP_PITCH: 'RC_MAP_PITCH', RCMAP_THROTTLE: 'RC_MAP_THROTTLE', RCMAP_YAW: 'RC_MAP_YAW' }[k]) || chan[k]; chan[k] = ch; map[ch] = k === 'RCMAP_ROLL' && rover ? t('su.steering') : fn[k]; }
      const mode = ctx.param('FLTMODE_CH') ?? ctx.param('MODE_CH'); if (mode > 4) map[mode] = t('pl.mode');
      const bars = []; let cal = null; let seen = 0;
      const sticks = Kit.card({ title: t('su.rc.live'), icon: 'signal' });
      sticks.body.innerHTML = '<div class="su-sticks"><div class="su-stick"><i></i><small></small></div><div class="su-stick"><i></i><small></small></div></div><div class="su-bars"></div>';
      const [sl, sr] = sticks.body.querySelectorAll('.su-stick');
      sl.querySelector('small').textContent = `${fn.RCMAP_THROTTLE} / ${map[chan.RCMAP_YAW]}`; sr.querySelector('small').textContent = `${fn.RCMAP_PITCH} / ${map[chan.RCMAP_ROLL]}`;
      const list = sticks.body.querySelector('.su-bars');
      const lim = (i) => { const b = bars[i]; if (cal) b.range(cal.min[i], cal.max[i], 0); else b.range(ctx.param(`RC${i + 1}_MIN`), ctx.param(`RC${i + 1}_MAX`), ctx.param(`RC${i + 1}_TRIM`)); };
      const canRev = !['copter', 'heli'].includes(SuUi.kindOf(ctx));
      for (let i = 0; i < 16; i++) {
        const opt = ctx.param(`RC${i + 1}_OPTION`); const oi = opt ? (((ctx.paramInfo(`RC${i + 1}_OPTION`) || {}).values || []).find((v) => Number(v.value) === opt) || {}).label : '';
        const b = SuUi.bar(`<b>${i + 1}</b> ${esc(map[i + 1] || oi || '')}`); bars.push(b);
        const rv = revOf(ctx, i + 1);
        if (rv && canRev) { const c = h(`<label class="su-rev" title="${esc(rv)}"><input type="checkbox" data-online ${isRev(ctx, rv) ? 'checked' : ''}><span>${esc(t('su.reverse'))}</span></label>`); c.querySelector('input').onchange = async (e) => { const on = e.target.checked; const r = await ctx.setParam(rv, rv.endsWith('_REV') ? (on ? -1 : 1) : on ? 1 : 0); if (!r.ok) Kit.done(r); e.target.checked = isRev(ctx, rv); }; b.appendChild(c); }
        list.appendChild(b); lim(i);
      }
      const place = (box, x, y) => { const p = (v) => `${Math.min(100, Math.max(0, (v - 1000) / 10))}%`; box.querySelector('i').style.left = x > 0 ? p(x) : '50%'; box.querySelector('i').style.bottom = y > 0 ? p(y) : '50%'; };
      SuUi.rcLive(ctx, (rc) => {
        seen = Date.now();
        bars.forEach((b, i) => b.set(rc[i] || 0));
        place(sl, rc[chan.RCMAP_YAW - 1], rc[chan.RCMAP_THROTTLE - 1]); place(sr, rc[chan.RCMAP_ROLL - 1], rc[chan.RCMAP_PITCH - 1]);
        if (cal) { cal.push(rc); bars.forEach((_, i) => lim(i)); }
      }, { every: true });

      const c = Kit.card({ title: t('su.rc.cal'), icon: 'checkSquare' });
      const step = h('<p class="su-lead"></p>'); const row = h('<div class="k-row"></div>'); c.body.append(step, row);
      let phase = 0;
      const start = Kit.btn(t('su.rc.start'), { icon: 'play', cls: 'primary', online: true }, async () => {
        if (!seen || Date.now() - seen > 3000 || !bars.some((b) => !b.classList.contains('off'))) { toast(t('su.rc.noSignal'), { type: 'err' }); return; }
        if (!(await SuUi.ask(t('su.rc.cal'), esc(t('su.rc.props')), { okText: t('su.start') }))) return;
        cal = new SuLogic.RcCal(16); phase = 1; paint();
      });
      const next = Kit.btn('', { icon: 'check', cls: 'primary' }, async () => {
        if (phase === 1) { phase = 2; paint(); return; }
        const r = cal.result();
        if (!r.count) { toast(t('su.rc.noMove'), { type: 'err' }); return; }
        if (r.suspect.length && !(await SuUi.ask(t('su.rc.cal'), esc(t('su.rc.suspect', { list: r.suspect.join(', ') })), { okText: t('su.rc.saveAnyway') }))) return;
        const w = await ctx.call('saveRcLimits', r.mins, r.maxs, r.trims);
        if (w.ok) { toast(t('pl.wroteN', { n: w.written }), { type: 'ok' }); end(); } else toast(t('pl.failed'), { type: 'err', sub: (w.failed || []).join(', ') || Planner.err(w) });
      });
      const stop = Kit.btn(t('common.cancel'), { icon: 'x' }, () => end());
      const end = () => { cal = null; phase = 0; paint(); bars.forEach((_, i) => lim(i)); };
      function paint() { step.textContent = [t('su.rc.s0'), t('su.rc.s1'), t('su.rc.s2')][phase]; start.classList.toggle('hidden', phase !== 0); next.classList.toggle('hidden', phase === 0); stop.classList.toggle('hidden', phase === 0); next.innerHTML = `${icon('check')}<span>${esc(phase === 1 ? t('su.rc.moved') : t('common.save'))}</span>`; }
      row.append(start, next, stop); paint();
      ctx.onParam(/^RC\d+_(MIN|MAX|TRIM)$/, (p) => { const i = Number(/\d+/.exec(p.name)[0]) - 1; if (bars[i] && !cal) lim(i); });

      const bind = Kit.card({ title: t('su.rc.bind'), icon: 'link', note: t('su.rc.bindD') });
      const br = h('<div class="k-row"></div>'); bind.body.appendChild(br);
      [['DSM2', 0], ['DSMX', 1], ['DSM8', 2]].forEach(([name, sub]) => br.appendChild(Kit.btn(name, { online: true }, async () => Kit.done(await ctx.command('START_RX_PAIR', [0, sub, 0, 0, 0, 0, 0]), t('su.rc.binding')))));
      el.append(c, sticks);
      const mapC = SuUi.fieldCard(ctx, { title: t('su.rc.map'), icon: 'swap', note: t('pl.reboot') }, ['RCMAP_ROLL', 'RCMAP_PITCH', 'RCMAP_THROTTLE', 'RCMAP_YAW', 'RCMAP_FORWARD', 'RCMAP_LATERAL', 'RC_PROTOCOLS', 'RSSI_TYPE'], { compact: true });
      const elev = SuUi.fieldCard(ctx, { title: 'Elevon', icon: 'layers' }, ['ELEVON_MIXING', 'ELEVON_REVERSE', 'ELEVON_CH1_REV', 'ELEVON_CH2_REV'], { compact: true });
      el.appendChild(SuUi.grid(bind, mapC, elev));
    }),
  });

  Planner.page({
    id: 'su-servo', section: 'setup', order: 7, icon: 'rows', title: 'su.servo', desc: 'su.servoD', group: 'su.gMandatory',
    when: SuUi.only(null, { params: ['SERVO1_FUNCTION', 'SERVO1_MIN'] }),
    mount: SuUi.mount('su-servo', (el, ctx) => {
      if (!ctx.hasParam('SERVO1_FUNCTION')) { el.appendChild(SuUi.missing()); return; }
      const n = ctx.param('SERVO_32_ENABLE') > 0 && ctx.hasParam('SERVO17_FUNCTION') ? 32 : 16;
      const c = Kit.card({ title: t('su.sv.outputs'), icon: 'rows' }); el.appendChild(c);
      const bars = servoTable(ctx, c.body, Array.from({ length: n }, (_, i) => i + 1));
      SuUi.servoLive(ctx, (v) => bars.forEach((b, k) => b.set(v[k - 1])));
      const more = SuUi.fieldCard(ctx, { title: t('su.settings'), icon: 'gear' }, ['SERVO_32_ENABLE', 'SERVO_RATE', 'SERVO_DSHOT_RATE', 'SERVO_DSHOT_ESC', 'SERVO_AUTO_TRIM', 'SERVO_GPIO_MASK'], { compact: true });
      if (more) el.appendChild(more);
    }),
  });

  // Çıkış tablosu: işlev, ters, en küçük / orta / en büyük + canlı çubuk → Map(no → çubuk)
  function servoTable(ctx, el, list) {
    const box = h(`<div class="su-svt"><div class="su-svh"><span>#</span><span>${esc(t('su.sv.pos'))}</span><span>${esc(t('su.sv.fn'))}</span><span>${esc(t('su.reverse'))}</span><span>${esc(t('su.sv.min'))}</span><span>${esc(t('su.sv.trim'))}</span><span>${esc(t('su.sv.max'))}</span></div></div>`);
    const bars = new Map();
    for (const i of list) {
      const P = (s) => `SERVO${i}_${s}`; if (!ctx.hasParam(P('FUNCTION'))) continue;
      const row = h(`<div class="su-svr" data-servo="${i}"><b>${i}</b></div>`);
      const b = SuUi.bar(''); bars.set(i, b); const lim = () => b.range(ctx.param(P('MIN')), ctx.param(P('MAX')), ctx.param(P('TRIM'))); lim(); ctx.onParam([P('MIN'), P('MAX'), P('TRIM')], lim);
      row.appendChild(b);
      const write = async (name, v, back) => { const r = await ctx.setParam(name, v); if (!r.ok) { Kit.done(r); back(); } else { row.classList.add('ok'); setTimeout(() => row.classList.remove('ok'), 900); } };
      const sel = h(`<select class="input" data-online title="${P('FUNCTION')}"></select>`);
      const vals = ((ctx.paramInfo(P('FUNCTION')) || {}).values || []);
      const show = () => { const cur = ctx.param(P('FUNCTION')); if (!sel.options.length) for (const v of vals) sel.add(new Option(`${v.value} · ${v.label}`, v.value)); if (![...sel.options].some((o) => Number(o.value) === cur)) sel.add(new Option(cur, cur)); sel.value = String(cur); row.classList.toggle('off', !cur); }; show();
      sel.onchange = () => write(P('FUNCTION'), Number(sel.value), show); ctx.onParam(P('FUNCTION'), show); row.appendChild(sel);
      const rev = h(`<label class="k-switch"><input type="checkbox" data-online><i></i></label>`); const ri = rev.querySelector('input'); const rs = () => { ri.checked = ctx.param(P('REVERSED')) === 1; }; rs(); ri.onchange = () => write(P('REVERSED'), ri.checked ? 1 : 0, rs); ctx.onParam(P('REVERSED'), rs); row.appendChild(rev);
      for (const s of ['MIN', 'TRIM', 'MAX']) { const x = h(`<input class="input" type="number" data-online min="800" max="2200" title="${P(s)}">`); const sh = () => { if (document.activeElement !== x) x.value = ctx.param(P(s)); }; sh(); x.onchange = () => { const v = Number(x.value); if (!(v >= 800 && v <= 2200)) { x.value = ctx.param(P(s)); toast(t('su.sv.range'), { type: 'err' }); return; } write(P(s), v, () => { x.value = ctx.param(P(s)); }); }; ctx.onParam(P(s), sh); row.appendChild(x); }
      box.appendChild(row);
    }
    el.appendChild(box);
    return bars;
  }
  SuUi.servoTable = servoTable;
})();
