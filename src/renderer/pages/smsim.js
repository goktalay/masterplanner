'use strict';

// Benzetim: ArduPilot SITL ve yerleşik deneme aracı. Mission Planner: SIMULATION ekranı (GCSViews/SITL.cs).
(() => {
  const DEFAULT_HOME = { lat: -35.3633515, lon: 149.1652412, alt: 584, heading: 353 };

  async function mount(el, ctx) {
    const svc = ctx.svc('smsim');
    const opt = await svc.options();
    if (!opt.ok) throw new Error(opt.detail || opt.error);
    const s = opt.settings;
    if (!opt.kinds[s.kind]) s.kind = 'copter';
    if (!opt.canDownload) s.source = 'file';
    let st = await svc.state();
    const save = () => svc.save({ kind: s.kind, model: s.model, channel: s.channel, home: s.home, speed: s.speed, wipe: s.wipe, extra: s.extra, params: s.params, paramFiles: s.paramFiles, source: s.source, exe: s.exe, count: s.count, link: s.link, builtin: s.builtin });
    let gone = false;
    ctx.cleanup(() => { gone = true; });

    // ---- Çalışan benzetim ----
    const live = Kit.card({ cls: 'sm-live hidden' });
    const errBox = h('<div></div>');
    el.append(live, errBox);

    async function openWindow(x) {
      // Aynı kapı için daha önce açılmış kayıt varsa o kullanılır
      const name = `SITL ${x.sysid} (:${x.port})`;
      const store = await window.api.getStore();
      const old = (store.connections || []).find((c) => c.type === 'tcp' && c.host === '127.0.0.1' && Number(c.port) === x.port);
      const r = old ? { ok: true, id: old.id } : await window.api.saveConnection({ name, type: 'tcp', host: '127.0.0.1', port: x.port, vehicle: 'auto' });
      if (!r.ok) { toast(t('pl.failed'), { type: 'err' }); return; }
      if (st.connected === x.port && r.id !== ctx.id) await svc.back(); // SITL bir kapıda tek istemci kabul eder
      await window.api.openConnection(r.id);
    }
    function paintLive() {
      const on = st.phase !== 'idle';
      live.classList.toggle('hidden', !on);
      errBox.innerHTML = '';
      if (st.error) errBox.appendChild(Kit.note(SmUI.err(st.error), { type: 'err', icon: 'alert' }));
      if (on) {
        const b = live.body; b.innerHTML = '';
        const title = st.mode === 'builtin' ? t('sm.builtin') : `${tOpt(`cf.v.${st.kind}`, st.kind)} · ${st.model}`;
        const head = h(`<div class="sm-livehead"><span class="sm-dot ${st.phase}"></span><div><b>${esc(title)}</b><small>${esc(t(`sm.phase.${st.phase}`))}${st.connected ? ` · tcp 127.0.0.1:${st.connected}` : ''}</small></div><span class="sm-gap"></span></div>`);
        if (st.back) head.appendChild(Kit.btn(t('sm.back', { name: st.oldName || '—' }), { icon: 'undo' }, async () => SmUI.done(await svc.back())));
        head.appendChild(Kit.btn(t('sm.stop'), { icon: 'stop', cls: 'danger' }, async () => SmUI.done(await svc.stop())));
        b.append(head, progress);
        if (st.items.length && st.phase !== 'preparing') {
          const usable = st.chain ? st.items.filter((x) => x.i === 0) : st.items;
          b.appendChild(Kit.table({ cols: [
            { title: 'SYSID', get: (x) => String(x.sysid), width: '70px' },
            { title: t('sm.port'), get: (x) => (usable.includes(x) ? `127.0.0.1:${x.port}` : t('sm.viaFirst')) },
            { title: t('sm.status'), html: true, get: (x) => `<span class="sm-dot ${x.alive ? 'running' : 'dead'}"></span> ${esc(x.alive ? t('sm.phase.running') : t('sm.exited', { code: x.note }))}` },
            { title: '', get: (x) => { const row = h('<div class="k-row sm-end"></div>'); if (x.alive && usable.includes(x) && st.phase === 'running') { if (st.connected === x.port) row.appendChild(h(`<span class="chip2">${icon('check')}${esc(t('sm.connectedHere'))}</span>`)); else row.appendChild(Kit.btn(t('sm.connectHere'), { icon: 'link', cls: 'sm' }, async () => SmUI.done(await svc.connect(x.port)))); row.appendChild(Kit.btn(t('pl.popout'), { icon: 'open', cls: 'sm' }, () => openWindow(x))); } return row; } },
          ], rows: st.items }));
        }
      }
      for (const b of startBtns) { b.dataset.off = on ? '1' : ''; if (!b.classList.contains('busy')) b.disabled = on; }
    }
    const progress = SmUI.bar();
    const startBtns = [];

    // ---- Başlangıç noktası ----
    const place = Kit.card({ title: t('sm.place'), icon: 'pin' });
    const mapEl = h('<div class="sm-map"></div>');
    const f = {
      lat: SmUI.input(s.home.lat, 'type="number" step="any" min="-90" max="90"'), lon: SmUI.input(s.home.lon, 'type="number" step="any" min="-180" max="180"'),
      alt: SmUI.input(s.home.alt, 'type="number" step="1"'), heading: SmUI.input(s.home.heading, 'type="number" step="1" min="0" max="360"'), speed: SmUI.input(s.speed, 'type="number" step="0.5" min="0.1" max="20"'),
    };
    const unit = (i, u) => { const w = h(`<span class="unit-wrap"><span>${esc(u)}</span></span>`); w.prepend(i); return w; };
    const grid = h('<div class="sm-form5"></div>');
    grid.append(SmUI.field(t('sm.lat'), f.lat), SmUI.field(t('sm.lon'), f.lon), SmUI.field(t('sm.alt'), unit(f.alt, 'm')), SmUI.field(t('sm.heading'), unit(f.heading, '°')), SmUI.field(t('sm.speed'), unit(f.speed, '×')));
    const hereBtn = Kit.btn(t('sm.fromVehicle'), { icon: 'crosshair', cls: 'sm' }, () => { const p = ctx.tm; setHome({ lat: p.lat, lon: p.lon }, true); });
    const defBtn = Kit.btn(t('sm.defaultPlace'), { icon: 'undo', cls: 'sm' }, () => { Object.assign(s.home, DEFAULT_HOME); paintHome(true); save(); });
    place.querySelector('.k-acts').append(hereBtn, defBtn);
    place.body.append(mapEl, grid);
    let map = null; let marker = null;
    const paintHere = () => { const p = ctx.tm; const ok = ctx.online && Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat || p.lon); hereBtn.classList.toggle('hidden', !ok || st.back); };
    ctx.on('state', paintHere);
    function paintHome(center) {
      f.lat.value = Number(s.home.lat).toFixed(7).replace(/0+$/, ''); f.lon.value = Number(s.home.lon).toFixed(7).replace(/0+$/, ''); f.alt.value = Math.round(s.home.alt * 10) / 10; f.heading.value = s.home.heading;
      if (marker) { marker.setLngLat([s.home.lon, s.home.lat]); marker.el.querySelector('i').style.transform = `rotate(${s.home.heading}deg)`; }
      if (map && center) map.jumpTo({ center: [s.home.lon, s.home.lat] });
    }
    async function setHome(p, center) {
      s.home.lat = p.lat; s.home.lon = p.lon; paintHome(center); save();
      const a = await Terrain.at(p.lat, p.lon); // arazi yüksekliği bilinirse irtifa da güncellenir
      if (a !== null && !gone && s.home.lat === p.lat && s.home.lon === p.lon) { s.home.alt = a; paintHome(false); save(); }
    }
    for (const k of ['lat', 'lon']) f[k].onchange = () => { const v = Number(f[k].value); const max = k === 'lat' ? 90 : 180; if (f[k].value !== '' && Math.abs(v) <= max) setHome({ lat: s.home.lat, lon: s.home.lon, [k]: v }, true); else paintHome(false); };
    f.alt.onchange = () => { if (Number.isFinite(Number(f.alt.value))) s.home.alt = Number(f.alt.value); paintHome(false); save(); };
    f.heading.onchange = () => { s.home.heading = ((Math.round(Number(f.heading.value)) || 0) % 360 + 360) % 360; paintHome(false); save(); };
    f.speed.onchange = () => { s.speed = Math.min(20, Math.max(0.1, Number(f.speed.value) || 1)); f.speed.value = s.speed; save(); };

    // ---- SITL ----
    const sitl = Kit.card({ title: 'ArduPilot SITL', icon: 'terminal' });
    const kinds = SmUI.seg(Object.keys(opt.kinds).map((k) => ({ v: k, art: k, label: tOpt(`cf.v.${k}`, k) })), s.kind, (k) => { s.kind = k; s.model = opt.kinds[k].models[0]; paintKind(); save(); });
    kinds.classList.add('sm-kinds');
    const listId = `sm-models-${Date.now()}`;
    const model = SmUI.input(s.model, `list="${listId}" spellcheck="false"`); const models = h(`<datalist id="${listId}"></datalist>`);
    model.onchange = () => { s.model = model.value.trim() || opt.kinds[s.kind].models[0]; model.value = s.model; paintKind(); save(); };
    model.onfocus = () => { model.placeholder = model.value; model.value = ''; }; // liste bütün modelleri göstersin
    model.onblur = () => { if (!model.value) model.value = s.model; };
    const source = SmUI.select([...(opt.canDownload ? [{ v: 'download', label: t('sm.src.download') }, { v: 'cache', label: t('sm.src.cache') }] : []), { v: 'file', label: t('sm.src.file') }], s.source);
    source.onchange = () => { s.source = source.value; paintKind(); save(); };
    const channel = SmUI.select([{ v: 'stable', label: t('sm.ch.stable') }, { v: 'beta', label: t('sm.ch.beta') }, { v: 'dev', label: t('sm.ch.dev') }], s.channel);
    channel.onchange = () => { s.channel = channel.value; save(); };
    const channelField = SmUI.field(t('sm.channel'), channel);
    const exeRow = h('<div class="sm-file"><span class="mono"></span></div>');
    exeRow.appendChild(Kit.btn(t('common.choose'), { icon: 'folder', cls: 'sm' }, async () => { const r = await svc.pickExe(s.kind); if (SmUI.done(r)) { s.exe[s.kind] = r.file; s.source = 'file'; source.value = 'file'; paintKind(); } }));
    const exeField = SmUI.field(t('sm.exe'), exeRow);
    const count = SmUI.input(s.count, 'type="number" min="1" max="50" step="1"');
    count.onchange = () => { s.count = Math.max(1, Math.min(50, Math.round(Number(count.value)) || 1)); count.value = s.count; paintKind(); save(); };
    const link = SmUI.select([{ v: 'multi', label: t('sm.link.multi') }, { v: 'chain', label: t('sm.link.chain') }], s.link);
    link.onchange = () => { s.link = link.value; save(); };
    const linkField = SmUI.field(t('sm.link'), link);
    const extra = SmUI.input(s.extra, 'spellcheck="false" placeholder="--rate 400"'); extra.onchange = () => { s.extra = extra.value; save(); };
    const useParams = SmUI.toggle(t('sm.params.default'), s.params, (v) => { s.params = v; save(); });
    const wipe = SmUI.toggle(t('sm.wipe'), s.wipe, (v) => { s.wipe = v; save(); });
    const files = h('<div class="sm-files"></div>');
    const paintFiles = () => {
      files.innerHTML = '';
      for (const p of s.paramFiles) { const c = h(`<span class="chip2" title="${esc(p)}">${icon('file')}${esc(p.split(/[\\/]/).pop())}<button type="button" class="sm-x" title="${esc(t('common.delete'))}">${icon('x')}</button></span>`); c.querySelector('button').onclick = () => { s.paramFiles = s.paramFiles.filter((x) => x !== p); paintFiles(); save(); }; files.appendChild(c); }
      files.appendChild(Kit.btn(t('sm.params.add'), { icon: 'plus', cls: 'sm' }, async () => { const r = await svc.pickParams(); if (r.files) { s.paramFiles = [...new Set([...s.paramFiles, ...r.files])]; paintFiles(); save(); } }));
    };
    paintFiles();
    const ext = Kit.note(t('sm.external'), { icon: 'info' });
    const form = h('<div class="sm-form2"></div>');
    form.append(SmUI.field(t('sm.model'), model), SmUI.field(t('sm.source'), source), channelField, exeField, SmUI.field(t('sm.count'), count), linkField, SmUI.field(t('sm.extra'), extra, 'sm-wide'));
    const start = Kit.btn(t('sm.start'), { icon: 'play', cls: 'primary' }, async () => { if (!(await leave())) return; const r = await svc.start({ ...s }); if (SmUI.done(r)) toast(t('sm.started'), { type: 'ok' }); });
    startBtns.push(start);
    const foot = h('<div class="k-row sm-foot"></div>');
    foot.append(start, Kit.btn(t('sm.folder'), { icon: 'folder' }, async () => SmUI.done(await svc.openFolder())));
    sitl.body.append(kinds, form, models, ext, h('<div class="k-row sm-toggles"></div>'), files, foot);
    sitl.body.querySelector('.sm-toggles').append(useParams, wipe);
    function paintKind() {
      const k = opt.kinds[s.kind];
      kinds.set(s.kind); model.value = s.model;
      models.innerHTML = k.models.map((m) => `<option value="${esc(m)}"></option>`).join('');
      ext.classList.toggle('hidden', !k.external.includes(s.model.split(':')[0]));
      channelField.classList.toggle('hidden', s.source === 'file'); exeField.classList.toggle('hidden', s.source !== 'file');
      exeRow.querySelector('span').textContent = s.exe[s.kind] || t('pl.none'); exeRow.title = s.exe[s.kind] || '';
      linkField.classList.toggle('hidden', !(s.count > 1 && s.kind === 'copter'));
    }

    // ---- Yerleşik deneme aracı ----
    const own = Kit.card({ title: t('sm.builtin'), icon: 'flask', note: t('sm.builtinNote') });
    const own2 = SmUI.input(s.builtin.count, 'type="number" min="1" max="10" step="1"');
    own2.onchange = () => { s.builtin.count = Math.max(1, Math.min(10, Math.round(Number(own2.value)) || 1)); own2.value = s.builtin.count; save(); };
    const go = Kit.btn(t('sm.start'), { icon: 'play', cls: 'primary' }, async () => { if (!(await leave())) return; const r = await svc.startBuiltin({ home: s.home, speed: s.speed, count: s.builtin.count }); if (SmUI.done(r)) toast(t('sm.started'), { type: 'ok' }); });
    startBtns.push(go);
    const ownRow = h('<div class="sm-ownrow"></div>'); ownRow.append(SmUI.field(t('sm.count'), own2), go);
    own.body.append(ownRow);
    const faults = Kit.card({ title: t('sm.fail.title'), icon: 'bolt', note: t('sm.fail.desc'), actions: [Kit.btn(t('common.open'), { icon: 'arrowRight', cls: 'sm' }, () => ctx.open('smfail'))] });

    // Gerçek araca bağlıyken başlatmak o bağlantıyı keser: sor
    async function leave() {
      if (!ctx.online || st.back || ctx.replay) return true;
      const armed = ctx.vehicle && ctx.vehicle.armed;
      return !!(await confirmBox(t('sm.leave'), esc(t(armed ? 'sm.leaveArmed' : 'sm.leaveMsg')), { okText: t('sm.start'), danger: armed }));
    }

    const cols = h('<div class="sm-cols"></div>'); const left = h('<div></div>'); const right = h('<div></div>');
    left.append(place, own, faults); right.append(sitl); cols.append(left, right); el.appendChild(cols);

    // ---- Çıktı ----
    const out = SmUI.consoleBox(t('sm.noOutput'));
    const con = Kit.card({ title: t('sm.output'), icon: 'terminal', actions: [Kit.btn(t('common.copy'), { icon: 'copy', cls: 'sm' }, () => { window.api.copyText(out.innerText); toast(t('pl.done'), { type: 'ok' }); }), Kit.btn(t('sm.clear'), { icon: 'broom', cls: 'sm' }, () => out.clear())] });
    con.body.appendChild(out); right.appendChild(con);
    const fmt = (list) => list.map((x) => ({ text: x.line, tag: x.i >= 0 && st.items.length > 1 ? `#${x.i + 1}` : '', cls: x.i < 0 ? 'dim' : /^✕|error|panic/i.test(x.line) ? 'err' : '' }));

    ctx.onSvc('smsim', 'state', (x) => { if (x.phase === 'preparing' && st.phase === 'idle') out.clear(); st = x; paintLive(); paintHere(); });
    ctx.onSvc('smsim', 'log', (list) => out.add(fmt(list)));
    ctx.onSvc('smsim', 'progress', (p) => { if (!p) progress.set(null); else progress.set(p.total ? (p.received / p.total) * 100 : -1, `${p.name} · ${formatSize(p.received)}${p.total ? ` / ${formatSize(p.total)}` : ''}`); });
    paintKind(); paintLive(); paintHere(); paintHome(false);
    out.add(fmt((await svc.log()).log || []));

    MapKit.create({ container: mapEl, center: [s.home.lon, s.home.lat], zoom: 15, settings: ctx.settings, topDown: true }).then((m) => {
      if (gone) { m.map.remove(); return; }
      map = m.map;
      marker = new m.Marker({ element: h(`<div class="sm-home"><i>${icon('up')}</i></div>`) }).setLngLat([s.home.lon, s.home.lat]).addTo(map);
      map.on('click', (e) => setHome({ lat: e.lngLat.lat, lon: e.lngLat.lng }, false));
      paintHome(false);
      ctx.cleanup(() => map.remove());
    });
    return { resize: () => map && map.resize() };
  }
  Planner.page({ id: 'smsim', section: 'sim', order: 1, icon: 'monitor', title: 'sm.sim.title', desc: 'sm.sim.desc', mount });
})();
