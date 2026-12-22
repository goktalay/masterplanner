'use strict';

// Betiklerin/eklentilerin çağırdığı işlemler (ana süreç). Adlar Mission Planner betik nesnelerine göredir (Script.cs, CurrentState).
const { overrideFields, releaseFields } = require('./stick');
const { aim } = require('./tracker');
const MISSION = require('../mav/mission');

const n = (v) => (Number.isFinite(v) ? v : 0);
function csOf(v) {
  const t = (v && v.telemetry) || {}; const home = { lat: n(t.homeLat), lon: n(t.homeLon), alt: n(t.homeAlt) }; const a = home.lat && t.lat ? aim(home, { lat: t.lat, lon: t.lon, alt: n(t.altMsl) }) : { az: 0, el: 0, dist: 0 };
  const o = { roll: n(t.roll), pitch: n(t.pitch), yaw: n(t.heading ?? t.yaw), lat: n(t.lat), lng: n(t.lon), alt: n(t.altRel), altasl: n(t.altMsl), vx: n(t.vx), vy: n(t.vy), vz: n(t.vz), groundspeed: n(t.groundspeed), airspeed: n(t.airspeed), climbrate: n(t.climb), verticalspeed: n(t.climb), ch3percent: n(t.throttle),
    battery_voltage: n(t.voltage), current: n(t.current), battery_remaining: n(t.batteryPct), satcount: n(t.sats), gpsstatus: n(t.gpsFix), gpshdop: n(t.hdop), rssi: n(t.rssi), wp_dist: n(t.wpDist), nav_bearing: n(t.navBearing), wpno: n(v && v.missionState && v.missionState.current),
    DistToHome: a.dist, AZToMAV: a.az, ELToMAV: a.el, HomeAlt: home.alt, HomeLat: home.lat, HomeLng: home.lon, armed: !!(v && v.armed), mode: (v && v.mode) || '', sysid: (v && v.sysid) || 0, compid: (v && v.compid) || 0, firmware: (v && v.firmware) || '', vehicle: (v && v.vehicle) || '', connected: !!(v && v.linked) };
  (t.rc || []).slice(0, 18).forEach((x, i) => { o[`ch${i + 1}in`] = n(x); }); (t.servo || []).slice(0, 16).forEach((x, i) => { o[`ch${i + 1}out`] = n(x); });
  for (let i = 1; i <= 16; i++) { if (!(`ch${i}in` in o)) o[`ch${i}in`] = 0; if (!(`ch${i}out` in o)) o[`ch${i}out`] = 0; }
  return o;
}

// ctx: hizmet bağlamı, key: kalıcı veri alanı
function createApi(ctx, key = 'script') {
  const s = ctx.session; let cut = Date.now(); let rc = null; let stopped = false; const last = new Map();
  const texts = () => s.texts.filter((m) => m.t >= cut).map((m) => m.text);
  const onMsg = (m) => last.set(m.name, m.fields); s.on('message', onMsg);
  const veh = () => { const v = ctx.vehicle(); if (!v || !v.ready) throw new Error('not_connected'); if (s.replay) throw new Error('replay'); return v; };
  const good = (r) => { if (r && r.ok === false) throw new Error(r.resultName || r.error || 'failed'); return true; };
  const release = () => { if (!rc) return; rc = null; const v = ctx.vehicle(); if (v && v.ready) for (let i = 0; i < 3; i++) setTimeout(() => v.send('RC_CHANNELS_OVERRIDE', releaseFields()), i * 20); };
  const link = (id) => { const x = ctx.sessions().find((y) => y.id === id || y.name === id); if (!x || !x.session.vehicle) throw new Error('not_connected'); return x.session.vehicle; };
  const M = {
    cs: () => csOf(ctx.vehicle()), messages: texts, clearMessages: () => { cut = Date.now(); },
    params: () => { const v = ctx.vehicle(); return v ? Object.fromEntries(v.getParams().map((p) => [p.name, p.value])) : {}; },
    getParam: (name) => { const v = ctx.vehicle(); const p = v && v.getParams().find((x) => x.name === name); return p ? p.value : null; },
    setParam: async (name, val) => good(await veh().setParam(String(name), Number(val))), setMode: async (m) => good(await veh().setMode(m)), arm: async (on, force) => good(await veh().arm(on, force)),
    command: async (id, p, int) => good(await veh().command(Number(id), p.map(Number), int ? { int: { frame: 3 } } : {})),
    send: (name, f) => good(veh().send(String(name), f)), write: (b) => { if (!veh().writeRaw(Buffer.from(b))) throw new Error('not_connected'); return true; }, last: (name) => last.get(name) || null,
    goto: async (la, lo, al) => good(await veh().goto(la, lo, al)), getMission: async () => { const r = await veh().downloadMission(); good(r); return ((veh().mission || {}).items || []).map((i) => ({ type: i.type, command: i.type === 'cmd' ? i.p.command : (MISSION.TYPES[i.type] || {}).cmd, lat: i.lat, lng: i.lon, alt: i.alt, frame: i.frame, p: i.p })); }, setMission: async (l) => good(await veh().uploadMission({ ...(veh().mission || {}), items: l.map((w) => ({ type: 'cmd', lat: w.lat ?? null, lon: w.lng ?? w.lon ?? null, alt: w.alt ?? 0, frame: w.frame || (w.command >= 90 && w.lat === undefined ? 'mission' : 'rel'), p: { command: w.command, p1: w.p1 ?? 0, p2: w.p2 ?? 0, p3: w.p3 ?? 0, p4: w.p4 ?? 0, p5: w.p5 ?? 0, p6: w.p6 ?? 0 } })) })),
    waitFor: async (m, ms) => { const end = Date.now() + Number(ms); for (;;) { if (stopped) return false; if (texts().some((x) => x.includes(m))) return true; if (Date.now() >= end) return false; await new Promise((r) => setTimeout(r, 20)); } },
    sendRC: async (ch, pwm, now) => { const c = Number(ch); if (!(c >= 1 && c <= 18)) throw new Error('channel'); const v = veh(); rc = rc || Array(18).fill(null); rc[c - 1] = Number(pwm); if (now) { v.send('RC_CHANNELS_OVERRIDE', overrideFields(rc)); await new Promise((r) => setTimeout(r, 20)); if (rc) v.send('RC_CHANNELS_OVERRIDE', overrideFields(rc)); } return true; },
    releaseRC: () => { release(); return true; },
    load: (k) => (ctx.load(`tl-${key}`, {}) || {})[k] ?? null, save: (k, val) => { const o = ctx.load(`tl-${key}`, {}) || {}; o[k] = val; ctx.save(`tl-${key}`, o); return true; },
    links: () => ctx.sessions().map((x) => ({ id: x.id, name: x.name, online: x.session.status === 'online', self: x.id === ctx.connId, cs: csOf(x.session.vehicle) })), sendTo: (id, name, f) => good(link(id).send(name, f)), forward: (id, raw) => link(id).writeRaw(Buffer.from(raw, 'hex')),
  };
  return { handle: async (m, a) => { if (!Object.prototype.hasOwnProperty.call(M, m)) throw new Error('unsupported'); return M[m](...a); }, dispose: () => { stopped = true; s.off('message', onMsg); release(); } };
}
module.exports = { csOf, createApi };
