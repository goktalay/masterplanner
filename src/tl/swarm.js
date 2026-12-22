'use strict';

// Sürü hesapları (saf): Formation.cs, FollowPath.cs, WaypointLeader/DroneGroup.cs, Sequence/Layout.cs
const { D, wrap180, distance, bearing, newpos, offset, delta } = require('./geo');

// x sağa, y ileri, z yukarı (m), lider yönüne göre
function target(leader, off, yaw = leader.yaw) {
  const h = -yaw * D;
  const p = offset(leader, off.x * Math.cos(h) - off.y * Math.sin(h), off.x * Math.sin(h) + off.y * Math.cos(h));
  return { lat: p.lat, lon: p.lon, alt: leader.alt + (off.z || 0) };
}
// Tersi: şu anki konumlardan ofset
function offsetOf(leader, pos, yaw = leader.yaw) {
  const d = delta(leader, pos); const h = yaw * D;
  return { x: d.east * Math.cos(h) - d.north * Math.sin(h), y: d.east * Math.sin(h) + d.north * Math.cos(h), z: pos.alt - leader.alt };
}
// Yeni lider seçilince ofsetler onun yerine göre kaydırılır
function rebase(offsets, id) { const b = offsets[id] || { x: 0, y: 0, z: 0 }; const o = {}; for (const [k, v] of Object.entries(offsets)) o[k] = { x: v.x - b.x, y: v.y - b.y, z: (v.z || 0) - (b.z || 0) }; return o; }

class Pid { // Formation.cs PID (AC_PID benzeri, 20 Hz giriş süzgeci)
  constructor(p, i, d, imax, hz = 20, dt = 0.1) { Object.assign(this, { p, i, d, imax, hz, dt, input: 0, der: 0, int: 0, reset: true }); }

  step(v) { if (this.reset) { this.reset = false; this.input = v; } const rc = 1 / (2 * Math.PI * this.hz); const ch = (this.dt / (this.dt + rc)) * (v - this.input); this.input += ch; this.der = ch / this.dt; }

  get() { if (this.i) this.int = Math.min(this.imax, Math.max(-this.imax, this.int + this.input * this.i * this.dt)); return this.input * this.p + this.int + this.d * this.der; }
}
// from_euler312 → dördey (açılar derece)
function quat312(roll, pitch, yaw) {
  const [cr, sr] = [Math.cos(roll * D), Math.sin(roll * D)]; const [cp, sp] = [Math.cos(pitch * D), Math.sin(pitch * D)]; const [cy, sy] = [Math.cos(yaw * D), Math.sin(yaw * D)];
  const ax = cy * cp - sy * sr * sp; const by = cy * cr; const cz = cp * cr; const ay = -cr * sy; const az = sp * cy + cp * sr * sy; const bx = cp * sy + sp * sr * cy; const bz = sy * sp - sr * cy * cp; const cx = -sp * cr; const cyy = sr;
  const tr = ax + by + cz; let q;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; q = [S / 4, (cyy - bz) / S, (az - cx) / S, (bx - ay) / S]; } else if (ax > by && ax > cz) { const S = Math.sqrt(1 + ax - by - cz) * 2; q = [(cyy - bz) / S, S / 4, (ay + bx) / S, (az + cx) / S]; } else if (by > cz) { const S = Math.sqrt(1 + by - ax - cz) * 2; q = [(az - cx) / S, (ay + bx) / S, S / 4, (bz + cyy) / S]; } else { const S = Math.sqrt(1 + cz - ax - by) * 2; q = [(bx - ay) / S, (az + cx) / S, (bz + cyy) / S, S / 4]; }
  return q;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Sabit kanat: hedefe duruş + gaz (SET_ATTITUDE_TARGET). st = { pitch, thrust } denetleyicileri, uçak başına bir kez
function planeState() { return { pitch: new Pid(1, 0.03, 0.02, 10), thrust: new Pid(0.01, 0.001, 0, 0.5) }; }
function plane(leader, me, tgt, offX, st) {
  let dist = distance(tgt, me); const trailer = newpos(tgt, leader.yaw, Math.abs(dist) * -0.25); const lead = newpos(tgt, leader.yaw, 10 + dist);
  const targYaw = bearing(me, dist < 100 ? lead : trailer);
  const yawErr = wrap180(targYaw - me.yaw); const real = dist;
  if (dist < 100 && Math.abs(wrap180(bearing(me, tgt) - targYaw)) > 45) dist = -dist;
  st.pitch.step(tgt.alt - me.alt); const pitch = st.pitch.get();
  const lr = leader.groundspeed > 1 && leader.roll ? leader.groundspeed ** 2 / (9.80665 * Math.tan(leader.roll * D)) : 0; const turn = lr - offX;
  const b = real < 30 ? bearing(me, lead) : real > 100 ? bearing(me, trailer) : bearing(me, tgt); const bd = wrap180(b - me.yaw);
  let roll = 0;
  if (Math.abs(bd) < 85) {
    const inside = Math.abs((bd > 0 ? 90 : -90) - bd); const centre = 180 - inside * 2; const s = Math.sin(centre * D);
    if (Math.abs(s) > 1e-6) { const rad = (Math.abs((Math.max(real, 40) / s) * Math.sin(inside * D)) + Math.abs(turn)) / 2; roll = Math.sign(bd) * Math.abs((me.groundspeed ** 2 / rad / 9.8) / D); }
  }
  roll += clamp(bd, -20, 20);
  st.thrust.step(dist); if (dist > 40) st.thrust.int = 0;
  return { roll, pitch, yawErr, thrust: clamp(st.thrust.get(), 0.1, 1), q: quat312(roll, pitch, yawErr), type_mask: 0xff - 0x02 - 0x40 - 0x85, dist: real };
}

