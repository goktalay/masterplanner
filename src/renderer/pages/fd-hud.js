'use strict';

// Uçuş ekranının HUD'ı: gök/yer ya da video üstüne yatış-yunuslama, hız, irtifa, yön ve durum bilgileri. Her öğe açılıp kapanır.
// Kayıt ve anlık görüntü aynı tuvalden alınır (video + HUD birlikte).
(() => {
  const FDX = (window.FDX = window.FDX || {});
  const ITEMS = ['sky', 'ladder', 'roll', 'heading', 'speed', 'alt', 'vsi', 'mode', 'battery', 'gps', 'wp', 'home', 'throttle', 'time', 'wind', 'xtrack', 'aoa', 'health', 'message'];
  const OFF = new Set(['wind', 'xtrack', 'aoa']);
  FDX.HUD_ITEMS = ITEMS;
  const FG = '#f1fff9'; const ACC = '#5eead4'; const WARN = '#fbbf24'; const BAD = '#ff7b7b';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  class Hud {
    constructor(canvas, cfg) {
      this.c = canvas; this.cfg = cfg; this.cur = { roll: 0, pitch: 0, heading: 0, speed: 0, alt: 0, climb: 0 };
      this.frameSrc = null; // çizilebilir video karesi (HTMLVideoElement | ImageBitmap)
      this.card = t('hud.cardinals').split(','); this.last = performance.now(); this.message = null;
      const loop = (n) => { this.raf = requestAnimationFrame(loop); this.draw(n); };
      this.raf = requestAnimationFrame(loop);
    }

    destroy() { cancelAnimationFrame(this.raf); }
    on(k) { return this.cfg.items[k] !== false; }

    videoRect(w, h) {
      const f = this.frameSrc; const vw = f && (f.videoWidth || f.width); const vh = f && (f.videoHeight || f.height);
      if (!vw || !vh) return null;
      const s = this.cfg.fit === 'cover' ? Math.max(w / vw, h / vh) : Math.min(w / vw, h / vh);
      return { x: (w - vw * s) / 2, y: (h - vh * s) / 2, w: vw * s, h: vh * s };
    }

    draw(now) {
      const dt = Math.max(0, Math.min(0.1, (now - this.last) / 1000)); this.last = Math.max(this.last, now); // uzun kareden sonra rAF zamanı geride kalabilir
      const c = this.c; const dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.max(2, Math.round((c.clientWidth * dpr) / 2) * 2); const hh = Math.max(2, Math.round((c.clientHeight * dpr) / 2) * 2);
      if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
      const g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.shadowBlur = 0;
      const h = hh; const v = Planner.S.state.vehicle; const live = !!(v && v.linked); const tg = (live && v.telemetry) || {};
      const k = 1 - Math.exp(-dt * 12); const cur = this.cur; const units = FDX.units();
      cur.roll += (((num(tg.roll) - cur.roll + 540) % 360) - 180) * k; cur.pitch += (num(tg.pitch) - cur.pitch) * k;
      cur.heading = (cur.heading + ((((num(tg.heading) - cur.heading + 540) % 360) - 180) * k) + 360) % 360;
      cur.speed += (num(tg.groundspeed) - cur.speed) * k; cur.alt += (num(tg.altRel) - cur.alt) * k; cur.climb += (num(tg.climb) - cur.climb) * k;
      const u = Math.min(w / 160, h / 100); const cx = w / 2; const cy = h * 0.52; const R = 32 * u; const ppd = R / 24;

      // zemin: video ya da gök/yer
      const vr = this.videoRect(w, h);
      if (vr) { g.fillStyle = '#05080d'; g.fillRect(0, 0, w, h); g.drawImage(this.frameSrc, vr.x, vr.y, vr.w, vr.h); } else if (this.on('sky')) {
        const D = Math.hypot(w, h);
        g.save(); g.translate(cx, cy); g.rotate((-cur.roll * Math.PI) / 180); g.translate(0, cur.pitch * ppd);
        const sky = g.createLinearGradient(0, -R * 2.4, 0, 0); sky.addColorStop(0, live ? '#16508c' : '#223047'); sky.addColorStop(1, live ? '#4f9ad6' : '#3a4a61');
        const gr = g.createLinearGradient(0, 0, 0, R * 2.4); gr.addColorStop(0, live ? '#8a6334' : '#3b3a38'); gr.addColorStop(1, live ? '#4c341a' : '#242322');
        g.fillStyle = sky; g.fillRect(-D * 2, -D * 4, D * 4, D * 4); g.fillStyle = gr; g.fillRect(-D * 2, 0, D * 4, D * 4);
        g.restore();
      } else { g.fillStyle = '#0a1018'; g.fillRect(0, 0, w, h); }

      g.lineCap = 'round'; g.lineJoin = 'round'; g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 2.5 * dpr;
      const font = (px, b = 600) => { g.font = `${b} ${Math.max(9 * dpr, px * u)}px ui-monospace, "Cascadia Mono", Consolas, monospace`; };
      const text = (s, x, y, a = 'center', col = FG) => { g.fillStyle = col; g.textAlign = a; g.textBaseline = 'middle'; g.fillText(s, x, y); };
      const line = (...p) => { g.beginPath(); g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.stroke(); };

      if (this.on('ladder')) {
        g.save(); g.beginPath(); g.rect(cx - R * 1.2, cy - R, R * 2.4, R * 2); g.clip();
        g.translate(cx, cy); g.rotate((-cur.roll * Math.PI) / 180); g.translate(0, cur.pitch * ppd);
        g.strokeStyle = FG; g.lineWidth = 0.45 * u; line(-R * 3, 0, -7 * u, 0); line(7 * u, 0, R * 3, 0); font(2.8);
        for (let p = -90; p <= 90; p += 5) {
          const y = -p * ppd; if (!p || Math.abs(y + cur.pitch * ppd) > R * 1.1) continue;
          const major = p % 10 === 0; const half = (major ? 9 : 4.5) * u; g.lineWidth = 0.32 * u;
          g.setLineDash(p < 0 ? [1.6 * u, 1.2 * u] : []); line(-half, y, -2.5 * u, y); line(2.5 * u, y, half, y); g.setLineDash([]);
          if (major) { text(String(Math.abs(p)), -half - 3.2 * u, y); text(String(Math.abs(p)), half + 3.2 * u, y); }
        }
        g.restore();
        g.strokeStyle = ACC; g.lineWidth = 0.7 * u; line(cx - 10 * u, cy, cx - 3.5 * u, cy, cx - 2 * u, cy + 1.8 * u); line(cx + 10 * u, cy, cx + 3.5 * u, cy, cx + 2 * u, cy + 1.8 * u);
        g.fillStyle = ACC; g.beginPath(); g.arc(cx, cy, 0.55 * u, 0, 7); g.fill();
      }
      if (this.on('roll')) {
        const RR = R * 1.06; g.strokeStyle = FG; g.lineWidth = 0.32 * u; g.beginPath(); g.arc(cx, cy, RR, (-150 * Math.PI) / 180, (-30 * Math.PI) / 180); g.stroke();
        for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) { const r = ((a - 90) * Math.PI) / 180; const L = (a % 30 === 0 ? 2.2 : 1.3) * u; line(cx + RR * Math.cos(r), cy + RR * Math.sin(r), cx + (RR + L) * Math.cos(r), cy + (RR + L) * Math.sin(r)); }
        g.save(); g.translate(cx, cy); g.rotate((-cur.roll * Math.PI) / 180); g.fillStyle = Math.abs(cur.roll) > 45 ? WARN : ACC;
        g.beginPath(); g.moveTo(0, -RR + 0.4 * u); g.lineTo(-1.7 * u, -RR + 3.3 * u); g.lineTo(1.7 * u, -RR + 3.3 * u); g.closePath(); g.fill(); g.restore();
      }

      const tape = (left, value, step, label, unit, side, target) => {
        const th = R * 1.55; const tw = 13 * u; const top = cy - th / 2; const pps = th / 2 / (step * 5); const edge = side < 0 ? left + tw : left;
        g.save(); g.shadowBlur = 0; g.fillStyle = 'rgba(6,12,20,.45)'; g.fillRect(left, top, tw, th); g.beginPath(); g.rect(left, top, tw, th); g.clip();
        g.strokeStyle = FG; g.lineWidth = 0.25 * u; font(2.6, 500);
        for (let x = Math.floor((value - step * 6) / step) * step; x <= value + step * 6; x += step) {
          const y = cy - (x - value) * pps; const major = Math.round(x / step) % 2 === 0; line(edge, y, edge - (side < 0 ? 1 : -1) * (major ? 2 : 1.1) * u, y);
          if (major && Math.abs(y - cy) > 4.4 * u) text(String(Math.round(x * 10) / 10), side < 0 ? edge - 3 * u : edge + 3 * u, y, side < 0 ? 'right' : 'left');
        }
        if (Number.isFinite(target)) { const y = Math.max(top + u, Math.min(top + th - u, cy - (target - value) * pps)); g.fillStyle = '#4ade80'; g.beginPath(); g.moveTo(edge, y); g.lineTo(edge - side * -2.6 * u, y - 1.6 * u); g.lineTo(edge - side * -2.6 * u, y + 1.6 * u); g.fill(); }
        g.fillStyle = 'rgba(6,12,20,.88)'; g.strokeStyle = ACC; g.lineWidth = 0.3 * u; g.beginPath(); g.rect(left, cy - 2.9 * u, tw, 5.8 * u); g.fill(); g.stroke(); g.restore();
        font(3.7, 700); text(value.toFixed(Math.abs(value) < 100 ? 1 : 0), left + tw / 2, cy + 0.2 * u);
        font(2.3, 500); text(`${label} ${unit}`, left + (side < 0 ? 0 : tw), top - 2.4 * u, side < 0 ? 'left' : 'right', ACC);
      };
      const m = 3 * u; // kenar boşluğu
      const s = { v, m: Planner.S.last, d: FDX.src().d }; const val = (id) => FD.value(id, s);
      if (this.on('speed')) {
        const tgt = val('aspd_error'); const air = tg.airspeed;
        tape(m, cur.speed * units.speed.k, units.speed.k > 2 ? 2 : 1, t('hud.speed'), units.speed.unit, -1, Number.isFinite(tgt) && v && v.vehicle !== 'copter' && Number.isFinite(air) ? (air + tgt) * units.speed.k : NaN);
        font(2.5); text(`AS ${live && Number.isFinite(air) ? (air * units.speed.k).toFixed(1) : '—'}`, m, cy + R * 0.775 + 2.8 * u, 'left');
      }
      const ar = w - m - 13 * u - (this.on('vsi') ? 6.5 * u : 0);
      if (this.on('alt')) {
        const a = (num(cur.alt) + (this.cfg.asl && Number.isFinite(tg.altMsl) ? tg.altMsl - num(tg.altRel) : 0)) * units.alt.k; const e = val('alt_error');
        tape(ar, a, Math.abs(a) > 200 ? 20 : 5, this.cfg.asl ? 'ASL' : t('hud.alt'), units.alt.unit, 1, Number.isFinite(e) && v && v.armed ? a + e * units.alt.k : NaN);
      }
      if (this.on('vsi')) {
        const x = w - m - 4.5 * u; const vh = R * 0.775; const cl = Math.max(-1, Math.min(1, cur.climb / 6));
        g.strokeStyle = FG; g.lineWidth = 0.25 * u; line(x, cy - vh, x, cy + vh); for (const q of [-1, -0.5, 0, 0.5, 1]) line(x, cy + q * vh, x + 1.2 * u, cy + q * vh);
        g.strokeStyle = cl >= 0 ? ACC : WARN; g.lineWidth = 1.2 * u; line(x, cy, x, cy - cl * vh);
        font(2.5); text(`${cur.climb >= 0 ? '+' : ''}${(cur.climb * units.speed.k).toFixed(1)}`, w - m, cy + vh + 2.8 * u, 'right');
      }
      if (this.on('heading')) {
        const hw = Math.min(w * 0.62, 100 * u); const top = 2 * u; const th = 5.4 * u; const pd = hw / 110;
        g.save(); g.shadowBlur = 0; g.fillStyle = 'rgba(6,12,20,.45)'; g.fillRect(cx - hw / 2, top, hw, th); g.beginPath(); g.rect(cx - hw / 2, top, hw, th); g.clip(); g.strokeStyle = FG; g.lineWidth = 0.25 * u; font(2.6);
        for (let a = Math.floor((cur.heading - 60) / 5) * 5; a <= cur.heading + 60; a += 5) { const x = cx + (a - cur.heading) * pd; const n = ((a % 360) + 360) % 360; line(x, top + th, x, top + th - (n % 15 === 0 ? 1.6 : 0.8) * u); if (n % 90 === 0) text(this.card[n / 90] || '', x, top + 2 * u, 'center', ACC); else if (n % 30 === 0) text(String(n), x, top + 2 * u); }
        const mark = (b, col) => { if (!Number.isFinite(b)) return; const d = Math.max(-54, Math.min(54, FD.wrap180(b - cur.heading))); g.fillStyle = col; g.beginPath(); g.moveTo(cx + d * pd, top + th - 2.4 * u); g.lineTo(cx + d * pd - 1.2 * u, top + th); g.lineTo(cx + d * pd + 1.2 * u, top + th); g.fill(); };
        if (live) { mark(val('nav_bearing'), '#fb923c'); mark(val('target_bearing'), '#4ade80'); }
        g.restore();
        g.fillStyle = 'rgba(6,12,20,.88)'; g.fillRect(cx - 6 * u, top + th, 12 * u, 5 * u); font(3.4, 700); text(`${String(Math.round(cur.heading) % 360).padStart(3, '0')}°`, cx, top + th + 2.6 * u);
      }

      // köşe bilgileri: alt sol ve alt sağ satırlar (aşağıdan yukarı)
      const rowsL = []; const rowsR = [];
      if (this.on('battery')) { const p = tg.batteryPct; const cell = val('battery_cell'); const lowB = Number.isFinite(p) && p >= 0 && p < 25; rowsL.push([`${live && tg.voltage ? tg.voltage.toFixed(2) : '—'}V${cell ? ` (${cell.toFixed(2)})` : ''} ${Number.isFinite(tg.current) ? tg.current.toFixed(1) : '—'}A ${Number.isFinite(p) && p >= 0 ? p : '—'}%`, lowB ? BAD : FG]); }
      if (this.on('gps')) { const fx = num(tg.gpsFix); const f2 = val('gpsstatus2'); rowsR.push([`GPS ${tg.gpsFixName || '—'} ${Number.isFinite(tg.sats) ? tg.sats : '—'}${f2 ? ` · GPS2 ${num(val('satcount2'))}` : ''}`, fx >= 3 ? FG : WARN]); }
      if (this.on('home')) { const d = val('DistToHome'); rowsR.push([`${t('hud.home')} ${Kit.dist(d)}`, FG]); }
      if (this.on('wp')) { const n = val('wpno'); const d = val('wp_dist'); if (n !== undefined) rowsR.push([`WP ${n} · ${Kit.dist(d)}`, FG]); }
      if (this.on('throttle')) rowsL.push([`${t('tm.throttle')} ${Number.isFinite(tg.throttle) ? Math.round(tg.throttle) : '—'}%`, FG]);
      if (this.on('time')) { const x = Math.round(FDX.watch.stats.timeInAir); rowsL.push([`${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`, FG]); }
      if (this.on('wind')) { const d = val('wind_dir'); rowsR.push([`${t('fd.f.wind_vel')} ${d === undefined ? '—' : `${Math.round((d + 360) % 360)}° ${Kit.speed(val('wind_vel'))}`}`, FG]); }
      if (this.on('xtrack')) rowsR.push([`XT ${Kit.dist(val('xtrack_error'))}`, FG]);
      if (this.on('aoa')) { const a = val('AOA'); rowsL.push([`AOA ${a === undefined ? '—' : a.toFixed(1)}° SSA ${num(val('SSA')).toFixed(1)}°`, FG]); }
      for (const f of this.cfg.custom || []) { const x = FD.show(f, s, units); rowsL.push([`${FDX.label(f)} ${x.text}${x.unit}`, FG]); }
      font(2.7); const lh = Math.max(3.7 * u, 12 * dpr); const by = h - 3.2 * u;
      rowsL.forEach(([x, col], i) => text(x, m, by - i * lh, 'left', col)); rowsR.forEach(([x, col], i) => text(x, w - m, by - i * lh, 'right', col));
      if (this.on('mode')) { font(3.6, 700); text(live ? v.mode || '—' : t('fd.noLink'), cx, h - 3.6 * u - (this.on('health') ? 4.2 * u : 0), 'center', live ? ACC : WARN); }
      if (this.on('mode') && live) { font(4.4, 700); const a = v.armed; text(a ? t('dr.armed') : t('dr.disarmed'), cx, cy + R * 0.62, 'center', a ? BAD : FG); }
      if (this.on('health') && live) {
        const ekf = FD.ekfLevel(val('ekfstatus')); const vib = FD.vibeLevel(Math.max(num(val('vibex')), num(val('vibey')), num(val('vibez')))); const pre = FD.prearmState((Planner.S.last.get('SYS_STATUS') || {}).fields);
        const col = { ok: FG, warn: WARN, bad: BAD, '': '#94a3b8' }; font(2.6);
        text('EKF', cx - 13 * u, h - 3 * u, 'center', col[ekf]); text('VIBE', cx, h - 3 * u, 'center', col[vib]);
        text('PREARM', cx + 14 * u, h - 3 * u, 'center', v.armed || pre.ok ? FG : pre.known ? BAD : '#94a3b8');
      }
      if (this.on('message')) { const l = Planner.S.texts[Planner.S.texts.length - 1]; for (let i = Planner.S.texts.length - 1, q; i >= 0 && (q = Planner.S.texts[i]) && Date.now() - q.t < 10000; i--) if (q.severity <= 4) { this.message = q; break; } if (this.message && l && Date.now() - this.message.t < 10000) { font(3.2, 700); let s2 = this.message.text; while (s2.length > 4 && g.measureText(s2).width > w * 0.6) s2 = `${s2.slice(0, -2)}…`.replace('……', '…'); text(s2, cx, cy - R * 0.62, 'center', BAD); } }
    }
  }

  // HUD bölmesi: tuval + araç çubuğu + video + kayıt. → { destroy }
  FDX.mountHud = (host, ctx, { onSwap } = {}) => {
    const cfg = { items: {}, custom: [], fit: 'contain', asl: false, video: { type: 'none' } };
    for (const i of ITEMS) if (OFF.has(i)) cfg.items[i] = false;
    const save = () => ctx.save('fd.hud', cfg);
    host.innerHTML = `<canvas class="fd-hud-c"></canvas><div class="fd-hud-rec hidden"><i></i><span></span></div><div class="fd-hud-bar">
      <button class="icon-btn" data-a="video" title="${esc(t('fd.video'))}">${icon('video')}</button><button class="icon-btn" data-a="rec" title="${esc(t('fd.record'))}">${icon('record')}</button>
      <button class="icon-btn" data-a="snap" title="${esc(t('fd.snapshot'))}">${icon('camera')}</button><button class="icon-btn" data-a="cfg" title="${esc(t('fd.hudItems'))}">${icon('gear')}</button>
      ${onSwap ? `<button class="icon-btn" data-a="swap" title="${esc(t('fd.swap'))}">${icon('swap')}</button>` : ''}</div>`;
    const canvas = host.querySelector('canvas'); const hud = new Hud(canvas, cfg);
    const vid = document.createElement('video'); vid.muted = true; vid.playsInline = true; vid.autoplay = true;
    let stream = null; let rec = null; let gone = false; let decoding = false;

    // --- Video ---
    const stopVideo = () => { if (stream) for (const x of stream.getTracks()) x.stop(); stream = null; vid.srcObject = null; hud.frameSrc = null; ctx.svc('fdvideo').stop(); };
    const errText = (r) => tOpt(`fd.err.${r.error}`, ctx.err(r));
    async function startVideo(v, quiet = false) {
      stopVideo();
      if (v.type === 'camera') {
        try {
          const got = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(v.deviceId ? { deviceId: { exact: v.deviceId } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } } });
          if (gone) { for (const x of got.getTracks()) x.stop(); return false; }
          stream = got; vid.srcObject = got; await vid.play().catch(() => {}); hud.frameSrc = vid;
          return true;
        } catch (e) { if (!quiet) toast(t('fd.err.camera'), { type: 'err', sub: e.message }); return false; }
      }
      if (v.type === 'net') {
        const r = await ctx.svc('fdvideo').start(v.url);
        if (gone) { ctx.svc('fdvideo').stop(); return false; }
        if (!r.ok) { if (!quiet) toast(t('fd.err.video'), { type: 'err', sub: errText(r) }); return false; }
      }
      return true;
    }
    ctx.onSvc('fdvideo', 'frame', async (buf) => {
      if (decoding || cfg.video.type !== 'net') return;
      decoding = true;
      try { const b = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' })); if (cfg.video.type === 'net' && !gone) { const old = hud.frameSrc; hud.frameSrc = b; if (old && old.close) old.close(); } } catch { /* bozuk kare */ } finally { decoding = false; }
    });
    ctx.onSvc('fdvideo', 'ended', (d) => { hud.frameSrc = null; toast(t('fd.err.ended'), { type: 'err', sub: (d && d.detail) || '' }); });

    async function videoDialog() {
      let cams = [];
      try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { /* yok */ }
      const v = cfg.video;
      const r = await openModal({
        title: t('fd.video'), iconName: 'video', width: 520,
        body: `<div class="op-form"><div class="seg fd-seg" data-type>${['none', 'camera', 'net'].map((k) => `<button type="button" data-v="${k}" class="${v.type === k ? 'on' : ''}">${esc(t(`fd.video.${k}`))}</button>`).join('')}</div>
          <div class="field" data-for="camera"><label>${esc(t('fd.device'))}</label><select class="input" data-dev>${cams.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === v.deviceId ? 'selected' : ''}>${esc(d.label || `${t('fd.video.camera')} ${i + 1}`)}</option>`).join('') || `<option value="">${esc(t('fd.noCamera'))}</option>`}</select></div>
          <div class="field" data-for="net"><label>${esc(t('fd.address'))}</label><input class="input mono" data-url value="${esc(v.url || '')}" placeholder="http://192.168.1.10:8080/video"><small class="k-desc">${esc(t('fd.videoNote'))}</small></div>
          <div class="field" data-for="camera net"><label>${esc(t('fd.fit'))}</label><select class="input" data-fit><option value="contain" ${cfg.fit !== 'cover' ? 'selected' : ''}>${esc(t('fd.fit.contain'))}</option><option value="cover" ${cfg.fit === 'cover' ? 'selected' : ''}>${esc(t('fd.fit.cover'))}</option></select></div></div>`,
        buttons: [{ label: t('common.cancel'), value: null }, { label: t('common.ok'), cls: 'primary', onClick: (m) => ({ type: m.querySelector('[data-type] .on').dataset.v, deviceId: m.querySelector('[data-dev]').value, url: m.querySelector('[data-url]').value.trim(), fit: m.querySelector('[data-fit]').value }) }],
        onMount: (m) => {
          const show = () => { const k = m.querySelector('[data-type] .on').dataset.v; m.querySelectorAll('[data-for]').forEach((x) => x.classList.toggle('hidden', !x.dataset.for.split(' ').includes(k))); };
          m.querySelector('[data-type]').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; m.querySelectorAll('[data-type] button').forEach((x) => x.classList.toggle('on', x === b)); show(); };
          show();
        },
      });
      if (!r) return;
      cfg.fit = r.fit; cfg.video = { type: r.type, deviceId: r.deviceId, url: r.url }; save();
      await startVideo(cfg.video);
    }

    // --- Kayıt ve anlık görüntü ---
    const recEl = host.querySelector('.fd-hud-rec');
    async function toggleRec() {
      if (rec) { rec.stop(); return; }
      const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((x) => MediaRecorder.isTypeSupported(x));
      if (!type) { toast(t('fd.err.record'), { type: 'err' }); return; }
      const cs = canvas.captureStream(25); const chunks = []; const t0 = Date.now();
      rec = new MediaRecorder(cs, { mimeType: type, videoBitsPerSecond: 6e6 });
      const tick = setInterval(() => { recEl.querySelector('span').textContent = formatDuration(Date.now() - t0); }, 500);
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        clearInterval(tick); rec = null; recEl.classList.add('hidden'); host.querySelector('[data-a=rec]').classList.remove('active'); for (const x of cs.getTracks()) x.stop();
        const file = await window.api.saveFile({ name: `hud-${stamp()}.webm`, data: new Uint8Array(await new Blob(chunks).arrayBuffer()), filters: [{ name: 'WebM', extensions: ['webm'] }] });
        if (file) toast(t('common.savedFile'), { type: 'ok', sub: file });
      };
      rec.start(1000); recEl.querySelector('span').textContent = '0:00'; recEl.classList.remove('hidden'); host.querySelector('[data-a=rec]').classList.add('active');
    }
    const stamp = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[:T]/g, '-');
    async function snapshot() {
      const b = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      const file = await window.api.saveFile({ name: `hud-${stamp()}.png`, data: new Uint8Array(await b.arrayBuffer()), filters: [{ name: 'PNG', extensions: ['png'] }] });
      if (file) toast(t('common.savedFile'), { type: 'ok', sub: file });
    }

    // --- Öğeler ---
    async function configure() {
      await openModal({
        title: t('fd.hudItems'), iconName: 'gear', width: 520,
        body: `<div class="fd-checks">${ITEMS.map((i) => `<label class="k-switch"><input type="checkbox" data-i="${i}" ${hud.on(i) ? 'checked' : ''}><i></i><span>${esc(t(`fd.hud.${i}`))}</span></label>`).join('')}<label class="k-switch"><input type="checkbox" data-asl ${cfg.asl ? 'checked' : ''}><i></i><span>${esc(t('fd.asl'))}</span></label></div>
          <div class="fd-sub">${esc(t('fd.hudCustom'))}</div><div class="chips" data-cust></div>
          <div class="field fd-gap"><label>${esc(t('fd.cells'))}</label><input class="input" type="number" min="0" max="24" data-cells value="${FDX.watch.cells}"></div>`,
        buttons: [{ label: t('common.close'), cls: 'primary', value: true }],
        onMount: (m) => {
          m.querySelectorAll('[data-i]').forEach((x) => { x.onchange = () => { cfg.items[x.dataset.i] = x.checked; save(); }; });
          m.querySelector('[data-asl]').onchange = (e) => { cfg.asl = e.target.checked; save(); };
          m.querySelector('[data-cells]').onchange = (e) => { FDX.watch.cells = Math.max(0, Math.min(24, Math.round(Number(e.target.value) || 0))); ctx.save('fd.cells', FDX.watch.cells); };
          const cu = m.querySelector('[data-cust]');
          const draw = () => { cu.innerHTML = cfg.custom.map((f, i) => `<button type="button" class="chip" data-x="${i}">${esc(FDX.label(f))} ${icon('x')}</button>`).join(''); cu.appendChild(Kit.btn(t('common.new'), { icon: 'plus', cls: 'sm' }, async () => { const f = await FDX.pickField(t('fd.pickField')); if (f && !cfg.custom.includes(f)) { cfg.custom.push(f); save(); draw(); } })); };
          cu.onclick = (e) => { const b = e.target.closest('[data-x]'); if (b) { cfg.custom.splice(Number(b.dataset.x), 1); save(); draw(); } };
          draw();
        },
      });
    }

    // Kamera izleme: tıklanan görüntü noktası (0…1) CAMERA_TRACK_POINT ile bildirilir
    const camCaps = () => num(((ctx.last('CAMERA_INFORMATION') || {}).fields || {}).flags);
    host.oncontextmenu = (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect(); const s = canvas.width / r.width; const vr = hud.videoRect(canvas.width, canvas.height);
      const px = vr ? ((e.clientX - r.left) * s - vr.x) / vr.w : -1; const py = vr ? ((e.clientY - r.top) * s - vr.y) / vr.h : -1;
      const canTrack = vr && (camCaps() & 512) && px >= 0 && px <= 1 && py >= 0 && py <= 1;
      contextMenu(e.clientX, e.clientY, [
        { label: t('fd.video'), icon: 'video', action: videoDialog }, { label: rec ? t('fd.recordStop') : t('fd.record'), icon: rec ? 'stop' : 'record', action: toggleRec }, { label: t('fd.snapshot'), icon: 'camera', action: snapshot },
        ...(canTrack ? [{ label: t('fd.track'), icon: 'crosshair', action: async () => Kit.done(await ctx.command('CAMERA_TRACK_POINT', [px, py, 0.05])) }, { label: t('fd.trackStop'), icon: 'x', action: async () => Kit.done(await ctx.command('CAMERA_STOP_TRACKING', [])) }] : []), '-',
        { label: t('fd.hud.sky'), icon: hud.on('sky') ? 'check' : 'image', action: () => { cfg.items.sky = !hud.on('sky'); save(); } }, { label: t('fd.asl'), icon: cfg.asl ? 'check' : 'altitude', action: () => { cfg.asl = !cfg.asl; save(); } }, { label: t('fd.hudItems'), icon: 'gear', action: configure },
        ...(onSwap ? [{ label: t('fd.swap'), icon: 'swap', action: onSwap }] : []),
      ]);
    };
    host.querySelector('.fd-hud-bar').onclick = (e) => { const b = e.target.closest('[data-a]'); if (b) ({ video: videoDialog, rec: toggleRec, snap: snapshot, cfg: configure, swap: onSwap })[b.dataset.a](); };
    if (onSwap) canvas.ondblclick = onSwap;

    ctx.load('fd.hud').then((d) => { if (!d || gone) return; Object.assign(cfg, d, { items: { ...cfg.items, ...(d.items || {}) }, custom: Array.isArray(d.custom) ? d.custom : [], video: d.video || { type: 'none' } }); if (cfg.video.type !== 'none') startVideo(cfg.video, true); });
    return { cfg, hud, destroy() { gone = true; if (rec) rec.stop(); hud.destroy(); stopVideo(); } };
  };
})();
