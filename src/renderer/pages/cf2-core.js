// Yapılandırma sayfalarının saf mantığı (DOM ve Electron yok): parametre dosyası, karşılaştırma, ifade, arama,
// ad eşlemeleri, çentik filtresi tepkisi, OSD düzeni. Pencerede window.CF2, sınamalarda require ile.
(function (root) {
  'use strict';

  // ---- Parametre dosyaları (.param / .parm; Mission Planner ExtLibs/Utilities/ParamFile.cs) ----
  // Ölçülen ya da sayaç olan değerler dosyadan geri yazılmaz
  const IGNORE = new Set(['SYSID_SW_MREV', 'WP_TOTAL', 'CMD_TOTAL', 'FENCE_TOTAL', 'SYS_NUM_RESETS', 'ARSPD_OFFSET', 'GND_ABS_PRESS', 'GND_TEMP', 'BARO1_GND_PRESS', 'BARO2_GND_PRESS', 'BARO3_GND_PRESS', 'BARO_GND_TEMP', 'CMD_INDEX', 'LOG_LASTFILE', 'FORMAT_VERSION']);

  function parseParams(text) {
    const out = new Map();
    for (const raw of String(text || '').replace(/^\ufeff/, '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      let items = line.split(/[\s,]+/).filter(Boolean);
      if (items.length >= 4 && /^\d+$/.test(items[0]) && /^\d+$/.test(items[1])) items = items.slice(2); // QGroundControl: sysid compid ad değer tür
      if (items.length < 2 || !/^[A-Za-z_][\w]{0,31}$/.test(items[0])) continue;
      const v = Number(items[1]);
      if (Number.isFinite(v) && !IGNORE.has(items[0])) out.set(items[0], v);
    }
    return out;
  }
  const numText = (v) => (Number.isInteger(v) ? String(v) : String(Number(Number(v).toPrecision(7))));
  const formatParams = (list) => [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((p) => `${p.name},${numText(p.value)}`).join('\r\n') + '\r\n';
  const same = (a, b) => a === b || Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

  // current: Map(ad → değer), other: Map → { changed: [{ name, now, next }], missing: [{ name, next }], equal }
  function diffParams(current, other) {
    const changed = []; const missing = []; let equal = 0;
    for (const [name, next] of other) {
      if (!current.has(name)) { missing.push({ name, next }); continue; }
      const now = current.get(name);
      if (same(now, next)) equal++; else changed.push({ name, now, next });
    }
    const by = (a, b) => (a.name < b.name ? -1 : 1);
    return { changed: changed.sort(by), missing: missing.sort(by), equal };
  }
  // *_ENABLE son yazılır: açma, bağlı parametreler yazıldıktan sonra etkisini gösterir
  const orderWrites = (names) => { const en = (n) => (/_ENABLED?$/.test(n) ? 1 : 0); return [...names].sort((a, b) => en(a) - en(b)); };

  // Değer kutusuna yazılan ifade: 1.5*2, (3+4)/2, 2^10, 0x1F, 1e3. Ondalık virgül kabul edilir. Geçersizse null
  function evalExpr(text) {
    const s = String(text === undefined || text === null ? '' : text).replace(/,/g, '.').replace(/\s+/g, '');
    if (!s || s.length > 200) return null;
    let i = 0;
    const fail = () => { throw new Error('ifade'); };
    const num = () => {
      const m = /^(0x[0-9a-f]+|(\d+\.?\d*|\.\d+)(e[+-]?\d+)?)/i.exec(s.slice(i));
      if (!m) fail();
      i += m[0].length; return Number(m[0]);
    };
    const atom = () => { if (s[i] === '(') { i++; const v = sum(); if (s[i] !== ')') fail(); i++; return v; } return num(); };
    const unary = () => { if (s[i] === '-') { i++; return -unary(); } if (s[i] === '+') { i++; return unary(); } const a = atom(); if (s[i] === '^') { i++; return a ** unary(); } return a; };
    const prod = () => { let v = unary(); while (s[i] === '*' || s[i] === '/') { const op = s[i++]; const b = unary(); v = op === '*' ? v * b : v / b; } return v; };
    const sum = () => { let v = prod(); while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const b = prod(); v = op === '+' ? v + b : v - b; } return v; };
    try { const v = sum(); return i === s.length && Number.isFinite(v) ? v : null; } catch { return null; }
  }

  // Arama: boşlukla ayrılan her parça bulunmalı; * herhangi bir metin (ad sınırlı eşleşme değil)
  function matcher(query) {
    const parts = String(query || '').trim().split(/\s+/).filter(Boolean).map((p) => new RegExp(p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*'), 'i'));
    return (...cells) => { const hay = cells.filter((c) => c !== undefined && c !== null).join('\n'); return parts.every((r) => r.test(hay)); };
  }

  const groupOf = (name) => { const i = name.indexOf('_'); return i > 0 ? name.slice(0, i) : name; };

  // ---- Ad eşlemeleri: sürümler arasında adı değişen parametreler (ConfigArducopter.cs sırasıyla) ----
  const pid = (list, tail) => list.map((p) => p + tail);
  const LOOP = { P: 'P', I: 'I', D: 'D', IMAX: 'IMAX' };
  const ALIAS = {
    TUNE: ['TUNE'], TUNE_LOW: ['TUNE_LOW', 'TUNE_MIN'], TUNE_HIGH: ['TUNE_HIGH', 'TUNE_MAX'],
    POSXY_P: ['HLD_LAT_P', 'POS_XY_P', 'PSC_POSXY_P', 'Q_P_POSXY_P', 'PSC_NE_POS_P', 'Q_P_NE_POS_P'],
    ALT_P: ['THR_ALT_P', 'POS_Z_P', 'PSC_POSZ_P', 'Q_P_POSZ_P', 'PSC_D_POS_P', 'Q_P_D_POS_P'],
    CLIMB_P: ['THR_RATE_P', 'VEL_Z_P', 'PSC_VELZ_P', 'Q_P_VELZ_P', 'PSC_D_VEL_P', 'Q_P_D_VEL_P'],
    LOIT_SPEED: ['WPNAV_LOIT_SPEED', 'LOIT_SPEED', 'Q_LOIT_SPEED', 'LOIT_SPEED_MS', 'Q_LOIT_SPEED_MS'],
    WP_RADIUS: ['WPNAV_RADIUS', 'Q_WP_RADIUS', 'WP_RADIUS_M', 'Q_WP_RADIUS_M'],
    WP_SPEED: ['WPNAV_SPEED', 'Q_WP_SPEED', 'WP_SPD', 'Q_WP_SPD'],
    WP_SPEED_DN: ['WPNAV_SPEED_DN', 'Q_WP_SPEED_DN', 'WP_SPD_DN', 'Q_WP_SPD_DN'],
    WP_SPEED_UP: ['WPNAV_SPEED_UP', 'Q_WP_SPEED_UP', 'WP_SPD_UP', 'Q_WP_SPD_UP'],
    WP_ACCEL: ['WPNAV_ACCEL', 'Q_WP_ACCEL', 'WP_ACC', 'Q_WP_ACC'],
    ACCEL_R: ['ATC_ACCEL_R_MAX', 'Q_A_ACCEL_R_MAX', 'ATC_ACC_R_MAX', 'Q_A_ACC_R_MAX'],
    ACCEL_P: ['ATC_ACCEL_P_MAX', 'Q_A_ACCEL_P_MAX', 'ATC_ACC_P_MAX', 'Q_A_ACC_P_MAX'],
    ACCEL_Y: ['ATC_ACCEL_Y_MAX', 'Q_A_ACCEL_Y_MAX', 'ATC_ACC_Y_MAX', 'Q_A_ACC_Y_MAX'],
    INPUT_TC: ['ATC_INPUT_TC', 'Q_A_INPUT_TC'],
  };
  for (const k of Object.keys(LOOP)) {
    ALIAS[`VELXY_${k}`] = pid(['LOITER_LAT_', 'VEL_XY_', 'PSC_VELXY_', 'Q_P_VELXY_', 'PSC_NE_VEL_', 'Q_P_NE_VEL_'], k);
    ALIAS[`ACCZ_${k}`] = pid(['THR_ACCEL_', 'ACCEL_Z_', 'PSC_ACCZ_', 'Q_P_ACCZ_', 'PSC_D_ACC_', 'Q_P_D_ACC_'], k);
  }
  for (const [ax, stb] of [['RLL', 'RLL'], ['PIT', 'PIT'], ['YAW', 'YAW']]) {
    ALIAS[`ANG_${ax}_P`] = [`STB_${stb}_P`, `ATC_ANG_${ax}_P`, `Q_A_ANG_${ax}_P`];
    for (const k of ['P', 'I', 'D', 'IMAX', 'FF', 'FLTE', 'FLTD', 'FLTT', 'SMAX']) ALIAS[`RATE_${ax}_${k}`] = [`RATE_${ax}_${k}`, `ATC_RAT_${ax}_${k}`, `Q_A_RAT_${ax}_${k}`, ...(k === 'FLTE' ? [`ATC_RAT_${ax}_FILT`, `Q_A_RAT_${ax}_FILT`] : [])];
  }
  // has(ad) → araçta var mı; ilk bulunan ad ya da null
  const resolve = (key, has) => (ALIAS[key] || [key]).find((n) => has(n)) || null;
  // Yatış → yunuslama eşi (kilitli ayar)
  const pitchTwin = (name) => (/_RLL_/.test(name) ? name.replace('_RLL_', '_PIT_') : /(ACCEL|ACC)_R_MAX$/.test(name) ? name.replace(/_R_MAX$/, '_P_MAX') : null);

  // Basit ayar kaydırıcıları (acsimplepids.xml): ana parametre ve aynı oranda yazılan ilişkililer
  const SIMPLE = [
    { id: 'feel', names: ['RC_FEEL_RP', 'ATC_INPUT_TC', 'Q_A_INPUT_TC'], min: 0, max: 100, limits: { ATC_INPUT_TC: [0, 0.5], Q_A_INPUT_TC: [0, 0.5] }, invert: ['ATC_INPUT_TC', 'Q_A_INPUT_TC'] },
    { id: 'rate', names: ['RATE_RLL_P', 'ATC_RAT_RLL_P', 'Q_A_RAT_RLL_P'], min: 0.08, max: 0.4, relations: [['_RLL_P', '_RLL_I', 1], ['_RLL_P', '_PIT_P', 1], ['_RLL_P', '_PIT_I', 1]] },
    { id: 'hover', names: ['THR_MID', 'MOT_THST_HOVER'], min: 200, max: 800, limits: { MOT_THST_HOVER: [0.2, 0.8] } },
    { id: 'climb', names: ['THR_ACCEL_P', 'ACCEL_Z_P', 'PSC_ACCZ_P', 'PSC_D_ACC_P', 'Q_P_ACCZ_P'], min: 0.3, max: 1, relations: [['_P', '_I', 2]] },
  ];
  // Kaydırıcının yazacağı parametreler: [[ad, değer], …]
  function simpleWrites(item, name, value, has) {
    const out = [[name, value]];
    for (const [from, to, k] of item.relations || []) { const i = name.lastIndexOf(from); const n = i < 0 ? null : name.slice(0, i) + to; if (n && has(n)) out.push([n, Number((value * k).toPrecision(7))]); }
    return out;
  }

  // ---- Çentik (notch) ve alçak geçiren filtre tepkisi (ArduPilot libraries/Filter) ----
  function biquad(b0, b1, b2, a1, a2) {
    return (w) => { // z = e^{jw} için karmaşık kazanç [re, im]
      const c = Math.cos(w); const s = Math.sin(w); const c2 = Math.cos(2 * w); const s2 = Math.sin(2 * w);
      const nr = b0 + b1 * c + b2 * c2; const ni = -(b1 * s + b2 * s2);
      const dr = 1 + a1 * c + a2 * c2; const di = -(a1 * s + a2 * s2);
      const d = dr * dr + di * di;
      return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
    };
  }
  // NotchFilter::calculate_A_and_Q + init_with_A_and_Q
  function notchQ(center, bandwidth, attenuation) {
    const octaves = Math.log2(center / (center - bandwidth / 2)) * 2;
    return { A: 10 ** (-attenuation / 40), Q: Math.sqrt(2 ** octaves) / (2 ** octaves - 1) };
  }
  function notch(fs, center, A, Q) {
    const w0 = (2 * Math.PI * center) / fs; const alpha = Math.sin(w0) / (2 * Q); const n = 1 / (1 + alpha);
    return biquad((1 + alpha * A * A) * n, -2 * Math.cos(w0) * n, (1 - alpha * A * A) * n, -2 * Math.cos(w0) * n, (1 - alpha) * n);
  }
  // LowPassFilter2p (Butterworth)
  function lowpass2(fs, cut) {
    const ohm = Math.tan(Math.PI * (cut / fs)); const k = 2 * Math.cos(Math.PI / 4); const c = 1 + k * ohm + ohm * ohm;
    const b0 = (ohm * ohm) / c;
    return biquad(b0, 2 * b0, b0, (2 * (ohm * ohm - 1)) / c, (1 - k * ohm + ohm * ohm) / c);
  }
  // HarmonicNotchFilter: { freq, bw, att, harmonics (bit), opts (bit), minRatio } → { filters, centers }
  function harmonicNotch(fs, { freq, bw, att, harmonics = 1, opts = 0 }) {
    const filters = []; const centers = [];
    if (!(freq > 0) || !(bw > 0) || !(fs > 0)) return { filters, centers };
    const n = opts & 1 ? 2 : opts & 16 ? 3 : opts & 64 ? 5 : 1; // çift, üçlü, beşli
    const base = Math.min(Math.max(freq, bw * 0.52), fs * 0.48);
    const { A, Q } = notchQ(base, bw / n, att);
    const spread = bw / (32 * base);
    const offsets = n === 1 ? [0] : n === 2 ? [-1, 1] : n === 3 ? [-1, 0, 1] : [-2, -1, 0, 1, 2];
    for (let i = 0; i < 16; i++) {
      if (!(Math.floor(harmonics / 2 ** i) % 2)) continue;
      const c = base * (i + 1);
      if (c >= fs * 0.48) continue; // Nyquist'e yakın çentik kapatılır
      centers.push(c);
      for (const o of offsets) filters.push(notch(fs, c * (1 + o * spread), A, Q));
    }
    return { filters, centers };
  }
  // Gaz tabanlı izleme: frekans = FREQ × max(FM_RAT, √(gaz / REF))
  const throttleFreq = (freq, ref, throttle, minRatio = 1) => (ref > 0 ? freq * Math.max(minRatio > 0 ? minRatio : 1, Math.sqrt(Math.max(0, throttle) / ref)) : freq);
  // → { x: Hz, gain: dB, phase: ° (gecikme eksi) }
  function response(filters, fs, max, points = 600) {
    const x = []; const gain = []; const phase = []; let prev = 0; let turn = 0;
    for (let i = 0; i < points; i++) {
      const f = 1 + (i * (max - 1)) / (points - 1);
      let re = 1; let im = 0;
      for (const h of filters) { const [a, b] = h((2 * Math.PI * f) / fs); const r = re * a - im * b; im = re * b + im * a; re = r; }
      let p = (Math.atan2(im, re) * 180) / Math.PI;
      if (i && p + turn - prev > 180) turn -= 360; else if (i && p + turn - prev < -180) turn += 360;
      p += turn; prev = p;
      x.push(f); gain.push(Math.max(-80, 20 * Math.log10(Math.hypot(re, im) || 1e-9))); phase.push(p);
    }
    return { x, gain, phase };
  }

  // ---- OSD (ConfigOSD / OSDConfigurator) ----
  // Öğe → [örnek metin, x kayması]. {v}: volt işareti yerine düz metin; satır sonu çok satırlı öğe.
  const OSD_CAPTION = {
    ASPEED: ['A 21km/h'], ESCRPM: ['4200RPM'], HDOP: ['H 0.75'], ALTITUDE: ['102m', 2], BAT_VOLT: ['▮11.8V'], BAT2_VLT: ['▮11.8V'], RESTVOLT: ['▮11.8V'], RSSI: ['▟93'],
    CURRENT: ['8.3A'], CURRENT2: ['8.3A'], ESCAMPS: ['8.3A'], FLTMODE: ['STAB'], SATS: ['⌖13'], BATUSED: ['125mAh', 1], BAT2USED: ['125mAh', 1], MESSAGE: ['PREARM: CHECK FENCE'],
    HORIZON: ['────┼────', -4], COMPASS: ['N──▲──E──', -4], GPSLONG: ['37.6158713'], GPSLAT: ['55.7533200'], HOME: ['⌂↑101m'], GSPEED: ['G→17km/h'], PITCHANG: ['↕10°'], ROLLANG: ['↻3°'], WIND: ['W↗3m/s'],
    VSPEED: ['↑0.0m/s'], THROTTLE: ['0%', 2], HEADING: ['32°', 1], LINK_Q: ['LQ99'], RNGF: ['1.23m'], FENCE: ['FNC'], AVGCELLV: ['3.85V'], CELLVOLT: ['3.85V'], VTX_PWR: ['25mW'], CALLSIGN: ['TOPGUN'],
    PLUSCODE: ['MP97+Q6H'], SIDEBARS: ['▸', 4], CRSSHAIR: ['┼'], CLK: ['12:00'], ASPD1: ['A 21km/h'], ASPD2: ['A 21km/h'], ATEMP: ['25°C'], BTEMP: ['25°C'], TEMP: ['25°C'], ESCTEMP: ['25°C'],
    EFF: ['EF 12mAh'], CLIMBEFF: ['PE 1.2m'], FLTIME: ['03:00'], DIST: ['D 1.2km'], XTRACK: ['X 3m'], WAYPOINT: ['WP3 120m'], STATS: ['STATS'], BATTBAR: ['▮▮▮▮▯'], ARMING: ['✓'], TER_HGT: ['T 42m'], POWER: ['98W'], RNGFINDER: ['1.23m'],
  };
  const OSD_NAME = /^OSD(\d)_(.+)_(EN|X|Y)$/;
  // names → { screens: Map(no → { items: Map(ad → { en, x, y }), options: [ad] }), general: [ad] }
  function osdLayout(names) {
    const screens = new Map(); const general = [];
    const scr = (n) => { if (!screens.has(n)) screens.set(n, { items: new Map(), options: [] }); return screens.get(n); };
    const raw = new Map();
    for (const name of names) {
      if (/^OSD_/.test(name)) { general.push(name); continue; }
      const s = /^OSD(\d)_(.+)$/.exec(name); if (!s) continue;
      const no = Number(s[1]); const m = OSD_NAME.exec(name);
      if (m) { const k = `${no}|${m[2]}`; const it = raw.get(k) || {}; it[m[3].toLowerCase()] = name; raw.set(k, it); } else scr(no).options.push(name);
    }
    for (const [k, it] of raw) { const [no, item] = k.split('|'); const s = scr(Number(no)); if (it.en && it.x && it.y) s.items.set(item, it); else s.options.push(...['en', 'x', 'y'].filter((a) => it[a]).map((a) => it[a])); }
    return { screens: new Map([...screens].sort((a, b) => a[0] - b[0])), general };
  }
  // TXT_RES → ızgara: SD 30×16, HD 50×18 / 60×22 / 53×20
  const OSD_GRID = { 0: [30, 16], 1: [50, 18], 2: [60, 22], 3: [53, 20] };
  function osdCaption(item, slotName) {
    if (slotName !== undefined && slotName !== null) return { text: slotName ? `${slotName} 0.0` : item, dx: 0 };
    const c = OSD_CAPTION[item] || [item];
    return { text: c[0], dx: c[1] || 0 };
  }
  // Çakışan öğeler: aynı hücreye düşen adlar
  function osdOverlaps(items) { // [{ name, x, y, len }]
    const cell = new Map(); const bad = new Set();
    for (const it of items) for (let i = 0; i < it.len; i++) { const k = `${it.x + i},${it.y}`; const o = cell.get(k); if (o && o !== it.name) { bad.add(o); bad.add(it.name); } else cell.set(k, it.name); }
    return bad;
  }

  // Terminal çıktısı: \b geri alır, ESC[K ve öteki kaçışlar atılır, \0 silinir (ConfigTerminal.cs)
  function applyOutput(screen, chunk) {
    let s = screen;
    for (const ch of String(chunk).replace(/\0/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n/g, '\n')) {
      if (ch === '\b') { if (s && !s.endsWith('\n')) s = s.slice(0, -1); } else if (ch === '\r') { /* satır başı */ } else s += ch;
    }
    return s.length > 200000 ? s.slice(-150000) : s;
  }

  // PID adımı özeti: son örneklerden izleme hatası (RMS) ve gecikme (ms; çapraz ilinti)
  function trackStats(t, desired, achieved) {
    const n = Math.min(t.length, desired.length, achieved.length);
    if (n < 10) return null;
    let e = 0; let d2 = 0; const md = desired.reduce((a, b) => a + b, 0) / n; const ma = achieved.reduce((a, b) => a + b, 0) / n;
    for (let i = 0; i < n; i++) { e += (desired[i] - achieved[i]) ** 2; d2 += (desired[i] - md) ** 2; }
    const dt = (t[n - 1] - t[0]) / (n - 1); if (!(dt > 0) || d2 / n <= 1e-9) return { rms: Math.sqrt(e / n), lag: null };
    const cor = (lag) => { let c = 0; let k = 0; for (let i = Math.max(0, -lag); i < Math.min(n, n - lag); i++) { c += (desired[i] - md) * (achieved[i + lag] - ma); k++; } return k ? c / k : -Infinity; };
    let best = 0; let top = -Infinity; const max = Math.min(n >> 2, Math.ceil(500 / dt));
    for (let lag = 0; lag <= max; lag++) { const c = cor(lag); if (c > top) { top = c; best = lag; } }
    const l = cor(best - 1); const r = cor(best + 1); const q = l - 2 * top + r; const frac = q < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / q)) : 0; // örnekler arası tepe (parabol)
    return { rms: Math.sqrt(e / n), lag: Math.max(0, (best + frac) * dt) };
  }

  const api = { IGNORE, parseParams, formatParams, numText, same, diffParams, orderWrites, evalExpr, matcher, groupOf, ALIAS, resolve, pitchTwin, SIMPLE, simpleWrites, notchQ, notch, lowpass2, harmonicNotch, throttleFreq, response, OSD_GRID, osdLayout, osdCaption, osdOverlaps, applyOutput, trackStats };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CF2 = api;
})(typeof self !== 'undefined' ? self : this);
