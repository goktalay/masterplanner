'use strict';

// Rüzgâr ve arıza benzetimi: SIM_* parametreleri. Yalnız benzetimdeki araçta bulunurlar. Aynı işin ArduPilot sürümlerine göre
// değişen adları birlikte tanınır (ör. SIM_GPS_DISABLE ↔ SIM_GPS1_ENABLE).
(() => {
  // tür: num (kaydırıcı) | on (değer: arıza açık) | motors | pick
  const GROUPS = [
    { title: 'sm.fail.wind', icon: 'cloud', items: [
      { k: 'windSpd', names: ['SIM_WIND_SPD'], min: 0, max: 30, step: 0.5, unit: 'm/s', norm: 0 }, { k: 'windDir', names: ['SIM_WIND_DIR'], min: 0, max: 359, step: 1, unit: '°' },
      { k: 'windTurb', names: ['SIM_WIND_TURB', 'SIM_WIND_T'], min: 0, max: 10, step: 0.1, unit: 'm/s', norm: 0 }] },
    { title: 'sm.fail.gps', icon: 'crosshair', items: [
      { k: 'gpsOff', names: ['SIM_GPS_DISABLE'], on: 1, norm: 0 }, { k: 'gpsOff', names: ['SIM_GPS1_ENABLE'], on: 0, norm: 1 }, { k: 'gps2Off', names: ['SIM_GPS2_ENABLE'], on: 0, own: true },
      { k: 'sats', names: ['SIM_GPS1_NUMSATS', 'SIM_GPS_NUMSATS'], min: 0, max: 20, step: 1, norm: 10 },
      { k: 'glitchN', names: ['SIM_GPS1_GLTCH_X', 'SIM_GPS_GLITCH_X'], min: -100, max: 100, step: 1, unit: 'm', scale: 1 / 111320, norm: 0 }, { k: 'glitchE', names: ['SIM_GPS1_GLTCH_Y', 'SIM_GPS_GLITCH_Y'], min: -100, max: 100, step: 1, unit: 'm', scale: 1 / 111320, norm: 0 }] },
    { title: 'sm.fail.power', icon: 'bolt', items: [
      { k: 'batt', names: ['SIM_BATT_VOLTAGE'], min: 6, max: 52, step: 0.1, unit: 'V' }, { k: 'motors', names: ['SIM_ENGINE_FAIL'], motors: true, norm: 0 },
      { k: 'motorMul', names: ['SIM_ENGINE_MUL'], min: 0, max: 1, step: 0.05, norm: 1 }] },
    { title: 'sm.fail.sensors', icon: 'gauge', items: [
      { k: 'mag1', names: ['SIM_MAG1_FAIL'], on: 1, norm: 0 }, { k: 'mag2', names: ['SIM_MAG2_FAIL'], on: 1, norm: 0 }, { k: 'mag3', names: ['SIM_MAG3_FAIL'], on: 1, norm: 0 },
      { k: 'baro', names: ['SIM_BARO_DISABLE'], on: 1, norm: 0 }, { k: 'baro2', names: ['SIM_BAR2_DISABLE'], on: 1, norm: 0 },
      { k: 'arspd', names: ['SIM_ARSPD_FAIL'], min: 0, max: 100, step: 1, unit: 'm/s', norm: 0 }, { k: 'vibe', names: ['SIM_ACC1_RND'], min: 0, max: 20, step: 0.5, unit: 'm/s²', norm: 0 }, { k: 'gyro', names: ['SIM_GYR1_RND'], min: 0, max: 30, step: 0.5, unit: '°/s', norm: 0 }] },
    { title: 'sm.fail.control', icon: 'signal', items: [{ k: 'rc', names: ['SIM_RC_FAIL'], pick: [[0, 'sm.fail.rc0'], [1, 'sm.fail.rc1'], [2, 'sm.fail.rc2']], norm: 0 }, { k: 'speedup', names: ['SIM_SPEEDUP'], min: 0.5, max: 20, step: 0.5, unit: '×', norm: 1 }] },
  ];
  const r6 = (v) => Math.round(v * 1e6) / 1e6;

  function mount(el, ctx) {
    const online = Kit.needOnline(ctx, el, { banner: false });
    const body = h('<div></div>'); el.appendChild(body);
    let base = {}; // sayfa açıldığındaki değerler

    async function write(name, v, row) {
      const r = await ctx.setParam(name, v);
      if (row) row.classList.toggle('bad', !r.ok);
      if (!r.ok) toast(t('pl.writeFailed', { name }), { type: 'err', sub: Planner.err(r) });
      return r.ok;
    }
    function item(it, name) {
      const row = h(`<div class="sm-fr" data-param="${esc(name)}"><div><b>${esc(t(`sm.f.${it.k}`))}</b><code>${esc(name)}</code></div><div class="sm-fc"></div></div>`);
      const c = row.querySelector('.sm-fc'); let show;
      if (it.on !== undefined) {
        const sw = h('<label class="k-switch"><input type="checkbox" data-online><i></i></label>'); const i = sw.querySelector('input');
        i.onchange = async () => { await write(name, i.checked ? it.on : it.on ? 0 : 1, row); show(ctx.param(name)); };
        show = (v) => { i.checked = (Number(v) !== 0) === (it.on !== 0); row.classList.toggle('active', i.checked && (!it.own || Number(base[name]) !== 0)); };
        c.appendChild(sw);
      } else if (it.pick) {
        const sel = h(`<select class="input" data-online>${it.pick.map(([v, k]) => `<option value="${v}">${esc(t(k))}</option>`).join('')}</select>`);
        sel.onchange = async () => { await write(name, Number(sel.value), row); show(ctx.param(name)); };
        show = (v) => { sel.value = String(v); row.classList.toggle('active', Number(v) !== it.norm); };
        c.appendChild(sel);
      } else if (it.motors) {
        const w = h(`<div class="sm-motors">${Array.from({ length: 8 }, (_, i) => `<button type="button" data-online data-m="${i}">${i + 1}</button>`).join('')}</div>`);
        w.onclick = async (e) => { const b = e.target.closest('button'); if (!b || b.disabled) return; const mask = Number(ctx.param(name)) || 0; const next = mask ^ (1 << Number(b.dataset.m)); if (next && Number(ctx.param('SIM_ENGINE_MUL')) === 1) await write('SIM_ENGINE_MUL', 0); await write(name, next, row); show(ctx.param(name)); };
        show = (v) => { w.querySelectorAll('button').forEach((b) => b.classList.toggle('on', !!((Number(v) >> Number(b.dataset.m)) & 1))); row.classList.toggle('active', Number(v) !== 0); };
        c.appendChild(w);
      } else {
        const k = it.scale || 1;
        const w = h(`<div class="k-num"><input type="range" data-online min="${it.min}" max="${it.max}" step="${it.step}" tabindex="-1"><span class="unit-wrap"><input class="input" type="number" step="any" data-online><span>${esc(it.unit || '')}</span></span></div>`);
        const [r, n] = [w.querySelector('[type=range]'), w.querySelector('[type=number]')];
        r.oninput = () => { n.value = r.value; };
        r.onchange = () => write(name, r6(Number(r.value) * k) || 0, row).then(() => show(ctx.param(name)));
        n.onchange = () => { if (n.value !== '') write(name, it.scale ? Number(n.value) * k : Number(n.value), row).then(() => show(ctx.param(name))); else show(ctx.param(name)); };
        show = (v) => { const x = Math.round((Number(v) / k) * 100) / 100; r.value = x; if (document.activeElement !== n) n.value = x; row.classList.toggle('active', it.norm !== undefined && Math.abs(Number(v) - (it.k === 'sats' ? base[name] ?? it.norm : it.norm)) > 1e-7); };
        c.appendChild(w);
      }
      show(ctx.param(name));
      ctx.onParam(name, () => show(ctx.param(name)));
      return row;
    }

    function build() {
      body.innerHTML = '';
      const all = ctx.paramNames().filter((n) => n.startsWith('SIM_')).sort();
      if (!all.length) {
        const n = Kit.note(t('sm.fail.none'), { icon: 'info' });
        body.append(n, Kit.btn(t('sm.sim.title'), { icon: 'monitor', cls: 'primary' }, () => ctx.open('smsim')));
        return;
      }
      base = Object.fromEntries(all.map((n) => [n, ctx.param(n)]));
      const grid = h('<div class="sm-fgrid"></div>');
      for (const g of GROUPS) {
        const list = g.items.map((it) => [it, it.names.find((n) => ctx.hasParam(n))]).filter((x) => x[1]);
        if (!list.length) continue;
        const card = Kit.card({ title: t(g.title), icon: g.icon });
        for (const [it, name] of list) card.body.appendChild(item(it, name));
        grid.appendChild(card);
      }
      // Anlık itme: SIM_SHOVE_* süre yazılınca bir kez uygulanır
      if (ctx.hasParam('SIM_SHOVE_TIME') && ctx.hasParam('SIM_SHOVE_X')) {
        const card = Kit.card({ title: t('sm.fail.shove'), icon: 'move' });
        const a = SmUI.input(10, 'type="number" step="1" data-online'); const ms = SmUI.input(500, 'type="number" step="100" min="50" max="10000" data-online');
        const u = (i, s) => { const w = h(`<span class="unit-wrap"><span>${s}</span></span>`); w.prepend(i); return w; };
        const row = h('<div class="sm-ownrow"></div>');
        const push = (x, y) => async () => { const f = Number(a.value) || 0; if (await write('SIM_SHOVE_X', x * f) && await write('SIM_SHOVE_Y', y * f)) await write('SIM_SHOVE_TIME', Math.round(Number(ms.value)) || 500); };
        row.append(SmUI.field(t('sm.fail.accel'), u(a, 'm/s²')), SmUI.field(t('sm.fail.time'), u(ms, 'ms')));
        const dirs = h('<div class="k-row"></div>');
        dirs.append(Kit.btn(t('sm.fail.fwd'), { icon: 'up', online: true }, push(1, 0)), Kit.btn(t('sm.fail.backw'), { icon: 'up', cls: 'sm-r180', online: true }, push(-1, 0)), Kit.btn(t('sm.fail.right'), { icon: 'up', cls: 'sm-r90', online: true }, push(0, 1)), Kit.btn(t('sm.fail.left'), { icon: 'up', cls: 'sm-r270', online: true }, push(0, -1)));
        card.body.append(row, dirs); grid.appendChild(card);
      }
      const reset = Kit.btn(t('sm.fail.reset'), { icon: 'undo', cls: 'primary', online: true }, async () => {
        let n = 0;
        for (const g of GROUPS) for (const it of g.items) { const name = it.names.find((x) => ctx.hasParam(x)); if (!name || it.norm === undefined || it.k === 'speedup') continue; const want = it.k === 'sats' ? base[name] : it.norm; if (Math.abs(Number(ctx.param(name)) - want) > 1e-7 && await write(name, want)) n++; }
        for (const name of ['SIM_GPS2_ENABLE']) if (Number(base[name]) && !Number(ctx.param(name)) && await write(name, base[name])) n++;
        if (ctx.hasParam('SIM_BATT_VOLTAGE') && Number(ctx.param('SIM_BATT_VOLTAGE')) !== Number(base.SIM_BATT_VOLTAGE) && await write('SIM_BATT_VOLTAGE', base.SIM_BATT_VOLTAGE)) n++;
        toast(t('pl.wroteN', { n }), { type: 'ok' });
      });
      const bar = h('<div class="k-row sm-topbar"></div>'); bar.append(reset);
      // Bütün SIM_* parametreleri
      const allCard = Kit.card({ title: t('sm.fail.all', { n: all.length }), icon: 'rows' });
      const q = SmUI.input('', `type="search" placeholder="SIM_…" spellcheck="false" aria-label="SIM_"`); const list = h('<div class="sm-simlist"></div>');
      const fill = () => { list.innerHTML = ''; const s = q.value.trim().toUpperCase(); for (const n of all.filter((x) => x.includes(s)).slice(0, 400)) { const r = h(`<label><code>${esc(n)}</code><input class="input" type="number" step="any" data-online></label>`); const i = r.querySelector('input'); const show = () => { if (document.activeElement !== i) i.value = Number(Number(ctx.param(n)).toPrecision(7)); }; i.onchange = async () => { if (i.value !== '') await write(n, Number(i.value), r); i.blur(); show(); }; r.show = show; r.dataset.n = n; show(); list.appendChild(r); } online(); };
      q.oninput = fill;
      allCard.body.append(q, list);
      body.append(bar, grid, allCard);
      fill();
    }
    ctx.onParam(/^SIM_/, (p) => { const r = body.querySelector(`.sm-simlist label[data-n="${CSS.escape(p.name)}"]`); if (r) r.show(); });
    let key = '';
    const maybe = () => { const k = ctx.paramNames().filter((n) => n.startsWith('SIM_')).length; if (String(k) !== key) { key = String(k); build(); online(); } };
    maybe();
    ctx.on('paramlist', () => { key = ''; maybe(); });
  }
  Planner.page({ id: 'smfail', section: 'sim', order: 2, icon: 'bolt', title: 'sm.fail.title', desc: 'sm.fail.desc', mount });
})();
