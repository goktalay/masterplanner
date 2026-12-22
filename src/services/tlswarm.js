'use strict';

// Sürü: Formation (FormationControl), Follow Path (FollowPathControl), Sequence (LayoutEditor), WaypointLeader.
// Birim = açık bir araç penceresindeki bir sistem kimliği: `${bağlantı}:${sysid}`
const S = require('../tl/swarm');
const { Convoy } = require('../tl/convoy');
const { guidedMessage } = require('../tl/guided');
const { wrap180, offset } = require('../tl/geo');
const { MavVehicle } = require('../mav/vehicle');

// Araç türüne göre kip tablosu (aynı hattaki başka sistem kimlikleri için)
const modesOf = (p) => MavVehicle.prototype.modes.call(Object.assign(Object.create(MavVehicle.prototype), { firmware: p.autopilot === 12 ? 'px4' : 'ardupilot', mavType: p.type, vehicle: p.vehicle }));

module.exports = {
  name: 'tlswarm',
  create(ctx) {
    const key = 'tl-swarm'; const seen = new Map(); const hooks = new Map();
    let st = { leader: '', offsets: {}, gap: 2, gimbal: false, takeoffAlt: 5, seq: { layouts: [], steps: [] }, convoy: { separation: 5, lead: 20, offPathTrigger: 10, altSep: 2, altInterleave: false, v: false, wpnavAccel: 1 }, ground: '', ...(ctx.load(key, {}) || {}) };
    let mode = 'idle'; let trail = new S.Trail(); let convoy = null; let step = 0; let origin = null; let sent = 0; const pids = new Map(); const accel0 = new Map(); let note = ''; const save = () => ctx.save(key, st);
    // Diğer araçların yuvarlanma/sapma ve hızları (peerList'te yok)
    function hook() {
      const now = new Set();
      for (const s of ctx.sessions()) { now.add(s.session); if (hooks.has(s.session)) continue; const f = (m) => { const k = `${s.id}:${m.sysid}`; if (m.name === 'ATTITUDE') { const e = seen.get(k) || {}; e.roll = (m.fields.roll * 180) / Math.PI; e.pitch = (m.fields.pitch * 180) / Math.PI; e.yaw = (m.fields.yaw * 180) / Math.PI; seen.set(k, e); } else if (m.name === 'COMMAND_ACK' && m.fields.result !== 0 && m.fields.result !== 5) { const e = seen.get(k) || {}; e.nak = [m.fields.command, m.fields.result, Date.now()]; seen.set(k, e); } }; s.session.on('message', f); hooks.set(s.session, f); }
      for (const [s, f] of hooks) if (!now.has(s)) { s.off('message', f); hooks.delete(s); }
    }
    function modeName(v, p) { if (p.sysid === v.sysid) return v.mode || ''; const m = modesOf(p).find((x) => x.id === p.customMode); return m ? m.name : ''; }
    function units() {
      hook(); const out = []; const now = Date.now();
      for (const s of ctx.sessions()) {
        const v = s.session.vehicle; if (!v || !v.ready || s.session.replay) continue;
        for (const p of v.peerList()) {
          if (p.autopilot === 8 || now - p.lastSeen > 10000) continue; const id = `${s.id}:${p.sysid}`; const e = seen.get(id) || {}; const self = p.sysid === v.sysid;
          out.push({ id, conn: s.id, name: s.name, sysid: p.sysid, compid: p.compid, vehicle: self ? v.vehicle : p.vehicle, armed: !!p.armed, mode: modeName(v, p), lat: p.lat, lon: p.lon, alt: p.altRel, altMsl: p.altMsl, vx: p.vx || 0, vy: p.vy || 0, vz: p.vz || 0, yaw: Number.isFinite(p.heading) ? p.heading : e.yaw || 0, roll: e.roll || 0, groundspeed: Math.hypot(p.vx || 0, p.vy || 0), pos: Number.isFinite(p.lat) && Number.isFinite(p.lon) && !!(p.lat || p.lon), v, nak: e.nak });
        }
      }
      return out;
    }
    const plain = (u) => { const { v, ...r } = u; return { ...r, own: v.sysid === u.sysid, offset: st.offsets[u.id] || null, leader: u.id === st.leader, ground: u.id === st.ground }; };
    const send = (u, name, f) => { const r = u.v.send(name, { target_system: u.sysid, target_component: u.compid, ...f }); if (r.ok) sent++; return r; };
    const cmd = (u, id, p) => send(u, 'COMMAND_LONG', { command: id, confirmation: 0, ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`param${i + 1}`, p[i] || 0])) });
    const goto = (u, p) => { const m = guidedMessage(u, p); if (m) send(u, m[0], m[1]); };
    async function setMode(u, name) { if (u.v.sysid === u.sysid) return u.v.setMode(name); const m = modesOf(u.v.peers.get(u.sysid) || {}).find((x) => x.name === name); if (!m) return { ok: false, error: 'unsupported', detail: `${u.name} ${u.sysid}` }; return cmd(u, 176, [1, m.id]); }
    function formation(all) {
      const l = all.find((u) => u.id === st.leader); if (!l || !l.pos) { note = 'leader'; return; } note = '';
      for (const u of all) {
        if (u.id === l.id || !u.pos) continue; const o = st.offsets[u.id]; if (!o) continue; const t = S.target(l, o);
        if (u.vehicle === 'plane' || u.vehicle === 'vtol') {
          if (!u.armed || u.mode !== 'GUIDED') continue; if (!pids.has(u.id)) pids.set(u.id, S.planeState());
          const a = S.plane(l, u, t, o.x, pids.get(u.id)); send(u, 'SET_ATTITUDE_TARGET', { time_boot_ms: 0, type_mask: a.type_mask, q: a.q, body_roll_rate: 0, body_pitch_rate: 0, body_yaw_rate: 0, thrust: a.thrust }); continue;
        }
        goto(u, { ...t, vx: l.vx, vy: l.vy, vz: l.vz });
        if (st.gimbal) cmd(u, 205, [45, 0, l.yaw, 0, 0, 0, 2]); else if (Math.abs(wrap180(u.yaw - l.yaw)) > 3) cmd(u, 115, [l.yaw, 100, 0, 0]);
      }
    }
    function followPath(all) { const l = all.find((u) => u.id === st.leader); if (!l || !l.pos) { note = 'leader'; return; } note = ''; trail.gap = st.gap; trail.add(l); const p = trail.plan(); all.filter((u) => u.id !== l.id && u.pos).sort((a, b) => a.sysid - b.sysid).forEach((u, i) => { if (p[i]) goto(u, p[i]); }); }
    const act = (all) => (id, what, d) => {
      const u = all.find((x) => x.id === id); if (!u) return;
      if (what === 'go') goto(u, d); else if (what === 'mode') setMode(u, d); else if (what === 'arm') cmd(u, 400, [1]); else if (what === 'takeoff') cmd(u, 22, [0, 0, 0, 0, 0, 0, d]);
      else if (what === 'accel' || what === 'rtlalt') { if (u.v.sysid !== u.sysid) return; const names = what === 'accel' ? [['WPNAV_ACCEL', 100], ['WP_ACC', 1]] : [['RTL_ALT', 1], ['RTL_ALT_M', 1]]; const n = names.find((x) => u.v.params.has(x[0])); if (!n) return; const k = `${id}|${n[0]}`; if (!accel0.has(k)) accel0.set(k, u.v.params.get(n[0]).value); const val = d === null ? accel0.get(k) : d * n[1]; u.v.setParam(n[0], val); }
    };
    const restore = () => { const all = units(); for (const [k, v] of accel0) { const [id, n] = k.split('|'); const u = all.find((x) => x.id === id); if (u) u.v.setParam(n, v); } accel0.clear(); };
    const stop = () => { if (convoy) { convoy.stop(); convoy = null; restore(); } mode = 'idle'; note = ''; pids.clear(); };
    let last = 0;
    const loop = setInterval(() => { if (mode === 'idle') return; const now = Date.now(); if (now - last < 90) return; last = now; const all = units(); try { if (mode === 'formation') formation(all); else if (mode === 'path') followPath(all); else if (mode === 'convoy' && convoy) { convoy.act = act(all); convoy.tick(all.filter((u) => u.pos), now); note = convoy.note; if (convoy.state === 'idle') stop(); } } catch (e) { console.error('[tlswarm]', e.message); } }, 50);
    const view = () => ({ ok: true, units: units().map(plain), st: { ...st }, mode, phase: convoy ? convoy.state : '', note, sent, step, path: mode === 'path' ? trail.plan() : [], targets: targets() });
    function targets() { const all = units(); const l = all.find((u) => u.id === st.leader); if (!l || !l.pos) return []; return Object.entries(st.offsets).filter(([id]) => id !== l.id && all.some((u) => u.id === id)).map(([id, o]) => ({ id, ...S.target(l, o) })); }
    const push = setInterval(() => ctx.emit('state', view()), 400);
    return {
      methods: {
        state: view,
        setLeader(id) { const all = units(); if (!all.some((u) => u.id === id)) return { ok: false, error: 'not_found' }; if (st.leader !== id && mode !== 'idle') return { ok: false, error: 'tl_running' }; st.offsets = S.rebase(st.offsets, id); st.leader = id; all.forEach((u, i) => { if (u.id !== id && !st.offsets[u.id]) st.offsets[u.id] = { x: i || all.length, y: 0, z: 0 }; }); st.offsets[id] = { x: 0, y: 0, z: 0 }; save(); return view(); },
        setOffset(id, o) { const c = (v, m) => Math.min(m, Math.max(-m, Number(v))); const n = { x: c(o.x, 5000), y: c(o.y, 5000), z: c(o.z, 1000) }; if (Object.values(n).some(Number.isNaN)) return { ok: false, error: 'invalid' }; if (id === st.leader) return { ok: false, error: 'invalid' }; st.offsets[id] = n; save(); return { ok: true, offset: n }; },
        // Haritada bırakılan noktayı ofsete çevirir
        dropAt(id, lat, lon) { const l = units().find((u) => u.id === st.leader); if (!l || !l.pos || id === l.id) return { ok: false, error: 'tl_no_leader' }; const o = S.offsetOf(l, { lat, lon, alt: l.alt }); st.offsets[id] = { x: Math.round(o.x * 10) / 10, y: Math.round(o.y * 10) / 10, z: (st.offsets[id] || {}).z || 0 }; save(); return { ok: true, offset: st.offsets[id] }; },
        capture() { const all = units(); const l = all.find((u) => u.id === st.leader); if (!l || !l.pos) return { ok: false, error: 'tl_no_leader' }; let n = 0; for (const u of all) { if (u.id === l.id || !u.pos) continue; const o = S.offsetOf(l, u); if (Math.hypot(o.x, o.y) >= 200) continue; st.offsets[u.id] = { x: Math.round(o.x * 10) / 10, y: Math.round(o.y * 10) / 10, z: Math.round(o.z * 10) / 10 }; n++; } save(); return { ok: true, n }; },
        options(o) { if (o.gap !== undefined) st.gap = Math.max(0.5, Number(o.gap) || 2); if (o.gimbal !== undefined) st.gimbal = !!o.gimbal; if (o.takeoffAlt !== undefined) st.takeoffAlt = Math.min(500, Math.max(1, Number(o.takeoffAlt) || 5)); if (o.ground !== undefined) st.ground = String(o.ground); if (o.convoy) { const n = { ...st.convoy, ...o.convoy }; for (const k of ['separation', 'lead', 'offPathTrigger', 'altSep', 'wpnavAccel']) { n[k] = Number(n[k]); if (!(n[k] > 0)) return { ok: false, error: 'invalid', detail: k }; } st.convoy = n; } save(); return { ok: true }; },
        start(m) {
          stop(); const all = units(); const l = all.find((u) => u.id === st.leader); if (!l) return { ok: false, error: 'tl_no_leader' }; if (!l.pos) return { ok: false, error: 'tl_no_pos' }; if (all.length < 2) return { ok: false, error: 'tl_one' }; sent = 0;
          if (m === 'convoy') {
            const g = all.find((u) => u.id === st.ground && u.id !== l.id); if (!g) return { ok: false, error: 'tl_no_ground' }; const mi = l.v.sysid === l.sysid && l.v.mission; const t = l.v.telemetry; if (!mi || !mi.items || !mi.items.length || !Number.isFinite(t.homeLat)) return { ok: false, error: 'tl_no_path' };
            const wps = [{ lat: t.homeLat, lon: t.homeLon, alt: 0 }, ...mi.items.filter((i) => ['waypoint', 'spline'].includes(i.type)).map((i) => ({ command: i.type === 'spline' ? 82 : 16, lat: i.lat, lon: i.lon, alt: i.alt }))];
            const c = new Convoy(st.convoy, act(all)); const bad = c.start(wps, all, l.id, g.id); if (bad) return { ok: false, error: bad }; convoy = c; for (const u of all) if (u.id !== g.id) act(all)(u.id, 'rtlalt', 0); mode = 'convoy'; return { ok: true };
          }
          if (m === 'path') trail = new S.Trail(st.gap); mode = m === 'path' ? 'path' : 'formation'; return { ok: true };
        },
        stop: () => { stop(); },
        // Lider dışındakilere (ya da seçilenlere) toplu iş
        async action(what, ids) {
          const list = units().filter((u) => (ids && ids.length ? ids.includes(u.id) : u.id !== st.leader)); if (!list.length) return { ok: false, error: 'tl_one' }; const bad = [];
          await Promise.all(list.map(async (u) => { let r; if (what === 'arm' || what === 'disarm') r = u.v.sysid === u.sysid ? await u.v.arm(what === 'arm') : cmd(u, 400, [what === 'arm' ? 1 : 0]); else if (what === 'takeoff') { r = await setMode(u, 'GUIDED'); if (r.ok) r = u.v.sysid === u.sysid ? await u.v.command(22, [0, 0, 0, 0, 0, 0, st.takeoffAlt]) : cmd(u, 22, [0, 0, 0, 0, 0, 0, st.takeoffAlt]); } else if (['LAND', 'GUIDED', 'AUTO', 'RTL'].includes(what)) r = await setMode(u, what); else r = { ok: false, error: 'unsupported' }; if (!r.ok) bad.push(`${u.name} #${u.sysid}: ${r.resultName || r.detail || r.error || ''}`); }));
          return bad.length ? { ok: false, error: 'tl_some', detail: bad.join(', ') } : { ok: true, n: list.length };
        },
        // ---- Sıra (Sequence) ----
        layoutSave(name) { const n = String(name || '').trim().slice(0, 60); if (!n) return { ok: false, error: 'tl_name' }; const all = units(); const l = all.find((u) => u.id === st.leader); if (!l) return { ok: false, error: 'tl_no_leader' }; const off = {}; for (const u of all) { const o = u.id === l.id ? { x: 0, y: 0, z: 0 } : st.offsets[u.id]; if (o) off[u.sysid] = { x: o.x, y: o.y, z: Math.max(0, (l.alt || 0) + (o.z || 0)) }; } st.seq.layouts = [...st.seq.layouts.filter((x) => x.Id !== n), { Id: n, DelayStart: 0, DelayEnd: 0, Offset: off }]; if (!st.seq.steps.includes(n)) st.seq.steps.push(n); save(); return { ok: true }; },
        layoutEdit(name, sysid, o) { const x = st.seq.layouts.find((l) => l.Id === name); if (!x) return { ok: false, error: 'not_found' }; const n = { x: Number(o.x), y: Number(o.y), z: Number(o.z) }; if (Object.values(n).some((v) => !Number.isFinite(v))) return { ok: false, error: 'invalid' }; x.Offset[sysid] = n; save(); return { ok: true }; },
        layoutRemove(name) { st.seq.layouts = st.seq.layouts.filter((x) => x.Id !== name); st.seq.steps = st.seq.steps.filter((x) => x !== name); step = 0; save(); return { ok: true }; },
        steps(list) { st.seq.steps = list.filter((n) => st.seq.layouts.some((l) => l.Id === n)).slice(0, 500); step = Math.min(step, st.seq.steps.length); save(); return { ok: true }; },
        // Sıradaki düzeni uygular: konumlar ilk adımdaki liderin yerine göre (doğu, kuzey, yükseklik)
        stepRun() { if (mode !== 'idle') return { ok: false, error: 'tl_running' }; const n = st.seq.steps[step]; const l = st.seq.layouts.find((x) => x.Id === n); if (!l) return { ok: false, error: 'tl_no_step' }; const all = units(); const lead = all.find((u) => u.id === st.leader) || all[0]; if (!origin) { if (!lead || !lead.pos) return { ok: false, error: 'tl_no_pos' }; origin = { lat: lead.lat, lon: lead.lon }; } const act2 = all.filter((u) => l.Offset[u.sysid]); if (!act2.length) return { ok: false, error: 'tl_one' }; const no = act2.filter((u) => u.mode && u.mode !== 'GUIDED'); if (no.length) return { ok: false, error: 'tl_guided', detail: no.map((u) => `#${u.sysid}`).join(' ') }; for (const u of act2) { const o = l.Offset[u.sysid]; goto(u, { ...offset(origin, o.x, o.y), alt: o.z }); } step++; return { ok: true, name: n, step }; },
        stepReset: () => { step = 0; origin = null; },
        async seqExport() { const f = await ctx.saveFile({ defaultPath: 'sequence.json', filters: [{ name: 'JSON', extensions: ['json'] }], data: JSON.stringify({ Layouts: st.seq.layouts, Steps: st.seq.steps }, null, 2) }); return f ? { ok: true, file: f } : { ok: false, error: 'cancelled' }; },
        async seqImport() { const f = await ctx.openFile({ filters: [{ name: 'JSON', extensions: ['json'] }] }); if (!f) return { ok: false, error: 'cancelled' }; let d; try { d = JSON.parse(await require('fs').promises.readFile(f, 'utf8')); } catch { return { ok: false, error: 'tl_file' }; } if (!Array.isArray(d.Layouts)) return { ok: false, error: 'tl_file' }; const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0); const L = d.Layouts.filter((x) => x && x.Id).map((x) => ({ Id: String(x.Id).slice(0, 60), DelayStart: num(x.DelayStart), DelayEnd: num(x.DelayEnd), Offset: Object.fromEntries(Object.entries(x.Offset || {}).filter(([k]) => /^\d{1,3}$/.test(k)).map(([k, o]) => [k, { x: num(o.x), y: num(o.y), z: num(o.z) }])) })); st.seq = { layouts: L, steps: (d.Steps || []).map(String).filter((n) => L.some((l) => l.Id === n)) }; step = 0; save(); return { ok: true }; },
      },
      dispose() { clearInterval(loop); clearInterval(push); if (mode !== 'idle') stop(); for (const [s, f] of hooks) s.off('message', f); },
    };
  },
};
