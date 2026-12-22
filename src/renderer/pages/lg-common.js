'use strict';

// Kayıt sayfalarının ortak yardımcıları: açık kayıt çubuğu, zaman/kip biçimi, harita izi, parametre yazma penceresi.
const LG = (() => {
  const err = (r) => (r && r.error ? tOpt(`lg.err.${r.error}`, r.detail && !tOpt(`pl.err.${r.error}`) ? r.detail : Planner.err(r)) : '');
  const errText = (r) => { const m = err(r); return r.detail && r.detail !== m && ['bad_expr', 'no_message', 'no_field'].includes(r.error) ? `${m}: ${r.detail}` : m; };
  // Hata varsa bildirir ve false döner
  const ok = (r) => { if (r && r.ok === false) { if (r.error !== 'cancelled') toast(t('pl.failed'), { type: 'err', sub: errText(r) }); return false; } return !!r; };
  const saved = (r) => { if (!ok(r)) return false; const f = r.files || [r.path]; toast(t('lg.saved'), { type: 'ok', sub: f.length > 1 ? `${f[0]} (+${f.length - 1})` : f[0] }); return true; };
  const num = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : Number(v.toFixed(d)).toLocaleString(LANG));
  const short = (v) => (v === null || v === undefined || Number.isNaN(v) ? '—' : typeof v === 'number' ? String(Number(v.toPrecision(7))) : String(v));
  const pad = (n) => String(n).padStart(2, '0');
  // Kayıt saniyesi → 01:23.4
  const dur = (s, dec = 1) => { if (!Number.isFinite(s)) return '—'; const q = 10 ** dec; const v = Math.round(Math.max(0, s) * q) / q; const H = Math.floor(v / 3600); const M = Math.floor((v % 3600) / 60); const S = v % 60; return `${H ? `${H}:` : ''}${pad(M)}:${S.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}`; };
  const clock = (log, x, dec = 0) => (log.utc0 === null ? dur(x) : new Date(log.utc0 + x * 1000).toLocaleTimeString(LANG, { hour12: false, ...(dec ? { fractionalSecondDigits: dec } : {}) }));
  const names = (log) => [...new Set(log.modes.map((m) => m.name))];
  const modeColor = (log, name) => Kit.PALETTE[Math.max(0, names(log).indexOf(name)) % Kit.PALETTE.length];
  const spans = (log) => log.modes.map((m, i) => ({ from: i ? m.t : Math.min(m.t, log.range[0]), to: log.modes[i + 1] ? log.modes[i + 1].t : log.range[1], label: m.name, color: modeColor(log, m.name) }));
  const kindName = { df: 'DataFlash', tlog: 'Telemetry', ulog: 'ULog' };
  const bisect = (x, v) => Kit.Chart.bisect(x, v);

  // Üst çubuk: açık kayıt + Aç/Son/Kapat. onLog(özet | null) ilk kurulumda ve her değişimde çağrılır
  function bar(ctx, el, onLog, { only = null } = {}) {
    const svc = ctx.svc('lglog'); let log = null; let first = true;
    const b = h(`<div class="lg-bar"><span class="lg-bar-ic">${icon('chart')}</span><div class="lg-bar-t"><b></b><small></small></div><span class="lg-gap"></span><div class="lg-bar-p hidden"><i></i></div></div>`);
    const btnOpen = Kit.btn(t('lg.open'), { icon: 'folder' }, async () => ok(await svc.open()));
    const btnRecent = Kit.btn('', { icon: 'history', title: t('lg.recent') }, async (x) => { const r = await svc.recent(); const p = x.getBoundingClientRect(); contextMenu(p.left, p.bottom + 4, r.list.length ? r.list.map((f) => ({ label: f.name, icon: 'file', action: () => svc.openRecent(f.path).then(ok) })) : [{ label: t('lg.noRecent'), disabled: true }]); });
    const btnClose = Kit.btn('', { icon: 'x', title: t('common.close') }, () => svc.close()); b.append(btnOpen, btnRecent, btnClose); el.appendChild(b);
    const prog = b.querySelector('.lg-bar-p');
    const paint = (s) => {
      log = s; prog.classList.add('hidden'); btnClose.classList.toggle('hidden', !s);
      b.querySelector('b').textContent = s ? s.path.split(/[\\/]/).pop() : t('lg.noLog');
      b.querySelector('small').textContent = s ? [kindName[s.kind], s.firmware || s.vehicle, formatSize(s.size), dur(s.range[1] - s.range[0], 0), s.stats.start ? formatDate(s.stats.start) : '', s.errors ? t('lg.badParts', { n: s.errors }) : ''].filter(Boolean).join(' · ') : t('lg.noLogSub');
      const bad = s && only && !only.includes(s.kind); onLog(bad ? null : s, bad ? 'kind' : null);
    };
    ctx.onSvc('lglog', 'open', (s) => { first = false; paint(s); });
    ctx.onSvc('lglog', 'progress', (p) => { if (p.op !== 'open' && p.op !== 'export' && p.op !== 'write' && p.op !== 'photos') return; prog.classList.remove('hidden'); prog.firstChild.style.width = `${Math.round(p.p * 100)}%`; if (p.op === 'open') { b.querySelector('b').textContent = t('lg.opening', { p: Math.round(p.p * 100) }); } clearTimeout(bar.t); if (p.op !== 'open') bar.t = setTimeout(() => prog.classList.add('hidden'), 1200); });
    svc.current().then((r) => { if (first && r.ok) { first = false; paint(r.log); } });
    return { el: b, get log() { return log; }, svc };
  }

  // Açık kayıt yokken gösterilen giriş
  function empty(ctx, text, ext = null) {
    const el = h(`<div class="lg-empty">${icon('chart')}<h3>${esc(text || t('lg.emptyTitle'))}</h3>${text ? '' : `<p>${esc(t('lg.emptySub'))}</p>`}<div class="k-row"></div><div class="lg-recent"></div></div>`); const svc = ctx.svc('lglog');
    el.querySelector('.k-row').append(Kit.btn(t('lg.open'), { icon: 'folder', cls: 'primary' }, async () => ok(await svc.open())), Kit.btn(t('lg.files'), { icon: 'rows' }, () => ctx.open('lgfiles')), Kit.btn(t('lg.download'), { icon: 'download' }, () => ctx.open('lgdownload')));
    svc.recent().then((r) => { if (!r.ok) return; for (const f of r.list.filter((q) => !ext || ext.test(q.name)).slice(0, 6)) { const b = h(`<button type="button">${icon('file')}<span>${esc(f.name)}</span><small>${esc(f.dir)}</small></button>`); b.onclick = () => svc.openRecent(f.path).then(ok); el.querySelector('.lg-recent').appendChild(b); } });
    return el;
  }

  // İz haritası: kipe göre renkli yol, kamera noktaları, görev, imleç
  async function map(ctx, el, { onPick } = {}) {
    let data = null; let marker = null; let ready = false; let dead = false; let pend = null; const box = el.appendChild(h('<div class="lg-map"></div>'));
    const r = await MapKit.create({ container: box, center: [32.8663, 39.9255], zoom: 4, settings: ctx.settings, topDown: true }); if (dead) return null; const m = r.map; const E = { type: 'FeatureCollection', features: [] };
    m.on('load', () => { ready = true; m.addSource('lg-foot', { type: 'geojson', data: E }); m.addLayer({ id: 'lg-foot', type: 'line', source: 'lg-foot', paint: { 'line-color': '#60a5fa', 'line-width': 1 } }); m.addSource('lg-mis', { type: 'geojson', data: E }); m.addLayer({ id: 'lg-mis', type: 'line', source: 'lg-mis', paint: { 'line-color': '#ffffff', 'line-width': 1.5, 'line-dasharray': [2, 2] } }); m.addSource('lg-trk', { type: 'geojson', data: E }); m.addLayer({ id: 'lg-trk', type: 'line', source: 'lg-trk', paint: { 'line-color': '#22d3ee', 'line-width': 3 } }); m.addSource('lg-pts', { type: 'geojson', data: E }); m.addLayer({ id: 'lg-pts', type: 'circle', source: 'lg-pts', paint: { 'circle-radius': 4, 'circle-color': '#facc15', 'circle-stroke-width': 1, 'circle-stroke-color': '#000000' } }); if (pend) pend(); });
    const nearest = (ll) => { if (!data || !data.t.length) return null; const k = Math.cos(ll[1] * Math.PI / 180); let b = -1; let bd = Infinity; for (let i = 0; i < data.t.length; i++) { const d = ((data.lng[i] - ll[0]) * k) ** 2 + (data.lat[i] - ll[1]) ** 2; if (d < bd) { bd = d; b = i; } } return data.t[b]; };
    if (onPick) m.on('click', (e) => { const x = nearest(Array.isArray(e.lngLat) ? e.lngLat : [e.lngLat.lng, e.lngLat.lat]); if (x !== null) { cursor(x); onPick(x); } });
    const fit = () => { if (!data || !data.t.length) return; let a = 180; let b = -180; let c = 90; let d = -90; for (let i = 0; i < data.t.length; i++) { a = Math.min(a, data.lng[i]); b = Math.max(b, data.lng[i]); c = Math.min(c, data.lat[i]); d = Math.max(d, data.lat[i]); } const s = Math.max((b - a) * Math.cos(c * Math.PI / 180), d - c, 2e-4); const px = Math.max(120, Math.min(box.clientWidth, box.clientHeight)); m.jumpTo({ center: [(a + b) / 2, (c + d) / 2], zoom: Math.min(19, Math.log2(360 * px / 512 / s) - 0.35) }); };
    function setTrack(trk, log) {
      data = trk; const go = () => {
        const sp = spans(log); const feats = []; let j = 0; let cur = null;
        for (let i = 0; i < trk.t.length; i++) { const p = j; while (j + 1 < sp.length && sp[j + 1].from <= trk.t[i]) j++; if (!cur || p !== j) { cur = { type: 'Feature', properties: { color: sp[j] ? sp[j].color : '#22d3ee' }, geometry: { type: 'LineString', coordinates: cur ? [cur.geometry.coordinates[cur.geometry.coordinates.length - 1]] : [] } }; feats.push(cur); } cur.geometry.coordinates.push([trk.lng[i], trk.lat[i]]); }
        m.getSource('lg-trk').setData({ type: 'FeatureCollection', features: feats.filter((f) => f.geometry.coordinates.length > 1) }); m.getSource('lg-mis').setData({ type: 'FeatureCollection', features: trk.mission && trk.mission.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trk.mission.map((w) => [w[0], w[1]]) } }] : [] }); points((trk.cam || []).map((c) => [c.lng, c.lat])); fit();
      }; if (ready) go(); else pend = go;
    }
    // Birden çok kaydın izi: [{ points: [[boylam, enlem]…], color }]
    function tracks(list) { const go = () => { m.getSource('lg-trk').setData({ type: 'FeatureCollection', features: list.map((q) => ({ type: 'Feature', properties: { color: q.color }, geometry: { type: 'LineString', coordinates: q.points } })) }); const p = list.flatMap((q) => q.points); data = { t: p.map((_, i) => i), lng: p.map((q) => q[0]), lat: p.map((q) => q[1]) }; fit(); }; if (ready) go(); else pend = go; }
    function points(list) { if (ready) m.getSource('lg-pts').setData({ type: 'FeatureCollection', features: list.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })) }); else { const p = pend; pend = () => { if (p) p(); points(list); }; } }
    function foot(list) { if (ready) m.getSource('lg-foot').setData({ type: 'FeatureCollection', features: list.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } })) }); }
    function cursor(x) { if (!data || !data.t.length) return; if (x === null) { if (marker) { marker.remove(); marker = null; } return; } let i = bisect(data.t, x); if (i >= data.t.length) i = data.t.length - 1; const ll = [data.lng[i], data.lat[i]]; if (!marker) marker = new r.Marker({ element: h('<div class="lg-cur"><svg viewBox="0 0 24 24"><path d="M12 2l7 19-7-4-7 4z"/></svg></div>') }).setLngLat(ll).addTo(m); marker.setLngLat(ll); if (marker.setRotation) marker.setRotation(data.yaw && Number.isFinite(data.yaw[i]) ? data.yaw[i] : 0); }
    return { setTrack, tracks, points, foot, cursor, fit, resize: () => m.resize(), destroy() { dead = true; try { m.remove(); } catch { /* kapandı */ } box.remove(); } };
  }

  // Önerilen değerleri araçtakilerle yan yana gösterip seçilenleri yazar
  async function writeParams(ctx, params, log = null) {
    const rows = Object.entries(params); const tb = h(`<div><table class="lg-wt"><thead><tr><th></th><th>${esc(t('lg.param'))}</th><th>${esc(t('lg.onVehicle'))}</th><th>${esc(t('lg.newValue'))}</th></tr></thead><tbody>${rows.map(([n, v]) => { const c = ctx.param(n); return `<tr class="${ctx.hasParam(n) ? '' : 'off'}"><td><input type="checkbox" data-n="${esc(n)}" ${ctx.hasParam(n) && c !== v ? 'checked' : ''} ${ctx.hasParam(n) ? '' : 'disabled'}></td><td><code>${esc(n)}</code></td><td>${esc(ctx.hasParam(n) ? short(c) : t('lg.notThere'))}</td><td><b>${esc(short(v))}</b></td></tr>`; }).join('')}</tbody></table></div>`);
    if (!ctx.online) tb.prepend(Kit.note(t('lg.needVehicle'), { type: 'warn', icon: 'alert' })); else if (log && ctx.vehicle && log.info && log.info.sysid && ctx.vehicle.sysid && log.info.sysid !== ctx.vehicle.sysid) tb.prepend(Kit.note(t('lg.otherVehicle'), { type: 'warn', icon: 'alert' }));
    return openModal({ title: t('lg.writeTitle'), iconName: 'upload', width: 620, body: tb, buttons: [{ label: t('common.cancel'), value: null }, ...(ctx.online ? [{ label: t('lg.write'), cls: 'primary', onClick: async (m, btn) => { btn.disabled = true; let n = 0; const list = [...m.querySelectorAll('[data-n]:checked')]; for (const c of list) { const r = await ctx.setParam(c.dataset.n, params[c.dataset.n]); if (!r || !r.ok) { btn.disabled = false; toast(t('pl.failed'), { type: 'err', sub: `${c.dataset.n}: ${Planner.err(r)}` }); return false; } n++; c.closest('tr').classList.add('done'); } toast(t('lg.written', { n }), { type: 'ok' }); return true; } }] : [])] });
  }

  // Seçim kutusu ve anahtar
  const select = (opts, val, onChange, title = '') => { const s = h(`<select class="input lg-sel" ${title ? `title="${esc(title)}" aria-label="${esc(title)}"` : ''}>${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`); if (val !== null && val !== undefined) s.value = val; s.onchange = () => onChange(s.value); return s; };
  const sw = (label, on, fn) => { const e = h(`<label class="k-switch"><input type="checkbox" ${on ? 'checked' : ''}><i></i><span>${esc(label)}</span></label>`); e.firstElementChild.onchange = () => fn(e.firstElementChild.checked); e.input = e.firstElementChild; return e; };
  const lab = (label, node) => { const e = h(`<label class="lg-lab"><span>${esc(label)}</span></label>`); e.appendChild(node); return e; };
  const numIn = (v, o = {}) => { const e = h(`<input class="input lg-num" type="number" ${o.min !== undefined ? `data-min="${o.min}"` : ''} step="${o.step || 'any'}">`); e.value = v; return e; };
  // Grafiği temaya uygun zeminle PNG olarak kaydet
  async function png(chart, name) { const c = document.createElement('canvas'); const s = chart.cv; const k = devicePixelRatio || 1; const list = [...chart.series.values()].filter((q) => !q.hidden); const head = list.length ? 26 * k : 0; c.width = s.width; c.height = s.height + head; const g = c.getContext('2d'); g.fillStyle = Kit.css('--surface'); g.fillRect(0, 0, c.width, c.height); g.font = `${12 * k}px Segoe UI, system-ui, sans-serif`; let x = 12 * k; for (const q of list) { g.fillStyle = q.color; g.fillRect(x, 9 * k, 10 * k, 10 * k); g.fillStyle = Kit.css('--text'); const w = q.name + (q.unit ? ` (${q.unit})` : ''); g.fillText(w, x + 15 * k, 18 * k); x += g.measureText(w).width + 32 * k; } g.drawImage(s, 0, head); const b = await new Promise((r) => c.toBlob(r, 'image/png')); const f = await window.api.saveFile({ name, data: new Uint8Array(await b.arrayBuffer()), filters: [{ name: 'PNG', extensions: ['png'] }] }); if (f) toast(t('lg.saved'), { type: 'ok', sub: f }); }
  const base = (log) => log.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  return { err, errText, ok, saved, num, short, dur, clock, names, modeColor, spans, bar, empty, map, writeParams, select, sw, lab, numIn, png, base, bisect, kindName };
})();
