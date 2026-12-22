'use strict';

// Uçuş ekranının yan sekmeleri. Her biri FDX.tabs[ad](el, ctx) → { update?(), destroy?() }; update 5 Hz çağrılır.
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const fin = Number.isFinite;
  const isCopter = (v) => !!v && (v.vehicle === 'copter' || v.vehicle === 'heli');
  const sub = (key) => h(`<div class="fd-sub">${esc(t(key))}</div>`);
  const row = (...els) => { const r = h('<div class="k-row fd-row"></div>'); for (const e of els) if (e) r.appendChild(e); return r; };
  const numIn = (value, unit = '', attr = '') => h(`<span class="unit-wrap fd-num"><input class="input" type="number" step="any" value="${value}" ${attr} data-online><span>${esc(unit)}</span></span>`);
  const seg = (list, cur, onPick) => { const el = h(`<div class="seg fd-seg">${list.map(([k, l]) => `<button type="button" data-v="${esc(k)}" class="${k === cur ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`); el.set = (k) => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === k)); el.onclick = (e) => { const b = e.target.closest('button'); if (b && !b.disabled) { el.set(b.dataset.v); onPick(b.dataset.v); } }; return el; };
  FDX.ui = { sub, row, numIn, seg };

  // Kamerayı şimdi tetikle: DO_DIGICAM_CONTROL; reddedilirse eski DIGICAM_CONTROL iletisi (setDigicamControl)
  FDX.trigger = async (ctx) => { const r = await ctx.command('DO_DIGICAM_CONTROL', [0, 0, 0, 0, 1]); if (r.ok) return r; return ctx.send('DIGICAM_CONTROL', { session: 0, zoom_pos: 0, zoom_step: 0, focus_lock: 0, shot: 1, command_id: 0, extra_param: 0, extra_value: 0 }); };
  // Gimbal'in şu anki bakışı { pitch, yaw (kuzeye göre), yawBody, roll } | null
  FDX.gimbalNow = () => {
    const y = (Planner.S.state.vehicle && Planner.S.state.vehicle.telemetry && Planner.S.state.vehicle.telemetry.heading) || 0; const now = Date.now();
    const g = Planner.S.last.get('GIMBAL_DEVICE_ATTITUDE_STATUS'); if (g && now - g.t < 5000) return FD.gimbalAngles(g.fields, y);
    const m = Planner.S.last.get('MOUNT_STATUS'); if (m && now - m.t < 5000) return { pitch: m.fields.pointing_a / 100, roll: m.fields.pointing_b / 100, yawBody: m.fields.pointing_c / 100, yaw: (((m.fields.pointing_c / 100 + y) % 360) + 360) % 360 };
    return null;
  };

  const tabs = (FDX.tabs = {});

  // ================= Hızlı =================
  const TILES = [['alt', '#22d3ee'], ['groundspeed', '#f59e0b'], ['wp_dist', '#a78bfa'], ['yaw', '#34d399'], ['verticalspeed', '#f472b6'], ['DistToHome', '#60a5fa']];
  tabs.quick = (el, ctx) => {
    const cfg = { cols: 2, items: TILES.map(([f, color]) => ({ f, color })) };
    const box = h('<div class="fd-tiles"></div>'); el.appendChild(box);
    const save = () => ctx.save('fd.quick', cfg);
    const draw = () => {
      box.style.setProperty('--n', cfg.cols);
      box.innerHTML = cfg.items.map((it, i) => `<button type="button" class="fd-tile" data-i="${i}" style="--c:${esc(it.color || 'var(--text)')}" title="${esc(it.f)}"><label>${esc(FDX.label(it.f))}<small></small></label><b>—</b></button>`).join('');
      update();
    };
    function update() {
      const s = FDX.src(); const u = FDX.units();
      cfg.items.forEach((it, i) => {
        const b = box.children[i]; if (!b) return;
        const x = FD.show(it.f, s, u); b.querySelector('b').textContent = x.text; b.querySelector('small').textContent = x.unit;
        const r = (it.rules || []).find((q) => FD.check({ field: it.f, ...q }, s)); const c = (r && r.color) || FDX.watch.colors.get(it.f);
        b.classList.toggle('hot', !!c); b.style.setProperty('--hot', c ? FDX.color(c) : '');
      });
    }
    async function edit(i) {
      const src = cfg.items[i]; const it = JSON.parse(JSON.stringify(src)); it.rules = it.rules || [];
      const r = await openModal({
        title: t('fd.tile'), iconName: 'edit', width: 560,
        body: `<div class="op-form"><div class="field"><label>${esc(t('fd.field'))}</label><button type="button" class="btn" data-f></button></div><div class="field"><label>${esc(t('fd.color'))}</label><input class="input fd-color" type="color" data-c value="${/^#[0-9a-f]{6}$/i.test(it.color || '') ? it.color : '#22d3ee'}"></div>
          <div class="fd-sub">${esc(t('fd.tileRules'))}</div><div data-r></div></div>`,
        buttons: [{ label: t('common.delete'), left: true, cls: 'danger', value: 'del' }, { label: t('common.cancel'), value: null }, { label: t('common.save'), cls: 'primary', value: 'ok' }],
        onMount: (m) => {
          const f = m.querySelector('[data-f]'); const rb = m.querySelector('[data-r]');
          m.querySelector('[data-c]').onchange = (e) => { it.color = e.target.value; };
          const rules = () => {
            f.textContent = FDX.label(it.f); rb.innerHTML = ''; const c = FDX.kOf(it.f);
            it.rules.forEach((q, n) => {
              const x = h(`<div class="fd-cond">${FDX.opSelect(q.op)}<span class="unit-wrap"><input class="input" type="number" step="any" value="${Number((q.value * c.k).toFixed(4))}"><span>${esc(c.unit)}</span></span><select class="input" data-col>${['ok', 'warn', 'bad'].map((k) => `<option value="${k}" ${k === q.color ? 'selected' : ''}>${esc(t(`fd.level.${k}`))}</option>`).join('')}</select><button type="button" class="icon-btn">${icon('x')}</button></div>`);
              x.querySelector('[data-op]').onchange = (e) => { q.op = e.target.value; }; x.querySelector('input').onchange = (e) => { q.value = Number(e.target.value) / c.k; }; x.querySelector('[data-col]').onchange = (e) => { q.color = e.target.value; };
              x.querySelector('.icon-btn').onclick = () => { it.rules.splice(n, 1); rules(); };
              rb.appendChild(x);
            });
            rb.appendChild(Kit.btn(t('fd.addRule'), { icon: 'plus', cls: 'sm' }, () => { it.rules.push({ op: 'GT', value: 0, color: 'bad' }); rules(); }));
          };
          f.onclick = async () => { const x = await FDX.pickField(t('fd.pickField'), it.f); if (x) { it.f = x; rules(); } };
          rules();
        },
      });
      if (r === 'del') cfg.items.splice(i, 1); else if (r === 'ok') cfg.items[i] = it; else return;
      save(); draw();
    }
    box.ondblclick = async (e) => { const b = e.target.closest('[data-i]'); if (!b) return; const i = Number(b.dataset.i); const f = await FDX.pickField(t('fd.pickField'), cfg.items[i].f); if (f) { cfg.items[i].f = f; save(); draw(); } };
    box.oncontextmenu = (e) => {
      e.preventDefault(); const b = e.target.closest('[data-i]'); const i = b ? Number(b.dataset.i) : -1;
      contextMenu(e.clientX, e.clientY, [...(b ? [{ label: t('fd.tile'), icon: 'edit', action: () => edit(i) }, { label: t('fd.moveBack'), icon: 'up', disabled: i < 1, action: () => { cfg.items.splice(i - 1, 0, cfg.items.splice(i, 1)[0]); save(); draw(); } }, { label: t('common.delete'), icon: 'trash', danger: true, action: () => { cfg.items.splice(i, 1); save(); draw(); } }, '-'] : []), { label: t('fd.tileAdd'), icon: 'plus', action: addTile }]);
    };
    async function addTile() { const f = await FDX.pickField(t('fd.pickField')); if (f) { cfg.items.push({ f, color: Kit.PALETTE[cfg.items.length % Kit.PALETTE.length] }); save(); draw(); } }
    const foot = row(Kit.btn(t('fd.tileAdd'), { icon: 'plus', cls: 'sm' }, addTile), h(`<label class="fd-inline">${esc(t('fd.cols'))}<select class="input">${[1, 2, 3, 4, 5, 6].map((n) => `<option>${n}</option>`).join('')}</select></label>`), Kit.btn(t('fd.reset'), { cls: 'sm ghost' }, async () => { if (await confirmBox(t('fd.reset'), esc(t('fd.resetMsg')), { okText: t('fd.reset') })) { cfg.cols = 2; cfg.items = TILES.map(([f, color]) => ({ f, color })); foot.querySelector('select').value = 2; save(); draw(); } }));
    foot.querySelector('select').onchange = (e) => { cfg.cols = Number(e.target.value); save(); draw(); };
    el.appendChild(foot); foot.querySelector('select').value = cfg.cols; draw();
    ctx.load('fd.quick').then((d) => { if (d && Array.isArray(d.items)) { cfg.items = d.items.filter((x) => x && typeof x.f === 'string'); cfg.cols = Math.min(6, Math.max(1, Number(d.cols) || 2)); foot.querySelector('select').value = cfg.cols; draw(); } });
    return { update };
  };

  // ================= Eylemler =================
  FDX.changeAlt = async (ctx, a) => {
    const v = ctx.vehicle;
    if (!v || v.firmware !== 'ardupilot' || !['plane', 'vtol'].includes(v.vehicle)) return ctx.call('setAltitude', a);
    // Uçak: MISSION_ITEM current=3 yalnız irtifayı değiştirir (setNewWPAlt); setAltitude hedefi bulunulan yere taşırdı
    const ack = new Promise((res) => { const off = ctx.onMessage('MISSION_ACK', (m) => { off(); res(m.fields.type === 0 ? { ok: true } : { ok: false, error: 'denied', detail: String(m.fields.type) }); }, { every: true }); setTimeout(() => { off(); res({ ok: false, error: 'timeout' }); }, 3000); });
    const r = await ctx.send('MISSION_ITEM_INT', { seq: 0, frame: 3, command: 16, current: 3, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, x: 0, y: 0, z: a, mission_type: 0 });
    return r && r.ok === false ? r : ack;
  };
  FDX.runAction = async (ctx, a) => {
    if (a.id === 'trigger') return FDX.trigger(ctx);
    if (a.id === 'systime') return ctx.send('SYSTEM_TIME', { time_unix_usec: Date.now() * 1000, time_boot_ms: 0 });
    if (a.id === 'safety') return ctx.send('SET_MODE', FD.safetyFields((ctx.last('SYS_STATUS') || {}).fields));
    return ctx.command(a.cmd, FD.actionParams(a, ctx.vehicle), { ...(a.int ? { int: { frame: 0 } } : {}), ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}), ...(a.retries !== undefined ? { retries: a.retries } : {}) });
  };
  FDX.readMission = async (ctx) => { const r = await ctx.call('downloadMission'); if (r && r.ok) FDX.watch.mission = { at: Date.now(), mission: r.mission }; return r; };
  // Görevi verilen öğeden sürdür (BUT_resumemis_Click). step(metin) ilerlemeyi bildirir.
  FDX.resume = async (ctx, n, step) => {
    const wait = async (test, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (test()) return true; if (!ctx.online) return false; await new Promise((r) => setTimeout(r, 250)); } return test(); };
    step(t('fd.res.read')); let r = await FDX.readMission(ctx); if (!r.ok) return r;
    const doc = r.mission; if (!doc.items.length) return { ok: false, error: 'invalid', detail: t('fd.noMission') };
    const out = FD.resumeMission(doc, n, MISSION);
    step(t('fd.res.write')); r = await ctx.call('uploadMission', out.doc); if (r && r.ok === false) return r;
    r = await ctx.call('setMissionCurrent', 0); if (r && r.ok === false) return r;
    if (isCopter(ctx.vehicle) && !(ctx.vehicle.armed && ctx.tm.altRel >= out.alt - 2)) {
      step(t('fd.res.climb', { alt: Kit.alt(out.alt) })); r = await ctx.call('takeoff', Math.max(2, out.alt)); if (r && r.ok === false) return r;
      if (!(await wait(() => ctx.tm.altRel >= out.alt - 2, 40000 + out.alt * 1000))) return { ok: false, error: 'timeout' };
    }
    step(t('fd.res.auto')); r = await ctx.call('setMode', 'Auto'); if (r && r.ok === false) return r;
    FDX.readMission(ctx); return { ok: true };
  };

  tabs.actions = (el, ctx) => {
    const u = () => FDX.units();
    // hızlı kipler
    const quick = h('<div class="fd-btns"></div>'); const modes = h('<select class="input" data-online></select>');
    const QUICK = ['Auto', 'Loiter', 'RTL', 'Guided', 'Land', 'QLoiter', 'QLand', 'Hold', 'Manual', 'Stabilize'];
    let modeKey = '';
    const drawModes = () => {
      const v = ctx.vehicle; const l = (v && v.modes) || []; const key = `${l.length}|${l[0] && l[0].name}`; if (key === modeKey) return; modeKey = key;
      modes.innerHTML = l.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('') || `<option value="">${esc(t('pl.mode'))}</option>`;
      quick.innerHTML = ''; const norm = (s) => String(s).toLowerCase();
      for (const q of QUICK) { const m = l.find((x) => norm(x.name) === norm(q)); if (m) quick.appendChild(Kit.btn(m.name, { cls: 'sm', online: true }, () => setMode(m.name))); }
      refresh();
    };
    const setMode = async (m) => { const r = await ctx.call('setMode', m); if (r && r.ok === false) Kit.done(r); };
    let wantMode = false; modes.onchange = () => { wantMode = true; };
    el.append(sub('fd.a.mode'), quick, row(modes, Kit.btn(t('fd.setMode'), { online: true }, async () => { await setMode(modes.value); wantMode = false; }), Kit.btn(t('pl.arm'), { online: true, icon: 'power', cls: 'fd-arm' }, () => Kit.toggleArm(ctx))));

    // görev
    const wp = h('<select class="input" data-online></select>'); let wpKey = '';
    const info = h('<span class="fd-dim"></span>');
    el.append(sub('fd.a.mission'), row(wp, Kit.btn(t('fd.setWp'), { online: true }, async () => { const i = Number(wp.value); if (fin(i) && wp.value !== '') Kit.done(await ctx.call('setMissionCurrent', i)); }), info),
      h('<div class="fd-btns"></div>'));
    const mb = el.lastChild;
    mb.append(
      Kit.btn(t('fd.restart'), { cls: 'sm', icon: 'undo', online: true }, async () => Kit.done(await ctx.call('setMissionCurrent', 0))),
      Kit.btn(t('fd.resume'), { cls: 'sm', icon: 'play', online: true }, async (b) => {
        const cur = ctx.vehicle.mission.current; const n = await FDX.askNumber(t('fd.resume'), t('fd.resumeAt'), Math.max(1, (cur >= 0 ? cur : 0) + 1), { min: 1 }); if (n === null) return;
        if (!(await confirmBox(t('fd.resume'), esc(t('fd.resumeMsg')), { okText: t('fd.resume') }))) return;
        const s = b.querySelector('span'); const old = s.textContent; try { Kit.done(await FDX.resume(ctx, Math.round(n), (x) => { s.textContent = x; })); } finally { s.textContent = old; }
      }),
      Kit.btn(t('fd.act.missionstart'), { cls: 'sm', icon: 'takeoff', online: true }, () => FDX.ask(t('fd.act.missionstart'), t('fd.startMsg'), () => ctx.call('startMission'))),
      Kit.btn(t('fd.pause'), { cls: 'sm', icon: 'pause', online: true }, async () => Kit.done(await ctx.call('pauseMission'))), Kit.btn(t('fd.continue'), { cls: 'sm', icon: 'play', online: true }, async () => Kit.done(await ctx.call('resumeMission'))),
      Kit.btn(t('fd.jumpTag'), { cls: 'sm', icon: 'link', online: true }, async () => { const n = await FDX.askNumber(t('fd.jumpTag'), t('fd.tag'), 1, { min: 0, max: 65535 }); if (n !== null) Kit.done(await ctx.command('DO_JUMP_TAG', [Math.round(n)])); }),
      Kit.btn(t('fd.readMission'), { cls: 'sm', icon: 'download', online: true }, async () => Kit.done(await FDX.readMission(ctx))),
      Kit.btn(t('fd.abortLand'), { cls: 'sm danger', icon: 'takeoff', online: true }, async () => Kit.done(await ctx.command('DO_GO_AROUND', []))));

    // değer değiştirme
    const val = (title, unitOf, get, fn) => { const x = unitOf(); const i = numIn('', x.unit); const v0 = get(); if (fin(v0)) i.querySelector('input').value = Number((v0 * x.k).toFixed(1)); const b = Kit.btn(t('fd.set'), { online: true }, async () => { const n = i.querySelector('input').value; if (n === '' || !fin(Number(n))) { i.querySelector('input').classList.add('invalid'); return; } i.querySelector('input').classList.remove('invalid'); const r = await fn(Number(n) / unitOf().k); if (r !== undefined) Kit.done(r); }); const w = h(`<div class="fd-set"><label>${esc(title)}</label></div>`); w.append(i, b); w.input = i.querySelector('input'); return w; };
    const vals = h('<div class="fd-sets"></div>');
    vals.append(
      val(t('fd.chSpeed'), () => u().speed, () => ctx.param('WPNAV_SPEED') / 100 || ctx.param('AIRSPEED_CRUISE') || ctx.param('CRUISE_SPEED'), (v) => ctx.command('DO_CHANGE_SPEED', [isCopter(ctx.vehicle) || (ctx.vehicle || {}).vehicle === 'rover' ? 1 : 0, v, -1])),
      val(t('fd.chAlt'), () => u().alt, () => Math.round(ctx.tm.altRel || 0) || undefined, (v) => FDX.changeAlt(ctx, v)));
    const RAD = ['WP_LOITER_RAD', 'LOITER_RAD']; const radName = () => RAD.find((n) => ctx.hasParam(n));
    const rad = val(t('fd.chRad'), () => u().dist, () => ctx.param(radName()), (v) => ctx.setParam(radName(), v)); vals.append(rad);
    const radShow = () => { const n = radName(); rad.classList.toggle('hidden', !n); if (n && document.activeElement !== rad.input) rad.input.value = Number((ctx.param(n) * u().dist.k).toFixed(1)); }; ctx.on('paramlist', radShow); ctx.onParam(RAD, radShow); radShow();
    el.append(sub('fd.a.values'), vals);
    // irtifa sıfırla: MP'nin "Set Home Alt"ı yalnız gösterimi kaydırır; burada bulunulan yer ev yapılır (irtifa 0 olur)
    el.append(row(Kit.btn(t('fd.homeHere'), { cls: 'sm', icon: 'home', online: true }, () => FDX.ask(t('fd.homeHere'), t('fd.setHomeMsg'), () => ctx.command('DO_SET_HOME', [1]), {}))));

    // komut listesi
    const act = h(`<select class="input" data-online>${FD.ACTIONS.map((a) => `<option value="${a.id}">${esc(t(`fd.act.${a.id}`))}</option>`).join('')}</select>`);
    el.append(sub('fd.a.commands'), row(act, Kit.btn(t('fd.doAction'), { online: true, icon: 'bolt' }, async () => { const a = FD.ACTIONS.find((x) => x.id === act.value); const name = t(`fd.act.${a.id}`); await FDX.ask(name, t(a.danger ? 'fd.dangerMsg' : 'fd.actMsg', { name }), () => FDX.runAction(ctx, a), { danger: !!a.danger, okText: t('fd.doAction') }); })));
    // ileti
    const msg = h(`<input class="input" maxlength="50" placeholder="${esc(t('fd.msgPh'))}" data-online>`);
    const sendMsg = async () => { const s = msg.value.trim(); if (!s) return; const r = await ctx.send('STATUSTEXT', { severity: 5, text: s, id: 0, chunk_seq: 0 }); if (Kit.done(r, t('fd.sent'))) msg.value = ''; };
    msg.onkeydown = (e) => { if (e.key === 'Enter') sendMsg(); };
    el.append(sub('fd.a.message'), row(msg, Kit.btn(t('fd.send'), { online: true, icon: 'arrowRight' }, sendMsg)));
    // paneller
    const panels = h('<div class="fd-btns"></div>');
    for (const [id, title, ic] of FDX.PANELS) panels.appendChild(Kit.btn(t(title), { cls: 'sm', icon: ic }, () => ctx.open(id)));
    el.append(sub('fd.a.panels'), panels);

    const refresh = Kit.needOnline(ctx, el, { banner: false });
    const update = () => {
      drawModes(); const v = ctx.vehicle; if (!v) return;
      if (!wantMode && document.activeElement !== modes && v.mode) modes.value = v.mode;
      const a = el.querySelector('.fd-arm span'); const lab = t(v.armed ? 'pl.disarm' : 'pl.arm'); if (a.textContent !== lab) { a.textContent = lab; el.querySelector('.fd-arm').classList.toggle('danger', v.armed); }
      const m = v.mission; const items = (m.path || []).filter((p) => p.index >= 0); const n = Math.max(m.count || 0, ...items.map((p) => p.index + 1), 0); const key = `${n}|${m.loaded}`;
      if (key !== wpKey) { wpKey = key; wp.innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i}">${i + 1}</option>`).join('') || `<option value="">${esc(t('fd.noMission'))}</option>`; }
      const c = m.current >= 0 ? `${m.current + 1} / ${n || '—'}` : ''; if (info.textContent !== c) info.textContent = c;
    };
    update();
    return { update };
  };

  // ================= Uçuş öncesi =================
  const ticks = new Set(); // elle işaretlenenler (uygulama açıkken)
  tabs.preflight = (el, ctx) => {
    const defs = () => FD.CHECKLIST.map(({ key, ...r }) => ({ ...r, text: t(`fd.chk.${key}`) }));
    let list = defs(); let edit = false; let custom = false;
    const top = h('<div class="fd-chk-top"></div>'); const box = h('<div class="fd-chk"></div>'); const foot = row(); el.append(top, box, foot);
    const save = () => { custom = true; ctx.save('fd.checklist', list); };
    const state = (it, s) => {
      if (!it.field) return { ok: ticks.has(it.text), manual: true, text: '' };
      const u = FDX.units();
      if (it.field === 'mode') return { ok: null, text: (s.v && s.v.mode) || '—' };
      const text = FD.fill(it.show || '{value}', it, s, u, FDX.get);
      return { ok: it.op === 'NONE' ? null : FD.check(it, s, FDX.get), text };
    };
    function draw() {
      box.innerHTML = '';
      list.forEach((it, i) => {
        if (!edit) { box.appendChild(h(`<button type="button" class="fd-chk-i" data-i="${i}" ${it.field ? 'tabindex="-1"' : ''}><i></i><span>${esc(it.text)}</span><b></b></button>`)); return; }
        const x = h(`<div class="fd-chk-e"><div class="k-row"><input class="input" data-t value="${esc(it.text)}"><button class="icon-btn" data-up title="${esc(t('fd.moveBack'))}">${icon('up')}</button><button class="icon-btn" data-x title="${esc(t('common.delete'))}">${icon('trash')}</button></div><div class="k-row"><label class="k-switch"><input type="checkbox" data-auto ${it.field ? 'checked' : ''}><i></i><span>${esc(t('fd.auto'))}</span></label></div></div>`);
        x.querySelector('[data-t]').onchange = (e) => { it.text = e.target.value; save(); };
        x.querySelector('[data-up]').onclick = () => { if (i) { list.splice(i - 1, 0, list.splice(i, 1)[0]); save(); draw(); } };
        x.querySelector('[data-x]').onclick = () => { list.splice(i, 1); save(); draw(); };
        x.querySelector('[data-auto]').onchange = (e) => { if (e.target.checked) Object.assign(it, { field: 'satcount', op: 'GTEQ', value: 6, show: '{value}' }); else { delete it.field; delete it.op; delete it.value; delete it.and; } save(); draw(); };
        if (it.field) { x.appendChild(FDX.chainEditor(it, save, { none: true })); const s = h(`<label class="fd-inline">${esc(t('fd.showText'))}<input class="input mono" value="${esc(it.show || '')}" placeholder="{value}"></label>`); s.querySelector('input').onchange = (e) => { it.show = e.target.value; save(); }; x.appendChild(s); }
        box.appendChild(x);
      });
      foot.innerHTML = '';
      foot.append(Kit.btn(t(edit ? 'fd.editDone' : 'fd.edit'), { icon: edit ? 'check' : 'edit', cls: 'sm' }, () => { edit = !edit; draw(); }));
      if (edit) foot.append(Kit.btn(t('common.new'), { icon: 'plus', cls: 'sm' }, () => { list.push({ text: t('fd.newItem') }); save(); draw(); }),
        Kit.btn(t('fd.import'), { icon: 'upload', cls: 'sm' }, async () => { const f = await Kit.openText(t('fd.import'), ['xml']); if (!f) return; const l = FD.checklistFromXml(f.data); if (!l.length) { toast(t('fd.badFile'), { type: 'err' }); return; } list = l; save(); draw(); }),
        Kit.btn(t('fd.export'), { icon: 'download', cls: 'sm' }, () => Kit.saveText('checklist.xml', FD.checklistToXml(list), ['xml'])),
        Kit.btn(t('fd.reset'), { cls: 'sm ghost' }, async () => { if (await confirmBox(t('fd.reset'), esc(t('fd.resetMsg')), { okText: t('fd.reset') })) { list = defs(); custom = false; await ctx.save('fd.checklist', null); draw(); } }));
      else foot.append(Kit.btn(t('fd.clearTicks'), { icon: 'broom', cls: 'sm ghost' }, () => { ticks.clear(); update(); }));
      update();
    }
    function update() {
      const s = FDX.src(); let done = 0; let need = 0;
      list.forEach((it, i) => { const r = state(it, s); if (r.ok !== null) { need++; if (r.ok) done++; } if (edit) return; const b = box.children[i]; b.className = `fd-chk-i ${r.ok === null ? 'info' : r.ok ? 'ok' : r.manual ? 'todo' : 'bad'} ${r.manual ? 'manual' : ''}`; const e = b.querySelector('b'); if (e.textContent !== r.text) e.textContent = r.text; });
      const all = done === need; top.className = `fd-chk-top ${all ? 'ok' : ''}`; top.innerHTML = `${icon(all ? 'check' : 'alert')}<b>${done} / ${need}</b><span>${esc(t(all ? 'fd.chkReady' : 'fd.chkOpen'))}</span>`;
    }
    box.onclick = (e) => { if (edit) return; const b = e.target.closest('[data-i]'); if (!b) return; const it = list[Number(b.dataset.i)]; if (it.field) return; if (ticks.has(it.text)) ticks.delete(it.text); else ticks.add(it.text); update(); };
    ctx.load('fd.checklist').then((d) => { if (Array.isArray(d)) { list = d.filter((x) => x && typeof x.text === 'string'); custom = true; draw(); } });
    draw();
    return { update, get custom() { return custom; } };
  };

  // ================= Göstergeler =================
  tabs.gauges = (el, ctx) => {
    const box = h('<div class="fd-gauges"><canvas data-k="speed"></canvas><canvas data-k="vsi"></canvas><canvas data-k="alt"></canvas><canvas data-k="hdg"></canvas></div>'); el.appendChild(box);
    let max = 20; const cur = { speed: 0, vsi: 0, alt: 0, hdg: 0 };
    const inp = h(`<label class="fd-inline">${esc(t('fd.maxSpeed'))}<input class="input" type="number" min="1" value="20"></label>`); el.appendChild(inp);
    const i = inp.querySelector('input'); ctx.load('fd.gaugeMax').then((v) => { if (v > 0) { max = v; i.value = Math.round(v * FDX.units().speed.k); } }); i.value = Math.round(max * FDX.units().speed.k); i.onchange = () => { const v = Number(i.value); if (v > 0) { max = v / FDX.units().speed.k; ctx.save('fd.gaugeMax', max); } };
    const card = t('hud.cardinals').split(','); let raf = 0;
    const dial = (c, o) => {
      const dpr = Math.min(devicePixelRatio || 1, 2); const s = Math.round(c.clientWidth * dpr); if (s < 20) return; if (c.width !== s) { c.width = s; c.height = s; }
      const g = c.getContext('2d'); const m = s / 2; const R = m * 0.94; const u = s / 100; g.clearRect(0, 0, s, s);
      g.fillStyle = Kit.css('--bg-2'); g.strokeStyle = Kit.css('--border-strong'); g.lineWidth = 1.2 * u; g.beginPath(); g.arc(m, m, R, 0, 7); g.fill(); g.stroke();
      const txt = Kit.css('--text'); const dim = Kit.css('--text-3'); const at = (v) => ((o.from + ((v - o.min) / (o.max - o.min)) * o.sweep) * Math.PI) / 180;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (let k = 0; k <= o.n * 5; k++) { if (o.sweep === 360 && k === o.n * 5) break; const v = o.min + ((o.max - o.min) * k) / (o.n * 5); const a = at(v); const big = k % 5 === 0; g.strokeStyle = big ? txt : dim; g.lineWidth = (big ? 1.4 : 0.7) * u; g.beginPath(); g.moveTo(m + Math.cos(a) * R * 0.95, m + Math.sin(a) * R * 0.95); g.lineTo(m + Math.cos(a) * R * (big ? 0.84 : 0.89), m + Math.sin(a) * R * (big ? 0.84 : 0.89)); g.stroke(); if (big) { g.fillStyle = txt; g.font = `600 ${7 * u}px system-ui`; g.fillText(o.lab(v), m + Math.cos(a) * R * 0.7, m + Math.sin(a) * R * 0.7); } }
      g.fillStyle = dim; g.font = `500 ${6.4 * u}px system-ui`; g.fillText(o.title, m, m - 16 * u); g.fillStyle = txt; g.font = `700 ${12 * u}px ui-monospace, monospace`; g.fillText(o.text, m, m + 20 * u); g.fillStyle = dim; g.font = `500 ${6.4 * u}px system-ui`; g.fillText(o.unit, m, m + 30 * u);
      for (const [v, col, w, len] of o.hands) { const a = at(Math.max(o.min, Math.min(o.sweep === 360 ? Infinity : o.max, v))); g.strokeStyle = col; g.lineWidth = w * u; g.lineCap = 'round'; g.beginPath(); g.moveTo(m - Math.cos(a) * 6 * u, m - Math.sin(a) * 6 * u); g.lineTo(m + Math.cos(a) * R * len, m + Math.sin(a) * R * len); g.stroke(); }
      g.fillStyle = txt; g.beginPath(); g.arc(m, m, 2.6 * u, 0, 7); g.fill();
    };
    const loop = () => {
      raf = requestAnimationFrame(loop); const x = ctx.tm; const u = FDX.units(); const acc = Kit.css('--accent'); const n = (v) => (fin(v) ? v : 0);
      cur.speed += (n(x.groundspeed) - cur.speed) * 0.15; cur.vsi += (n(x.climb) - cur.vsi) * 0.15; cur.alt += (n(x.altRel) - cur.alt) * 0.15; cur.hdg += ((((n(x.heading) - cur.hdg + 540) % 360) + 360) % 360 - 180) * 0.15;
      const q = (k) => box.querySelector(`[data-k=${k}]`); const mx = max * u.speed.k;
      dial(q('speed'), { from: 135, sweep: 270, min: 0, max: mx, n: 5, lab: (v) => String(Math.round(v)), title: t('hud.speed'), text: (cur.speed * u.speed.k).toFixed(1), unit: u.speed.unit, hands: [...(fin(x.airspeed) ? [[x.airspeed * u.speed.k, '#a78bfa', 1.4, 0.75]] : []), [cur.speed * u.speed.k, acc, 2.4, 0.8]] });
      dial(q('vsi'), { from: 45, sweep: 270, min: -10, max: 10, n: 4, lab: (v) => String(Math.round(v * u.speed.k)), title: t('tm.climb'), text: (cur.vsi * u.speed.k).toFixed(1), unit: u.speed.unit, hands: [[cur.vsi, acc, 2.4, 0.8]] });
      const a = cur.alt * u.alt.k; dial(q('alt'), { from: -90, sweep: 360, min: 0, max: 100, n: 10, lab: (v) => String(Math.round(v / 10)), title: t('hud.alt'), text: a.toFixed(1), unit: u.alt.unit, hands: [[(((a % 1000) + 1000) % 1000) / 10, '#f59e0b', 3, 0.5], [((a % 100) + 100) % 100, acc, 2, 0.8]] });
      const hd = ((cur.hdg % 360) + 360) % 360; const nb = FD.value('nav_bearing', FDX.src()); dial(q('hdg'), { from: -90, sweep: 360, min: 0, max: 360, n: 12, lab: (v) => (v % 90 === 0 ? card[v / 90] || '' : String(Math.round(v / 10))), title: t('tm.heading'), text: String(Math.round(hd) % 360).padStart(3, '0'), unit: '°', hands: [...(nb !== undefined ? [[nb, '#f97316', 1.4, 0.75]] : []), [hd, acc, 2.4, 0.8]] });
    };
    loop();
    return { destroy: () => cancelAnimationFrame(raf) };
  };

  // ================= Durum =================
  tabs.status = (el, ctx) => {
    const q = h(`<input class="input" placeholder="${esc(t('fd.find'))}">`); const raw = h(`<label class="k-switch"><input type="checkbox"><i></i><span>MAVLink</span></label>`);
    const box = h('<div class="fd-status"></div>'); el.append(row(q, raw), box);
    let ids = []; let cells = new Map(); let key = '';
    const build = () => {
      const s = q.value.trim().toLocaleLowerCase(); const list = raw.querySelector('input').checked ? FD.rawFields(Planner.S.last) : FD.FIELDS.map((f) => f.id); const k = `${s}|${list.length}|${raw.querySelector('input').checked}`; if (k === key) return; key = k;
      ids = list.filter((id) => !s || `${id} ${FDX.label(id)}`.toLocaleLowerCase().includes(s)).slice(0, 900);
      box.innerHTML = ids.map((id) => `<div data-id="${esc(id)}" title="${esc(FDX.label(id))}"><span>${esc(id)}</span><b></b></div>`).join('') || `<div class="empty-note">${esc(t('pl.none'))}</div>`; cells = new Map([...box.querySelectorAll('[data-id]')].map((x) => [x.dataset.id, x.lastChild]));
    };
    const update = () => { build(); const s = FDX.src(); const u = FDX.units(); for (const [id, b] of cells) { const x = FD.show(id, s, u); const v = x.v === undefined ? '—' : `${x.text}${x.unit ? ` ${x.unit}` : ''}`; if (b.textContent !== v) b.textContent = v; } };
    q.oninput = update; raw.querySelector('input').onchange = update;
    box.oncontextmenu = (e) => { const d = e.target.closest('[data-id]'); if (!d) return; e.preventDefault(); const id = d.dataset.id; contextMenu(e.clientX, e.clientY, [{ label: t('common.copy'), icon: 'copy', action: () => { window.api.copyText(`${id} ${cells.get(id).textContent}`); toast(t('fd.copied'), { type: 'ok' }); } }, { label: t('fd.toChart'), icon: 'chart', action: () => ctx.open('fdtune', { add: id }) }]); };
    update();
    return { update };
  };

  // ================= Servo / röle =================
  tabs.servo = (el, ctx) => {
    const cfg = { servo: {}, relay: {} }; const save = () => ctx.save('fd.servo', cfg);
    const sv = h('<div class="fd-servos"></div>'); const rl = h('<div class="fd-relays"></div>'); el.append(sub('fd.servos'), sv, sub('fd.relays'), rl); let outs = new Map();
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const seqDo = async (steps) => { let r; for (let i = 0; i < steps.length; i++) { if (i) await pause(200); r = await steps[i](); if (r.ok === false) break; } if (r.ok === false) Kit.done(r); return r; };
    const nameEl = (kind, n, def) => { const b = h(`<button type="button" class="fd-name" title="${esc(t('common.rename'))}">${esc((cfg[kind][n] || {}).name || def)}</button>`); b.onclick = async () => { const x = await prompt(t('common.rename'), { label: t('fd.name'), value: b.textContent }); if (x) { cfg[kind][n] = { ...cfg[kind][n], name: x }; b.textContent = x; save(); } }; return b; };
    function draw() {
      sv.innerHTML = ''; rl.innerHTML = ''; outs = new Map();
      for (let n = 5; n <= 16; n++) {
        const c = { lo: 1100, hi: 1900, ...(cfg.servo[n] || {}) }; const go = (pwm) => () => ctx.command('DO_SET_SERVO', [n, Math.round(pwm)]);
        const r = h(`<div class="fd-servo"><span></span><b class="mono"></b><input class="input" type="number" min="500" max="2500" data-lo value="${c.lo}" title="${esc(t('fd.low'))}"><input class="input" type="number" min="500" max="2500" data-hi value="${c.hi}" title="${esc(t('fd.high'))}"><div class="fd-tri"></div></div>`);
        r.firstChild.replaceWith(nameEl('servo', n, `Servo ${n}`)); outs.set(n, r.querySelector('b'));
        for (const k of ['lo', 'hi']) r.querySelector(`[data-${k}]`).onchange = (e) => { const v = Number(e.target.value); if (v >= 500 && v <= 2500) { c[k] = v; cfg.servo[n] = { ...cfg.servo[n], [k]: v }; save(); } else e.target.value = c[k]; };
        r.querySelector('.fd-tri').append(Kit.btn(t('fd.low'), { cls: 'sm', online: true }, () => seqDo([go(c.lo)])), Kit.btn(t('fd.mid'), { cls: 'sm', online: true }, () => seqDo([go((c.hi - c.lo) / 2 + c.lo)])), Kit.btn(t('fd.high'), { cls: 'sm', online: true }, () => seqDo([go(c.hi)])), Kit.btn('', { cls: 'sm', icon: 'swap', title: t('fd.toggle'), online: true }, () => seqDo([go(c.lo), go(c.hi), go(c.lo)])));
        sv.appendChild(r);
      }
      for (let n = 0; n < 16; n++) {
        const r = h('<div class="fd-relay"><span></span><div class="fd-tri"></div></div>'); r.firstChild.replaceWith(nameEl('relay', n, `${t('fd.relay')} ${n + 1}`)); const go = (v) => () => ctx.command('DO_SET_RELAY', [n, v]);
        r.querySelector('.fd-tri').append(Kit.btn(t('fd.low'), { cls: 'sm', online: true }, () => seqDo([go(0)])), Kit.btn(t('fd.high'), { cls: 'sm', online: true }, () => seqDo([go(1)])), Kit.btn('', { cls: 'sm', icon: 'swap', title: t('fd.toggle'), online: true }, () => seqDo([go(0), go(1), go(0)]))); rl.appendChild(r);
      }
      refresh();
    }
    const refresh = Kit.needOnline(ctx, el, { banner: false }); draw();
    ctx.load('fd.servo').then((d) => { if (d) { Object.assign(cfg, { servo: d.servo || {}, relay: d.relay || {} }); draw(); } });
    const update = () => { const s = FDX.src(); for (const [n, b] of outs) { const v = FD.value(`ch${n}out`, s); const x = v ? String(v) : '—'; if (b.textContent !== x) b.textContent = x; } }; update();
    return { update };
  };

  // ================= Yardımcı işlevler =================
  tabs.aux = (el, ctx) => {
    let cfg = [7, 9, 28, 31, 41, 153, 0, 0]; let opts = []; const st = {}; const box = h('<div class="fd-auxs"></div>');
    const save = () => ctx.save('fd.aux', cfg); el.append(box);
    const foot = row(Kit.btn(t('common.new'), { icon: 'plus', cls: 'sm' }, () => { cfg.push(0); save(); draw(); })); el.append(foot);
    async function load() {
      for (const n of ['RC7_OPTION', 'RC6_OPTION', 'RC1_OPTION', 'CH7_OPT']) { await ctx.loadParamInfo([n]); const i = ctx.paramInfo(n); if (i && i.values && i.values.length > 5) { opts = i.values.map((v) => ({ value: Number(v.value), label: v.label })).sort((a, b) => a.label.localeCompare(b.label)); break; } }
      draw();
    }
    function draw() {
      box.innerHTML = '';
      cfg.forEach((fn, i) => {
        const known = opts.some((o) => o.value === fn);
        const r = h(`<div class="fd-aux"><select class="input">${known ? '' : `<option value="${fn}">${fn ? `#${fn}` : esc(t('fd.pickFn'))}</option>`}${opts.map((o) => `<option value="${o.value}" ${o.value === fn ? 'selected' : ''}>${esc(o.label)} (${o.value})</option>`).join('')}</select><button class="icon-btn" title="${esc(t('common.delete'))}">${icon('x')}</button></div>`);
        r.querySelector('select').onchange = (e) => { cfg[i] = Number(e.target.value); save(); draw(); }; r.querySelector('.icon-btn').onclick = () => { cfg.splice(i, 1); save(); draw(); };
        const s = h('<div class="fd-tri"></div>');
        [['fd.low', 0], ['fd.mid', 1], ['fd.high', 2]].forEach(([k, v]) => { const b = Kit.btn(t(k), { cls: `sm ${st[fn] === v ? 'on' : ''}`, online: true }, async () => { if (!cfg[i]) { toast(t('fd.pickFn'), { type: 'err' }); return; } const q = await ctx.command('DO_AUX_FUNCTION', [cfg[i], v]); if (q.ok) { st[cfg[i]] = v; s.querySelectorAll('.btn').forEach((x) => x.classList.toggle('on', x === b)); } else Kit.done(q); }); s.appendChild(b); });
        r.appendChild(s); box.appendChild(r);
      });
      refresh();
    }
    const refresh = Kit.needOnline(ctx, el, { banner: false });
    ctx.load('fd.aux').then((d) => { if (Array.isArray(d)) cfg = d.map(Number).filter(fin); load(); });
    return {};
  };

  // ================= Yük: gimbal + kamera =================
  tabs.payload = (el, ctx) => {
    let v2 = null; let gid = 0; let caps = 0; let camAsked = 0; let lock = false; let seq = 0; let ang = { pitch: 0, yaw: 0, roll: 0 }; let hold = null; const NUL = NaN;
    const gm = () => (ctx.last('GIMBAL_MANAGER_INFORMATION') || {}).fields; const cam = () => (ctx.last('CAMERA_INFORMATION') || {}).fields;
    const show = h('<div class="fd-pay-now"></div>'); const pad = h(`<div class="fd-pad" tabindex="0" title="${esc(t('fd.padHint'))}"><i></i></div>`); const knob = pad.firstChild;
    const side = h('<div class="fd-pay-side"></div>'); const g1 = h('<div class="fd-pay"></div>'); g1.append(pad, side); const mm = h(`<select class="input" data-online>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<option value="${i}">${esc(t(`fd.mount.${i}`))}</option>`).join('')}</select>`); mm.value = '2';
    const flags = (x = 0) => (lock ? 16 : 0) | x;
    const point = (p, y, r = 0) => (v2 ? ctx.command('DO_GIMBAL_MANAGER_PITCHYAW', [p, y, NUL, NUL, flags(), 0, gid], { retries: 0 }) : ctx.command('DO_MOUNT_CONTROL', [p, r, y, 0, 0, 0, 2], { retries: 0 }));
    // Hız: v2'de derece/sn; v1'de açı küçük adımlarla ilerletilir
    const rate = (p, y) => { if (v2) return ctx.command('DO_GIMBAL_MANAGER_PITCHYAW', [NUL, NUL, p, y, flags(), 0, gid], { retries: 0 }); ang.pitch = Math.max(-90, Math.min(45, ang.pitch + p * 0.2)); ang.yaw = FD.wrap180(ang.yaw + y * 0.2); fill(); return point(ang.pitch, ang.yaw, ang.roll); };
    const moveTo = (x, y) => { hold = { p: -y * 40, y: x * 60 }; knob.style.transform = `translate(calc(-50% + ${x * 50}px), calc(-50% + ${y * 50}px))`; };
    const stop = () => { if (!hold) return; hold = null; knob.style.transform = ''; if (v2) rate(0, 0); };
    pad.onpointerdown = (e) => { if (!ctx.online || ctx.replay) return; pad.setPointerCapture(e.pointerId); const mv = (ev) => { const r = pad.getBoundingClientRect(); let x = ((ev.clientX - r.left) / r.width) * 2 - 1; let y = ((ev.clientY - r.top) / r.height) * 2 - 1; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } moveTo(x, y); }; mv(e); pad.onpointermove = mv; pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = null; stop(); }; };
    pad.onkeydown = (e) => { const k = { ArrowUp: [0, -0.5], ArrowDown: [0, 0.5], ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0] }[e.key]; if (k && ctx.online && !ctx.replay) { e.preventDefault(); moveTo(...k); } }; pad.onkeyup = stop; pad.onblur = stop;
    let sending = false; ctx.interval(async () => { if (!hold || sending) return; sending = true; const h0 = hold; const r = await rate(h0.p, h0.y); sending = false; if (r && r.ok === false) { hold = null; knob.style.transform = ''; Kit.done(r); } }, 200);
    const inp = {}; const angs = h('<div class="fd-angs"></div>'); for (const k of ['pitch', 'yaw', 'roll']) { const w = h(`<label><span>${esc(t(`fd.f.${k}`))}</span></label>`); const i = numIn(0, '°'); w.appendChild(i); inp[k] = i.querySelector('input'); inp[k].onchange = () => { ang[k] = Number(inp[k].value) || 0; }; angs.appendChild(w); }
    const fill = () => { for (const k of Object.keys(inp)) if (document.activeElement !== inp[k]) inp[k].value = Math.round(ang[k] * 10) / 10; };
    const lockSeg = seg([['follow', t('fd.follow2')], ['lock', t('fd.lock')]], 'follow', (k) => { lock = k === 'lock'; });
    const btns = h('<div class="fd-btns"></div>');
    const reset = async () => { ang = { pitch: 0, yaw: 0, roll: 0 }; fill(); if (v2) return ctx.command('DO_GIMBAL_MANAGER_PITCHYAW', [NUL, NUL, NUL, NUL, 2, 0, gid]); const r = await ctx.command('DO_MOUNT_CONFIGURE', [2, 0, 0, 0]); return r.ok ? point(0, 0, 0) : r; };
    btns.append(Kit.btn(t('fd.point'), { cls: 'sm primary', online: true, icon: 'crosshair' }, async () => { const r = await point(ang.pitch, ang.yaw, ang.roll); if (r.ok === false) Kit.done(r); }), Kit.btn(t('fd.center'), { cls: 'sm', online: true }, async () => { const r = await reset(); if (r.ok === false) Kit.done(r); }),
      Kit.btn(t('fd.down'), { cls: 'sm', online: true }, async () => { ang.pitch = -90; ang.yaw = 0; fill(); const r = await point(-90, 0, 0); if (r.ok === false) Kit.done(r); }), Kit.btn(t('fd.retract'), { cls: 'sm fd-retract', online: true }, async () => Kit.done(await (v2 ? ctx.command('DO_GIMBAL_MANAGER_PITCHYAW', [NUL, NUL, NUL, NUL, 1, 0, gid]) : ctx.command('DO_MOUNT_CONTROL', [0, 0, 0, 0, 0, 0, 0])))),
      Kit.btn(t('fd.roiHome'), { cls: 'sm', online: true, icon: 'home' }, async () => { const x = ctx.tm; if (!fin(x.homeLat)) { toast(t('fd.noHome'), { type: 'err' }); return; } Kit.done(await ctx.command('DO_SET_ROI_LOCATION', [v2 ? gid : 0, 0, 0, 0, x.homeLat, x.homeLon, 0], { int: { frame: 3 } })); }), Kit.btn(t('fd.roiNone'), { cls: 'sm', online: true, icon: 'x' }, async () => Kit.done(await ctx.command('DO_SET_ROI_NONE', [v2 ? gid : 0]))));
    const modeRow = row(mm, Kit.btn(t('fd.setMode'), { cls: 'sm', online: true }, async () => { const m = Number(mm.value); Kit.done(ctx.hasParam('MNT_MODE') ? await ctx.setParam('MNT_MODE', m) : await ctx.command('DO_MOUNT_CONTROL', [0, 0, 0, 0, 0, 0, m])); }));
    side.append(show, angs, lockSeg); el.append(sub('fd.gimbal'), g1, btns, modeRow);

    // kamera
    const camInfo = h('<div class="fd-dim fd-caminfo"></div>'); const cb = h('<div class="fd-btns"></div>'); const every = numIn(2, 's', 'min="0.1"');
    const push = (label, ic, on) => { const b = Kit.btn(label, { cls: 'sm', icon: ic, online: true }); let down = false; const end = () => { if (down) { down = false; b.classList.remove('on'); on(0); } }; b.onpointerdown = (e) => { if (b.disabled) return; down = true; b.classList.add('on'); b.setPointerCapture(e.pointerId); on(1); }; b.onpointerup = end; b.onpointercancel = end; return b; };
    const bad = async (p) => { const r = await p; if (r && r.ok === false) Kit.done(r); };
    cb.append(Kit.btn(t('fd.photo'), { cls: 'sm primary', icon: 'camera', online: true }, async () => { let r = await ctx.command('IMAGE_START_CAPTURE', [0, 0, 1, ++seq]); if (r.ok === false && /unsupported/i.test(`${r.error}${r.resultName}`)) r = await FDX.trigger(ctx); Kit.done(r); }),
      Kit.btn(t('fd.videoStart'), { cls: 'sm', icon: 'record', online: true }, async () => Kit.done(await ctx.command('VIDEO_START_CAPTURE', [0, 0, 0]))), Kit.btn(t('fd.videoStop'), { cls: 'sm', icon: 'stop', online: true }, async () => Kit.done(await ctx.command('VIDEO_STOP_CAPTURE', [0, 0]))),
      push(t('fd.zoomIn'), 'plus', (d) => bad(ctx.command('SET_CAMERA_ZOOM', [1, d]))), push(t('fd.zoomOut'), 'minus', (d) => bad(ctx.command('SET_CAMERA_ZOOM', [1, -d]))),
      push(t('fd.focusNear'), 'chevronDown', (d) => bad(ctx.command('SET_CAMERA_FOCUS', [1, -d]))), push(t('fd.focusFar'), 'up', (d) => bad(ctx.command('SET_CAMERA_FOCUS', [1, d]))), Kit.btn(t('fd.focusAuto'), { cls: 'sm', icon: 'crosshair', online: true }, () => bad(ctx.command('SET_CAMERA_FOCUS', [4, 0]))));
    el.append(sub('fd.camera'), camInfo, cb, row(h(`<span class="fd-dim">${esc(t('fd.interval'))}</span>`), every, Kit.btn(t('fd.startShots'), { cls: 'sm', icon: 'play', online: true }, async () => { const s = Number(every.querySelector('input').value); if (!(s > 0)) return; Kit.done(await ctx.command('IMAGE_START_CAPTURE', [0, s, 0, 0])); }), Kit.btn(t('fd.stopShots'), { cls: 'sm', icon: 'stop', online: true }, async () => Kit.done(await ctx.command('IMAGE_STOP_CAPTURE', [0])))));
    const refresh = Kit.needOnline(ctx, el, { banner: false });

    async function ask() { // gimbal yöneticisi ve kamera var mı
      if (!ctx.online || ctx.replay || camAsked === ctx.vehicle.sysid) return; camAsked = ctx.vehicle.sysid;
      const id = async (n, rateMs) => { const d = await ctx.svc('fdinfo').msgId(n); if (d) await ctx.command(rateMs ? 'SET_MESSAGE_INTERVAL' : 'REQUEST_MESSAGE', rateMs ? [d, rateMs * 1000] : [d], { retries: 0 }); };
      await id('GIMBAL_MANAGER_INFORMATION'); await id('CAMERA_INFORMATION');
      if (gm()) await id('GIMBAL_DEVICE_ATTITUDE_STATUS', 200);
      if (cam()) { await id('CAMERA_CAPTURE_STATUS', 1000); await id('CAMERA_SETTINGS', 1000); await id('CAMERA_FOV_STATUS', 500); }
    }
    ctx.on('online', () => { camAsked = 0; ask(); }); ask();
    const update = () => {
      const g = gm(); v2 = !!g; if (g) { gid = g.gimbal_device_id || 0; caps = Number(g.cap_flags) || 0; }
      modeRow.classList.toggle('hidden', v2); lockSeg.classList.toggle('hidden', !v2); inp.roll.closest('label').classList.toggle('hidden', v2); el.querySelector('.fd-retract').classList.toggle('hidden', v2 && !(caps & 1));
      const a = FDX.gimbalNow(); const s = a ? `${t('fd.f.pitch')} ${a.pitch.toFixed(1)}° · ${t('fd.f.yaw')} ${a.yawBody.toFixed(1)}° (${Math.round(a.yaw)}°)` : t('fd.noGimbal'); const html = `<b>${esc(v2 ? `Gimbal v2 · #${gid}` : 'Mount v1')}</b><span>${esc(s)}</span>`; if (show.dataset.h !== html) { show.dataset.h = html; show.innerHTML = html; }
      const c = cam(); const cs = (ctx.last('CAMERA_CAPTURE_STATUS') || {}).fields; const se = (ctx.last('CAMERA_SETTINGS') || {}).fields; const str = (x) => String(typeof x === 'string' ? x : String.fromCharCode(...(x || []))).replace(/\0.*$/, '');
      const line = c ? [`${str(c.vendor_name)} ${str(c.model_name)}`.trim(), cs && fin(cs.image_count) ? `${t('fd.shots')} ${cs.image_count}` : '', cs && cs.video_status ? `REC ${formatDuration(cs.recording_time_ms)}` : '', se && fin(se.zoomLevel) ? `Zoom ${Math.round(se.zoomLevel)}%` : ''].filter(Boolean).join(' · ') : t('fd.noCameraInfo'); if (camInfo.textContent !== line) camInfo.textContent = line;
      if (!camAsked) ask();
    };
    update(); refresh();
    return { update, destroy: stop };
  };

  // ================= Kayıt oynat =================
  tabs.replay = (el, ctx) => {
    const box = h('<div class="fd-replay"></div>'); el.appendChild(box); let drag = false; let has = null;
    const draw = () => {
      const r = ctx.replay; has = !!r;
      if (!r) { box.innerHTML = ''; box.append(Kit.btn(t('fd.openTlog'), { icon: 'folder', cls: 'primary' }, async () => { const q = await window.api.replayStart(); if (q && q.ok === false) Kit.done(q); }), h(`<p class="k-desc">${esc(t('fd.tlogNote'))}</p>`)); return; }
      box.innerHTML = `<div class="fd-rp-file mono"></div><input type="range" min="0" max="1000" value="0"><div class="fd-rp-t mono"></div><div class="k-row"><button class="btn sm" data-a="toggle"></button><button class="btn sm" data-a="back">−10 s</button><button class="btn sm" data-a="fwd">+10 s</button><select class="input fd-w120">${[0.5, 1, 2, 5, 10, 20].map((x) => `<option value="${x}">${x}×</option>`).join('')}</select><button class="btn sm danger" data-a="stop">${icon('stop')}<span>${esc(t('pl.stopReplay'))}</span></button></div>`;
      const g = box.querySelector('input'); g.oninput = () => { drag = true; }; g.onchange = () => { drag = false; if (ctx.replay) window.api.replayControl('seek', (g.value / 1000) * ctx.replay.duration); };
      box.querySelector('select').onchange = (e) => window.api.replayControl('speed', Number(e.target.value));
      box.onclick = (e) => { const b = e.target.closest('[data-a]'); const p = ctx.replay; if (!b || !p) return; const a = b.dataset.a; if (a === 'toggle') window.api.replayControl(p.playing ? 'pause' : 'play'); else if (a === 'stop') window.api.replayStop(); else window.api.replayControl('seek', Math.max(0, Math.min(p.duration, p.position + (a === 'back' ? -10000 : 10000)))); };
      paint();
    };
    const paint = () => { const r = ctx.replay; if (!!r !== has) { draw(); return; } if (!r) return; box.querySelector('.fd-rp-file').textContent = String(r.file || '').split(/[\\/]/).pop(); if (!drag) box.querySelector('input').value = r.duration ? (r.position / r.duration) * 1000 : 0; box.querySelector('.fd-rp-t').textContent = `${formatDuration(r.position)} / ${formatDuration(r.duration)} · ${new Date(r.startedAt + r.position).toLocaleString()}`; const b = box.querySelector('[data-a=toggle]'); const k = r.playing ? 'pause' : 'play'; if (b.dataset.k !== k) { b.dataset.k = k; b.innerHTML = icon(k); } const s = box.querySelector('select'); if (document.activeElement !== s) s.value = String(r.speed); };
    ctx.on('replay', paint); draw();
    return {};
  };
})();
