'use strict';

// OSD düzenleyici (ConfigOSD + OSDConfigurator, OsdTuningSlotProvider, ConfigHWOSD): öğeleri görüntü üzerinde sürükleyerek yerleştirme
(() => {
  const U = CF2UI; const C = CF2;
  Planner.page({
    id: 'cf2osd', section: 'config', order: 70, icon: 'monitor', group: 'cf2.g.board', title: 'cf2.p.osd', when: (v, S) => U.ardu(v) && (!S.params.size || S.params.has('OSD_TYPE')),
    mount(el, ctx) {
      U.needParams(ctx, el);
      const edits = new Map(); let lay = C.osdLayout(ctx.paramNames()); let scr = [...lay.screens.keys()][0] || 1; let sel = null; let names = false; let auto = false; let pal = true; const slots = new Map();
      const val = (n) => (edits.has(n) ? edits.get(n) : ctx.param(n));
      const bar = h('<div class="cf2-bar"></div>'); const wrap = h('<div class="cf2-osd"><div class="cf2-osd-l"><div class="cf2-screen" tabindex="0"></div><div class="cf2-osd-info"></div></div><div class="cf2-osd-items"></div></div>'); const more = h('<div></div>');
      el.append(bar, wrap, more);
      const view = wrap.querySelector('.cf2-screen'); const info = wrap.querySelector('.cf2-osd-info'); const items = wrap.querySelector('.cf2-osd-items');
      const tabs = h('<span></span>');
      const write = Kit.btn(t('cf2.write'), { icon: 'upload', cls: 'primary', online: true }, () => flush(true));
      const undo = Kit.btn('', { icon: 'undo', title: t('pl.revert') }, () => { edits.clear(); draw(); });
      const chk = (label, get, set) => { const x = h(`<label class="k-switch"><input type="checkbox" ${get() ? 'checked' : ''}><i></i><span>${esc(label)}</span></label>`); x.querySelector('input').onchange = (e) => { set(e.target.checked); draw(); }; return x; };
      bar.append(tabs, chk(t('cf2.o.names'), () => names, (v) => { names = v; }), chk(t('cf2.o.auto'), () => auto, (v) => { auto = v; if (v) flush(false); }), h('<span class="spacer"></span>'), undo, write, Kit.btn(t('cf2.o.screen'), { icon: 'copy' }, (b) => {
        const r = b.getBoundingClientRect(); const cur = lay.screens.get(scr); const others = [...lay.screens].filter(([n, s]) => n !== scr && n <= 4 && s.items.size);
        contextMenu(r.left, r.bottom + 4, [...(scr <= 4 ? others.map(([n]) => ({ label: t('cf2.o.copyTo', { n }), icon: 'copy', action: () => { for (const [k, it] of cur.items) { const o = lay.screens.get(n).items.get(k); if (o) for (const a of ['en', 'x', 'y']) stage(o[a], val(it[a])); } after(); } })) : []), '-', { label: t('cf2.o.clear'), icon: 'trash', danger: true, action: () => { for (const it of cur.items.values()) stage(it.en, 0); after(); } }]);
      }));
      const stage = (n, v) => { if (C.same(v, ctx.param(n))) edits.delete(n); else edits.set(n, v); };
      let busy = false;
      async function flush(ask) { if (busy || !edits.size || !ctx.online) return; busy = true; try { if (ask) await U.writeAll(ctx, edits, { confirm: false, onEach: (n, r) => { if (r && r.ok) edits.delete(n); } }); else for (const [n, v] of [...edits]) { const r = await ctx.setParam(n, v); if (r.ok) { if (edits.get(n) === v) edits.delete(n); } else { auto = false; Kit.done(r); break; } } } finally { busy = false; draw(); } }
      const after = () => { draw(); if (auto) flush(false); };

      const S = () => lay.screens.get(scr) || { items: new Map(), options: [] };
      const grid = () => C.OSD_GRID[Number(val(`OSD${scr}_TXT_RES`) || 0)] || C.OSD_GRID[0];
      const cap = (k) => { const m = /^PARAM(\d)$/.exec(k); const s = m && scr >= 5 ? slots.get(`${scr}.${m[1]}`) : null; const c = C.osdCaption(k, m && scr >= 5 ? (s ? s.name : '') : undefined); return names ? { text: k, dx: 0 } : c; };
      const pos = (k) => { const it = S().items.get(k); const c = cap(k); return { x: Number(val(it.x)) + (names ? 0 : c.dx), y: Number(val(it.y)), text: c.text, dx: names ? 0 : c.dx }; };
      function draw() {
        const [cols, rows] = grid(); view.style.setProperty('--c', cols); view.style.setProperty('--r', rows);
        tabs.replaceChildren(U.seg([...lay.screens.keys()].map((n) => [n, `${n}${val(`OSD${n}_ENABLE`) ? ' ●' : ''}`]), scr, (v) => { scr = Number(v); sel = null; draw(); form.rebuild(); if (scr >= 5) loadSlots(); }));
        const s = S(); const on = [...s.items.keys()].filter((k) => Number(val(s.items.get(k).en)) === 1); const list = on.map((k) => ({ name: k, ...pos(k) })); const bad = C.osdOverlaps(list.map((x) => ({ name: x.name, x: x.x, y: x.y, len: [...x.text].length })));
        view.innerHTML = `${cols === 30 ? '<i class="ntsc"></i>' : ''}${list.map((x) => `<div class="it ${sel === x.name ? 'on' : ''} ${bad.has(x.name) ? 'bad' : ''} ${edits.has(s.items.get(x.name).x) || edits.has(s.items.get(x.name).y) ? 'dirty' : ''}" data-k="${esc(x.name)}" title="${esc(x.name)}" style="--x:${x.x};--y:${x.y}">${[...x.text].map((ch) => `<b>${esc(ch)}</b>`).join('')}</div>`).join('')}`;
        info.textContent = [`${cols}×${rows}`, t('cf2.o.nItems', { n: on.length }), bad.size ? t('cf2.o.overlap', { n: [...bad].join(', ') }) : '', cols === 30 ? t('cf2.o.ntsc') : ''].filter(Boolean).join(' · '); info.classList.toggle('bad', !!bad.size);
        const top = items.scrollTop;
        items.innerHTML = [...s.items.keys()].sort((a, b) => Number(on.includes(b)) - Number(on.includes(a)) || a.localeCompare(b, undefined, { numeric: true })).map((k) => { const it = s.items.get(k); const e = Number(val(it.en)) === 1; const slot = /^PARAM(\d)$/.exec(k); const nm = slot && scr >= 5 && slots.get(`${scr}.${slot[1]}`); return `<div class="row ${sel === k ? 'on' : ''}" data-k="${esc(k)}" title="${esc((ctx.paramInfo(it.en) || {}).description || '')}"><input type="checkbox" ${e ? 'checked' : ''}><span>${esc(nm && nm.name ? nm.name : k)}</span>${slot && scr >= 5 ? `<button type="button" class="icon-btn" data-slot="${slot[1]}">${icon('edit')}</button>` : ''}<input class="input" data-a="x" value="${esc(val(it.x))}"><input class="input" data-a="y" value="${esc(val(it.y))}"></div>`; }).join(''); items.scrollTop = top;
        const n = edits.size; write.innerHTML = `${icon('upload')}<span>${esc(n ? t('pl.writeN', { n }) : t('cf2.write'))}</span>`; write.dataset.off = n && ctx.online ? '' : '1'; if (!write.classList.contains('busy')) write.disabled = !(n && ctx.online); undo.classList.toggle('hidden', !n);
        wrap.classList.toggle('hidden', !lay.screens.size); bar.classList.toggle('hidden', !lay.screens.size);
      }
      const move = (k, x, y) => { const [cols, rows] = grid(); const it = S().items.get(k); const p = pos(k); const nx = Math.min(cols - 1, Math.max(0, x)); const ny = Math.min(rows - 1, Math.max(0, y)); stage(it.x, Math.min(cols - 1, Math.max(0, nx - p.dx))); stage(it.y, ny); };
      let drag = null;
      view.addEventListener('pointerdown', (e) => { const i = e.target.closest('.it'); sel = i ? i.dataset.k : null; if (i) { const r = view.getBoundingClientRect(); const [c, w] = grid(); const p = pos(sel); drag = { k: sel, cw: r.width / c, ch: r.height / w, sx: e.clientX, sy: e.clientY, x: p.x, y: p.y }; view.setPointerCapture(e.pointerId); } draw(); view.focus(); });
      view.addEventListener('pointermove', (e) => { if (!drag) return; move(drag.k, drag.x + Math.round((e.clientX - drag.sx) / drag.cw), drag.y + Math.round((e.clientY - drag.sy) / drag.ch)); draw(); });
      const drop = () => { if (drag) { drag = null; if (auto) flush(false); } }; view.addEventListener('pointerup', drop); view.addEventListener('pointercancel', drop);
      view.addEventListener('keydown', (e) => { const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!sel) return; if (d) { e.preventDefault(); const p = pos(sel); move(sel, p.x + d[0], p.y + d[1]); after(); } if (e.key === 'Delete') { stage(S().items.get(sel).en, 0); sel = null; after(); } });
      items.addEventListener('change', (e) => { const r = e.target.closest('.row'); const it = S().items.get(r.dataset.k); if (e.target.type === 'checkbox') { stage(it.en, e.target.checked ? 1 : 0); sel = r.dataset.k; } else { const v = Number(e.target.value); const g = grid(); if (Number.isInteger(v) && v >= 0 && v < (e.target.dataset.a === 'x' ? g[0] : g[1])) stage(it[e.target.dataset.a], v); } after(); });
      items.addEventListener('click', (e) => { const r = e.target.closest('.row'); if (!r) return; const b = e.target.closest('[data-slot]'); if (b) { slotDialog(Number(b.dataset.slot)); return; } if (e.target.matches('span')) { sel = r.dataset.k; draw(); } });

      // 5. ve 6. ekran: uçuşta değiştirilebilen parametre yuvaları
      let req = 1; const wait = new Map();
      ctx.onMessage(['OSD_PARAM_SHOW_CONFIG_REPLY', 'OSD_PARAM_CONFIG_REPLY'], (m) => { const w = wait.get(m.fields.request_id); if (w) { wait.delete(m.fields.request_id); w(m.fields); } }, { every: true });
      const ask = async (msg, fields) => { for (let i = 0; i < 3; i++) { const id = ++req; const p = new Promise((f) => { wait.set(id, f); setTimeout(() => { if (wait.delete(id)) f(null); }, 1200); }); await ctx.send(msg, { request_id: id, ...fields }); const r = await p; if (r) return r; } return null; };
      let loading = 0;
      async function loadSlots() { if (!ctx.online || loading === scr) return; const s = loading = scr; for (let i = 1; i <= 9; i++) { if (slots.has(`${s}.${i}`)) continue; const r = await ask('OSD_PARAM_SHOW_CONFIG', { osd_screen: s, osd_index: i }); if (!r) break; if (r.result === 0) slots.set(`${s}.${i}`, { name: r.param_id, type: r.config_type, min: r.min_value, max: r.max_value, inc: r.increment }); } loading = 0; if (scr === s) draw(); }
      const TYPES = ['none', 'serial', 'servo', 'aux', 'mode', 'fs', 'fs1', 'fs2'];
      async function slotDialog(i) {
        const key = `${scr}.${i}`; const s = slots.get(key) || { name: '', type: 0, min: 0, max: 1, inc: 0.01 };
        const body = h(`<div class="cf2-slot"><div class="field"><label>${esc(t('cf2.param'))}</label><input class="input" id="sn" list="cf2-sdl" spellcheck="false" value="${esc(s.name)}"><datalist id="cf2-sdl">${ctx.paramNames().map((n) => `<option value="${esc(n)}">`).join('')}</datalist></div><div class="field"><label>${esc(t('cf2.o.type'))}</label><select class="input" id="st">${TYPES.map((k, n) => `<option value="${n}" ${n === s.type ? 'selected' : ''}>${esc(t(`cf2.o.t.${k}`))}</option>`).join('')}</select></div><div class="cf2-3">${[['smin', 'cf2.o.min', s.min], ['smax', 'cf2.o.max', s.max], ['sinc', 'cf2.r.step', s.inc]].map(([id, k, v]) => `<div class="field"><label>${esc(t(k))}</label><input class="input" id="${id}" value="${esc(Kit.round(v))}"></div>`).join('')}</div></div>`);
        const q = (x) => body.querySelector(`#${x}`); q('sn').onchange = () => { const inf = ctx.paramInfo(q('sn').value.trim().toUpperCase()); if (inf && inf.range) { q('smin').value = inf.range[0]; q('smax').value = inf.range[1]; if (inf.increment) q('sinc').value = inf.increment; } };
        await openModal({ title: t('cf2.o.slot', { n: i }), iconName: 'edit', width: 460, body, buttons: [{ label: t('common.cancel'), value: null }, { label: t('cf2.write'), cls: 'primary', onClick: async () => {
          const o = { name: q('sn').value.trim().toUpperCase(), type: Number(q('st').value), min: Number(q('smin').value), max: Number(q('smax').value), inc: Number(q('sinc').value) };
          if (!ctx.hasParam(o.name) || !(o.max > o.min) || !Number.isFinite(o.inc)) { toast(t('cf2.o.badSlot'), { type: 'err' }); return false; }
          const r = await ask('OSD_PARAM_CONFIG', { osd_screen: scr, osd_index: i, param_id: o.name, config_type: o.type, min_value: o.min, max_value: o.max, increment: o.inc });
          if (!r || r.result !== 0) { toast(t('pl.failed'), { type: 'err', sub: r ? t('cf2.o.slotErr', { n: r.result }) : Planner.err({ error: 'timeout' }) }); return false; }
          slots.set(key, o); draw(); toast(t('pl.done'), { type: 'ok' }); return true;
        } }] });
      }

      const form = Kit.paramForm(ctx, more, () => [
        { title: t('cf2.o.options', { n: scr }), icon: 'monitor', params: S().options.map((name) => ({ name, compact: true })) },
        { title: t('cf2.o.general'), icon: 'gear', params: lay.general.sort().map((name) => ({ name, compact: true })) },
        { title: t('cf2.o.hw'), icon: 'swap', note: t('cf2.o.hwNote'), el: () => { const w = h('<div class="k-row"></div>'); for (const p of ['SR0', 'SR1', 'SR2', 'SR3']) if (ctx.hasParam(`${p}_EXTRA1`)) w.appendChild(Kit.btn(t('cf2.o.hwBtn', { p }), { online: true, cls: 'sm' }, async () => { const m = new Map(['EXT_STAT', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'POSITION', 'RAW_CTRL', 'RAW_SENS', 'RC_CHAN'].map((k) => [`${p}_${k}`, 2]).filter(([n]) => ctx.hasParam(n))); await U.writeAll(ctx, m); })); return w.children.length ? w : h(`<small>${esc(t('cf2.o.hwNone'))}</small>`); } },
      ], { emptyNote: false });
      ctx.on('paramlist', () => { lay = C.osdLayout(ctx.paramNames()); if (!lay.screens.has(scr)) scr = [...lay.screens.keys()][0] || 1; draw(); });
      ctx.onParam(/^OSD\d_/, () => { if (!drag && !busy) draw(); }); ctx.on('online', () => { draw(); if (scr >= 5) loadSlots(); });
      draw();
    },
  });
})();
