'use strict';

// Gövde sınıfı ve türü (Mission Planner: ConfigFrameClassType + ConfigFrameType)
(() => {
  const LEGACY = [[0, 1, 0], [1, 1, 1], [2, 1, 2], [3, 1, 3], [4, 1, 4], [10, 5, 10]]; // eski FRAME parametresi → sınıf/tür çizimi
  Planner.page({
    id: 'su-frame', section: 'setup', order: 2, icon: 'grid', title: 'su.frame', desc: 'su.frameD', group: 'su.gMandatory',
    when: SuUi.only(['copter', 'vtol', 'heli', 'plane'], { params: ['FRAME_CLASS', 'FRAME', 'Q_ENABLE'] }),
    mount: SuUi.mount('su-frame', (el, ctx) => {
      const plane = ['plane', 'vtol'].includes(SuUi.kindOf(ctx));
      const pc = plane ? 'Q_FRAME_CLASS' : 'FRAME_CLASS'; const pt = plane ? 'Q_FRAME_TYPE' : 'FRAME_TYPE';
      if (plane) { const c = SuUi.fieldCard(ctx, { title: t('su.fr.quadplane'), icon: 'layers' }, ['Q_ENABLE', 'Q_TILT_ENABLE', 'Q_TAILSIT_ENABLE']); if (c) el.appendChild(c); }
      const legacy = !ctx.hasParam(pc) && ctx.hasParam('FRAME');
      if (!ctx.hasParam(pc) && !legacy) { if (!plane || !ctx.hasParam('Q_ENABLE')) el.appendChild(SuUi.missing()); else el.appendChild(Kit.note(t('su.fr.enableQ'))); return; }
      const host = h('<div></div>'); el.appendChild(host);
      ctx.svc('su').layouts().then(({ layouts }) => {
        const val = (n) => { const v = ctx.param(n); return v === undefined ? null : Math.round(v); };
        const labels = Object.fromEntries(((ctx.paramInfo(pc) || {}).values || []).map((v) => [v.value, v.label]));
        const tInfo = Object.fromEntries(((ctx.paramInfo(pt) || {}).values || []).map((v) => [v.value, v.label]));
        const find = (c, ty) => layouts.find((l) => l.class === c && l.type === ty);
        const typesOf = (c) => layouts.filter((l) => l.class === c && !(c === 5 && ![0, 10, 11].includes(l.type)) && !(c === 7 && ![0, 6].includes(l.type)));
        const classes = legacy ? [] : [...new Set([...Object.keys(labels).map(Number), ...layouts.map((l) => l.class)])].filter((c) => c > 0).sort((a, b) => a - b);
        let cls = legacy ? 1 : val(pc); let type = legacy ? val('FRAME') : val(pt);
        const cur = () => (legacy ? [null, val('FRAME')] : [val(pc), val(pt)]);
        const draw = (c, ty) => { const l = find(c, ty) || typesOf(c)[0]; return l ? SuUi.frameSvg(l.motors, { labels: false }) : `<span class="su-noframe">${icon([6, 11, 13].includes(c) ? 'gear' : 'file')}</span>`; };
        const wrap = h('<div class="su-frwrap"><div class="su-frl"></div><section class="k-card su-frp"></section></div>');
        const left = wrap.querySelector('.su-frl'); const right = wrap.querySelector('.su-frp');
        host.innerHTML = ''; host.appendChild(wrap);
        function pick(c, ty) { cls = c; const ts = typesOf(c); type = ty !== undefined ? ty : ts.some((l) => l.type === type) ? type : ts.some((l) => l.type === 1) ? 1 : ts.length ? ts[0].type : 0; paint(); }
        function paint() {
          left.innerHTML = '';
          const [cc, ct] = cur();
          if (!legacy) {
            const card = Kit.card({ title: t('su.fr.class'), icon: 'grid' }); const g = h('<div class="su-tiles"></div>');
            for (const c of classes) { const b = h(`<button type="button" class="su-tile ${c === cls ? 'on' : ''}" data-class="${c}">${draw(c, 1)}<span>${esc(labels[c] || (typesOf(c)[0] || {}).className || c)}</span>${c === cc ? `<i title="${esc(t('su.fr.current'))}">${icon('check')}</i>` : ''}</button>`); b.onclick = () => pick(c); g.appendChild(b); }
            card.body.appendChild(g); left.appendChild(card);
          }
          const ts = legacy ? LEGACY.map(([v, c, ty]) => ({ type: v, l: find(c, ty) })) : typesOf(cls).map((l) => ({ type: l.type, l }));
          if (ts.length > 1) {
            const card = Kit.card({ title: t('su.fr.type'), icon: 'rows' }); const g = h('<div class="su-tiles"></div>');
            for (const { type: ty, l } of ts) { const b = h(`<button type="button" class="su-tile ${ty === type ? 'on' : ''}" data-type="${ty}">${SuUi.frameSvg(l.motors, { labels: false })}<span>${esc(cls === 5 && ty === 0 ? 'Y6' : tInfo[ty] || l.typeName)}</span>${ty === ct && (legacy || cls === cc) ? `<i title="${esc(t('su.fr.current'))}">${icon('check')}</i>` : ''}</button>`); b.onclick = () => { type = ty; paint(); }; g.appendChild(b); }
            card.body.appendChild(g); left.appendChild(card);
          }
          const l = legacy ? (ts.find((x) => x.type === type) || {}).l : find(cls, type) || typesOf(cls)[0];
          const dirty = legacy ? type !== ct : cls !== cc || (type !== ct && ts.length > 0);
          right.innerHTML = `<div class="su-frbig">${l ? SuUi.frameSvg(l.motors) : draw(cls, 0)}</div><h2>${esc(legacy ? (l ? l.name : '') : l ? `${labels[cls] || l.className}${ts.length > 1 ? ` · ${tInfo[type] || l.typeName}` : ''}` : labels[cls] || t('pl.none'))}</h2><div class="su-legend"><span class="cw">${esc(t('su.cw'))}</span><span class="ccw">${esc(t('su.ccw'))}</span></div><p class="hint">${esc(l ? t('su.fr.numbers') : cls > 0 ? t('su.fr.nodraw') : t('su.fr.pick'))}</p>`;
          const b = Kit.btn(dirty ? t('su.fr.apply') : t('su.fr.isCurrent'), { icon: 'check', cls: 'primary', online: true }, async () => {
            const w = legacy ? [['FRAME', type]] : [[pc, cls], ...(ts.length ? [[pt, type]] : [])];
            if (SuUi.wrote(await SuUi.writeAll(ctx, w))) { paint(); await SuUi.askReboot(ctx); }
          });
          if (!dirty) { b.disabled = true; b.removeAttribute('data-online'); }
          const row = h('<div class="k-row"></div>'); row.append(b); if (['copter', 'vtol'].includes(SuUi.kindOf(ctx))) row.append(Kit.btn(t('su.motor'), { icon: 'refresh', cls: 'ghost' }, () => ctx.open('su-motor'))); right.appendChild(row);
          ctx.refresh();
        }
        paint();
        ctx.onParam([pc, pt, 'FRAME'], paint);
      });
    }),
  });
})();
