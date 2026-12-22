'use strict';

// Uçuş kipleri (Mission Planner: ConfigFlightModes)
(() => {
  Planner.page({
    id: 'su-modes', section: 'setup', order: 8, icon: 'swap', title: 'su.modes', desc: 'su.modesD', group: 'su.gMandatory',
    when: (v, S) => { const k = SuUi.kind(v, S); return k !== 'sub'; },
    mount: SuUi.mount('su-modes', (el, ctx) => {
      const base = ['FLTMODE', 'MODE', 'COM_FLTMODE'].find((b) => ctx.hasParam(`${b}1`));
      if (!base) { el.appendChild(SuUi.missing()); return; }
      const chP = ['FLTMODE_CH', 'MODE_CH', 'RC_MAP_FLTMODE'].find((n) => ctx.hasParam(n));
      const bits = ['SIMPLE', 'SUPER_SIMPLE'].map((n) => (ctx.hasParam(n) ? n : null));
      const c = Kit.card({ title: t('su.md.slots'), icon: 'swap', actions: bits[0] ? [SuUi.link('https://ardupilot.org/copter/docs/simpleandsuper-simple-modes.html')] : [] });
      const live = h('<div class="su-mdlive"><div><small></small><b>—</b></div><div class="su-mdbar"></div></div>');
      const EDGE = [800, 1230, 1360, 1490, 1620, 1749, 2200];
      const bar = live.querySelector('.su-mdbar'); for (let i = 0; i < 6; i++) bar.appendChild(h(`<span style="flex:${EDGE[i + 1] - EDGE[i]}">${i + 1}</span>`)); bar.appendChild(h('<i></i>'));
      c.body.appendChild(live);
      const rows = [];
      const staged = new Map();
      const set = (n, v) => { if (ctx.param(n) === v) staged.delete(n); else staged.set(n, v); save.classList.toggle('hidden', !staged.size); undo.classList.toggle('hidden', !staged.size); save.innerHTML = `${icon('upload')}<span>${esc(t('pl.writeN', { n: staged.size }))}</span>`; };
      const val = (n) => (staged.has(n) ? staged.get(n) : ctx.param(n));
      const list = h('<div class="su-mds"></div>'); c.body.appendChild(list);
      for (let i = 0; i < 6; i++) {
        const n = `${base}${i + 1}`; if (!ctx.hasParam(n)) continue;
        const opts = (ctx.paramInfo(n) || {}).values || []; const vals = opts.length ? opts : ((ctx.vehicle || {}).modes || []).map((m) => ({ value: m.id, label: m.name }));
        const row = h(`<div class="su-md"><b class="su-n">${i + 1}</b><select class="input" data-online title="${n}">${vals.map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join('')}</select><code>${base === 'COM_FLTMODE' ? '' : SuLogic.SLOTS[i]}</code></div>`);
        const sel = row.querySelector('select');
        const checks = bits.map((b, k) => { if (!b) return null; const x = h(`<label class="su-man"><input type="checkbox" data-online><span>${esc(k ? t('su.md.super') : t('su.md.simple'))}</span></label>`); x.querySelector('input').onchange = (e) => { const cur = val(b) || 0; const m = 1 << i; set(b, e.target.checked ? cur | m : cur & ~m); show(); }; row.appendChild(x); return x.querySelector('input'); });
        const show = () => {
          const v = val(n); if (![...sel.options].some((o) => Number(o.value) === v)) sel.add(new Option(t('pl.custom', { v }), v)); sel.value = String(v);
          const ok = SuLogic.simpleAllowed(sel.selectedOptions[0] && sel.selectedOptions[0].text);
          checks.forEach((x, k) => { if (!x) return; x.checked = !!((val(bits[k]) || 0) & (1 << i)); x.closest('label').classList.toggle('su-inv', !ok); });
          row.classList.toggle('dirty', staged.has(n));
        };
        sel.onchange = () => { set(n, Number(sel.value)); if (!SuLogic.simpleAllowed(sel.selectedOptions[0].text)) for (const b of bits) if (b && (val(b) & (1 << i))) set(b, val(b) & ~(1 << i)); show(); };
        rows.push({ row, show }); list.appendChild(row); show();
      }
      const save = Kit.btn('', { icon: 'upload', cls: 'primary hidden', online: true }, async () => { const r = await SuUi.writeAll(ctx, [...staged]); if (SuUi.wrote(r)) staged.clear(); else for (const k of [...staged.keys()]) if (!r.failed.includes(k)) staged.delete(k); save.classList.toggle('hidden', !staged.size); undo.classList.toggle('hidden', !staged.size); rows.forEach((x) => x.show()); });
      const undo = Kit.btn(t('pl.revert'), { icon: 'undo', cls: 'hidden' }, () => { staged.clear(); save.classList.add('hidden'); undo.classList.add('hidden'); rows.forEach((x) => x.show()); });
      const br = h('<div class="k-row su-mt"></div>'); br.append(save, undo); c.body.appendChild(br);
      ctx.onParam([...rows.map((_, i) => `${base}${i + 1}`), 'SIMPLE', 'SUPER_SIMPLE'], () => rows.forEach((x) => x.show()));
      el.appendChild(c);
      if (chP) SuUi.fields(ctx, c.body, [chP, 'INITIAL_MODE'], { compact: true });
      SuUi.rcLive(ctx, (rc) => {
        const ch = chP ? ctx.param(chP) : 5; const v = ch > 0 ? rc[ch - 1] : 0; const s = base === 'COM_FLTMODE' ? -1 : SuLogic.modeSlot(v);
        live.querySelector('small').textContent = ch > 0 ? `${t('su.md.channel', { n: ch })} · ${v || '—'}` : t('su.wz.noChan');
        live.querySelector('b').textContent = (ctx.vehicle && ctx.vehicle.mode) || '—';
        const i = bar.querySelector('i'); i.style.display = v ? '' : 'none'; i.style.insetInlineStart = `${Math.min(100, Math.max(0, (v - 800) / 14))}%`;
        rows.forEach((x, k) => x.row.classList.toggle('on', k === s)); [...bar.querySelectorAll('span')].forEach((x, k) => x.classList.toggle('on', k === s));
      });
    }),
  });
})();
