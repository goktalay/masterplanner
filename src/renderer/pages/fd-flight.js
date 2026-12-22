'use strict';

// Ana uçuş ekranı: solda HUD + sekmeler, sağda harita (yer değiştirebilir), istenirse altta canlı grafik.
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const TABS = [['quick', 'gauge'], ['actions', 'bolt'], ['preflight', 'check'], ['gauges', 'clock'], ['status', 'rows'], ['servo', 'swap'], ['aux', 'checkSquare'], ['payload', 'camera'], ['replay', 'play']];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  Planner.page({
    id: 'flight', section: 'flight', order: 1, icon: 'gauge', title: 'fd.title', full: true,
    mount(el, ctx) {
      const lay = { w: 430, h: 300, swap: false, tab: 'quick', chart: false, ch: 210 };
      try { Object.assign(lay, JSON.parse(localStorage.getItem('fd.layout') || '{}')); } catch { /* bozuk kayıt */ }
      if (!TABS.some((x) => x[0] === lay.tab)) lay.tab = 'quick';
      const save = () => localStorage.setItem('fd.layout', JSON.stringify(lay));
      const root = h(`<div class="fdl"><div class="fdl-hud"></div><div class="fdl-hs" data-s="h"></div>
        <div class="fdl-side"><nav class="fd-tabs" role="tablist">${TABS.map(([k, ic]) => `<button type="button" role="tab" data-t="${k}" title="${esc(t(`fd.tab.${k}`))}">${icon(ic)}<span>${esc(t(`fd.tab.${k}`))}</span></button>`).join('')}</nav><div class="fd-tab-body"></div></div>
        <div class="fdl-vs" data-s="w"></div><div class="fdl-map"><div class="fd-map"></div><div class="fd-panels"></div><div class="fdl-chart hidden"></div></div></div>`);
      el.appendChild(root);
      const q = (s) => root.querySelector(s);
      const apply = () => {
        lay.w = clamp(lay.w, 300, Math.max(320, root.clientWidth - 360)); lay.h = clamp(lay.h, 150, Math.max(170, root.clientHeight - 200));
        root.style.setProperty('--w', `${lay.w}px`); root.style.setProperty('--h', `${lay.h}px`); root.style.setProperty('--ch', `${lay.ch}px`); root.classList.toggle('swap', lay.swap);
      };
      apply();
      const hud = FDX.mountHud(q('.fdl-hud'), ctx, { onSwap: () => { lay.swap = !lay.swap; save(); apply(); map.resize(); } });
      const map = FDX.mountMap(q('.fd-map'), ctx);
      const ro = new ResizeObserver(() => map.resize()); ro.observe(q('.fd-map'));

      // Bölme çizgileri
      root.querySelectorAll('[data-s]').forEach((s) => {
        s.onpointerdown = (e) => {
          s.setPointerCapture(e.pointerId); const k = s.dataset.s; const rtl = getComputedStyle(root).direction === 'rtl'; const r = root.getBoundingClientRect();
          s.onpointermove = (ev) => { lay[k] = k === 'w' ? (rtl ? r.right - ev.clientX : ev.clientX - r.left) : ev.clientY - r.top; apply(); };
          s.onpointerup = () => { s.onpointermove = null; save(); map.resize(); };
        };
      });

      // Durum rozetleri: tıklayınca ilgili panel haritanın üstünde açılır
      const chips = q('.fd-panels');
      const CH = [['ekf', 'fdekf', 'fd.p.ekf', 'gauge'], ['prearm', 'fdprearm', 'fd.p.prearm', 'check'], ['prox', 'fdprox', 'fd.p.prox', 'eyeTarget'], ['link', 'fdlink', 'fd.p.link', 'signal'], ['sum', 'fdsum', 'fd.p.sum', 'clock']];
      chips.innerHTML = `${CH.map(([k, , title, ic]) => `<button type="button" class="fd-pchip" data-p="${k}" title="${esc(t(title))}">${icon(ic)}<b></b></button>`).join('')}<button type="button" class="fd-pchip" data-chart title="${esc(t('fd.p.tune'))}">${icon('chart')}</button>`;
      chips.onclick = (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.chart !== undefined) { lay.chart = !lay.chart; save(); chart(); return; }
        const c = CH.find((x) => x[0] === b.dataset.p); FDX.float(q('.fd-map'), { id: c[1], title: t(c[2]), ic: c[3], page: c[1] }, FDX.panels[c[1]]);
      };
      const paintChips = () => {
        const s = FDX.src(); const v = (k) => FD.value(k, s); const put = (k, text, lvl) => { const b = chips.querySelector(`[data-p=${k}]`); b.className = `fd-pchip ${lvl}`; const x = b.querySelector('b'); if (x.textContent !== text) x.textContent = text; };
        const on = !!(s.v && s.v.linked); const vib = Math.max(...['vibex', 'vibey', 'vibez'].map((k) => v(k) || 0)); const order = ['', 'ok', 'warn', 'bad']; const lv = [FD.ekfLevel(v('ekfstatus')), FD.vibeLevel(vib || undefined)].sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
        put('ekf', 'EKF / VIBE', on ? lv : '');
        const pre = FD.prearmState((ctx.last('SYS_STATUS') || {}).fields); put('prearm', s.v && s.v.armed ? t('pl.armed') : pre.ok ? t('fd.ready') : pre.known ? t('fd.notReady') : 'PREARM', !on ? '' : s.v.armed || pre.ok ? 'ok' : pre.known ? 'bad' : '');
        const near = FDX.watch.prox.get(Date.now()).filter((x) => x.angle !== null); const d = near.length ? Math.min(...near.map((x) => x.dist)) : null; put('prox', d === null ? '—' : Kit.dist(d).replace(/^(\d+) m$/, `${d.toFixed(1)} m`), d === null ? '' : d < 2 ? 'bad' : d < 5 ? 'warn' : 'ok');
        const lq = on ? FDX.watch.quality : undefined; put('link', lq === undefined ? '—' : `${Math.round(lq)}%`, lq === undefined ? '' : lq > 95 ? 'ok' : lq > 80 ? 'warn' : 'bad');
        const sec = Math.round(FDX.watch.stats.timeInAir); put('sum', `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`, '');
      };

      // Grafik
      let tune = null; const tc = [];
      const closeTune = () => { if (tune) tune(); tune = null; for (const f of tc.splice(0)) f(); };
      const chart = () => { const c = q('.fdl-chart'); c.classList.toggle('hidden', !lay.chart); chips.querySelector('[data-chart]').classList.toggle('on', lay.chart); closeTune(); c.innerHTML = ''; if (lay.chart) tune = FDX.panels.fdtune(c, Planner.makeCtx(tc), { compact: true, height: lay.ch - 74 }); requestAnimationFrame(() => map.resize()); };

      // Sekmeler
      let cur = null; const cc = []; const body = q('.fd-tab-body');
      const closeTab = () => { if (cur && cur.destroy) cur.destroy(); cur = null; for (const f of cc.splice(0)) f(); body.innerHTML = ''; };
      const openTab = (k) => { closeTab(); lay.tab = k; save(); root.querySelectorAll('[data-t]').forEach((b) => { const on = b.dataset.t === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); body.dataset.tab = k; body.scrollTop = 0; const c = Planner.makeCtx(cc); cur = FDX.tabs[k](body, c) || {}; };
      q('.fd-tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) openTab(b.dataset.t); };
      openTab(lay.tab); chart(); paintChips();
      ctx.interval(() => { if (cur && cur.update) cur.update(); }, 200);
      ctx.interval(paintChips, 500);

      // Görevi (çit ve toplanma noktalarıyla) bağlanınca bir kez oku; parametre indirmesi bitmeden başlatma
      let tried = null;
      ctx.interval(() => {
        const v = ctx.vehicle; if (!ctx.online || ctx.replay || !v || FDX.watch.mission || tried === v.sysid || !ctx.paramsLive) return;
        tried = v.sysid; FDX.readMission(ctx).catch(() => {});
      }, 2000);
      return { resize: () => { apply(); map.resize(); }, unmount: () => { FDX.closeFloats(); closeTab(); closeTune(); ro.disconnect(); hud.destroy(); map.destroy(); } };
    },
  });
})();
