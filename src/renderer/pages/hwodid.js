'use strict';

// Uzaktan kimlik / OpenDroneID (Mission Planner: Plugins/OpenDroneID2)
(() => {
  const { G, done, field, fields, select, input, row, portPicker, openWith, stats, grid } = HwUi;
  const UA = ['none', 'plane', 'heli', 'gyro', 'vtol', 'orni', 'glider', 'kite', 'balloon', 'captive', 'airship', 'chute', 'rocket', 'tethered', 'obstacle', 'other'];
  Planner.page({
    id: 'hw-odid', section: 'setup', order: 206, icon: 'user', title: 'hw.odid', desc: 'hw.odidD', group: G,
    async mount(el, ctx) {
      const svc = ctx.svc('hwodid'); const got = await svc.config(); let cfg = got.config; let st = got.state;
      const save = async (p) => { const r = await svc.save(p); cfg = r.config; st = r.state; paint(); };
      const S = (k, list, attr = '') => select(list, cfg[k] ?? 0, (v) => save({ [k]: Number(v) }), attr);
      const T = (k, max, attr = '') => input(cfg[k], (v) => save({ [k]: String(v).trim() }), `maxlength="${max}" ${attr}`); const N = (k, attr = '') => input(cfg[k], (v) => save({ [k]: v }), `type="number" step="any" ${attr}`);

      const c = Kit.card({ title: t('hw.live'), icon: 'signal' }); const live = stats([['arm', t('hw.id.ready'), ''], ['op', t('hw.id.opPos'), ''], ['sats', t('hw.id.sats'), ''], ['sent', t('hw.id.sent'), '']]); const why = h('<div class="hw-gap"></div>');
      const go = Kit.btn('', { cls: 'primary', online: true }, async () => { if (st.running) st = { ...st, ...(await svc.stop()) }; else { const r = await svc.start(); if (done(r, null)) st = r; } paint(); });
      const emer = Kit.btn(t('hw.id.emer'), { icon: 'alert', cls: 'danger' }, async () => { const on = cfg.descriptionType !== 1; if (on && !(await confirmBox(t('hw.id.emer'), esc(t('hw.id.emerQ')), { okText: t('hw.id.emer'), danger: true }))) return; const r = await svc.emergency(on, 'Pilot Emergency Status'); cfg = r.config; build(); paint(); });
      c.body.append(live, why, row(go, emer)); el.appendChild(c);

      const host = h('<div class="hw-gap"></div>'); el.appendChild(host); const pp = portPicker(ctx, { key: 'odid', baud: 9600 });
      const gpsBtn = Kit.btn('', {}, async () => { if (st.gpsOpen) st = await svc.gpsClose(); else { await pp.ready; const v = pp.value(); const r = await openWith(svc, v.path, () => svc.gpsOpen(v)); if (done(r, null)) st = r; } paint(); });
      const warn = h('<div></div>');
      function build() {
        const a = Kit.card({ title: t('hw.id.uas'), icon: 'takeoff' });
        a.body.append(fields(field(t('hw.id.type'), S('idType', [[0, t('hw.none')], [1, t('hw.id.serial')], [2, t('hw.id.caa')], [3, 'UTM UUID'], [4, t('hw.id.session')]])), field(t('hw.id.ua'), S('uaType', UA.map((k, i) => [i, t(`hw.ua.${k}`)])))), field(t('hw.id.uasId'), T('uasId', 20, 'data-id')), warn,
          fields(field(t('hw.id.rate'), N('rate', 'min="0.2" max="5"'))));
        const b = Kit.card({ title: t('hw.id.operator'), icon: 'user' });
        const eu = fields(field(t('hw.id.cat'), S('categoryEu', [[0, t('hw.id.undeclared')], [1, 'Open'], [2, 'Specific'], [3, 'Certified']])), field(t('hw.id.class'), S('classEu', [[0, t('hw.id.undeclared')], ...[0, 1, 2, 3, 4, 5, 6].map((n) => [n + 1, `C${n}`])]))); const euShow = () => eu.classList.toggle('hidden', cfg.classification !== 1); euShow();
        const cls = select([[0, t('hw.id.undeclared')], [1, t('hw.id.eu')]], cfg.classification, async (v) => { await save({ classification: Number(v) }); euShow(); });
        b.body.append(field(t('hw.id.opId'), T('operatorId', 20)), field(t('hw.id.classif'), cls), eu, fields(field(t('hw.id.descType'), S('descriptionType', [[0, t('hw.id.text')], [1, t('hw.id.emergency')], [2, t('hw.id.extended')]])), field(t('hw.id.desc'), T('description', 23))));
        const p = Kit.card({ title: t('hw.id.opPos'), icon: 'crosshair' }); const fix = h('<div></div>'); const gps = h('<div></div>');
        gps.append(pp, row(gpsBtn)); const here = Kit.btn(t('hw.id.fromVeh'), { icon: 'crosshair', online: true }, async () => { const v = ctx.tm; if (!Number.isFinite(v.lat) || !(v.lat || v.lon)) { toast(t('pl.err.hw_pos'), { type: 'err' }); return; } await save({ lat: v.lat, lng: v.lon, alt: v.altMsl ?? 0 }); build(); });
        fix.append(fields(field(t('hw.lat'), N('lat')), field(t('hw.lng'), N('lng')), field(t('hw.altEll'), N('alt'))), row(here));
        const show = () => { fix.classList.toggle('hidden', cfg.position !== 'fixed'); gps.classList.toggle('hidden', cfg.position === 'fixed'); }; show();
        p.body.append(fields(field(t('hw.rtk.source'), select([['gps', t('hw.id.nmea')], ['fixed', t('hw.id.fixed')]], cfg.position || 'gps', async (v) => { await save({ position: v, locationType: v === 'fixed' ? 2 : 1 }); build(); })), field(t('hw.id.locType'), S('locationType', [[0, t('hw.id.takeoff')], [1, t('hw.id.liveGnss')], [2, t('hw.id.fixed')]]))), fix, gps);
        const pr = h('<div class="hw-gap"></div>'); host.replaceChildren(grid(a, b, p), pr);
        Kit.paramForm(ctx, pr, [{ title: t('hw.params'), icon: 'gear', params: ['DID_ENABLE', 'DID_OPTIONS', 'DID_MAVPORT', 'DID_CANDRIVER', 'DID_BARO_ACC'] }], { emptyNote: false }); online();
      }
      const online = Kit.needOnline(ctx, el);
      function paint() {
        go.innerHTML = `${icon(st.running ? 'stop' : 'play')}<span>${esc(t(st.running ? 'hw.id.stop' : 'hw.id.start'))}</span>`; emer.querySelector('span').textContent = t(cfg.descriptionType === 1 ? 'hw.id.emerOff' : 'hw.id.emer');
        gpsBtn.innerHTML = `${icon(st.gpsOpen ? 'x' : 'link')}<span>${esc(t(st.gpsOpen ? 'hw.disconnect' : 'hw.connect'))}</span>`; pp.lock(st.gpsOpen);
        const a = st.arm; live.set('arm', a && !a.stale ? (a.status === 0 ? '✓' : '✕') : '—'); live.items.arm.classList.toggle('ok', !!a && !a.stale && a.status === 0); live.items.arm.classList.toggle('err', !!a && !a.stale && a.status !== 0);
        live.set('op', st.operator ? `${st.operator.lat.toFixed(5)}, ${st.operator.lng.toFixed(5)}` : '—'); live.set('sats', st.gps ? st.gps.sats : '—'); live.set('sent', st.sent || 0);
        why.replaceChildren(a && !a.stale && a.status !== 0 ? Kit.note(a.error || t('hw.id.notReady'), { type: 'err', icon: 'alert' }) : a && a.stale ? Kit.note(t('hw.id.stale'), { type: 'warn', icon: 'alert' }) : '');
        warn.replaceChildren(st.serialOk || !cfg.uasId ? '' : Kit.note(t('hw.id.badSerial'), { type: 'warn', icon: 'alert' }));
      }
      ctx.onSvc('hwodid', 'state', (s) => { st = s; paint(); });
      build(); paint();
    },
  });
})();
