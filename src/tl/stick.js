'use strict';

// Oyun kumandası → RC: JoystickBase.cs hesapları (eksen seçimi, ters, eğri, elevon) ve düğme işlevleri.
// Giriş eksenleri tarayıcının Gamepad API'sinden −1…1 gelir; burada Mission Planner'ın 0…65535 aralığına çevrilir.
const CHANNELS = 18;
const U16 = 65535;
const AXES = ['none', 'pass', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'b6', 'b7', 'hatx', 'haty', 'custom1', 'custom2', 'ignore'];
const FUNCS = ['none', 'mode', 'arm', 'disarm', 'takeoff', 'relay', 'repeatRelay', 'servo', 'repeatServo', 'camera', 'mountMode', 'panStab', 'gimbalPoint', 'mountCenter', 'axis1', 'axis2'];

const defChannel = () => ({ axis: 'none', reverse: false, expo: 0, rate: 100 });
const defConfig = () => ({ on: false, protocol: 'rc', elevons: false, hz: 20, channels: Array.from({ length: CHANNELS }, defChannel), buttons: [] });
function cleanConfig(c = {}) {
  const d = defConfig(); const n = (v, a, b, def) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(b, Math.max(a, Number(v))) : def);
  return { id: String(c.id || ''), on: false, protocol: c.protocol === 'manual' ? 'manual' : 'rc', elevons: !!c.elevons, hz: n(c.hz, 5, 50, d.hz),
    channels: d.channels.map((x, i) => { const s = (c.channels || [])[i] || {}; return { axis: AXES.includes(s.axis) ? s.axis : 'none', reverse: !!s.reverse, expo: n(s.expo, -100, 100, 0), rate: n(s.rate, 1, 100, 100) }; }),
    buttons: (c.buttons || []).slice(0, 128).filter((b) => b && FUNCS.includes(b.fn)).map((b) => ({ btn: n(b.btn, 0, 127, 0), fn: b.fn, mode: String(b.mode || ''), p1: n(b.p1, -1e6, 1e6, 0), p2: n(b.p2, -1e6, 1e6, 0), p3: n(b.p3, -1e6, 1e6, 0), p4: n(b.p4, -1e6, 1e6, 0) })) };
}

const map = (x, a, b, c, d) => ((x - a) * (d - c)) / (b - a) + c;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Expo(): −500…500 girişi uçlara dokunmadan ortada yumuşatır
function expo(input, ex, min, max, mid) {
  const e = ex / 100; let lin; let k;
  if (input >= 0) { lin = map(input, 0, 500, mid, max); k = input > 250 ? 250 - (input - 250) : input; } else { lin = map(input, -500, 0, min, mid); k = input < -250 ? -250 - (input + 250) : input; }
  return clamp(lin - k * e, min, max);
}

// lim(i) → { min, max, trim } (RCn_MIN/MAX/TRIM)
class Mixer {
  constructor(cfg, limits) { this.hat = { x: U16 / 2, y: U16 / 2 }; this.custom = [0, 0]; this.set(cfg, limits); }

  set(cfg, limits) { this.cfg = cfg; this.limits = limits || (() => ({ min: 1000, max: 2000, trim: 1500 })); }

  // Üç konumlu eksenler (hat) basılı tutuldukça birikir: 50 ms'de 500 birim
  tick(input, dt = 50) {
    const h = input.hat || [0, 0]; const s = (500 * dt) / 50;
    this.hat.x = clamp(this.hat.x + h[0] * s, 0, U16); this.hat.y = clamp(this.hat.y + h[1] * s, 0, U16);
  }

  raw(axis, input) {
    switch (axis) {
      case 'none': return U16 / 2;
      case 'hatx': return this.hat.x; case 'haty': return this.hat.y;
      default: {
        const i = Number(axis.slice(1));
        if (axis[0] === 'b') return clamp((input.values || [])[i] || 0, 0, 1) * U16; // analog tetik
        const v = (input.axes || [])[i]; return ((clamp(Number.isFinite(v) ? v : 0, -1, 1) + 1) / 2) * U16;
      }
    }
  }

  // Kanal değeri; null = bu kanal gönderilmez
  channel(i, input) {
    const c = this.cfg.channels[i]; if (c.axis === 'none') return null; if (c.axis === 'ignore') return U16;
    const manual = this.cfg.protocol === 'manual'; const lim = { ...(manual ? { min: -1000, max: 1000, trim: 0 } : this.limits(i + 1)) };
    if (!(lim.max > lim.min)) Object.assign(lim, { min: 1000, max: 2000, trim: 1500 });
    if (c.axis === 'pass') return Math.round(lim.trim);
    if (c.axis === 'custom1' || c.axis === 'custom2') { const v = this.custom[c.axis === 'custom1' ? 0 : 1] || 1500; return Math.round(manual ? clamp(map(v, 1000, 2000, -1000, 1000), -1000, 1000) : clamp(v, lim.min, lim.max)); }
    if (i === 2) lim.trim = (lim.min + lim.max) / 2;
    let v = map(this.raw(c.axis, input), 0, U16, -500, 500);
    if (c.reverse) v = -v;
    const out = expo(v, c.expo, lim.min, lim.max, lim.trim);
    return Math.round(i === 2 ? out : lim.trim + (out - lim.trim) * (c.rate / 100));
  }

  channels(input) {
    const o = this.cfg.channels.map((_, i) => this.channel(i, input));
    if (this.cfg.elevons && this.cfg.protocol !== 'manual' && o[0] !== null && o[1] !== null) {
      const roll = o[0] - 1500; const pitch = o[1] - 1500; const s = (b) => (b ? -1 : 1);
      o[0] = Math.round((s(this.cfg.channels[0].reverse) * (pitch - roll)) / 2 + 1500); o[1] = Math.round((s(this.cfg.channels[1].reverse) * (pitch + roll)) / 2 + 1500);
    }
    return o;
  }
}
// RC_CHANNELS_OVERRIDE alanları. 1-8: 0 = bırak, 65535 = yok say; 9-18: 0/65535 = yok say, 65534 = bırak
function overrideFields(ch) {
  const f = {};
  for (let i = 0; i < CHANNELS; i++) f[`chan${i + 1}_raw`] = ch[i] === null || ch[i] === undefined ? (i < 8 ? U16 : 0) : clamp(Math.round(ch[i]), 0, U16);
  return f;
}
const releaseFields = () => { const f = {}; for (let i = 0; i < CHANNELS; i++) f[`chan${i + 1}_raw`] = i < 8 ? 0 : 65534; return f; };
const manualFields = (ch, buttons = 0) => { const g = (i) => (ch[i] === null || ch[i] === undefined ? 32767 : clamp(Math.round(ch[i]), -1000, 1000)); return { x: g(0), y: g(1), z: g(2), r: g(3), buttons: buttons & 0xffff }; };

module.exports = { CHANNELS, AXES, FUNCS, defConfig, cleanConfig, expo, map, Mixer, overrideFields, releaseFields, manualFields };
