// İsteğe bağlı donanım sayfalarının saf mantığı (DOM yok). Pencerede window.HwCore, sınamalarda require ile.
(function (root) {
  'use strict';

  // ---- Batarya (ConfigBatteryMonitoring): [ad, gerilim çarpanı, volt başına amper] ----
  const SENSORS = [['AttoPilot 45A', 4.127115, 13.6612], ['AttoPilot 90A', 15.70105, 27.3224], ['AttoPilot 180A', 15.70105, 54.64481], ['3DR Power Module 90A', 10.10101, 18.0018], ['3DR 4in1 ESC', 12.02, 17], ['3DR HV Power Module (APM)', 12.02, 24], ['HV Power Module (Pixhawk / Cube)', 12.02, 39.877], ['CUAV / PixHack', 18, 24], ['Holybro Pixhawk 4 PM', 18.182, 36.364]];
  // [ad, gerilim ayağı, akım ayağı]
  const BOARDS = [['Pixhawk / Cube', 2, 3], ['CubeOrange / CubeOrange+', 14, 15], ['Pixhawk 6C / Pix32 v6', 8, 4], ['Durandal', 16, 17], ['PX4 (FMUv1)', 100, 101], ['VRBrain 5', 10, 11], ['VRBrain micro 5', 10, -1], ['VRBrain 4', 6, 7], ['APM 2.5+', 13, 12], ['APM 2', 1, 2], ['APM 1', 0, 1]];
  const near = (a, b) => Math.abs(a - b) < 1e-3 * Math.max(1, Math.abs(b));
  /** Örnek n (1..9) için parametre adları; eski adlar da tanınır. */
  function batteryNames(n, has) {
    const p = n === 1 ? 'BATT' : `BATT${n}`; const pick = (...a) => a.find((x) => has(x)) || a[0];
    return { prefix: p, monitor: `${p}_MONITOR`, capacity: `${p}_CAPACITY`, voltPin: `${p}_VOLT_PIN`, currPin: `${p}_CURR_PIN`, mult: pick(`${p}_VOLT_MULT`, ...(n === 1 ? ['VOLT_DIVIDER'] : [])), amp: pick(`${p}_AMP_PERVLT`, `${p}_AMP_PERVOLT`, ...(n === 1 ? ['AMP_PER_VOLT'] : [])), offset: `${p}_AMP_OFFSET` };
  }
  const sensorOf = (mult, amp) => SENSORS.findIndex((s) => near(mult, s[1]) && near(amp, s[2]));
  const boardOf = (v, c) => BOARDS.findIndex((b) => b[1] === v && b[2] === c);
  /** Ölçülen değerden yeni katsayı; bildirilen 0 ise hesaplanamaz. */
  const rescale = (measured, reported, factor) => (Number(measured) > 0 && Number(reported) > 0 && Number(factor) > 0 ? measured * factor / reported : null);

  // ---- ESP8266 (ConfigHWESP8266): metinler 4×uint32 parametrede, bayt düzeninde float ----
  const dv = new DataView(new ArrayBuffer(4));
  const toU32 = (f) => { dv.setFloat32(0, f, true); return dv.getUint32(0, true); };
  const toFloat = (u) => { dv.setUint32(0, u >>> 0, true); return dv.getFloat32(0, true); };
  function textToWords(s) { const b = new Uint8Array(16); for (let i = 0; i < Math.min(16, s.length); i++) b[i] = s.charCodeAt(i) & 0x7F; return [0, 4, 8, 12].map((o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0); }
  function wordsToText(w) { let s = ''; for (const x of w) for (let i = 0; i < 4; i++) { const c = (x >>> (8 * i)) & 255; if (!c) return s; s += String.fromCharCode(c); } return s; }
  const ipToU32 = (s) => { const p = String(s).trim().split('.').map(Number); return p.length === 4 && p.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? (p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24)) >>> 0 : null; };
  const u32ToIp = (u) => [0, 8, 16, 24].map((s) => (u >>> s) & 255).join('.');

  // ---- PX4Flow görüntüsü (ConfigHWPX4Flow / OpticalFlow.cs) ----
  class ImageAssembler {
    constructor() { this.h = null; }
    /** Tamamlanınca { width, height, data } */
    feed(name, f) {
      if (name === 'DATA_TRANSMISSION_HANDSHAKE') { const size = Number(f.size); this.h = size > 0 && size <= 4194304 && f.width * f.height <= size ? { ...f, size, data: new Uint8Array(size), got: 0 } : null; return null; }
      const x = this.h; if (!x) return null;
      const at = x.payload * f.seqnr; if (at >= x.size) return null;
      x.data.set(Array.from(f.data).slice(0, Math.min(x.payload, x.size - at)), at); x.got++;
      if (f.seqnr + 1 !== x.packets) return null;
      this.h = null; return x.got === x.packets ? { width: x.width, height: x.height, data: x.data } : null; // eksik parça: kare atılır
    }
  }

  // ---- Kamera askısı (ConfigMount) ----
  const MOUNT_FN = { 1: { yaw: 6, pitch: 7, roll: 8 }, 2: { yaw: 12, pitch: 13, roll: 14 } };
  const SHUTTER = 10; const PARACHUTE = 27;
  /** Bir işlevi tek çıkışa atamak için gereken yazmalar: [[ad, değer]] (ch 0 → hiçbiri) */
  function assignOutput(names, param, fn, ch) {
    const out = [];
    for (const n of names) { const m = /^SERVO(\d+)_FUNCTION$|^RC(\d+)_FUNCTION$/.exec(n); if (!m) continue; const c = Number(m[1] || m[2]); if (param(n) === fn && c !== ch) out.push([n, 0]); }
    if (ch) { const n = names.find((x) => x === `SERVO${ch}_FUNCTION` || x === `RC${ch}_FUNCTION`); if (n && param(n) !== fn) out.push([n, fn]); }
    return out;
  }
  const outputOf = (names, param, fn) => { for (const n of names) { const m = /^(SERVO|RC)(\d+)_FUNCTION$/.exec(n); if (m && param(n) === fn) return Number(m[2]); } return 0; };

  const api = { SENSORS, BOARDS, batteryNames, sensorOf, boardOf, rescale, toU32, toFloat, textToWords, wordsToText, ipToU32, u32ToIp, ImageAssembler, MOUNT_FN, SHUTTER, PARACHUTE, assignOutput, outputOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.HwCore = api;
})(typeof self !== 'undefined' ? self : this);
