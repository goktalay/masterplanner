'use strict';

// Planner penceresinin çerçevesi: üst çubuk (bölümler, durum, kip, kurma), sol sayfa listesi, iletiler, kayıt oynatma çubuğu
(async () => {
  const $ = (s) => document.querySelector(s);
  const S = Planner.S;
  const solo = new URLSearchParams(location.search).get('solo');
  await Planner.init();
  const ctx = Planner.makeCtx([]);
  document.title = `${S.connection.name} — Master Planner`;
  if (solo) document.body.classList.add('solo');

  $('.pl-find .search-ico').innerHTML = icon('search');
  $('#plFind').placeholder = t('pl.search');
  $('#plMsgs').innerHTML = icon('text');
  $('#plMsgs').title = t('pl.messages');
  $('#plHome').innerHTML = icon('home');
  $('#plHome').title = 'Master Planner';
  $('#plHome').onclick = () => window.api.showMain();
  const paintTheme = themeButton($('#plTheme'), () => S.settings);
  Planner.on('settings', paintTheme);

  // --- Bölümler ve sayfa listesi ---
  function paintSections() {
    const sec = Planner.current ? Planner.current.section : 'flight';
    $('#plSecs').innerHTML = Planner.SECTIONS.filter((s) => Planner.sectionPages(s).length).map((s) => `<button type="button" title="${esc(t(`sec.${s}`))}" data-s="${s}" class="${s === sec ? 'on' : ''}">${icon(Planner.SEC_ICON[s])}<span>${esc(t(`sec.${s}`))}</span></button>`).join('');
  }
  function paintNav() {
    const cur = Planner.current;
    if (!cur) return;
    const q = $('#plFind').value.trim().toLocaleLowerCase(LANG);
    const list = q ? Planner.pages.filter((p) => t(p.title).toLocaleLowerCase(LANG).includes(q) || p.id.includes(q)) : Planner.sectionPages(cur.section);
    $('#plSide').classList.toggle('hidden', !!solo || (!q && (cur.full || list.length < 2)));
    let group = null;
    $('#plNav').innerHTML = list.map((p) => {
      const g = q ? t(`sec.${p.section}`) : p.group ? t(p.group) : '';
      const head = g !== group && g ? `<div class="pl-group">${esc(g)}</div>` : '';
      group = g;
      return `${head}<button type="button" data-p="${esc(p.id)}" class="${p.id === cur.id ? 'on' : ''}">${icon(p.icon)}<span>${esc(t(p.title))}</span></button>`;
    }).join('');
  }
  $('#plSecs').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const last = localStorage.getItem(`page.${b.dataset.s}`);
    const list = Planner.sectionPages(b.dataset.s);
    $('#plFind').value = '';
    Planner.open((list.find((p) => p.id === last) || list[0]).id);
  };
  $('#plNav').onclick = (e) => { const b = e.target.closest('button'); if (b) { $('#plFind').value = ''; Planner.open(b.dataset.p); } };
  $('#plNav').oncontextmenu = (e) => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); contextMenu(e.clientX, e.clientY, [{ label: t('common.open'), icon: 'open', action: () => Planner.open(b.dataset.p) }, { label: t('pl.popout'), icon: 'expand', action: () => window.api.plannerPopout(b.dataset.p) }]); };
  $('#plFind').addEventListener('input', paintNav);
  Planner.on('page', () => { paintSections(); paintNav(); });

  // --- Durum çubuğu ---
  const fmt = (v, d = 0, u = '') => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${u}`);
  let modesKey = '';
  function paintState() {
    const s = S.state; const v = s.vehicle; const c = S.connection; const on = s.status === 'online'; const tm = (v && v.telemetry) || {};
    const kind = (v && v.vehicle && v.vehicle !== 'other' && v.vehicle) || (c.vehicle !== 'auto' ? c.vehicle : (c.local && c.local.vehicle) || 'auto');
    if ($('#plArt').dataset.k !== kind) { $('#plArt').dataset.k = kind; $('#plArt').innerHTML = vehicleArt(kind); }
    $('#plName').textContent = c.name;
    $('#plUrl').textContent = c.display;
    const st = s.replay ? 'replay' : s.status;
    document.body.dataset.link = st;
    const reason = st === 'offline' && s.error ? linkError(s.error) : '';
    $('#plStatus').className = `pl-status s-${st}`;
    $('#plStatus').innerHTML = `<i></i><b>${esc(t(`st.${st}`))}</b>${reason ? `<span>${esc(reason)}${s.retrying ? ` · ${esc(t('st.retryIn'))}` : ''}</span>` : ''}${icon(on || st === 'replay' ? 'chevronDown' : 'refresh')}`;
    $('#plStatus').title = on ? t('st.disconnect') : t('st.connect');
    $('#plChips').innerHTML = on ? [
      `<span class="chip2 ${tm.batteryPct !== null && tm.batteryPct >= 0 && tm.batteryPct < 20 ? 'bad' : ''}" title="${esc(t('tm.voltage'))}">${icon('bolt')}${fmt(tm.voltage, 1, ' V')}${tm.batteryPct !== null && tm.batteryPct >= 0 ? ` <small>${tm.batteryPct}%</small>` : ''}</span>`,
      `<span class="chip2 ${tm.gpsFix !== null && tm.gpsFix < 3 ? 'bad' : ''}" title="GPS">${icon('globe')}${fmt(tm.sats)} <small>${esc(tm.gpsFixName || '')}</small></span>`,
      `<span class="chip2" title="${esc(t('pl.linkRate'))}">${icon('signal')}${v.stats ? v.stats.msgRate : 0}<small>/s</small></span>`,
    ].join('') : '';
    const arm = $('#plArm');
    arm.classList.toggle('hidden', !on || !!s.replay);
    if (on) { arm.classList.toggle('armed', v.armed); arm.innerHTML = `${icon('power')}${esc(t(v.armed ? 'pl.disarm' : 'pl.arm'))}`; }
    const sel = $('#plMode');
    sel.classList.toggle('hidden', !on || !!s.replay);
    if (on) {
      const key = (v.modes || []).map((m) => m.name).join(',');
      if (key !== modesKey) { modesKey = key; sel.innerHTML = [...new Set([v.mode, ...(v.modes || []).map((m) => m.name)].filter(Boolean))].map((m) => `<option>${esc(m)}</option>`).join(''); }
      if (document.activeElement !== sel && sel.value !== v.mode) { if (![...sel.options].some((o) => o.value === v.mode)) sel.add(new Option(v.mode, v.mode)); sel.value = v.mode; }
    }
  }
  $('#plMode').onchange = async (e) => { const m = e.target.value; e.target.blur(); const r = await ctx.call('setMode', m); if (!r.ok) toast(t('pl.failed'), { type: 'err', sub: Planner.err(r) }); paintState(); };
  $('#plArm').onclick = () => Kit.toggleArm(ctx);
  $('#plStatus').onclick = (e) => {
    const s = S.state;
    if (s.replay) return window.api.replayStop();
    if (s.status !== 'online') return window.api.plannerConnect();
    const r = e.currentTarget.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, [
      { label: t('st.disconnect'), icon: 'x', action: () => window.api.plannerDisconnect() },
      { label: t('pl.reconnect'), icon: 'refresh', action: () => window.api.plannerConnect() },
      { label: t('pl.readParams'), icon: 'download', action: () => ctx.call('fetchParams') },
      { label: t('pl.rebootFc'), icon: 'power', danger: true, action: async () => { if (await confirmBox(t('pl.rebootFc'), esc(t('pl.rebootMsg')), { okText: t('pl.rebootFc') })) Kit.done(await ctx.call('reboot')); } },
    ]);
  };
  Planner.on('state', paintState);
  Planner.on('connection', paintState);
  let kindWas = '';
  Planner.on('state', (s) => { const k = s.vehicle ? `${s.vehicle.firmware}${s.vehicle.vehicle}` : ''; if (k !== kindWas) { kindWas = k; paintSections(); paintNav(); } });

  Planner.on('params', (p) => {
    const el = $('#plProg');
    el.classList.toggle('hidden', !p.loading || p.done);
    if (!p.total) return;
    el.querySelector('i').style.width = `${(p.received / p.total) * 100}%`;
    el.querySelector('span').textContent = t('pl.params', { n: p.received, total: p.total });
  });

  // --- Araç iletileri: önemli olanlar bildirim olarak da görünür ---
  Planner.on('text', (m) => { $('#plMsgs').classList.add('fresh'); if (m.severity <= 3) toast(m.text, { type: 'err', timeout: 7000 }); });
  $('#plMsgs').onclick = () => {
    $('#plMsgs').classList.remove('fresh');
    const body = h('<div class="msg-list"></div>');
    const line = (m) => h(`<div class="sev${m.severity}"><time>${new Date(m.t).toLocaleTimeString(LANG)}</time><span>${esc(m.text)}</span></div>`);
    if (!S.texts.length) body.appendChild(h(`<div class="empty-note">${esc(t('pl.noMessages'))}</div>`));
    for (const m of S.texts) body.appendChild(line(m));
    const off = Planner.on('text', (m) => { const end = body.scrollTop + body.clientHeight > body.scrollHeight - 30; body.appendChild(line(m)); if (end) body.scrollTop = body.scrollHeight; });
    openModal({ title: t('pl.messages'), iconName: 'text', width: 720, body, buttons: [
      { label: t('common.copy'), icon: 'copy', left: true, onClick: () => { window.api.copyText(S.texts.map((m) => `${new Date(m.t).toISOString()} ${m.text}`).join('\n')); return false; } },
      { label: t('common.close'), cls: 'primary', value: null }] }).then(off);
    body.scrollTop = body.scrollHeight;
  };

  // --- Kayıt oynatma çubuğu ---
  const rp = $('#plReplay');
  rp.innerHTML = `<button class="icon-btn" data-a="toggle"></button><span class="rp-name"></span><time data-pos></time><input type="range" min="0" max="1000" value="0"><time data-dur></time><select class="input">${[0.5, 1, 2, 5, 10, 20].map((x) => `<option value="${x}" ${x === 1 ? 'selected' : ''}>${x}×</option>`).join('')}</select><button class="btn sm" data-a="stop">${icon('x')}${esc(t('pl.stopReplay'))}</button>`;
  let dragging = false;
  const range = rp.querySelector('input');
  range.addEventListener('pointerdown', () => { dragging = true; });
  range.addEventListener('change', () => { dragging = false; if (S.replay) window.api.replayControl('seek', (range.value / 1000) * S.replay.duration); });
  rp.querySelector('select').onchange = (e) => window.api.replayControl('speed', Number(e.target.value));
  rp.querySelector('[data-a=toggle]').onclick = () => window.api.replayControl(S.replay && S.replay.playing ? 'pause' : 'play');
  rp.querySelector('[data-a=stop]').onclick = () => window.api.replayStop();
  Planner.on('replay', (r) => {
    rp.classList.toggle('hidden', !r);
    if (!r) return;
    rp.querySelector('.rp-name').textContent = r.file.split(/[\\/]/).pop();
    rp.querySelector('[data-a=toggle]').innerHTML = icon(r.playing ? 'pause' : 'play');
    rp.querySelector('[data-pos]').textContent = formatDuration(r.position);
    rp.querySelector('[data-dur]').textContent = formatDuration(r.duration);
    if (!dragging) range.value = r.duration ? (r.position / r.duration) * 1000 : 0;
  });

  // Üst menü: sığdığı kadar yazı göster
  const top = document.querySelector('.pl-top');
  let lastFit = '';
  function fitTop() {
    const key = [top.clientWidth, ...[...top.children].filter((c) => c.id !== 'plSecs' && !c.classList.contains('pl-gap')).map((c) => Math.ceil(c.scrollWidth / 12))].join();
    if (key === lastFit) return; // birkaç piksellik oynamada menü zıplamasın
    lastFit = key;
    top.classList.add('measure');
    for (const lvl of ['0', '1', '2', '3']) { top.dataset.fit = lvl; if (top.scrollWidth <= top.clientWidth) break; }
    top.classList.remove('measure');
  }
  const ro = new ResizeObserver(fitTop);
  for (const c of [top, ...top.children]) if (c.id !== 'plSecs' && !c.classList.contains('pl-gap')) ro.observe(c);

  // Klavye: Ctrl+1…8 bölüm, F5 parametreleri yeniden oku, Ctrl+K sayfa ara
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.modal-backdrop')) return;
    if (e.ctrlKey && /^[1-8]$/.test(e.key)) { const b = $('#plSecs').children[Number(e.key) - 1]; if (b) { e.preventDefault(); b.click(); } }
    if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#plSide').classList.remove('hidden'); $('#plFind').focus(); }
    if (e.key === 'F5') { e.preventDefault(); if (Planner.online()) ctx.call('fetchParams'); }
  });

  paintState();
  fitTop();
  Planner.open(solo || localStorage.getItem('page') || 'flight');
  window.plannerReady = true;
})();
