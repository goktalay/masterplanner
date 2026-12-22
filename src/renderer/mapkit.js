'use strict';

// Ortak harita kurulumu ve ayarları (uçuş penceresi + görev düzenleyici).
//   MapKit.create(): Cesium küresini kurar; Cesium açılamazsa (WebGL yok vb.) WebGL'siz 2B haritaya düşer.
//   MapKit.dialog(): harita kaynağı, arazi, sahne ayarları ve çevrimdışı harita (görünen bölgeyi indirme, önbellek).
// Ayarlar bütün haritalarda ortaktır: mapSource, mapTerrain, mapScene, cesiumToken.

const MapKit = (() => {
  let sourceList = null;
  const fmtB = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(0, Math.round(n / 1024))} KB`);
  const fmtT = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} sa ${Math.round((s % 3600) / 60)} dk` : s >= 60 ? `${Math.round(s / 60)} dk` : `${Math.max(1, Math.round(s))} sn`);
  async function sources() { if (!sourceList) sourceList = await window.api.tilesList(); return sourceList; }
  const sourceOf = (s) => { const id = s.mapSource || (s.flightStyle === 'street' ? 'osm' : 'esri'); return (sourceList || []).some((x) => x.id === id) ? id : 'esri'; };
  const terrainOf = (s) => (['off', 'arcgis', 'ion'].includes(s.mapTerrain) ? s.mapTerrain : 'arcgis');

  const nameOf = (s) => `${s.provider || s.name}${s.kind ? ` ${t(`mk.kind.${s.kind}`)}` : ''}${s.custom ? ' *' : ''}`;
  const groups = (list) => { const g = new Map(); for (const s of list) { const k = ['Google', 'Bing', 'Esri'].includes(s.provider) ? s.provider : ''; if (!g.has(k)) g.set(k, []); g.get(k).push(s); } return [...g]; };

  // ---- kullanıcı katmanları (GeoTIFF, GeoPackage, KML…): bütün haritalarda ortak; hizmet 'gis' ----
  const live = new Set(); let layerList = null; let layerJob = null; const vectors = new Map();
  const gis = (m, ...a) => window.api.svc('gis', m, ...a);
  async function loadLayers() {
    const r = await gis('list'); const list = (r && r.list) || [];
    for (const l of list) if (l.kind === 'vector' && l.on && !l.error) { const k = `${l.id}|${l.rev}`; if (!vectors.has(k)) { const q = await gis('features', l.id); if (q && q.ok) vectors.set(k, q.data); } l.data = vectors.get(k); }
    for (const k of vectors.keys()) if (!list.some((l) => `${l.id}|${l.rev}` === k)) vectors.delete(k);
    layerList = list; for (const m of live) { if (m.removed) live.delete(m); else m.setOverlays(shown()); } for (const fn of watchers) fn(); return list;
  }
  const watchers = new Set(); const shown = () => (layerList || []).filter((l) => l.on && !l.error);
  let again = false; const refresh = () => { if (layerJob) { again = true; return layerJob; } layerJob = loadLayers().finally(() => { layerJob = null; if (again) { again = false; refresh(); } }); return layerJob; };
  if (window.api && window.api.onSvc) window.api.onSvc((e) => { if (e.service === 'gis' && e.event === 'changed') refresh(); });
  const layerError = (code, detail) => `${tOpt(`gis.err.${code}`, t('gis.err.unreadable'))}${detail ? ` (${detail})` : ''}`;
  async function addLayers() {
    const r = await gis('add', { title: t('gis.add') }); if (!r || r.canceled) return []; if (!r.ok) { toast(layerError(r.error, r.detail), { type: 'err' }); return []; }
    for (const f of r.failed) toast(layerError(f.error, f.detail), { type: 'err', sub: f.file }); for (const l of r.added) if (l.warn) toast(t('gis.warn.datum'), { type: 'warn', sub: l.name }); await refresh(); return r.added;
  }
  const zoomTo = (map, box) => { if (box) map.fitBounds([[box[2], box[0]], [box[3], box[1]]]); };

  // ---- harita üstündeki kaynak seçici ----
  function picker(el, map, settings) {
    const box = h(`<div class="mk-src"><button type="button" class="mk-src-b" title="${esc(t('mk.source'))}">${icon('globe')}<span></span></button></div>`); const btn = box.firstElementChild; const label = () => { const s = (sourceList || []).find((x) => x.id === map.source); btn.lastElementChild.textContent = s ? nameOf(s) : ''; };
    let pop = null; const close = () => { if (pop) { pop.remove(); pop = null; window.removeEventListener('mousedown', out, true); } }; const out = (e) => { if (!box.isConnected || !box.contains(e.target)) close(); };
    btn.onclick = () => {
      if (pop) { close(); return; }
      pop = h(`<div class="mk-src-pop">${groups(sourceList).map(([g, l]) => `<div class="mk-src-g"><b>${esc(g || t('mk.other'))}</b><div>${l.map((s) => `<button type="button" data-id="${s.id}" class="${s.id === map.source ? 'on' : ''}">${esc(g ? t(`mk.kind.${s.kind}`) : nameOf(s))}${g && s.custom ? ' *' : ''}</button>`).join('')}</div></div>`).join('')}</div>`);
      pop.onclick = (e) => { const b = e.target.closest('[data-id]'); if (!b) return; map.setSource(b.dataset.id); settings.mapSource = b.dataset.id; window.api.setSettings({ mapSource: b.dataset.id }); label(); close(); }; box.appendChild(pop); window.addEventListener('mousedown', out, true);
    };
    for (const n of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu', 'mousemove']) box.addEventListener(n, (e) => e.stopPropagation());
    const set = map.setSource.bind(map); map.setSource = (id) => { set(id); label(); }; label(); el.appendChild(box);
  }

  // → { map, flat (2B yedek mi), Marker }
  async function create({ container, center, zoom, settings, topDown = false, clamp = false, onFallback }) {
    const list = await sources();
    const el = typeof container === 'string' ? document.getElementById(container) : container;
    const ready = (r) => { picker(el, r.map, settings); live.add(r.map); if (layerList) r.map.setOverlays(shown()); else refresh(); return r; };
    const common = { container: el, center, zoom, sources: list, source: sourceOf(settings) };
    if (await GlobeMap.load()) {
      try {
        const map = new GlobeMap({ ...common, topDown, clamp, token: typeof settings.cesiumToken === 'string' ? settings.cesiumToken : '', terrain: terrainOf(settings), scene: settings.mapScene || {} });
        return ready({ map, flat: false, Marker: GlobeMarker });
      } catch (e) { console.warn('Cesium haritası açılamadı, 2B haritaya geçiliyor:', e && e.message); el.innerHTML = ''; el.classList.remove('globe-map'); }
    }
    if (onFallback) onFallback();
    return ready({ map: new FlatMap({ ...common, dblZoom: !topDown }), flat: true, Marker: FlatMarker });
  }

  // Harita ayarları penceresi. settings nesnesi yerinde güncellenir ve kaydedilir.
  function dialog({ map, flat, settings }) {
    const sc = { atmosphere: true, fog: true, lighting: false, fxaa: true, exaggeration: 1, scale: 1, ...(settings.mapScene || {}) };
    const save = (patch) => { Object.assign(settings, patch); window.api.setSettings(patch); };
    const chk = (id, label, on) => `<label class="ms-check"><input type="checkbox" data-sc="${id}" ${on ? 'checked' : ''}><span>${esc(label)}</span></label>`;
    let running = false; let started = 0;
    const off = window.api.onTilesProgress((p) => paintProgress(p));
    function paintProgress(p) {
      const bar = document.querySelector('[data-mk-bar] i'); const txt = document.querySelector('[data-mk-prog]');
      if (!bar || !txt || !p || !p.total) return;
      bar.style.width = `${(p.done / p.total) * 100}%`;
      const dt = (Date.now() - started) / 1000; const rate = dt > 1 ? p.done / dt : 0;
      txt.textContent = `${p.done} / ${p.total}${p.failed ? ` · ${t('mk.failed', { n: p.failed })}` : ''}${rate && p.active ? ` · ${rate.toFixed(0)} ${t('mk.perSec')} · ${t('mk.left', { time: fmtT((p.total - p.done) / rate) })}` : ''}`;
    }
    const promise = openModal({
      title: t('mk.title'), iconName: 'layers', width: 560,
      body: `<div class="op-form mk">
        <div class="field"><label>${esc(t('mk.source'))}</label><select class="input" data-mk="source"></select></div>
        ${flat ? `<div class="ms-note">${esc(t('mk.flatNote'))}</div>` : `<div class="field"><label>${esc(t('mk.terrain'))}</label><select class="input" data-mk="terrain">
            <option value="off">${esc(t('mk.terrain.off'))}</option><option value="arcgis">${esc(t('mk.terrain.arcgis'))}</option><option value="ion">${esc(t('mk.terrain.ion'))}</option></select></div>
          <div class="field" data-mk-tokrow><label>${esc(t('mk.token'))}</label><input class="input mono" type="password" data-mk="token" autocomplete="off" spellcheck="false" placeholder="eyJ…" value="${esc(settings.cesiumToken || '')}"><div class="ms-note">${esc(t('mk.tokenNote'))}</div></div>
          <div class="field"><label>${esc(t('mk.exaggeration'))}</label><input class="input" type="number" data-sc="exaggeration" min="1" max="5" step="0.5" value="${sc.exaggeration}"></div>
          <div class="mk-checks">${chk('atmosphere', t('mk.atmosphere'), sc.atmosphere)}${chk('fog', t('mk.fog'), sc.fog)}${chk('lighting', t('mk.lighting'), sc.lighting)}${chk('fxaa', t('mk.fxaa'), sc.fxaa)}</div>
          <div class="field"><label>${esc(t('mk.scale'))}</label><input class="input" type="number" data-sc="scale" min="0.5" max="2" step="0.25" value="${sc.scale}"></div>`}
        <div class="mk-sec">${icon('layers')}<b>${esc(t('gis.title'))}</b><span style="flex:1"></span><button class="btn sm" data-mk-add>${icon('plus')}${esc(t('gis.add'))}</button></div>
        <div class="mk-layers" data-mk-layers></div>
        <div class="mk-sec">${icon('download')}<b>${esc(t('mk.offline'))}</b><span style="flex:1"></span><span data-mk-total></span></div>
        <div class="ms-note">${esc(t('mk.offlineNote'))}</div>
        <div class="mk-row"><div class="field"><label>${esc(t('mk.zFrom'))}</label><select class="input" data-mk="z1"></select></div><div class="field"><label>${esc(t('mk.zTo'))}</label><select class="input" data-mk="z2"></select></div>
          <button class="btn primary" data-mk-dl>${icon('download')}${esc(t('mk.download'))}</button><button class="btn hidden" data-mk-cancel>${icon('x')}${esc(t('common.cancel'))}</button></div>
        <div class="ms-off-bar" data-mk-bar><i></i></div><div class="ms-note" data-mk-prog></div>
        <div class="mk-table" data-mk-table></div></div>`,
      buttons: [{ label: t('mk.clear'), left: true, cls: 'danger', onClick: async (m) => { if (!running && await confirmBox(t('mk.clear'), esc(t('mk.clearConfirm')), { okText: t('mk.clear') })) { await window.api.tilesClear(); stats(m); } return false; } }, { label: t('common.close'), value: null }],
      onMount: (m) => {
        enhanceNumbers(m);
        const q = (k) => m.querySelector(`[data-mk="${k}"]`);
        sources().then((list) => { q('source').innerHTML = groups(list).map(([g, l]) => `<optgroup label="${esc(g || t('mk.other'))}">${l.map((s) => `<option value="${s.id}" ${s.id === map.source ? 'selected' : ''}>${esc(nameOf(s))}</option>`).join('')}</optgroup>`).join(''); zooms(); });
        const zooms = () => { const mx = ((sourceList || []).find((s) => s.id === q('source').value) || { maxzoom: 19 }).maxzoom; const o = (sel) => Array.from({ length: mx - 2 }, (_, i) => i + 3).map((z) => `<option ${z === sel ? 'selected' : ''}>${z}</option>`).join(''); const a = Math.min(Number(q('z1').value) || 10, mx); const b = Math.min(Number(q('z2').value) || 16, mx); q('z1').innerHTML = o(a); q('z2').innerHTML = o(Math.max(a, b)); };
        q('source').onchange = () => { map.setSource(q('source').value); save({ mapSource: q('source').value }); zooms(); };
        if (!flat) {
          q('terrain').value = settings.mapTerrain && ['off', 'arcgis', 'ion'].includes(settings.mapTerrain) ? settings.mapTerrain : 'arcgis';
          const tok = () => m.querySelector('[data-mk-tokrow]').classList.toggle('hidden', q('terrain').value !== 'ion');
          tok();
          q('terrain').onchange = () => { tok(); if (q('terrain').value === 'ion' && !q('token').value.trim()) return; save({ mapTerrain: q('terrain').value }); map.setTerrain(q('terrain').value); };
          q('token').onchange = () => { const v = q('token').value.trim(); save({ cesiumToken: v, mapTerrain: 'ion' }); map.token = v; map.setTerrain('ion'); };
          m.addEventListener('change', (e) => { const k = e.target.dataset && e.target.dataset.sc; if (!k) return; sc[k] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value); map.setScene(sc); save({ mapScene: { ...sc } }); });
          m.addEventListener('input', (e) => { const k = e.target.dataset && e.target.dataset.sc; if (k && e.target.type !== 'checkbox') { sc[k] = Number(e.target.value); map.setScene(sc); } });
        }
        const lb = m.querySelector('[data-mk-layers]'); paintLayers(); watchers.add(paintLayers); refresh(); m.querySelector('[data-mk-add]').onclick = async () => { const a = await addLayers(); if (a.length) zoomTo(map, a[0].box); };
        function paintLayers() {
          const list = [...(layerList || [])].reverse(); if (lb.contains(document.activeElement) && document.activeElement.type === 'range') return; // sürüklenen kaydırıcı bozulmasın
          lb.innerHTML = list.length ? list.map((l) => `<div class="mk-ly" data-id="${l.id}"><label class="ms-check"><input type="checkbox" data-l="on" ${l.on ? 'checked' : ''} ${l.error ? 'disabled' : ''}><span title="${esc(l.file)}">${esc(l.name)}</span></label><small>${l.error ? `<em>${esc(layerError(l.error))}</em>` : esc(`${t(l.kind === 'raster' ? (l.terrain ? 'gis.dem' : 'gis.raster') : 'gis.vector')}${l.truncated ? ` · ${t('gis.truncated')}` : ''}${l.warn ? ` · ${t('gis.warn.datum')}` : ''}`)}</small><input type="range" data-l="opacity" min="0" max="1" step="0.05" value="${l.opacity}" title="${esc(t('gis.opacity'))}"><button class="icon-btn" data-l="up" title="${esc(t('gis.up'))}">${icon('up')}</button><button class="icon-btn" data-l="zoom" title="${esc(t('gis.zoom'))}" ${l.box ? '' : 'disabled'}>${icon('expand')}</button><button class="icon-btn" data-l="del" title="${esc(t('gis.remove'))}">${icon('trash')}</button></div>`).join('') : `<div class="ms-note">${esc(t('gis.none'))}</div>`;
        }
        lb.onchange = (e) => { const r = e.target.closest('[data-id]'); const k = e.target.dataset.l; if (r && k === 'on') gis('update', r.dataset.id, { on: e.target.checked }); else if (r && k === 'opacity') { e.target.blur(); gis('update', r.dataset.id, { opacity: Number(e.target.value) }); } };
        lb.oninput = (e) => { const r = e.target.closest('[data-id]'); if (r && e.target.dataset.l === 'opacity') { const l = (layerList || []).find((x) => x.id === r.dataset.id); if (l && l.kind === 'raster') { l.opacity = Number(e.target.value); map.setOverlays(shown()); } } };
        lb.onclick = (e) => { const b = e.target.closest('button[data-l]'); if (!b) return; const id = b.closest('[data-id]').dataset.id; const l = (layerList || []).find((x) => x.id === id); if (b.dataset.l === 'del') gis('remove', id); else if (b.dataset.l === 'up') gis('move', id, 1); else if (l) zoomTo(map, l.box); };
        const dl = m.querySelector('[data-mk-dl]'); const cancel = m.querySelector('[data-mk-cancel]');
        const busy = (on) => { running = on; dl.disabled = on; cancel.classList.toggle('hidden', !on); };
        cancel.onclick = () => window.api.tilesCancel();
        dl.onclick = async () => {
          const bbox = map.getBounds();
          const prog = m.querySelector('[data-mk-prog]');
          if (!bbox) { prog.textContent = t('mk.noView'); return; }
          const query = { source: q('source').value, bbox, zmin: Math.min(Number(q('z1').value), Number(q('z2').value)), zmax: Math.max(Number(q('z1').value), Number(q('z2').value)) };
          const est = await window.api.tilesEstimate(query);
          if (est.over) { prog.textContent = t('mk.over', { n: est.total.toLocaleString(), limit: est.limit.toLocaleString() }); return; }
          if (!await confirmBox(t('mk.download'), esc(t('mk.confirm', { n: est.total.toLocaleString(), time: fmtT(est.seconds), size: fmtB(est.bytes) })), { okText: t('mk.download'), danger: false })) return;
          busy(true); started = Date.now(); m.querySelector('[data-mk-bar] i').style.width = '0';
          const res = await window.api.tilesDownload(query);
          busy(false);
          prog.textContent = res && res.ok ? t('mk.done', { n: (res.total - res.failed).toLocaleString(), failed: res.failed }) : res && res.cancelled ? t('mk.cancelled', { n: res.done }) : res && res.error === 'busy' ? t('mk.busy') : t('pl.failed');
          stats(m);
        };
        stats(m);
      },
    });
    promise.then(() => { off(); watchers.clear(); });
    async function stats(m) {
      const st = await window.api.tilesStats();
      const tot = m.querySelector('[data-mk-total]'); const tb = m.querySelector('[data-mk-table]');
      if (!tot || !tb) return;
      tot.textContent = t('mk.total', { n: st.files.toLocaleString(), size: fmtB(st.bytes) });
      const rows = Object.entries(st.sources);
      tb.innerHTML = rows.length ? `<div class="mk-tr head"><span>${esc(t('mk.col.source'))}</span><span>${esc(t('mk.col.tiles'))}</span><span>${esc(t('mk.col.size'))}</span><span>${esc(t('mk.col.zoom'))}</span><span>${esc(t('mk.col.last'))}</span><span></span></div>${rows.map(([id, s]) => `<div class="mk-tr"><span>${esc((() => { const q = (sourceList || []).find((x) => x.id === id); return q ? nameOf(q) : s.name; })())}</span><span>${s.count.toLocaleString()}</span><span>${fmtB(s.bytes)}</span><span>${s.zmin}–${s.zmax}</span><span>${s.last ? new Date(s.last).toLocaleDateString() : ''}</span><button class="icon-btn" data-del="${id}" title="${esc(t('common.delete'))}">${icon('trash')}</button></div>`).join('')}` : '';
      tb.onclick = async (e) => { const b = e.target.closest('[data-del]'); if (b && !running) { await window.api.tilesClear(b.dataset.del); stats(m); } };
      if (st.download && st.download.active) { running = true; started = started || Date.now(); paintProgress(st.download); }
    }
    return promise;
  }

  return { create, dialog, sources, sourceOf, refreshLayers: refresh, zoomTo };
})();
