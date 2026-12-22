'use strict';

// Yazılım yükleme. Mission Planner: Initial Setup → Install Firmware (ConfigFirmwareManifest), "Load custom firmware", "All Options",
// "Force Bootloader", bootloader güncelleme ve APJ araçları.
(() => {
  async function mount(el, ctx) {
    const svc = ctx.svc('smfw');
    let st = await svc.state();
    let ports = []; let platforms = []; let platform = ''; let auto = '';
    let channel = 'stable'; let rows = []; let loading = false;
    const fail = (r) => SmUI.done(r);

    // ---- 1. Kart ----
    const board = Kit.card({ title: t('sm.fw.board'), icon: 'usb', actions: [Kit.btn(t('sm.fw.rescan'), { icon: 'refresh', cls: 'sm' }, () => scan())] });
    const lid = `sm-ports-${Date.now()}`; const pid = `sm-plat-${Date.now()}`;
    const port = SmUI.input('', `list="${lid}" spellcheck="false" placeholder="${esc(t('sm.fw.portAuto'))}"`); const portList = h(`<datalist id="${lid}"></datalist>`);
    const plat = SmUI.input('', `list="${pid}" spellcheck="false" placeholder="CubeOrange, Pixhawk6X, MatekH743…"`); const platList = h(`<datalist id="${pid}"></datalist>`);
    const found = h('<div class="sm-found"></div>');
    const bf = h('<div class="sm-form2"></div>'); bf.append(SmUI.field(t('sm.fw.port'), port), SmUI.field(t('sm.fw.platform'), plat));
    board.body.append(found, bf, portList, platList);
    plat.onchange = () => { const v = plat.value.trim(); const m = platforms.find((p) => p.platform.toLowerCase() === v.toLowerCase()); if (m && m.platform === platform) { plat.value = platform; return; } platform = m ? m.platform : ''; plat.value = platform || v; plat.classList.toggle('invalid', !!v && !m); paintRows(); };
    port.onchange = () => { const p = ports.find((x) => x.path === port.value.trim()); if (p) usePort(p); };

    function usePort(p) { if (p.platforms.length) { platform = p.platforms.includes(platform) ? platform : p.platforms[0]; auto = p.path; plat.value = platform; plat.classList.remove('invalid'); } paintFound(); paintRows(); }
    function paintFound() {
      found.innerHTML = '';
      const boards = ports.filter((p) => p.platforms.length || p.dfu);
      if (!boards.length) { found.appendChild(h(`<p class="sm-dim">${esc(t('sm.fw.noBoard'))}</p>`)); return; }
      for (const p of boards) {
        const b = h(`<button type="button" class="sm-board ${p.path === auto && !p.dfu ? 'on' : ''}">${icon('usb')}<span><b>${esc(p.dfu ? 'STM32 DFU' : p.exact ? p.platforms[0] : p.label)}</b><small>${esc([p.path, p.usb, p.bootloader ? 'bootloader' : '', !p.exact && p.platforms.length > 1 ? t('sm.fw.candidates', { n: p.platforms.length }) : ''].filter(Boolean).join(' · '))}</small></span></button>`);
        b.onclick = () => { if (p.dfu) return; auto = p.path; port.value = p.path; usePort(p); };
        if (p.dfu) b.title = t('sm.fw.dfuNote');
        found.appendChild(b);
        if (p.path === auto && !p.exact && p.platforms.length > 1) { const c = h('<div class="sm-cands"></div>'); for (const x of p.platforms.slice(0, 24)) { const k = h(`<button type="button" class="chip2 ${x === platform ? 'on' : ''}">${esc(x)}</button>`); k.onclick = () => { platform = x; plat.value = x; paintFound(); paintRows(); }; c.appendChild(k); } found.appendChild(c); }
      }
    }
    async function scan() {
      const r = await svc.ports(); if (!r.ok) { found.innerHTML = ''; found.appendChild(Kit.note(SmUI.err(r), { type: 'warn', icon: 'usb' })); return; }
      ports = r.ports;
      portList.innerHTML = ports.map((p) => `<option value="${esc(p.path)}">${esc(p.label)}</option>`).join('');
      const best = ports.find((p) => p.path === auto && p.platforms.length) || ports.find((p) => p.path === r.session && p.platforms.length) || ports.find((p) => p.exact) || ports.find((p) => p.platforms.length);
      if (best && !platform) usePort(best); else paintFound();
    }

    // ---- 2. Yazılım ----
    const list = Kit.card({ title: t('sm.fw.choose'), icon: 'download' });
    const chan = SmUI.seg([{ v: 'stable', label: t('sm.ch.stable') }, { v: 'beta', label: t('sm.ch.beta') }, { v: 'dev', label: t('sm.ch.dev') }], channel, (v) => { channel = v; paintRows(); });
    const dl = SmUI.bar(); const status = h('<p class="sm-dim"></p>'); const tiles = h('<div class="sm-tiles"></div>');
    const acts = h('<div class="k-row sm-foot"></div>');
    const allBtn = Kit.btn(t('sm.fw.all'), { icon: 'rows' }, () => allDialog()); allBtn.disabled = true;
    acts.append(allBtn, Kit.btn(t('sm.fw.custom'), { icon: 'folder' }, async () => { const r = await svc.pickFile(); fail(r); }), Kit.btn(t('sm.fw.refresh'), { icon: 'refresh' }, () => load(true)));
    list.querySelector('.k-acts').appendChild(chan); list.body.append(status, dl, tiles, acts);

    async function load(force = false) {
      if (loading) return; loading = true; status.textContent = t('sm.fw.loading');
      const r = await svc.load({ force }); loading = false;
      if (!r.ok) { status.innerHTML = ''; status.appendChild(Kit.note(`${t('sm.fw.listFailed')} ${SmUI.err(r)}`, { type: 'warn', icon: 'cloudOff' })); return; }
      platforms = r.platforms; allBtn.disabled = false;
      platList.innerHTML = platforms.map((p) => `<option value="${esc(p.platform)}">${esc([p.brand, `#${p.boardId}`].filter(Boolean).join(' '))}</option>`).join('');
      status.textContent = t('sm.fw.listInfo', { n: platforms.length, date: formatDate(r.date) }) + (r.stale ? ` · ${t('sm.fw.stale')}` : '');
      await scan(); paintRows();
    }
    async function paintRows() {
      tiles.innerHTML = '';
      if (!platform) { if (platforms.length) tiles.appendChild(h(`<p class="sm-dim">${esc(t('sm.fw.needPlatform'))}</p>`)); return; }
      const want = `${platform}|${channel}`;
      const r = await svc.latest({ platform, channel });
      if (want !== `${platform}|${channel}`) return;
      rows = r.rows || []; tiles.innerHTML = '';
      if (!rows.length) tiles.appendChild(h(`<p class="sm-dim">${esc(t('sm.fw.noneHere'))}</p>`));
      for (const x of rows) {
        const b = h(`<div class="sm-tile"><button type="button" class="sm-pick">${vehicleArt(SmUI.vehArt[x.t])}<b>${esc(SmUI.typeName(x.t))}</b><span>${esc(x.v)}</span></button><button type="button" class="sm-notes">${esc(t('sm.fw.notes'))}</button></div>`);
        b.dataset.u = x.u;
        const pick = b.querySelector('.sm-pick'); pick.onclick = () => Kit.run(pick, () => choose(x));
        const nb = b.querySelector('.sm-notes'); nb.onclick = () => Kit.run(nb, () => notes(x.t));
        tiles.appendChild(b);
      }
      mark();
    }
    const mark = () => tiles.querySelectorAll('.sm-tile').forEach((b) => b.classList.toggle('on', !!(st.picked && st.pickedUrl === b.dataset.u)));
    async function choose(x) { const r = await svc.pick({ u: x.u }); if (!fail(r)) return false; st.pickedUrl = x.u; mark(); side.scrollIntoView({ block: 'nearest' }); return true; }
    async function notes(type) {
      const r = await svc.notes(type); if (!fail(r)) return;
      openModal({ title: `${SmUI.typeName(type)} · ${t('sm.fw.notes')}`, iconName: 'text', width: 860, body: `<pre class="sm-notesbox">${esc(r.text)}</pre>`, buttons: [{ label: t('common.close'), value: null }] });
    }
    function allDialog() {
      const q = { platform, type: '', channel: '', format: '', text: '' };
      const box = h('<div class="sm-all"><div class="sm-form4"></div><div class="sm-allinfo sm-dim"></div></div>'); const top = box.firstElementChild;
      const sel = {}; const names = { platform: t('sm.fw.platform'), type: t('sm.fw.vehicle'), channel: t('sm.channel'), format: t('sm.fw.format') };
      const text = SmUI.input('', `type="search" spellcheck="false" placeholder="${esc(t('sm.fw.search'))}"`);
      for (const k of Object.keys(names)) { sel[k] = SmUI.select([]); sel[k].onchange = () => { q[k] = sel[k].value; run(); }; top.appendChild(SmUI.field(names[k], sel[k])); }
      let timer = null; text.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { q.text = text.value; run(); }, 200); };
      let modal = null;
      const table = Kit.table({ cols: [{ title: names.platform, key: 'p' }, { title: names.type, get: (r) => SmUI.typeName(r.t) }, { title: names.channel, key: 'c' }, { title: t('sm.fw.version'), key: 'v' }, { title: names.format, key: 'f' }, { title: 'Git', html: true, get: (r) => `<code>${esc(r.g)}</code>` },
        { title: '', get: (r) => Kit.btn(t('sm.fw.select'), { icon: 'check', cls: 'sm' }, async () => { if (await choose(r)) modal.querySelector('[data-sm-close]').click(); }) }], rows: [], empty: t('sm.fw.noneHere') });
      box.append(text, table); box.insertBefore(text, box.children[1]);
      async function run() {
        const r = await svc.query(q); if (!r.ok) return;
        for (const k of Object.keys(names)) sel[k].fill([{ v: '', label: t('sm.fw.any') }, ...r.options[k].map((v) => ({ v, label: k === 'type' ? SmUI.typeName(v) : v }))], q[k]);
        table.setRows(r.rows); box.querySelector('.sm-allinfo').textContent = r.total > r.rows.length ? t('sm.fw.shown', { n: r.rows.length, total: r.total }) : t('sm.fw.count', { n: r.total });
      }
      openModal({ title: t('sm.fw.all'), iconName: 'rows', width: 1080, body: '<div data-sm-body></div>', buttons: [{ label: t('common.close'), value: null }], onMount: (m) => { modal = m; m.querySelector('[data-sm-body]').appendChild(box); const c = [...m.querySelectorAll('button')].find((b) => b.textContent.trim() === t('common.close')); c.dataset.smClose = '1'; run(); } });
    }

    // ---- 3. Yükle ----
    const side = Kit.card({ title: t('sm.fw.upload'), icon: 'upload', cls: 'sm-up' });
    const STEPS = { erase: 'sm.fw.s.erase', 'extf-erase': 'sm.fw.s.extfErase', 'extf-program': 'sm.fw.s.extfProgram', 'extf-verify': 'sm.fw.s.extfVerify', program: 'sm.fw.s.program', verify: 'sm.fw.s.verify' };
    const prog = SmUI.bar(); const info = h('<div></div>'); const msg = h('<div></div>'); const foot = h('<div class="k-row sm-foot"></div>');
    const log = SmUI.consoleBox(t('sm.noOutput')); log.classList.add('small');
    side.body.append(info, msg, prog, foot, log);
    const up = Kit.btn(t('sm.fw.upload'), { icon: 'upload', cls: 'primary' }, async () => {
      const p = st.picked; if (!p) return;
      const cur = ports.find((x) => x.path === (port.value.trim() || auto));
      const lines = [`<b>${esc(p.name)}</b>${p.version ? ` · ${esc(p.version)}` : ''}${p.platform ? ` · ${esc(p.platform)}` : ''}`, esc(t('sm.fw.confirm'))];
      if (cur && cur.exact && p.platform && !cur.platforms.includes(p.platform)) lines.push(`<span class="sm-warn">${esc(t('sm.fw.mismatchHint', { board: cur.platforms[0], fw: p.platform }))}</span>`);
      if (!(await confirmBox(t('sm.fw.upload'), lines.join('<br><br>'), { okText: t('sm.fw.upload'), danger: true }))) return;
      log.clear();
      const r = await svc.upload({ port: port.value.trim() });
      if (r.ok) toast(t('sm.fw.done'), { type: 'ok' }); else if ((await svc.state()).phase !== 'failed') fail(r);
      scan();
    });
    const cancel = Kit.btn(t('common.cancel'), { icon: 'x' }, async () => fail(await svc.cancel()));
    const yes = Kit.btn(t('sm.fw.again'), { icon: 'upload' }, () => svc.answer(true)); const no = Kit.btn(t('common.giveUp'), { icon: 'x', cls: 'primary' }, () => svc.answer(false));
    foot.append(up, yes, no, cancel);
    function paint() {
      const p = st.picked; info.innerHTML = ''; msg.innerHTML = '';
      if (!p) info.appendChild(h(`<p class="sm-dim">${esc(t('sm.fw.pickFirst'))}</p>`));
      else {
        const kv = [[t('sm.fw.file'), p.name], [t('sm.fw.version'), [p.version, p.channel, p.git].filter(Boolean).join(' · ') || '—'], [t('sm.fw.platform'), [p.platform, p.boardId !== null ? `board_id ${p.boardId}` : 'ATmega2560'].filter(Boolean).join(' · ')], [t('sm.fw.size'), formatSize(p.size) + (p.extf ? ` + ${formatSize(p.extf)}` : '')]];
        if (st.board) kv.push([t('sm.fw.found'), `${st.board.platform || ''} board_id ${st.board.boardId} · r${st.board.blRev} · ${formatSize(st.board.flashSize)}`.trim()]);
        info.appendChild(h(`<dl class="sm-kv">${kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`));
      }
      const ph = st.phase;
      if (ph === 'wait') msg.appendChild(Kit.note(t(p && p.kind === 'hex' ? 'sm.fw.waitAvr' : 'sm.fw.wait'), { type: 'warn', icon: 'usb' }));
      if (ph === 'reboot') msg.appendChild(Kit.note(t('sm.fw.rebooting'), { icon: 'refresh' }));
      if (ph === 'ask') msg.appendChild(Kit.note(t('sm.fw.same'), { type: 'warn', icon: 'info' }));
      if (ph === 'write') msg.appendChild(Kit.note(t('sm.fw.dontUnplug'), { type: 'err', icon: 'alert' }));
      if (ph === 'done') msg.appendChild(Kit.note(t('sm.fw.doneNote'), { type: 'ok', icon: 'check' }));
      if (ph === 'failed') msg.appendChild(Kit.note(`${SmUI.err(st.error)}${st.error && st.error.wrote ? ` ${t('sm.fw.retryHint')}` : ''}`, { type: 'err', icon: 'alert' }));
      if (st.busy && ph === 'write' && st.step) prog.set(st.step === 'erase' && !st.pct ? -1 : st.pct, `${t(STEPS[st.step] || 'sm.fw.s.program')} · ${new Intl.NumberFormat(LANG, { style: 'percent' }).format(st.pct / 100)}`); else if (st.busy && ph !== 'ask') prog.set(-1, ''); else prog.set(null);
      up.classList.toggle('hidden', !!st.busy); up.dataset.off = p ? '' : '1'; if (!up.classList.contains('busy')) up.disabled = !p;
      yes.classList.toggle('hidden', ph !== 'ask'); no.classList.toggle('hidden', ph !== 'ask'); cancel.classList.toggle('hidden', !st.busy || st.writing || ph === 'ask');
      mark();
    }

    // ---- Kart işlemleri ----
    const tools = Kit.card({ title: t('sm.fw.tools'), icon: 'gear' });
    const row = (title, desc, btn) => { const r = h(`<div class="sm-tool"><div><b>${esc(title)}</b><small>${esc(desc)}</small></div></div>`); r.appendChild(btn); tools.body.appendChild(r); };
    row(t('sm.fw.bl'), t('sm.fw.blNote'), Kit.btn(t('sm.fw.blBtn'), { icon: 'power', online: true }, async () => { if (await confirmBox(t('sm.fw.bl'), esc(t('pl.rebootMsg')), { okText: t('sm.fw.blBtn') })) SmUI.done(await svc.bootloader(), t('sm.fw.sent')); }));
    row(t('sm.fw.blUp'), t('sm.fw.blUpNote'), Kit.btn(t('sm.fw.blUpBtn'), { icon: 'bolt', cls: 'danger', online: true }, async () => {
      if (!(await confirmBox(t('sm.fw.blUp'), esc(t('sm.fw.blUp1')), { okText: t('sm.fw.blUpBtn'), danger: true }))) return;
      if (!(await confirmBox(t('sm.fw.blUp'), esc(t('sm.fw.blUp2')), { okText: t('sm.fw.blUpBtn'), danger: true }))) return;
      SmUI.done(await ctx.command(42650, [0, 0, 0, 0, 290876, 0, 0], { retries: 0, timeoutMs: 60000, progressTimeoutMs: 300000 }), t('sm.fw.blUpDone'));
    }));
    row(t('sm.fw.dfu'), t('sm.fw.dfuNote'), Kit.btn(t('sm.fw.dfuBtn'), { icon: 'usb', online: true }, async () => { if (await confirmBox(t('sm.fw.dfu'), esc(`${t('pl.rebootMsg')} ${t('sm.fw.dfuNote')}`), { okText: t('sm.fw.dfuBtn') })) SmUI.done(await svc.dfu(), t('sm.fw.sent')); }));
    row(t('sm.fw.embed'), t('sm.fw.embedNote'), Kit.btn(t('sm.fw.embedBtn'), { icon: 'file' }, async () => { const r = await svc.embed(); SmUI.done(r, r.file ? t('common.savedFile') : ''); }));

    const cols = h('<div class="sm-fwcols"></div>'); const a = h('<div></div>'); const b = h('<div></div>'); a.append(board, list, tools); b.append(side); cols.append(a, b);
    el.append(cols);
    Kit.needOnline(ctx, tools, { banner: false });
    ctx.onSvc('smfw', 'state', (x) => { const u = st.pickedUrl; const before = st.picked && st.picked.name; st = x; st.pickedUrl = x.picked && x.picked.name === before ? u : null; paint(); });
    ctx.onSvc('smfw', 'log', (l) => log.add([{ text: l, cls: l.startsWith('✕') ? 'err' : '' }]));
    ctx.onSvc('smfw', 'download', (p) => { if (!p) dl.set(null); else dl.set(p.total ? (p.received / p.total) * 100 : -1, `${formatSize(p.received)}${p.total ? ` / ${formatSize(p.total)}` : ''}`); });
    paint(); await scan(); load();
  }
  Planner.page({ id: 'smfw', section: 'setup', order: 1, icon: 'download', title: 'sm.fw.title', desc: 'sm.fw.desc', mount });
})();
