'use strict';

// Anten izleyici sürücüleri: Maestro.cs, ArduTracker.cs, DegreeTracker.cs. Hepsi saf: açı → gönderilecek baytlar.
const { distance, wrap180 } = require('./geo');

const DEFAULTS = { type: 'maestro', panRange: 360, tiltRange: 90, trimPan: 0, trimTilt: 0, panPwm: 1000, tiltPwm: 1000, panCenter: 1500, tiltCenter: 1500, panReverse: false, tiltReverse: false, panSpeed: 0, tiltSpeed: 0, panAccel: 0, tiltAccel: 0 };
const trunc = Math.trunc;
const clamp = (v, a, b) => trunc(Math.min(b, Math.max(a, v)));

const maestroCmd = (cmd, ch, v) => Buffer.from([cmd, ch, v & 0x7f, (v >> 7) & 0x7f]);
function setup(c) {
  if (c.type !== 'maestro') return Buffer.alloc(0);
  return Buffer.concat([maestroCmd(0x87, 0, c.panSpeed || 0), maestroCmd(0x87, 1, c.tiltSpeed || 0), maestroCmd(0x89, 0, c.panAccel || 0), maestroCmd(0x89, 1, c.tiltAccel || 0)]);
}
// Maestro PWM (µs): açı aralığı → PWM aralığı, merkeze göre
const maestroPwm = (rel, range, pwm, center, rev) => clamp((pwm / range) * rel * (rev ? -1 : 1) + center, center - pwm / 2, center + pwm / 2);
function maestro(pan, tilt, c) {
  let p = pan; let ti = tilt;
  // 180 + 180 derecelik servolar: arka yarıda pan ters çevrilir, tilt başın üstünden geçer
  if (c.tiltRange > 120) { const t = wrap180(pan - c.trimPan); if (Math.abs(t) > 90) { ti = 180 - tilt; p = pan + 180; } }
  return { pan: maestroPwm(wrap180(p - c.trimPan), c.panRange, c.panPwm, c.panCenter, c.panReverse), tilt: maestroPwm(ti - c.trimTilt, c.tiltRange, c.tiltPwm, c.tiltCenter, c.tiltReverse) };
}
function ardu(pan, tilt, c) {
  const pa = clamp(wrap180(pan - c.trimPan), -c.panRange / 2, c.panRange / 2); const ta = clamp(tilt - c.trimTilt, -c.tiltRange / 2, c.tiltRange / 2);
  return { pan: trunc((pa / c.panRange) * 2 * (c.panPwm / 2) * (c.panReverse ? -1 : 1) + c.panCenter), tilt: trunc((ta / c.tiltRange) * 2 * (c.tiltPwm / 2) * (c.tiltReverse ? -1 : 1) + c.tiltCenter) };
}
const four = (v) => `${v < 0 ? '-' : ''}${String(Math.abs(v)).padStart(4, '0')}`; // C# {0:0000}
const line = (o) => Buffer.from(`!!!PAN:${four(o.pan)},TLT:${four(o.tilt)}\n`, 'latin1');
function command(pan, tilt, c) {
  if (c.type === 'maestro') { const o = maestro(pan, tilt, c); return { out: o, buf: Buffer.concat([maestroCmd(0x84, 1, o.tilt * 4), maestroCmd(0x84, 0, o.pan * 4)]) }; }
  const o = c.type === 'ardutracker' ? ardu(pan, tilt, c) : { pan: trunc(pan * 10), tilt: trunc(tilt * 10) };
  return { out: o, buf: line(o) };
}
function validate(c) { if (!(c.panRange > 0)) return 'tl_pan_range'; if (!(c.tiltRange > 0)) return 'tl_tilt_range'; return null; }

// CurrentState.AZToMAV / ELToMAV
function aim(home, pos) {
  const d = distance(home, pos); if (!(d > 0)) return { az: 0, el: 0, dist: 0 };
  const up = 1 / Math.cos(Math.abs(home.lat) * 0.0174532925);
  let az = 90 + Math.atan2((home.lat - pos.lat) * up, -wrap180(home.lon - pos.lon)) * 57.295775; if (az < 0) az += 360;
  return { az, el: (Math.atan((pos.alt - home.alt) / d) * 180) / Math.PI, dist: d };
}
// Sinyalle yön bulma (BUT_find): geniş tarama, sonra çevresinde iki kez daralan adımlar
function* findSteps(trim, range) {
  let best = { pan: trim, snr: -Infinity };
  const scan = function* (from, to, step) { for (let a = from; a <= to; a += step) { const snr = yield a; if (Number.isFinite(snr) && snr > best.snr) best = { pan: a, snr }; } };
  yield* scan(trim - range / 4, trim + range / 4, 30);
  let c = best.pan; yield* scan(c - 30, c + 30, 5);
  c = best.pan; yield* scan(c - 5, c + 5, 1);
  return best;
}
module.exports = { DEFAULTS, setup, command, validate, aim, findSteps };
