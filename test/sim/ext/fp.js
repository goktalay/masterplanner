'use strict';

// Uçuş planı benzetimi: MISSION_WRITE_PARTIAL_LIST (ArduPilot GCS_MAVLINK::handle_mission_write_partial_list). Seçenek: noPartial (araç yanıtlamaz)
module.exports = { params: [['WP_YAW_BEHAVIOR', 2, 2], ['WPNAV_RADIUS', 200, 9], ['FENCE_RADIUS', 300, 9]], attach({ sim, state, opts, send, on }) {
  let rx = null; sim.partialWrites = [];
  const ask = () => send('MISSION_REQUEST_INT', { target_system: 255, target_component: 190, mission_type: 0, seq: rx.next }); const ack = (type) => send('MISSION_ACK', { target_system: 255, target_component: 190, mission_type: 0, type });
  on('MISSION_WRITE_PARTIAL_LIST', (f) => {
    if (opts.noPartial) return true; const n = state.mission[0].length;
    if (f.start_index > n || f.end_index > n || f.end_index < f.start_index) { ack(1); return true; }
    rx = { next: f.start_index, end: f.end_index }; sim.partialWrites.push([f.start_index, f.end_index]); ask(); return true;
  });
  on('MISSION_COUNT', () => { rx = null; return false; });
  on('MISSION_ITEM_INT', (f) => {
    if (!rx || (f.mission_type || 0) !== 0) return false; if (f.seq !== rx.next) return true;
    const { target_system: _a, target_component: _b, ...it } = f; state.mission[0][f.seq] = { ...it, mission_type: 0 };
    if (rx.next++ >= rx.end) { rx = null; ack(0); } else ask(); return true;
  });
} };
