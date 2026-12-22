'use strict';

// Yönlendirmeli (GUIDED) hedef gönderimi, sistem kimliği verilerek: setGuidedModeWP (uçakta görev öğesi, diğerlerinde konum hedefi)
const fin = (v, d = 0) => (Number.isFinite(v) ? v : d);
// t: { sysid, compid, vehicle }, p: { lat, lon, alt (evden), vx, vy, vz (N, E, D m/s) }
function guidedMessage(t, p) {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || (!p.lat && !p.lon)) return null;
  const x = Math.round(p.lat * 1e7); const y = Math.round(p.lon * 1e7);
  if (t.vehicle === 'plane' || t.vehicle === 'vtol') return ['MISSION_ITEM_INT', { target_system: t.sysid, target_component: t.compid, seq: 0, frame: 3, command: 16, current: 2, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, x, y, z: fin(p.alt), mission_type: 0 }];
  const vel = Number.isFinite(p.vx) && Number.isFinite(p.vy);
  return ['SET_POSITION_TARGET_GLOBAL_INT', { target_system: t.sysid, target_component: t.compid, time_boot_ms: 0, coordinate_frame: 6, type_mask: vel ? 0x0dc0 : 0x0df8, lat_int: x, lon_int: y, alt: fin(p.alt), vx: vel ? p.vx : 0, vy: vel ? p.vy : 0, vz: vel ? fin(p.vz) : 0, afx: 0, afy: 0, afz: 0, yaw: 0, yaw_rate: 0 }];
}
module.exports = { guidedMessage };
