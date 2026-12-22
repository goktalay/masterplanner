'use strict';

// Sayfaların ortak yapı taşları. Hepsi global `Kit` altındadır:
//   Kit.card({ title, icon, note, actions, cls }) → el (.body özelliği içerik alanı)
//   Kit.btn(etiket, { icon, cls, title }, onClick(btn)) → düğme; onClick söz verirse bitene dek meşgul görünür
//   Kit.run(btn, async fn)  Kit.done(sonuç, [başarı metni])  → { ok:false } ise hata bildirimi, değilse başarı
//   Kit.needOnline(ctx, el) çevrimdışıyken el içindeki [data-online] denetimlerini kapatır ve üstte uyarı gösterir
//   Kit.paramForm(ctx, el, bölümler, { staged }) metadata'dan parametre formu
//   Kit.paramField(ctx, ad, { label, help, compact, onChange, staged }) tek alan
//   Kit.Chart(el, seçenek) çok serili zaman grafiği (canlı + durağan; yakınlaştırma, kaydırma, imleç)
//   Kit.table({ cols, rows, onRow }) , Kit.stat(etiket, değer, birim), Kit.meter(...)
//   Kit.speed/alt/dist(v) ayardaki birimle metin; Kit.toSpeed… sayı + birim
const Kit = (() => {
  const PALETTE = ['#22d3ee', '#f59e0b', '#a78bfa', '#34d399', '#f472b6', '#60a5fa', '#f87171', '#a3e635', '#fb923c', '#2dd4bf', '#c084fc', '#facc15'];
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function card({ title = '', icon: ic, note = '', actions = [], cls = '' } = {}) {
    const el = h(`<section class="k-card ${cls}">${title ? `<header>${ic ? icon(ic) : ''}<h2>${esc(title)}</h2><span class="k-acts"></span></header>` : ''}${note ? `<p class="k-desc">${esc(note)}</p>` : ''}<div class="k-body"></div></section>`);
    el.body = el.querySelector('.k-body');
    const a = el.querySelector('.k-acts');
    if (a) for (const x of actions) a.appendChild(x);
    return el;
  }

  async function run(btn, fn) {
    if (btn.classList.contains('busy')) return undefined;
    btn.classList.add('busy');
    btn.disabled = true;
    try { return await fn(); } catch (e) { console.error(e); toast(t('pl.failed'), { type: 'err', sub: String((e && e.message) || e) }); return undefined; } finally { btn.classList.remove('busy'); btn.disabled = btn.dataset.off === '1'; }
  }
  function btn(label, { icon: ic, cls = '', title = '', online = false } = {}, onClick) {
    const b = h(`<button type="button" class="btn ${cls}" ${title ? `title="${esc(title)}"` : ''} ${online ? 'data-online' : ''}>${ic ? icon(ic) : ''}${label ? `<span>${esc(label)}</span>` : ''}</button>`);
    if (onClick) b.addEventListener('click', () => run(b, async () => onClick(b)));
    return b;
  }
  function done(r, okText) {
    if (r && r.ok === false) { if (r.error !== 'cancelled') toast(t('pl.failed'), { type: 'err', sub: Planner.err(r) }); return false; }
    toast(okText || t('pl.done'), { type: 'ok' });
    return true;
  }
  const note = (text, { type = '', icon: ic = 'info', html = false } = {}) => h(`<div class="k-note ${type}">${icon(ic)}<div>${html ? text : esc(text)}</div></div>`);

  // Çevrimdışı uyarısı + [data-online] denetimleri. Sayfanın içine sonradan eklenenler için dönen refresh() çağrılabilir.
  function needOnline(ctx, el, { banner = true } = {}) {
    const bar = banner ? note(t('pl.offlineBanner'), { type: 'warn', icon: 'signal' }) : null;
    if (bar) el.prepend(bar);
    const refresh = () => {
      const on = ctx.online && !ctx.replay;
      if (bar) bar.classList.toggle('hidden', on);
      el.querySelectorAll('[data-online]').forEach((x) => { x.dataset.off = on ? '' : '1'; if (!x.classList.contains('busy')) x.disabled = !on; });
    };
    ctx.on('online', refresh);
    ctx.on('replay', refresh);
    refresh();
    return refresh;
  }

  async function toggleArm(ctx) {
    const v = ctx.vehicle; if (!v) return;
    const to = !v.armed;
    const flying = !to && ctx.tm.altRel > 1;
    if (!(await confirmBox(t(to ? 'pl.arm' : 'pl.disarm'), esc(t(to ? 'pl.armConfirm' : 'pl.disarmConfirm')), { okText: t(to ? 'pl.arm' : 'pl.disarm'), danger: flying }))) return;
    const r = await ctx.call('arm', to);
    if (r.ok) return;
    if (to && (['denied', 'failed', 'temporarily_rejected'].includes(r.error || '') || /DENIED|FAILED|REJECTED/.test(r.resultName || ''))) {
      if (await confirmBox(t('pl.forceArm'), esc(t('pl.forceArmMsg')), { okText: t('pl.forceArm') })) done(await ctx.call('arm', true, { force: true }));
      return;
    }
    done(r);
  }

  // ---- Birimler ----
  const st = () => Planner.S.settings || {};
  const SPEED = { ms: [1, 'm/s'], kmh: [3.6, 'km/h'], mph: [2.236936, 'mph'], kn: [1.943844, 'kn'] };
  const ok = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  const toSpeed = (v) => { const [k, u] = SPEED[st().speedUnit] || SPEED.ms; return { value: v * k, unit: u, k }; };
  const toAlt = (v) => (st().altUnit === 'ft' ? { value: v * 3.28084, unit: 'ft', k: 3.28084 } : { value: v, unit: 'm', k: 1 });
  const toDist = (v) => (st().distUnit === 'ft' ? (Math.abs(v) >= 1609 ? { value: v / 1609.344, unit: 'mi', d: 2 } : { value: v * 3.28084, unit: 'ft', d: 0 }) : Math.abs(v) >= 1000 ? { value: v / 1000, unit: 'km', d: 2 } : { value: v, unit: 'm', d: 0 });
  const num = (v, d = 1) => (ok(v) ? Number(v).toFixed(d) : '—');
  const speed = (v, d = 1) => { if (!ok(v)) return '—'; const x = toSpeed(v); return `${x.value.toFixed(d)} ${x.unit}`; };
  const alt = (v, d = 1) => { if (!ok(v)) return '—'; const x = toAlt(v); return `${x.value.toFixed(d)} ${x.unit}`; };
  const dist = (v) => { if (!ok(v)) return '—'; const x = toDist(v); return `${x.value.toFixed(x.d)} ${x.unit}`; };

  // ---- Parametre alanı ----
  const round = (v) => (Number.isInteger(v) ? String(v) : String(Number(Number(v).toPrecision(7))));
  const sameNum = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  function paramField(ctx, name, { label, help, compact = false, onChange, staged = null, kind } = {}) {
    const info = ctx.paramInfo(name) || {};
    const cur = () => ctx.param(name);
    const el = h(`<div class="k-param ${compact ? 'compact' : ''}" data-param="${esc(name)}">
      <div class="k-plabel"><b>${esc(label || info.displayName || name)}</b><code>${esc(name)}</code>${info.rebootRequired ? `<span class="k-reboot" title="${esc(t('pl.reboot'))}">${icon('refresh')}</span>` : ''}</div>
      <div class="k-pctl"></div>
      ${!compact && (help || info.description) ? `<div class="k-phelp">${esc(help || info.description)}${info.range ? ` <span>${esc(t('pl.range', { lo: info.range[0], hi: info.range[1] }))}${info.units ? ` ${esc(info.units)}` : ''}</span>` : ''}</div>` : ''}</div>`);
    if (compact) el.title = `${name}${info.description ? `\n${info.description}` : ''}`;
    const ctl = el.querySelector('.k-pctl');
    const mark = (c) => { el.classList.remove('ok', 'bad', 'busy', 'dirty'); if (c) el.classList.add(c); };
    let show = () => {};
    async function commit(v) {
      if (!Number.isFinite(v)) { show(cur()); return; }
      if (cur() !== undefined && sameNum(v, cur())) { if (staged) staged.delete(name); mark(''); if (staged) staged.changed(); return; }
      if (staged) { staged.set(name, v); mark('dirty'); staged.changed(); if (onChange) onChange(v); return; }
      mark('busy');
      const r = await ctx.setParam(name, v);
      if (r.ok) { mark('ok'); setTimeout(() => el.classList.remove('ok'), 1800); if (info.rebootRequired) toast(t('pl.written', { name }), { type: 'ok', sub: t('pl.reboot') }); if (onChange) onChange(r.value); } else { mark('bad'); toast(t('pl.writeFailed', { name }), { type: 'err', sub: Planner.err(r) }); }
      show(cur());
    }
    // Aralığı ve ondalık adımı olan parametrelerde seçenekler yalnız örnektir (ör. expo): sayı alanı gösterilir
    const preset = info.range && info.values && Number(info.increment) > 0 && Number(info.increment) < 1 ? info.values : null;
    const values = preset ? [] : info.values || [];
    const bits = info.bits || [];
    if (bits.length && kind !== 'number') {
      const wrap = h(`<div class="k-bits">${bits.map((b) => `<label><input type="checkbox" data-online data-bit="${b.bit}"><span>${esc(b.label)}</span></label>`).join('')}</div>`);
      wrap.addEventListener('change', () => { let v = Number((staged && staged.has(name) ? staged.get(name) : cur()) || 0); wrap.querySelectorAll('input').forEach((i) => { const m = 2 ** Number(i.dataset.bit); const has = Math.floor(v / m) % 2 === 1; if (i.checked !== has) v += i.checked ? m : -m; }); commit(v); });
      show = (v) => wrap.querySelectorAll('input').forEach((i) => { i.checked = Math.floor(Number(v || 0) / 2 ** Number(i.dataset.bit)) % 2 === 1; });
      ctl.appendChild(wrap);
      el.classList.add('wide');
    } else if (values.length && kind !== 'number') {
      const two = values.length === 2 && values.every((v) => [0, 1].includes(Number(v.value))) && /disab|enab|^no$|^yes$|kapal|devre|etkin|açık|hayır|evet/i.test(values.map((v) => v.label).join(' '));
      if (two) {
        const sw = h('<label class="k-switch"><input type="checkbox" data-online><i></i><span></span></label>');
        const i = sw.querySelector('input');
        i.onchange = () => commit(i.checked ? 1 : 0);
        show = (v) => { i.checked = Number(v) === 1; sw.querySelector('span').textContent = (values.find((x) => Number(x.value) === Number(v)) || {}).label || ''; };
        ctl.appendChild(sw);
      } else {
        const sel = h(`<select class="input" data-online>${values.map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join('')}</select>`);
        sel.onchange = () => commit(Number(sel.value));
        show = (v) => { const s = String(v ?? ''); let o = [...sel.options].find((x) => x.value !== '' && Number(x.value) === Number(v)); if (!o && s !== '') { o = new Option(t('pl.custom', { v: round(v) }), s); sel.add(o); } sel.value = o ? o.value : ''; };
        ctl.appendChild(sel);
      }
    } else {
      const step = info.increment || (info.range && Number(info.range[1]) - Number(info.range[0]) <= 1 ? 0.001 : 'any');
      const wrap = h(`<div class="k-num">${info.range ? `<input type="range" tabindex="-1" data-online min="${info.range[0]}" max="${info.range[1]}" step="${step === 'any' ? (info.range[1] - info.range[0]) / 200 : step}">` : ''}<span class="unit-wrap"><input class="input" type="number" data-online step="any"><span>${esc(info.units || '')}</span></span></div>`);
      if (preset) { const id = `dl-${name}-${Math.random().toString(36).slice(2, 7)}`; wrap.appendChild(h(`<datalist id="${id}">${preset.map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join('')}</datalist>`)); wrap.querySelector('[type=number]').setAttribute('list', id); }
      const n = wrap.querySelector('[type=number]'); const r = wrap.querySelector('[type=range]');
      const warn = () => { const v = Number(n.value); const out = info.range && n.value !== '' && (v < Number(info.range[0]) || v > Number(info.range[1])); n.classList.toggle('odd', !!out); n.title = out ? t('pl.outOfRange') : ''; };
      n.onchange = () => { warn(); commit(n.value === '' ? NaN : Number(n.value)); };
      n.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); n.blur(); } if (e.key === 'Escape') { show(cur()); n.blur(); } };
      if (r) { r.oninput = () => { n.value = round(Number(r.value)); warn(); }; r.onchange = () => commit(Number(r.value)); }
      show = (v) => { if (document.activeElement !== n) n.value = v === undefined ? '' : round(v); if (r) r.value = v === undefined ? r.min : v; warn(); };
      ctl.appendChild(wrap);
    }
    if (info.readOnly) ctl.querySelectorAll('input,select').forEach((x) => { x.removeAttribute('data-online'); x.disabled = true; });
    show(cur());
    el.refresh = () => { if (!(staged && staged.has(name))) { show(cur()); mark(''); } };
    ctx.onParam(name, () => { if (!el.classList.contains('busy') && !(staged && staged.has(name))) show(cur()); });
    return el;
  }

  // bölümler: [{ title, note, icon, params: ['AD' | { name, label, help, compact }] , cols }]; araçta olmayan parametreler atlanır.
  // { staged: true } → değişiklikler toplanır, alttaki çubuktan topluca yazılır. Parametreler okununca form yeniden kurulur.
  function paramForm(ctx, root, sections, { staged = false, columns = true, emptyNote = true } = {}) {
    const host = h(`<div class="k-form ${columns ? 'cols' : ''}"></div>`);
    root.appendChild(host);
    const list = typeof sections === 'function' ? sections : () => sections;
    let pending = null;
    let bar = null;
    if (staged) {
      pending = new Map();
      bar = h('<div class="k-stage hidden"></div>');
      const write = btn('', { icon: 'upload', cls: 'primary', online: true }, async () => {
        const failed = []; let n = 0;
        for (const [name, v] of [...pending]) { const r = await ctx.setParam(name, v); if (r.ok) { n++; pending.delete(name); } else failed.push(name); }
        host.querySelectorAll('.k-param').forEach((x) => x.refresh());
        for (const f of failed) { const e2 = host.querySelector(`[data-param="${f}"]`); if (e2) e2.classList.add('bad'); }
        pending.changed();
        if (failed.length) toast(t('pl.writeFailed', { name: failed.join(', ') }), { type: 'err', timeout: 8000 }); else toast(t('pl.wroteN', { n }), { type: 'ok' });
      });
      bar.append(write, btn(t('pl.revert'), { icon: 'undo' }, () => { pending.clear(); host.querySelectorAll('.k-param').forEach((x) => x.refresh()); pending.changed(); }));
      pending.changed = () => { bar.classList.toggle('hidden', !pending.size); write.innerHTML = `${icon('upload')}<span>${esc(t('pl.writeN', { n: pending.size }))}</span>`; };
      root.appendChild(bar);
    }
    let offs = [];
    const refreshOnline = needOnline(ctx, root);
    function build() {
      offs.splice(0);
      host.innerHTML = '';
      let any = false;
      for (const s of list(ctx)) {
        if (!s) continue;
        const names = (s.params || []).map((p) => (typeof p === 'string' ? { name: p } : p)).filter((p) => p && ctx.hasParam(p.name));
        if (!names.length && !s.el) continue;
        any = true;
        const c = card({ title: s.title || '', icon: s.icon, note: s.note });
        if (s.el) c.body.appendChild(typeof s.el === 'function' ? s.el(ctx) : s.el);
        for (const p of names) c.body.appendChild(paramField(ctx, p.name, { ...p, staged: pending }));
        host.appendChild(c);
      }
      if (!any && emptyNote) host.appendChild(note(t('pl.noParams'), { icon: 'alert' }));
      refreshOnline();
    }
    build();
    ctx.on('paramlist', () => { if (pending) { pending.clear(); pending.changed(); } build(); });
    return { el: host, rebuild: build, pending };
  }

  // ---- Tablo ----
  function table({ cols, rows = [], onRow, empty = '' }) {
    const el = h(`<div class="k-table"><table><thead><tr>${cols.map((c) => `<th class="${c.num ? 'n' : ''}" ${c.width ? `style="width:${c.width}"` : ''}>${esc(c.title || '')}</th>`).join('')}</tr></thead><tbody></tbody></table></div>`);
    const body = el.querySelector('tbody');
    el.setRows = (list) => {
      body.innerHTML = '';
      if (!list.length && empty) { body.appendChild(h(`<table><tbody><tr><td colspan="${cols.length}" class="empty-note">${esc(empty)}</td></tr></tbody></table>`).querySelector('tr')); return; }
      const frag = document.createDocumentFragment();
      for (const r of list) {
        const tr = document.createElement('tr');
        for (const c of cols) { const td = document.createElement('td'); if (c.num) td.className = 'n'; const v = typeof c.get === 'function' ? c.get(r) : r[c.key]; if (v instanceof Node) td.appendChild(v); else if (c.html) td.innerHTML = v ?? ''; else td.textContent = v ?? ''; tr.appendChild(td); }
        if (onRow) { tr.classList.add('click'); tr.onclick = (e) => { if (!e.target.closest('button,input,select,a')) onRow(r, tr); }; }
        frag.appendChild(tr);
      }
      body.appendChild(frag);
    };
    el.setRows(rows);
    return el;
  }

  const stat = (label, value, unit = '', cls = '') => h(`<div class="k-stat ${cls}"><small>${esc(label)}</small><b>${esc(value)}</b>${unit ? `<span>${esc(unit)}</span>` : ''}</div>`);
  // Yatay ölçer: set(değer, metin)
  function meter({ label = '', min = 0, max = 100, center = null, warn, bad } = {}) {
    const el = h(`<div class="k-meter"><label>${esc(label)}</label><div class="k-track"><i></i></div><output>—</output></div>`);
    const bar = el.querySelector('i');
    el.set = (v, text) => {
      const has = ok(v);
      const f = (x) => Math.min(100, Math.max(0, ((x - min) / (max - min)) * 100));
      const a = center === null ? 0 : f(center); const b = has ? f(v) : a;
      bar.style.insetInlineStart = `${Math.min(a, b)}%`;
      bar.style.width = `${Math.abs(b - a)}%`;
      el.classList.toggle('bad', has && bad !== undefined && v >= bad);
      el.classList.toggle('warn', has && warn !== undefined && v >= warn && !(bad !== undefined && v >= bad));
      el.querySelector('output').textContent = text ?? (has ? round(v) : '—');
    };
    return el;
  }

  // ---- Grafik ----
  // new Kit.Chart(el, { window: 30 (canlı pencere, sn; 0 = durağan), height, xFormat(v), legend, yMin, yMax })
  //   canlı: push(anahtar, tMs, değer)   durağan: setSeries([{ key, name, color, x: dizi, y: dizi, axis: 'l' | 'r', step }])
  //   addSeries({ key, name, color, unit, axis }), removeSeries(key), clear(), marks = [{ x, label, color }], bands = [{ from, to, color, label }]
  //   onHover(x), onRange([x0, x1]), setRange(x0, x1), destroy(). x birimi: canlıda ms, durağanda verildiği gibi.
  class Chart {
    constructor(el, opts = {}) {
      this.o = { window: 0, legend: true, xFormat: null, yMin: null, yMax: null, ...opts };
      this.el = el;
      el.classList.add('k-chart');
      if (opts.height) el.style.height = `${opts.height}px`;
      this.legend = el.appendChild(h('<div class="k-legend"></div>'));
      this.cv = el.appendChild(document.createElement('canvas'));
      this.tip = el.appendChild(h('<div class="k-tip hidden"></div>'));
      this.series = new Map();
      this.marks = []; this.bands = [];
      this.range = null; this.hover = null; this.paused = false; this.dirty = true; this.dead = false;
      this.legend.onclick = (e) => { const b = e.target.closest('[data-k]'); if (!b) return; const s = this.series.get(b.dataset.k); s.hidden = !s.hidden; b.classList.toggle('off', s.hidden); this.dirty = true; };
      this.cv.addEventListener('wheel', (e) => { e.preventDefault(); this._zoom(e); }, { passive: false });
      this.cv.addEventListener('pointerdown', (e) => { this.drag = { x: e.offsetX, r: this._range(), zoom: e.shiftKey }; this.cv.setPointerCapture(e.pointerId); });
      this.cv.addEventListener('pointermove', (e) => this._move(e));
      this.cv.addEventListener('pointerup', (e) => { if (this.drag && this.drag.zoom && this.sel) { const [a, b] = this.sel.map((x) => this._inv(x)).sort((p, q) => p - q); if (b > a && Math.abs(this.sel[0] - this.sel[1]) > 5) this._setRange([a, b]); } this.drag = null; this.sel = null; this.dirty = true; });
      this.cv.addEventListener('pointerleave', () => { this.hover = null; this.tip.classList.add('hidden'); this.dirty = true; if (this.o.onHover) this.o.onHover(null); });
      this.cv.addEventListener('dblclick', () => { this._setRange(null); });
      this.ro = new ResizeObserver(() => { this.dirty = true; });
      this.ro.observe(el);
      this.mq = matchMedia('(prefers-color-scheme: light)');
      this.onTheme = () => { this.dirty = true; };
      this.mq.addEventListener('change', this.onTheme);
      const loop = () => { if (this.dead) return; if ((this.dirty || (this.o.window && !this.paused && !this.range)) && el.isConnected && el.offsetParent) { this.dirty = false; this._draw(); } this.raf = requestAnimationFrame(loop); };
      this.raf = requestAnimationFrame(loop);
    }

    addSeries(s) {
      const color = s.color || PALETTE[[...this.series.keys()].length % PALETTE.length];
      const o = { axis: 'l', unit: '', name: s.key, x: [], y: [], ...s, color };
      this.series.set(s.key, o);
      this._legend(); this.dirty = true;
      return o;
    }

    removeSeries(key) { this.series.delete(key); this._legend(); this.dirty = true; }

    setSeries(list) { this.series.clear(); for (const s of list) this.addSeries(s); this.range = null; this._legend(); this.dirty = true; }

    push(key, tms, v) {
      const s = this.series.get(key) || this.addSeries({ key });
      if (!Number.isFinite(v)) return;
      s.x.push(tms); s.y.push(v);
      const cut = tms - Math.max(this.o.window, 60) * 1000 * 2;
      if (s.x.length > 200 && s.x[0] < cut - 5000) { let i = 0; while (s.x[i] < cut) i++; s.x.splice(0, i); s.y.splice(0, i); }
      this.dirty = true;
    }

    clear() { for (const s of this.series.values()) { s.x = []; s.y = []; } this.dirty = true; }

    pause(on) { this.paused = on; this.range = on ? this._range() : null; this.dirty = true; }

    _legend() {
      this.legend.classList.toggle('hidden', !this.o.legend || !this.series.size);
      this.legend.innerHTML = [...this.series.values()].map((s) => `<button type="button" data-k="${esc(s.key)}" class="${s.hidden ? 'off' : ''}"><i style="background:${s.color}"></i>${esc(s.name)}${s.unit ? ` <small>${esc(s.unit)}</small>` : ''}<output></output></button>`).join('');
    }

    _extent() { let a = Infinity; let b = -Infinity; for (const s of this.series.values()) if (s.x.length) { a = Math.min(a, s.x[0]); b = Math.max(b, s.x[s.x.length - 1]); } return a < b ? [a, b] : a === b ? [a - 1, b + 1] : [0, 1]; }

    _range() { if (this.range) return this.range; if (this.o.window) { const now = Date.now(); return [now - this.o.window * 1000, now]; } return this._extent(); }

    _setRange(r) { this.range = r; this.dirty = true; if (this.o.onRange) this.o.onRange(r); }

    setRange(a, b) { this.range = a === null || a === undefined ? null : [a, b]; this.dirty = true; }

    _inv(px) { const [a, b] = this._range(); return a + ((px - this.L) / this.W) * (b - a); }

    _zoom(e) {
      const [a, b] = this._range(); const c = this._inv(e.offsetX); const k = e.deltaY > 0 ? 1.25 : 0.8;
      if (this.o.window && !this.range) { this.o.window = Math.min(600, Math.max(2, this.o.window * k)); this.dirty = true; return; }
      const ext = this._extent(); const na = Math.max(ext[0], c - (c - a) * k); const nb = Math.min(ext[1], c + (b - c) * k);
      this._setRange(na <= ext[0] && nb >= ext[1] ? null : [na, nb]);
    }

    _move(e) {
      if (this.drag && this.drag.zoom) { this.sel = [this.drag.x, e.offsetX]; this.dirty = true; return; }
      if (this.drag && (this.range || !this.o.window)) { const [a, b] = this.drag.r; const d = ((this.drag.x - e.offsetX) / this.W) * (b - a); if (Math.abs(this.drag.x - e.offsetX) > 3) this._setRange([a + d, b + d]); }
      this.hover = e.offsetX; this.dirty = true;
      if (this.o.onHover) this.o.onHover(this._inv(e.offsetX));
    }

    static bisect(x, v) { let lo = 0; let hi = x.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] < v) lo = m + 1; else hi = m; } return lo; }

    static ticks(lo, hi, n) { const span = hi - lo || 1; const raw = span / n; const p = 10 ** Math.floor(Math.log10(raw)); const s = [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw) || raw; const out = []; for (let v = Math.ceil(lo / s) * s; v <= hi + s * 1e-6 && out.length < 50; v += s) out.push(v); return { list: out, step: s }; }

    _draw() {
      const dpr = devicePixelRatio || 1; const w = this.cv.clientWidth; const H = this.cv.clientHeight;
      if (w < 20 || H < 20) return;
      if (this.cv.width !== Math.round(w * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(H * dpr); }
      const g = this.cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, H);
      const vis = [...this.series.values()].filter((s) => !s.hidden && s.x.length);
      const right = vis.some((s) => s.axis === 'r');
      const L = this.L = 52; const R = right ? 52 : 12; const T = 10; const B = 22; const W = this.W = w - L - R; const h2 = H - T - B;
      const [x0, x1] = this._range(); const X = (v) => L + ((v - x0) / (x1 - x0 || 1)) * W;
      const line = css('--border'); const txt = css('--text-3');
      g.font = '11px Segoe UI, system-ui, sans-serif'; g.lineWidth = 1;
      const axis = (side) => {
        let lo = Infinity; let hi = -Infinity;
        for (const s of vis) { if (s.axis !== side) continue; const i0 = Math.max(0, Chart.bisect(s.x, x0) - 1); const i1 = Math.min(s.x.length, Chart.bisect(s.x, x1) + 1); for (let i = i0; i < i1; i++) { const v = s.y[i]; if (v < lo) lo = v; if (v > hi) hi = v; } }
        if (!(lo <= hi)) { lo = 0; hi = 1; }
        if (hi - lo < 1e-9) { const p = Math.abs(hi) * 0.05 || 0.5; lo -= p; hi += p; }
        const p = (hi - lo) * 0.06; lo -= p; hi += p;
        if (side === 'l') { if (this.o.yMin !== null) lo = this.o.yMin; if (this.o.yMax !== null) hi = this.o.yMax; }
        return { lo, hi, Y: (v) => T + h2 - ((v - lo) / (hi - lo)) * h2 };
      };
      const ax = { l: axis('l') }; if (right) ax.r = axis('r');
      for (const b of this.bands) { const a = Math.max(L, X(b.from)); const e = Math.min(L + W, X(b.to)); if (e <= a) continue; g.fillStyle = b.color; g.globalAlpha = 0.13; g.fillRect(a, T, e - a, h2); g.globalAlpha = 1; if (b.label && e - a > 30) { g.save(); g.beginPath(); g.rect(a, T, e - a, 14); g.clip(); g.fillStyle = b.color; g.textAlign = 'left'; g.fillText(b.label, a + 4, T + 11); g.restore(); } }
      const dec = (s) => Math.max(0, Math.min(6, -Math.floor(Math.log10(s) + 1e-9)));
      for (const side of right ? ['l', 'r'] : ['l']) {
        const tk = Chart.ticks(ax[side].lo, ax[side].hi, Math.max(2, Math.floor(h2 / 42)));
        g.textAlign = side === 'l' ? 'right' : 'left'; g.fillStyle = txt;
        for (const v of tk.list) { const y = ax[side].Y(v); if (side === 'l') { g.strokeStyle = line; g.beginPath(); g.moveTo(L, Math.round(y) + 0.5); g.lineTo(L + W, Math.round(y) + 0.5); g.stroke(); } const s = Math.abs(v) >= 1e5 ? v.toExponential(1) : v.toFixed(dec(tk.step)); g.fillText(s, side === 'l' ? L - 7 : L + W + 7, y + 4); }
      }
      const xt = Chart.ticks(x0, x1, Math.max(2, Math.floor(W / 100)));
      const xf = this.o.xFormat || (this.o.window ? (v) => new Date(v).toLocaleTimeString(LANG) : (v) => v.toFixed(dec(xt.step)));
      g.textAlign = 'center'; g.fillStyle = txt;
      for (const v of xt.list) { const x = X(v); g.fillText(xf(v), x, H - 6); }
      g.save(); g.beginPath(); g.rect(L, T, W, h2); g.clip();
      for (const s of vis) {
        const Y = ax[s.axis].Y; const i0 = Math.max(0, Chart.bisect(s.x, x0) - 1); const i1 = Math.min(s.x.length, Chart.bisect(s.x, x1) + 1);
        g.strokeStyle = s.color; g.lineWidth = s.width || 1.6; g.lineJoin = 'round'; g.beginPath();
        if (i1 - i0 > W * 4) { // sık veride piksel sütunu başına en az–en çok
          let px = -1; let lo = 0; let hi = 0; let first = true;
          for (let i = i0; i < i1; i++) { const x = Math.floor(X(s.x[i])); const y = s.y[i]; if (x !== px) { if (px >= 0) { if (first) { g.moveTo(px, Y(lo)); first = false; } g.lineTo(px, Y(lo)); g.lineTo(px, Y(hi)); } px = x; lo = hi = y; } else { if (y < lo) lo = y; if (y > hi) hi = y; } }
          if (px >= 0) { g.lineTo(px, Y(lo)); g.lineTo(px, Y(hi)); }
        } else for (let i = i0; i < i1; i++) { const x = X(s.x[i]); const y = Y(s.y[i]); if (i === i0) g.moveTo(x, y); else { if (s.step) g.lineTo(x, Y(s.y[i - 1])); g.lineTo(x, y); } }
        g.stroke();
      }
      g.lineWidth = 1;
      for (const m of this.marks) { if (m.x < x0 || m.x > x1) continue; const x = Math.round(X(m.x)) + 0.5; g.strokeStyle = m.color || txt; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + h2); g.stroke(); g.setLineDash([]); if (m.label) { g.save(); g.translate(x + 3, T + h2 - 4); g.rotate(-Math.PI / 2); g.fillStyle = m.color || txt; g.textAlign = 'left'; g.fillText(m.label, 0, 9); g.restore(); } }
      if (this.sel) { g.fillStyle = css('--accent'); g.globalAlpha = 0.18; g.fillRect(this.sel[0], T, this.sel[1] - this.sel[0], h2); g.globalAlpha = 1; }
      const outs = this.legend.querySelectorAll('button');
      const hx = this.hover !== null && this.hover >= L && this.hover <= L + W ? this._inv(this.hover) : this.cursor !== undefined ? this.cursor : null;
      const at = hx === null ? x1 : hx;
      if (hx !== null) { g.strokeStyle = txt; g.beginPath(); g.moveTo(X(hx), T); g.lineTo(X(hx), T + h2); g.stroke(); }
      const rows = [];
      for (const s of vis) { let i = Chart.bisect(s.x, at); if (i > 0 && (i >= s.x.length || at - s.x[i - 1] < s.x[i] - at)) i--; const v = s.y[i]; s.at = v; if (hx !== null) { g.fillStyle = s.color; g.beginPath(); g.arc(X(s.x[i]), ax[s.axis].Y(v), 3, 0, 7); g.fill(); rows.push(`<div><i style="background:${s.color}"></i>${esc(s.name)}<b>${esc(Number(v).toPrecision(6).replace(/\.?0+$/, ''))}${s.unit ? ` ${esc(s.unit)}` : ''}</b></div>`); } }
      g.restore();
      outs.forEach((b) => { const s = this.series.get(b.dataset.k); b.querySelector('output').textContent = s && !s.hidden && Number.isFinite(s.at) && s.x.length ? Number(s.at.toPrecision(5)) : ''; });
      if (this.hover !== null && rows.length) { this.tip.classList.remove('hidden'); this.tip.innerHTML = `<small>${esc(xf(hx))}</small>${rows.join('')}`; const tw = this.tip.offsetWidth; this.tip.style.left = `${this.hover + 14 + tw > w ? this.hover - tw - 14 : this.hover + 14}px`; } else this.tip.classList.add('hidden');
    }

    // Görünen aralığı CSV metni olarak verir
    toCsv() { const list = [...this.series.values()].filter((s) => !s.hidden); return list.map((s) => [`x,${s.name}`, ...s.x.map((x, i) => `${x},${s.y[i]}`)].join('\n')).join('\n\n'); }

    destroy() { this.dead = true; cancelAnimationFrame(this.raf); this.ro.disconnect(); this.mq.removeEventListener('change', this.onTheme); this.el.innerHTML = ''; }
  }

  // Dosya seçtir/kaydet kısayolları
  const openText = (title, extensions) => window.api.openFile({ title, filters: [{ name: extensions.join(', '), extensions }, { name: '*', extensions: ['*'] }] });
  const saveText = async (name, data, extensions) => { const f = await window.api.saveFile({ name, data, filters: [{ name: extensions.join(', '), extensions }] }); if (f) toast(t('common.savedFile'), { type: 'ok', sub: f }); return f; };

  return { PALETTE, css, card, btn, run, done, note, needOnline, toggleArm, toSpeed, toAlt, toDist, num, speed, alt, dist, paramField, paramForm, table, stat, meter, Chart, openText, saveText, round, ok };
})();
