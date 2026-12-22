'use strict';

// Canlı ayar araçları: PID grafiği (PID_TUNING + GCS_PID_MASK) ve titreşim filtresi (harmonik çentik) tepkisi
(() => {
  const U = CF2UI; const C = CF2; const G = 'cf2.g.tune';
  const c = (name) => ({ name, compact: true });
  const AXES = [[1, 'cf2.roll', 'RLL'], [2, 'cf2.pitch', 'PIT'], [3, 'cf2.yaw', 'YAW'], [4, 'cf2.accZ', null], [5, 'cf2.c.steer', null], [6, 'cf2.pid.landing', null]];
  const PID_MSG = 194;

  Planner.page({
    id: 'cf2pid', section: 'config', order: 30, icon: 'chart', group: G, title: 'cf2.p.pid', when: (v, S) => U.ardu(v) && (!S.params.size || S.params.has('GCS_PID_MASK')),
    mount(el, ctx) {
      U.needParams(ctx, el);
      const refresh = Kit.needOnline(ctx, el);
      let axis = U.kind(ctx.vehicle, ctx) === 'rover' ? 5 : 1; let rate = 20; let orig = null; const buf = { t: [], d: [], a: [] };
      const labels = () => { const b = ((ctx.paramInfo('GCS_PID_MASK') || {}).bits || []).map((x) => x.bit + 1); return AXES.filter(([n]) => (b.length ? b.includes(n) : n <= 4)); };
      const bar = h('<div class="cf2-bar"></div>'); el.appendChild(bar);
      const pick = h('<span></span>'); const pause = Kit.btn(t('cf2.pid.pause'), { icon: 'pause' }, () => { const on = !ch1.paused; ch1.pause(on); ch2.pause(on); pause.querySelector('span').textContent = t(on ? 'cf2.pid.resume' : 'cf2.pid.pause'); });
      const rsel = h(`<select class="input cf2-rate" data-online>${[10, 20, 50].map((r) => `<option value="${r}" ${r === rate ? 'selected' : ''}>${r} Hz</option>`).join('')}</select>`);
      rsel.onchange = () => { rate = Number(rsel.value); start(); };
      bar.append(pick, rsel, h('<span class="spacer"></span>'), pause, Kit.btn('CSV', { icon: 'download' }, () => Kit.saveText(U.saveAs(ctx, '-pid.csv'), `${ch1.toCsv()}\n\n${ch2.toCsv()}`, ['csv'])));
      const c1 = Kit.card({ title: t('cf2.pid.track'), icon: 'chart' }); const c2 = Kit.card({ title: t('cf2.pid.terms'), icon: 'layers' });
      const b1 = h('<div></div>'); const b2 = h('<div></div>'); const stats = h('<div class="k-stats cf2-pidstats"></div>'); c1.body.append(b1, stats); c2.body.appendChild(b2); el.append(c1, c2);
      const ch1 = new Kit.Chart(b1, { window: 15, height: 250 }); const ch2 = new Kit.Chart(b2, { window: 15, height: 190 });
      ch1.addSeries({ key: 'd', name: t('cf2.pid.desired'), color: '#f59e0b' }); ch1.addSeries({ key: 'a', name: t('cf2.pid.achieved'), color: '#22d3ee' });
      for (const [k, col] of [['P', '#34d399'], ['I', '#a78bfa'], ['D', '#f472b6'], ['FF', '#60a5fa']]) ch2.addSeries({ key: k, name: k, color: col });
      const gains = h('<div></div>'); el.appendChild(gains); let form = null;
      const reset = () => { ch1.clear(); ch2.clear(); buf.t = []; buf.d = []; buf.a = []; };
      const paintPick = () => { pick.replaceChildren(U.seg(labels().map(([n, k]) => [n, t(k)]), axis, (v) => { axis = Number(v); reset(); start(); if (form) form.rebuild(); })); };
      async function start() {
        if (!ctx.online || !ctx.hasParam('GCS_PID_MASK')) return;
        const cur = Number(ctx.param('GCS_PID_MASK')); if (orig === null) orig = cur;
        const want = 2 ** (axis - 1);
        if (Math.floor(cur / want) % 2 !== 1) { const r = await ctx.setParam('GCS_PID_MASK', want); if (!r.ok) { Kit.done(r); return; } }
        ctx.command('MAV_CMD_SET_MESSAGE_INTERVAL', [PID_MSG, 1e6 / rate]).catch(() => {});
      }
      ctx.onMessage('PID_TUNING', (m) => {
        const f = m.fields; if (f.axis !== axis) return; const now = m.t || Date.now();
        ch1.push('d', now, f.desired); ch1.push('a', now, f.achieved); for (const k of ['P', 'I', 'D', 'FF']) ch2.push(k, now, f[k]);
        buf.t.push(now); buf.d.push(f.desired); buf.a.push(f.achieved); if (buf.t.length > 600) for (const k of ['t', 'd', 'a']) buf[k].splice(0, 100);
        buf.last = f;
      }, { every: true });
      const drawStats = () => { const s = C.trackStats(buf.t.slice(-300), buf.d.slice(-300), buf.a.slice(-300)); const f = buf.last || {}; stats.replaceChildren(Kit.stat(t('cf2.pid.rms'), s ? Kit.num(s.rms, 2) : '—'), Kit.stat(t('cf2.pid.lag'), s && s.lag !== null && buf.t.length >= 40 ? Math.round(s.lag) : '—', 'ms'), Kit.stat(t('cf2.pid.srate'), Kit.num(f.SRate, 1)), Kit.stat(t('cf2.pid.pdmod'), Kit.num(f.PDmod, 2))); };
      drawStats(); ctx.interval(drawStats, 500);
      form = Kit.paramForm(ctx, gains, () => {
        const a = AXES.find(([n]) => n === axis); let names = [];
        if (a[2]) names = ['P', 'I', 'D', 'FF', 'IMAX', 'FLTT', 'FLTE', 'FLTD'].flatMap((k) => { const n = C.resolve(`RATE_${a[2]}_${k}`, ctx.hasParam); return n ? [n] : []; });
        if (a[2] && !names.length) names = ctx.paramNames().filter((n) => new RegExp(`^${{ RLL: 'RLL', PIT: 'PTCH', YAW: 'YAW' }[a[2]]}(_RATE|2SRV)_`).test(n));
        if (axis === 4) names = U.names(ctx, ['ACCZ_P', 'ACCZ_I', 'ACCZ_D', 'ACCZ_IMAX']);
        if (axis === 5) names = ctx.paramNames().filter((n) => /^(ATC_STR_RAT|STEER2SRV)_/.test(n));
        return names.length ? [{ title: t('cf2.pid.gains', { a: t(a[1]) }), icon: 'edit', params: names.map(c) }] : [];
      }, { columns: false, emptyNote: false });
      form.el.querySelectorAll('.k-note').forEach((x) => x.remove());
      gains.querySelector('.k-note')?.remove();
      paintPick(); refresh(); start();
      ctx.on('paramlist', () => { paintPick(); start(); }); ctx.on('online', () => start());
      return () => { ch1.destroy(); ch2.destroy(); if (ctx.online && orig !== null) { ctx.call('setParam', 'GCS_PID_MASK', orig).catch(() => {}); ctx.command('MAV_CMD_SET_MESSAGE_INTERVAL', [PID_MSG, 0]).catch(() => {}); } };
    },
  });

  Planner.page({
    id: 'cf2notch', section: 'config', order: 35, icon: 'signal', group: G, title: 'cf2.p.notch', when: (v, S) => U.ardu(v) && (!S.params.size || S.params.has('INS_HNTCH_ENABLE')),
    mount(el, ctx) {
      U.needParams(ctx, el);
      let set = 'INS_HNTCH_'; let thr = 0.35; let form = null;
      const bar = h('<div class="cf2-bar"></div>'); const wrap = h('<div class="cf2-notch"></div>'); el.append(bar, wrap);
      const left = h('<div></div>'); const card = Kit.card({ title: t('cf2.n.response'), icon: 'chart' }); wrap.append(card, left);
      const box = h('<div></div>'); const ctl = h(`<div class="cf2-thr"><label><span>${esc(t('cf2.n.throttle'))}</span><input type="range" min="0.05" max="1" step="0.01" value="${thr}"><output></output></label><label><span>${esc(t('cf2.n.sample'))}</span><select class="input">${[1000, 2000, 4000, 8000].map((x) => `<option value="${x}">${x / 1000} kHz</option>`).join('')}</select></label></div>`);
      const stats = h('<div class="k-stats"></div>'); card.body.append(ctl, box, stats);
      const ch = new Kit.Chart(box, { height: 330, xFormat: (x) => `${Math.round(x)} Hz` });
      const val = (n, d) => { const p = form && form.pending; const v = p && p.has(n) ? p.get(n) : ctx.param(n); return v === undefined ? d : Number(v); };
      const rate = ctl.querySelector('select'); const slider = ctl.querySelector('input'); const out = ctl.querySelector('output');
      rate.value = String(1000 * 2 ** val('INS_GYRO_RATE', 0)); rate.onchange = () => draw(); slider.oninput = () => { thr = Number(slider.value); draw(); };
      function draw() {
        const fs = Number(rate.value) || 1000; const mode = val(`${set}MODE`, 0); const base = val(`${set}FREQ`, 0);
        const on = val(`${set}ENABLE`, 0) > 0 && base > 0;
        slider.closest('label').classList.toggle('hidden', mode !== 1); out.textContent = `${Math.round(thr * 100)} %`;
        const freq = mode === 1 ? C.throttleFreq(base, val(`${set}REF`, 0), thr, val(`${set}FM_RAT`, 1)) : base;
        const n = on ? C.harmonicNotch(fs, { freq, bw: val(`${set}BW`, 0), att: val(`${set}ATT`, 0), harmonics: val(`${set}HMNCS`, 1), opts: val(`${set}OPTS`, 0) }) : { filters: [], centers: [] };
        const extra = []; if (val('INS_NOTCH_ENABLE', 0) && val('INS_NOTCH_FREQ', 0) > val('INS_NOTCH_BW', 0) / 2) { const q = C.notchQ(val('INS_NOTCH_FREQ'), val('INS_NOTCH_BW'), val('INS_NOTCH_ATT')); extra.push(C.notch(fs, val('INS_NOTCH_FREQ'), q.A, q.Q)); }
        const gyro = val('INS_GYRO_FILTER', 0); const lp = gyro > 0 ? [C.lowpass2(fs, gyro)] : [];
        const max = Math.min(fs * 0.49, 500);
        const a = C.response([...n.filters, ...extra], fs, max); const b = C.response([...n.filters, ...extra, ...lp], fs, max);
        ch.setSeries([{ key: 'n', name: t('cf2.n.notch'), unit: 'dB', color: '#22d3ee', x: a.x, y: a.gain }, { key: 't', name: t('cf2.n.total'), unit: 'dB', color: '#a78bfa', x: b.x, y: b.gain }, { key: 'p', name: t('cf2.n.phase'), unit: '°', color: '#f59e0b', axis: 'r', x: b.x, y: b.phase }]);
        ch.marks = n.centers.map((x) => ({ x, label: `${Math.round(x)}`, color: Kit.css('--text-3') })); ch.dirty = true;
        const at = (r, hz) => { const i = r.x.findIndex((x) => x >= hz); return i < 0 ? NaN : i; }; const i20 = at(b, 20);
        stats.replaceChildren(Kit.stat(t('cf2.n.center'), on ? Kit.num(freq, 0) : '—', 'Hz'), Kit.stat(t('cf2.n.count'), String(n.filters.length + extra.length)), Kit.stat(t('cf2.n.lag20'), Kit.num(b.phase[i20], 1), '°'), Kit.stat(t('cf2.n.delay'), Kit.num((-b.phase[i20] / 360 / 20) * 1000, 2), 'ms'));
      }
      const has2 = () => ctx.paramNames().some((n) => n.startsWith('INS_HNTC2_'));
      const pick = () => bar.replaceChildren(...(has2() ? [U.seg([['INS_HNTCH_', t('cf2.n.first')], ['INS_HNTC2_', t('cf2.n.second')]], set, (v) => { set = v; form.pending.clear(); form.rebuild(); form.pending.changed(); })] : []));
      form = Kit.paramForm(ctx, left, () => [{ title: t('cf2.n.settings'), icon: 'gear', params: [...['ENABLE', 'MODE', 'FREQ', 'BW', 'ATT', 'REF', 'FM_RAT', 'HMNCS', 'OPTS'].map((k) => set + k), 'INS_GYRO_FILTER', 'INS_GYRO_RATE', 'INS_NOTCH_ENABLE', 'INS_NOTCH_FREQ', 'INS_NOTCH_BW', 'INS_NOTCH_ATT'].map(c) }], { staged: true, columns: false, emptyNote: false });
      const changed = form.pending.changed; form.pending.changed = () => { changed(); draw(); };
      ctx.onParam(/^INS_(H?NT|GYRO)/, () => draw()); ctx.on('paramlist', () => { pick(); rate.value = String(1000 * 2 ** val('INS_GYRO_RATE', 0)); draw(); });
      pick(); draw();
      return () => ch.destroy();
    },
  });
})();
