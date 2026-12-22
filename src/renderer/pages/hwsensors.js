'use strict';

// Algılayıcılar: pusula–motor girişimi, mesafe ölçer, hava hızı, optik akış ve PX4Flow görüntüsü
// (Mission Planner: ConfigCompassMot, ConfigHWRangeFinder, ConfigHWAirspeed, ConfigHWOptFlow, ConfigHWPX4Flow)
(() => {
  const { G, when, stats, done, row } = HwUi;
  const CAL = 241;

  Planner.page({
    id: 'hw-compassmot', section: 'setup', order: 212, icon: 'chart', title: 'hw.cmot', desc: 'hw.cmotD', group: G, when: (v, S) => HwUi.when('COMPASS_USE')(v, S) && (!v.type || /copter|heli|quad|hexa|octo/i.test(`${v.vehicle || ''}${v.firmware || ''}`)),
    mount(el, ctx) {
      let running = false; let start = 0; let peak = 0;
      const live = stats([['i', t('hw.cm.interf'), '%'], ['thr', t('hw.cm.thr'), '%'], ['a', t('hw.current'), 'A'], ['x', 'X', ''], ['y', 'Y', ''], ['z', 'Z', '']]);
      const verdict = h('<div></div>');
      const ch = Kit.card({ title: t('hw.cm.chart'), icon: 'chart' }); const box = h('<div></div>'); ch.body.append(live, box);
      const chart = new Kit.Chart(box, { height: 320, xFormat: (x) => `${(x / 10).toFixed(0)}%`, yMin: 0 });
      chart.addSeries({ key: 'i', name: t('hw.cm.interf'), unit: '%' }); chart.addSeries({ key: 'a', name: t('hw.current'), unit: 'A', axis: 'r', color: Kit.PALETTE[1] });
      const pts = new Map();
      const log = h('<div class="hw-log"></div>');
      const finish = async () => { if (!running) return; running = false; paint(); await ctx.send('COMMAND_ACK', { command: 0, result: 0 }); verdict.replaceChildren(peak ? Kit.note(t(peak < 30 ? 'hw.cm.good' : peak < 60 ? 'hw.cm.mid' : 'hw.cm.bad', { n: Math.round(peak) }), { type: peak < 30 ? 'ok' : peak < 60 ? 'warn' : 'err', icon: 'chart' }) : ''); };
      const go = Kit.btn(t('hw.start'), { icon: 'play', cls: 'primary', online: true }, async () => {
        if (!(await confirmBox(t('hw.cmot'), esc(t('hw.cm.warn')), { okText: t('hw.start'), danger: true }))) return;
        const r = await ctx.command(CAL, [0, 0, 0, 0, 0, 1, 0], { timeoutMs: 5000 }); if (!r.ok) { done(r); return; }
        pts.clear(); peak = 0; verdict.innerHTML = ''; log.textContent = ''; running = true; start = Date.now(); paint();
      });
      const stop = Kit.btn(t('hw.finish'), { icon: 'stop', cls: 'danger' }, finish);
      const c = Kit.card({ title: t('hw.cmot'), icon: 'alert' });
      c.body.append(Kit.note(t('hw.cm.how'), { type: 'warn', icon: 'alert' }), row(go, stop), log);
      const paint = () => { go.classList.toggle('hidden', running); stop.classList.toggle('hidden', !running); };
      paint(); el.append(c, verdict, ch);
      const p = h('<div></div>'); el.appendChild(p); Kit.needOnline(ctx, el);
      ctx.onMessage('COMPASSMOT_STATUS', (m) => {
        const f = m.fields; live.set('i', Kit.num(f.interference, 0)); live.set('thr', Kit.num(f.throttle / 10, 0)); live.set('a', Kit.num(f.current, 1)); live.set('x', Kit.num(f.CompensationX, 2)); live.set('y', Kit.num(f.CompensationY, 2)); live.set('z', Kit.num(f.CompensationZ, 2));
        peak = Math.max(peak, f.interference); pts.set(Math.round(f.throttle), [f.interference, f.current]);
        const xs = [...pts.keys()].sort((a, b) => a - b);
        chart.setSeries([{ key: 'i', name: t('hw.cm.interf'), unit: '%', x: xs, y: xs.map((k) => pts.get(k)[0]) }, { key: 'a', name: t('hw.current'), unit: 'A', axis: 'r', color: Kit.PALETTE[1], x: xs, y: xs.map((k) => pts.get(k)[1]) }]);
      });
      ctx.on('text', (m) => { if (running || Date.now() - start < 5000) { log.textContent = `${log.textContent}${m.text}\n`.split('\n').slice(-7).join('\n'); if (/calibration successful|calibration failed/i.test(m.text)) finish(); } });
      return () => { if (running) ctx.send('COMMAND_ACK', { command: 0, result: 0 }); chart.destroy(); };
    },
  });

  /** Canlı değer kartı + parametre formu olan sayfa */
  function livePage(def, { items, series, bind, sections }) {
    Planner.page({
      section: 'setup', group: G, ...def,
      mount(el, ctx) {
        const c = Kit.card({ title: t('hw.live'), icon: 'gauge' }); const live = stats(items()); const box = h('<div></div>'); c.body.append(live, box); el.appendChild(c);
        const chart = new Kit.Chart(box, { window: 30, height: 190 }); series().forEach((s) => chart.addSeries(s));
        bind(ctx, live, chart, el);
        const p = h('<div></div>'); el.appendChild(p); Kit.paramForm(ctx, p, sections);
        return () => chart.destroy();
      },
    });
  }
  const group = (ctx, title, ic, re, first = []) => { const names = ctx.paramNames().filter((n) => re.test(n)); const params = [...first.filter((n) => names.includes(n)), ...names.filter((n) => !first.includes(n)).sort()]; return params.length ? { title, icon: ic, params: params.map((name) => ({ name, compact: params.length > 14 })) } : null; };

  livePage({ id: 'hw-rangefinder', order: 214, icon: 'ruler', title: 'hw.rng', desc: 'hw.rngD', when: when(/^RNGFND/) }, {
    items: () => [['d', t('hw.distance'), 'm'], ['v', t('hw.voltage'), 'V'], ['q', t('hw.quality'), '%'], ['o', t('hw.sensorNo'), '']],
    series: () => [{ key: 'd', name: t('hw.distance'), unit: 'm' }],
    bind(ctx, live, chart) {
      let seen = 0;
      ctx.onMessage('RANGEFINDER', ({ fields: f }) => { seen = Date.now(); live.set('d', Kit.num(f.distance, 2)); live.set('v', Kit.num(f.voltage, 2)); chart.push('d', Date.now(), f.distance); });
      ctx.onMessage('DISTANCE_SENSOR', ({ fields: f }) => { live.set('o', `${f.id + 1}`); if (f.signal_quality) live.set('q', f.signal_quality); if (Date.now() - seen > 2000) { live.set('d', Kit.num(f.current_distance / 100, 2)); chart.push('d', Date.now(), f.current_distance / 100); } });
    },
    sections: (ctx) => [...new Set(ctx.paramNames().map((n) => (/^RNGFND(\d*|[A-Z])_/.exec(n) || [])[1]).filter((x) => x !== undefined))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((k) => group(ctx, k ? t('hw.nth', { name: t('hw.rng'), n: k }) : t('hw.rng'), 'ruler', new RegExp(`^RNGFND${k}_`), [`RNGFND${k}_TYPE`, `RNGFND${k}_ORIENT`, `RNGFND${k}_PIN`])),
  });

  livePage({ id: 'hw-airspeed', order: 216, icon: 'gauge', title: 'hw.asp', desc: 'hw.aspD', when: when(/^ARSPD/) }, {
    items: () => [['s', t('hw.asp'), ''], ['g', t('hw.gspeed'), ''], ['p', t('hw.dpress'), 'hPa'], ['r', t('hw.ratio'), '']],
    series: () => [{ key: 's', name: t('hw.asp'), unit: 'm/s' }, { key: 'g', name: t('hw.gspeed'), unit: 'm/s' }],
    bind(ctx, live, chart, el) {
      const zero = Kit.btn(t('hw.asp.zero'), { icon: 'refresh', online: true }, async () => {
        if (ctx.vehicle && ctx.vehicle.armed) { toast(t('hw.disarmFirst'), { type: 'err' }); return; }
        if (await confirmBox(t('hw.asp.zero'), esc(t('hw.asp.zeroQ')), { okText: t('hw.asp.zero') })) done(await ctx.command(CAL, [0, 0, 1, 0, 0, 0, 0], { timeoutMs: 15000 }));
      });
      el.lastChild.querySelector('.k-acts').appendChild(zero);
      ctx.onMessage('VFR_HUD', ({ fields: f }) => { live.set('s', Kit.speed(f.airspeed)); live.set('g', Kit.speed(f.groundspeed)); chart.push('s', Date.now(), f.airspeed); chart.push('g', Date.now(), f.groundspeed); });
      ctx.onMessage('SCALED_PRESSURE', ({ fields: f }) => live.set('p', Kit.num(f.press_diff, 3)));
      ctx.onMessage('AIRSPEED_AUTOCAL', ({ fields: f }) => live.set('r', Kit.num(f.ratio, 3)));
      const r = () => { const v = ctx.param('ARSPD_RATIO') ?? ctx.param('ARSPD1_RATIO'); if (v !== undefined) live.set('r', Kit.num(v, 3)); }; r(); ctx.on('paramlist', r); ctx.onParam(/^ARSPD1?_RATIO$/, r);
    },
    sections: (ctx) => ['', '1', '2'].map((k) => group(ctx, k ? t('hw.nth', { name: t('hw.asp'), n: k }) : t('hw.asp'), 'gauge', new RegExp(`^ARSPD${k}_`), [`ARSPD${k}_ENABLE`, `ARSPD${k}_TYPE`, `ARSPD${k}_USE`, `ARSPD${k}_PIN`])),
  });

  livePage({ id: 'hw-flow', order: 218, icon: 'camera', title: 'hw.flow', desc: 'hw.flowD', when: when(/^FLOW_/, 'VIDEO_ONLY') }, {
    items: () => [['x', t('hw.flow.x'), 'm/s'], ['y', t('hw.flow.y'), 'm/s'], ['q', t('hw.quality'), ''], ['d', t('hw.distance'), 'm']],
    series: () => [{ key: 'x', name: t('hw.flow.x'), unit: 'm/s' }, { key: 'y', name: t('hw.flow.y'), unit: 'm/s' }],
    bind(ctx, live, chart, el) {
      ctx.onMessage('OPTICAL_FLOW', ({ fields: f }) => { live.set('x', Kit.num(f.flow_comp_m_x, 2)); live.set('y', Kit.num(f.flow_comp_m_y, 2)); live.set('q', `${f.quality}`); live.set('d', f.ground_distance >= 0 ? Kit.num(f.ground_distance, 2) : '—'); chart.push('x', Date.now(), f.flow_comp_m_x); chart.push('y', Date.now(), f.flow_comp_m_y); });
      if (!ctx.hasParam('VIDEO_ONLY') && ctx.paramNames().length) return;
      // PX4Flow kamerası: odak ayarı için ham görüntü
      const c = Kit.card({ title: t('hw.flow.cam'), icon: 'camera', note: t('hw.flow.camD') }); const cv = h('<canvas class="hw-flowcam" width="64" height="64"></canvas>'); const info = h('<small class="hw-dim"></small>');
      const sw = HwUi.toggle(t('hw.flow.focus'), ctx.param('VIDEO_ONLY') === 1, async (on) => { const r = await ctx.setParam('VIDEO_ONLY', on ? 1 : 0); if (!done(r, null)) sw.input.checked = !on; }, 'data-online');
      ctx.onParam('VIDEO_ONLY', (p) => { sw.input.checked = p.value === 1; });
      c.body.append(row(sw), cv, info); el.appendChild(c);
      const asm = new HwCore.ImageAssembler(); let n = 0; let at = Date.now();
      ctx.onMessage(['DATA_TRANSMISSION_HANDSHAKE', 'ENCAPSULATED_DATA'], (m) => {
        const img = asm.feed(m.name, m.fields); if (!img) return;
        if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
        const g = cv.getContext('2d'); const d = g.createImageData(img.width, img.height); for (let i = 0; i < img.width * img.height; i++) { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = img.data[i]; d.data[i * 4 + 3] = 255; } g.putImageData(d, 0, 0);
        n++; const dt = Date.now() - at; if (dt > 1000) { info.textContent = `${img.width}×${img.height} · ${(n * 1000 / dt).toFixed(1)} fps`; n = 0; at = Date.now(); }
      }, { every: true });
    },
    sections: (ctx) => [group(ctx, t('hw.flow'), 'camera', /^FLOW_/, ['FLOW_ENABLE', 'FLOW_TYPE', 'FLOW_ORIENT_YAW', 'FLOW_FXSCALER', 'FLOW_FYSCALER'])],
  });
})();
