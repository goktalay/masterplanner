'use strict';

// Planner penceresinin çekirdeği: araç durumu, parametreler, sayfa kaydı ve sayfa yaşam döngüsü.
//
// Sayfa eklemek için src/renderer/pages/<ad>.js dosyası yeterlidir (kayıt gerekmez):
//   Planner.page({ id, section, order, icon, title: 'dil.anahtarı', when?(state), full?, mount(el, ctx) → temizleme işlevi | { unmount, resize } })
//   section: 'flight' | 'plan' | 'setup' | 'config' | 'sim' | 'logs' | 'tools' | 'help'
//   full: true → sayfa bütün alanı kaplar (kenar boşluğu yok). group: 'dil.anahtarı' → sol listede alt başlık.
//
// ctx (her sayfaya ayrı; sayfa kapanınca bütün abonelikler kendiliğinden kalkar):
//   state, vehicle (state.vehicle ya da null), online, tm (telemetri), settings, id, connection
//   on('state'|'text'|'params'|'paramlist'|'param'|'calibration'|'mission'|'peers'|'replay'|'settings', fn)
//   onMessage(ad | [adlar] | '*', fn({ name, fields, sysid, compid, t }))   MAVLink iletileri; last(ad) son ileti
//   call(yöntem, …), command(MAV_CMD adı/no, [p1..p7], seçenek), send(ileti adı, alanlar)
//   param(ad) → değer | undefined, hasParam(ad), paramInfo(ad) → açıklama, setParam(ad, değer), paramNames(), onParam(ad|RegExp, fn)
//   svc(ad).yöntem(…) (src/services), onSvc(hizmet, olay, fn), load(anahtar), save(anahtar, değer)
//   interval(fn, ms), listen(hedef, olay, fn), cleanup(fn), open(sayfaId)

