'use strict';

// Simülasyon, yazılım yükleme ve yardım sayfalarının ortak parçaları.
const SmUI = (() => {
  // Hizmet hatası → metin. Kodların çevirisi sm.err.*; ayrıntı (dosya, kimlik…) sona eklenir.
  const err = (e) => { if (!e) return ''; const code = e.error || e.code; const s = tOpt(`sm.err.${code}`, ''); const d = e.detail ? String(e.detail).slice(0, 400) : ''; return s ? (d && d !== code ? `${s} ${d}` : s) : Planner.err({ error: code, detail: d }); };
  function done(r, okText) {
    if (r && r.ok === false) { if (r.error !== 'cancelled') toast(t('pl.failed'), { type: 'err', sub: err(r), timeout: 9000 }); return false; }
    if (okText) toast(okText, { type: 'ok' });
    return true;
  }
  // Bölmeli seçim: items [{ v, label, icon?, art? }]
  function seg(items, value, onChange) {
    const el = h(`<div class="seg sm-seg" role="radiogroup">${items.map((x) => `<button type="button" role="radio" data-v="${esc(x.v)}" title="${esc(x.title || x.label)}">${x.art ? vehicleArt(x.art) : x.icon ? icon(x.icon) : ''}<span>${esc(x.label)}</span></button>`).join('')}</div>`);
    el.set = (v) => { el.value = v; el.querySelectorAll('button').forEach((b) => { const on = b.dataset.v === String(v); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }); };
    el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || b.disabled || b.dataset.v === String(el.value)) return; el.set(b.dataset.v); onChange(b.dataset.v); });
    el.set(value);
    return el;
  }
  const field = (label, ctl, cls = '') => { const el = h(`<div class="field ${cls}"><label>${esc(label)}</label></div>`); el.appendChild(ctl); return el; };
  const input = (value, attrs = '') => { const el = h(`<input class="input" ${attrs}>`); el.value = value ?? ''; return el; };
  const select = (opts, value) => { const el = h('<select class="input"></select>'); el.fill = (list, v) => { el.innerHTML = list.map((o) => `<option value="${esc(o.v)}">${esc(o.label)}</option>`).join(''); if (v !== undefined) el.value = v; if (el.selectedIndex < 0 && list.length) el.selectedIndex = 0; }; el.fill(opts, value); return el; };
  const toggle = (label, on, onChange) => { const el = h(`<label class="k-switch"><input type="checkbox"><i></i><span>${esc(label)}</span></label>`); el.input = el.querySelector('input'); el.input.checked = !!on; if (onChange) el.input.onchange = () => onChange(el.input.checked); return el; };
  const bar = () => { const el = h('<div class="sm-bar hidden"><div class="k-track"><i></i></div><span></span></div>'); el.set = (pct, text) => { el.classList.toggle('hidden', pct === null); if (pct === null) return; el.classList.toggle('indet', pct < 0); el.querySelector('i').style.width = `${pct < 0 ? 100 : pct}%`; el.querySelector('span').textContent = text || ''; }; return el; };
  // Canlı metin kutusu: en alttaysa yeni satırla birlikte kayar
  function consoleBox(empty) {
    const el = h(`<pre class="sm-console" tabindex="0" data-empty="${esc(empty)}"></pre>`); let n = 0;
    el.add = (lines) => {
      const stick = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
      const frag = document.createDocumentFragment();
      for (const l of lines) { const d = document.createElement('div'); if (l.tag) { const b = document.createElement('b'); b.textContent = l.tag; d.appendChild(b); } if (l.cls) d.className = l.cls; d.appendChild(document.createTextNode(l.text)); frag.appendChild(d); }
      el.appendChild(frag); n += lines.length;
      while (n > 3000 && el.firstChild) { el.firstChild.remove(); n--; }
      if (stick) el.scrollTop = el.scrollHeight;
    };
    el.clear = () => { el.textContent = ''; n = 0; };
    return el;
  }
  const vehLabel = { Copter: 'cf.v.copter', HELICOPTER: 'cf.v.heli', FIXED_WING: 'cf.v.plane', GROUND_ROVER: 'cf.v.rover', SUBMARINE: 'cf.v.sub', ANTENNA_TRACKER: 'cf.v.tracker' };
  const vehArt = { Copter: 'copter', HELICOPTER: 'heli', FIXED_WING: 'plane', GROUND_ROVER: 'rover', SUBMARINE: 'sub', ANTENNA_TRACKER: 'tracker' };
  const typeName = (x) => (vehLabel[x] ? tOpt(vehLabel[x], x) : x);
  // Pencere benzetime bağlıyken üst çubukta gerçek bağlantının adı durmasın: kimin uçurulduğu karışmasın
  let real = null;
  function banner(st) {
    const S = Planner.S; if (!S.connection) return;
    if (st && st.back) { if (!S.connection.smSim) real = S.connection; S.connection = { ...real, name: t('sm.sim.title'), display: `tcp://127.0.0.1:${st.connected}`, vehicle: 'auto', local: null, smSim: true }; } else if (S.connection.smSim) S.connection = real;
    const n = document.querySelector('#plName'); const u = document.querySelector('#plUrl');
    if (n && u) { n.textContent = S.connection.name; u.textContent = S.connection.display; }
    document.title = `${S.connection.name} — Master Planner`;
  }
  const ready = () => { if (!window.plannerReady) { setTimeout(ready, 200); return; } const sync = () => window.api.svc('smsim', 'state').then((st) => { if (st && st.ok) banner(st); }); sync(); Planner.on('connection', sync); };
  window.api.onSvc((e) => { if (e.service === 'smsim' && e.event === 'state' && window.plannerReady) banner(e.data); });
  ready();
  return { err, done, seg, field, input, select, toggle, bar, consoleBox, typeName, vehArt };
})();
