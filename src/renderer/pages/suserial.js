'use strict';

// Seri portlar (ConfigSerial), donanım kimlikleri (ConfigHWIDs), ADS-B (ConfigADSB), GPS sırası (ConfigGPSOrder)
(() => {
  Planner.page({
    id: 'su-serial', section: 'setup', order: 11, icon: 'usb', title: 'su.serial', desc: 'su.serialD', group: 'su.gMandatory',
    when: SuUi.only(null),
    mount: SuUi.mount('su-serial', (el, ctx) => {
      const ports = ctx.paramNames().map((n) => /^SERIAL(\d+)_BAUD$/.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
      if (!ports.length) { el.appendChild(SuUi.missing()); return; }
      const warn = Kit.note(t('su.se.many'), { type: 'warn', icon: 'alert' }); el.appendChild(warn);
      const c = Kit.card({ title: t('su.se.ports'), icon: 'usb', note: t('pl.reboot'), actions: [SuUi.rebootBtn(ctx)] }); el.appendChild(c);
      const box = h('<div class="su-ports"></div>'); c.body.appendChild(box);
      const get = (n) => ctx.param(n);
      const many = () => warn.classList.toggle('hidden', SuLogic.mavlinkPorts(get) < 4);
      const names = {};
      for (const n of ports) {
        const P = (s) => `SERIAL${n}_${s}`; const proto = P('PROTOCOL');
        const row = h(`<section class="su-port" data-port="${n}"><header><b>SERIAL${n}</b><small>${n === 0 ? 'USB' : ''}</small></header><div class="su-pf"></div><p class="hint hidden">${esc(t('su.se.sensor'))}</p></section>`);
        names[n] = row.querySelector('small'); const f = row.querySelector('.su-pf'); const tip = row.querySelector('.hint');
        const after = async (v) => {
          const rules = SuLogic.serialRules(n, v, ((ctx.paramInfo(P('BAUD')) || {}).values || []).map((x) => Number(x.value))).filter(([k, x]) => ctx.hasParam(k) && ctx.param(k) !== x);
          tip.classList.toggle('hidden', ![1, 2].includes(v)); many();
          if (rules.length) { const r = await SuUi.writeAll(ctx, rules); if (r.ok) toast(t('su.se.rule'), { type: 'info', sub: rules.map(([k, x]) => `${k} = ${x}`).join(', ') }); else SuUi.wrote(r); }
        };
        SuUi.fields(ctx, f, [{ name: proto, onChange: after }, P('BAUD'), P('OPTIONS'), { name: `BRD_SER${n}_RTSCTS` }], { compact: true });
        box.appendChild(row);
      }
      many();
      if (ctx.online) ctx.svc('su').uarts().then((r) => { if (r && r.ok) for (const [n, name] of Object.entries(r.names)) if (names[n]) names[n].textContent = name; });
    }),
  });

  Planner.page({
    id: 'su-adsb', section: 'setup', order: 12, icon: 'takeoff', title: 'su.adsb', desc: 'su.adsbD', group: 'su.gMandatory',
    when: SuUi.only(null, { params: ['ADSB_TYPE', 'ADSB_ENABLE', 'AVD_ENABLE'] }),
    mount: SuUi.mount('su-adsb', (el, ctx) => {
      const all = ctx.paramNames().filter((n) => /^(ADSB|AVD)_/.test(n));
      if (!all.length) { el.appendChild(SuUi.missing()); return; }
      const first = (n) => (/^(ADSB|AVD)_(ENABLE|TYPE)$/.test(n) ? 0 : 1);
      const sort = (p) => all.filter((n) => n.startsWith(p)).sort((a, b) => first(a) - first(b) || a.localeCompare(b));
      const q = h(`<input class="input su-find" type="search" placeholder="${esc(t('su.find'))}">`); el.appendChild(q);
      // ENABLE en son yazılsın: diğer ayarlar yerleşmeden özellik açılmasın
      const form = Kit.paramForm(ctx, h('<div></div>'), [{ title: 'ADS-B', icon: 'takeoff', params: sort('ADSB_') }, { title: t('su.avoid'), icon: 'alert', params: sort('AVD_') }], { staged: true });
      const set0 = form.pending.set.bind(form.pending); form.pending.set = (k, v) => { for (const e of [...form.pending]) if (/_ENABLE$/.test(e[0]) && e[0] !== k) { form.pending.delete(e[0]); set0(k, v); set0(e[0], e[1]); return form.pending; } return set0(k, v); };
      el.appendChild(form.el.parentElement);
      const ban = el.querySelectorAll('.k-note.warn'); if (ban.length > 1) ban[1].remove();
      q.oninput = () => { const s = q.value.trim().toLowerCase(); form.el.querySelectorAll('.k-param').forEach((x) => x.classList.toggle('hidden', !!s && !x.textContent.toLowerCase().includes(s))); form.el.querySelectorAll('.k-card').forEach((x) => x.classList.toggle('hidden', !x.querySelector('.k-param:not(.hidden)'))); };
    }),
  });

  const KIND = () => ({ compass: t('su.compass'), imu: 'IMU', baro: t('su.ac.baro'), airspeed: t('su.airspeed') });
  Planner.page({
    id: 'su-hwid', section: 'setup', order: 13, icon: 'info', title: 'su.hwid', desc: 'su.hwidD', group: 'su.gMandatory',
    mount: SuUi.mount('su-hwid', (el, ctx) => {
      const names = KIND();
      const rows = ctx.paramNames().filter(SuLogic.isIdParam).sort().map((n) => ({ name: n, zero: !ctx.param(n), ...SuLogic.devId(ctx.param(n), n) }));
      const used = rows.filter((r) => !r.zero);
      const c = Kit.card({ title: t('su.hw.found', { n: used.length }), icon: 'info', actions: used.length ? [Kit.btn(t('common.copy'), { icon: 'copy', cls: 'sm ghost' }, () => { window.api.copyText(used.map((r) => [r.name, r.id, r.busType, r.bus, `0x${r.address.toString(16)}`, r.chip].join('\t')).join('\n')); toast(t('su.copied'), { type: 'ok' }); })] : [] });
      c.body.appendChild(Kit.table({ cols: [{ title: t('su.param'), html: true, get: (r) => `<code>${esc(r.name)}</code>` }, { title: t('su.hw.kind'), get: (r) => names[r.kind] }, { title: t('su.hw.chip'), html: true, get: (r) => `<b>${esc(r.chip)}</b>` }, { title: t('su.hw.bus'), get: (r) => `${r.busType} ${r.bus}` }, { title: t('su.hw.addr'), get: (r) => (r.busType === 'SPI' ? `${r.address}` : `0x${r.address.toString(16).padStart(2, '0')}`) }, { title: 'ID', num: true, key: 'id' }], rows: used, empty: t('pl.noParams') }));
      el.appendChild(c);
    }),
  });

  Planner.page({
    id: 'su-gps', section: 'setup', order: 21, icon: 'globe', title: 'su.gps', desc: 'su.gpsD', group: 'su.gTest',
    when: SuUi.only(null, { params: ['GPS1_CAN_OVRIDE'] }),
    mount: SuUi.mount('su-gps', (el, ctx) => {
      if (!ctx.hasParam('GPS1_CAN_OVRIDE')) { el.appendChild(SuUi.missing()); return; }
      const c = Kit.card({ title: t('su.gp.nodes'), icon: 'globe', actions: [SuUi.rebootBtn(ctx)] });
      const set = async (n, v) => { if (Kit.done(await ctx.setParam(n, v), t('pl.written', { name: n }))) toast(t('pl.reboot'), { type: 'info' }); };
      const tb = Kit.table({ cols: [{ title: t('su.gp.node'), get: (r) => h(`<b>${r.id}</b>`) }, { title: t('su.gp.order'), get: (r) => (r.order ? `GPS ${r.order}` : t('su.gp.auto')) }, { title: t('su.gp.seen'), html: true, get: (r) => (r.detected ? `<span class="su-okv">${icon('check')}</span>` : `<span class="su-badv">${esc(t('su.mag.missing'))}</span>`) }, { title: '', get: (r) => { const x = h('<div class="k-row"></div>'); for (const k of [1, 2]) if (r.order !== k) x.appendChild(Kit.btn(t('su.gp.make', { n: k }), { cls: 'sm', online: true }, async () => { const other = `GPS${3 - k}_CAN_OVRIDE`; if (ctx.param(other) === r.id) await ctx.setParam(other, 0); await set(`GPS${k}_CAN_OVRIDE`, r.id); })); if (r.order) x.appendChild(Kit.btn(t('su.gp.clear'), { cls: 'sm ghost', online: true }, () => set(`GPS${r.order}_CAN_OVRIDE`, 0))); return x; } }], rows: [], empty: t('su.gp.none') });
      const paint = () => { tb.setRows(SuLogic.gpsRows((n) => ctx.param(n))); ctx.refresh(); };
      paint(); ctx.onParam(/^GPS/, paint); c.body.appendChild(tb); el.appendChild(c);
    }),
  });
})();
