'use strict';

// Uçuş planı arayüz yardımcıları: iç içe menü, alan takımı (form), kitaplıkların yüklenmesi.
window.FP = window.FP || {};

// Saf modüller (src/fp) ve veri dosyaları sayfa ilk açılırken yüklenir
FP.ready = () => {
  if (!FP.loading) {
    FP.loading = (async () => {
      for (const n of ['geo', 'grid', 'patterns', 'files', 'tools']) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = `../fp/${n}.js`; s.onload = ok; s.onerror = () => no(new Error(n)); document.head.appendChild(s); });
      [FP.db, FP.cameras] = await Promise.all(['mavcmd', 'cameras'].map((n) => fetch(`../data/fp-${n}.json`).then((r) => r.json())));
    })();
    FP.loading.catch(() => { FP.loading = null; });
  }
  return FP.loading;
};

// Menü: [{ label, icon, kbd, disabled, danger, on, action, sub: [...] } | '-' | null]
FP.menu = (x, y, items, rtl = document.documentElement.dir === 'rtl') => {
  FP.closeMenu(); const all = [];
  const build = (list, level) => {
    const m = h('<div class="ctx fp-menu"></div>');
    for (const it of list) {
      if (!it) continue; if (it === '-') { if (m.lastChild && m.lastChild.tagName !== 'HR') m.appendChild(h('<hr>')); continue; }
      const b = h(`<button type="button" class="${it.danger ? 'danger' : ''}">${it.on !== undefined ? icon(it.on ? 'check' : 'minus') : it.icon ? icon(it.icon) : '<i></i>'}<span>${esc(it.label)}</span>${it.kbd ? `<span class="kbd">${esc(it.kbd)}</span>` : ''}${it.sub ? `<em>${icon('chevronRight')}</em>` : ''}</button>`);
      if (it.disabled) b.disabled = true;
      const openSub = () => { while (all.length > level + 1) all.pop().remove(); m.querySelectorAll('.open').forEach((q) => q.classList.remove('open')); if (!it.sub || it.disabled) return; b.classList.add('open'); const s = build(it.sub, level + 1); document.body.appendChild(s); all.push(s); const r = b.getBoundingClientRect(); const w = s.offsetWidth; const right = r.right + w < innerWidth && (!rtl || r.left - w < 0); s.style.left = `${right ? r.right - 3 : Math.max(4, r.left - w + 3)}px`; s.style.top = `${Math.max(4, Math.min(r.top - 5, innerHeight - s.offsetHeight - 6))}px`; };
      b.addEventListener('pointerenter', openSub);
      b.addEventListener('click', () => { if (it.sub) { openSub(); return; } FP.closeMenu(); it.action(); });
      m.appendChild(b);
    }
    if (m.lastChild && m.lastChild.tagName === 'HR') m.lastChild.remove();
    return m;
  };
  const root = build(items, 0); document.body.appendChild(root); all.push(root);
  root.style.left = `${Math.max(4, Math.min(rtl ? x - root.offsetWidth : x, innerWidth - root.offsetWidth - 6))}px`; root.style.top = `${Math.max(4, Math.min(y, innerHeight - root.offsetHeight - 6))}px`;
  const out = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !all.some((m) => m.contains(e.target))) FP.closeMenu(); };
  addEventListener('pointerdown', out, true); addEventListener('keydown', out, true); addEventListener('blur', FP.closeMenu);
  FP.menuOff = () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', out, true); removeEventListener('blur', FP.closeMenu); for (const m of all) m.remove(); FP.menuOff = null; };
};
FP.closeMenu = () => { if (FP.menuOff) FP.menuOff(); };
FP.menuAt = (btn, items) => { const r = btn.getBoundingClientRect(); FP.menu(document.documentElement.dir === 'rtl' ? r.right : r.left, r.bottom + 4, items); };

// Alan takımı. fields: [{ k, label, v, type: num | text | check | select, min, max, step, unit, opts: [[değer, etiket]], when(değerler), wide }]
//   → { el, get(), set(k, v), refresh() } ; onChange(k, değerler)
FP.fields = (fields, onChange = () => {}) => {
  const el = h('<div class="fp-form"></div>'); const vals = {}; const box = new Map(); const inp = new Map();
  for (const f of fields) {
    if (f.el) { el.appendChild(f.el); box.set(f, f.el); continue; }
    vals[f.k] = f.v; const id = `fp-${f.k}`;
    const w = f.type === 'check' ? h(`<label class="fp-check"><input type="checkbox" data-k="${esc(f.k)}" ${f.v ? 'checked' : ''}><span>${esc(f.label)}</span></label>`)
      : h(`<div class="fp-field ${f.wide || f.type === 'select' || f.type === 'text' ? 'wide' : ''}"><label for="${id}">${esc(f.label)}</label>${f.type === 'select' ? `<select class="input" id="${id}" data-k="${esc(f.k)}">${f.opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`
        : `<span class="unit-wrap"><input class="input" id="${id}" data-k="${esc(f.k)}" type="${f.type === 'text' ? 'text' : 'number'}" ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} step="${f.step || 'any'}">${f.unit ? `<span>${esc(f.unit)}</span>` : ''}</span>`}</div>`);
    const i = w.querySelector('input,select'); if (f.type !== 'check') i.value = f.v ?? ''; inp.set(f.k, i); box.set(f, w); el.appendChild(w);
    const read = () => { if (f.type === 'check') return i.checked; if (f.type === 'select' || f.type === 'text') return i.value; const n = Number(i.value); if (i.value === '' || !Number.isFinite(n)) return undefined; return Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, n)); };
    const upd = () => { const v = read(); i.classList.toggle('invalid', v === undefined); if (v === undefined) return; vals[f.k] = v; show(); onChange(f.k, vals); };
    i.addEventListener(f.type === 'select' || f.type === 'check' ? 'change' : 'input', upd);
    if (!f.type || f.type === 'num') i.addEventListener('change', () => { i.value = vals[f.k]; i.classList.remove('invalid'); });
  }
  const show = () => { for (const f of fields) if (f.when) box.get(f).classList.toggle('hidden', !f.when(vals)); }; show();
  return { el, vals, get: () => ({ ...vals }), set: (k, v) => { vals[k] = v; const i = inp.get(k); if (!i) return; if (i.type === 'checkbox') i.checked = !!v; else if (document.activeElement !== i) i.value = typeof v === 'number' ? Math.round(v * 1000) / 1000 : v; show(); }, refresh: show, input: (k) => inp.get(k) };
};
const fpLast = {};
// Pencerede form; son girilen değerler oturum boyunca hatırlanır
FP.ask = async (id, title, fields, { icon: ic = 'edit', ok = t('common.ok'), remember = true } = {}) => {
  if (remember && fpLast[id]) for (const f of fields) if (fpLast[id][f.k] !== undefined && !f.fresh) f.v = fpLast[id][f.k];
  const f = FP.fields(fields); const r = await openModal({ title, iconName: ic, width: 460, body: f.el, buttons: [{ label: t('common.cancel'), value: null }, { label: ok, cls: 'primary', onClick: () => (f.el.querySelector('.invalid') ? false : f.get()) }] });
  if (r && remember) fpLast[id] = r; return r;
};