// ---- Yolu izle: liderin izi üzerinde eşit aralıklı noktalar (en yenisinden geriye) ----
class Trail {
  constructor(gap = 2) { this.gap = gap; this.pts = []; }

  add(p) { const l = this.pts[0]; if (l && distance(l, p) < 0.2) { l.alt = p.alt; return; } this.pts.unshift({ lat: p.lat, lon: p.lon, alt: p.alt }); if (this.pts.length > 4000) this.pts.length = 4000; }

  plan(n = 20) { const out = []; if (!this.pts.length) return out; let cur = 0; while (out.length < n) { let i = cur + 1; while (i < this.pts.length && distance(this.pts[cur], this.pts[i]) <= this.gap) i++; if (i >= this.pts.length) break; out.push(this.pts[i]); cur = i; } return out; }
}

// ---- Görev yolunda sıralanma (WaypointLeader) ----
// Görev noktalarından 0,1 m aralıklı yol. wps: [{ command, lat, lon, alt }], ilki ev
function genPath(wps) {
  const out = []; let prev = null;
  for (const wp of wps) {
    if (!prev) { prev = { lat: wp.lat, lon: wp.lon, alt: 0 }; continue; }
    if (wp.command !== 16 && wp.command !== 82) continue;
    const b = bearing(prev, wp); const d = distance(prev, wp); if (d > 5000) continue;
    const a0 = prev.alt || wp.alt;
    for (let s = 0.1; s < d; s += 0.1) { const p = newpos(prev, b, s); out.push({ lat: p.lat, lon: p.lon, alt: a0 + (s / d) * (wp.alt - a0) }); }
    prev = wp;
  }
  return out;
}
function nearest(path, p) { let best = 0; let m = Infinity; for (let i = 0; i < path.length; i++) { const d = distance(p, path[i]); if (d < m) { m = d; best = i; } } return best; }
// location'ın yoldaki yerinden lead ileride başlayıp sep aralıkla geriye dizilen noktalar
function along(path, location, lead, sep, max = 21) {
  if (!path.length) return []; const start = nearest(path, location); const c = path[start]; const out = [];
  for (let a = 0; out.length < max; a++) {
    const want = lead - a * sep; const dir = want < 0 ? -1 : 1; let i = start; let hit = -1;
    for (; i >= 0 && i < path.length; i += dir) if (distance(c, path[i]) >= Math.abs(want)) { hit = i; break; }
    if (hit < 0) break; out.push({ ...path[hit] }); if (!sep) break;
  }
  return out;
}
function alongV(path, location, lead, sep) {
  const l = along(path, location, lead, sep); if (!l.length) return []; const front = l[0]; const out = [front];
  l.slice(1).forEach((p, i) => { const b = bearing(p, front); out.push({ ...newpos(p, b + 90, (sep / 2) * (i + 1)) }, { ...newpos(p, b - 90, (sep / 2) * (i + 1)) }); });
  return out;
}
function offPath(wps, p) {
  let best = Infinity;
  for (let i = 1; i < wps.length; i++) { const a = wps[i - 1]; const len = distance(a, wps[i]); const d = distance(a, p); const ang = (bearing(a, p) - bearing(a, wps[i])) * D; const al = Math.cos(ang) * d; if (al >= 0 && al <= len) best = Math.min(best, Math.abs(Math.sin(ang) * d)); }
  for (const w of wps) best = Math.min(best, distance(w, p));
  return best;
}
// Çarpışma denetimi: yakın çiftler için yapılacaklar [{ id, alt? (yüksel), hold }]
function collisions(units, sep, altSep) {
  const pro = (u) => { const v = Math.hypot(u.vx, u.vy); return newpos(u, Math.atan2(u.vy, u.vx) / D, v); };
  for (let i = 0; i < units.length; i++) for (let j = 0; j < units.length; j++) {
    const a = units[i]; const b = units[j]; if (i === j || !a.armed || !b.armed || Math.abs(a.alt - b.alt) >= 1) continue;
    if (distance(a, b) < sep / 2) { const up = a.alt > b.alt ? a : b; return [{ id: up.id, lat: up.lat, lon: up.lon, alt: up.alt + altSep }]; }
    if (distance(pro(a), pro(b)) < sep / 2) {
      const dh = Math.abs(wrap180((Math.atan2(a.vy, a.vx) - Math.atan2(b.vy, b.vx)) / D));
      if (dh < 45 && Math.hypot(a.vx, a.vy) > 0.5) return [{ id: a.id, lat: a.lat, lon: a.lon, alt: a.alt }];
      if (dh > 135) return [{ id: a.id, lat: a.lat, lon: a.lon, alt: a.alt + altSep }, { id: b.id, lat: b.lat, lon: b.lon, alt: b.alt }];
    }
  }
  return null;
}
module.exports = { target, offsetOf, rebase, Pid, quat312, plane, planeState, Trail, genPath, nearest, along, alongV, offPath, collisions };
