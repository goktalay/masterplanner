'use strict';

// Uçuş verisi alanının benzetimi: servo/röle/yardımcı işlev, kurma öncesi denetim, gimbal ve kamera komutları, istek üzerine ADS-B ve yakınlık verisi.
// sim.fd = { log: [[komut, p…]], servo, relay, aux, gimbal, camera, prearm: [metin…], adsb(uçaklar), obstacle(mesafeler cm), dist(alanlar) }

function attach(api) {
  const { sim, send, statustext, on, onCommand, every, start } = api;
  const fd = sim.fd = { log: [], servo: {}, relay: {}, aux: {}, gimbal: { pitch: 0, yaw: 0, on: false }, camera: { shots: 0, video: false, zoom: 1, focus: null }, prearm: [], texts: [], origin: null };
  const cmd = (id, fn) => onCommand(id, (c, p) => { fd.log.push([id, ...p]); return fn(p, c); });
  cmd(183, (p) => { fd.servo[p[0]] = p[1]; return 0; }); // DO_SET_SERVO
  cmd(184, (p) => { fd.servo[p[0]] = p[1]; return 0; }); // DO_REPEAT_SERVO
  cmd(181, (p) => { fd.relay[p[0]] = p[1]; return 0; }); // DO_SET_RELAY
  cmd(182, (p) => { fd.relay[p[0]] = p[1]; return 0; }); // DO_REPEAT_RELAY
  cmd(218, (p) => { fd.aux[p[0]] = p[1]; return 0; }); // DO_AUX_FUNCTION
  cmd(401, () => { for (const x of fd.prearm) statustext(`PreArm: ${x}`, 2); return 0; }); // RUN_PREARM_CHECKS
  for (const id of [189, 191, 195, 197, 201, 208, 223, 206, 42428, 42600, 42701]) cmd(id, () => 0);
  cmd(205, (p) => { fd.gimbal = { pitch: p[0], yaw: p[2], on: true }; return 0; }); // DO_MOUNT_CONTROL
  cmd(1000, (p) => { fd.gimbal = { pitch: p[0], yaw: p[1], on: true }; return 0; }); // DO_GIMBAL_MANAGER_PITCHYAW
  cmd(203, () => { fd.camera.shots++; return 0; }); cmd(2000, () => { fd.camera.shots++; return 0; }); cmd(2001, () => 0);
  cmd(2500, () => { fd.camera.video = true; return 0; }); cmd(2501, () => { fd.camera.video = false; return 0; });
  cmd(531, (p) => { fd.camera.zoom = p[1]; return 0; }); cmd(532, (p) => { fd.camera.focus = p; return 0; });
  on('SET_GPS_GLOBAL_ORIGIN', (f) => { fd.origin = f; send('GPS_GLOBAL_ORIGIN', { latitude: f.latitude, longitude: f.longitude, altitude: f.altitude, time_usec: 0 }); });
  on('STATUSTEXT', (f) => { fd.texts.push(String(f.text)); });
  // Gimbal ancak komut aldıktan sonra yayın yapar (öbür testlerin akışını değiştirmesin)
  start(() => every(() => {
    if (!fd.gimbal.on) return;
    const [r, p, y] = [0, fd.gimbal.pitch, fd.gimbal.yaw].map((d) => (d * Math.PI) / 360); const [cr, sr, cp, sp, cy, sy] = [Math.cos(r), Math.sin(r), Math.cos(p), Math.sin(p), Math.cos(y), Math.sin(y)];
    send('GIMBAL_DEVICE_ATTITUDE_STATUS', { target_system: 0, target_component: 0, time_boot_ms: 1000, flags: 32, q: [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy], angular_velocity_x: 0, angular_velocity_y: 0, angular_velocity_z: 0, failure_flags: 0 });
  }, 250));
  fd.adsb = (list) => { for (const a of list) send('ADSB_VEHICLE', { ICAO_address: a.icao, lat: Math.round(a.lat * 1e7), lon: Math.round(a.lon * 1e7), altitude_type: 1, altitude: Math.round(a.alt * 1000), heading: Math.round(a.heading * 100), hor_velocity: Math.round(a.speed * 100), ver_velocity: 0, callsign: a.name, emitter_type: 1, tslc: 1, flags: 31, squawk: 1200 }); };
  fd.obstacle = (cm) => send('OBSTACLE_DISTANCE', { time_usec: 0, sensor_type: 0, distances: Array.from({ length: 72 }, (_, i) => (i < cm.length ? cm[i] : 65535)), increment: Math.round(360 / cm.length), min_distance: 20, max_distance: 1200, increment_f: 360 / cm.length, angle_offset: 0, frame: 12 });
}

module.exports = { params: [['MNT1_TYPE', 1, 2], ['CAM1_TYPE', 1, 2]], attach };
