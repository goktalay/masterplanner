'use strict';

// RTK / GPS düzeltmesi aktarımı (Mission Planner: ConfigSerialInjectGPS)
(() => {
  const { G, done, field, fields, select, input, toggle, row, portPicker, openWith, stats, grid } = HwUi;
  const SYS = { G: ['GPS', '#22d3ee'], R: ['GLONASS', '#f87171'], E: ['Galileo', '#60a5fa'], C: ['BeiDou', '#f59e0b'], Q: ['QZSS', '#a78bfa'], S: ['SBAS', '#94a3b8'], I: ['NavIC', '#34d399'] };
  Planner.page({
    id: 'hw-rtk', section: 'setup', order: 202, icon: 'crosshair', title: 'hw.rtk', desc: 'hw.rtkD', group: G,
    async mount(el, ctx) {
      const svc = ctx.svc('hwrtk'); const got = await svc.config(); let cfg = got.config; let bases = got.bases; let st = await svc.state();
      const save = async (patch) => { const r = await svc.saveConfig(patch); if (r.ok) cfg = r.config; return r; };
      const bind = (k, ctl) => { ctl.addEventListener('change', () => save({ [k]: ctl.type === 'number' ? (ctl.value === '' ? null : Number(ctl.value)) : ctl.value })); return ctl; };
      const num = (k, def, a = '') => bind(k, input(cfg[k] ?? def, null, `type="number" step="any" ${a}`)); const txt = (k, def = '', a = '') => bind(k, input(cfg[k] ?? def, null, a));

      // ---- Kaynak ----
      const src = Kit.card({ title: t('hw.rtk.source'), icon: 'link' }); const srcBox = h('<div class="hw-gap"></div>'); const pp = portPicker(ctx, { key: 'rtk', baud: 115200 });
      pp.addEventListener('change', () => { const v = pp.value(); save({ serialPort: v.path, baud: v.baud }); });
      const pick = select([['serial', t('hw.rtk.serial')], ['ntrip', 'NTRIP'], ['tcp', 'TCP'], ['udpin', t('hw.rtk.udpin')], ['udp', 'UDP']], cfg.source || 'serial', async (v) => { await save({ source: v }); paintSource(); });
      const mount = txt('mount', '', 'list="hw-mounts"');
      async function table() {
        const r = await svc.sourceTable(); if (!done(r, null)) return;
        srcBox.querySelector('datalist').innerHTML = r.list.map((x) => `<option value="${esc(x.mount)}">`).join('');
        const v = veh(); if (v) r.list.sort((a, b) => distance(v, a) - distance(v, b));
        const close = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        const tb = Kit.table({
          cols: [{ title: t('hw.rtk.mount'), get: (x) => x.mount }, { title: t('hw.rtk.place'), get: (x) => [x.place, x.country].filter(Boolean).join(' · ') }, { title: t('hw.rtk.format'), get: (x) => x.format }, { title: t('hw.rtk.systems'), get: (x) => x.nav }, { title: t('hw.distance'), num: true, get: (x) => (v ? Kit.dist(distance(v, x)) : '—') }],
          rows: r.list, empty: t('hw.none'),
          onRow: async (x) => { close(); mount.value = x.mount; await save({ mount: x.mount, ...(x.nmea ? { gga: true } : {}) }); paintSource(); },
        });
        await openModal({ title: t('hw.rtk.table'), iconName: 'server', width: 760, body: tb, buttons: [{ label: t('common.close'), value: null }] });
      }
      function paintSource() {
        const s = cfg.source || 'serial'; srcBox.innerHTML = '';
        if (s === 'serial') srcBox.append(pp, row(toggle(t('hw.rtk.slcan'), !!cfg.slcan, (v) => save({ slcan: v }))));
        else if (s === 'udpin') srcBox.append(fields(field(t('cf.localPort'), num('localPort', 14551)), field('\u00a0', toggle(t('hw.bindAll'), !!cfg.bindAll, (v) => save({ bindAll: v })))));
        else if (s === 'ntrip') {
          const url = input('', null, 'placeholder="ntrip://user:pass@host:2101/MOUNT"'); url.onchange = async () => { const r = await svc.parseUrl(url.value); if (!done(r, null)) return; url.value = ''; await save({ nhost: r.host, nport: r.port, tls: r.tls, ...(r.mount ? { mount: r.mount } : {}), ...(r.user ? { user: r.user, pass: r.pass } : {}) }); if (r.mount) mount.value = r.mount; paintSource(); };
          const pass = input('', null, `type="password" placeholder="${cfg.hasPass ? '••••••' : ''}"`); pass.onchange = () => save({ pass: pass.value });
          srcBox.append(field(t('hw.rtk.url'), url), fields(field(t('cf.host'), txt('nhost')), field(t('cf.port'), num('nport', 2101)), field(t('hw.user'), txt('user')), field(t('hw.password'), pass)), field(t('hw.rtk.mount'), row(mount, Kit.btn(t('hw.rtk.table'), { icon: 'server' }, table))), h('<datalist id="hw-mounts"></datalist>'),
            row(toggle(t('hw.rtk.gga'), !!cfg.gga, (v) => save({ gga: v })), toggle('TLS', !!cfg.tls, (v) => save({ tls: v })), toggle('NTRIP v1', !!cfg.v1, (v) => save({ v1: v }))));
        } else srcBox.append(fields(field(t('cf.host'), txt('host')), field(t('cf.port'), num('port', ''))));
        rx.classList.toggle('hidden', !['serial', 'tcp'].includes(s));
      }
      const go = Kit.btn('', { icon: 'link', cls: 'primary' }, async () => {
        if (st.running) { await svc.stop(); return; }
        if ((cfg.source || 'serial') === 'serial') { await pp.ready; const v = pp.value(); await save({ serialPort: v.path, baud: v.baud }); done(await openWith(svc, v.path, () => svc.start()), null); } else done(await svc.start(), null);
      });
      const status = h('<div class="hw-status"></div>');
      src.body.append(field(t('hw.rtk.source'), pick), srcBox, row(toggle(t('hw.rtk.record'), cfg.record !== false, (v) => save({ record: v })), toggle(t('hw.rtk.legacy'), !!cfg.legacy, (v) => save({ legacy: v }))), h('<div class="hw-gap"></div>'), row(go, status));

      // ---- Baz alıcısı ----
      const rx = Kit.card({ title: t('hw.rtk.rx'), icon: 'gear', note: t('hw.rtk.rxD') }); const rxBox = h('<div class="hw-gap"></div>');
      const auto = toggle(t('hw.rtk.auto'), !!cfg.auto, async (v) => { await save({ auto: v }); paintRx(); });
      function paintRx() {
        rxBox.innerHTML = ''; if (!cfg.auto) return; const k = cfg.receiver || 'ubx';
        rxBox.append(field(t('hw.rtk.model'), select([['ubx', 'u-blox M8P / F9P'], ['septentrio', 'Septentrio'], ['unicore', 'Unicore UM982']], k, async (v) => { await save({ receiver: v }); paintRx(); })));
        if (k === 'ubx') {
          const restart = Kit.btn(t('hw.rtk.restart'), { icon: 'refresh' }, async () => { if (done(await svc.restartSurvey())) { cfg.base = null; paintBases(); } }); restart.dataset.run = '1';
          rxBox.append(fields(field(t('hw.rtk.acc'), num('svinAcc', 2, 'min="0.01"')), field(t('hw.rtk.dur'), num('svinTime', 60, 'min="1"'))), row(toggle(t('hw.rtk.msm4'), !!cfg.msm4, (v) => save({ msm4: v })), restart));
        } else if (k === 'septentrio') {
          const sys = cfg.septSystems || ['G', 'R', 'E', 'C']; const apply = Kit.btn(t('hw.apply'), { icon: 'check' }, async () => done(await svc.applySeptentrio())); apply.dataset.run = '1';
          const pos = fields(field(t('hw.lat'), num('septLat', '')), field(t('hw.lng'), num('septLng', '')), field(t('hw.altEll'), num('septAlt', ''))); pos.classList.toggle('hidden', !cfg.septFixed);
          rxBox.append(row(toggle(t('hw.rtk.fixed'), !!cfg.septFixed, (v) => { save({ septFixed: v }); pos.classList.toggle('hidden', !v); })), pos, fields(field(t('hw.rtk.level'), select([['lite', 'MSM3'], ['basic', 'MSM4'], ['full', 'MSM7']], cfg.septLevel || 'basic', (v) => save({ septLevel: v }))), field(t('hw.rtk.interval'), num('septInterval', 1, 'min="0.1" max="600"'))),
            row(...['G', 'R', 'E', 'C'].map((s) => toggle(SYS[s][0], sys.includes(s), (v) => { const i = sys.indexOf(s); if (v && i < 0) sys.push(s); else if (!v && i >= 0) sys.splice(i, 1); save({ septSystems: sys }); }))), row(apply));
        }
        paint();
      }
      rx.body.append(auto, rxBox);

      // ---- Durum ----
      const live = stats([['rx', t('hw.rtk.rate'), 'bit/s'], ['tx', t('hw.rtk.rateOut'), 'bit/s'], ['age', t('hw.rtk.dist'), ''], ['fix', t('hw.rtk.fix'), '']]);
      const s1 = Kit.card({ title: t('hw.live'), icon: 'gauge' }); const chips = h('<div class="hw-chips"></div>'); const sv = h('<div></div>'); s1.body.append(live, chips, sv);
      const s2 = Kit.card({ title: t('hw.rtk.cn0'), icon: 'signal' }); const bars = h('<div class="hw-bars"></div>'); s2.body.appendChild(bars);
      const s3 = Kit.card({ title: t('hw.rtk.msgs'), icon: 'rows', actions: [Kit.btn(t('hw.clear'), { icon: 'broom', cls: 'sm' }, () => svc.clearCounts())] }); const cnt = h('<div class="hw-counts"></div>'); s3.body.appendChild(cnt);

      // ---- Baz konumları ----
      const veh = () => { const v = ctx.tm; return Number.isFinite(v.lat) && (v.lat || v.lon) ? { lat: v.lat, lng: v.lon } : null; };
      const distance = (a, b) => { const R = 6371008.8; const d = Math.PI / 180; const x = Math.sin((b.lat - a.lat) * d / 2) ** 2 + Math.cos(a.lat * d) * Math.cos(b.lat * d) * Math.sin((b.lng - a.lng) * d / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
      const bc = Kit.card({ title: t('hw.rtk.bases'), icon: 'flag', actions: [Kit.btn(t('hw.rtk.saveBase'), { icon: 'hdd', cls: 'sm' }, async () => { const n = await prompt(t('hw.rtk.saveBase'), { label: t('hw.name'), okText: t('common.save') }); if (n) { const r = await svc.saveBase(n); if (done(r)) { bases = r.bases; paintBases(); } } }), Kit.btn(t('hw.add'), { icon: 'plus', cls: 'sm' }, () => editBase(null))] });
      const bt = h('<div></div>'); const mp = h('<div class="hw-map"></div>'); bc.body.append(bt, mp);
      async function editBase(b) {
        const v = await openModal({ title: b ? b.name || t('hw.rtk.base') : t('hw.rtk.base'), iconName: 'flag', width: 420, body: `<div class="op-form">${[['name', t('hw.name'), 'text'], ['lat', t('hw.lat'), 'number'], ['lng', t('hw.lng'), 'number'], ['alt', t('hw.altEll'), 'number']].map(([k, l, ty]) => `<div class="field"><label>${esc(l)}</label><input class="input" data-k="${k}" type="${ty}" step="any" value="${esc(b ? b[k] : '')}"></div>`).join('')}</div>`,
          buttons: [{ label: t('common.cancel'), value: null }, { label: t('common.save'), cls: 'primary', onClick: async (m) => { const o = Object.fromEntries([...m.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.type === 'number' ? (i.value === '' ? NaN : Number(i.value)) : i.value])); if (!Number.isFinite(o.alt)) o.alt = 0; const r = b ? await svc.updateBase(b.id, o) : await svc.saveBase(o.name, o); if (!done(r, null)) return false; bases = r.bases; return true; } }] }); if (v) paintBases();
      }
      function paintBases() {
        const act = (b) => row(Kit.btn(cfg.base === b.id ? t('hw.rtk.inUse') : t('hw.rtk.use'), { icon: 'check', cls: `sm ${cfg.base === b.id ? 'primary' : ''}` }, async () => { const r = await svc.useBase(cfg.base === b.id ? null : b.id); if (done(r, null)) { cfg = r.config; paintBases(); } }), Kit.btn('', { icon: 'edit', cls: 'sm', title: t('hw.edit') }, () => editBase(b)), Kit.btn('', { icon: 'trash', cls: 'sm danger', title: t('common.delete') }, async () => { if (!(await confirmBox(t('common.delete'), esc(b.name || '—'), { okText: t('common.delete'), danger: true }))) return; const r = await svc.deleteBase(b.id); bases = r.bases; if (cfg.base === b.id) cfg.base = null; paintBases(); }));
        bt.replaceChildren(Kit.table({ cols: [{ title: t('hw.name'), key: 'name' }, { title: t('hw.lat'), num: true, get: (b) => b.lat.toFixed(8) }, { title: t('hw.lng'), num: true, get: (b) => b.lng.toFixed(8) }, { title: t('hw.altEll'), num: true, get: (b) => b.alt.toFixed(3) }, { title: '', get: act }], rows: bases, empty: t('hw.rtk.noBase') }));
      }
      let map = null; let Marker = null; let mb = null; let mv = null; let dead = false;
      async function drawMap(base) {
        const c = base || veh(); if (!c) { mp.classList.add('hidden'); return; } mp.classList.remove('hidden');
        if (!map) { map = 'wait'; const r = await MapKit.create({ container: mp, center: [c.lng, c.lat], zoom: 16, settings: ctx.settings, topDown: true }); if (dead) { r.map.remove(); return; } ({ map, Marker } = r); map.moved = !!base; }
        if (map === 'wait') return;
        if (base) { if (!mb) mb = new Marker({ element: h(`<span class="hw-pin base" title="${esc(t('hw.rtk.base'))}">${icon('signal')}</span>`) }).addTo(map); mb.setLngLat([base.lng, base.lat]); if (!map.moved) { map.moved = true; map.jumpTo({ center: [base.lng, base.lat] }); } }
        const v = veh(); if (v) { if (!mv) mv = new Marker({ element: h(`<span class="hw-pin" title="${esc(t('hw.vehicle'))}">${icon('takeoff')}</span>`) }).addTo(map); mv.setLngLat([v.lng, v.lat]); }
      }
      const FIX = ['—', '—', '2D', '3D', 'DGPS', 'RTK Float', 'RTK Fixed'];
      function paintStats(s) {
        const b = s.base || (s.svin && s.svin.lat !== undefined ? s.svin : null) || (s.pvt && s.pvt.ok ? s.pvt : null);
        live.set('rx', s.rate.rx); live.set('tx', s.rate.tx); live.set('age', b && veh() ? Kit.dist(distance(b, veh())) : '—');
        chips.innerHTML = [['base', t('hw.rtk.base')], ['G', 'GPS'], ['R', 'GLONASS'], ['E', 'Galileo'], ['C', 'BeiDou']].map(([k, l]) => `<span class="${s.live[k] ? 'on' : ''}">${esc(l)}</span>`).join('');
        const p = []; if (s.svin) p.push(`<div class="k-note ${s.svin.valid ? 'ok' : 'warn'}">${icon(s.svin.valid ? 'check' : 'clock')}<div><b>${esc(t(s.svin.valid ? 'hw.rtk.svDone' : s.svin.active ? 'hw.rtk.svRun' : 'hw.rtk.svIdle'))}</b><br>${esc(`${s.svin.dur} s · ±${s.svin.acc.toFixed(3)} m · ${s.svin.obs}`)}</div></div>`);
        if (b) p.push(`<div class="hw-dim mono">${esc(`${b.lat.toFixed(8)}, ${b.lng.toFixed(8)}, ${b.alt.toFixed(3)} m`)}${s.base ? ` · #${esc(s.base.station)}` : ''}</div>`);
        if (s.ver) p.push(`<div class="hw-dim">${esc(`${s.ver.sw} · ${s.ver.hw} · ${s.ver.ext.slice(0, 3).join(' · ')}`)}</div>`); if (s.hw) p.push(`<div class="hw-dim">${esc(`${t('hw.rtk.noise')} ${s.hw.noise} · AGC ${s.hw.agc.toFixed(0)}% · ${t('hw.rtk.jam')} ${s.hw.jam.toFixed(0)}%`)}</div>`);
        sv.innerHTML = p.join('');
        const by = {}; for (const x of s.sats) (by[x.sys] = by[x.sys] || []).push(x);
        bars.innerHTML = s.sats.length ? Object.entries(by).map(([k, l]) => `<div><small>${esc((SYS[k] || [k])[0])}</small><div class="hw-sats">${l.sort((x, y) => x.prn - y.prn).map((x) => `<span title="${esc(k)}${x.prn}: ${x.cn0} dB-Hz"><b>${x.cn0}</b><i style="height:${Math.max(2, Math.min(100, (x.cn0 - 15) / 40 * 74))}%;background:${(SYS[k] || SYS.S)[1]};opacity:${x.cn0 >= 40 ? 1 : 0.5}"></i><em>${x.prn}</em></span>`).join('')}</div></div>`).join('') : `<div class="empty-note">${esc(t('hw.rtk.noSat'))}</div>`;
        cnt.innerHTML = Object.entries(s.counts).sort((x, y) => x[0].localeCompare(y[0], undefined, { numeric: true })).map(([k, n]) => `<span><code>${esc(k)}</code><b>${n}</b></span>`).join('') || `<div class="empty-note">${esc(t('hw.none'))}</div>`;
        drawMap(b);
      }
      function paint() {
        go.innerHTML = `${icon(st.running ? 'x' : 'link')}<span>${esc(t(st.running ? 'hw.disconnect' : 'hw.connect'))}</span>`;
        status.innerHTML = st.running ? `<i class="${st.phase === 'running' ? 'ok' : 'warn'}"></i>${esc(t(`hw.ph.${st.phase}`))}${st.error ? ` — ${esc(HwUi.msg({ error: st.error.code, detail: st.error.detail }))}` : ''}` : '';
        el.querySelectorAll('[data-run]').forEach((x) => { x.disabled = st.phase !== 'running'; }); pick.disabled = st.running; srcBox.querySelectorAll('input,select,button').forEach((x) => { x.disabled = st.running; }); auto.input.disabled = st.running;
        if (st.running && st.file) status.title = st.file;
      }
      const gps = () => { const m = ctx.last('GPS_RAW_INT'); live.set('fix', m ? FIX[m.fields.fix_type] || '—' : '—'); }; ctx.interval(gps, 1000); gps();
      ctx.onSvc('hwrtk', 'state', (s) => { st = s; paint(); }); ctx.onSvc('hwrtk', 'stats', paintStats);
      el.append(grid(src, rx), h('<div class="hw-gap"></div>'), grid(s1, s2), h('<div class="hw-gap"></div>'), grid(s3, bc));
      paintSource(); paintRx(); paintBases(); paint(); if (cfg.source === 'serial' && cfg.baud) pp.querySelector('[data-b]').value = cfg.baud;
      paintStats({ rate: { rx: 0, tx: 0 }, live: {}, sats: [], counts: {}, base: null });
      return () => { dead = true; if (map && map.remove) map.remove(); };
    },
  });
})();
