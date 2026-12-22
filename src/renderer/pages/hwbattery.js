'use strict';

// Batarya monitörleri (Mission Planner: ConfigBatteryMonitoring, ConfigBatteryMonitoring2): 1..9 örnek
(() => {
  const { field, input, row, fields, stats, G } = HwUi;
  Planner.page({
    id: 'hw-battery', section: 'setup', order: 210, icon: 'bolt', title: 'hw.battery', desc: 'hw.batteryD', group: G, when: HwUi.when(/^BATT\d?_MONITOR$/),
    mount(el, ctx) {
      const host = h('<div></div>'); el.appendChild(host);
      const online = Kit.needOnline(ctx, el);
      let current = Number(localStorage.getItem('hw.batt')) || 1; let live = null; let N = null;
      const batt = {}; // id → son BATTERY_STATUS
      const reading = () => {
        const m = batt[current - 1]; const tm = ctx.tm;
        if (m) { const c = m.voltages.filter((v) => v > 0 && v < 65535); const v = c.length ? c.reduce((a, b) => a + b, 0) / 1000 : null; return { v: v ?? (current === 1 ? tm.voltage : null), a: m.current_battery >= 0 ? m.current_battery / 100 : null, pct: m.battery_remaining >= 0 ? m.battery_remaining : null, mah: m.current_consumed >= 0 ? m.current_consumed : null, temp: m.temperature < 32767 ? m.temperature / 100 : null }; }
        return current === 1 ? { v: tm.voltage, a: tm.current, pct: tm.batteryPct } : {};
      };
      const paint = () => { if (!live) return; const r = reading(); live.set('v', Kit.num(r.v, 2)); live.set('a', Kit.num(r.a, 2)); live.set('w', r.v > 0 && r.a >= 0 && r.a !== null ? Kit.num(r.v * r.a, 0) : '—'); live.set('pct', Kit.num(r.pct, 0)); live.set('mah', Kit.num(r.mah, 0)); live.set('temp', Kit.num(r.temp, 1)); };

      async function calibrate(kind, box) {
        const measured = Number(box.value); const r = reading(); const reported = kind === 'v' ? r.v : r.a; const name = kind === 'v' ? N.mult : N.amp;
        const next = HwCore.rescale(measured, reported, ctx.param(name));
        if (next === null) { toast(t('hw.b.noCalc'), { type: 'err' }); return; }
        if (HwUi.done(await ctx.setParam(name, next), t('pl.written', { name: `${name} = ${Kit.round(next)}` }))) box.value = '';
      }
      async function preset(list, i, names) { for (const [k, n] of names) if (ctx.hasParam(n) && ctx.param(n) !== list[i][k]) { const r = await ctx.setParam(n, list[i][k]); if (!r.ok) { HwUi.done(r); return; } } toast(t('pl.done'), { type: 'ok' }); }
      function presetSelect(list, find, names) {
        const s = h('<select class="input" data-online></select>');
        const show = () => { const i = find(); s.innerHTML = HwUi.opts([...(i < 0 ? [['', t('hw.b.custom')]] : []), ...list.map((x, k) => [k, x[0]])], i < 0 ? '' : i); };
        s.onchange = async () => { if (s.value !== '') await preset(list, Number(s.value), names); show(); };
        ctx.onParam(names.map((x) => x[1]), show); show(); return s;
      }
      function build() {
        const inst = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => ctx.hasParam(n === 1 ? 'BATT_MONITOR' : `BATT${n}_MONITOR`));
        if (!inst.length) { host.replaceChildren(Kit.note(t('pl.noParams'), { icon: 'alert' })); return; }
        if (!inst.includes(current)) current = inst[0];
        N = HwCore.batteryNames(current, ctx.hasParam); const P = N.prefix;
        host.innerHTML = '';
        const tb = h(`<div class="hw-tabs" role="tablist">${inst.map((n) => `<button type="button" role="tab" data-n="${n}" aria-selected="${n === current}">${esc(t('hw.b.n', { n }))}${ctx.param(n === 1 ? 'BATT_MONITOR' : `BATT${n}_MONITOR`) ? '' : ` <small>${esc(t('hw.off'))}</small>`}</button>`).join('')}</div>`);
        tb.onclick = (e) => { const b = e.target.closest('[data-n]'); if (b) { current = Number(b.dataset.n); localStorage.setItem('hw.batt', current); build(); } };
        const active = !!ctx.param(N.monitor);
        const a = Kit.card({ title: t('hw.live'), icon: 'gauge' });
        live = stats([['v', t('hw.voltage'), 'V'], ['a', t('hw.current'), 'A'], ['w', t('hw.power'), 'W'], ['pct', t('hw.remaining'), '%'], ['mah', t('hw.used'), 'mAh'], ['temp', t('hw.temp'), '°C']]); a.body.appendChild(live);
        const b = Kit.card({ title: t('hw.b.sensor'), icon: 'bolt' });
        b.body.appendChild(Kit.paramField(ctx, N.monitor, { onChange: async (v) => {
          // Kapalıyken alt parametreler listede yoktur: açılınca yeniden okunur; kapatılınca ayaklar boşa alınır (MP davranışı)
          if (v === 0) { for (const n of [N.voltPin, N.currPin]) if (ctx.hasParam(n) && ctx.param(n) !== -1) await ctx.setParam(n, -1); build(); } else if (!active) { toast(t('hw.b.reread')); ctx.call('fetchParams'); }
        } }));
        const analog = ctx.hasParam(N.mult);
        if (active && analog) b.body.appendChild(fields(field(t('hw.b.module'), presetSelect(HwCore.SENSORS, () => HwCore.sensorOf(ctx.param(N.mult), ctx.param(N.amp)), [[1, N.mult], [2, N.amp]])),
          ctx.hasParam(N.voltPin) ? field(t('hw.b.board'), presetSelect(HwCore.BOARDS, () => HwCore.boardOf(ctx.param(N.voltPin), ctx.param(N.currPin)), [[1, N.voltPin], [2, N.currPin]])) : null));
        host.append(tb, HwUi.grid(a, b));
        if (active && analog) {
          const c = Kit.card({ title: t('hw.b.cal'), icon: 'checkSquare', note: t('hw.b.calD') });
          for (const [k, label, name] of [['v', t('hw.b.measV'), N.mult], ['a', t('hw.b.measA'), N.amp]]) {
            if (!ctx.hasParam(name) || (k === 'a' && ctx.param(N.monitor) === 3)) continue;
            const box = input('', null, `type="number" min="0" step="any" data-online data-cal="${k}"`);
            const go = Kit.btn(t('hw.b.calc'), { icon: 'check', online: true }, () => calibrate(k, box)); box.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
            const f = field(label, row(box, go)); c.body.append(f);
            c.body.appendChild(Kit.paramField(ctx, name, { compact: true }));
          }
          const adv = Kit.card({ title: t('hw.b.pins'), icon: 'grid' }); for (const n of [N.voltPin, N.currPin, N.offset, `${P}_VLT_OFFSET`]) if (ctx.hasParam(n)) adv.body.appendChild(Kit.paramField(ctx, n, { compact: true }));
          host.append(HwUi.grid(c, adv.body.children.length ? adv : null));
        }
        const rest = [N.capacity, `${P}_LOW_VOLT`, `${P}_CRT_VOLT`, `${P}_LOW_MAH`, `${P}_CRT_MAH`, `${P}_LOW_TIMER`, `${P}_FS_LOW_ACT`, `${P}_FS_CRT_ACT`, `${P}_FS_VOLTSRC`, `${P}_ARM_VOLT`, `${P}_ARM_MAH`, `${P}_SERIAL_NUM`, `${P}_BUS`, `${P}_ADDR`, `${P}_I2C_BUS`, `${P}_I2C_ADDR`, `${P}_SHUNT`, `${P}_MAX_VOLT`, `${P}_SUM_MASK`, `${P}_OPTIONS`].filter((n) => ctx.hasParam(n));
        if (active && rest.length) { const d = Kit.card({ title: t('hw.b.limits'), icon: 'alert' }); d.body.classList.add('hw-cols'); for (const n of rest) d.body.appendChild(Kit.paramField(ctx, n, { compact: true })); d.classList.add('hw-gap'); host.appendChild(d); }
        paint(); online();
      }
      ctx.onMessage('BATTERY_STATUS', (m) => { batt[m.fields.id] = { ...m.fields, voltages: Array.from(m.fields.voltages) }; });
      const l = ctx.last('BATTERY_STATUS'); if (l) batt[l.fields.id] = { ...l.fields, voltages: Array.from(l.fields.voltages) };
      ctx.interval(paint, 300); ctx.on('paramlist', build); build();
    },
  });
})();