const Planner = (() => {
  const SECTIONS = ['flight', 'plan', 'setup', 'config', 'sim', 'logs', 'tools', 'help'];
  const SEC_ICON = { flight: 'gauge', plan: 'route', setup: 'crosshair', config: 'gear', sim: 'monitor', logs: 'chart', tools: 'grid', help: 'info' };
  const pages = [];
  const S = { id: null, connection: null, state: { status: 'offline', error: null, vehicle: null }, settings: {}, params: new Map(), meta: new Map(), paramsLive: false, texts: [], peers: [], replay: null, last: new Map() };
  const bus = new Map();       // olay -> Set(fn)
  const msgSubs = new Set();   // { names: Set | null, fn, every }
  const paramSubs = new Set(); // { test, fn }
  let current = null;          // { page, ctx, el, ret, cleanups }

  const listeners = (ev) => { let s = bus.get(ev); if (!s) { s = new Set(); bus.set(ev, s); } return s; };
  const guard = (fn) => (...a) => { try { const r = fn(...a); if (r && r.catch) r.catch((e) => console.error(e)); } catch (e) { console.error(e); } };
  const emit = (ev, data) => { for (const fn of [...listeners(ev)]) guard(fn)(data); };
  const onBus = (ev, fn) => { listeners(ev).add(fn); return () => listeners(ev).delete(fn); };

  const online = () => S.state.status === 'online';
  const err = (r) => (r && r.error ? tOpt(`pl.err.${r.error}`, tOpt(`st.err.${r.error}`, r.detail || r.resultName || r.error)) : '');

  // --- Abonelik: her iletinin tamamını isteyen sayfalar ana sürece bildirilir ---
  function syncSubs() {
    const all = new Set();
    for (const s of msgSubs) if (s.every) for (const n of s.names || ['*']) all.add(n);
    window.api.plannerSubscribe([...all]);
  }

  const paramMeta = new Map(); // ad -> açıklama
  async function loadMeta(names) {
    const v = S.state.vehicle || {};
    const missing = names.filter((n) => !paramMeta.has(n));
    if (missing.length) { const got = await window.api.paramMeta({ firmware: v.firmware, vehicle: v.vehicle || (S.connection && S.connection.vehicle), names: missing }); for (const [k, m] of Object.entries(got || {})) paramMeta.set(k, m); }
  }
  async function setParamList(list, live) {
    S.params = new Map(list.map((p) => [p.name, p]));
    S.paramsLive = live;
    await loadMeta(list.map((p) => p.name));
    emit('paramlist', S.params);
  }

  const svcProxy = (name) => new Proxy({}, { get: (_t, m) => (m === 'then' ? undefined : (...a) => window.api.svc(name, String(m), ...a)) });

  function makeCtx(cleanups) {
    const add = (off) => { cleanups.push(off); return off; };
    return {
      get state() { return S.state; }, get vehicle() { return S.state.vehicle; }, get online() { return online(); }, get tm() { return (S.state.vehicle && S.state.vehicle.telemetry) || {}; },
      get settings() { return S.settings; }, get id() { return S.id; }, get connection() { return S.connection; }, get texts() { return S.texts; }, get peers() { return S.peers; }, get replay() { return S.replay; },
      get paramsLive() { return S.paramsLive; },
      on: (ev, fn) => add(onBus(ev, fn)),
      // every: true → aradaki hiçbir ileti atlanmaz (yoğun iletilerde yalnız gerekince)
      onMessage(names, fn, { every = false } = {}) {
        const sub = { names: names === '*' ? null : new Set([].concat(names)), fn, every };
        msgSubs.add(sub);
        if (every) syncSubs();
        return add(() => { if (msgSubs.delete(sub) && every) syncSubs(); });
      },
      last: (name) => S.last.get(name) || null,
      call: (method, ...a) => window.api.plannerCall(method, ...a),
      command: (id, params, opts) => window.api.plannerCall('command', id, params || [], opts || {}),
      send: (name, fields) => window.api.plannerCall('send', name, fields || {}),
      param: (n) => { const p = S.params.get(n); return p ? p.value : undefined; },
      hasParam: (n) => S.params.has(n),
      paramNames: () => [...S.params.keys()],
      paramInfo: (n) => paramMeta.get(n) || null,
      loadParamInfo: loadMeta,
      async setParam(n, v) {
        const r = await window.api.plannerCall('setParam', n, v);
        if (r && r.ok) { const p = S.params.get(n); if (p) p.value = r.value; else S.params.set(n, { name: n, value: r.value, type: 9 }); notifyParam({ name: n, value: r.value }); }
        return r;
      },
      onParam(test, fn) { const sub = { test: test instanceof RegExp ? (n) => test.test(n) : (n) => [].concat(test).includes(n), fn }; paramSubs.add(sub); return add(() => paramSubs.delete(sub)); },
      svc: svcProxy,
      onSvc: (name, ev, fn) => add(window.api.onSvc((m) => { if (m.service === name && m.event === ev) guard(fn)(m.data); })),
      load: (k) => window.api.loadData(k),
      save: (k, v) => window.api.saveData(k, v),
      interval(fn, ms) { const h2 = setInterval(guard(fn), ms); return add(() => clearInterval(h2)); },
      listen(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); return add(() => target.removeEventListener(ev, fn, opts)); },
      cleanup: add,
      open: (id, arg) => open(id, arg),
      err,
      arg: null,
    };
  }
  function notifyParam(p) { for (const s of [...paramSubs]) if (s.test(p.name)) guard(s.fn)(p); emit('param', p); }

  function page(def) { pages.push({ order: 100, icon: 'file', ...def }); }
  const visible = (p) => { if (!p.when) return true; try { return p.when(S.state.vehicle || {}, S); } catch { return true; } };
  const sectionPages = (sec) => pages.filter((p) => p.section === sec && visible(p)).sort((a, b) => a.order - b.order);

  function unmount() {
    if (!current) return;
    const c = current;
    current = null;
    try { if (typeof c.ret === 'function') c.ret(); else if (c.ret && c.ret.unmount) c.ret.unmount(); } catch (e) { console.error(e); }
    for (const fn of c.cleanups.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
    c.el.remove();
  }

  function open(id, arg = null) {
    const p = pages.find((x) => x.id === id) || sectionPages('flight')[0] || pages[0];
    if (!p) return;
    unmount();
    const el = h(`<div class="pg ${p.full ? 'pg-full' : ''}" data-page="${esc(p.id)}"></div>`);
    const cleanups = [];
    const ctx = makeCtx(cleanups);
    ctx.arg = arg;
    if (!p.full) {
      const head = h(`<header class="pg-head"><span class="pg-ico">${icon(p.icon)}</span><h1>${esc(t(p.title))}</h1>${p.desc ? `<p>${esc(t(p.desc))}</p>` : ''}</header>`);
      el.appendChild(head);
    }
    document.querySelector('#plMain').appendChild(el);
    current = { page: p, ctx, el, ret: null, cleanups };
    const mine = current;
    localStorage.setItem('page', p.id);
    localStorage.setItem(`page.${p.section}`, p.id);
    emit('page', p);
    try {
      const body = p.full ? el : el.appendChild(h('<div class="pg-body"></div>'));
      const r = p.mount(body, ctx);
      if (r && r.then) r.then((x) => { if (current === mine) mine.ret = x; else if (typeof x === 'function') x(); else if (x && x.unmount) x.unmount(); }, (e) => pageError(el, e)); else mine.ret = r;
    } catch (e) { pageError(el, e); }
  }
  function pageError(el, e) {
    console.error(e);
    el.appendChild(h(`<div class="k-note err">${icon('alert')}<div><b>${esc(t('pl.pageError'))}</b><br><code>${esc(String((e && e.message) || e))}</code></div></div>`));
  }
  window.addEventListener('resize', () => { if (current && current.ret && current.ret.resize) guard(current.ret.resize)(); });

  // --- Ana süreçten gelen olaylar ---
  function wire() {
    window.api.onPlannerState((s) => { const was = online(); S.state = s; if (s.vehicle && s.vehicle.peers) S.peers = s.vehicle.peers; emit('state', s); if (was !== online()) emit('online', online()); });
    window.api.onPlannerMsgs((list) => { for (const m of list) { S.last.set(m.name, m); for (const s of [...msgSubs]) if (!s.names || s.names.has(m.name)) guard(s.fn)(m); } });
    window.api.onPlannerText((m) => { S.texts.push(m); if (S.texts.length > 1000) S.texts.shift(); emit('text', m); });
    window.api.onPlannerParams((p) => emit('params', p));
    window.api.onPlannerParamList((l) => setParamList(l, true));
    window.api.onPlannerParam((p) => { const old = S.params.get(p.name); S.params.set(p.name, { ...old, ...p }); if (!paramMeta.has(p.name)) loadMeta([p.name]); notifyParam(p); });
    window.api.onPlannerCalibration((c) => emit('calibration', c));
    window.api.onPlannerMission((m) => emit('mission', m));
    window.api.onPlannerPeers((p) => { S.peers = p; emit('peers', p); });
    window.api.onPlannerReplay((r) => { S.replay = r; emit('replay', r); });
    window.api.onPlannerConnection((c) => { S.connection = c; emit('connection', c); });
    window.api.onStoreChanged((d) => { S.settings = d.settings; S.missions = d.missions; emit('settings', d.settings); });
  }
  async function init() {
    wire();
    const d = await window.api.plannerInit();
    Object.assign(S, { id: d.connection.id, connection: d.connection, state: d.state, texts: d.texts, settings: d.settings, missions: d.missions });
    const p = await window.api.plannerParams();
    if (p && p.list.length) await setParamList(p.list, p.live);
    return S;
  }

  return { page, open, init, S, pages, SECTIONS, SEC_ICON, sectionPages, on: onBus, get current() { return current && current.page; }, online, err, makeCtx };
})();
