'use strict';

// Parametre sayfaları: bütün parametreler (ConfigRawParams: ağaç, arama, dosya, karşılaştırma, varsayılanlar),
// standart / gelişmiş parametreler (ConfigFriendlyParams), seçtiklerim (ConfigUserDefined)
(() => {
  const U = CF2UI; const C = CF2;
  const G = 'cf2.g.params';
  const ROW = 34;

  // Dosyadan ya da hazır listeden gelen değerleri karşılaştırıp seçilenleri döndürür (ParamCompare)
  function compareDialog(ctx, title, other) {
    const cur = new Map(ctx.paramNames().map((n) => [n, ctx.param(n)]));
    const d = C.diffParams(cur, other);
    if (!d.changed.length) { toast(t('cf2.r.noDiff'), { type: 'ok', sub: d.missing.length ? t('cf2.r.missingN', { n: d.missing.length }) : '' }); return Promise.resolve(null); }
    const body = h(`<div class="cf2-cmp"><div class="k-row"><label class="check"><input type="checkbox" checked data-all><span>${esc(t('cf2.r.all'))}</span></label><small>${esc(t('cf2.r.cmpSum', { a: d.changed.length, b: d.equal, c: d.missing.length }))}</small></div><div class="k-table"><table><thead><tr><th></th><th>${esc(t('cf2.param'))}</th><th class="n">${esc(t('cf2.now'))}</th><th class="n">${esc(t('cf2.fromFile'))}</th></tr></thead><tbody>
      ${d.changed.map((x, i) => `<tr><td><input type="checkbox" checked data-i="${i}"></td><td><code>${esc(x.name)}</code><small>${esc((ctx.paramInfo(x.name) || {}).displayName || '')}</small></td><td class="n">${esc(C.numText(x.now))}</td><td class="n"><b>${esc(C.numText(x.next))}</b></td></tr>`).join('')}</tbody></table></div>
      ${d.missing.length ? `<details><summary>${esc(t('cf2.r.missingN', { n: d.missing.length }))}</summary><p>${d.missing.map((x) => `<code>${esc(x.name)}</code>`).join(' ')}</p></details>` : ''}</div>`);
    const boxes = () => [...body.querySelectorAll('[data-i]')];
    body.querySelector('[data-all]').onchange = (e) => boxes().forEach((b) => { b.checked = e.target.checked; });
    return openModal({ title, iconName: 'swap', width: 760, body, buttons: [{ label: t('common.cancel'), value: null }, { label: t('cf2.r.take'), cls: 'primary', onClick: () => new Map(boxes().filter((b) => b.checked).map((b) => { const x = d.changed[Number(b.dataset.i)]; return [x.name, x.next]; })) }] });
  }

  async function frameDialog(ctx) {
    const r = await ctx.svc('cf2params').frames();
    if (!r.ok) { Kit.done(r); return null; }
    const quad = Number(ctx.param('Q_ENABLE')) >= 1;
    const list = [...r.list].sort((a, b) => (a.quad === b.quad ? a.name.localeCompare(b.name) : a.quad === quad ? -1 : 1));
    const box = h('<div class="cf2-frames"></div>'); const rows = h('<div class="cf2-frame-list"></div>'); let pick = null; let done = null;
    const draw = (q) => { const m = C.matcher(q); rows.innerHTML = list.filter((f) => m(f.name)).map((f) => `<button type="button" data-p="${esc(f.path)}">${icon('file')}<span>${esc(f.name.replace(/_/g, ' '))}</span>${f.quad ? '<small>QuadPlane</small>' : ''}</button>`).join(''); };
    box.append(U.search(t('cf2.search'), draw), rows); draw('');
    rows.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; pick = list.find((f) => f.path === b.dataset.p); done(pick); };
    const f = await openModal({ title: t('cf2.r.frames'), iconName: 'download', width: 520, body: box, buttons: [{ label: t('common.cancel'), value: null }], onMount: (_m, close) => { done = close; } });
    if (!f) return null;
    const x = await ctx.svc('cf2params').frame(f.path);
    if (!x.ok) { Kit.done(x); return null; }
    return { name: f.name, map: C.parseParams(x.text) };
  }

  // ---- Bütün parametreler ----
  Planner.page({
    id: 'cf2raw', section: 'config', order: 60, icon: 'rows', group: G, title: 'cf2.p.raw',
    mount(el, ctx) {
      const edits = new Map(); let defs = new Map(); let favs = new Set(); const touched = new Map();
      let group = ''; let filter = 'all'; let query = ''; let view = []; let sel = null; let asc = true; let sortKey = 'name';
      const bar = h('<div class="cf2-bar"></div>'); const main = h('<div class="cf2-raw"><nav class="cf2-tree"></nav><div class="cf2-list"><div class="cf2-lhead"></div><div class="cf2-scroll" tabindex="0"><div class="cf2-pad"></div></div><div class="cf2-lfoot"></div></div><aside class="cf2-side"></aside></div>');
      el.append(bar, main);
      const tree = main.querySelector('.cf2-tree'); const scroll = main.querySelector('.cf2-scroll'); const pad = main.querySelector('.cf2-pad'); const side = main.querySelector('.cf2-side'); const foot = main.querySelector('.cf2-lfoot'); const head = main.querySelector('.cf2-lhead');
      const empty = U.needParams(ctx, el); el.insertBefore(empty, main);

      const find = U.search(t('cf2.r.searchPh'), (v) => { query = v; paint(true); });
      const fseg = U.seg([['all', t('cf2.r.fAll')], ['nondef', t('cf2.r.fNonDef')], ['edit', t('cf2.r.fChanged')], ['fav', t('cf2.r.fFav')]], 'all', async (v) => { filter = v; if (v === 'nondef' && !defs.size) { toast(t('cf2.r.noDefs'), { sub: t('cf2.r.noDefsSub') }); } paint(true); });
      const write = Kit.btn(t('cf2.write'), { icon: 'upload', cls: 'primary', online: true }, () => doWrite());
      const undo = Kit.btn('', { icon: 'undo', title: t('pl.revert') }, () => { edits.clear(); paint(); });
      const menu = (items) => (b) => { const r = b.getBoundingClientRect(); contextMenu(r.left, r.bottom + 4, items()); };
      bar.append(find, fseg, h('<span class="spacer"></span>'), undo, write,
        Kit.btn(t('cf2.r.read'), { icon: 'refresh', online: true }, () => U.readParams(ctx)),
        Kit.btn(t('cf2.r.file'), { icon: 'file' }, menu(() => [
          { label: t('cf2.r.load'), icon: 'folder', action: load },
          { label: t('cf2.r.save'), icon: 'download', disabled: !ctx.paramNames().length, action: () => Kit.saveText(U.saveAs(ctx, '.param'), C.formatParams(all().map((n) => ({ name: n, value: ctx.param(n) }))), ['param', 'parm']) },
          { label: t('cf2.r.saveNonDef'), icon: 'download', disabled: !defs.size, action: () => Kit.saveText(U.saveAs(ctx, '-diff.param'), C.formatParams(all().filter(isNonDef).map((n) => ({ name: n, value: ctx.param(n) }))), ['param', 'parm']) },
          '-', { label: t('cf2.r.frames'), icon: 'cloud', action: async () => { const f = await frameDialog(ctx); if (f) take(await compareDialog(ctx, f.name, f.map)); } },
        ])),
        Kit.btn('', { icon: 'gear', title: t('cf2.r.more') }, menu(() => [
          { label: t('cf2.r.slow'), icon: 'download', disabled: !ctx.online, action: () => U.readParams(ctx, { fast: false }) },
          { label: t('cf2.r.commit'), icon: 'hdd', disabled: !ctx.online, action: async () => Kit.done(await ctx.command('MAV_CMD_PREFLIGHT_STORAGE', [1])) },
          { label: t('pl.rebootFc'), icon: 'refresh', disabled: !ctx.online, action: () => U.askReboot(ctx) },
          '-', { label: t('cf2.r.reset'), icon: 'alert', danger: true, disabled: !ctx.online || !U.ardu(ctx.vehicle), action: factory },
        ])));

      const all = () => ctx.paramNames().sort();
      const isNonDef = (n) => defs.has(n) && !C.same(ctx.param(n), defs.get(n));
      const take = (m) => { if (!m) return; for (const [n, v] of m) stage(n, v); fseg.set('edit'); filter = 'edit'; group = ''; paint(true); };
      const stage = (n, v) => { if (C.same(v, ctx.param(n))) edits.delete(n); else edits.set(n, v); };
      async function load() { const f = await Kit.openText(t('cf2.r.load'), ['param', 'parm', 'params', 'txt']); if (!f) return; const m = C.parseParams(f.data); if (!m.size) { toast(t('cf2.r.badFile'), { type: 'err', sub: f.name }); return; } take(await compareDialog(ctx, f.name, m)); }
      async function doWrite() { const r = await U.writeAll(ctx, edits, { onEach: (n, x) => { if (x && x.ok) { edits.delete(n); touched.set(n, 'ok'); } else touched.set(n, 'bad'); paint(); } }); if (r) { setTimeout(() => { for (const n of r.written) touched.delete(n); paint(); }, 2500); paint(); } }
      async function factory() {
        if (!(await confirmBox(t('cf2.r.reset'), esc(t('cf2.r.resetMsg')), { okText: t('cf2.r.reset') }))) return;
        if (!(await confirmBox(t('cf2.r.reset'), esc(t('cf2.r.resetMsg2')), { okText: t('cf2.r.reset') }))) return;
        const r = await ctx.svc('cf2params').reset(); if (Kit.done(r, t('cf2.r.resetDone'))) edits.clear();
      }

      function paintTree() {
        const counts = new Map(); for (const n of all()) { const g = C.groupOf(n); counts.set(g, (counts.get(g) || 0) + 1); }
        const fam = new Map(); // SERVO1, SERVO2… tek başlıkta
        for (const [g, n] of counts) { const f = g.replace(/\d+$/, '') || g; if (!fam.has(f)) fam.set(f, []); fam.get(f).push([g, n]); }
        const open = tree.dataset.open || '';
        tree.innerHTML = `<button type="button" data-g="" class="${group === '' ? 'on' : ''}"><span>${esc(t('cf2.r.fAll'))}</span><small>${all().length}</small></button>` + [...fam].map(([f, list]) => {
          if (list.length === 1) return `<button type="button" data-g="${esc(list[0][0])}" class="${group === list[0][0] ? 'on' : ''}" title="${esc((ctx.paramInfo(all().find((n) => C.groupOf(n) === list[0][0])) || {}).group || '')}"><span>${esc(list[0][0])}</span><small>${list[0][1]}</small></button>`;
          const on = open === f || list.some(([g]) => g === group) || group === `${f}#`;
          return `<button type="button" data-g="${esc(f)}#" data-f="${esc(f)}" class="fam ${group === `${f}#` ? 'on' : ''}">${icon(on ? 'chevronDown' : 'chevronRight')}<span>${esc(f)}</span><small>${list.reduce((a, x) => a + x[1], 0)}</small></button>${on ? list.sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([g, n]) => `<button type="button" data-g="${esc(g)}" class="sub ${group === g ? 'on' : ''}"><span>${esc(g)}</span><small>${n}</small></button>`).join('') : ''}`;
        }).join('');
      }
      tree.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.f) tree.dataset.open = tree.dataset.open === b.dataset.f ? '' : b.dataset.f; group = b.dataset.g; paintTree(); paint(true); };

      const optText = (info, v) => { if (!info) return ''; if (info.values && info.values.length) { const o = info.values.find((x) => Number(x.value) === Number(v)); return o ? o.label : ''; } if (info.bits && info.bits.length) return info.bits.filter((b) => Math.floor(Number(v) / 2 ** b.bit) % 2 === 1).map((b) => b.label).join(' + '); return info.units || ''; };
      const inGroup = (n) => { if (!group) return true; const g = C.groupOf(n); return group.endsWith('#') ? (g.replace(/\d+$/, '') || g) === group.slice(0, -1) : g === group; };
      function paint(reset) {
        const m = C.matcher(query.trim().length > 1 ? query : '');
        const val = (n) => (edits.has(n) ? edits.get(n) : ctx.param(n));
        view = all().filter((n) => (query.trim().length > 1 || inGroup(n)) && (filter === 'all' || (filter === 'nondef' && isNonDef(n)) || (filter === 'edit' && edits.has(n)) || (filter === 'fav' && favs.has(n))) && (() => { if (query.trim().length < 2) return true; const i = ctx.paramInfo(n) || {}; return m(n, i.displayName, i.description, optText(i, val(n)), Kit.round(val(n))); })());
        if (sortKey === 'value') view.sort((a, b) => val(a) - val(b)); if (!asc) view.reverse();
        view.sort((a, b) => Number(favs.has(b)) - Number(favs.has(a))); // sık kullanılanlar üstte
        pad.style.height = `${view.length * ROW}px`;
        if (reset) scroll.scrollTop = 0;
        const n = edits.size; write.innerHTML = `${icon('upload')}<span>${esc(n ? t('pl.writeN', { n }) : t('cf2.write'))}</span>`;
        const can = n > 0 && ctx.online; write.dataset.off = can ? '' : '1'; write.disabled = !can; undo.classList.toggle('hidden', !n);
        head.innerHTML = `<span></span><button type="button" data-k="name">${esc(t('cf2.param'))}${sortKey === 'name' ? (asc ? ' ↑' : ' ↓') : ''}</button><button type="button" data-k="value">${esc(t('cf2.value'))}${sortKey === 'value' ? (asc ? ' ↑' : ' ↓') : ''}</button><span>${esc(t('cf2.r.default'))}</span><span>${esc(t('cf2.r.unit'))}</span><span>${esc(t('cf2.r.desc'))}</span>`;
        foot.textContent = t('cf2.r.count', { a: view.length, b: ctx.paramNames().length }) + (n ? ` · ${t('cf2.r.pending', { n })}` : '');
        main.classList.toggle('hidden', !ctx.paramNames().length);
        rows();
      }
      head.onclick = (e) => { const k = e.target.closest('[data-k]'); if (!k) return; if (sortKey === k.dataset.k) asc = !asc; else { sortKey = k.dataset.k; asc = true; } paint(true); };
      function rows() {
        const from = Math.max(0, Math.floor(scroll.scrollTop / ROW) - 6); const to = Math.min(view.length, from + Math.ceil(scroll.clientHeight / ROW) + 14);
        const focus = pad.contains(document.activeElement) && document.activeElement.matches('input') ? { n: document.activeElement.dataset.v, text: document.activeElement.value, a: document.activeElement.selectionStart } : null;
        pad.innerHTML = view.slice(from, to).map((n, i) => {
          const info = ctx.paramInfo(n) || {}; const v = edits.has(n) ? edits.get(n) : ctx.param(n); const r = info.range; const odd = r && (v < Number(r[0]) || v > Number(r[1]));
          return `<div class="cf2-r ${edits.has(n) ? 'dirty' : ''} ${touched.get(n) || ''} ${sel === n ? 'on' : ''}" data-n="${esc(n)}" style="top:${(from + i) * ROW}px"><button type="button" class="star ${favs.has(n) ? 'on' : ''}" data-star title="${esc(t('cf2.r.fav'))}">★</button><code>${esc(n)}</code><input class="input ${odd ? 'odd' : ''}" data-v="${esc(n)}" spellcheck="false" value="${esc(v === undefined ? '' : C.numText(v))}" ${info.readOnly ? 'readonly' : ''}><span class="d ${isNonDef(n) ? 'diff' : ''}">${defs.has(n) ? esc(C.numText(defs.get(n))) : ''}</span><span class="u">${esc(optText(info, v))}</span><span class="t">${esc(info.displayName || '')}</span></div>`;
        }).join('');
        if (focus) { const i = pad.querySelector(`[data-v="${CSS.escape(focus.n)}"]`); if (i) { i.value = focus.text; i.focus(); i.setSelectionRange(focus.a, focus.a); } }
      }
      scroll.addEventListener('scroll', rows, { passive: true });
      const ro = new ResizeObserver(rows); ro.observe(scroll);
      const commit = (i) => { const n = i.dataset.v; const v = C.evalExpr(i.value); if (v === null) { i.value = C.numText(edits.has(n) ? edits.get(n) : ctx.param(n)); return; } const rev = /^(RC\d+_REV|SERVO\d+_REV)$/.test(n) && v === 0 ? -1 : v; stage(n, rev); paint(); if (sel === n) detail(); };
      pad.addEventListener('change', (e) => { if (e.target.matches('[data-v]')) commit(e.target); });
      pad.addEventListener('keydown', (e) => {
        if (!e.target.matches('[data-v]')) return; const n = e.target.dataset.v;
        if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const k = view.indexOf(n) + (e.key === 'ArrowUp' ? -1 : 1); commit(e.target); const nx = view[k]; if (nx) { if (k * ROW < scroll.scrollTop) scroll.scrollTop = k * ROW; if ((k + 1) * ROW > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = (k + 1) * ROW - scroll.clientHeight; rows(); const i = pad.querySelector(`[data-v="${CSS.escape(nx)}"]`); if (i) { i.focus(); i.select(); } } }
        if (e.key === 'Escape') { edits.delete(n); e.target.value = C.numText(ctx.param(n)); paint(); }
      });
      pad.addEventListener('focusin', (e) => { const r = e.target.closest('.cf2-r'); if (r && sel !== r.dataset.n) { sel = r.dataset.n; pad.querySelectorAll('.cf2-r').forEach((x) => x.classList.toggle('on', x === r)); detail(); } });
      pad.addEventListener('click', (e) => {
        const r = e.target.closest('.cf2-r'); if (!r) return; const n = r.dataset.n;
        if (e.target.closest('[data-star]')) { if (favs.has(n)) favs.delete(n); else favs.add(n); ctx.save('cf2-fav', [...favs]); paint(); return; }
        if (sel !== n) { sel = n; pad.querySelectorAll('.cf2-r').forEach((x) => x.classList.toggle('on', x === r)); detail(); }
      });
      const staged = { has: (n) => edits.has(n), get: (n) => edits.get(n), set: (n, v) => edits.set(n, v), delete: (n) => edits.delete(n), changed: () => paint() };
      function detail() {
        side.innerHTML = ''; if (!sel || !ctx.hasParam(sel)) { side.classList.add('none'); return; }
        side.classList.remove('none'); const info = ctx.paramInfo(sel) || {};
        const f = Kit.paramField(ctx, sel, { staged }); if (edits.has(sel)) { f.classList.add('dirty'); const v = edits.get(sel); f.querySelectorAll('[type=number],[type=range],select').forEach((i) => { i.value = String(v); }); f.querySelectorAll('[data-bit]').forEach((i) => { i.checked = Math.floor(v / 2 ** Number(i.dataset.bit)) % 2 === 1; }); const sw = f.querySelector('.k-switch input'); if (sw) sw.checked = v === 1; }
        f.querySelectorAll('[data-online]').forEach((x) => { x.disabled = false; });
        side.appendChild(f);
        side.appendChild(h(`<dl><dt>${esc(t('cf2.now'))}</dt><dd>${esc(C.numText(ctx.param(sel)))}</dd>${defs.has(sel) ? `<dt>${esc(t('cf2.r.default'))}</dt><dd>${esc(C.numText(defs.get(sel)))}</dd>` : ''}${info.increment ? `<dt>${esc(t('cf2.r.step'))}</dt><dd>${esc(info.increment)}</dd>` : ''}</dl>`));
        if (info.rebootRequired) side.appendChild(h(`<p class="cf2-warn">${icon('refresh')} ${esc(t('pl.reboot'))}</p>`));
        if (defs.has(sel) && isNonDef(sel)) side.appendChild(Kit.btn(t('cf2.r.toDefault'), { icon: 'undo', cls: 'sm' }, () => { stage(sel, defs.get(sel)); paint(); detail(); }));
      }
      const loadDefs = async () => { const r = await ctx.svc('cf2params').defaults(); if (r && r.ok) { defs = new Map(r.list); paint(); detail(); } };
      ctx.load('cf2-fav').then((l) => { favs = new Set(Array.isArray(l) ? l : []); paint(); });
      ctx.onSvc('cf2params', 'defaults', loadDefs); loadDefs();
      ctx.on('paramlist', () => { paintTree(); paint(); detail(); }); let pt = null; ctx.on('param', () => { clearTimeout(pt); pt = setTimeout(paint, 150); });
      Kit.needOnline(ctx, bar, { banner: false }); ctx.on('online', () => paint());
      paintTree(); paint(true); detail();
      if (ctx.arg && ctx.arg.search) { find.input.value = ctx.arg.search; query = ctx.arg.search; paint(true); }
      return () => { ro.disconnect(); clearTimeout(pt); };
    },
  });

  // ---- Standart / gelişmiş parametreler ----
  Planner.page({
    id: 'cf2std', section: 'config', order: 50, icon: 'checkSquare', group: G, title: 'cf2.p.std', when: (v) => U.ardu(v),
    async mount(el, ctx) {
      const r = await ctx.svc('cf2params').standard(U.kind(ctx.vehicle, Planner.S) || 'copter');
      const std = new Set((r && r.list) || []); let level = 'std'; let group = null; let query = '';
      const bar = h('<div class="cf2-bar"></div>'); U.needParams(ctx, el);
      const wrap = h('<div class="cf2-std"><nav class="cf2-tree"></nav><div class="cf2-stdbody"></div></div>'); el.append(bar, wrap);
      const nav = wrap.querySelector('nav'); const body = wrap.querySelector('.cf2-stdbody');
      const list = () => ctx.paramNames().filter((n) => { const i = ctx.paramInfo(n); return i && i.description && std.has(n.replace(/\d+/g, '#')) === (level === 'std'); }).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const title = (n) => (ctx.paramInfo(n) || {}).group || C.groupOf(n);
      bar.append(U.search(t('cf2.search'), (v) => { query = v; paintNav(); form.rebuild(); }), U.seg([['std', t('cf2.std')], ['adv', t('cf2.adv')]], 'std', (v) => { level = v; group = null; paintNav(); form.rebuild(); }));
      const groups = () => { const m = new Map(); for (const n of list()) { const g = title(n); m.set(g, (m.get(g) || 0) + 1); } return [...m].sort((a, b) => a[0].localeCompare(b[0], LANG)); };
      function paintNav() { const g = groups(); if (!g.some(([x]) => x === group)) group = g.length ? g[0][0] : null; nav.innerHTML = g.map(([x, n]) => `<button type="button" data-g="${esc(x)}" class="${x === group && query.length < 2 ? 'on' : ''}"><span>${esc(x)}</span><small>${n}</small></button>`).join(''); wrap.classList.toggle('hidden', !g.length); }
      nav.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; group = b.dataset.g; query = ''; bar.querySelector('input').value = ''; paintNav(); form.rebuild(); body.scrollTop = 0; };
      paintNav();
      const form = Kit.paramForm(ctx, body, () => {
        if (query.trim().length > 1) { const m = C.matcher(query); const hit = list().filter((n) => { const i = ctx.paramInfo(n); return m(n, i.displayName, i.description); }).slice(0, 80); return [{ title: t('cf2.found', { n: hit.length }), icon: 'search', params: hit }]; }
        return group ? [{ title: group, icon: 'gear', params: list().filter((n) => title(n) === group) }] : [];
      }, { columns: false, emptyNote: false });
      ctx.on('paramlist', () => { paintNav(); form.rebuild(); });
    },
  });

  // ---- Seçtiklerim ----
  const DEF_USER = ['RC6_OPTION', 'RC7_OPTION', 'RC8_OPTION', 'RC9_OPTION', 'RC10_OPTION', 'RC11_OPTION', 'RC12_OPTION', 'RC13_OPTION', 'RC14_OPTION', 'RC15_OPTION', 'RC16_OPTION', 'CH6_OPT', 'CH7_OPT', 'CH8_OPT', 'CH9_OPT', 'CH10_OPT', 'CH11_OPT', 'CH12_OPT'];
  Planner.page({
    id: 'cf2user', section: 'config', order: 55, icon: 'edit', group: G, title: 'cf2.p.user',
    async mount(el, ctx) {
      const saved = await ctx.load('cf2-user'); let list = Array.isArray(saved) ? saved : [...DEF_USER];
      U.needParams(ctx, el);
      const bar = h(`<div class="cf2-bar"><label class="cf2-search">${icon('plus')}<input class="input" list="cf2-user-dl" spellcheck="false" placeholder="${esc(t('cf2.u.add'))}"><datalist id="cf2-user-dl"></datalist></label></div>`); el.appendChild(bar);
      const dl = bar.querySelector('datalist'); const inp = bar.querySelector('input');
      const opts = () => { dl.innerHTML = ctx.paramNames().filter((n) => !list.includes(n)).sort().map((n) => `<option value="${esc(n)}">${esc((ctx.paramInfo(n) || {}).displayName || '')}</option>`).join(''); };
      const store = () => { ctx.save('cf2-user', list); opts(); form.rebuild(); tools(); };
      const add = () => { const n = inp.value.trim().toUpperCase(); if (!n) return; if (!ctx.hasParam(n)) { toast(t('cf2.u.unknown', { name: n }), { type: 'err' }); return; } if (!list.includes(n)) list.push(n); inp.value = ''; store(); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') add(); }; inp.oninput = (e) => { if (e.inputType === 'insertReplacementText' || !e.inputType) add(); };
      bar.append(Kit.btn(t('cf2.u.addBtn'), { icon: 'plus' }, add), h('<span class="spacer"></span>'), Kit.btn(t('cf2.u.reset'), { icon: 'undo', cls: 'ghost' }, () => { list = [...DEF_USER]; store(); }));
      const form = Kit.paramForm(ctx, el, () => [{ params: list }], { columns: false, emptyNote: false });
      const tools = () => form.el.querySelectorAll('.k-param').forEach((p) => { const x = h(`<button type="button" class="icon-btn cf2-x" title="${esc(t('cf2.u.remove'))}">${icon('x')}</button>`); x.onclick = () => { list = list.filter((n) => n !== p.dataset.param); store(); }; p.appendChild(x); });
      opts(); tools(); ctx.on('paramlist', () => { opts(); tools(); });
    },
  });
})();
