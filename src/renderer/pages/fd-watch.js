'use strict';

// Uçuş verisi sayfalarının ortak durumu ve arka plan izleyicisi (hangi sayfa açık olursa olsun çalışır):
// uçuş istatistikleri, bağlantı kalitesi, uyarılar, sesli bildirim, ADS-B ve yakınlık algılayıcısı listeleri.
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const solo = !!new URLSearchParams(location.search).get('solo'); // ayrı pencere: ses ve uyarı yalnız ana planner penceresinden
  const st = () => Planner.S.settings || {};

  // ---- Birimler ve değerler ----
  FDX.units = () => { const a = Kit.toAlt(1); const s = Kit.toSpeed(1); const ft = st().distUnit === 'ft'; return { alt: { k: a.k, unit: a.unit }, speed: { k: s.k, unit: s.unit }, dist: { k: ft ? 3.28084 : 1, unit: ft ? 'ft' : 'm' } }; };
  const stats = new FD.Stats(); const link = new FD.LinkStats(); const adsb = new FD.Adsb(); const prox = new FD.Proximity();
  const photos = []; // CAMERA_FEEDBACK: { lat, lon, altMsl, altRel, roll, pitch, yaw, index, t }
  const W = (FDX.watch = { stats, link, adsb, prox, photos, colors: new Map(), rules: [], say: null, cells: 0, lastRx: 0, onlineAt: 0, track: [], mission: null });
  FDX.src = () => ({ v: Planner.S.state.vehicle, m: Planner.S.last, d: { distTraveled: stats.distTraveled, timeInAir: stats.timeInAir, maxAlt: stats.maxAlt, maxSpeed: stats.maxSpeed, linkQuality: W.quality, cells: W.cells, shots: photos.length || undefined, sinceShot: photos.length ? (Date.now() - photos[photos.length - 1].t) / 1000 : undefined } });
  // Denetim listesi alanları: kip metni ve parametre değeri de olur
  FDX.get = (id, s) => { if (String(id).startsWith('param:')) { const p = Planner.S.params.get(id.slice(6)); return p ? Number(p.value) : undefined; } return FD.value(id, s); };

  FDX.label = (id) => {
    const s = String(id); let m;
    if (s.startsWith('param:')) return s.slice(6);
    if ((m = /^ch(\d+)in$/.exec(s))) return t('fd.f.chin', { n: m[1] });
    if ((m = /^ch(\d+)out$/.exec(s))) return t('fd.f.chout', { n: m[1] });
    return tOpt(`fd.f.${s}`, s);
  };
  FDX.color = (name) => ({ ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--err)', err: 'var(--err)' }[name] || name || '');

  // ---- Uyarı ve ses ayarları ----
  FDX.sayDefaults = () => ({ mode: true, wp: false, arm: true, custom: false, battery: true, alt: false, low: false, high: true, armedOnly: false, batteryVolt: 9.6, batteryPct: 20, altHeight: 2, lowAir: 0, lowGround: 0, rate: 1, volume: 1, voice: '', text: Object.fromEntries(['mode', 'wp', 'arm', 'disarm', 'custom', 'battery', 'alt', 'lowair', 'lowground', 'nodata'].map((k) => [k, ''])) });
  FDX.sayText = (k) => (W.say && W.say.text[k]) || t(`fd.say.${k}`);
  FDX.saveSay = (patch) => { Object.assign(W.say, patch); return window.api.saveData('fd.speech', W.say); };
  FDX.saveRules = (list) => { W.rules = list; return window.api.saveData('fd.warnings', list); };
  FDX.speak = (text, { force = false } = {}) => {
    if (!text || (!force && (!st().speech || solo)) || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text); const say = W.say || {};
    u.lang = { tr: 'tr-TR', en: 'en-US', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', ar: 'ar-SA', zh: 'zh-CN', ru: 'ru-RU' }[LANG] || LANG;
    u.rate = say.rate || 1; u.volume = say.volume ?? 1;
    const v = say.voice && speechSynthesis.getVoices().find((x) => x.voiceURI === say.voice); if (v) { u.voice = v; u.lang = v.lang; }
    if (speechSynthesis.pending) speechSynthesis.cancel(); // birikmiş eski bildirimleri atla
    speechSynthesis.speak(u);
  };

  // ---- İzleyici ----
  const engine = new FD.Warnings(); const speaker = new FD.Speaker();
  let ctx = null; let rx = 0;
  function start() {
    ctx = Planner.makeCtx([]);
    W.cells = 0;
    Promise.all([ctx.load('fd.speech'), ctx.load('fd.warnings'), ctx.load('fd.cells')]).then(([say, rules, cells]) => {
      const d = FDX.sayDefaults(); W.say = { ...d, ...(say || {}), text: { ...d.text, ...((say || {}).text || {}) } };
      W.rules = Array.isArray(rules) ? rules : []; W.cells = Number(cells) || 0;
    });
    ctx.onMessage('ADSB_VEHICLE', (m) => adsb.vehicle(m.fields, Date.now()), { every: true });
    ctx.onMessage('COLLISION', (m) => adsb.collision(m.fields), { every: true });
    ctx.onMessage('DISTANCE_SENSOR', (m) => prox.sensor(m.fields, Date.now()), { every: true });
    ctx.onMessage('OBSTACLE_DISTANCE', (m) => prox.obstacle(m.fields, Date.now(), ctx.tm.heading || 0));
    ctx.onMessage('CAMERA_FEEDBACK', (m) => {
      const f = m.fields; const p = { lat: f.lat / 1e7, lon: f.lng / 1e7, altMsl: f.alt_msl, altRel: f.alt_rel, roll: f.roll, pitch: f.pitch, yaw: f.yaw, index: f.img_idx, t: Date.now() };
      const l = photos[photos.length - 1];
      if (l && Math.abs(l.lat - p.lat) < 1e-5 && Math.abs(l.lon - p.lon) < 1e-5 && l.index === p.index) return;
      p.gap = l ? (p.t - l.t) / 1000 : null;
      photos.push(p); if (photos.length > 2000) photos.shift();
    }, { every: true });
    ctx.on('text', (m) => { if (m.severity <= 2 && W.say && W.say.high && !/^(PX4v2 |PreArm:)/i.test(m.text)) FDX.speak(m.text); });
    ctx.on('online', (on) => { speaker.reset(); if (on) W.onlineAt = Date.now(); });
    let replaying = null; let pos = 0;
    ctx.on('replay', (r) => { // yeni kayıt ya da geri sarma: birikenler baştan
      const f = r ? r.file : null; const back = r && r.position < pos - 1500; pos = r ? r.position : 0;
      if (f === replaying && !back) return;
      replaying = f; stats.reset(); photos.length = 0; FDX.clearTrack();
    });
    if (ctx.online) W.onlineAt = Date.now();
    ctx.on('state', (s) => {
      const v = s.vehicle; const now = Date.now();
      if (!v || !v.stats) return;
      if (v.stats.rxMsgs !== rx) { rx = v.stats.rxMsgs; W.lastRx = now; link.gap(now); }
      link.push(v.stats, now); W.quality = (link.get() || {}).quality;
      if (v.telemetry) stats.step(v, now);
      addTrack(v);
    });
    // Araç değişince ya da görev yazılınca okunmuş görev belgesi eskir
    ctx.on('mission', (m) => { if (m && m.op === 'upload') W.mission = null; });
    ctx.interval(() => {
      const s = FDX.src(); const now = Date.now(); const u = FDX.units();
      if (!s.v || !(ctx.online || ctx.replay)) { W.colors.clear(); return; }
      W.colors.clear();
      for (const r of W.rules) if (r.color && !r.off && FD.check(r, s)) W.colors.set(r.field, 'bad');
      if (solo || !W.say) return;
      for (const w of engine.run(W.rules.filter((r) => !r.color).map((r) => ({ ...r, text: String(r.text || '').replaceAll('{name}', FDX.label(r.field)) })), s, now, u)) { toast(w.text, { type: 'err', sub: t('fd.warn.one') }); FDX.speak(w.text); }
      const link2 = { silence: W.lastRx ? now - W.lastRx : 0, linkAge: W.onlineAt ? now - W.onlineAt : 0 };
      for (const k of speaker.step(W.say, s, now, ctx.replay ? {} : link2)) {
        const text = FD.speech(FDX.sayText(k), s, u).replace('{sec}', Math.round(link2.silence / 1000));
        if (k === 'battery' || k === 'nodata' || k === 'alt') toast(text, { type: 'err' });
        FDX.speak(text);
      }
    }, 250);
  }
  // Uçulan yol: [boylam, enlem, göreli irtifa]; 0,7 m'den kısa adımlar atlanır
  let trackSys = null;
  function addTrack(v) {
    const x = v.telemetry; if (!x || !(x.lat || x.lon) || !Number.isFinite(x.lat) || !Number.isFinite(x.lon)) return;
    if (trackSys !== v.sysid) { trackSys = v.sysid; W.track.length = 0; W.mission = null; }
    const l = W.track[W.track.length - 1]; const p = [x.lon, x.lat, Math.max(0, x.altRel || 0)];
    if (l) { const d = FD.distance(l[1], l[0], p[1], p[0]); if (d < 0.7 && Math.abs(l[2] - p[2]) < 0.7) return; }
    W.track.push(p); if (W.track.length > 20000) W.track.splice(0, 1000);
    W.trackRev = (W.trackRev || 0) + 1;
  }
  FDX.clearTrack = () => { W.track.length = 0; W.trackRev = (W.trackRev || 0) + 1; };

  const wait = setInterval(() => { if (window.plannerReady) { clearInterval(wait); start(); } }, 100);

  // ---- Alan seçici ----
  // → seçilen alan kimliği | null
  FDX.pickField = (title, cur = '') => new Promise((resolve) => {
    let picked = null;
    openModal({
      title, iconName: 'search', width: 560,
      body: `<div class="fd-pick"><input class="input" data-q placeholder="${esc(t('fd.find'))}"><div class="fd-pick-list" data-l></div></div>`,
      buttons: [{ label: t('common.cancel'), value: null }],
      onMount: (m, close) => {
        const q = m.querySelector('[data-q]'); const l = m.querySelector('[data-l]');
        const all = [...FD.FIELDS.map((f) => ({ id: f.id, g: t(`fd.g.${f.g}`), name: FDX.label(f.id) })), ...FD.rawFields(Planner.S.last).map((id) => ({ id, g: 'MAVLink', name: id }))];
        const draw = () => {
          const s = q.value.trim().toLocaleLowerCase(); let g = ''; let html = ''; let n = 0;
          const src = FDX.src(); const u = FDX.units();
          for (const f of all) {
            if (s && !`${f.id} ${f.name}`.toLocaleLowerCase().includes(s)) continue;
            if (++n > 700) break;
            if (f.g !== g) { g = f.g; html += `<h4>${esc(g)}</h4>`; }
            const v = FD.show(f.id, src, u);
            html += `<button type="button" data-id="${esc(f.id)}" class="${f.id === cur ? 'on' : ''}"><span>${esc(f.name)}</span>${f.name === f.id ? '' : `<code>${esc(f.id)}</code>`}<b>${esc(v.text)} <small>${esc(v.unit)}</small></b></button>`;
          }
          l.innerHTML = html || `<div class="empty-note">${esc(t('pl.none'))}</div>`;
        };
        q.oninput = draw; draw(); setTimeout(() => q.focus(), 30);
        const on = l.querySelector('.on'); if (on) on.scrollIntoView({ block: 'center' });
        l.onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) { picked = b.dataset.id; close(picked); } };
      },
    }).then(() => resolve(picked));
  });

  // Koşul satırı düzenleyicisi: alan + işleç + değer; değer SI saklanır, arayüz biriminde gösterilir
  FDX.opSelect = (op, { none = false } = {}) => `<select class="input" data-op>${FD.OPS.filter((o) => none || o !== 'NONE').map((o) => `<option value="${o}" ${o === op ? 'selected' : ''}>${esc(FD.OP_TEXT[o] || t('fd.op.none'))}</option>`).join('')}</select>`;
  FDX.kOf = (id) => FD.conv(FD.field(id), FDX.units());
  // rule zincirini (and) düzenler; değişince onChange()
  FDX.chainEditor = (rule, onChange, { none = false } = {}) => {
    const el = h('<div class="fd-chain"></div>');
    const draw = () => {
      el.innerHTML = '';
      for (let r = rule, prev = null; r; prev = r, r = r.and) {
        const cur = r; const before = prev; const c = FDX.kOf(cur.field);
        const row = h(`<div class="fd-cond">${prev ? `<em>${esc(t('fd.and'))}</em>` : ''}<button type="button" class="btn sm" data-f><span>${esc(cur.field ? FDX.label(cur.field) : t('fd.pickField'))}</span></button>${FDX.opSelect(cur.op, { none })}<span class="unit-wrap"><input class="input" type="number" step="any" data-v value="${Number(((Number(cur.value) || 0) * c.k).toFixed(4))}"><span>${esc(c.unit)}</span></span>${prev ? `<button type="button" class="icon-btn" data-x title="${esc(t('common.delete'))}">${icon('x')}</button>` : ''}</div>`);
        row.querySelector('[data-f]').onclick = async () => { const f = await FDX.pickField(t('fd.pickField'), cur.field); if (f) { cur.field = f; draw(); onChange(); } };
        row.querySelector('[data-op]').onchange = (e) => { cur.op = e.target.value; onChange(); };
        row.querySelector('[data-v]').onchange = (e) => { cur.value = Number(e.target.value) / c.k; onChange(); };
        const x = row.querySelector('[data-x]'); if (x) x.onclick = () => { if (cur.and) before.and = cur.and; else delete before.and; draw(); onChange(); };
        el.appendChild(row);
      }
      el.appendChild(Kit.btn(t('fd.addAnd'), { icon: 'plus', cls: 'sm ghost' }, () => { let r = rule; while (r.and) r = r.and; r.and = { field: rule.field, op: 'LT', value: 0 }; draw(); onChange(); }));
    };
    draw();
    return el;
  };

  // Haritanın üstünde yüzen, sürüklenebilir panel. mount(el, ctx) kendi aboneliklerini kendi ctx'iyle kurar.
  const floats = new Map();
  FDX.float = (host, { id, title, ic = 'gauge', page }, mount) => {
    if (floats.has(id)) { floats.get(id)(); return; }
    const el = h(`<section class="fd-float" data-float="${esc(id)}"><header>${icon(ic)}<b>${esc(title)}</b>${page ? `<button class="icon-btn" data-pop title="${esc(t('pl.popout'))}">${icon('open')}</button>` : ''}<button class="icon-btn" data-x title="${esc(t('common.close'))}">${icon('x')}</button></header><div class="fd-float-body"></div></section>`);
    const cleanups = []; const c = Planner.makeCtx(cleanups);
    host.appendChild(el);
    const n = floats.size; el.style.insetInlineStart = `${14 + n * 26}px`; el.style.top = `${58 + n * 26}px`;
    const ret = mount(el.querySelector('.fd-float-body'), c);
    const close = () => { floats.delete(id); if (typeof ret === 'function') ret(); for (const f of cleanups.splice(0)) f(); el.remove(); };
    floats.set(id, close);
    el.querySelector('[data-x]').onclick = close;
    const pop = el.querySelector('[data-pop]'); if (pop) pop.onclick = () => { window.api.plannerPopout(page); close(); };
    const head = el.querySelector('header');
    head.onpointerdown = (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect(); const hr = host.getBoundingClientRect(); const dx = e.clientX - r.left; const dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      head.onpointermove = (ev) => { el.style.insetInlineStart = 'auto'; el.style.right = 'auto'; el.style.left = `${Math.max(0, Math.min(hr.width - 60, ev.clientX - hr.left - dx))}px`; el.style.top = `${Math.max(0, Math.min(hr.height - 40, ev.clientY - hr.top - dy))}px`; };
      head.onpointerup = () => { head.onpointermove = null; };
    };
  };
  FDX.closeFloats = () => { for (const f of [...floats.values()]) f(); };

  // Onay iste, çalıştır, sonucu göster
  FDX.ask = async (title, text, fn, { danger = false, okText } = {}) => { if (!(await confirmBox(title, esc(text), { okText: okText || t('common.ok'), danger }))) return null; const r = await fn(); Kit.done(r); return r; };
  FDX.askNumber = async (title, label, value, { unit = '', k = 1, min = -Infinity, max = Infinity } = {}) => {
    const s = await prompt(title, { label: unit ? `${label} (${unit})` : label, value: String(Number((value * k).toFixed(2))) });
    if (s === null || s === undefined || String(s).trim() === '') return null;
    const v = Number(String(s).replace(',', '.'));
    if (!Number.isFinite(v) || v / k < min || v / k > max) { toast(t('fd.badNumber'), { type: 'err' }); return null; }
    return v / k;
  };
})();
