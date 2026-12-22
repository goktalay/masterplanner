'use strict';

// Oyun kumandası (Joystick/): pencere ham eksen/düğme yollar, kanal hesabı ve gönderim burada yapılır.
// Güvenlik: girdi 600 ms kesilirse, kumanda çıkarsa ya da pencere kapanırsa kanal devralma bırakılır (ReleaseRC, 9 kez).
const K = require('../tl/stick');
const { newpos } = require('../tl/geo');

const LOST = 600;
module.exports = {
  name: 'tlstick',
  create(ctx) {
    const store = () => ctx.load('tl-stick', {}) || {}; const safe = (id) => String(id || 'default').slice(0, 120);
    let cfg = K.defConfig(); let mixer = new K.Mixer(cfg); let id = ''; let on = false; let last = 0; let input = null; let prev = null; let sentAt = 0; let mount = null; let out = []; let relTimer = null; let shown = 0;
    const veh = () => { const v = ctx.vehicle(); return v && v.ready && !ctx.session.replay ? v : null; };
    const limits = (ch) => { const v = ctx.vehicle(); const g = (n, d) => { const p = v && v.params.get(n); return p ? Number(p.value) : d; }; return { min: g(`RC${ch}_MIN`, 1000), max: g(`RC${ch}_MAX`, 2000), trim: g(`RC${ch}_TRIM`, 1500) }; };
    const emit = (reason) => ctx.emit('state', { on, id, reason: reason || '' });
    function release() { clearInterval(relTimer); let n = 0; const fire = () => { const v = veh(); if (v) v.send('RC_CHANNELS_OVERRIDE', K.releaseFields()); if (++n >= 9) clearInterval(relTimer); }; fire(); relTimer = setInterval(fire, 20); }
    function off(reason) { if (!on) return; on = false; prev = null; if (cfg.protocol === 'rc') release(); emit(reason); }
    const onMsg = (m) => { const v = ctx.vehicle(); if (!v || m.sysid !== v.sysid) return; if (m.name === 'MOUNT_STATUS') mount = { pitch: m.fields.pointing_a / 100, yaw: m.fields.pointing_c / 100, body: true }; else if (m.name === 'GIMBAL_DEVICE_ATTITUDE_STATUS') { const [w, x, y, z] = m.fields.q; mount = { pitch: (Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))) * 180) / Math.PI, yaw: (Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * 180) / Math.PI, body: !(m.fields.flags & 16) }; } };
    ctx.session.on('message', onMsg);

    async function press(b, down) {
      if (b.fn === 'axis1' || b.fn === 'axis2') { mixer.custom[b.fn === 'axis1' ? 0 : 1] = down ? b.p2 : b.p1; return; }
      const v = veh(); if (!v || (!down && b.fn !== 'relay')) return; let r;
      const cmd = (n, p) => v.command(n, p, { retries: 1 });
      switch (b.fn) {
        case 'mode': r = await v.setMode(b.mode); break;
        case 'arm': r = await v.arm(true); break; case 'disarm': r = await v.arm(false); break;
        case 'takeoff': r = await v.setMode('GUIDED'); if (r.ok) r = await cmd(22, [0, 0, 0, 0, 0, 0, v.vehicle === 'copter' ? 2 : 20]); break;
        case 'relay': r = await cmd(181, [b.p1, down ? 1 : 0]); break; case 'repeatRelay': r = await cmd(182, [b.p1, b.p2, b.p3]); break;
        case 'servo': r = await cmd(183, [b.p1, b.p2]); break; case 'repeatServo': r = await cmd(184, [b.p1, b.p2, b.p3, b.p4]); break;
        case 'camera': r = await cmd(203, [0, 0, 0, 0, 1]); break;
        case 'mountMode': { const n = ['MNT1_DEFLT_MODE', 'MNT_DEFLT_MODE', 'MNT_MODE'].find((x) => v.params.has(x)); r = n ? await v.setParam(n, b.p1) : { ok: false, error: 'tl_no_param', detail: 'MNT1_DEFLT_MODE' }; break; }
        case 'panStab': { const p = v.params.get('MNT_STAB_PAN'); r = p ? await v.setParam('MNT_STAB_PAN', p.value > 0 ? 0 : 1) : { ok: false, error: 'tl_no_param', detail: 'MNT_STAB_PAN' }; break; }
        case 'mountCenter': r = await cmd(205, [0, 0, 0, 0, 0, 0, 2]); break;
        case 'gimbalPoint': { // gimbalın baktığı yer (düz zemin varsayımıyla) ilgi noktası yapılır
          const t = v.telemetry; if (!mount || !(mount.pitch < -5) || !Number.isFinite(t.lat) || !(t.altRel > 0)) { r = { ok: false, error: 'tl_no_gimbal' }; break; }
          const p = newpos(t, (mount.body ? t.heading || 0 : 0) + mount.yaw, t.altRel / Math.tan((-mount.pitch * Math.PI) / 180)); r = await v.command(201, [0, 0, 0, 0, p.lat, p.lon, 0], { int: { frame: 3 } }); break; }
        default: return;
      }
      ctx.emit('fn', { fn: b.fn, ok: !!(r && r.ok), error: r && r.error, detail: (r && (r.resultName || r.detail)) || '', mode: b.mode });
    }
    const loop = setInterval(() => {
      if (!on) return; const now = Date.now();
      if (now - last > LOST) { off('lost'); return; }
      if (!input || now - sentAt < 1000 / cfg.hz - 5) return; sentAt = now;
      const v = veh(); if (!v) return;
      const ch = out; if (cfg.protocol === 'manual') { let bits = 0; input.buttons.slice(0, 16).forEach((x, i) => { if (x) bits |= 1 << i; }); v.send('MANUAL_CONTROL', { target: v.sysid, ...K.manualFields(ch, bits) }); } else if (ch.some((x) => x !== null)) v.send('RC_CHANNELS_OVERRIDE', K.overrideFields(ch));
    }, 10);
    const linkOff = () => off('offline'); ctx.session.on('offline', linkOff);
    return {
      methods: {
        // Her kumanda için ayrı ayar saklanır
        get(gid) { const s = store(); id = safe(gid); cfg = K.cleanConfig({ ...(s[id] || {}), id }); mixer.set(cfg, limits); for (const b of cfg.buttons) if (b.fn === 'axis1' || b.fn === 'axis2') mixer.custom[b.fn === 'axis1' ? 0 : 1] = b.p1; return { ok: true, cfg, on, saved: !!s[id], limits: Array.from({ length: K.CHANNELS }, (_, i) => limits(i + 1)) }; },
        set(c) { const was = cfg.protocol; cfg = K.cleanConfig({ ...c, id }); mixer.set(cfg, limits); const s = store(); s[id] = cfg; ctx.save('tl-stick', s); if (on && was === 'rc' && cfg.protocol !== 'rc') release(); for (const b of cfg.buttons) if (b.fn === 'axis1' || b.fn === 'axis2') mixer.custom[b.fn === 'axis1' ? 0 : 1] = b.p1; return { ok: true, cfg }; },
        enable() { if (!veh()) return { ok: false, error: 'not_connected' }; if (Date.now() - last > LOST) return { ok: false, error: 'tl_no_stick' }; if (!cfg.channels.some((c) => c.axis !== 'none') && !cfg.buttons.length) return { ok: false, error: 'tl_no_axis' }; clearInterval(relTimer); on = true; prev = null; emit(); return { ok: true }; },
        disable() { off('user'); },
        state: () => ({ ok: true, on, id }),
        // Pencereden ~50 ms'de bir; { id, axes, values, buttons, hat, dt }
        input(i) {
          if (safe(i.id) !== id) return { ok: true }; const now = Date.now(); const dt = last ? Math.min(200, now - last) : 50; last = now;
          input = { axes: (i.axes || []).map(Number), values: (i.values || []).map(Number), buttons: (i.buttons || []).map(Boolean), hat: (i.hat || [0, 0]).map(Number) };
          mixer.tick(input, dt); out = mixer.channels(input);
          if (on) { if (prev) for (const b of cfg.buttons) { const d = !!input.buttons[b.btn]; if (d !== !!prev[b.btn]) press(b, d).catch((e) => ctx.emit('fn', { fn: b.fn, ok: false, error: 'error', detail: e.message })); } prev = input.buttons; }
          if (now - shown > 80) { shown = now; ctx.emit('out', { ch: out, on }); }
          return { ok: true };
        },
        lost() { off('lost'); last = 0; },
      },
      dispose() { clearInterval(loop); ctx.session.off('message', onMsg); ctx.session.off('offline', linkOff); if (on && cfg.protocol === 'rc') { const v = veh(); if (v) for (let i = 0; i < 3; i++) v.send('RC_CHANNELS_OVERRIDE', K.releaseFields()); } on = false; clearInterval(relTimer); },
    };
  },
};
