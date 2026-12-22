'use strict';

// Uçuş bölümünün ek panelleri. FDX.panels[id](el, ctx, seçenek) hem kendi sayfasında (ayrı pencerede de) hem haritanın üstünde yüzen panelde çalışır.
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const P = (FDX.panels = {}); const fin = Number.isFinite;
  FDX.PANELS = [['fdtune', 'fd.p.tune', 'chart'], ['fdekf', 'fd.p.ekf', 'gauge'], ['fdprearm', 'fd.p.prearm', 'check'], ['fdprox', 'fd.p.prox', 'eyeTarget'], ['fdlink', 'fd.p.link', 'signal'], ['fdsum', 'fd.p.sum', 'clock'], ['fdwarn', 'fd.p.warn', 'alert'], ['fdxpdr', 'fd.p.xpdr', 'record']];
  const page = (id, order, title, icon2) => Planner.page({ id, section: 'flight', order, icon: icon2, title, group: 'fd.panels', mount: (el, ctx) => P[id](el, ctx, {}) });
  FDX.PANELS.forEach(([id, title, ic], i) => page(id, 10 + i, title, ic));
  const setText = (e, s) => { if (e.textContent !== s) e.textContent = s; };

  // ================= Canlı grafik =================
  P.fdtune = (el, ctx, { compact = false, height = 0 } = {}) => {
    const cfg = { window: 30, series: [{ f: 'roll', axis: 'l' }, { f: 'nav_roll', axis: 'l' }, { f: 'pitch', axis: 'l' }, { f: 'nav_pitch', axis: 'l' }] };
    const wrap = h(`<div class="fd-tune ${compact ? 'compact' : ''}"><div class="k-row fd-tune-bar"></div><div class="chips fd-tune-s"></div><div class="fd-tune-c"></div></div>`); el.appendChild(wrap);
    const bar = wrap.querySelector('.fd-tune-bar'); const list = wrap.querySelector('.fd-tune-s'); const save = () => ctx.save('fd.tune', cfg); let paused = false;
    const ch = new Kit.Chart(wrap.querySelector('.fd-tune-c'), { window: cfg.window, height: compact ? Math.max(90, height) : 440, legend: false });
    const kFor = (f) => { const d = FD.field(f); const c = FD.conv(d, FDX.units()); return { k: c.k || 1, unit: c.unit || '' }; };
    const draw = () => {
      const old = new Map([...ch.series].map(([k, s]) => [k, s]));
      ch.setSeries(cfg.series.map((s, i) => { const o = old.get(s.f); return { key: s.f, name: FDX.label(s.f), unit: kFor(s.f).unit, axis: s.axis, color: Kit.PALETTE[i % Kit.PALETTE.length], ...(o ? { x: o.x, y: o.y } : {}) }; }));
      list.innerHTML = cfg.series.map((s, i) => `<span class="chip fd-ser"><i style="background:${Kit.PALETTE[i % Kit.PALETTE.length]}"></i>${esc(FDX.label(s.f))}<b class="mono" data-v="${i}"></b><button type="button" data-a="${i}" title="${esc(t('fd.axis'))}">${s.axis === 'r' ? 'R' : 'L'}</button><button type="button" data-x="${i}" title="${esc(t('common.delete'))}">${icon('x')}</button></span>`).join('');
    };
    const addS = async (axis) => { const f = await FDX.pickField(t('fd.pickField')); if (f) add(f, axis); };
    const add = (f, axis = 'l') => { if (cfg.series.some((s) => s.f === f) || !FD.field(f)) return; cfg.series.push({ f, axis }); save(); draw(); };
    list.onclick = (e) => { const x = e.target.closest('[data-x]'); const a = e.target.closest('[data-a]'); if (x) cfg.series.splice(Number(x.dataset.x), 1); else if (a) { const s = cfg.series[Number(a.dataset.a)]; s.axis = s.axis === 'r' ? 'l' : 'r'; } else return; save(); draw(); };
    const win = h(`<select class="input fd-w120">${[10, 30, 60, 120, 300, 600].map((s) => `<option value="${s}">${s} s</option>`).join('')}</select>`); win.onchange = () => { cfg.window = Number(win.value); ch.o.window = cfg.window; ch.range = null; ch.dirty = true; save(); };
    const pb = Kit.btn(t('fd.freeze'), { icon: 'pause', cls: 'sm' }, () => { paused = !paused; ch.pause(paused); pb.innerHTML = `${icon(paused ? 'play' : 'pause')}<span>${esc(t(paused ? 'fd.goOn' : 'fd.freeze'))}</span>`; });
    bar.append(Kit.btn(t('fd.axisL'), { icon: 'plus', cls: 'sm' }, () => addS('l')), Kit.btn(t('fd.axisR'), { icon: 'plus', cls: 'sm' }, () => addS('r')), win, pb, Kit.btn(t('fd.clear'), { icon: 'broom', cls: 'sm ghost' }, () => ch.clear()), Kit.btn('CSV', { icon: 'download', cls: 'sm ghost' }, () => Kit.saveText('grafik.csv', ch.toCsv(), ['csv'])));
    const load = ctx.load('fd.tune').then((d) => { if (d && Array.isArray(d.series)) { cfg.series = d.series.filter((s) => s && FD.field(s.f)); cfg.window = Number(d.window) || 30; ch.o.window = cfg.window; } win.value = String(cfg.window); draw(); if (ctx.arg && ctx.arg.add) add(ctx.arg.add); });
    win.value = '30'; draw(); void load;
    let n = 0;
    ctx.interval(() => { if (!ctx.vehicle || !ctx.vehicle.linked) return; const s = FDX.src(); const now = Date.now(); cfg.series.forEach((x, i) => { const v = FD.value(x.f, s); if (v !== undefined) ch.push(x.f, now, v * kFor(x.f).k); if (n % 3 === 0) { const e = list.querySelector(`[data-v="${i}"]`); if (e) setText(e, v === undefined ? '—' : FD.show(x.f, s, FDX.units()).text); } }); n++; }, 100);
    return () => ch.destroy();
  };

  // ================= EKF + titreşim =================
  P.fdekf = (el, ctx) => {
    const bars = [['ekfvelv', 'fd.ekf.vel'], ['ekfposhor', 'fd.ekf.posh'], ['ekfposvert', 'fd.ekf.posv'], ['ekfcompv', 'fd.ekf.comp'], ['ekfteralt', 'fd.ekf.ter']]; const vib = ['vibex', 'vibey', 'vibez'];
    const bar = (id, label, max, warn, bad) => `<div class="fd-bar" data-b="${id}" data-max="${max}"><label>${esc(label)}</label><div><i></i><u style="inset-inline-start:${(warn / max) * 100}%"></u><u class="bad" style="inset-inline-start:${(bad / max) * 100}%"></u></div><b class="mono"></b></div>`;
    const a = Kit.card({ title: t('fd.ekf') }); a.body.innerHTML = `${bars.map(([id, k]) => bar(id, t(k), 1, 0.5, 0.8)).join('')}<div class="fd-flags"></div>`;
    const b = Kit.card({ title: t('fd.vibe') }); b.body.innerHTML = `${vib.map((id, i) => bar(id, 'XYZ'[i], 90, 30, 60)).join('')}<div class="fd-sub">${esc(t('fd.clips'))}</div><div class="k-stats fd-clips">${[0, 1, 2].map((i) => `<div class="k-stat"><small>IMU ${i + 1}</small><b data-c="${i}">—</b></div>`).join('')}</div>`;
    const g = h('<div class="k-grid"></div>'); g.append(a, b); el.appendChild(g); const clip0 = {}; const fl = a.querySelector('.fd-flags');
    const up = () => {
      const s = FDX.src();
      el.querySelectorAll('[data-b]').forEach((x) => { const v = FD.value(x.dataset.b, s); const max = Number(x.dataset.max); x.className = `fd-bar ${(max === 1 ? FD.ekfLevel : FD.vibeLevel)(v)}`; x.querySelector('i').style.width = `${Math.min(100, ((v || 0) / max) * 100)}%`; setText(x.querySelector('b'), v === undefined ? '—' : v.toFixed(max === 1 ? 2 : 1)); });
      const f = (ctx.last('EKF_STATUS_REPORT') || {}).fields; const html = f ? FD.ekfFlags(f.flags).map((q) => `<span class="${q.bad ? 'bad' : q.on ? 'on' : ''}">${esc(q.name)}</span>`).join('') : `<em>${esc(t('fd.noData'))}</em>`; if (fl.dataset.h !== html) { fl.dataset.h = html; fl.innerHTML = html; }
      for (let i = 0; i < 3; i++) { const v = FD.value(`vibeclip${i}`, s); const c = el.querySelector(`[data-c="${i}"]`); if (v === undefined) continue; if (clip0[i] === undefined) clip0[i] = v; setText(c, String(v)); c.parentElement.classList.toggle('bad', v > clip0[i]); }
    };
    up(); ctx.interval(up, 200);
  };

  // ================= Kurma öncesi =================
  P.fdprearm = (el, ctx) => {
    const box = h(`<div class="fd-pre"><div class="fd-pre-s"></div><ul></ul><div class="k-row"></div></div>`); el.appendChild(box); let since = Date.now(); let texts = []; let asking = false;
    const ask = async () => { // RUN_PREARM_CHECKS onayı beklenmeden metinler toplanır (PrearmStatus.cs)
      if (asking || !ctx.online || ctx.replay || (ctx.vehicle && ctx.vehicle.armed)) return; asking = true;
      const got = FD.prearmTexts(ctx.texts, since); if (got.length || Date.now() - since > 6000) texts = got; since = Date.now(); await ctx.command('RUN_PREARM_CHECKS', [], { retries: 0, timeoutMs: 1500 }); asking = false;
    };
    box.querySelector('.k-row').append(Kit.btn(t('fd.check'), { icon: 'refresh', cls: 'sm', online: true }, ask), Kit.btn(t('pl.arm'), { icon: 'power', cls: 'sm', online: true }, () => Kit.toggleArm(ctx)));
    const up = () => {
      const v = ctx.vehicle; const st = FD.prearmState((ctx.last('SYS_STATUS') || {}).fields); const now = FD.prearmTexts(ctx.texts, since); const list = now.length >= texts.length ? now : texts; const armed = v && v.armed; const ok = armed || st.ok; if (st.ok) texts = [];
      const s = box.querySelector('.fd-pre-s'); const on = ctx.online || ctx.replay; s.className = `fd-pre-s ${!on ? '' : ok ? 'ok' : st.known || list.length ? 'bad' : ''}`; const html = `${icon(ok ? 'check' : 'alert')}<b>${esc(!on ? t('fd.noLink') : armed ? t('pl.armed') : ok ? t('fd.ready') : st.known || list.length ? t('fd.notReady') : t('fd.noPrearm'))}</b>`; if (s.dataset.h !== html) { s.dataset.h = html; s.innerHTML = html; }
      const li = ok ? '' : list.map((x) => `<li>${esc(x)}</li>`).join(''); const ul = box.querySelector('ul'); if (ul.dataset.h !== li) { ul.dataset.h = li; ul.innerHTML = li; }
    };
    Kit.needOnline(ctx, el, { banner: false }); ask(); up(); ctx.interval(up, 300); ctx.interval(() => { if (!FD.prearmState((ctx.last('SYS_STATUS') || {}).fields).ok) ask(); }, 5000);
  };

  // ================= Yakınlık =================
  P.fdprox = (el, ctx) => {
    let R = 5; const box = h(`<div class="fd-prox"><canvas></canvas><div class="k-row"><label class="fd-inline">${esc(t('fd.range'))}<input type="range" min="2" max="60" step="1" value="5"><b class="mono"></b></label></div><div class="fd-dim" data-n></div></div>`); el.appendChild(box);
    const c = box.querySelector('canvas'); const sl = box.querySelector('input'); const show = () => setText(box.querySelector('.fd-inline b'), Kit.dist(R)); sl.oninput = () => { R = Number(sl.value); show(); ctx.save('fd.proxRange', R); }; ctx.load('fd.proxRange').then((v) => { if (v > 0) { R = v; sl.value = v; show(); } }); show();
    let raf = 0; const draw = () => {
      raf = requestAnimationFrame(draw); const dpr = Math.min(devicePixelRatio || 1, 2); const s = Math.round(c.clientWidth * dpr); if (s < 20) return; if (c.width !== s) { c.width = s; c.height = s; }
      const g = c.getContext('2d'); const m = s / 2; const k = (m * 0.92) / R; const u = s / 100; g.clearRect(0, 0, s, s); const dim = Kit.css('--text-3'); const line = Kit.css('--border-strong');
      g.strokeStyle = line; g.lineWidth = dpr; g.font = `${3.4 * u}px system-ui`; g.textAlign = 'center'; for (let i = 1; i <= 5; i++) { g.beginPath(); g.arc(m, m, (m * 0.92 * i) / 5, 0, 7); g.stroke(); g.fillStyle = dim; g.fillText(Kit.dist((R * i) / 5).replace(/^(\d+) m$/, `${((R * i) / 5).toFixed(R < 10 ? 1 : 0)} m`), m, m - (m * 0.92 * i) / 5 + 4 * u); }
      for (let a = 0; a < 360; a += 45) { const r = ((a - 90 + 22.5) * Math.PI) / 180; g.globalAlpha = 0.4; g.beginPath(); g.moveTo(m, m); g.lineTo(m + Math.cos(r) * m * 0.92, m + Math.sin(r) * m * 0.92); g.stroke(); g.globalAlpha = 1; }
      const list = FDX.watch.prox.get(Date.now()); let near = null; g.lineCap = 'butt';
      for (const o of list) { if (o.angle === null) continue; if (!near || o.dist < near.dist) near = o; if (o.dist > R) continue; const a = ((o.angle - 90 - o.size / 2) * Math.PI) / 180; const b = ((o.angle - 90 + o.size / 2) * Math.PI) / 180; g.strokeStyle = o.dist < 2 ? '#ef4444' : o.dist < 5 ? '#f59e0b' : '#22c55e'; g.lineWidth = 2.6 * u; g.beginPath(); g.arc(m, m, o.dist * k, a, b); g.stroke(); if (o.size >= 20) { const q = ((o.angle - 90) * Math.PI) / 180; g.fillStyle = Kit.css('--text'); g.fillText(o.dist.toFixed(1), m + Math.cos(q) * (o.dist * k + 5 * u), m + Math.sin(q) * (o.dist * k + 5 * u)); } }
      const v = Math.max(3 * u, 0.4 * k); g.fillStyle = Kit.css('--accent'); g.beginPath(); g.moveTo(m, m - v); g.lineTo(m + v * 0.7, m + v * 0.8); g.lineTo(m, m + v * 0.4); g.lineTo(m - v * 0.7, m + v * 0.8); g.fill();
      const ud = list.filter((o) => o.up || o.down).map((o) => `${o.up ? '↑' : '↓'} ${o.dist.toFixed(1)} m`).join(' · '); setText(box.querySelector('[data-n]'), near ? `${t('fd.nearest')} ${near.dist.toFixed(1)} m · ${Math.round(near.angle)}°${ud ? ` · ${ud}` : ''}` : ud || t('fd.noProx'));
    }; draw();
    return () => cancelAnimationFrame(raf);
  };

  // ================= Bağlantı =================
  P.fdlink = (el, ctx) => {
    const box = h('<div class="k-stats"></div>'); const keys = ['quality', 'rxRate', 'txRate', 'msgRate', 'rxMsgs', 'lost', 'txMsgs', 'rxBytes', 'txBytes', 'maxGap']; box.innerHTML = [...keys, 'radio', 'signing'].map((k) => `<div class="k-stat" data-k="${k}"><small>${esc(t(`fd.link.${k}`))}</small><b>—</b></div>`).join('');
    el.append(box, FDX.ui.row(Kit.btn(t('fd.resetCount'), { icon: 'undo', cls: 'sm' }, () => { FDX.watch.link.reset(); up(); })));
    const f = { quality: (v) => `${v.toFixed(1)}%`, rxRate: (v) => formatRate(v * 8), txRate: (v) => formatRate(v * 8), msgRate: (v) => `${v.toFixed(0)}/s`, rxBytes: (v) => formatSize(v), txBytes: (v) => formatSize(v), maxGap: (v) => `${(v / 1000).toFixed(1)} s` };
    const up = () => { const g = FDX.watch.link.get(); const put = (k, s) => setText(box.querySelector(`[data-k=${k}] b`), s); if (g && ctx.vehicle) for (const k of keys) put(k, f[k] ? f[k](g[k]) : g[k].toLocaleString()); const r = (ctx.last('RADIO_STATUS') || {}).fields; put('radio', r ? `${r.rssi} / ${r.remrssi}` : '—'); const s = ctx.vehicle && ctx.vehicle.signing; put('signing', s === undefined || s === null ? '—' : t((typeof s === 'object' ? s.enabled || s.active : s) ? 'fd.on' : 'fd.off')); };
    up(); ctx.interval(up, 500);
  };

  // ================= Uçuş özeti =================
  P.fdsum = (el) => {
    const box = h('<div class="k-stats"></div>'); const K = [['timeInAir', (v) => formatDuration(v * 1000)], ['distTraveled', Kit.dist], ['maxDist', Kit.dist], ['maxAlt', Kit.alt], ['maxSpeed', Kit.speed], ['maxAirspeed', Kit.speed], ['maxClimb', Kit.speed], ['maxSink', Kit.speed], ['maxCurrent', (v) => `${v.toFixed(1)} A`], ['minVoltage', (v) => `${v.toFixed(2)} V`], ['used', (v) => `${Math.round(v)} mAh`], ['startedAt', (v) => new Date(v).toLocaleTimeString(LANG)], ['endedAt', (v) => new Date(v).toLocaleTimeString(LANG)], ['flights', String]];
    box.innerHTML = K.map(([k]) => `<div class="k-stat" data-k="${k}"><small>${esc(t(`fd.sum.${k}`))}</small><b>—</b></div>`).join('');
    const get = () => ({ ...FDX.watch.stats.data(), used: FD.value('battery_usedmah', FDX.src()) }); const text = (k, fn, d) => (d[k] === undefined || d[k] === null ? '—' : fn(d[k]));
    const up = () => { const d = get(); for (const [k, fn] of K) setText(box.querySelector(`[data-k=${k}] b`), text(k, fn, d)); };
    el.append(box, FDX.ui.row(Kit.btn(t('common.copy'), { icon: 'copy', cls: 'sm' }, () => { const d = get(); window.api.copyText(K.map(([k, fn]) => `${t(`fd.sum.${k}`)}: ${text(k, fn, d)}`).join('\n')); toast(t('fd.copied'), { type: 'ok' }); }), Kit.btn(t('fd.reset'), { icon: 'undo', cls: 'sm ghost' }, async () => { if (await confirmBox(t('fd.p.sum'), esc(t('fd.sumReset')), { okText: t('fd.reset') })) { FDX.watch.stats.reset(); up(); } })));
    up(); const i = setInterval(up, 500); return () => clearInterval(i);
  };

  // ================= Uyarılar ve ses =================
  P.fdwarn = async (el, ctx) => {
    while (!FDX.watch.say) await new Promise((r) => setTimeout(r, 50)); // ayarlar yüklenene kadar
    const W = FDX.watch; const say = W.say; const u = FDX.units();
    const sc = Kit.card({ title: t('fd.speech'), icon: 'volume' }); const wc = Kit.card({ title: t('fd.warns'), icon: 'alert' }); el.append(wc, sc);
    // kurallar
    const box = h('<div class="fd-rules"></div>'); wc.body.append(box, FDX.ui.row(
      Kit.btn(t('fd.warnAdd'), { icon: 'plus', cls: 'sm primary' }, () => { W.rules.push({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, field: 'battery_voltage', op: 'LT', value: 10.5, text: t('fd.warnText'), repeat: 10 }); FDX.saveRules(W.rules); draw(); }),
      Kit.btn(t('fd.import'), { icon: 'upload', cls: 'sm' }, async () => { const f = await Kit.openText(t('fd.import'), ['xml']); if (!f) return; const l = FD.warningsFromXml(f.data); if (!l.length) { toast(t('fd.badFile'), { type: 'err' }); return; } W.rules.push(...l); FDX.saveRules(W.rules); draw(); toast(t('fd.added', { n: l.length }), { type: 'ok' }); })));
    const saveR = () => FDX.saveRules(W.rules);
    function draw() {
      box.innerHTML = W.rules.length ? '' : `<div class="empty-note">${esc(t('fd.noWarn'))}</div>`;
      for (const r of W.rules) {
        const x = h(`<div class="fd-rule" data-id="${esc(r.id)}"><label class="k-switch"><input type="checkbox" data-on ${r.off ? '' : 'checked'}><i></i></label><div class="fd-rule-b"></div><button class="icon-btn" data-x title="${esc(t('common.delete'))}">${icon('trash')}</button></div>`);
        const b = x.querySelector('.fd-rule-b'); b.appendChild(FDX.chainEditor(r, saveR));
        const o = h(`<div class="fd-rule-o"><div class="seg fd-seg"><button type="button" class="${r.color ? '' : 'on'}" data-k="say">${esc(t('fd.warn.say'))}</button><button type="button" class="${r.color ? 'on' : ''}" data-k="color">${esc(t('fd.warn.color'))}</button></div><input class="input" data-t value="${esc(r.text)}" placeholder="{name} {value} {warning}"><label class="fd-inline">${esc(t('fd.repeat'))}<span class="unit-wrap fd-num"><input class="input" type="number" min="0" data-r value="${Number(r.repeat) || 0}"><span>s</span></span></label></div>`);
        const vis = () => { o.querySelector('[data-t]').classList.toggle('hidden', !!r.color); o.querySelector('.fd-inline').classList.toggle('hidden', !!r.color); }; vis();
        o.querySelector('.seg').onclick = (e) => { const k = e.target.closest('button'); if (!k) return; r.color = k.dataset.k === 'color'; o.querySelectorAll('.seg button').forEach((q) => q.classList.toggle('on', q === k)); vis(); saveR(); };
        o.querySelector('[data-t]').onchange = (e) => { r.text = e.target.value; saveR(); }; o.querySelector('[data-r]').onchange = (e) => { r.repeat = Math.max(0, Number(e.target.value) || 0); saveR(); };
        x.querySelector('[data-on]').onchange = (e) => { r.off = !e.target.checked; saveR(); }; x.querySelector('[data-x]').onclick = () => { W.rules.splice(W.rules.indexOf(r), 1); saveR(); draw(); };
        b.appendChild(o); box.appendChild(x);
      }
    }
    draw();
    // ses
    const sw = (on, label, fn) => { const l = h(`<label class="k-switch"><input type="checkbox" ${on ? 'checked' : ''}><i></i><span>${esc(label)}</span></label>`); l.querySelector('input').onchange = (e) => fn(e.target.checked); return l; };
    const voices = h('<select class="input"></select>'); const fillV = () => { const l = window.speechSynthesis ? speechSynthesis.getVoices() : []; voices.innerHTML = `<option value="">${esc(t('fd.voiceAuto'))}</option>${l.map((v) => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === say.voice ? 'selected' : ''}>${esc(v.name)} · ${esc(v.lang)}</option>`).join('')}`; }; fillV(); if (window.speechSynthesis) ctx.listen(speechSynthesis, 'voiceschanged', fillV); voices.onchange = () => FDX.saveSay({ voice: voices.value });
    const slide = (k, label, a, b) => { const l = h(`<label class="fd-inline">${esc(label)}<input type="range" min="${a}" max="${b}" step="0.1" value="${say[k]}"></label>`); l.querySelector('input').onchange = (e) => FDX.saveSay({ [k]: Number(e.target.value) }); return l; };
    sc.body.append(FDX.ui.row(sw(ctx.settings.speech, t('fd.speechOn'), (on) => window.api.setSettings({ speech: on })), sw(say.armedOnly, t('fd.armedOnly'), (on) => FDX.saveSay({ armedOnly: on }))), FDX.ui.row(voices, slide('rate', t('fd.rate'), 0.5, 2), slide('volume', t('fd.volume'), 0, 1)));
    const g = h('<div class="fd-says"></div>'); sc.body.appendChild(g);
    const ev = (flag, texts, lims = []) => {
      const x = h('<div class="fd-say"></div>'); x.appendChild(sw(say[flag], t(`fd.ev.${flag}`), (on) => FDX.saveSay({ [flag]: on }))); const b = h('<div class="fd-say-b"></div>'); x.appendChild(b);
      for (const k of texts) { const r = h(`<div class="k-row"><input class="input" value="${esc(FDX.sayText(k))}"><button class="icon-btn" title="${esc(t('fd.listen'))}">${icon('volume')}</button></div>`); r.querySelector('input').onchange = (e) => { say.text[k] = e.target.value.trim(); FDX.saveSay({}); if (!say.text[k]) e.target.value = FDX.sayText(k); }; r.querySelector('button').onclick = () => FDX.speak(FD.speech(FDX.sayText(k), FDX.src(), FDX.units()).replace('{sec}', '5'), { force: true }); b.appendChild(r); }
      if (lims.length) { const r = h('<div class="k-row"></div>'); for (const [k, label, c] of lims) { const l = h(`<label class="fd-inline">${esc(label)}<span class="unit-wrap fd-num"><input class="input" type="number" step="any" value="${Number((say[k] * c.k).toFixed(2))}"><span>${esc(c.unit)}</span></span></label>`); l.querySelector('input').onchange = (e) => FDX.saveSay({ [k]: (Number(e.target.value) || 0) / c.k }); r.appendChild(l); } b.appendChild(r); }
      g.appendChild(x);
    };
    ev('mode', ['mode']); ev('arm', ['arm', 'disarm']); ev('wp', ['wp']); ev('battery', ['battery'], [['batteryVolt', t('fd.below'), { k: 1, unit: 'V' }], ['batteryPct', t('fd.below'), { k: 1, unit: '%' }]]); ev('alt', ['alt'], [['altHeight', t('fd.below'), u.alt]]); ev('low', ['lowair', 'lowground'], [['lowAir', t('fd.f.airspeed'), u.speed], ['lowGround', t('fd.f.groundspeed'), u.speed]]); ev('custom', ['custom']); ev('high', []);
    sc.body.appendChild(h(`<p class="k-desc">${esc(t('fd.tokens'))} <code>{mode} {wpn} {alt} {gsp} {asp} {vsp} {batv} {batp} {curr} {satcount} {hdop} {disthome} {timeinair} {altunit} {speedunit} {distunit} {sysid} {rssi} {wpa}</code></p>`));
  };

  // ================= Transponder (ADS-B Out) =================
  P.fdxpdr = (el, ctx) => {
    const c = Kit.card({ title: 'ADS-B Out' }); el.appendChild(c); const st = h('<div class="k-stats"></div>'); const cfg = { squawk: '1200', flight: '', modes: 0 }; let id = null; let touched = false;
    const mode = FDX.ui.seg([['stby', 'STBY'], ['on', 'ON'], ['alt', 'ALT']], 'stby', (k) => { cfg.modes = FD.XMODE[k]; touched = true; send(); });
    const sq = h('<input class="input mono fd-w120" maxlength="4" inputmode="numeric" value="1200" data-online>'); const fl = h('<input class="input mono fd-w120" maxlength="8" data-online>'); const bits = h('<div class="k-row"></div>'); const BIT = [[16, 'Mode A'], [32, 'Mode C'], [64, 'Mode S'], [128, '1090ES']];
    const inputs = () => { if (!FD.validSquawk(sq.value)) { sq.classList.add('invalid'); return false; } sq.classList.remove('invalid'); cfg.squawk = sq.value; cfg.flight = fl.value; return true; };
    const send = async (ident = false) => { if (!inputs()) return; const r = await ctx.send('UAVIONIX_ADSB_OUT_CONTROL', FD.xpdrControl({ ...cfg, ident })); if (r && r.ok === false) Kit.done(r); };
    const drawBits = () => { bits.innerHTML = ''; for (const [b, n] of BIT) { const l = h(`<label class="k-switch"><input type="checkbox" ${cfg.modes & b ? 'checked' : ''} data-online><i></i><span>${n}</span></label>`); l.querySelector('input').onchange = (e) => { cfg.modes = e.target.checked ? cfg.modes | b : cfg.modes & ~b; touched = true; send(); }; bits.appendChild(l); } refresh(); };
    const field = (k, x) => { const f = h(`<div class="field"><label>${esc(t(k))}</label></div>`); f.appendChild(x); return f; };
    c.body.append(FDX.ui.row(mode, Kit.btn('IDENT', { online: true, icon: 'record' }, () => send(true)), Kit.btn(t('fd.connect'), { online: true, icon: 'link', cls: 'sm' }, () => ask(true))), bits, FDX.ui.row(field('fd.squawk', sq), field('fd.flightId', fl), Kit.btn(t('fd.send'), { online: true, icon: 'arrowRight' }, () => send())), st);
    mode.querySelectorAll('button').forEach((b) => { b.dataset.online = ''; });
    const refresh = Kit.needOnline(ctx, el); drawBits();
    async function ask(say) { if (!ctx.online || ctx.replay) return; if (id === null) id = await ctx.svc('fdinfo').msgId('UAVIONIX_ADSB_OUT_STATUS'); const t0 = Date.now(); await ctx.command('SET_MESSAGE_INTERVAL', [id, 1e6], { retries: 0 }); while (say && Date.now() - t0 < 3000) { const l = ctx.last('UAVIONIX_ADSB_OUT_STATUS'); if (l && l.t >= t0 - 500) { toast(t('pl.done'), { type: 'ok' }); return; } await new Promise((r) => setTimeout(r, 200)); } if (say) toast(t('fd.noXpdr'), { type: 'err' }); }
    ask(false); ctx.on('online', () => ask(false));
    const up = () => {
      const m = ctx.last('UAVIONIX_ADSB_OUT_STATUS'); if (!m || Date.now() - m.t > 10000) { const s = `<div class="empty-note">${esc(t('fd.noXpdr'))}</div>`; if (st.dataset.h !== s) { st.dataset.h = s; st.innerHTML = s; } return; }
      const x = FD.xpdrStatus(m.fields); if (!touched) { touched = true; cfg.modes = x.modes; mode.set(x.mode); if (x.squawk) sq.value = String(x.squawk).padStart(4, '0'); fl.value = x.flight; drawBits(); }
      mode.set(x.mode); const faults = [['maint', x.maint], ['txfail', x.txfail], ['gpsUnavail', x.gpsUnavail], ['gpsNoFix', x.gpsNoFix], ['offline', x.offline]].filter((q) => q[1]).map((q) => t(`fd.x.${q[0]}`)).join(', ');
      const s = [['fd.squawk', String(x.squawk).padStart(4, '0')], ['fd.flightId', x.flight || '—'], ['fd.x.airborne', t(x.airborne ? 'fd.yes' : 'fd.no')], ['fd.x.interrogated', t(x.interrogated ? 'fd.yes' : 'fd.no')], ['fd.x.temp', fin(x.temp) ? `${x.temp} °C` : '—'], ['NIC', x.nic], ['NACp', x.nacp], ['fd.x.fault', faults || t('fd.no')]].map(([k, v]) => `<div class="k-stat ${k === 'fd.x.fault' && faults ? 'bad' : ''}"><small>${esc(k.startsWith('fd.') ? tOpt(k, k) : k)}</small><b>${esc(v)}</b></div>`).join(''); if (st.dataset.h !== s) { st.dataset.h = s; st.innerHTML = s; }
    };
    up(); ctx.interval(up, 500);
  };
})();
