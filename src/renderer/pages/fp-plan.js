'use strict';

// Uçuş planı sayfası: harita üzerinde görev / çit / toplanma noktası düzenleme, komut tablosu, yükseklik profili, benzetim, araçla aktarım.
// Hesap ve dosya işleri src/fp/*.js, çizim fp-view.js, tarama paneli fp-survey.js, menüler ve katmanlar fp-menus.js.
(() => {
  const MODES = [['mission', 'route'], ['fence', 'polygon'], ['rally', 'flag']];
  const TOOLS = { mission: [['select', 'cursor', 'fp.tool.select'], ['wp', 'plus', 'fp.tool.wp'], ['spline', 'route', 'fp.tool.spline']], fence: [['select', 'cursor', 'fp.tool.select'], ['polyInc', 'polygon', 'fp.tool.polyInc'], ['polyExc', 'polygon', 'fp.tool.polyExc'], ['circInc', 'circleIcon', 'fp.tool.circInc'], ['circExc', 'circleIcon', 'fp.tool.circExc']], rally: [['select', 'cursor', 'fp.tool.select'], ['rally', 'plus', 'fp.tool.rally']] };
  const FRAMES = ['rel', 'amsl', 'terrain'];
  const clone = (x) => JSON.parse(JSON.stringify(x));

  Planner.page({ id: 'plan', section: 'plan', order: 1, full: true, icon: 'route', title: 'fp.title', async mount(root, ctx) {
    const wait = h(`<div class="fp-wait">${icon('refresh')}</div>`); root.appendChild(wait);
    const [, draft, prefs, tracker] = await Promise.all([FP.ready(), ctx.load(`fp-draft-${ctx.id}`), ctx.load('fp-prefs'), ctx.svc('fp').trackerHome()]);
    if (!root.isConnected) return undefined; wait.remove();
    const T = FP.tools; const G = FP.geo; const M = MISSION; const tm = () => ctx.tm;
    const cls = () => { const v = ctx.vehicle && ctx.vehicle.vehicle; const k = { heli: 'copter', vtol: 'plane' }[v] || v; return M.VEHICLES.includes(k) ? k : null; };

    const el = h(`<div class="fp">
      <div class="fp-top"><div class="fp-seg" data-modes>${MODES.map(([m, ic]) => `<button type="button" data-m="${m}">${icon(ic)}<span>${esc(t(`fp.mode.${m}`))}</span></button>`).join('')}</div>
        <input class="input fp-name" maxlength="120" spellcheck="false" placeholder="${esc(t('fp.untitled'))}" aria-label="${esc(t('fp.f.name'))}">
        <div class="fp-sum" data-sum></div><span class="fp-gap"></span>
        <button type="button" class="icon-btn" data-a="undo" title="${esc(t('fp.undo'))} (Ctrl+Z)">${icon('undo')}</button><button type="button" class="icon-btn" data-a="redo" title="${esc(t('fp.redo'))} (Ctrl+Y)">${icon('redo')}</button>
        <button type="button" class="btn" data-a="file">${icon('folder')}<span>${esc(t('fp.menu.file'))}</span>${icon('chevronDown')}</button><button type="button" class="btn" data-a="auto">${icon('grid')}<span>${esc(t('fp.menu.auto'))}</span>${icon('chevronDown')}</button><button type="button" class="btn" data-a="edit">${icon('edit')}<span>${esc(t('fp.menu.edit'))}</span>${icon('chevronDown')}</button>
        <i class="fp-sep"></i><button type="button" class="btn" data-online data-a="read" title="Ctrl+Shift+R">${icon('download')}<span>${esc(t('fp.read'))}</span></button><button type="button" class="btn primary" data-online data-a="write" title="Ctrl+Shift+W">${icon('upload')}<span>${esc(t('fp.write'))}</span></button><button type="button" class="icon-btn" data-a="vehicle" title="${esc(t('fp.menu.vehicle'))}">${icon('chevronDown')}</button></div>
      <div class="fp-main"><div class="fp-left"><div class="fp-map" tabindex="-1"><div class="fp-gl"></div>
          <div class="fp-over fp-tools" data-tools></div>
          <div class="fp-over fp-nav"><button type="button" class="icon-btn" data-n="in" title="${esc(t('fp.zoomIn'))}">${icon('plus')}</button><button type="button" class="icon-btn" data-n="out" title="${esc(t('fp.zoomOut'))}">${icon('minus')}</button><button type="button" class="icon-btn" data-n="fit" title="${esc(t('fp.zoom.mission'))}">${icon('expand')}</button><button type="button" class="icon-btn" data-n="home" title="${esc(t('fp.zoom.home'))}">${icon('home')}</button><button type="button" class="icon-btn" data-n="veh" title="${esc(t('fp.zoom.vehicle'))}">${icon('crosshair')}</button><button type="button" class="icon-btn" data-n="find" title="${esc(t('fp.zoom.place'))}">${icon('search')}</button><button type="button" class="icon-btn" data-n="map" title="${esc(t('mk.title'))}">${icon('layers')}</button></div>
          <div class="fp-over fp-hint hidden" data-hint></div><div class="fp-over fp-prog hidden" data-prog><span></span><div><i></i></div></div><div class="fp-over fp-sim hidden" data-sim></div>
          <button type="button" class="fp-over fp-coord" data-coord title="${esc(t('fp.coordFormat'))}"></button></div>
        <div class="fp-split" data-split></div>
        <div class="fp-dock"><header><div class="fp-tabs" data-dock><button type="button" data-d="table">${icon('rows')}<span>${esc(t('fp.dock.table'))}</span></button><button type="button" data-d="profile">${icon('altitude')}<span>${esc(t('fp.dock.profile'))}</span></button></div><div class="fp-bulk" data-bulk></div><span class="fp-gap"></span><button type="button" class="btn sm" data-a="sim">${icon('play')}<span>${esc(t('fp.sim'))}</span></button><button type="button" class="icon-btn" data-a="dock" title="${esc(t('fp.dock.toggle'))}">${icon('panelBottom')}</button></header><div class="fp-dock-body" data-table></div><div class="fp-dock-body fp-profile hidden" data-profile><div class="fp-prof-note" data-profnote></div><div data-chart></div></div></div>
      </div><aside class="fp-side" data-side></aside></div></div>`);
    root.appendChild(el); const $ = (s) => el.querySelector(s);

    const E = FP.E = { ctx, el, doc: M.normalize(draft && draft.doc ? draft.doc : { vehicle: cls() || 'copter' }), poly: (draft && draft.poly) || [], mode: 'mission', tool: 'wp', sel: new Set(), draft: null, preview: null, measure: [], overlays: [], zones: [], airports: [], sight: null, shade: null, sim: null, cursor: null, past: [], future: [], synced: false, tracker: tracker && tracker.home,
      prefs: { coord: 'dd', verify: false, dock: 250, dockOpen: true, layers: { airports: true, small: false, nofly: true, shade: false }, pois: [], cameras: [], minGap: 10, ...(prefs || {}) } };
    E.prefs.layers = { airports: true, small: false, nofly: true, shade: false, ...E.prefs.layers };
    let dead = false; let bad = new Set(); let path = []; let breaches = []; let db = T.commands(FP.db, E.doc.vehicle); let editRow = -1; let saveTimer = null; let prefTimer = null;

    // ---- Harita ----
    const seen = E.prefs.view; const v0 = tm(); const at0 = E.doc.home ? [E.doc.home.lon, E.doc.home.lat] : Number.isFinite(v0.lat) && Math.abs(v0.lat) > 0.01 ? [v0.lon, v0.lat] : seen ? seen.center : [32.86, 39.92];
    const { map, flat } = await MapKit.create({ container: $('.fp-gl'), center: at0, zoom: E.doc.home || v0.lat ? 16 : seen ? seen.zoom : 6, settings: ctx.settings, topDown: true, clamp: true });
    if (!root.isConnected) { map.remove(); return undefined; } E.map = map; E.flat = flat; const host = $('.fp-map');
    // Küre karoları gelmeden globe.pick boş döner; kaba karolarda ise yüzey elipsoidin kilometrelerce altında kalıp tıklamayı kaydırır.
    // İki durumda da elipsoitten hesapla (karolar yüklenince gerçek arazi kesişimi kullanılır)
    if (!flat) {
      const { C } = map; const scene = map.w.scene; const deg = (g) => ({ lng: C.Math.toDegrees(g.longitude), lat: C.Math.toDegrees(g.latitude) });
      map.unproject = (x, y) => {
        const at = new C.Cartesian2(x, y); const ray = map.w.camera.getPickRay(at); const q = ray && scene.globe.pick(ray, scene); const g = q && C.Cartographic.fromCartesian(q);
        if (g && g.height > (scene.globe.tilesLoaded ? -500 : -60)) return deg(g);
        const p = map.w.camera.pickEllipsoid(at); return p ? deg(C.Cartographic.fromCartesian(p)) : null;
      };
    }
    const vehicles = () => {
      const out = []; const q = tm(); if (ctx.online && Number.isFinite(q.lat) && (q.lat || q.lon)) out.push({ lat: q.lat, lon: q.lon, heading: q.heading || 0 });
      for (const p of ctx.peers || []) if (Number.isFinite(p.lat) && ctx.vehicle && p.sysid !== ctx.vehicle.sysid) out.push({ lat: p.lat, lon: p.lon, heading: p.heading || 0, color: '#94a3b8', label: `#${p.sysid}` });
      if (E.sim && E.sim.pos) out.push({ ...E.sim.pos, color: '#22d3ee', label: `${Kit.alt(E.sim.pos.alt, 0)}` }); return out;
    };
    const current = () => { const s = ctx.vehicle && ctx.vehicle.mission; return E.synced && s && Number.isFinite(s.current) ? s.current : -1; };
    const wpRadius = () => (ctx.hasParam('WP_RADIUS_M') ? ctx.param('WP_RADIUS_M') : ctx.hasParam('WPNAV_RADIUS') ? ctx.param('WPNAV_RADIUS') / 100 : ctx.param('WP_RADIUS') || 0);
    const loiterRadius = () => Math.abs(ctx.param('WP_LOITER_RAD') || ctx.param('LOITER_RADIUS') || 0);
    const view = E.view = new FP.View({ map, host, scene: () => ({ ...E, path, bad, zoom: map.getZoom(), pois: E.prefs.pois, zones: E.prefs.layers.nofly ? E.zones : [], airports: E.prefs.layers.airports || E.prefs.layers.small ? E.airports : [], shade: E.prefs.layers.shade ? E.shade : null, vehicles: vehicles(), current: current(), wpRadius: wpRadius(), loiterRadius: loiterRadius(), poly: E.poly }) });
    E.draw = () => view.dirty();

    // ---- Belge, geri al ----
    const snap = () => JSON.stringify({ d: E.doc, p: E.poly });
    E.push = (s) => { E.past.push(s); if (E.past.length > 100) E.past.shift(); E.future = []; };
    E.commit = (fn) => { const s = snap(); const d = E.doc; const before = d.items.length; const r = fn(d); if (d.items.length > 2000) toast(t('fp.tooMany', { n: d.items.length }), { type: 'warn' }); if (d.items.length !== before) editRow = -1; E.doc = M.normalize(d); E.push(s); E.changed(); return r; };
    const restore = (from, to) => { if (!from.length) return; to.push(snap()); const s = JSON.parse(from.pop()); E.doc = M.normalize(s.d); E.poly = s.p; E.sel.clear(); editRow = -1; E.changed(); if (E.onPoly) E.onPoly(); };
    E.undo = () => restore(E.past, E.future); E.redo = () => restore(E.future, E.past);
    E.load = (doc, { fit = true } = {}) => { const s = snap(); E.doc = M.normalize(doc); E.doc.items = E.doc.items.map((it) => T.fixItem(it, T.commands(FP.db, E.doc.vehicle).byId.get(T.cmdOf(it)))); E.push(s); E.sel.clear(); editRow = -1; E.changed(); if (fit) E.fit(); };
    const persist = () => ctx.save(`fp-draft-${ctx.id}`, { doc: E.doc, poly: E.poly });
    E.savePrefs = () => { clearTimeout(prefTimer); prefTimer = setTimeout(() => ctx.save('fp-prefs', E.prefs), 300); };
    E.vehicleClass = () => E.doc.vehicle; E.cruise = () => (ctx.hasParam('WP_SPD') ? ctx.param('WP_SPD') : ctx.hasParam('WPNAV_SPEED') ? ctx.param('WPNAV_SPEED') / 100 : E.doc.defaults.speed);
    E.row = (id) => db.byId.get(id); E.db = () => db;
    E.selItems = () => [...E.sel].filter((k) => /^i\d+$/.test(k)).map((k) => Number(k.slice(1))).sort((a, b) => a - b);
    E.insertIndex = () => { const s = E.selItems(); return s.length ? s[s.length - 1] + 1 : E.doc.items.length; };
    E.select = (keys, add) => { if (!add) E.sel.clear(); for (const k of [].concat(keys)) if (add && E.sel.has(k)) E.sel.delete(k); else E.sel.add(k); paintBulk(); markRows(); E.draw(); };
    E.fail = (r) => { if (r && r.error === 'cancelled') return; toast(t('pl.failed'), { type: 'err', sub: tOpt(`fp.err.${r && r.error}`, Planner.err(r)) }); };
    E.changed = () => {
      clearTimeout(saveTimer); saveTimer = setTimeout(persist, 600); db = T.commands(FP.db, E.doc.vehicle); path = M.path(E.doc); const nav = path.map((q) => [q.lat, q.lon]);
      breaches = T.fenceBreaches(E.doc); E.noflyHits = E.prefs.layers.nofly && nav.length > 1 ? [...new Set(T.hits(nav, E.zones.filter((z) => z.closed)).map((i) => E.zones.filter((z) => z.closed)[i].name))] : []; bad = new Set(breaches.map((q) => q.index));
      $('[data-a="undo"]').disabled = !E.past.length; $('[data-a="redo"]').disabled = !E.future.length; if (document.activeElement !== $('.fp-name')) $('.fp-name').value = E.doc.name;
      const s = M.stats(E.doc); $('[data-sum]').innerHTML = [['route', Kit.dist(s.distance)], ['clock', formatDuration(T.timeline(E.doc).duration * 1000)], ['pin', String(s.count)], ['home', Kit.dist(s.maxFromHome)]].map(([ic, x], i) => `<span title="${esc(t(['fp.sum.distance', 'fp.sum.time', 'fp.sum.count', 'fp.sum.far'][i]))}">${icon(ic)}${esc(x)}</span>`).join('');
      paintTable(); paintBulk(); if (!E.panel) paintSide(); if (E.prefs.dockOpen && E.dock === 'profile') runProfile(); if (E.sim) stopSim(); E.draw();
    };

    // ---- İrtifa ve ekleme ----
    E.ground = (lat, lon) => Terrain.at(lat, lon); const homeAlt = () => (E.doc.home ? E.doc.home.alt || 0 : 0);
    const altAt = async (lat, lon) => { const d = E.doc.defaults; if (!E.prefs.verify || d.frame === 'terrain') return d.alt; const a = T.verifyAlt(d.frame, d.alt, await E.ground(lat, lon), homeAlt()); if (a === null) toast(t('fp.noTerrain'), { type: 'warn' }); return a === null ? d.alt : a; };
    E.add = async (cmd, lat, lon, p = [], extra = {}, at = null) => {
      const pos = lat !== null; const alt = extra.alt !== undefined ? extra.alt : pos ? await altAt(lat, lon) : undefined; const frame = extra.frame || E.doc.defaults.frame;
      const it = FP.grid.mk(cmd, p, pos ? { lat, lon, alt, frame } : { alt, frame: alt === undefined ? 'mission' : frame, p5: extra.p5 });
      const i = at === null ? E.insertIndex() : at; E.commit((d) => T.insertAbs(d.items, i, [it])); E.select(at === null && i < E.doc.items.length - 1 ? [`i${i}`] : []); return i; // araya ekleme sürsün diye yalnız ortadaki öğe seçili kalır
    };
    E.addItems = (items) => { if (!items.length) return; const i = E.insertIndex(); E.commit((d) => T.insert(d.items, i, items)); E.sel.clear(); E.select(items.map((_x, k) => `i${i + k}`)); toast(t('fp.added', { n: items.length }), { type: 'ok' }); };
    E.setHome = async (lat, lon, alt) => { const a = alt === undefined ? await E.ground(lat, lon) : alt; E.commit((d) => { d.home = { lat, lon, alt: a === null ? (d.home ? d.home.alt : 0) : Math.round(a * 10) / 10 }; }); if (a === null) toast(t('fp.noTerrain'), { type: 'warn' }); };
    E.setPoly = (p) => { E.push(snap()); E.poly = p; E.changed(); if (E.onPoly) E.onPoly(); };
    E.remove = (keys = [...E.sel]) => {
      const set = new Set(keys); if (!set.size) return; const has = (k) => set.has(k); const vs = [...set].filter((k) => /^v\d+$/.test(k)).map((k) => Number(k.slice(1))); const s = snap(); if (vs.length) E.poly = E.poly.filter((_q, i) => !vs.includes(i));
      const d = E.doc; T.edit(d.items, (l) => { for (let i = l.length - 1; i >= 0; i--) if (has(`i${i}`)) l.splice(i, 1); }); if (has('h')) d.home = null;
      d.fence.polygons = d.fence.polygons.map((pg, k) => ({ ...pg, points: pg.points.filter((_q, i) => !has(`p${k}.${i}`)) })).filter((pg) => pg.points.length > 2); d.fence.circles = d.fence.circles.filter((_c, k) => !has(`c${k}`)); d.rally = d.rally.filter((_q, k) => !has(`r${k}`));
      if ([...set].some((k) => /^o\d+$/.test(k))) { E.prefs.pois = E.prefs.pois.filter((_q, k) => !has(`o${k}`)); E.savePrefs(); } if (has('t')) E.setTracker(null);
      E.doc = M.normalize(d); E.push(s); E.sel.clear(); editRow = -1; E.changed(); if (vs.length && E.onPoly) E.onPoly();
    };
    E.setTracker = async (q) => { const r = await ctx.svc('fp').trackerHome(q); E.tracker = r.home; E.draw(); if (!E.panel) paintSide(); };
    // Seçili (yoksa bütün) konumlu satırlar
    E.scope = () => { const s = E.selItems(); return s.length ? s : E.doc.items.map((_x, i) => i); };
    E.verifyAll = async () => {
      const d = E.doc; const idx = E.scope().filter((i) => { const it = d.items[i]; return it.lat !== null && T.flies(T.cmdOf(it)); }); if (!idx.length) return; if (!d.home && idx.some((i) => d.items[i].frame === 'rel')) { toast(t('fp.needHome'), { type: 'err' }); return; }
      const g = await Terrain.many(idx.map((i) => [d.items[i].lat, d.items[i].lon])); let n = 0; let miss = 0; E.commit((doc) => idx.forEach((i, k) => { const it = doc.items[i]; const a = T.verifyAlt(it.frame, doc.defaults.alt, g[k], homeAlt()); if (a === null) miss++; else if (a !== it.alt) { it.alt = a; n++; } })); toast(t('fp.verified', { n }), { type: miss ? 'warn' : 'ok', sub: miss ? t('fp.verifyMissing', { n: miss }) : '' });
    };
    E.modAlt = (text) => { if (T.modAlt(0, text) === null) return false; E.commit((d) => { for (const i of E.scope()) { const it = d.items[i]; if ((it.lat !== null && T.flies(T.cmdOf(it))) || it.type === 'takeoff' || it.type === 'vtolTakeoff') it.alt = T.modAlt(it.alt, text); } }); return true; };
    E.modSpeed = (v) => { const s = E.scope(); const keep = [...E.sel]; E.commit((d) => { const hit = s.filter((i) => T.cmdOf(d.items[i]) === 178); if (hit.length) for (const i of hit) d.items[i] = T.setCell(d.items[i], 1, v, E.row(178)); else if (E.selItems().length) T.insert(d.items, s[0], [FP.grid.mk(178, [1, v, -1])]); else d.defaults.speed = v; }); if (!keep.length) return; E.select(keep.filter((k) => /^i/.test(k) && Number(k.slice(1)) < E.doc.items.length)); };
    E.transform = (o) => {
      const s = E.scope().filter((i) => E.doc.items[i].lat !== null); if (E.mode === 'mission' && s.length) { E.commit((d) => { const pts = G.transform(s.map((i) => [d.items[i].lat, d.items[i].lon]), o); s.forEach((i, k) => { [d.items[i].lat, d.items[i].lon] = pts[k]; }); }); return; }
      if (E.mode === 'fence') E.commit((d) => { const all = [...d.fence.polygons.flatMap((p) => p.points), ...d.fence.circles.map((c) => [c.lat, c.lon])]; if (!all.length) return; const r = G.transform(all, o); let k = 0; for (const p of d.fence.polygons) p.points = p.points.map(() => r[k++]); for (const c of d.fence.circles) { [c.lat, c.lon] = r[k++]; c.radius *= o.scale || 1; } }); else if (E.mode === 'rally' && E.doc.rally.length) E.commit((d) => { const r = G.transform(d.rally.map((q) => [q.lat, q.lon]), o); d.rally.forEach((q, i) => { [q.lat, q.lon] = r[i]; }); });
    };
    E.fit = (pts) => { const p = pts || (E.mode === 'fence' ? E.doc.fence.polygons.flatMap((g) => g.points).concat(E.doc.fence.circles.flatMap((c) => [0, 90, 180, 270].map((a) => G.newpos(c.lat, c.lon, a, c.radius)))) : E.mode === 'rally' ? E.doc.rally.map((q) => [q.lat, q.lon]) : []); const l = p.length ? p : [...path.map((q) => [q.lat, q.lon]), ...E.poly]; if (!l.length) return false; if (l.length === 1) map.easeTo({ center: [l[0][1], l[0][0]], zoom: 17 }); else map.fitBounds(l.map((q) => [q[1], q[0]]), 70); return true; };
    E.goto = (lat, lon, zoom = 17) => map.easeTo({ center: [lon, lat], zoom });

    // ---- Kip ve araç ----
    const HINT = { wp: 'fp.hint.wp', spline: 'fp.hint.wp', polyInc: 'fp.hint.draw', polyExc: 'fp.hint.draw', circInc: 'fp.hint.circle', circExc: 'fp.hint.circle', rally: 'fp.hint.rally', poly: 'fp.hint.draw', line: 'fp.hint.draw', measure: 'fp.hint.measure', homeAt: 'fp.hint.home' };
    E.setTool = (tool) => { E.tool = tool; E.draft = ['polyInc', 'polyExc', 'poly', 'line'].includes(tool) ? { kind: tool === 'line' ? 'line' : 'poly', pts: [] } : ['circInc', 'circExc'].includes(tool) ? { kind: 'circle', pts: [] } : null; if (tool !== 'measure') E.measure = []; paintTools(); hint(); host.classList.toggle('picking', tool !== 'select'); E.draw(); };
    E.setMode = (m) => { E.mode = m; E.sel.clear(); editRow = -1; el.querySelectorAll('[data-modes] button').forEach((b) => b.classList.toggle('on', b.dataset.m === m)); E.setTool(m === 'mission' ? 'wp' : 'select'); paintTable(); paintBulk(); if (!E.panel) paintSide(); };
    E.drawPoly = (tool = 'poly') => E.setTool(tool);
    const paintTools = () => { const on = E.tool; $('[data-tools]').innerHTML = [...TOOLS[E.mode], ['poly', 'grid', 'fp.poly.draw'], ['measure', 'ruler', 'fp.tool.measure']].map(([k, ic, l]) => `<button type="button" class="icon-btn ${on === k ? 'active' : ''} t-${k}" data-t="${k}" title="${esc(t(l))}">${icon(ic)}</button>`).join(''); };
    const hint = (text) => { const b = $('[data-hint]'); const k = HINT[E.tool]; const m = text || (k ? t(k) : ''); b.textContent = m; b.classList.toggle('hidden', !m); };
    const idle = () => E.setTool('select');
    function finish() {
      const d = E.draft; const tool = E.tool; if (!d) { if (tool === 'measure') idle(); return; } const pts = d.pts.filter((q, i) => !i || G.distance(...q, ...d.pts[i - 1]) > 0.05); const min = d.kind === 'poly' ? 3 : 2; if (pts.length < min) { toast(t(min === 3 ? 'fp.s.needPolygon' : 'fp.s.needLine'), { type: 'warn' }); return; }
      E.draft = null; if (tool === 'poly' || tool === 'line') E.setPoly(pts); else E.commit((doc) => doc.fence.polygons.push({ inclusion: tool === 'polyInc', points: pts })); idle();
    }

    // ---- Fare: tutamaçlar yakalama evresinde alınır, kalan her şey haritaya gider ----
    const pos = (e) => { const r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }; const gl = $('.fp-gl'); let swallow = false; let drag = null; let lastClick = 0; let raf = 0;
    const under = (x, y) => (E.draft || E.tool === 'measure' ? null : view.hit(x, y));
    ctx.listen(gl, 'pointerdown', (e) => {
      swallow = false; if (e.button !== 0) return; if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); const [x, y] = pos(e); const boxing = e.shiftKey && !E.draft && E.tool !== 'measure'; const hit = boxing ? null : under(x, y); if (!hit && !boxing) return;
      if (hit && hit.kind === 'airport') return; e.preventDefault(); e.stopPropagation(); swallow = true; drag = { hit, x, y, moved: false, box: boxing, ctrl: e.ctrlKey || e.metaKey, before: snap(), last: map.unproject(x, y) };
    }, true);
    for (const n of ['mousedown', 'mouseup', 'click', 'dblclick']) ctx.listen(gl, n, (e) => { if (swallow) { e.stopPropagation(); } }, true);
    const itemsOf = (key) => (E.sel.has(key) ? [...E.sel] : [key]);
    function startDrag() {
      const k = drag.hit.key; const kind = drag.hit.kind; const ll = drag.last; if (!ll) return;
      if (kind === 'mid') { const i = Number(k.slice(1)); const b = E.doc.items[i]; const near = E.doc.items[i - 1]; const it = FP.grid.mk(16, [], { lat: ll.lat, lon: ll.lng, alt: b.lat !== null && b.type !== 'land' ? b.alt : near ? near.alt : E.doc.defaults.alt, frame: b.frame === 'mission' ? E.doc.defaults.frame : b.frame }); T.insert(E.doc.items, i, [M.normalizeItem(it, E.doc.defaults)]); drag.keys = [`i${i}`]; }
      else if (kind === 'polymid' || kind === 'fencemid') { const m = /^(.*?)(\d+)\+$/.exec(k); const i = Number(m[2]) + 1; const arr = kind === 'polymid' ? E.poly : E.doc.fence.polygons[Number(/^p(\d+)/.exec(k)[1])].points; arr.splice(i, 0, [ll.lat, ll.lng]); drag.keys = [`${m[1]}${i}`]; }
      else drag.keys = itemsOf(k);
      E.sel = new Set(drag.keys); drag.g0 = new Map(); if (E.prefs.verify) for (const q of drag.keys) if (/^i\d+$/.test(q)) { const it = E.doc.items[Number(q.slice(1))]; drag.g0.set(q, E.ground(it.lat, it.lon)); }
    }
    function moveBy(dLat, dLon, ll) {
      for (const k of drag.keys) {
        let m; const mv = (o) => { o.lat += dLat; o.lon += dLon; }; const mvp = (a) => { a[0] += dLat; a[1] += dLon; };
        if ((m = /^i(\d+)$/.exec(k))) { const it = E.doc.items[Number(m[1])]; if (it && it.lat !== null) mv(it); } else if (k === 'h') mv(E.doc.home); else if ((m = /^r(\d+)$/.exec(k))) mv(E.doc.rally[Number(m[1])]); else if ((m = /^v(\d+)$/.exec(k))) mvp(E.poly[Number(m[1])]); else if ((m = /^p(\d+)\.(\d+)$/.exec(k))) mvp(E.doc.fence.polygons[Number(m[1])].points[Number(m[2])]); else if ((m = /^c(\d+)$/.exec(k))) mv(E.doc.fence.circles[Number(m[1])]); else if ((m = /^c(\d+)\.r$/.exec(k))) { const c = E.doc.fence.circles[Number(m[1])]; c.radius = Math.max(1, Math.round(G.distance(c.lat, c.lon, ll.lat, ll.lng))); hint(`${c.radius} m`); } else if ((m = /^o(\d+)$/.exec(k))) mv(E.prefs.pois[Number(m[1])]); else if (k === 't') mv(E.tracker);
      }
    }
    ctx.listen(window, 'pointermove', (e) => {
      if (!drag) return; const [x, y] = pos(e); if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 4) return; const first = !drag.moved; drag.moved = true;
      if (drag.box) { E.box = { x0: Math.min(x, drag.x), y0: Math.min(y, drag.y), x1: Math.max(x, drag.x), y1: Math.max(y, drag.y) }; E.draw(); return; }
      if (first) startDrag(); const ll = map.unproject(x, y); if (!ll || !drag.last) return; moveBy(ll.lat - drag.last.lat, ll.lng - drag.last.lng, ll); drag.last = ll; if (!raf) raf = requestAnimationFrame(() => { raf = 0; path = M.path(E.doc); if (E.onPoly && drag && drag.keys && /^v/.test(drag.keys[0])) E.onPoly(); }); E.draw();
    });
    ctx.listen(window, 'pointerup', async (e) => {
      if (!drag) return; const d = drag; drag = null; setTimeout(() => { swallow = false; }, 0);
      if (d.box) { const b = E.box; E.box = null; if (b) { const kinds = E.mode === 'mission' ? ['item'] : [E.mode]; const keys = view.hits.filter((q) => kinds.includes(q.kind) && !/\.r$/.test(q.key) && q.x >= b.x0 && q.x <= b.x1 && q.y >= b.y0 && q.y <= b.y1).map((q) => q.key); if (!(e.ctrlKey || e.metaKey)) E.sel.clear(); for (const k of keys) E.sel.add(k); paintBulk(); markRows(); } E.draw(); return; }
      if (!d.moved) { if (d.hit.kind === 'mid' || /mid$/.test(d.hit.kind)) { drag = d; startDrag(); drag = null; d.moved = true; } else { E.select(d.hit.key, d.ctrl); const m = /^i(\d+)$/.exec(d.hit.key); if (m) scrollRow(Number(m[1])); return; } }
      hint(); if (d.keys.some((k) => /^o/.test(k))) { E.savePrefs(); E.draw(); return; } if (d.keys.includes('t')) { E.setTracker(E.tracker); return; }
      if (d.g0.size) for (const [k, g0p] of d.g0) { const it = E.doc.items[Number(k.slice(1))]; if (!it || it.lat === null || it.frame === 'terrain') continue; const [g0, g1] = await Promise.all([g0p, E.ground(it.lat, it.lon)]); if (g0 !== null && g1 !== null) it.alt = Math.round(it.alt + g1 - g0); }
      if (d.keys.includes('h')) { const g = await E.ground(E.doc.home.lat, E.doc.home.lon); if (g !== null) E.doc.home.alt = g; }
      E.push(d.before); E.doc = M.normalize(E.doc); E.changed(); if (E.onPoly) E.onPoly();
    });
    map.on('click', async (e) => {
      if (swallow || !e.lngLat) return; FP.closeMenu(); const { lat, lng } = e.lngLat; const p = [lat, lng]; const tool = E.tool; const now = Date.now(); if (now - lastClick < 300) return; lastClick = now;
      if (tool === 'measure') { E.measure.push(p); let d = 0; E.measure.forEach((q, i) => { if (i) d += G.distance(...E.measure[i - 1], ...q); }); const n = E.measure.length; hint(n > 1 ? `${Kit.dist(d)} · ${t('fp.f.az')} ${G.bearing(...E.measure[n - 2], ...p).toFixed(0)}°` : ''); E.draw(); return; }
      if (E.draft) { E.draft.pts.push(p); if (E.draft.kind === 'circle' && E.draft.pts.length > 1) { const [c, r] = E.draft.pts; E.draft = null; E.commit((doc) => doc.fence.circles.push({ inclusion: tool === 'circInc', lat: c[0], lon: c[1], radius: Math.max(1, Math.round(G.distance(...c, ...r))) })); idle(); } E.draw(); return; }
      if (tool === 'homeAt') { idle(); E.setHome(lat, lng); return; }
      if (tool === 'wp' || tool === 'spline') { const i = await E.add(tool === 'wp' ? 16 : 82, lat, lng); scrollRow(i); if (!E.doc.home && i === 0) toast(t('fp.needHome'), { type: 'warn' }); return; }
      if (tool === 'rally') { E.commit((doc) => doc.rally.push({ lat, lon: lng, alt: doc.defaults.alt })); return; } if (E.sel.size) E.select([]);
    });
    map.on('dblclick', () => { if (E.draft && E.draft.kind !== 'circle') finish(); else if (E.tool === 'measure') idle(); });
    map.on('contextmenu', (e) => { if (!e.lngLat) return; if (E.draft && E.draft.pts.length) { finish(); return; } if (E.tool === 'measure') { idle(); return; } const hit = view.hit(e.point.x, e.point.y, ['item', 'fence', 'rally', 'poi', 'home', 'poly', 'tracker']); const r = host.getBoundingClientRect(); if (hit && !E.sel.has(hit.key)) E.select(hit.key); FP.mapMenu(E, r.left + e.point.x, r.top + e.point.y, e.lngLat.lat, e.lngLat.lng, hit); });
    let coordTimer = 0; const paintCoord = () => { const c = E.cursor; if (c) $('[data-coord]').innerHTML = `<b>${esc(G.format(c.lat, c.lng, E.prefs.coord))}</b>${Number.isFinite(E.cursorAlt) ? ` <span>${esc(Kit.alt(E.cursorAlt, 0))}</span>` : ''}`; };
    map.on('mousemove', (e) => { if (!e.lngLat) return; E.cursor = e.lngLat; if (E.draft) E.draw(); gl.style.cursor = under(e.point.x, e.point.y) ? 'pointer' : ''; paintCoord(); clearTimeout(coordTimer); coordTimer = setTimeout(async () => { E.cursorAlt = await E.ground(e.lngLat.lat, e.lngLat.lng); if (!dead) paintCoord(); }, 120); });
    $('[data-coord]').onclick = () => { const f = ['dd', 'dms', 'utm', 'mgrs']; E.setCoord(f[(f.indexOf(E.prefs.coord) + 1) % 4]); }; E.setCoord = (f) => { E.prefs.coord = f; E.savePrefs(); if (!E.cursor) E.cursor = map.getCenter(); paintCoord(); paintTable(); if (!E.panel) paintSide(); };

    // ---- Komut tablosu ----
    const au = () => Kit.toAlt(1); const n2 = (v, d = 1) => (Number.isFinite(v) ? Number(v.toFixed(d)) : ''); const tbl = $('[data-table]');
    const PH = ['P1', 'P2', 'P3', 'P4'];
    function rowHtml(it, i, dv) {
      const c = T.cells(it); const r = E.row(c.command); const pos = T.hasPos(r, it); const altv = T.hasAlt(r, it); const ed = i === editRow; const d = dv[i]; const dd = E.prefs.coord === 'dd'; const k = au().k;
      const inp = (col, v, lab, on = true) => (ed ? (on ? `<input class="input" data-c="${col}" value="${esc(v)}" title="${esc(lab || '')}" placeholder="${esc(lab || '')}">` : '') : on ? `<span title="${esc(lab || '')}">${esc(v)}</span>` : '');
      const p = [0, 1, 2, 3].map((q) => { const lab = r ? r[q + 2] : `P${q + 1}`; return `<td class="n" data-col="${q}">${inp(q, n2(c.v[q], 4), lab, !!lab || c.v[q] !== 0)}</td>`; }).join('');
      const raw = (q) => { const lab = r ? r[q + 2] : `P${q + 1}`; return `<td class="n" data-col="${q}">${inp(q, n2(c.v[q], 4), lab, !!lab || c.v[q] !== 0)}</td>`; };
      const has = it.lat !== null; const ll = pos ? (dd ? `<td class="n" data-col="4">${inp(4, has ? c.v[4].toFixed(7) : '', 'Lat')}</td><td class="n" data-col="5">${inp(5, has ? c.v[5].toFixed(7) : '', 'Lon')}</td>` : `<td colspan="2" class="fp-c" data-col="ll">${inp('ll', has ? G.format(it.lat, it.lon, E.prefs.coord) : '', E.prefs.coord.toUpperCase())}</td>`) : raw(4) + raw(5);
      const alt = altv ? `<td class="n" data-col="6">${inp(6, n2(c.v[6] * k, 2), au().unit)}</td>` : raw(6); const geo = pos || altv;
      const cmd = ed ? `<select class="input" data-c="cmd">${db.list.map((q) => `<option value="${q[0]}" ${q[0] === c.command ? 'selected' : ''}>${esc(q[1])}</option>`).join('')}${r ? '' : `<option value="${c.command}" selected>#${c.command}</option>`}</select>` : `<span>${esc(r ? r[1] : `#${c.command}`)}</span>`;
      const fr = !geo ? '' : ed ? `<select class="input" data-c="frame">${FRAMES.map((q) => `<option value="${q}" ${q === it.frame ? 'selected' : ''}>${esc(t(`fp.frame.${q}`))}</option>`).join('')}</select>` : `<span>${esc(t(`fp.frame.${it.frame}`))}</span>`;
      return `<tr data-i="${i}" class="${E.sel.has(`i${i}`) ? 'sel' : ''} ${ed ? 'edit' : ''} ${bad.has(i) ? 'bad' : ''} ${it.group ? 'grp' : ''}"><th draggable="true" title="${esc(t('fp.row.drag'))}">${i + 1}</th><td data-col="cmd" class="fp-cmd">${cmd}</td>${p}${ll}${alt}<td data-col="frame">${fr}</td><td class="n d">${d ? n2(d.grad, 1) : ''}</td><td class="n d">${d ? n2(d.angle, 1) : ''}</td><td class="n d">${d ? n2(Kit.toAlt(d.dAlt).value, 1) : ''}</td><td class="n d">${d ? esc(Kit.dist(d.dist)) : ''}</td><td class="n d">${d ? n2(d.az, 0) : ''}</td><td class="fp-act"><button type="button" data-r="up" title="${esc(t('fp.row.up'))}">${icon('chevronDown')}</button><button type="button" data-r="down" title="${esc(t('fp.row.down'))}">${icon('chevronDown')}</button><button type="button" data-r="del" title="${esc(t('common.delete'))}">${icon('trash')}</button></td></tr>`;
    }
    function headHtml() { const it = E.doc.items[editRow]; const r = it && E.row(T.cmdOf(it)); const lab = (q) => (r && r[q + 2] ? r[q + 2] : PH[q]); const dd = E.prefs.coord === 'dd'; return `<tr><th>#</th><th>${esc(t('fp.col.command'))}</th>${PH.map((_p, q) => `<th class="n" title="${esc(lab(q))}">${esc(lab(q))}</th>`).join('')}${dd ? `<th class="n">${esc(r && !T.hasPos(r) && r[6] ? r[6] : t('fp.f.lat'))}</th><th class="n">${esc(r && !T.hasPos(r) && r[7] ? r[7] : t('fp.f.lon'))}</th>` : `<th colspan="2">${E.prefs.coord.toUpperCase()}</th>`}<th class="n">${esc(r && !T.hasAlt(r) && r[8] ? r[8] : `${t('fp.f.alt')} (${au().unit})`)}</th><th>${esc(t('fp.col.frame'))}</th><th class="n">${esc(t('fp.col.grad'))}</th><th class="n">${esc(t('fp.col.angle'))}</th><th class="n">${esc(t('fp.col.dAlt'))}</th><th class="n">${esc(t('fp.col.dist'))}</th><th class="n">${esc(t('fp.f.az'))}</th><th></th></tr>`; }
    function paintTable() {
      if (!E.prefs.dockOpen || E.dock !== 'table') return; const top = tbl.scrollTop; const left = tbl.scrollLeft;
      if (E.mode === 'mission') { const dv = T.derive(E.doc.items, E.doc.home, E.row); tbl.innerHTML = E.doc.items.length ? `<table class="fp-table"><thead>${headHtml()}</thead><tbody>${E.doc.items.map((it, i) => rowHtml(it, i, dv)).join('')}</tbody></table>` : `<div class="fp-empty">${icon('route')}<span>${esc(t('fp.empty.mission'))}</span></div>`; }
      else if (E.mode === 'fence') { const f = E.doc.fence; const kind = (x) => `<select class="input" data-f="inc"><option value="1" ${x.inclusion ? 'selected' : ''}>${esc(t('fp.fence.inc'))}</option><option value="0" ${x.inclusion ? '' : 'selected'}>${esc(t('fp.fence.exc'))}</option></select>`; const L = [...f.polygons.map((p, k) => `<tr data-fk="p${k}"><th>${k + 1}</th><td>${esc(t('fp.fence.polygon'))}</td><td>${kind(p)}</td><td class="n">${p.points.length}</td><td class="n">${(G.area(p.points) / 1e4).toFixed(2)} ha</td><td class="fp-act"><button type="button" data-r="del" title="${esc(t('common.delete'))}">${icon('trash')}</button></td></tr>`), ...f.circles.map((c, k) => `<tr data-fk="c${k}"><th>${f.polygons.length + k + 1}</th><td>${esc(t('fp.fence.circle'))}</td><td>${kind(c)}</td><td class="n"><input class="input" data-f="radius" type="number" min="1" value="${c.radius}"> m</td><td class="n">${((Math.PI * c.radius ** 2) / 1e4).toFixed(2)} ha</td><td class="fp-act"><button type="button" data-r="del" title="${esc(t('common.delete'))}">${icon('trash')}</button></td></tr>`)]; tbl.innerHTML = L.length ? `<table class="fp-table fp-short"><thead><tr><th>#</th><th>${esc(t('fp.col.shape'))}</th><th>${esc(t('fp.col.kind'))}</th><th class="n">${esc(t('fp.col.size'))}</th><th class="n">${esc(t('fp.s.area'))}</th><th></th></tr></thead><tbody>${L.join('')}</tbody></table>` : `<div class="fp-empty">${icon('polygon')}<span>${esc(t('fp.empty.fence'))}</span></div>`; }
      else tbl.innerHTML = E.doc.rally.length ? `<table class="fp-table fp-short"><thead><tr><th>#</th><th class="n">${esc(t('fp.f.lat'))}</th><th class="n">${esc(t('fp.f.lon'))}</th><th class="n">${esc(t('fp.f.alt'))} (${au().unit})</th><th></th></tr></thead><tbody>${E.doc.rally.map((q, k) => `<tr data-rk="${k}"><th>${k + 1}</th><td class="n"><input class="input" data-f="lat" value="${q.lat.toFixed(7)}"></td><td class="n"><input class="input" data-f="lon" value="${q.lon.toFixed(7)}"></td><td class="n"><input class="input" data-f="alt" value="${n2(q.alt * au().k, 1)}"></td><td class="fp-act"><button type="button" data-r="del" title="${esc(t('common.delete'))}">${icon('trash')}</button></td></tr>`).join('')}</tbody></table>` : `<div class="fp-empty">${icon('flag')}<span>${esc(t('fp.empty.rally'))}</span></div>`;
      tbl.scrollTop = top; tbl.scrollLeft = left;
    }
    const markRows = () => { for (const tr of tbl.querySelectorAll('tr[data-i]')) tr.classList.toggle('sel', E.sel.has(`i${tr.dataset.i}`)); };
    const scrollRow = (i) => { const tr = tbl.querySelector(`tr[data-i="${i}"]`); if (tr) tr.scrollIntoView({ block: 'nearest' }); };
    const setEdit = (i, col) => { editRow = i; paintTable(); const f = tbl.querySelector(`tr[data-i="${i}"] [data-c="${col}"]`) || tbl.querySelector(`tr[data-i="${i}"] [data-c]`); if (f) { f.focus(); if (f.select) f.select(); } };
    const num = (s) => { const v = Number(String(s).trim().replace(',', '.')); return String(s).trim() !== '' && Number.isFinite(v) ? v : null; };
    tbl.addEventListener('mousedown', (e) => {
      const tr = e.target.closest('tr[data-i]'); if (!tr || e.target.closest('button,input,select')) return; const i = Number(tr.dataset.i); if (e.button !== 0) return;
      if (e.shiftKey && E.selItems().length) { const a = E.selItems()[0]; E.select(Array.from({ length: Math.abs(i - a) + 1 }, (_, k) => `i${Math.min(a, i) + k}`)); e.preventDefault(); return; } if (e.ctrlKey || e.metaKey) { E.select(`i${i}`, true); return; }
      E.select(`i${i}`); const td = e.target.closest('td[data-col]'); if (td && i !== editRow) { e.preventDefault(); setEdit(i, td.dataset.col); } else if (!td && editRow !== i) { editRow = -1; }
    });
    tbl.addEventListener('contextmenu', (e) => { const tr = e.target.closest('tr[data-i]'); if (!tr) return; e.preventDefault(); const i = Number(tr.dataset.i); if (!E.sel.has(`i${i}`)) E.select(`i${i}`); FP.rowMenu(E, e.clientX, e.clientY, i); });
    tbl.addEventListener('dblclick', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr && !e.target.closest('input,select')) { const it = E.doc.items[Number(tr.dataset.i)]; if (it.lat !== null) map.easeTo({ center: [it.lon, it.lat], zoom: Math.max(16, map.getZoom()) }); } });
    tbl.addEventListener('change', (e) => {
      const f = e.target; const tr = f.closest('tr'); const next = document.activeElement !== f && tbl.contains(document.activeElement) ? document.activeElement.dataset.c : null;
      if (tr.dataset.i !== undefined) {
        const i = Number(tr.dataset.i); const it = E.doc.items[i]; const c = f.dataset.c; const r = E.row(T.cmdOf(it)); let nit = null; if (!c) return;
        if (c === 'cmd') { const id = Number(f.value); nit = T.setCommand(it, id, E.row(id), E.doc.defaults); } else if (c === 'frame') nit = { ...it, frame: f.value }; else if (c === 'll') { const q = G.parse(f.value); if (q) nit = { ...it, lat: q[0], lon: q[1] }; } else { let v = num(f.value); if (v !== null) { if (c === '6' && T.hasAlt(r, it)) v /= au().k; if ((c === '4' || c === '5') && T.hasPos(r, it)) { if (Math.abs(v) <= (c === '4' ? 90 : 180)) nit = it.type === 'cmd' || it.lat !== null ? { ...it, [c === '4' ? 'lat' : 'lon']: v } : T.setCell(it, Number(c), v, r); } else nit = T.setCell(it, Number(c), v, r); } }
        if (!nit) { f.classList.add('invalid'); return; } if (nit.lat !== null && nit.lon === null) nit.lon = 0; if (nit.lon !== null && nit.lat === null) nit.lat = 0; E.commit((d) => { d.items[i] = nit; }); editRow = i; paintTable(); const nf = tbl.querySelector(`tr[data-i="${i}"] [data-c="${c === 'cmd' ? 'cmd' : next || c}"]`); if (nf) { nf.focus(); if (nf.select) nf.select(); }
      } else if (tr.dataset.fk) { const m = /^([pc])(\d+)$/.exec(tr.dataset.fk); E.commit((d) => { const o = d.fence[m[1] === 'p' ? 'polygons' : 'circles'][Number(m[2])]; if (f.dataset.f === 'inc') o.inclusion = f.value === '1'; else if (num(f.value) > 0) o.radius = num(f.value); }); }
      else if (tr.dataset.rk) { const v = num(f.value); if (v === null) { f.classList.add('invalid'); return; } E.commit((d) => { d.rally[Number(tr.dataset.rk)][f.dataset.f] = f.dataset.f === 'alt' ? v / au().k : v; }); }
    });
    tbl.addEventListener('keydown', (e) => { const tr = e.target.closest('tr[data-i]'); if (!tr) return; const i = Number(tr.dataset.i); const c = e.target.dataset.c; if (e.key === 'Escape') { e.stopPropagation(); editRow = -1; paintTable(); } else if ((e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.tagName === 'INPUT') { e.preventDefault(); const to = i + (e.key === 'ArrowUp' ? -1 : 1); e.target.blur(); if (E.doc.items[to]) { E.select(`i${to}`); setEdit(to, c); } } });
    const moveRow = (from, to) => { if (to < 0 || to > E.doc.items.length || from === to) return; E.commit((d) => T.edit(d.items, (l) => { const [x] = l.splice(from, 1); l.splice(to > from ? to - 1 : to, 0, x); })); E.select(`i${to > from ? to - 1 : to}`); };
    tbl.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b) return; const tr = b.closest('tr'); if (tr.dataset.i !== undefined) { const i = Number(tr.dataset.i); if (b.dataset.r === 'del') E.remove([`i${i}`]); else moveRow(i, b.dataset.r === 'up' ? i - 1 : i + 2); } else if (tr.dataset.rk) E.remove([`r${tr.dataset.rk}`]); else { const m = /^([pc])(\d+)$/.exec(tr.dataset.fk); E.commit((d) => d.fence[m[1] === 'p' ? 'polygons' : 'circles'].splice(Number(m[2]), 1)); } });
    let dragRow = null; tbl.addEventListener('dragstart', (e) => { const tr = e.target.closest('tr[data-i]'); if (!tr) return; dragRow = Number(tr.dataset.i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragRow)); });
    tbl.addEventListener('dragover', (e) => { const tr = e.target.closest('tr[data-i]'); if (dragRow === null || !tr) return; e.preventDefault(); tbl.querySelectorAll('.drop').forEach((q) => q.classList.remove('drop')); tr.classList.add('drop'); }); tbl.addEventListener('drop', (e) => { const tr = e.target.closest('tr[data-i]'); if (dragRow === null || !tr) return; e.preventDefault(); const a = dragRow; dragRow = null; moveRow(a, Number(tr.dataset.i)); }); tbl.addEventListener('dragend', () => { dragRow = null; tbl.querySelectorAll('.drop').forEach((q) => q.classList.remove('drop')); });

    // Seçim çubuğu
    function paintBulk() {
      const b = $('[data-bulk]'); const s = E.selItems(); b.innerHTML = ''; if (E.mode !== 'mission' || !s.length) return; const grp = E.doc.items[s[0]] && E.doc.items[s[0]].group; const pat = grp && s.every((i) => E.doc.items[i] && E.doc.items[i].group === grp) && E.doc.patterns[grp];
      b.append(h(`<b>${esc(t('fp.selected', { n: s.length }))}</b>`)); const alt = h(`<span class="unit-wrap"><input class="input" placeholder="+20 · *2 · =50" title="${esc(t('fp.bulk.altTip'))}" aria-label="${esc(t('fp.bulk.alt'))}"><span>${esc(t('fp.f.alt'))}</span></span>`); const ai = alt.querySelector('input'); ai.addEventListener('change', () => { const m = /^\s*([*x×=]?)(.*)$/.exec(ai.value); const val = m[1] === '*' || m[1] === 'x' || m[1] === '×' ? ai.value : num(m[2]) === null ? 'x' : `${m[1]}${num(m[2]) / au().k}`; if (!E.modAlt(val)) ai.classList.add('invalid'); });
      const sp = h(`<span class="unit-wrap"><input class="input" type="number" min="0.1" step="any" aria-label="${esc(t('fp.f.speed'))}"><span>m/s</span></span>`); sp.querySelector('input').addEventListener('change', (e) => { const v = num(e.target.value); if (v > 0) E.modSpeed(v); }); b.append(alt, sp);
      const ib = (ic, l, fn) => { const x = h(`<button type="button" class="icon-btn" title="${esc(l)}">${icon(ic)}</button>`); x.onclick = fn; b.append(x); }; if (pat && pat.args && pat.args.fp) ib('grid', t('fp.pattern.edit'), () => E.editPattern(grp)); ib('altitude', t('fp.verify.now'), () => E.verifyAll()); ib('move', t('fp.transform'), () => FP.transformDialog(E)); ib('trash', t('common.delete'), () => E.remove());
    }
    E.editPattern = (grp) => { const p = E.doc.patterns[grp]; if (!p) return; E.poly = clone(p.args.poly); FP.survey(E, p.args.o, grp); E.draw(); };

    // ---- Yan panel ----
    const side = $('[data-side]'); E.setSide = (panel, onClose) => { if (panel && E.panel && E.panelClose) { const c = E.panelClose; E.panelClose = null; c(); } E.panel = panel; E.panelClose = panel ? onClose : null; if (panel) side.replaceChildren(panel); else paintSide(); };
    const paintSide = E.paintSide = () => { if (side.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName) && E.sideKey === E.sideTab) { E.sideStale = true; return; } FP.side(E, side, { breaches, wpRadius, loiterRadius }); refreshOnline(); };
    ctx.listen(side, 'focusout', () => setTimeout(() => { if (E.sideStale && !E.panel && !side.contains(document.activeElement)) { E.sideStale = false; paintSide(); } }, 0));

    // ---- Yükseklik profili ----
    let chart = null; let profTok = 0;
    async function runProfile() {
      const my = ++profTok; if (!chart) chart = new Kit.Chart($('[data-chart]'), { height: 100, xFormat: (x) => Kit.dist(x), onHover: (x) => { const q = x === null || !E.prof ? null : E.prof[Math.min(E.prof.length - 1, Kit.Chart.bisect(E.prof.map((p) => p.d), x))]; E.profileAt = q ? [q.lat, q.lon] : null; E.draw(); } });
      const s = T.sample(E.doc, { step: 10 }); const note = $('[data-profnote]'); if (!s.length) { chart.setSeries([]); note.textContent = t('fp.prof.empty'); return; }
      const g = await Terrain.many(s.map((q) => [q.lat, q.lon])); if (my !== profTok || dead) return; const p = E.prof = T.profile(E.doc, s, g, homeAlt()); const k = au(); const xs = p.map((q) => q.d); const some = g.some((x) => x !== null); const c = T.conflicts(p, E.prefs.minGap); E.conflicts = c;
      chart.setSeries([{ key: 'g', name: t('fp.prof.ground'), color: '#a3a04a', unit: k.unit, x: xs, y: p.map((q) => (q.ground === null ? NaN : q.ground * k.k)) }, { key: 'p', name: t('fp.prof.plan'), color: Kit.css('--accent'), unit: k.unit, x: xs, y: p.map((q) => (q.plan === null ? NaN : q.plan * k.k)) }]);
      chart.bands = c.map((q) => ({ from: q.from, to: Math.max(q.to, q.from + 5), color: Kit.css('--err') })); chart.marks = p.filter((q) => q.wp && q.index >= 0).slice(0, 60).map((q) => ({ x: q.d, label: String(q.index + 1) })); chart.dirty = true;
      note.className = `fp-prof-note ${!some || c.length ? 'warn' : ''}`; note.textContent = !some ? t('fp.noTerrain') : c.length ? t('fp.prof.conflict', { n: c.length, min: Kit.alt(Math.min(...c.map((q) => q.min))), wp: c[0].index + 1 }) : t('fp.prof.ok', { min: Kit.alt(Math.min(...p.filter((q) => q.gap !== null && q.d > 30).map((q) => q.gap))) });
    }
    E.setDock = (d) => { E.dock = d; el.querySelectorAll('[data-dock] button').forEach((b) => b.classList.toggle('on', b.dataset.d === d)); $('[data-table]').classList.toggle('hidden', d !== 'table'); $('[data-profile]').classList.toggle('hidden', d !== 'profile'); if (!E.prefs.dockOpen) toggleDock(); if (d === 'table') { E.profileAt = null; paintTable(); } else runProfile(); };
    const sizeDock = () => { const o = E.prefs.dockOpen; $('.fp-dock').style.height = o ? `${E.prefs.dock}px` : ''; $('.fp-dock').classList.toggle('shut', !o); if (chart) chart.dirty = true; map.resize(); E.draw(); };
    const toggleDock = () => { E.prefs.dockOpen = !E.prefs.dockOpen; E.savePrefs(); sizeDock(); paintTable(); };
    ctx.listen($('[data-split]'), 'pointerdown', (e) => { e.preventDefault(); const y = e.clientY; const h0 = $('.fp-dock').offsetHeight; const mv = (q) => { E.prefs.dockOpen = true; E.prefs.dock = Math.max(110, Math.min(el.offsetHeight - 260, h0 + y - q.clientY)); sizeDock(); }; const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); E.savePrefs(); paintTable(); }; addEventListener('pointermove', mv); addEventListener('pointerup', up); });

    // ---- Benzetim ----
    const stopSim = () => { E.sim = null; $('[data-sim]').classList.add('hidden'); E.draw(); };
    E.simulate = () => {
      if (E.sim) { stopSim(); return; } const tl = T.timeline(E.doc); if (!tl.segs.length) { toast(t('fp.prof.empty'), { type: 'warn' }); return; } const b = $('[data-sim]'); const s = E.sim = { tl, t: 0, k: 5, play: true, last: performance.now() }; b.classList.remove('hidden');
      b.innerHTML = `<button type="button" class="icon-btn" data-s="play">${icon('pause')}</button><input type="range" min="0" max="${tl.duration}" step="0.1" value="0" aria-label="${esc(t('fp.sum.time'))}"><output></output><select class="input" aria-label="${esc(t('fp.f.speed'))}">${[1, 2, 5, 10, 30].map((x) => `<option value="${x}" ${x === 5 ? 'selected' : ''}>${x}×</option>`).join('')}</select>${tl.endless ? `<span title="${esc(t('fp.sim.endless'))}">∞</span>` : ''}<button type="button" class="icon-btn" data-s="stop" title="${esc(t('common.close'))}">${icon('x')}</button>`;
      const r = b.querySelector('input'); const out = b.querySelector('output'); const pb = b.querySelector('[data-s=play]'); const play = (on) => { s.play = on; pb.innerHTML = icon(on ? 'pause' : 'play'); }; pb.onclick = () => { if (!s.play && s.t >= tl.duration) s.t = 0; play(!s.play); }; r.oninput = () => { s.t = Number(r.value); }; b.querySelector('select').onchange = (e) => { s.k = Number(e.target.value); }; b.querySelector('[data-s=stop]').onclick = stopSim;
      const step = (now) => { if (E.sim !== s || dead) return; const dt = (now - s.last) / 1000; s.last = now; if (s.play) { s.t = Math.min(tl.duration, s.t + dt * s.k); if (s.t >= tl.duration) play(false); } s.pos = T.at(tl, s.t); r.value = s.t; out.textContent = `${formatDuration(s.t * 1000)} / ${formatDuration(tl.duration * 1000)} · #${s.pos.index + 1}`; E.draw(); requestAnimationFrame(step); }; requestAnimationFrame(step);
    };

    // ---- Araçla aktarım ----
    const prog = (p) => { const b = $('[data-prog]'); if (!p || !p.op) { b.classList.add('hidden'); return; } b.classList.remove('hidden'); b.querySelector('span').textContent = `${t(p.op === 'download' ? 'fp.reading' : 'fp.writing')} · ${t(`fp.mode.${p.part}`)} ${p.done}/${p.total}`; b.querySelector('i').style.width = `${p.total ? (p.done / p.total) * 100 : 0}%`; }; ctx.on('mission', prog);
    E.busy = false; const xfer = async (fn) => { if (E.busy) return null; if (!ctx.online || ctx.replay) { toast(t('pl.offlineBanner'), { type: 'warn' }); return null; } E.busy = true; el.classList.add('fp-busy'); try { return await fn(); } finally { E.busy = false; el.classList.remove('fp-busy'); prog(null); } };
    E.read = async () => { if (E.doc.items.length && !E.synced && !(await confirmBox(t('fp.read'), esc(t('fp.readConfirm')), { okText: t('fp.read'), danger: false }))) return; const r = await xfer(() => ctx.call('downloadMission')); if (!r) return; if (!r.ok) { E.fail(r); return; } const d = r.mission; const old = E.doc; E.load({ ...d, name: old.name, defaults: old.defaults, home: d.home || old.home }); E.synced = true; if (r.mission.skipped) toast(t('fp.skipped', { n: r.mission.skipped }), { type: 'warn' }); toast(t('fp.readDone', { n: d.items.length, f: d.fence.polygons.length + d.fence.circles.length, r: d.rally.length }), { type: 'ok' }); };
    E.write = async (fast = false) => {
      const d = E.doc; const iss = M.validate(d).filter((x) => x.code !== 'empty'); const empty = !d.items.length && !d.fence.polygons.length && !d.fence.circles.length && !d.rally.length; if (empty) { toast(t('fp.warn.empty'), { type: 'warn' }); return; }
      const msgs = [...iss.map((x) => t(`fp.warn.${x.code}`, { n: (x.index || 0) + 1 })), ...(breaches.length ? [t('fp.warn.fence', { n: breaches[0].index + 1 })] : []), ...(E.noflyHits.length ? [t('fp.warn.nofly', { name: E.noflyHits[0] })] : []), ...(!E.synced ? [t('fp.writeReplaces', { f: d.fence.polygons.length + d.fence.circles.length, r: d.rally.length })] : [])];
      if (msgs.length && !(await confirmBox(t('fp.write'), msgs.map((m) => `• ${esc(m)}`).join('<br>'), { okText: t('fp.write'), danger: iss.length > 0 }))) return;
      const r = await xfer(() => (fast ? ctx.svc('fp').fastWrite(d) : ctx.call('uploadMission', d))); if (!r) return; if (!r.ok) { E.fail(r); return; } E.synced = true; toast(t(r.partial ? 'fp.fastDone' : 'fp.writeDone', { n: r.count }), { type: 'ok' }); E.draw();
    };
    E.clearVehicle = async () => { if (!(await confirmBox(t('fp.clearVehicle'), esc(t('fp.clearVehicleMsg')), { okText: t('fp.clearVehicle') }))) return; const r = await xfer(() => ctx.call('clearMission')); if (!r) return; if (!r.ok) { E.fail(r); return; } toast(t('pl.done'), { type: 'ok' }); };
    E.homeFromVehicle = () => { const q = tm(); if (Number.isFinite(q.homeLat) && (q.homeLat || q.homeLon)) E.setHome(q.homeLat, q.homeLon, q.homeAlt); else if (Number.isFinite(q.lat) && (q.lat || q.lon)) E.setHome(q.lat, q.lon, Number.isFinite(q.altMsl) ? q.altMsl - (q.altRel || 0) : undefined); else toast(t('fp.noPosition'), { type: 'warn' }); };

    // ---- Katman verisi: görünüm değişince ----
    let layerKey = ''; const layers = async () => {
      const b = map.getBounds(); const c = map.getCenter(); const z = map.getZoom(); E.prefs.view = { center: [c.lng, c.lat], zoom: z }; const L = E.prefs.layers; const key = [c.lat.toFixed(2), c.lng.toFixed(2), z.toFixed(1), JSON.stringify(L), E.noflyRev || 0].join(); if (key === layerKey || !b) return; layerKey = key;
      if (L.airports || L.small) { const kinds = [...(L.airports ? [0, 1] : []), ...(L.small ? [2, 3, 4] : [])]; if (z >= 7) { const r = await ctx.svc('fp').airports({ box: [b.south, b.north, b.west, b.east], kinds, limit: 300 }); if (r.ok) E.airports = r.list; } else E.airports = []; }
      if (L.nofly) { const r = await ctx.svc('fp').nofly({ lat: c.lat, lon: c.lng }); if (r.ok && !dead) { const n = E.zones.length; E.zones = r.zones; if (n || r.zones.length) { const old = E.noflyHits; const nav = path.map((q) => [q.lat, q.lon]); const cz = E.zones.filter((q) => q.closed); E.noflyHits = nav.length > 1 ? [...new Set(T.hits(nav, cz).map((i) => cz[i].name))] : []; if (String(old) !== String(E.noflyHits) && !E.panel) paintSide(); } } }
      if (L.shade) await FP.shade(E, b); if (!dead) E.draw();
    }; E.refreshLayers = () => { layerKey = ''; layers(); }; ctx.interval(layers, 1200);
    ctx.interval(() => { if (ctx.online) E.draw(); }, 500);

    // ---- Düğmeler, kısayollar ----
    const act = { undo: E.undo, redo: E.redo, file: (b) => FP.menuAt(b, FP.fileMenu(E)), auto: (b) => { const c = map.getCenter(); FP.menuAt(b, FP.autoMenu(E, c.lat, c.lng)); }, edit: (b) => FP.menuAt(b, FP.editMenu(E)), read: () => E.read(), write: () => E.write(), vehicle: (b) => FP.menuAt(b, FP.vehicleMenu(E)), sim: () => E.simulate(), dock: toggleDock };
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b && act[b.dataset.a]) act[b.dataset.a](b); }); $('[data-modes]').onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) E.setMode(b.dataset.m); }; $('[data-dock]').onclick = (e) => { const b = e.target.closest('[data-d]'); if (b) E.setDock(b.dataset.d); }; $('[data-tools]').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) E.setTool(E.tool === b.dataset.t ? 'select' : b.dataset.t); };
    $('.fp-name').onchange = (e) => E.commit((d) => { d.name = e.target.value.trim(); });
    E.nav = { in: () => map.zoomIn(), out: () => map.zoomOut(), fit: () => E.fit() || toast(t('fp.empty.mission'), {}), home: () => (E.doc.home ? E.goto(E.doc.home.lat, E.doc.home.lon) : toast(t('fp.needHome'), {})), veh: () => { const q = tm(); if (Number.isFinite(q.lat) && (q.lat || q.lon)) E.goto(q.lat, q.lon); else toast(t('fp.noPosition'), {}); }, find: () => FP.findPlace(E), map: () => MapKit.dialog({ map, flat, settings: ctx.settings }) }; $('.fp-nav').onclick = (e) => { const b = e.target.closest('[data-n]'); if (b) E.nav[b.dataset.n](); };
    ctx.listen(window, 'keydown', (e) => {
      if (document.querySelector('.modal')) return; const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName); const k = e.key.toLowerCase(); const c = e.ctrlKey || e.metaKey; const go = (fn) => { e.preventDefault(); fn(); };
      if (c && e.shiftKey && k === 'w') go(() => E.write()); else if (c && e.shiftKey && k === 'r') go(() => E.read()); else if (c && e.shiftKey && k === 'f') go(() => E.write(true)); else if (c && k === 'o') go(() => FP.openFile(E)); else if (c && k === 's') go(() => FP.saveMission(E)); else if (typing) return; else if (c && (k === 'y' || (e.shiftKey && k === 'z'))) go(E.redo); else if (c && k === 'z') go(E.undo); else if (c && k === 'a') go(() => E.select(E.mode === 'mission' ? E.doc.items.map((_x, i) => `i${i}`) : E.mode === 'rally' ? E.doc.rally.map((_x, i) => `r${i}`) : E.doc.fence.polygons.flatMap((p, i) => p.points.map((_q, j) => `p${i}.${j}`)))); else if (k === 'delete' || k === 'backspace') go(() => E.remove()); else if (k === 'escape') { if (E.draft && E.draft.pts.length) { E.draft.pts.pop(); E.draw(); } else if (E.tool !== 'select') idle(); else E.select([]); } else if (k === 'enter' && E.draft) go(finish);
    }, true);
    const refreshOnline = Kit.needOnline(ctx, el, { banner: false }); ctx.on('settings', () => { paintTable(); if (!E.panel) paintSide(); }); ctx.on('paramlist', () => { if (!E.panel) paintSide(); });
    const adopt = () => { const v = cls(); if (v && !E.doc.items.length && E.doc.vehicle !== v) { E.doc.vehicle = v; E.changed(); } if (!E.doc.home && !E.doc.items.length && Number.isFinite(tm().homeLat) && tm().homeLat) { E.doc.home = { lat: tm().homeLat, lon: tm().homeLon, alt: tm().homeAlt || 0 }; E.changed(); if (!adopt.moved) { adopt.moved = true; E.goto(E.doc.home.lat, E.doc.home.lon, 16); } } }; ctx.on('state', adopt);
    E.dock = 'table'; E.sideTab = 'mission'; E.noflyHits = []; sizeDock(); E.setMode('mission'); E.changed(); E.setDock('table'); adopt(); layers();
    return { resize: () => { map.resize(); E.draw(); }, unmount: () => { dead = true; clearTimeout(saveTimer); clearTimeout(prefTimer); clearTimeout(coordTimer); persist(); ctx.save('fp-prefs', E.prefs); FP.closeMenu(); if (chart) chart.destroy(); view.destroy(); map.remove(); if (FP.E === E) FP.E = null; } };
  } });
})();
