'use strict';
// Uzaktan kimlik (OpenDroneID) iletileri. Kaynak: Plugins/OpenDroneID2/OpenDroneID_Backend.cs.
const EPOCH = 1546300800;
const pad = (s, n) => { const b = Buffer.alloc(n); b.write(String(s || ''), 0, n, 'latin1'); return b; };
const zeros = Buffer.alloc(20);
const i7 = (v) => Math.round((Number(v) || 0) * 1e7);

/** cfg: arayüz alanları; op: { lat,lng,alt } ya da null (konum eskiyse 0 gönderilir) */
function messages(cfg, op, nowMs = Date.now()) {
  const ts = Math.max(0, Math.floor(nowMs / 1000 - EPOCH)); const n = (k) => Number(cfg[k]) || 0;
  return [
    ['OPEN_DRONE_ID_BASIC_ID', { id_or_mac: zeros, id_type: n('idType'), ua_type: n('uaType'), uas_id: pad(cfg.uasId, 20) }],
    ['OPEN_DRONE_ID_SYSTEM', { id_or_mac: zeros, operator_location_type: n('locationType'), classification_type: n('classification'), operator_latitude: op ? i7(op.lat) : 0, operator_longitude: op ? i7(op.lng) : 0, area_count: 1, area_radius: 0, area_ceiling: -1000, area_floor: -1000, category_eu: n('categoryEu'), class_eu: n('classEu'), operator_altitude_geo: op ? Number(op.alt) || 0 : 0, timestamp: ts }],
    ['OPEN_DRONE_ID_SELF_ID', { id_or_mac: zeros, description_type: n('descriptionType'), description: cfg.description ? String(cfg.description).slice(0, 23) : '' }],
    ['OPEN_DRONE_ID_OPERATOR_ID', { id_or_mac: zeros, operator_id_type: 0, operator_id: String(cfg.operatorId || '').slice(0, 20) }],
  ];
}
const systemUpdate = (op, nowMs = Date.now()) => ['OPEN_DRONE_ID_SYSTEM_UPDATE', { operator_latitude: i7(op.lat), operator_longitude: i7(op.lng), operator_altitude_geo: Number(op.alt) || 0, timestamp: Math.max(0, Math.floor(nowMs / 1000 - EPOCH)) }];

/** ANSI/CTA-2063-A seri numarası denetimi: 4 hane üretici + uzunluk hanesi (1–9, A–F) + o kadar karakter; O ve I yok. */
function validSerial(s) {
  const m = /^([0-9A-HJ-NP-Z]{4})([1-9A-F])([0-9A-HJ-NP-Z]+)$/.exec(String(s || ''));
  return !!m && m[3].length === parseInt(m[2], 16);
}
/** GGA alanları → { lat, lng, alt (elipsoit), sats } ya da null */
function fromGga(f) {
  if (!/GGA$/.test(f[0]) || !Number(f[6])) return null;
  const deg = (v, h) => { const i = v.indexOf('.') - 2; const d = Number(v.slice(0, i)) + Number(v.slice(i)) / 60; return h === 'S' || h === 'W' ? -d : d; };
  const lat = deg(f[2], f[3]); const lng = deg(f[4], f[5]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, alt: (Number(f[9]) || 0) + (Number(f[11]) || 0), sats: Number(f[7]) || 0, fix: Number(f[6]) } : null;
}
module.exports = { messages, systemUpdate, validSerial, fromGga, EPOCH };
