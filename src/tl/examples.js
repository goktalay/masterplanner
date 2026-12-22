'use strict';

// Örnek betikler (Scripts/*.py karşılıkları) ve eklentiler (Plugins/ karşılıkları). Yorumlar evrensel okunurluk için İngilizcedir.
const scripts = [
  { id: 'telemetry', name: 'telemetry.js', code: `// Print live values once a second
for (let i = 0; i < 10; i++) {
  print('roll', cs.roll.toFixed(1), 'pitch', cs.pitch.toFixed(1), 'alt', cs.alt.toFixed(1), 'mode', cs.mode);
  Script.Sleep(1000);
}
` },
  { id: 'takeoff', name: 'takeoff.js', code: `// Copter: GUIDED, arm, climb to 10 m, then return
const ALT = 10;
Script.ChangeMode('GUIDED');
MAV.doARM(true);
MAV.doCommand('TAKEOFF', 0, 0, 0, 0, 0, 0, ALT);
while (cs.alt < ALT * 0.95) {
  if (!cs.armed) throw new Error('disarmed');
  print('alt', cs.alt.toFixed(1));
  Script.Sleep(500);
}
print('reached', cs.alt.toFixed(1), 'm');
Script.ChangeMode('RTL');
` },
  { id: 'roll', name: 'rc-roll.js', code: `// Plane: roll right with RC override until 45 degrees, then release
const max = Script.GetParam('RC1_MAX') || 2000;
Script.SendRC(1, max, true);
const end = Date.now() + 5000;
while (cs.roll < 45 && Date.now() < end) Script.Sleep(5);
Script.ReleaseRC();
print('roll', cs.roll.toFixed(1));
` },
  { id: 'mission', name: 'mission.js', code: `// Upload a small square mission around the current position
if (!cs.lat) throw new Error('no position');
const d = 0.0005;
MAV.setWPs([
  { command: 'TAKEOFF', alt: 20 },
  { command: 'WAYPOINT', lat: cs.lat + d, lng: cs.lng, alt: 20 },
  { command: 'WAYPOINT', lat: cs.lat + d, lng: cs.lng + d, alt: 20 },
  { command: 'WAYPOINT', lat: cs.lat, lng: cs.lng + d, alt: 20 },
  { command: 'RETURN_TO_LAUNCH' },
]);
for (const w of MAV.getWPs()) print(w.command, w.lat, w.lng, w.alt);
` },
  { id: 'waitfor', name: 'wait-for-message.js', code: `// Wait up to 30 s for a status text
cs.messages.Clear();
print(Script.WaitFor('EKF', 30000) ? 'seen' : 'timed out');
` },
  { id: 'params', name: 'params.js', code: `// List every parameter that starts with a prefix
const PREFIX = 'RC1_';
const all = MAV.param;
for (const name of Object.keys(all).filter((n) => n.startsWith(PREFIX)).sort()) print(name, all[name]);
` },
  { id: 'inject', name: 'raw-message.js', code: `// Send one MAVLink message by name; unset target fields use the current vehicle
MAV.sendPacket('STATUSTEXT', { severity: 6, text: 'hello from script' });
print(MAV.getPacketLast('HEARTBEAT'));
` },
];

const plugins = [
  { id: 'shortcuts', name: 'Shortcuts', code: `// @name Shortcuts
// @desc Alt+A Auto · Alt+G Loiter · Alt+U AltHold · Alt+S Stabilize · Alt+H RTL · Alt+L Land · Alt+T takeoff 2 m
const mode = (k, m) => mp.key(k, () => { Script.ChangeMode(m); mp.toast(m); });
mode('alt+a', 'AUTO'); mode('alt+g', 'LOITER'); mode('alt+u', 'ALT_HOLD'); mode('alt+s', 'STABILIZE'); mode('alt+h', 'RTL'); mode('alt+l', 'LAND');
mp.key('alt+t', () => { Script.ChangeMode('GUIDED'); MAV.doCommand('TAKEOFF', 0, 0, 0, 0, 0, 0, 2); });
` },
  { id: 'trace', name: 'Message trace', code: `// @name Message trace
// @desc Counts every message type and lists the busiest ones
const n = new Map();
mp.on('message', (m) => n.set(m.name, (n.get(m.name) || 0) + 1));
mp.every(1000, () => { mp.show([...n].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => v + ' /s  ' + k).join('\\n')); n.clear(); });
` },
  { id: 'fleet', name: 'All vehicles', code: `// @name All vehicles
// @desc One button for every connected vehicle (example14-mass)
const all = (label, f) => mp.action(label, () => { for (const l of mp.links()) if (l.online) { try { f(l); mp.log(l.name, label); } catch (e) { mp.log(l.name, String(e.message)); } } });
const cmd = (l, id, ...p) => { const f = { command: id, confirmation: 0 }; for (let i = 0; i < 7; i++) f['param' + (i + 1)] = p[i] || 0; mp.sendTo(l.id, 'COMMAND_LONG', f); };
all('Arm', (l) => cmd(l, 400, 1)); all('Disarm', (l) => cmd(l, 400, 0));
all('Copter GUIDED', (l) => cmd(l, 176, 1, 4)); all('Copter AUTO', (l) => cmd(l, 176, 1, 3)); all('Copter RTL', (l) => cmd(l, 176, 1, 6)); all('Takeoff 10 m', (l) => cmd(l, 22, 0, 0, 0, 0, 0, 0, 10));
` },
  { id: 'leds', name: 'LED colour', code: `// @name LED colour
// @desc Sets the notify LED with LED_CONTROL (example15-leds)
const led = (name, r, g, b) => mp.action(name, () => MAV.sendPacket('LED_CONTROL', { instance: 255, pattern: 0, custom_len: 3, custom_bytes: [r, g, b] }));
led('Red', 255, 0, 0); led('Green', 0, 255, 0); led('Blue', 0, 0, 255); led('Off', 0, 0, 0);
` },
  { id: 'forward', name: 'Link forwarding', code: `// @name Link forwarding
// @desc Copies heartbeat, position and attitude to every other open link (example19-multiforward)
mp.on('message', ['HEARTBEAT', 'GLOBAL_POSITION_INT', 'ATTITUDE'], (m) => {
  if (m.sysid !== MAV.sysid) return; // never echo a forwarded packet back
  for (const l of mp.links()) if (!l.self && l.online && l.cs.sysid !== m.sysid) mp.forward(l.id, m.raw);
});
` },
  { id: 'button', name: 'Button watch', code: `// @name Button watch
// @desc Shows BUTTON_CHANGE messages from the vehicle (example-watchbutton)
mp.on('message', ['BUTTON_CHANGE'], (m) => { mp.show('state ' + m.fields.state.toString(2).padStart(8, '0')); mp.toast('BUTTON ' + m.fields.state); });
` },
  { id: 'modes', name: 'Quick modes', code: `// @name Quick modes
// @desc Buttons for Auto, Loiter and RTL (example21-persistentsimple)
for (const m of ['AUTO', 'LOITER', 'RTL']) mp.action(m, () => Script.ChangeMode(m));
mp.every(500, () => mp.show(cs.mode + (cs.armed ? '  ARMED' : '')));
` },
];
module.exports = { scripts, plugins };
