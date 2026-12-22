'use strict';

// Uygulama tercihleri (ConfigPlanner): birimler, tema, telemetri akış hızları, kayıt klasörü, harita önbelleği ve özel harita sunucusu
(() => {
  const U = CF2UI;
  Planner.page({
    id: 'cf2app', section: 'config', order: 100, icon: 'gear', group: 'cf2.g.app', title: 'cf2.p.app',
    mount(el, ctx) {
      const s = () => ctx.settings || {}; const set = (patch) => { Object.assign(ctx.settings, patch); return window.api.setSettings(patch); };
      const grid = h('<div class="k-grid cf2-app"></div>'); el.appendChild(grid);
      const row = (label, ctl) => { const r = h(`<div class="cf2-set"><span>${esc(label)}</span></div>`); r.appendChild(ctl); return r; };
      const select = (items, value, fn) => { const x = h(`<select class="input">${items.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`); x.onchange = () => fn(x.value); return x; };

      const look = Kit.card({ title: t('cf2.a.look'), icon: 'palette' });
      look.body.append(row(t('set.theme'), select([['system', t('set.themeSystem')], ['dark', t('set.themeDark')], ['light', t('set.themeLight')]], s().appTheme || 'system', (v) => set({ appTheme: v }))),
        row(t('cf2.a.speed'), select([['ms', 'm/s'], ['kmh', 'km/h'], ['mph', 'mph'], ['kn', 'kn']], s().speedUnit || 'ms', (v) => set({ speedUnit: v }))), row(t('cf2.a.alt'), select([['m', 'm'], ['ft', 'ft']], s().altUnit || 'm', (v) => set({ altUnit: v }))), row(t('cf2.a.dist'), select([['m', 'm / km'], ['ft', 'ft / mi']], s().distUnit || 'm', (v) => set({ distUnit: v }))));

      const c = () => ctx.connection || {}; const tel = Kit.card({ title: t('cf2.a.link'), icon: 'signal', note: t('cf2.a.linkNote') });
      const f = h(`<div><div class="cf2-set"><span>${esc(t('cf2.a.rate'))}</span><select class="input" data-f="streamRate">${[1, 2, 3, 4, 5, 8, 10, 15, 20, 25, 50].map((n) => `<option value="${n}">${n} Hz</option>`).join('')}</select></div><div class="cf2-set"><span>${esc(t('cf2.a.sysid'))}</span><input class="input" type="number" min="1" max="255" data-f="gcsSysid"></div>${[['loadParams', 'cf2.a.loadParams'], ['autoReconnect', 'cf2.a.reconnect'], ['recordTlog', 'cf2.a.tlog']].map(([k, l]) => `<label class="cf2-set"><span>${esc(t(l))}</span><span class="k-switch"><input type="checkbox" data-f="${k}"><i></i></span></label>`).join('')}</div>`);
      const fields = () => [...f.querySelectorAll('[data-f]')]; const fill = () => { for (const i of fields()) { const v = c()[i.dataset.f]; if (i.type === 'checkbox') i.checked = !!v; else { if (i.tagName === 'SELECT' && ![...i.options].some((o) => o.value === String(v))) i.add(new Option(`${v} Hz`, v)); i.value = v; } } }; fill(); ctx.on('connection', fill);
      const save = Kit.btn(t('common.save'), { icon: 'check', cls: 'primary' }, async () => { const p = {}; for (const i of fields()) p[i.dataset.f] = i.type === 'checkbox' ? i.checked : Number(i.value); if (!(p.gcsSysid >= 1 && p.gcsSysid <= 255)) { fill(); return; } const { display, local, ...rest } = c(); const r = await window.api.saveConnection({ ...rest, ...p }); if (r.ok) toast(t('common.saved'), { type: 'ok' }); else Kit.done(r); });
      tel.body.append(f, save);

      const log = Kit.card({ title: t('cf2.a.logs'), icon: 'folder' }); const path = h('<code class="cf2-path"></code>'); const showDir = () => { path.textContent = s().logDir || t('cf2.a.logDef'); }; showDir(); const acts = h('<div class="k-row"></div>');
      acts.append(Kit.btn(t('common.choose'), { icon: 'folder' }, async () => { const d = await window.api.pickDir(s().logDir || undefined); if (d) { await set({ logDir: d }); showDir(); } }), Kit.btn(t('common.open'), { icon: 'open' }, () => window.api.openLogDir()), Kit.btn(t('cf2.a.default'), { icon: 'undo', cls: 'ghost' }, async () => { await set({ logDir: '' }); showDir(); })); log.body.append(path, acts); ctx.on('settings', showDir);

      const map = Kit.card({ title: t('cf2.a.cache'), icon: 'layers' }); const tab = h('<div></div>'); map.body.appendChild(tab);
      const cache = async () => { const r = await window.api.tilesStats(); const list = Object.entries((r && r.sources) || {}); tab.innerHTML = list.length ? '' : `<div class="empty-note">${esc(t('cf2.a.cacheEmpty'))}</div>`; for (const [id, x] of list) { const e = h(`<div class="cf2-set"><span>${esc(x.name)} <small>${esc(t('cf2.a.tiles', { n: x.count }))} · ${esc(formatSize(x.bytes))}</small></span></div>`); e.appendChild(Kit.btn('', { icon: 'trash', cls: 'sm ghost', title: t('common.delete') }, async () => { if (!(await confirmBox(t('common.delete'), esc(t('cf2.a.cacheDel', { name: x.name }))))) return; await window.api.tilesClear(id); await cache(); })); tab.appendChild(e); } }; cache();

      const custom = Kit.card({ title: t('cf2.a.custom'), icon: 'globe', note: t('cf2.a.customNote') }); const cb = h('<div></div>'); custom.body.appendChild(cb);
      window.api.tilesList().then((r) => {
        const src = (Array.isArray(r) ? r : (r && (r.sources || r.list)) || []).filter((x) => !x.hidden); if (!src.length) return; let id = src[0].id; const all = () => ({ ...(s().customTiles || {}) });
        const url = h('<input class="input" spellcheck="false" placeholder="https://…/{z}/{x}/{y}.png">'); const show = () => { url.value = all()[id] || ''; url.classList.remove('invalid'); };
        const pick = select(src.map((x) => [x.id, x.name]), id, (v) => { id = v; show(); }); show();
        const store = async (v) => { const a = all(); if (v) a[id] = v; else delete a[id]; await set({ customTiles: a }); show(); toast(t('common.saved'), { type: 'ok', sub: t('cf2.a.customSub') }); };
        const btns = h('<div class="k-row"></div>'); btns.append(Kit.btn(t('common.save'), { icon: 'check' }, () => { const v = url.value.trim(); if (v && !(/^https?:\/\/[^\s]+$/i.test(v) && (/\{q\}/.test(v) || ['{z}', '{x}', '{y}'].every((k) => v.includes(k))))) { url.classList.add('invalid'); toast(t('cf2.a.customBad'), { type: 'err' }); return undefined; } return store(v); }), Kit.btn(t('cf2.a.default'), { icon: 'undo', cls: 'ghost' }, () => store('')));
        cb.append(row(t('cf2.a.source'), pick), url, btns); url.classList.add('cf2-url');
      });
      grid.append(look, tel, log, map, custom);

      // Aracın telemetri portlarındaki akış hızları
      const sr = h('<div class="cf2-sr"></div>'); el.appendChild(sr);
      const KEYS = ['RAW_SENS', 'EXT_STAT', 'RC_CHAN', 'RAW_CTRL', 'POSITION', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'PARAMS', 'ADSB']; let form = null;
      form = Kit.paramForm(ctx, sr, () => { const ports = [...new Set(ctx.paramNames().map((n) => (/^(SR\d|MAV\d+)_EXTRA1$/.exec(n) || [])[1]).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); return ports.length ? [{ title: t('cf2.a.sr'), icon: 'signal', note: t('cf2.a.srNote'), el: () => U.matrix(ctx, () => form || { pending: new Map() }, { rows: ports, cols: KEYS, cells: ports.map((p) => KEYS.map((k) => (ctx.hasParam(`${p}_${k}`) ? `${p}_${k}` : null))) }) }] : []; }, { staged: true, emptyNote: false });
      sr.querySelector('.k-note.warn')?.remove();
    },
  });
})();
