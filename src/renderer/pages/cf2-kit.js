'use strict';

// Yapılandırma sayfalarının ortak arayüz parçaları (global CF2UI)
const CF2UI = (() => {
  const C = window.CF2;
  // Araç ailesi: bağlıyken araçtan, değilken bağlantı ayarından
  const kind = (v, S) => { const k = (v && v.vehicle && v.vehicle !== 'other' ? v.vehicle : '') || (S && S.connection && S.connection.vehicle) || ''; return k === 'boat' ? 'rover' : k === 'auto' ? '' : k; };
  const ardu = (v) => !v || v.firmware !== 'px4';
  const is = (...list) => (v, S) => { if (!ardu(v)) return false; const k = kind(v, S); return !k || list.includes(k); };
  const names = (ctx, keys) => keys.map((k) => C.resolve(k, ctx.hasParam)).filter(Boolean);

  // Sayı tablosu: satır = eksen/döngü, sütun = kazanç. cells[i][j] = parametre adı | null.
  // form(): paramForm sonucu ({ pending }); mirror(ad) → aynı değeri alacak öteki parametreler. Kit formunun yaz/geri al düzenine uyar.
  function matrix(ctx, form, { rows, cols, cells, mirror = () => [] }) {
    const used = cols.map((_, j) => cells.some((r) => r[j]));
    const el = h(`<div class="cf2-mx k-param ${cols.length > 5 ? 'cf2-mx-wide' : ''}"><table><thead><tr><th></th>${cols.map((c, j) => (used[j] ? `<th>${esc(c)}</th>` : '')).join('')}</tr></thead><tbody></tbody></table></div>`);
    const body = el.querySelector('tbody'); const inputs = new Map();
    const value = (n) => { const p = form().pending; return p && p.has(n) ? p.get(n) : ctx.param(n); };
    const paint = (n) => { const i = inputs.get(n); if (!i) return; const v = value(n); if (i.type === 'checkbox') i.checked = Number(v) === 1; else if (document.activeElement !== i) i.value = v === undefined ? '' : Kit.round(v); const p = form().pending; i.parentElement.classList.toggle('dirty', !!(p && p.has(n))); const r = (ctx.paramInfo(n) || {}).range; i.classList.toggle('odd', !!(r && v !== undefined && (v < Number(r[0]) || v > Number(r[1])))); };
    const put = (n, v) => { const p = form().pending; if (ctx.param(n) !== undefined && C.same(v, ctx.param(n))) p.delete(n); else p.set(n, v); p.changed(); paint(n); };
    const set = (n, v) => { put(n, v); for (const m of mirror(n)) if (ctx.hasParam(m)) { put(m, v); paint(m); } };
    rows.forEach((label, i) => {
      if (!cells[i].some(Boolean)) return;
      const tr = document.createElement('tr'); tr.appendChild(h(`<table><tbody><tr><th>${esc(label)}</th></tr></tbody></table>`).querySelector('th'));
      cols.forEach((_, j) => {
        if (!used[j]) return;
        const td = document.createElement('td'); const n = cells[i][j]; tr.appendChild(td);
        if (!n) return;
        const info = ctx.paramInfo(n) || {};
        const two = (info.values || []).length === 2 && info.values.every((x) => [0, 1].includes(Number(x.value)));
        const inp = h(two ? '<input type="checkbox" data-online>' : '<input class="input" type="text" inputmode="decimal" spellcheck="false" data-online>');
        inp.dataset.name = n;
        td.title = `${n}${info.displayName ? ` — ${info.displayName}` : ''}${info.range ? `\n${info.range[0]} – ${info.range[1]} ${info.units || ''}` : ''}${info.description ? `\n${info.description}` : ''}`;
        inp.onchange = () => { const v = two ? (inp.checked ? 1 : 0) : C.evalExpr(inp.value); if (v === null) paint(n); else set(n, v); };
        if (!two) inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = Kit.round(value(n)); inp.blur(); } };
        inputs.set(n, inp); td.appendChild(inp); setTimeout(() => paint(n));
        ctx.onParam(n, () => paint(n));
      });
      body.appendChild(tr);
    });
    el.refresh = () => { for (const n of inputs.keys()) paint(n); };
    el.names = () => [...inputs.keys()];
    return el;
  }

  const seg = (items, value, onChange) => {
    const el = h(`<div class="seg cf2-seg">${items.map(([v, label]) => `<button type="button" data-v="${esc(v)}">${esc(label)}</button>`).join('')}</div>`);
    el.value = value;
    el.set = (v) => { el.value = v; el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v))); };
    el.onclick = (e) => { const b = e.target.closest('button'); if (!b || b.dataset.v === String(el.value)) return; el.set(b.dataset.v); onChange(b.dataset.v); };
    el.set(value);
    return el;
  };
  const search = (placeholder, onInput) => {
    const el = h(`<label class="cf2-search">${icon('search')}<input class="input" type="search" spellcheck="false" placeholder="${esc(placeholder)}"></label>`);
    let timer = null; const i = el.querySelector('input');
    i.oninput = () => { clearTimeout(timer); timer = setTimeout(() => onInput(i.value), 120); };
    el.input = i;
    return el;
  };
  // Parametre yoksa okuma çağrısı
  function needParams(ctx, el) {
    const box = h(`<div class="cf2-empty">${icon('layers')}<b>${esc(t('cf2.noParams'))}</b></div>`);
    box.appendChild(Kit.btn(t('pl.readParams'), { icon: 'download', cls: 'primary', online: true }, () => readParams(ctx)));
    el.appendChild(box);
    const show = () => { const has = ctx.paramNames().length > 0; box.classList.toggle('hidden', has); el.classList.toggle('cf2-nop', !has); box.querySelector('button').disabled = !ctx.online; };
    ctx.on('paramlist', show); ctx.on('online', show); show();
    return box;
  }
  // Önce tek dosyadan (MAVFTP), olmazsa tek tek
  async function readParams(ctx, { fast = true } = {}) {
    if (fast && ardu(ctx.vehicle)) { const r = await ctx.svc('cf2params').fast(); if (r.ok) { toast(t('cf2.readN', { n: r.count }), { type: 'ok' }); return r; } }
    const r = await ctx.call('fetchParams');
    if (r && r.ok === false) Kit.done(r);
    return r;
  }
  // Yazılacak listeyi gösterip onay alır, *_ENABLE en sona gelecek sırayla yazar → { written, failed }
  async function writeAll(ctx, changes, { confirm = true, onEach } = {}) {
    const list = C.orderWrites([...changes.keys()]).map((name) => ({ name, now: ctx.param(name), next: changes.get(name) }));
    if (!list.length) return { written: [], failed: [] };
    if (confirm) {
      const odd = list.filter((x) => { const r = (ctx.paramInfo(x.name) || {}).range; return r && (x.next < Number(r[0]) || x.next > Number(r[1])); });
      const body = `<div class="cf2-diff">${list.slice(0, 60).map((x) => `<div class="${odd.includes(x) ? 'odd' : ''}"><code>${esc(x.name)}</code><span>${x.now === undefined ? '—' : esc(C.numText(x.now))}</span>${icon('arrowRight')}<b>${esc(C.numText(x.next))}</b></div>`).join('')}${list.length > 60 ? `<div>… +${list.length - 60}</div>` : ''}</div>${odd.length ? `<p class="cf2-warn">${esc(t('cf2.oddRange', { n: odd.length }))}</p>` : ''}`;
      if (!(await confirmBox(t('pl.writeN', { n: list.length }), body, { okText: t('cf2.write'), danger: false }))) return null;
    }
    const written = []; const failed = []; const before = ctx.paramNames().length;
    for (const x of list) { const r = await ctx.setParam(x.name, x.next); (r && r.ok ? written : failed).push(x.name); if (onEach) onEach(x.name, r, written.length + failed.length, list.length); }
    if (failed.length) toast(t('pl.writeFailed', { name: failed.slice(0, 5).join(', ') + (failed.length > 5 ? ` +${failed.length - 5}` : '') }), { type: 'err', timeout: 8000 }); else toast(t('pl.wroteN', { n: written.length }), { type: 'ok' });
    if (written.some((n) => (ctx.paramInfo(n) || {}).rebootRequired)) await askReboot(ctx);
    else if (written.some((n) => /_ENABLED?$/.test(n)) && ctx.online && before) readParams(ctx); // açılan bölümün gizli parametreleri görünsün
    return { written, failed };
  }
  async function askReboot(ctx) {
    if (!(await confirmBox(t('pl.rebootFc'), esc(t('cf2.rebootNow')), { okText: t('pl.rebootFc'), danger: false }))) return;
    Kit.done(await ctx.call('reboot'));
  }
  const saveAs = (ctx, base) => `${(ctx.connection && ctx.connection.name ? ctx.connection.name : 'vehicle').replace(/[\\/:*?"<>|]/g, '_')}-${new Date().toISOString().slice(0, 10)}${base}`;

  return { kind, ardu, is, names, matrix, seg, search, needParams, readParams, writeAll, askReboot, saveAs };
})();
