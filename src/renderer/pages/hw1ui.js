'use strict';

// İsteğe bağlı donanım sayfalarının ortak arayüz parçaları
const HwUi = (() => {
  const G = 'hw.group';
  const msg = (r) => { const m = Planner.err(r); return r && r.detail && r.detail !== m && r.detail !== r.error ? `${m} — ${r.detail}` : m; };
  /** Hizmet sonucu: hata varsa ayrıntısıyla bildirir. */
  function done(r, okText) {
    if (r && r.ok === false) { if (!['user', 'cancelled'].includes(r.error)) toast(t('pl.failed'), { type: 'err', sub: msg(r), timeout: 8000 }); return false; }
    if (okText !== null) toast(okText || t('pl.done'), { type: 'ok' });
    return !!r;
  }
  const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];
  const opts = (list, sel) => list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
  const field = (label, ctl, cls = '') => { const f = h(`<div class="field hw-f ${cls}"><label>${esc(label)}</label></div>`); f.appendChild(typeof ctl === 'string' ? h(ctl) : ctl); return f; };
  const select = (list, sel, onChange, attrs = '') => { const s = h(`<select class="input" ${attrs}>${opts(list, sel)}</select>`); if (onChange) s.onchange = () => onChange(s.value); return s; };
  const input = (value, onChange, attrs = '') => { const i = h(`<input class="input" spellcheck="false" ${attrs}>`); i.value = value ?? ''; if (onChange) i.onchange = () => onChange(i.type === 'checkbox' ? i.checked : i.type === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value); return i; };
  const toggle = (label, on, onChange, attrs = '') => { const l = h(`<label class="k-switch"><input type="checkbox" ${on ? 'checked' : ''} ${attrs}><i></i><span>${esc(label)}</span></label>`); l.input = l.querySelector('input'); if (onChange) l.input.onchange = () => onChange(l.input.checked); return l; };
  const row = (...x) => { const r = h('<div class="k-row"></div>'); r.append(...x.filter(Boolean)); return r; };
  const fields = (...x) => { const r = h('<div class="hw-fields"></div>'); r.append(...x.filter(Boolean)); return r; };
  const grid = (...x) => { const g = h('<div class="k-grid hw-g"></div>'); g.append(...x.filter(Boolean)); return g; };

  /** Seri port seçici; 'tcp://sunucu:port' ağ ucu da yazılabilir. .value() → { path, baud } */
  function portPicker(ctx, { key, baud = 57600, bauds = BAUDS, noBaud = false } = {}) {
    const el = h(`<div class="hw-port"><div class="field"><label>${esc(t('cf.serialPort'))}</label><span class="k-row"><select class="input" data-p></select><button type="button" class="btn" data-scan title="${esc(t('cf.scan'))}">${icon('refresh')}</button></span></div>
      <div class="field hidden" data-net><label>${esc(t('hw.netAddr'))}</label><input class="input" spellcheck="false" placeholder="192.168.1.10:2000"></div>
      <div class="field ${noBaud ? 'hidden' : ''}"><label>${esc(t('cf.baud'))}</label><select class="input" data-b>${opts(bauds, baud)}</select></div></div>`);
    const s = el.querySelector('[data-p]'); const n = el.querySelector('[data-net]'); const b = el.querySelector('[data-b]');
    let saved = {};
    const paint = () => n.classList.toggle('hidden', s.value !== '@net');
    async function scan() {
      const list = await window.api.serialPorts(); const keep = s.value || saved.path || '';
      s.innerHTML = opts([...(list.length ? [] : [['', t('cf.noPorts')]]), ...list.map((p) => [p.path, [p.path, p.friendlyName || p.manufacturer].filter(Boolean).join(' · ')]), ['@net', t('hw.netPort')]], keep);
      if (![...s.options].some((o) => o.value === keep)) s.selectedIndex = 0;
      paint();
    }
    el.querySelector('[data-scan]').onclick = scan;
    const store = () => { const v = { path: s.value, net: n.querySelector('input').value.trim(), baud: Number(b.value) }; if (key) localStorage.setItem(`hw.port.${key}`, JSON.stringify(v)); };
    el.addEventListener('change', () => { paint(); store(); });
    try { saved = JSON.parse(localStorage.getItem(`hw.port.${key}`)) || {}; } catch { /* kayıt yok */ }
    if (saved.net) n.querySelector('input').value = saved.net;
    if (saved.baud) b.value = saved.baud;
    el.value = () => ({ path: s.value === '@net' ? `tcp://${n.querySelector('input').value.trim().replace(/^tcp:\/\//, '')}` : s.value, baud: Number(b.value) });
    el.lock = (on) => el.querySelectorAll('select,input,button').forEach((x) => { x.disabled = on; });
    el.ready = scan();
    return el;
  }
  /** Port planner bağlantısındaysa kullanıcıya sorar, onaylarsa bağlantıyı kesip yeniden dener. */
  async function openWith(svc, path, fn) {
    let r = await fn();
    if (r && r.error === 'hw_port_planner') {
      const u = await svc.portUse(path);
      if (!(await confirmBox(t('hw.portBusy'), esc(t('hw.portBusyQ', { name: (u.used || []).map((x) => x.name || '?').join(', ') })), { okText: t('hw.portFree') }))) return { ok: false, error: 'user' };
      await svc.portFree(path); r = await fn();
    }
    return r;
  }

  function progress() {
    const el = h('<div class="hw-prog hidden"><span></span><div><i></i></div><b></b></div>');
    el.set = (text, ratio) => { el.classList.remove('hidden'); el.children[0].textContent = text; const p = Number.isFinite(ratio) ? Math.round(ratio * 100) : null; el.querySelector('i').style.width = `${p ?? 0}%`; el.children[2].textContent = p === null ? '' : `${p}%`; };
    el.hide = () => el.classList.add('hidden');
    return el;
  }
  /** Sekmeler: [{ id, label, mount(el) }] */
  function tabs(list, { key } = {}) {
    const el = h(`<div><div class="hw-tabs" role="tablist">${list.map((x) => `<button type="button" role="tab" data-t="${x.id}">${esc(x.label)}</button>`).join('')}</div></div>`);
    const body = {};
    el.show = (id) => {
      for (const x of list) { const on = x.id === id; el.querySelector(`[data-t="${x.id}"]`).setAttribute('aria-selected', on); if (on && !body[x.id]) { body[x.id] = h('<div></div>'); el.appendChild(body[x.id]); x.mount(body[x.id]); } if (body[x.id]) body[x.id].classList.toggle('hidden', !on); if (on && x.show) x.show(); }
      if (key) localStorage.setItem(key, id);
    };
    el.querySelector('.hw-tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) el.show(b.dataset.t); };
    el.start = (id) => { const w = id || (key && localStorage.getItem(key)); el.show(list.some((x) => x.id === w) ? w : list[0].id); };
    return el;
  }
  const stats = (list) => { const el = h('<div class="k-stats"></div>'); el.items = {}; for (const [k, label, unit] of list) { const s = Kit.stat(label, '—', unit); el.items[k] = s; el.appendChild(s); } el.set = (k, v) => { const b = el.items[k].querySelector('b'); const n = b.firstChild; if (n && n.nodeType === 3) n.textContent = v; else b.prepend(String(v)); }; return el; };
  const hasAny = (...names) => (_v, S) => names.some((n) => (n instanceof RegExp ? [...S.params.keys()].some((k) => n.test(k)) : S.params.has(n)));
  /** Çevrimdışıyken de görünür; bağlı araçta parametre yoksa gizlenir. */
  const when = (...names) => (v, S) => S.params.size < 20 || hasAny(...names)(v, S);
  return { G, msg, done, BAUDS, opts, field, select, input, toggle, row, fields, grid, portPicker, openWith, progress, tabs, stats, hasAny, when };
})();
