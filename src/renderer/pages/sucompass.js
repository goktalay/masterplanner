'use strict';

// Pusula: öncelik sırası, araçta kalibrasyon (kapsama küresi), büyük araç, canlı/kayıttan uydurma (Mission Planner: ConfigHWCompass, ConfigHWCompass2, MagCalib)
(() => {
  const S3 = ['', '2', '3'];
  const n3 = (base, i) => `COMPASS_${base}${S3[i]}`;
  const orient = (i) => (i ? [`COMPASS_ORIENT${i + 1}`, `COMPASS${i + 1}_ORIENT`] : ['COMPASS_ORIENT', 'COMPASS1_ORIENT']);
  const extern = (i) => (i ? [`COMPASS_EXTERN${i + 1}`, `COMPASS${i + 1}_EXTERN`] : ['COMPASS_EXTERNAL', 'COMPASS1_EXTERN']);
  const STATUS = () => ({ 0: t('su.mag.s0'), 1: t('su.mag.s1'), 2: t('su.mag.s2'), 3: t('su.mag.s3'), 4: t('su.mag.s4'), 5: t('su.mag.s5'), 6: t('su.mag.s6'), 7: t('su.mag.s7'), 8: t('su.mag.s8'), 9: t('su.mag.s9'), 10: t('su.mag.s10') });
  const ofsText = (o) => `\u2066${o.map((v) => Math.round(v)).join(' / ')}\u2069`; // sağdan sola dillerde sıra bozulmasın

  // ---- Öncelik listesi (4.0+) ----
  function deviceCard(ctx) {
    const c = Kit.card({ title: t('su.mag.devices'), icon: 'rows', note: t('su.mag.devicesD'), actions: [SuUi.rebootBtn(ctx)] });
    const get = (n) => ctx.param(n);
    let drag = null;
    async function write(ids) { const r = await SuUi.writeAll(ctx, SuLogic.prioWrites(ids)); if (SuUi.wrote(r)) toast(t('pl.reboot'), { type: 'info' }); paint(); }
    function move(from, to) { const l = SuLogic.compassList(get); if (to < 0 || to >= l.length || from === to) return undefined; const [x] = l.splice(from, 1); l.splice(to, 0, x); return write(l.slice(0, 3).map((d) => d.id)); }
    function paint() {
      c.body.innerHTML = '';
      const list = SuLogic.compassList(get);
      if (!list.length) { c.body.appendChild(h(`<div class="empty-note">${esc(t('su.mag.noDev'))}</div>`)); return; }
      const box = h('<div class="su-devs"></div>');
      list.forEach((d, i) => {
        const x = SuLogic.devId(d.id, 'COMPASS'); const s = d.slot - 1;
        const row = h(`<div class="su-dev ${d.missing ? 'bad' : ''}" data-id="${d.id}"><span class="su-grip" title="${esc(t('su.mag.drag'))}"><svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg></span><b class="su-n">${d.slot || '–'}</b><div><b>${esc(x.chip)}</b><small>${esc(`${x.busType} ${x.bus} · 0x${x.address.toString(16).padStart(2, '0')} · ID ${d.id}`)}${d.missing ? ` · ${esc(t('su.mag.missing'))}` : ''}</small></div><span class="su-dopt"></span></div>`);
        const opt = row.querySelector('.su-dopt');
        if (s >= 0) {
          const use = n3('USE', s);
          if (ctx.hasParam(use)) { const sw = h(`<label class="k-switch"><input type="checkbox" data-online ${get(use) ? 'checked' : ''}><i></i><span>${esc(t('su.mag.use'))}</span></label>`); sw.querySelector('input').onchange = async (e) => { const r = await ctx.setParam(use, e.target.checked ? 1 : 0); if (!r.ok) Kit.done(r); paint(); }; opt.appendChild(sw); }
          const ex = extern(s).find((n) => ctx.hasParam(n)); const or = orient(s).find((n) => ctx.hasParam(n));
          if (ex) opt.appendChild(h(`<span class="su-tag">${esc(get(ex) ? t('su.mag.ext') : t('su.mag.int'))}</span>`));
          if (or && ex && get(ex)) {
            const vals = (ctx.paramInfo(or) || {}).values || []; const cur = get(or);
            const sel = h(`<select class="input" data-online title="${esc(or)}">${vals.map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join('')}</select>`);
            if (!vals.some((v) => Number(v.value) === cur)) sel.add(new Option(Kit.round(cur), cur)); sel.value = String(cur);
            sel.onchange = async () => Kit.done(await ctx.setParam(or, Number(sel.value)), t('pl.written', { name: or }));
            opt.appendChild(sel);
          }
        }
        const up = Kit.btn('', { icon: 'chevronDown', cls: 'ghost sm su-up', title: t('su.mag.up'), online: true }, () => move(i, i - 1));
        const dn = Kit.btn('', { icon: 'chevronDown', cls: 'ghost sm', title: t('su.mag.down'), online: true }, () => move(i, i + 1));
        up.classList.toggle('su-inv', i === 0); dn.classList.toggle('su-inv', i === list.length - 1);
        opt.append(up, dn);
        row.querySelector('.su-grip').onpointerdown = (e) => { if (!ctx.online) return; drag = i; row.classList.add('drag'); e.target.setPointerCapture(e.pointerId); };
        row.querySelector('.su-grip').onpointermove = (e) => { if (drag === null) return; const over = document.elementFromPoint(e.clientX, e.clientY); const r = over && over.closest('.su-dev'); box.querySelectorAll('.su-dev').forEach((q) => q.classList.toggle('over', q === r && q !== row)); };
        row.querySelector('.su-grip').onpointerup = (e) => { if (drag === null) return; const from = drag; drag = null; row.classList.remove('drag'); const over = document.elementFromPoint(e.clientX, e.clientY); const r = over && over.closest('.su-dev'); box.querySelectorAll('.su-dev').forEach((q) => q.classList.remove('over')); if (r) move(from, [...box.children].indexOf(r)); };
        box.appendChild(row);
      });
      c.body.appendChild(box);
      if (list.some((d) => d.missing)) c.body.appendChild(Kit.btn(t('su.mag.dropMissing'), { icon: 'trash', cls: 'su-mt', online: true }, () => write(list.filter((d) => !d.missing).slice(0, 3).map((d) => d.id))));
      ctx.refresh();
    }
    paint();
    ctx.onParam(/^COMPASS_(USE|PRIO|DEV_ID|EXTERN|ORIENT)/, () => { if (drag === null) paint(); });
    return c;
  }

  // ---- Araçta kalibrasyon ----
  function onboardCard(ctx) {
    const c = Kit.card({ title: t('su.mag.onboard'), icon: 'globe', note: t('su.mag.onboardD') });
    c.body.innerHTML = '<div class="su-globes"></div><div class="k-row"></div><div class="su-msg"></div>';
    const box = c.body.querySelector('.su-globes'); const row = c.body.querySelector('.k-row'); const msg = c.body.querySelector('.su-msg');
    const items = new Map(); let active = false; let quiet = null; let auto = true; let mute = 0;
    const names = STATUS();
    function item(id) {
      let x = items.get(id);
      if (!x) {
        const el = h(`<div class="su-globebox"><div></div><b>${esc(t('su.mag.n', { n: id + 1 }))} · <span data-p>0%</span></b><small></small><div class="su-prog"><i></i></div></div>`);
        x = { el, globe: SuUi.globe(el.firstElementChild), rep: null, set(p, st, extra = '') { el.querySelector('[data-p]').textContent = `${p}%`; el.querySelector('i').style.width = `${p}%`; el.querySelector('small').textContent = `${names[st] || st}${extra}`; el.dataset.s = st === 4 ? 'ok' : st > 4 ? 'bad' : ''; } };
        items.set(id, x); box.appendChild(el);
      }
      return x;
    }
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => { if (active) { active = false; buttons(); msg.textContent = t('pl.err.timeout'); } }, 30000); };
    const start = Kit.btn(t('su.start'), { icon: 'play', cls: 'primary', online: true }, async () => {
      box.innerHTML = ''; items.clear(); msg.textContent = '';
      const r = await ctx.command('DO_START_MAG_CAL', [0, 1, auto ? 1 : 0, 0, 0]);
      if (!r.ok) { Kit.done(r); return; }
      active = true; buttons(); alive(); msg.textContent = t('su.mag.rotate');
    });
    const accept = Kit.btn(t('su.mag.accept'), { icon: 'check', cls: 'primary', online: true }, async () => { const r = await ctx.command('DO_ACCEPT_MAG_CAL', [0]); if (Kit.done(r, t('su.mag.saved'))) finish(); });
    const cancel = Kit.btn(t('common.cancel'), { icon: 'x', online: true }, async () => { const r = await ctx.command('DO_CANCEL_MAG_CAL', [0]); if (Kit.done(r, t('su.cancelled'))) { active = false; mute = Date.now() + 1500; clearTimeout(quiet); buttons(); msg.textContent = t('su.cancelled'); } });
    const save = h(`<label class="su-man"><input type="checkbox" checked><span>${esc(t('su.mag.auto'))}</span></label>`); save.querySelector('input').onchange = (e) => { auto = e.target.checked; };
    row.append(start, accept, cancel, save);
    const allDone = () => items.size > 0 && [...items.values()].every((x) => x.rep);
    function buttons() { start.classList.toggle('hidden', active); save.classList.toggle('hidden', active); cancel.classList.toggle('hidden', !active); accept.classList.toggle('hidden', !(active && !auto && allDone() && [...items.values()].every((x) => x.rep.cal_status === 4))); }
    async function finish() { active = false; mute = Date.now() + 1500; clearTimeout(quiet); buttons(); msg.textContent = t('su.mag.okReboot'); if (!(await SuUi.askReboot(ctx))) ctx.call('fetchParams'); }
    ctx.onMessage('MAG_CAL_PROGRESS', (m) => { if (Date.now() < mute) return; if (!active) { active = true; buttons(); } alive(); const f = m.fields; const x = item(f.compass_id); x.rep = null; x.set(f.completion_pct, f.cal_status, f.attempt > 1 ? ` · ${t('su.mag.attempt', { n: f.attempt })}` : ''); x.globe.set({ bits: SuLogic.maskBits(f.completion_mask), dir: f.direction_x || f.direction_y || f.direction_z ? [f.direction_x, f.direction_y, f.direction_z] : null }); });
    ctx.onMessage('MAG_CAL_REPORT', (m) => {
      const f = m.fields; if (f.cal_status < 4 || !active) return;
      alive(); const x = item(f.compass_id); const first = !x.rep; x.rep = f;
      x.set(f.cal_status === 4 ? 100 : 0, f.cal_status, ` · ${t('su.mag.fit', { v: Kit.num(f.fitness, 1) })} · ${ofsText([f.ofs_x, f.ofs_y, f.ofs_z])}`);
      x.globe.set({ dir: null, ...(f.cal_status === 4 ? { bits: Array(80).fill(true) } : {}) });
      if (!first || !allDone()) return;
      buttons();
      const bad = [...items.values()].some((y) => y.rep.cal_status !== 4);
      if (bad) { active = false; clearTimeout(quiet); buttons(); msg.textContent = t('su.mag.failTip'); toast(t('pl.failed'), { type: 'err' }); } else if ([...items.values()].every((y) => y.rep.autosaved)) { toast(t('su.mag.saved'), { type: 'ok' }); finish(); } else msg.textContent = t('su.mag.needAccept');
    });
    ctx.interval(() => { for (const x of items.values()) x.globe.tick(); }, 90);
    ctx.cleanup(() => { clearTimeout(quiet); if (active) ctx.command('DO_CANCEL_MAG_CAL', [0]); });
    SuUi.fields(ctx, c.body, ['COMPASS_CAL_FIT'], { compact: true });
    buttons();
    return c;
  }

  // ---- Büyük araç: yalnız yön bilgisiyle ----
  function largeCard(ctx) {
    const c = Kit.card({ title: t('su.mag.large'), icon: 'crosshair', note: t('su.mag.largeD') });
    const row = h(`<div class="k-row"><label class="su-inl">${esc(t('su.mag.heading'))}<span class="unit-wrap"><input class="input" type="number" min="0" max="360" step="1" value="0"><span>°</span></span></label></div>`);
    row.appendChild(Kit.btn(t('su.start'), { icon: 'play', online: true }, async () => {
      const v = Number(row.querySelector('input').value);
      if (!(v >= 0 && v <= 360) || row.querySelector('input').value === '') { toast(t('su.mag.badHeading'), { type: 'err' }); return; }
      if (!(ctx.tm.gpsFix >= 3)) { toast(t('su.mag.needGps'), { type: 'err' }); return; }
      if (Kit.done(await ctx.command('FIXED_MAG_CAL_YAW', [v, 0, 0, 0, 0, 0, 0], { timeoutMs: 6000 }), t('su.mag.saved'))) ctx.call('fetchParams');
    }));
    c.body.appendChild(row);
    return c;
  }

  // ---- Bilgisayarda uydurma: canlı örnekleme ya da kayıt ----
  function fitCard(ctx) {
    const c = Kit.card({ title: t('su.mag.pc'), icon: 'chart', note: t('su.mag.pcD') });
    c.body.innerHTML = '<div class="su-globes"></div><div class="k-row"></div><div class="su-msg"></div><div class="su-fits"></div>';
    const box = c.body.querySelector('.su-globes'); const row = c.body.querySelector('.k-row'); const msg = c.body.querySelector('.su-msg'); const fits = c.body.querySelector('.su-fits');
    const ell = ctx.hasParam('COMPASS_DIA_X');
    const cal = (i) => { const v = (b, d) => ['X', 'Y', 'Z'].map((a) => ctx.param(`COMPASS_${b}${S3[i]}_${a}`) ?? d); return { ofs: v('OFS', 0), dia: v('DIA', 1), odi: v('ODI', 0), scale: ctx.param(`COMPASS_SCALE${S3[i]}`) || 1 }; };
    let run = null;
    function results(list) {
      fits.innerHTML = '';
      const good = list.filter((f) => !f.error);
      fits.appendChild(Kit.table({ cols: [{ title: t('su.compass'), get: (f) => f.compass + 1 }, { title: t('su.mag.samples'), num: true, get: (f) => f.count || f.total || 0 }, { title: t('su.mag.oldOfs'), get: (f) => ofsText(cal(f.compass).ofs) }, { title: t('su.mag.newOfs'), html: true, get: (f) => (f.error ? `<span class="su-badv">${esc(ERR()[f.error] || f.error)}</span>` : `<b class="su-${SuLogic.offsetLevel(f.ofs)}v">${esc(ofsText(f.ofs))}</b>`) }, { title: t('su.mag.scale'), get: (f) => (f.error ? '' : f.dia.map((x) => x.toFixed(3)).join(' / ')) }, { title: t('su.mag.err'), num: true, get: (f) => (f.error ? '' : `${f.rms.toFixed(1)} / ${Math.round(f.radius)}`) }], rows: list }));
      if (!good.length) return;
      const b = Kit.btn(t('su.mag.write'), { icon: 'upload', cls: 'primary su-mt', online: true }, async () => {
        const w = [['COMPASS_LEARN', 0]];
        for (const f of good) { const s = S3[f.compass]; const p = (n, v) => 'XYZ'.split('').forEach((a, i) => w.push([`COMPASS_${n}${s}_${a}`, Number(v[i].toFixed(4))])); p('OFS', f.ofs); if (ell) { p('DIA', f.dia); p('ODI', f.odi); } }
        SuUi.wrote(await SuUi.writeAll(ctx, w));
      });
      fits.appendChild(b); ctx.refresh();
    }
    function stop(keep) {
      if (!run) return; const r = run; run = null; r.off.forEach((f) => f()); live.classList.remove('hidden'); log.classList.remove('hidden'); fin.classList.add('hidden'); can.classList.add('hidden');
      for (const id of [27, 116, 129]) ctx.command('SET_MESSAGE_INTERVAL', [id, 0]);
      box.innerHTML = ''; msg.textContent = '';
      if (keep) results(r.set.filter((s) => s.total).map((s) => ({ compass: s.i, total: s.total, ...SuLogic.magFit(s.bin.data, { ellipsoid: ell }) })));
    }
    const live = Kit.btn(t('su.mag.live'), { icon: 'play', online: true }, async () => {
      if (!(await SuUi.ask(t('su.mag.live'), esc(t('su.mag.liveQ')), { okText: t('su.start') }))) return;
      fits.innerHTML = ''; box.innerHTML = '';
      const set = [0, 1, 2].map((i) => ({ i, bin: new SuLogic.MagBin(), cal: cal(i), total: 0, fit: null, el: null }));
      run = { set, off: [] }; const mine = run;
      const add = (i, f) => {
        if (!f.xmag && !f.ymag && !f.zmag) return;
        const s = set[i]; s.total++;
        if (s.bin.push(SuLogic.rawField([f.xmag, f.ymag, f.zmag], s.cal)) && !s.el) { s.el = h(`<div class="su-globebox"><div></div><b>${esc(t('su.mag.n', { n: i + 1 }))}</b><small></small></div>`); s.globe = SuUi.globe(s.el.firstElementChild); box.appendChild(s.el); }
      };
      run.off.push(ctx.onMessage(['RAW_IMU', 'SCALED_IMU2', 'SCALED_IMU3'], (m) => add({ RAW_IMU: 0, SCALED_IMU2: 1, SCALED_IMU3: 2 }[m.name], m.fields), { every: true }));
      run.off.push(ctx.interval(() => { for (const s of set) if (s.globe) s.globe.tick(); }, 90));
      run.off.push(ctx.interval(() => {
        let all = true; let any = false;
        for (const s of set) {
          if (!s.el) continue; any = true;
          const f = SuLogic.magFit(s.bin.data, { ellipsoid: false });
          let hits = 0; const n = s.bin.data.length;
          if (!f.error) { const cov = SuLogic.magCoverage(s.bin.data, f.ofs, f.radius); hits = cov.hits; s.globe.set({ pts: s.bin.data.slice(-900).map((p) => p.map((v, k) => (v + f.ofs[k]) / f.radius)) }); s.el.querySelector('small').textContent = t('su.mag.cover', { n, h: hits, t: cov.total }); if (!(hits > 14 && f.rms / f.radius < 0.2)) all = false; } else { all = false; s.el.querySelector('small').textContent = t('su.mag.cover', { n, h: 0, t: 20 }); }
        }
        if (any && all && run === mine) stop(true);
      }, 1000));
      live.classList.add('hidden'); log.classList.add('hidden'); fin.classList.remove('hidden'); can.classList.remove('hidden');
      msg.textContent = t('su.mag.rotate');
      for (const id of [27, 116, 129]) await ctx.command('SET_MESSAGE_INTERVAL', [id, 20000]);
    });
    const log = Kit.btn(t('su.mag.fromLog'), { icon: 'folder' }, async () => { const r = await ctx.svc('su').magFitLog({ throttle: 30, ellipsoid: ell }); if (r.ok) { msg.textContent = r.file; results(r.fits); } else if (r.error !== 'cancelled') Kit.done(r); });
    const fin = Kit.btn(t('su.mag.finish'), { icon: 'check', cls: 'primary' }, () => stop(true)); const can = Kit.btn(t('common.cancel'), { icon: 'x' }, () => stop(false));
    fin.classList.add('hidden'); can.classList.add('hidden');
    row.append(live, log, fin, can);
    ctx.cleanup(() => { if (run) { run = null; for (const id of [27, 116, 129]) ctx.command('SET_MESSAGE_INTERVAL', [id, 0]); } });
    return c;
  }
  const ERR = () => ({ su_few: t('su.err.su_few'), su_span: t('su.err.su_span'), su_no_ofs: t('su.err.su_no_ofs') });

  // ---- Ofsetler ve sapma ----
  function offsetsCard(ctx) {
    const c = Kit.card({ title: t('su.mag.offsets'), icon: 'gauge' });
    const box = h('<div class="k-stats"></div>');
    const paint = () => { box.innerHTML = ''; for (let i = 0; i < 3; i++) { const o = ['X', 'Y', 'Z'].map((a) => ctx.param(`COMPASS_OFS${S3[i]}_${a}`)); if (o.some((v) => v === undefined) || (i && o.every((v) => !v) && !ctx.param(`COMPASS_DEV_ID${i + 1}`))) continue; const l = SuLogic.offsetLevel(o); const s = Kit.stat(`${t('su.mag.n', { n: i + 1 })}`, ofsText(o), '', l); s.title = t('su.mag.ofsTip'); box.appendChild(s); const mo = ['X', 'Y', 'Z'].map((a) => ctx.param(`COMPASS_MOT${S3[i]}_${a}`)); if (mo.some((v) => v)) box.appendChild(Kit.stat(t('su.mag.mot', { n: i + 1 }), mo.map((v) => v.toFixed(2)).join(' / '))); } };
    paint(); ctx.onParam(/^COMPASS_(OFS|MOT)/, paint); c.body.appendChild(box);
    SuUi.fields(ctx, c.body, ['COMPASS_ENABLE', 'COMPASS_AUTODEC'], { compact: true });
    if (ctx.hasParam('COMPASS_DEC')) {
      const d = SuLogic.decToDm(ctx.param('COMPASS_DEC'));
      const r = h(`<div class="k-param compact"><div class="k-plabel"><b>${esc(t('su.mag.dec'))}</b><code>COMPASS_DEC</code></div><div class="k-pctl k-row"><select class="input su-ew" data-online><option value="0">E</option><option value="1">W</option></select><span class="unit-wrap su-w80"><input class="input" data-online type="number" min="0" max="180" step="1" value="${d.deg}"><span>°</span></span><span class="unit-wrap su-w80"><input class="input" data-online type="number" min="0" max="59" step="1" value="${d.min}"><span>′</span></span></div></div>`);
      const [deg, min] = r.querySelectorAll('input'); const ew = r.querySelector('select'); ew.value = d.neg ? '1' : '0';
      r.onchange = async () => { const v = SuLogic.dmToDec({ neg: ew.value === '1', deg: Number(deg.value) || 0, min: Number(min.value) || 0 }); Kit.done(await ctx.setParam('COMPASS_DEC', v), t('pl.written', { name: 'COMPASS_DEC' })); };
      c.body.appendChild(r);
    }
    SuUi.fields(ctx, c.body, ['COMPASS_LEARN', 'COMPASS_PRIMARY', 'COMPASS_AUTO_ROT', 'COMPASS_OFFS_MAX'], { compact: true });
    return c;
  }

  Planner.page({
    id: 'su-compass', section: 'setup', order: 5, icon: 'crosshair', title: 'su.compass', desc: 'su.compassD', group: 'su.gMandatory',
    mount: SuUi.mount('su-compass', (el, ctx) => {
      if (ctx.vehicle && ctx.vehicle.firmware === 'px4') {
        const c = Kit.card({ title: t('su.compass'), icon: 'crosshair', note: t('su.mag.onboardD') });
        c.body.append(Kit.btn(t('su.start'), { icon: 'play', cls: 'primary', online: true }, async () => { const r = await ctx.call('calibrate', 'compass'); Kit.done(r); }), Kit.btn(t('common.cancel'), { icon: 'x', online: true, cls: 'ghost' }, () => ctx.call('calibrate', 'cancel')));
        SuUi.calPanel(ctx, c.body, 'compass'); el.appendChild(c); return;
      }
      if (!ctx.paramNames().some((n) => n.startsWith('COMPASS_'))) { el.appendChild(SuUi.missing()); return; }
      if (ctx.hasParam('COMPASS_PRIO1_ID')) el.appendChild(deviceCard(ctx));
      else { const c = Kit.card({ title: t('su.mag.devices'), icon: 'rows' }); for (let i = 0; i < 3; i++) SuUi.fields(ctx, c.body, [n3('USE', i), ...extern(i), ...orient(i)], { compact: true }); el.appendChild(c); }
      const g = SuUi.grid(onboardCard(ctx), offsetsCard(ctx)); el.append(g);
      const g2 = SuUi.grid(fitCard(ctx), largeCard(ctx)); g2.classList.add('su-mt'); el.append(g2);
    }),
  });
})();
