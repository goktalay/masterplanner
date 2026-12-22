'use strict';

// İlk uçuş parametreleri (Mission Planner: ConfigInitialParams + InitialParamsCalculator)
(() => {
  Planner.page({
    id: 'su-initparams', section: 'setup', order: 3, icon: 'bolt', title: 'su.initparams', desc: 'su.initparamsD', group: 'su.gMandatory',
    when: SuUi.only(['copter', 'vtol', 'plane'], { params: ['ATC_RAT_RLL_P', 'Q_A_RAT_RLL_P'] }),
    mount: SuUi.mount('su-initparams', (el, ctx) => {
      const plane = ctx.hasParam('Q_A_RAT_RLL_P');
      const major = Number(String((ctx.vehicle && ctx.vehicle.version) || '4').split('.')[0]) || 4;
      const env = { plane, major, has: ctx.hasParam };
      const key = `su-init-${ctx.connection.id}`;
      let o = { prop: 9, cells: 4, chem: 'lipo', cellMax: 4.2, cellMin: 3.3, tmotor: false, suggested: true };
      const form = Kit.card({ title: t('su.ip.vehicle'), icon: 'gear' });
      form.body.innerHTML = `<div class="su-form"><label>${esc(t('su.ip.prop'))}<span class="unit-wrap"><input class="input" name="prop" type="number" min="1" max="60" step="0.1"><span>inch</span></span></label>
        <label>${esc(t('su.ip.chem'))}<select class="input" name="chem"><option value="lipo">LiPo</option><option value="lipohv">LiPo HV</option><option value="liion">Li-ion</option><option value="own">${esc(t('su.ip.own'))}</option></select></label>
        <label>${esc(t('su.ip.cells'))}<span class="unit-wrap"><input class="input" name="cells" type="number" min="1" max="24" step="1"><span>S</span></span></label>
        <label>${esc(t('su.ip.cellMax'))}<span class="unit-wrap"><input class="input" name="cellMax" type="number" step="0.01"><span>V</span></span></label>
        <label>${esc(t('su.ip.cellMin'))}<span class="unit-wrap"><input class="input" name="cellMin" type="number" step="0.01"><span>V</span></span></label></div>
        <label class="check"><input type="checkbox" name="tmotor"><span>${esc(t('su.ip.tmotor'))}<small>${esc(t('su.ip.tmotorD'))}</small></span></label>
        ${!plane && major >= 4 ? `<label class="check"><input type="checkbox" name="suggested"><span>${esc(t('su.ip.suggested'))}<small>${esc(t('su.ip.suggestedD'))}</small></span></label>` : ''}`;
      const out = Kit.card({ title: t('su.ip.compare'), icon: 'rows' });
      el.append(SuUi.grid(form, out)); el.querySelector('.k-grid').classList.add('su-split');
      const off = new Set();
      const f = (n) => form.body.querySelector(`[name=${n}]`);
      function toForm() { for (const n of ['prop', 'cells', 'cellMax', 'cellMin', 'chem']) f(n).value = o[n]; for (const n of ['tmotor', 'suggested']) if (f(n)) f(n).checked = !!o[n]; }
      function paint() {
        const res = SuLogic.initialParams(o, env);
        for (const n of ['prop', 'cells']) f(n).classList.toggle('bad', !(o[n] > 0));
        out.body.innerHTML = '';
        if (!res) { out.body.appendChild(Kit.note(t('su.ip.invalid'), { type: 'warn', icon: 'alert' })); return; }
        const rows = res.filter((r) => ctx.hasParam(r.name)).map((r) => ({ ...r, cur: ctx.param(r.name) })).map((r) => ({ ...r, same: Math.abs(r.cur - r.value) <= 1e-5 * Math.max(1, Math.abs(r.value)) }));
        const change = rows.filter((r) => !r.same);
        const btn = Kit.btn('', { icon: 'upload', cls: 'primary', online: true }, async () => {
          const list = change.filter((r) => !off.has(r.name)).map((r) => [r.name, r.value]);
          const r = await SuUi.writeAll(ctx, list);
          ctx.save(key, o); paint();
          if (SuUi.wrote(r)) await SuUi.askReboot(ctx);
        });
        const label = () => { const n = change.filter((r) => !off.has(r.name)).length; btn.innerHTML = `${icon('upload')}<span>${esc(t('pl.writeN', { n }))}</span>`; btn.classList.toggle('hidden', !n); };
        out.body.appendChild(Kit.table({
          cols: [{ title: '', width: '34px', get: (r) => { if (r.same) return h(`<span class="su-okv">${icon('check')}</span>`); const c = h(`<input type="checkbox" ${off.has(r.name) ? '' : 'checked'}>`); c.onchange = () => { if (c.checked) off.delete(r.name); else off.add(r.name); label(); }; return c; } },
            { title: t('su.param'), get: (r) => h(`<span title="${esc((ctx.paramInfo(r.name) || {}).displayName || '')}"><code>${esc(r.name)}</code></span>`) },
            { title: t('su.current'), num: true, get: (r) => Kit.round(r.cur) }, { title: t('su.new'), num: true, get: (r) => h(`<b class="${r.same ? '' : 'su-newv'}">${Kit.round(r.value)}</b>`) }],
          rows, empty: t('pl.noParams') }));
        const row = h('<div class="k-row su-mt"></div>'); row.append(btn); out.body.appendChild(row); label();
        if (!change.length) out.body.appendChild(Kit.note(t('su.ip.same'), { type: 'ok', icon: 'check' }));
        ctx.refresh();
      }
      form.body.addEventListener('input', (e) => {
        const n = e.target.name;
        if (n === 'chem') { o.chem = e.target.value; const c = SuLogic.CHEM[o.chem]; if (c) { [o.cellMax, o.cellMin] = c; } toForm(); } else if (e.target.type === 'checkbox') o[n] = e.target.checked; else { o[n] = Number(e.target.value); if (/^cellM/.test(n)) { o.chem = 'own'; f('chem').value = 'own'; } }
        paint();
      });
      // İlk uçuştan sonra
      const mot = plane ? 'Q_M_THST_HOVER' : 'MOT_THST_HOVER';
      const after = Kit.card({ title: t('su.ip.after'), icon: 'flag', note: t('su.ip.afterD'), actions: [SuUi.link('https://ardupilot.org/copter/docs/tuning-process-instructions.html')] });
      if (ctx.hasParam(mot)) {
        const paintAfter = () => {
        after.body.innerHTML = ''; const hover = ctx.param(mot);
        const rows = SuLogic.afterFlight(hover, env).filter((r) => ctx.hasParam(r.name));
        after.body.append(h(`<p class="su-kv"><code>${mot}</code> = <b>${Kit.round(hover)}</b> → ${rows.map((r) => `<code>${esc(r.name)}</code> <b>${Kit.round(r.value)}</b>`).join(', ')}</p>`), Kit.btn(t('su.ip.afterBtn'), { icon: 'upload', online: true }, async () => { if (await SuUi.ask(t('su.ip.after'), esc(t('su.ip.afterQ')), { okText: t('su.ip.afterBtn') })) SuUi.wrote(await SuUi.writeAll(ctx, rows.map((r) => [r.name, r.value]))); }));
        ctx.refresh(); };
        paintAfter(); ctx.onParam(mot, paintAfter); after.classList.add('su-mt'); el.appendChild(after);
      }
      toForm(); paint();
      ctx.load(key).then((v) => { if (v) { o = { ...o, ...v }; toForm(); paint(); } });
    }),
  });
})();
