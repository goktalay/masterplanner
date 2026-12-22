'use strict';

// Uçuş haritası: araç (3B model / ok), uçulan yol, ev, görev, çit, yön çizgileri, ADS-B, öbür araçlar, uçuşa yasak bölgeler,
// kamera izleri ve ilgi noktaları; sağ tık menüsünden araca komut.
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const LAYERS = ['track', 'mission', 'fence', 'lines', 'turn', 'adsb', 'peers', 'nofly', 'poi', 'photos', 'footprint', 'gimbal'];
  const PT = (lat, lon, alt = 0, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [lon, lat, alt] } });
  const LS = (pts, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: pts } });
  const PG = (pts, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...pts.map((p) => [p[1], p[0]]), [pts[0][1], pts[0][0]]]] } });
  const FC = (features) => ({ type: 'FeatureCollection', features });
  const ARROW = (fill) => `<svg viewBox="0 0 48 48"><path d="M24 4 L34 40 L24 33 L14 40 Z" fill="${fill}" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/></svg>`;
  const PLANE = (fill) => `<svg viewBox="0 0 48 48"><path d="M24 4 C26 4 27 8 27 13 L27 18 L44 28 L44 32 L27 27 L27 37 L32 41 L32 44 L24 42 L16 44 L16 41 L21 37 L21 27 L4 32 L4 28 L21 18 L21 13 C21 8 22 4 24 4 Z" fill="${fill}" stroke="#0b1220" stroke-width="1.6"/></svg>`;
  const fin = Number.isFinite;

  FDX.mountMap = (host, ctx) => {
    const cfg = { follow: true, show: Object.fromEntries(LAYERS.map((l) => [l, !['footprint', 'turn'].includes(l)])), hfov: 63, vfov: 43 };
    const data = { poi: [], nofly: [] };
    const save = () => ctx.save('fd.map', cfg);
    host.innerHTML = `<div class="fd-map-c"></div><div class="fd-map-tools">
      <button class="icon-btn" data-a="follow" title="${esc(t('fd.follow'))}">${icon('crosshair')}</button><button class="icon-btn" data-a="in" title="${esc(t('fd.zoomIn'))}">${icon('plus')}</button><button class="icon-btn" data-a="out" title="${esc(t('fd.zoomOut'))}">${icon('minus')}</button>
      <button class="icon-btn" data-a="fit" title="${esc(t('fd.fitAll'))}">${icon('expand')}</button><button class="icon-btn" data-a="clear" title="${esc(t('fd.clearTrack'))}">${icon('broom')}</button>
      <button class="icon-btn" data-a="show" title="${esc(t('fd.overlays'))}">${icon('eye')}</button><button class="icon-btn" data-a="layers" title="${esc(t('mk.title'))}">${icon('layers')}</button></div>
      <div class="fd-map-note hidden"></div><div class="fd-map-pos mono"></div>`;
    let map = null; let flat = false; let Marker = null; let ready = false; let gone = false; let raf = 0;
    let shown = null; let marker = null; let model = false; let trackRev = -1; let trackAt = 0; let linesAt = 0;
    let lastPeers = 0; let missionKey = ''; let menuAt = null; let inZone = '';
    const wpMarks = []; const pool = { adsb: new Map(), peers: new Map(), poi: new Map() }; let homeMark = null; let homeKey = '';
    const alt = () => (fin(ctx.tm.altRel) ? ctx.tm.altRel : 0);
    const set = (id, f) => { const s = map && map.getSource(id); if (s) s.setData(FC(f)); };

    ctx.load('fd.map').then((d) => { if (d) { Object.assign(cfg, d, { show: { ...cfg.show, ...(d.show || {}) } }); paintFollow(); redraw(); } });
    ctx.load('fd.poi').then((d) => { if (Array.isArray(d)) { data.poi = d; drawPoi(); } });
    ctx.load('fd.nofly').then((d) => { if (Array.isArray(d)) { data.nofly = d; drawNofly(); } });

    const paintFollow = () => host.querySelector('[data-a=follow]').classList.toggle('active', cfg.follow);
    paintFollow();

    // --- Çizim ---
    function mk(html, cls, title = '') { const el = h(`<div class="${cls}">${html}</div>`); if (title) el.title = title; return new Marker({ element: el }); }
    function redraw() { trackRev = -1; missionKey = ''; linesAt = 0; lastPeers = 0; drawPoi(); drawNofly(); drawPhotos(); }
    function drawMission() {
      const m = (ctx.vehicle && ctx.vehicle.mission) || { path: [] }; const doc = FDX.watch.mission;
      const key = `${cfg.show.mission}|${cfg.show.fence}|${m.current}|${m.count}|${(m.path || []).map((p) => `${p.lat},${p.lon},${p.alt}`).join(';')}|${doc ? doc.at : 0}`;
      if (key === missionKey) return;
      missionKey = key;
      for (const x of wpMarks.splice(0)) x.remove();
      const p = cfg.show.mission ? m.path || [] : [];
      set('mission', p.length > 1 ? [LS(p.map((q) => [q.lon, q.lat, q.alt || 0]))] : []);
      for (const q of p) {
        if (q.index < 0) continue;
        const el = mk(String(q.index + 1), `fd-wp ${q.index === m.current ? 'cur' : ''}`, `${q.index + 1} · ${Kit.alt(q.alt)}`);
        el.setLngLat([q.lon, q.lat, q.alt || 0]).addTo(map); wpMarks.push(el);
      }
      const f = []; const fence = cfg.show.fence && doc && doc.mission.fence;
      if (fence) {
        for (const g of fence.polygons || []) if (g.points && g.points.length > 2) f.push(PG(g.points, { color: g.inclusion ? '#34d399' : '#f87171' }));
        for (const c of fence.circles || []) f.push(PG(FD.circle(c.lat, c.lon, c.radius), { color: c.inclusion ? '#34d399' : '#f87171' }));
      }
      if (cfg.show.fence && doc) for (const r of doc.mission.rally || []) { const el = mk('R', 'fd-wp rally', t('fd.rally')); el.setLngLat([r.lon, r.lat, r.alt || 0]).addTo(map); wpMarks.push(el); }
      set('fence', f);
    }
    function drawPoi() {
      if (!ready) return;
      for (const m of pool.poi.values()) m.remove(); pool.poi.clear();
      if (!cfg.show.poi) return;
      data.poi.forEach((p, i) => {
        const m = mk(`${icon('flag')}<span>${esc(p.name)}</span>`, 'fd-poi'); m.setLngLat([p.lon, p.lat, 0]).addTo(map); pool.poi.set(i, m);
        m.el.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); poiMenu(e, p); };
      });
    }
    function drawNofly() { if (ready) set('nofly', cfg.show.nofly ? data.nofly.filter((z) => !z.off).flatMap((z) => z.shapes.map((s) => (s.kind === 'polygon' ? PG(s.points, { color: '#a855f7' }) : s.kind === 'line' ? LS(s.points.map((p) => [p[1], p[0], 0]), { color: '#a855f7' }) : null)).filter(Boolean)) : []); }
    function drawPhotos() {
      if (!ready) return;
      const l = cfg.show.photos ? FDX.watch.photos : []; const min = Number(ctx.param('CAM1_INTRVAL_MIN') ?? ctx.param('CAM_MIN_INTERVAL')) || 0; const lim = min > 20 ? min / 1000 : min;
      set('photos', l.map((p) => PT(p.lat, p.lon, p.altRel || 0, {})));
      const f = [];
      for (const p of l.slice(-4)) { const q = FD.footprint({ lat: p.lat, lon: p.lon, agl: p.altRel, roll: p.roll, pitch: p.pitch, yaw: p.yaw }, cfg.hfov, cfg.vfov); if (q) f.push(LS([...q, q[0]].map((c) => [c[1], c[0], 0]), { color: lim && p.gap !== null && p.gap < lim ? '#f59e0b' : '#dc143c' })); }
      set('prints', f);
    }
    // Yönler: burun (kırmızı), yer yönü (siyah), rota yönü (turuncu), hedef yönü (yeşil); dönüş yayı; gimbal; canlı kamera izi
    function drawLines(x) {
      const s = FDX.src(); const f = []; const a = Math.max(0, alt()); const from = [x.lon, x.lat];
      const len = Math.min(20000, Math.max(30, (156543 * Math.cos((x.lat * Math.PI) / 180) / 2 ** map.getZoom()) * 160));
      const ray = (b, color) => { if (!fin(b)) return; const q = FD.offset(from[1], from[0], b, len); f.push(LS([[from[0], from[1], a], [q[1], q[0], a]], { color })); };
      if (cfg.show.lines) { ray(FD.value('target_bearing', s), '#22c55e'); ray(FD.value('nav_bearing', s), '#f97316'); if (x.groundspeed > 1) ray(FD.value('groundcourse', s), '#f1f5f9'); ray(x.heading, '#ef4444'); }
      const r = FD.value('radius', s);
      if (cfg.show.turn && fin(r) && Math.abs(r) > 5 && Math.abs(r) < 5000) { // önümüzdeki yay: merkez yatış yönünde
        const cog = FD.value('groundcourse', s) ?? x.heading; const side = r > 0 ? 90 : -90; const c = FD.offset(x.lat, x.lon, cog + side, Math.abs(r)); const p = [];
        for (let i = 0; i <= 18; i++) { const q = FD.offset(c[0], c[1], cog - side + (Math.sign(r) * i * 10), Math.abs(r)); p.push([q[1], q[0], a]); }
        f.push(LS(p, { color: '#f472b6' }));
      }
      const g = FDX.gimbalNow && FDX.gimbalNow();
      if (cfg.show.gimbal && g && a > 1) { const q = FD.lookAt(x.lat, x.lon, a, g.pitch, g.yaw); if (q && FD.distance(x.lat, x.lon, q[0], q[1]) < 20000) { f.push(LS([[x.lon, x.lat, a], [q[1], q[0], 0]], { color: '#38bdf8' })); f.push(LS(FD.circle(q[0], q[1], Math.max(2, len / 40), 20).map((c) => [c[1], c[0], 0]), { color: '#38bdf8' })); } }
      if (cfg.show.footprint && a > 1) { const cam = (ctx.last('CAMERA_FOV_STATUS') || {}).fields || {}; const q = FD.footprint({ lat: x.lat, lon: x.lon, agl: a, roll: g ? 0 : x.roll, pitch: g ? g.pitch + 90 : x.pitch, yaw: g ? g.yaw : x.heading }, cam.hfov > 0 ? cam.hfov : cfg.hfov, cam.vfov > 0 ? cam.vfov : cfg.vfov); if (q) f.push(LS([...q, q[0]].map((c) => [c[1], c[0], 0]), { color: '#fde047' })); }
      set('lines', f);
    }
    // Hareketli işaret havuzu (ADS-B, öbür araçlar)
    function sync(name, list, make, move) {
      const p = pool[name]; const seen = new Set();
      for (const o of list) { const k = o.key; seen.add(k); let m = p.get(k); if (!m) { m = make(o); p.set(k, m); m.setLngLat([o.lon, o.lat, o.rel || 0]).addTo(map); } m.setLngLat([o.lon, o.lat, o.rel || 0]).setRotation(o.heading || 0); move(m, o); }
      for (const [k, m] of p) if (!seen.has(k)) { m.remove(); p.delete(k); }
    }
    function drawTraffic() {
      const now = Date.now(); const homeAlt = fin(ctx.tm.homeAlt) ? ctx.tm.homeAlt : fin(ctx.tm.altMsl) ? ctx.tm.altMsl - alt() : 0;
      const all = cfg.show.adsb ? FDX.watch.adsb.get(now) : []; const isOa = (a) => a.type === 255 && a.callsign === 'OA_DB';
      const list = all.filter((a) => !isOa(a)).slice(0, 200).map((a) => ({ ...a, key: a.id, rel: Math.max(0, a.alt - homeAlt) }));
      const c = { 0: '#22c55e', 1: '#f97316', 2: '#ef4444' };
      sync('adsb', list, () => mk(PLANE('#22c55e'), 'fd-craft adsb'), (m, a) => {
        const col = c[a.threat || 0]; if (m.col !== col) { m.col = col; m.el.innerHTML = PLANE(col); }
        m.el.title = `${a.callsign || a.id.toString(16).toUpperCase().padStart(6, '0')} · ${Kit.alt(a.alt, 0)} ASL · ${Kit.speed(a.speed, 0)} · ${Math.round(a.heading)}°${a.squawk ? ` · ${String(a.squawk).padStart(4, '0')}` : ''}${fin(ctx.tm.altMsl) ? ` · Δ ${Kit.alt(a.alt - ctx.tm.altMsl, 0)}` : ''}`;
      });
      set('oa', all.filter((a) => isOa(a) && now - a.at < 10000).map((a) => PG(FD.circle(a.lat, a.lon, Math.max(0.2, a.squawk / 100), 24), { color: '#ef4444' })));
      const v = ctx.vehicle; const peers = cfg.show.peers ? (ctx.peers || []).filter((p) => fin(p.lat) && (p.lat || p.lon) && !(v && p.sysid === v.sysid)).map((p) => ({ ...p, key: p.sysid, rel: Math.max(0, p.altRel || 0) })) : [];
      sync('peers', peers, (p) => { const m = mk(`${ARROW('#60a5fa')}`, 'fd-craft peer'); m.el.onclick = async () => { const r = await ctx.call('selectVehicle', p.sysid, p.compid); if (r && r.ok === false) Kit.done(r); }; return m; }, (m, p) => { m.el.title = `#${p.sysid} · ${Kit.alt(p.altRel)}`; });
    }
    function checkZone(x) {
      let hit = '';
      if (cfg.show.nofly) for (const z of data.nofly) if (!z.off) for (const s of z.shapes) if (s.kind === 'polygon' && FD.inside(x.lat, x.lon, s.points)) hit = s.name || z.name;
      if (hit && hit !== inZone) { toast(t('fd.inNofly'), { type: 'err', sub: hit }); FDX.speak(t('fd.inNofly')); }
      inZone = hit;
    }

    // --- Döngü ---
    function tick() {
      if (gone) return;
      raf = requestAnimationFrame(tick);
      if (!ready) return;
      const x = ctx.tm; const now = Date.now(); const W = FDX.watch;
      if (W.trackRev !== trackRev && now - trackAt > 500) {
        trackRev = W.trackRev; trackAt = now; const p = cfg.show.track && W.track.length > 1 ? W.track : [];
        set('track', p.length ? [LS(p.map((q) => [q[0], q[1]]))] : []); if (map.setPath3d) map.setPath3d(p.slice());
      }
      if (now - lastPeers > 500) { lastPeers = now; drawMission(); drawTraffic(); }
      const has = ctx.vehicle && fin(x.lat) && fin(x.lon) && (x.lat || x.lon);
      if (!has) return;
      const tgt = [x.lon, x.lat, Math.max(0, alt())];
      if (!shown || FD.distance(shown[1], shown[0], tgt[1], tgt[0]) > 500) { const first = !shown; shown = tgt.slice(); if (first) { marker = mk(ARROW('#f43f5e'), 'fd-craft'); marker.setLngLat(shown).addTo(map); } map.jumpTo({ center: shown, zoom: 16.5 }); }
      for (let i = 0; i < 3; i++) shown[i] += (tgt[i] - shown[i]) * 0.18;
      marker.setLngLat(shown).setRotation(x.heading || 0);
      if (map.setVehicle) { const ok = map.setVehicle({ lon: shown[0], lat: shown[1], alt: shown[2], heading: x.heading, pitch: x.pitch, roll: x.roll, mavType: ctx.vehicle.mavType }); marker.el.style.visibility = ok && model ? 'hidden' : ''; }
      if (cfg.follow && !map.isEasing() && !(map.dragPan && map.dragPan.isActive())) map.jumpTo({ center: shown });
      if (now - linesAt > 200) {
        linesAt = now; drawLines(x);
        const d = 0.00004; set('craft', shown[2] > 1 ? [{ type: 'Feature', properties: { base: shown[2], top: shown[2] }, geometry: { type: 'Polygon', coordinates: [[[shown[0] - d, shown[1] - d], [shown[0] + d, shown[1] - d], [shown[0] + d, shown[1] + d], [shown[0] - d, shown[1] + d], [shown[0] - d, shown[1] - d]]] } }] : []);
        const hk = fin(x.homeLat) && (x.homeLat || x.homeLon) ? `${x.homeLat},${x.homeLon}` : '';
        if (hk !== homeKey) { homeKey = hk; if (homeMark) homeMark.remove(); homeMark = null; if (hk) { homeMark = mk(icon('home'), 'fd-home', t('hud.home')); homeMark.setLngLat([x.homeLon, x.homeLat, 0]).addTo(map); set('home', [PT(x.homeLat, x.homeLon)]); } }
        checkZone(x);
      }
    }

    // --- Komutlar ---
    const FRAMES = [[3, 'fd.frame.rel'], [0, 'fd.frame.msl'], [11, 'fd.frame.terrain']];
    async function flyTo(lat, lon, a, frame = 3) {
      const r = frame === 3 ? await ctx.call('goto', lat, lon, a) : await ctx.command('DO_REPOSITION', [-1, 1, 0, NaN, lat, lon, a], { int: { frame } });
      if (Kit.done(r, t('fd.sent'))) set('target', [PT(lat, lon, 0)]);
    }
    // Mission Planner gibi: bu bağlantıda irtifa henüz seçilmediyse “buraya uç” önce irtifayı sorar (öneri: havadaysa şimdiki irtifa)
    let altSet = false; ctx.on('online', () => { altSet = false; });
    const lastAlt = () => { const v = ctx.vehicle || {}; if (!altSet && alt() > 2) return Math.round(alt()); const s = cfg.flyAlt; return fin(s) ? s : v.vehicle === 'copter' || v.vehicle === 'heli' ? 10 : 100; };
    // İrtifa ve başvuru sorar; koordinat yoksa onu da
    async function flyDialog(p) {
      const u = FDX.units().alt;
      const r = await openModal({
        title: t('fd.flyTo'), iconName: 'pin', width: 420,
        body: `<div class="op-form">${p ? '' : `<div class="field"><label>${esc(t('fd.coords'))}</label><input class="input mono" data-c placeholder="39.92553;32.86630"></div>`}<div class="field"><label>${esc(t('hud.alt'))}</label><div class="unit-wrap"><input class="input" type="number" step="any" data-alt value="${Number((lastAlt() * u.k).toFixed(1))}"><span>${esc(u.unit)}</span></div></div>
          <div class="field"><label>${esc(t('fd.frame'))}</label><select class="input" data-fr>${FRAMES.map(([f, k]) => `<option value="${f}" ${f === (cfg.frame ?? 3) ? 'selected' : ''}>${esc(t(k))}</option>`).join('')}</select></div></div>`,
        buttons: [{ label: t('common.cancel'), value: null }, { label: t('fd.flyTo'), cls: 'primary', onClick: (m) => {
          const c = p || FD.parseCoords(m.querySelector('[data-c]').value); if (!c) { m.querySelector('[data-c]').classList.add('invalid'); return false; }
          const n = c.alt ?? null; const a = n !== null ? n : Number(m.querySelector('[data-alt]').value) / u.k; if (!fin(a)) return false;
          return { lat: c.lat, lon: c.lon, alt: a, frame: Number(m.querySelector('[data-fr]').value) };
        } }],
      });
      if (!r) return;
      cfg.flyAlt = r.alt; cfg.frame = r.frame; altSet = true; save();
      await flyTo(r.lat, r.lon, r.alt, r.frame);
    }
    async function pointCamera(p) {
      if (p) {
        const a = await FDX.askNumber(t('fd.roi'), t('fd.roiAlt'), 0, FDX.units().alt); if (a === null) return;
        Kit.done(await ctx.command('DO_SET_ROI', [0, 0, 0, 0, p.lat, p.lon, a], { int: { frame: 3 } }), t('fd.sent')); return;
      }
      const s = await prompt(t('fd.roiCoords'), { label: t('fd.coordsAlt'), placeholder: '39.92553;32.86630;900' }); if (!s) return;
      const c = FD.parseCoords(s); if (!c) { toast(t('fd.badCoords'), { type: 'err' }); return; }
      const a = c.alt !== null ? c.alt : await Terrain.at(c.lat, c.lon); if (!fin(a)) { toast(t('fd.noTerrain'), { type: 'err' }); return; }
      Kit.done(await ctx.command('DO_SET_ROI', [0, 0, 0, 0, c.lat, c.lon, a], { int: { frame: 0 } }), t('fd.sent'));
    }
    async function ground(p) { // arazi yüksekliği; veri yoksa kullanıcıya sorulur
      const a = await Terrain.at(p.lat, p.lon).catch(() => null);
      return fin(a) ? a : FDX.askNumber(t('fd.noTerrain'), t('fd.groundAlt'), fin(ctx.tm.homeAlt) ? ctx.tm.homeAlt : 0, FDX.units().alt);
    }
    async function setHome(p) {
      const a = await ground(p); if (a === null) return;
      await FDX.ask(t('fd.setHome'), `${t('fd.setHomeMsg')} (${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}, ${Kit.alt(a)})`, () => ctx.command('DO_SET_HOME', [0, 0, 0, 0, p.lat, p.lon, a], { int: { frame: 0 } }), { danger: false });
    }
    async function setOrigin(p) {
      const a = await ground(p); if (a === null) return;
      await FDX.ask(t('fd.setOrigin'), `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}, ${Kit.alt(a)}`, async () => {
        const got = new Promise((res) => { const off = ctx.onMessage('GPS_GLOBAL_ORIGIN', () => { off(); res({ ok: true }); }, { every: true }); setTimeout(() => { off(); res({ ok: false, error: 'timeout' }); }, 3000); });
        const r = await ctx.send('SET_GPS_GLOBAL_ORIGIN', { latitude: Math.round(p.lat * 1e7), longitude: Math.round(p.lon * 1e7), altitude: Math.round(a * 1000) });
        return r && r.ok === false ? r : got;
      });
    }
    async function takeoff() {
      const a = await FDX.askNumber(t('fd.takeoff'), t('hud.alt'), fin(cfg.toAlt) ? cfg.toAlt : 5, { ...FDX.units().alt, min: 0.5, max: 500 }); if (a === null) return;
      cfg.toAlt = a; save();
      await FDX.ask(t('fd.takeoff'), t('fd.takeoffMsg', { alt: Kit.alt(a) }), () => ctx.call('takeoff', a), { okText: t('fd.takeoff') });
    }
    async function startHere(p) {
      const m = ctx.vehicle.mission; const n = FD.nearestWp(m.path, p.lat, p.lon); if (!n) return;
      await FDX.ask(t('fd.startHere'), t('fd.startHereMsg', { n: n.index + 1 }), async () => { const r = await ctx.call('setMissionCurrent', n.index); return r.ok ? ctx.call('setMode', 'Auto') : r; });
    }

    // --- İlgi noktaları ---
    const savePoi = () => { ctx.save('fd.poi', data.poi); drawPoi(); };
    async function addPoi(p) {
      let q = p;
      if (!q) { const s = await prompt(t('fd.poiAdd'), { label: t('fd.coords'), placeholder: '39.92553;32.86630' }); if (!s) return; q = FD.parseCoords(s); if (!q) { toast(t('fd.badCoords'), { type: 'err' }); return; } }
      const name = await prompt(t('fd.poiAdd'), { label: t('fd.name') }); if (!name) return;
      data.poi.push({ lat: q.lat, lon: q.lon, name }); savePoi();
    }
    const poiMenu = (e, p) => contextMenu(e.clientX, e.clientY, [
      { label: t('fd.flyTo'), icon: 'pin', disabled: !ctx.online, action: () => flyDialog(p) }, { label: t('fd.roi'), icon: 'eyeTarget', disabled: !ctx.online, action: () => pointCamera(p) },
      { label: t('common.rename'), icon: 'edit', action: async () => { const n = await prompt(t('common.rename'), { label: t('fd.name'), value: p.name }); if (n) { p.name = n; savePoi(); } } }, { label: t('common.delete'), icon: 'trash', danger: true, action: () => { data.poi = data.poi.filter((x) => x !== p); savePoi(); } }]);
    const poiSave = () => Kit.saveText('poi.txt', FD.poiToText(data.poi), ['txt', 'poi']);
    const poiLoad = async () => { const f = await Kit.openText(t('fd.poiLoad'), ['txt', 'poi']); if (!f) return; const l = FD.poiFromText(f.data, data.poi); data.poi.push(...l); savePoi(); toast(t('fd.added', { n: l.length }), { type: 'ok' }); };

    // --- Uçuşa yasak bölgeler ---
    async function importKml() {
      const f = await window.api.openFile({ title: t('fd.noflyImport'), filters: [{ name: 'KML / KMZ', extensions: ['kml', 'kmz'] }], binary: true }); if (!f) return false;
      try {
        const bytes = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data); const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
        const shapes = FD.parseKml(zip ? await FD.kmzToKml(bytes) : new TextDecoder().decode(bytes)).filter((s) => s.kind !== 'point');
        if (!shapes.length) { toast(t('fd.noShapes'), { type: 'err' }); return false; }
        data.nofly = data.nofly.filter((z) => z.name !== f.name); data.nofly.push({ name: f.name, shapes }); cfg.show.nofly = true; save(); ctx.save('fd.nofly', data.nofly); drawNofly();
        const pts = shapes.flatMap((s) => s.points.map((p) => [p[1], p[0]])); setFollow(false); map.fitBounds(pts, 60);
        toast(t('fd.added', { n: shapes.length }), { type: 'ok' }); return true;
      } catch (e) { toast(t('fd.badFile'), { type: 'err', sub: e.message }); return false; }
    }
    function overlays() {
      openModal({
        title: t('fd.overlays'), iconName: 'eye', width: 520,
        body: `<div class="fd-checks">${LAYERS.map((l) => `<label class="k-switch"><input type="checkbox" data-l="${l}" ${cfg.show[l] ? 'checked' : ''}><i></i><span>${esc(t(`fd.layer.${l}`))}</span></label>`).join('')}</div>
          <div class="fd-sub">${esc(t('fd.layer.nofly'))}</div><div data-z></div>
          <div class="fd-sub">${esc(t('fd.fov'))}</div><div class="k-row"><div class="unit-wrap fd-w120"><input class="input" type="number" min="1" max="170" data-h value="${cfg.hfov}"><span>° ↔</span></div><div class="unit-wrap fd-w120"><input class="input" type="number" min="1" max="170" data-v value="${cfg.vfov}"><span>° ↕</span></div></div>`,
        buttons: [{ label: t('common.close'), cls: 'primary', value: true }],
        onMount: (m) => {
          m.querySelectorAll('[data-l]').forEach((x) => { x.onchange = () => { cfg.show[x.dataset.l] = x.checked; save(); redraw(); }; });
          for (const [k, key] of [['h', 'hfov'], ['v', 'vfov']]) m.querySelector(`[data-${k}]`).onchange = (e) => { const n = Number(e.target.value); if (n >= 1 && n <= 170) { cfg[key] = n; save(); drawPhotos(); } };
          const z = m.querySelector('[data-z]');
          const draw = () => {
            z.innerHTML = data.nofly.map((q, i) => `<div class="fd-line"><label class="k-switch"><input type="checkbox" data-on="${i}" ${q.off ? '' : 'checked'}><i></i><span>${esc(q.name)} · ${q.shapes.length}</span></label><button class="icon-btn" data-x="${i}" title="${esc(t('common.delete'))}">${icon('trash')}</button></div>`).join('');
            z.appendChild(Kit.btn(t('fd.noflyImport'), { icon: 'upload', cls: 'sm' }, async () => { if (await importKml()) draw(); }));
          };
          z.addEventListener('change', (e) => { const i = e.target.dataset.on; if (i !== undefined) { data.nofly[i].off = !e.target.checked; ctx.save('fd.nofly', data.nofly); drawNofly(); } });
          z.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (b) { data.nofly.splice(Number(b.dataset.x), 1); ctx.save('fd.nofly', data.nofly); drawNofly(); draw(); } });
          draw();
        },
      });
    }

    function menu(e, p) {
      const on = ctx.online && !ctx.replay; const off = !on || !p; const v = ctx.vehicle || {}; const hasM = v.mission && (v.mission.path || []).some((q) => q.index >= 0);
      contextMenu(e.x, e.y, [
        { label: altSet ? t('fd.flyHere', { alt: Kit.alt(lastAlt()) }) : `${t('fd.flyTo')}…`, icon: 'pin', disabled: off, action: () => (altSet ? flyTo(p.lat, p.lon, lastAlt(), cfg.frame ?? 3) : flyDialog(p)) },
        { label: t('fd.flyHereAlt'), icon: 'altitude', disabled: off || !altSet, action: () => flyDialog(p) }, { label: t('fd.flyCoords'), icon: 'crosshair', disabled: !on, action: () => flyDialog(null) },
        { label: t('fd.takeoff'), icon: 'takeoff', disabled: !on, action: takeoff }, { label: t('fd.startHere'), icon: 'route', disabled: off || !hasM, action: () => startHere(p) }, '-',
        { label: t('fd.roiHere'), icon: 'eyeTarget', disabled: off, action: () => pointCamera(p) }, { label: t('fd.roiCoords'), icon: 'eyeTarget', disabled: !on, action: () => pointCamera(null) },
        { label: t('fd.act.trigger'), icon: 'camera', disabled: !on, action: async () => Kit.done(await FDX.trigger(ctx)) }, '-',
        { label: t('fd.setHome'), icon: 'home', disabled: off, action: () => setHome(p) }, { label: t('fd.setOrigin'), icon: 'crosshair', disabled: off, action: () => setOrigin(p) }, '-',
        { label: t('fd.poiAdd'), icon: 'flag', disabled: !p, action: () => addPoi(p) }, { label: t('fd.poiCoords'), icon: 'flag', action: () => addPoi(null) }, { label: t('fd.poiSave'), icon: 'download', disabled: !data.poi.length, action: poiSave }, { label: t('fd.poiLoad'), icon: 'upload', action: poiLoad }, '-',
        { label: t('fd.noflyImport'), icon: 'upload', action: importKml }, { label: t('fd.photosClear'), icon: 'broom', disabled: !FDX.watch.photos.length, action: () => { FDX.watch.photos.length = 0; drawPhotos(); } },
        { label: p ? `${p.lat.toFixed(7)}, ${p.lon.toFixed(7)}` : '—', icon: 'copy', disabled: !p, action: () => { window.api.copyText(`${p.lat.toFixed(7)}, ${p.lon.toFixed(7)}`); toast(t('fd.copied'), { type: 'ok' }); } },
      ]);
    }

    // --- Araç çubuğu ---
    function setFollow(on) { cfg.follow = on; paintFollow(); save(); }
    const acts = {
      follow: () => setFollow(!cfg.follow), in: () => map.zoomIn(), out: () => map.zoomOut(), clear: () => FDX.clearTrack(), show: overlays,
      fit: () => { const p = [...FDX.watch.track.map((q) => [q[0], q[1]]), ...((ctx.vehicle && ctx.vehicle.mission && ctx.vehicle.mission.path) || []).map((q) => [q.lon, q.lat])]; if (shown) p.push([shown[0], shown[1]]); if (p.length) { setFollow(false); map.fitBounds(p, 60); } },
      layers: () => MapKit.dialog({ map, flat, settings: { ...ctx.settings } }),
    };
    host.querySelector('.fd-map-tools').onclick = (e) => { const b = e.target.closest('[data-a]'); if (b && map) acts[b.dataset.a](); };

    (async () => {
      const x = ctx.tm; const has = fin(x.lat) && (x.lat || x.lon);
      const r = await MapKit.create({ container: host.querySelector('.fd-map-c'), center: has ? [x.lon, x.lat] : [32.8663, 39.9255], zoom: has ? 16.5 : 4, settings: ctx.settings, onFallback: () => { const n = host.querySelector('.fd-map-note'); n.textContent = t('fd.flatMap'); n.classList.remove('hidden'); setTimeout(() => n.classList.add('hidden'), 6000); } });
      if (gone) { r.map.remove(); return; }
      ({ map, flat, Marker } = r);
      let bad = 0; map.on('error', () => { if (++bad === 6) { const n = host.querySelector('.fd-map-note'); n.textContent = t('fd.tilesOffline'); n.classList.remove('hidden'); } });
      map.on('vehicle', (e) => { model = e !== false; });
      map.on('dragstart', () => { if (cfg.follow) setFollow(false); });
      const at = (e) => (e && e.lngLat ? { lat: e.lngLat.lat, lon: e.lngLat.lng } : null);
      const pos = host.querySelector('.fd-map-pos');
      map.on('mousemove', (e) => { const p = at(e); if (!p) return; const d = shown ? FD.distance(shown[1], shown[0], p.lat, p.lon) : null; pos.textContent = `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${d !== null ? ` · ${Kit.dist(d)} · ${Math.round(FD.bearing(shown[1], shown[0], p.lat, p.lon))}°` : ''}`; });
      map.on('contextmenu', (e) => { const o = e.originalEvent || {}; const b = host.getBoundingClientRect(); const pt = e.point || {}; menuAt = at(e); menu({ x: o.clientX ?? b.left + (pt.x || 0), y: o.clientY ?? b.top + (pt.y || 0) }, menuAt); });
      const init = () => {
        if (ready || gone) return;
        const line = (id, color, w, dash) => { map.addSource(id, { type: 'geojson', data: FC([]) }); map.addLayer({ id, type: 'line', source: id, paint: { 'line-color': color, 'line-width': w, ...(dash ? { 'line-dasharray': [2, 2] } : {}) } }); };
        const fill = (id, color) => { map.addSource(id, { type: 'geojson', data: FC([]) }); map.addLayer({ id, type: 'fill', source: id, paint: { 'fill-color': color, 'fill-opacity': 0.12 } }); if (flat) map.addLayer({ id: `${id}-l`, type: 'line', source: id, paint: { 'line-color': color, 'line-width': 2 } }); };
        const dot = (id, color, rad) => { map.addSource(id, { type: 'geojson', data: FC([]) }); map.addLayer({ id, type: 'circle', source: id, paint: { 'circle-color': color, 'circle-radius': rad, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } }); };
        fill('nofly', '#a855f7'); fill('fence', '#34d399'); fill('oa', '#ef4444'); line('mission', '#facc15', 2.5); line('track', '#22d3ee', 3); line('prints', '#dc143c', 1.5); line('lines', '#ef4444', 2);
        dot('photos', '#fff', 3); dot('target', '#f97316', 6); map.addSource('home', { type: 'geojson', data: FC([]) }); map.addSource('craft', { type: 'geojson', data: FC([]) });
        ready = true; redraw(); tick();
      };
      map.once('style.load', init); map.once('load', init);
    })().catch((e) => { console.error(e); const n = host.querySelector('.fd-map-note'); n.textContent = t('pl.failed'); n.classList.remove('hidden'); });
    ctx.onMessage('CAMERA_FEEDBACK', () => setTimeout(drawPhotos, 0), { every: true });

    return { resize: () => map && map.resize(), destroy() { gone = true; cancelAnimationFrame(raf); if (map) map.remove(); }, get map() { return map; }, get ready() { return ready; }, menu, data, get flat() { return flat; } };
  };
})();
