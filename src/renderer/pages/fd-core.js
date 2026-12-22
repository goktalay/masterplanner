'use strict';

// Uçuş ekranının saf mantığı (DOM ve Electron yok; node:test ile sınanır). Tarayıcıda global `FD`, Node'da module.exports.
// Alan adları Mission Planner'ın CurrentState adlarıdır (alt, groundspeed, gpsstatus…); böylece denetim listesi ve uyarı dosyaları taşınabilir.
// Kaynak nesnesi s = { v: araç özeti, m: Map(ileti adı → { fields }), d: izleyicinin türettiği değerler }. Bütün değerler SI birimindedir.
(function (root) {
  const RAD = Math.PI / 180;
  const EARTH = 6371000;
  const fin = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

  // ---- Coğrafya ----
  function distance(lat1, lon1, lat2, lon2) {
    const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
    return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
    const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }
  // Noktadan verilen yön (derece) ve uzaklıktaki (m) nokta → [enlem, boylam]
  function offset(lat, lon, brg, dist) {
    const d = dist / EARTH; const b = brg * RAD; const la = lat * RAD;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return [la2 / RAD, ((lo2 / RAD + 540) % 360) - 180];
  }
  const circle = (lat, lon, r, n = 48) => Array.from({ length: n + 1 }, (_, i) => offset(lat, lon, (i * 360) / n, r));

  // "enlem;boylam[;irtifa]" (virgül ve boşluk da olur) → { lat, lon, alt|null } | null
  function parseCoords(text) {
    const p = String(text || '').trim().split(/\s*[;,\t]\s*|\s+/).filter(Boolean).map(Number);
    if (p.length < 2 || p.length > 3 || p.some((v) => !Number.isFinite(v)) || Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) return null;
    return { lat: p[0], lon: p[1], alt: p.length === 3 ? p[2] : null };
  }

  // ---- Alan kataloğu ----
  // kind: birim türü ('alt' | 'speed' | 'dist' arayüzdeki birime çevrilir); unit: sabit birim. g: grup
  const F = [];
  const add = (g, id, kind, get, unit = '', d = 1) => F.push({ id, g, kind, unit, d, get });
  const T = (k) => (s) => s.v && s.v.telemetry && s.v.telemetry[k];
  const M = (msg, k, f = (x) => x) => (s) => { const m = s.m && s.m.get(msg); const v = m && m.fields[k]; return fin(v) ? f(Number(v)) : undefined; };
  const D = (k) => (s) => s.d && s.d[k];
  const deg = (v) => v / RAD;
  const tele = (s) => (s.v && s.v.telemetry) || {};

  add('attitude', 'roll', '', T('roll'), '°');
  add('attitude', 'pitch', '', T('pitch'), '°');
  add('attitude', 'yaw', '', T('heading'), '°', 0);
  add('attitude', 'rollspeed', '', T('rollRate'), '°/s');
  add('attitude', 'pitchspeed', '', T('pitchRate'), '°/s');
  add('attitude', 'yawspeed', '', T('yawRate'), '°/s');
  add('attitude', 'SSA', '', M('AOA_SSA', 'SSA'), '°');
  add('attitude', 'AOA', '', M('AOA_SSA', 'AOA'), '°');
  add('position', 'lat', '', T('lat'), '°', 7);
  add('position', 'lng', '', T('lon'), '°', 7);
  add('position', 'alt', 'alt', T('altRel'));
  add('position', 'altasl', 'alt', T('altMsl'));
  add('position', 'ter_curalt', 'alt', M('TERRAIN_REPORT', 'current_height'));
  add('position', 'ter_alt', 'alt', M('TERRAIN_REPORT', 'terrain_height'));
  add('position', 'groundspeed', 'speed', T('groundspeed'));
  add('position', 'airspeed', 'speed', T('airspeed'));
  add('position', 'verticalspeed', 'speed', T('climb'));
  add('position', 'groundcourse', '', M('GPS_RAW_INT', 'cog', (v) => (v === 65535 ? NaN : v / 100)), '°', 0);
  add('position', 'DistToHome', 'dist', (s) => { const x = tele(s); return [x.lat, x.lon, x.homeLat, x.homeLon].every(fin) && (x.homeLat || x.homeLon) && (x.lat || x.lon) ? distance(x.lat, x.lon, x.homeLat, x.homeLon) : undefined; }, '', 0);
  add('position', 'distTraveled', 'dist', D('distTraveled'), '', 0);
  add('position', 'timeInAir', '', D('timeInAir'), 's', 0);
  add('position', 'maxalt', 'alt', D('maxAlt'));
  add('position', 'maxspeed', 'speed', D('maxSpeed'));
  add('position', 'glide_ratio', '', (s) => { const x = tele(s); return fin(x.vz) && Math.abs(x.vz) > 0.05 ? Math.hypot(x.vx, x.vy) / x.vz : undefined; });
  add('position', 'turnrate', '', (s) => { const x = tele(s); return fin(x.groundspeed) && fin(x.roll) ? (x.groundspeed <= 1 ? 0 : (x.roll * 9.80665) / x.groundspeed) : undefined; }, '°/s');
  add('position', 'turng', '', (s) => { const x = tele(s); return fin(x.roll) ? 1 / Math.cos(RAD * x.roll) : undefined; }, 'g', 2);
  add('position', 'radius', 'dist', (s) => { const x = tele(s); if (!fin(x.groundspeed) || !fin(x.roll)) return undefined; return x.groundspeed <= 1 || Math.abs(x.roll) < 0.1 ? 0 : (x.groundspeed ** 2) / (9.80665 * Math.tan(x.roll * RAD)); }, '', 0);
  add('position', 'wind_dir', '', M('WIND', 'direction'), '°', 0);
  add('position', 'wind_vel', 'speed', M('WIND', 'speed'));
  add('position', 'sonarrange', 'alt', (s) => { const r = M('RANGEFINDER', 'distance')(s); return r === undefined ? M('DISTANCE_SENSOR', 'current_distance', (v) => v / 100)(s) : r; }, '', 2);
  add('nav', 'nav_roll', '', M('NAV_CONTROLLER_OUTPUT', 'nav_roll'), '°');
  add('nav', 'nav_pitch', '', M('NAV_CONTROLLER_OUTPUT', 'nav_pitch'), '°');
  add('nav', 'nav_bearing', '', M('NAV_CONTROLLER_OUTPUT', 'nav_bearing'), '°', 0);
  add('nav', 'target_bearing', '', M('NAV_CONTROLLER_OUTPUT', 'target_bearing'), '°', 0);
  add('nav', 'wp_dist', 'dist', M('NAV_CONTROLLER_OUTPUT', 'wp_dist'), '', 0);
  add('nav', 'alt_error', 'alt', M('NAV_CONTROLLER_OUTPUT', 'alt_error'));
  add('nav', 'aspd_error', 'speed', M('NAV_CONTROLLER_OUTPUT', 'aspd_error', (v) => v / 100));
  add('nav', 'xtrack_error', 'dist', M('NAV_CONTROLLER_OUTPUT', 'xtrack_error'));
  add('nav', 'wpno', '', (s) => { const x = M('MISSION_CURRENT', 'seq')(s); return x; }, '', 0);
  add('nav', 'targetalt', 'alt', (s) => { const e = M('NAV_CONTROLLER_OUTPUT', 'alt_error')(s); const a = tele(s).altRel; return fin(e) && fin(a) ? Math.round(a + e) : undefined; });
  add('nav', 'tot', '', (s) => { const w = M('NAV_CONTROLLER_OUTPUT', 'wp_dist')(s); const g = tele(s).groundspeed; return fin(w) && g > 0.1 ? w / g : undefined; }, 's', 0);
  add('nav', 'toh', '', (s) => { const h = BY.get('DistToHome').get(s); const g = tele(s).groundspeed; return fin(h) && g > 0.1 ? h / g : undefined; }, 's', 0);
  add('gps', 'gpsstatus', '', T('gpsFix'), '', 0);
  add('gps', 'satcount', '', T('sats'), '', 0);
  add('gps', 'gpshdop', '', T('hdop'), '', 2);
  add('gps', 'gpsvdop', '', M('GPS_RAW_INT', 'epv', (v) => (v === 65535 ? NaN : v / 100)), '', 2);
  add('gps', 'gpsstatus2', '', M('GPS2_RAW', 'fix_type'), '', 0);
  add('gps', 'satcount2', '', M('GPS2_RAW', 'satellites_visible', (v) => (v === 255 ? NaN : v)), '', 0);
  add('gps', 'gpshdop2', '', M('GPS2_RAW', 'eph', (v) => (v === 65535 ? NaN : v / 100)), '', 2);
  add('battery', 'battery_voltage', '', T('voltage'), 'V', 2);
  add('battery', 'battery_remaining', '', (s) => { const p = tele(s).batteryPct; return fin(p) && p >= 0 ? p : undefined; }, '%', 0);
  add('battery', 'current', '', T('current'), 'A');
  add('battery', 'watts', '', (s) => { const x = tele(s); return fin(x.voltage) && fin(x.current) ? x.voltage * x.current : undefined; }, 'W', 0);
  add('battery', 'battery_usedmah', '', (s) => { const v = s.m && s.m.get('BATTERY_STATUS') && s.m.get('BATTERY_STATUS').fields.current_consumed; return fin(v) && v >= 0 ? v : undefined; }, 'mAh', 0);
  add('battery', 'battery_cell', '', (s) => { const v = tele(s).voltage; const n = s.d && s.d.cells; return fin(v) && n > 0 ? v / n : undefined; }, 'V', 2);
  add('battery', 'battery_mahperkm', '', (s) => { const u = BY.get('battery_usedmah').get(s); const d = s.d && s.d.distTraveled; return fin(u) && d > 10 ? u / (d / 1000) : undefined; }, 'mAh/km', 0);
  add('battery', 'battery_kmleft', '', (s) => { const u = BY.get('battery_usedmah').get(s); const p = BY.get('battery_remaining').get(s); const k = BY.get('battery_mahperkm').get(s); return fin(u) && fin(p) && p < 100 && k > 0 ? ((100 / (100 - p)) * u - u) / k : undefined; }, 'km', 2);
  add('ekf', 'ekfvelv', '', M('EKF_STATUS_REPORT', 'velocity_variance'), '', 3);
  add('ekf', 'ekfposhor', '', M('EKF_STATUS_REPORT', 'pos_horiz_variance'), '', 3);
  add('ekf', 'ekfposvert', '', M('EKF_STATUS_REPORT', 'pos_vert_variance'), '', 3);
  add('ekf', 'ekfcompv', '', M('EKF_STATUS_REPORT', 'compass_variance'), '', 3);
  add('ekf', 'ekfteralt', '', M('EKF_STATUS_REPORT', 'terrain_alt_variance'), '', 3);
  add('ekf', 'ekfstatus', '', (s) => { const l = ['ekfvelv', 'ekfposhor', 'ekfposvert', 'ekfcompv'].map((k) => BY.get(k).get(s)).filter(fin); return l.length ? Math.max(...l) : undefined; }, '', 3);
  add('ekf', 'vibex', '', M('VIBRATION', 'vibration_x'), 'm/s²');
  add('ekf', 'vibey', '', M('VIBRATION', 'vibration_y'), 'm/s²');
  add('ekf', 'vibez', '', M('VIBRATION', 'vibration_z'), 'm/s²');
  add('ekf', 'vibeclip0', '', M('VIBRATION', 'clipping_0'), '', 0);
  add('ekf', 'vibeclip1', '', M('VIBRATION', 'clipping_1'), '', 0);
  add('ekf', 'vibeclip2', '', M('VIBRATION', 'clipping_2'), '', 0);
  add('link', 'linkqualitygcs', '', D('linkQuality'), '%', 0);
  add('link', 'rssi', '', M('RADIO_STATUS', 'rssi'), '', 0);
  add('link', 'remrssi', '', M('RADIO_STATUS', 'remrssi'), '', 0);
  add('link', 'noise', '', M('RADIO_STATUS', 'noise'), '', 0);
  add('link', 'remnoise', '', M('RADIO_STATUS', 'remnoise'), '', 0);
  add('link', 'rxrssi', '', (s) => { const v = T('rssi')(s); return Number.isFinite(v) ? Math.trunc((v / 254) * 100) : undefined; }, '%', 0); // CurrentState.cs: 0–254 → %
  add('system', 'ch3percent', '', T('throttle'), '%', 0);
  add('system', 'armed', '', (s) => (s.v ? (s.v.armed ? 1 : 0) : undefined), '', 0);
  add('system', 'load', '', T('load'), '%');
  add('system', 'freemem', '', M('MEMINFO', 'freemem'), 'B', 0);
  add('system', 'boardvoltage', '', M('POWER_STATUS', 'Vcc'), 'mV', 0);
  add('system', 'servovoltage', '', M('POWER_STATUS', 'Vservo'), 'mV', 0);
  add('system', 'raw_temp', '', M('RAW_IMU', 'temperature', (v) => (v ? v / 100 : NaN)), '°C');
  add('system', 'press_abs', '', M('SCALED_PRESSURE', 'press_abs'), 'hPa');
  add('system', 'press_temp', '', M('SCALED_PRESSURE', 'temperature', (v) => v / 100), '°C');
  add('system', 'timesincelastshot', '', D('sinceShot'), 's', 1);
  add('system', 'camcount', '', D('shots'), '', 0);
  for (let i = 1; i <= 16; i++) { add('rc', `ch${i}in`, '', M('RC_CHANNELS', `chan${i}_raw`, (v) => (v === 65535 ? NaN : v)), 'µs', 0); }
  for (let i = 1; i <= 16; i++) { add('rc', `ch${i}out`, '', M('SERVO_OUTPUT_RAW', `servo${i}_raw`), 'µs', 0); }
  const BY = new Map(F.map((f) => [f.id, f]));

  // "ATTITUDE.roll" ya da dizi öğesi "BATTERY_STATUS.voltages[0]" → ham MAVLink alanı
  const RAW = /^([A-Z][A-Z0-9_]*)\.([A-Za-z0-9_]+)(?:\[(\d+)\])?$/;
  function field(id) {
    const f = BY.get(id);
    if (f) return f;
    const m = RAW.exec(String(id || ''));
    if (!m) return null;
    return { id, g: m[1], kind: '', unit: '', d: 3, raw: true, get: (s) => { const x = s.m && s.m.get(m[1]); let v = x && x.fields[m[2]]; if (m[3] !== undefined) v = v && v[Number(m[3])]; return fin(v) ? Number(v) : undefined; } };
  }
  function value(id, s) {
    const f = field(id); if (!f) return undefined;
    const v = f.get(s);
    return fin(v) ? Number(v) : undefined;
  }
  // Alınmış iletilerdeki bütün sayısal alanların kimlikleri
  function rawFields(last) {
    const out = [];
    for (const [name, m] of [...last].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      for (const [k, v] of Object.entries(m.fields || {})) {
        if (typeof v === 'number' || typeof v === 'bigint') out.push(`${name}.${k}`);
        else if (Array.isArray(v) || ArrayBuffer.isView(v)) for (let i = 0; i < v.length && i < 32; i++) if (typeof v[i] === 'number') out.push(`${name}.${k}[${i}]`);
      }
    }
    return out;
  }
  const PLACES = (v, d) => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(d))));
  // Birim dönüştürücüsü: units = { alt: { k, unit }, speed: { k, unit }, dist: { k, unit } }
  const conv = (f, units) => (f && f.kind && units && units[f.kind] ? units[f.kind] : { k: 1, unit: f ? f.unit : '' });
  function show(id, s, units) {
    const f = field(id); const v = value(id, s); const c = conv(f, units);
    if (v === undefined) return { v: undefined, text: '—', unit: c.unit };
    return { v, text: f.raw ? PLACES(v, Math.abs(v) < 1 ? 5 : 3) : (v * c.k).toFixed(f.d), unit: c.unit };
  }

  // ---- Koşullar (uyarı, denetim listesi, karo renkleri) ----
  const OPS = ['NONE', 'LT', 'LTEQ', 'EQ', 'GT', 'GTEQ', 'NEQ'];
  const OP_TEXT = { NONE: '', LT: '<', LTEQ: '≤', EQ: '=', GT: '>', GTEQ: '≥', NEQ: '≠' };
  function compare(op, a, b) {
    if (!fin(a) || !fin(b)) return false;
    switch (op) { case 'LT': return a < b; case 'LTEQ': return a <= b; case 'EQ': return a === b; case 'GT': return a > b; case 'GTEQ': return a >= b; case 'NEQ': return a !== b; default: return false; }
  }
  // Zincir: { field, op, value, and: {…} } — hepsi sağlanmalı
  function check(rule, s, get = value) { for (let r = rule; r; r = r.and) if (!compare(r.op, get(r.field, s), Number(r.value))) return false; return !!rule; }
  const NUM2 = (v) => (fin(v) ? String(Number(Number(v).toFixed(2))) : '—');
  // Metindeki {name} {value} {warning}/{trigger} yer tutucuları (uyarı ve denetim listesi)
  function fill(text, rule, s, units, get = value) {
    const c = conv(field(rule.field), units); const v = get(rule.field, s);
    return String(text || '').replace(/\{(name|value|warning|trigger)\}/g, (_, k) => (k === 'name' ? rule.field : NUM2(k === 'value' ? (fin(v) ? v * c.k : v) : Number(rule.value) * c.k)));
  }

  // Uyarı motoru: koşul sürdükçe `repeat` saniyede bir tekrarlanır (WarningEngine + CustomWarning.CheckValue)
  class Warnings {
    constructor() { this.last = new Map(); }
    run(rules, s, now, units) {
      const out = [];
      for (const r of rules || []) {
        if (r.off || !r.field) continue;
        if (now < (this.last.get(r.id) ?? -Infinity) + (Number(r.repeat) || 0) * 1000) continue;
        if (!check(r, s)) continue;
        this.last.set(r.id, now);
        out.push({ rule: r, text: fill(r.text, r, s, units) });
      }
      return out;
    }
  }

  // ---- Denetim listesi ----
  // Öğe: { text, field?, op?, value?, show?, and? }; alan yoksa elle işaretlenir. Öntanımlı: checklistDefault.xml
  const CHECKLIST = [
    { key: 'gps', field: 'gpsstatus', op: 'GTEQ', value: 3, show: '{value} ≥ {trigger}' },
    { key: 'sats', field: 'satcount', op: 'GTEQ', value: 5, show: '{value}' },
    { key: 'link', field: 'linkqualitygcs', op: 'GT', value: 95, show: '{value}%' },
    { key: 'batt', field: 'battery_voltage', op: 'GT', value: 22, show: '{value} V' },
    { key: 'mode', field: 'mode', op: 'NONE', value: 0, show: '{value}' },
    { key: 'alt', field: 'alt', op: 'LT', value: 5, show: '{value}' },
    { key: 'wings' }, { key: 'servos' }, { key: 'pitchroll' }, { key: 'cg' }, { key: 'linkages' }, { key: 'camera' },
  ];
  // Mission Planner checklist.xml → öğeler
  const unxml = (x) => String(x).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
  const enxml = (x) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // İç içe aynı adlı etiketleri de doğru kapatan küçük okuyucu: → [{ inner, attrs }]
  function tags(xml, name) {
    const re = new RegExp(`<(/?)(?:[\\w-]+:)?${name}(\\s[^>]*?)?(/?)>`, 'g');
    const out = []; let depth = 0; let start = 0; let attrs = '';
    for (let m; (m = re.exec(xml));) {
      if (m[1]) { if (depth && --depth === 0) out.push({ inner: xml.slice(start, m.index), attrs }); } else if (m[3]) { if (!depth) out.push({ inner: '', attrs: m[2] || '' }); } else if (depth++ === 0) { start = re.lastIndex; attrs = m[2] || ''; }
    }
    return out;
  }
  const tag = (xml, name) => { const x = tags(xml, name)[0]; return x ? unxml(x.inner).trim() : ''; };
  function condFromXml(xml, self) {
    const child = tags(xml, 'Child')[0];
    const own = child ? xml.replace(child.inner, '') : xml;
    const r = { field: tag(own, 'Name'), op: OPS.includes(tag(own, 'ConditionType')) ? tag(own, 'ConditionType') : 'NONE', value: Number(tag(own, self)) || 0 };
    if (child && child.inner.trim()) r.and = condFromXml(child.inner, self).rule;
    return { rule: r, own };
  }
  function checklistFromXml(xml) {
    return tags(String(xml), 'CheckListItem').map((x) => {
      const { rule, own } = condFromXml(x.inner, 'TriggerValue');
      const it = { text: tag(own, 'Description'), show: tag(own, 'Text') };
      if (rule.field && rule.field !== 'PARAM') Object.assign(it, rule); else { const p = /\{(\w+)\}/.exec(it.text); if (rule.field === 'PARAM' && p) Object.assign(it, rule, { field: `param:${p[1]}` }); }
      return it;
    });
  }
  function checklistToXml(list) {
    const cond = (r) => `<TriggerValue>${Number(r.value) || 0}</TriggerValue><Name>${enxml(String(r.field || '').startsWith('param:') ? 'PARAM' : r.field)}</Name><ConditionType>${r.op || 'NONE'}</ConditionType>${r.and ? `<Child><TrueColor>Green</TrueColor><FalseColor>Red</FalseColor><Description /><Text />${cond(r.and)}</Child>` : ''}`;
    return `<?xml version="1.0" encoding="utf-8"?>\n<ArrayOfCheckListItem xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n${list.map((r) => `  <CheckListItem><TrueColor>Green</TrueColor><FalseColor>Red</FalseColor><Description>${enxml(r.text)}</Description><Text>${enxml(r.show)}</Text>${cond(r)}</CheckListItem>`).join('\n')}\n</ArrayOfCheckListItem>\n`;
  }
  // Mission Planner warnings.xml → uyarı kuralları
  function warningsFromXml(xml) {
    return tags(String(xml), 'CustomWarning').map((x, i) => { const { rule, own } = condFromXml(x.inner, 'Warning'); return { id: `mp${Date.now().toString(36)}${i}`, ...rule, text: tag(own, 'Text'), repeat: Number(tag(own, 'RepeatTime')) || 0, color: tag(own, 'type') === 'Coloring' }; }).filter((r) => r.field);
  }

  // ---- Konuşma metinleri (Common.speechConversion) ----
  function speech(text, s, units) {
    const x = tele(s); const u = units || {}; const k = (n) => (u[n] ? u[n].k : 1);
    const n = (v, d = 0) => (fin(v) ? Number(v).toFixed(d) : '0');
    const wp = value('wpno', s);
    const sec = Math.round((s.d && s.d.timeInAir) || 0);
    const map = {
      wpn: wp ? String(wp) : 'Home', sysid: n(s.v && s.v.sysid), compid: n(s.v && s.v.compid), asp: n((x.airspeed || 0) * k('speed')), alt: n((x.altRel || 0) * k('alt')), wpa: n((value('targetalt', s) || 0) * k('alt')),
      gsp: n((x.groundspeed || 0) * k('speed')), mode: (s.v && s.v.mode) || '', batv: n(x.voltage, 2), batp: n(x.batteryPct), vsp: n((x.climb || 0) * k('speed'), 1), curr: n(x.current, 1), hdop: n(x.hdop, 2), satcount: n(x.sats), rssi: n(value('rssi', s)),
      disthome: n((value('DistToHome', s) || 0) * k('dist')), timeinair: `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`,
      altunit: (u.alt || {}).unit || 'm', distunit: (u.dist || {}).unit || 'm', speedunit: (u.speed || {}).unit || 'm/s',
    };
    return String(text || '').replace(/\{(\w+)\}/g, (all, key) => (key in map ? map[key] : all));
  }

  // Sesli bildirim kararları (MainV2.cs ana döngüsü). cfg: { mode, arm, wp, battery, alt, low, custom + eşikler }, durum nesnede tutulur.
  class Speaker {
    constructor() { this.prev = null; this.t = {}; this.altMax = 0; }
    reset() { this.prev = null; this.altMax = 0; }
    // → konuşulacak olay adları: 'mode' | 'wp' | 'arm' | 'disarm' | 'battery' | 'alt' | 'lowair' | 'lowground' | 'custom' | 'nodata'
    step(cfg, s, now, info = {}) {
      const out = []; const v = s.v; if (!v) return out;
      const x = tele(s); const t = this.t;
      const cur = { mode: v.mode, armed: !!v.armed, wp: value('wpno', s), sysid: v.sysid };
      const p = this.prev;
      this.prev = cur;
      if (!p || p.sysid !== cur.sysid) { this.altMax = x.altRel || 0; t.custom = now; t.battery = now - 25000; return out; }
      const say = !cfg.armedOnly || cur.armed;
      if (cfg.arm && p.armed !== cur.armed) out.push(cur.armed ? 'arm' : 'disarm');
      if (cfg.mode && p.mode !== cur.mode && cur.mode && say) out.push('mode');
      if (cfg.wp && fin(cur.wp) && fin(p.wp) && p.wp !== cur.wp && say) out.push('wp');
      if (cfg.custom && now - t.custom > 30000) { t.custom = now; out.push('custom'); }
      if (cfg.battery && now - t.battery > 30000 && x.voltage >= 5) {
        const low = x.voltage <= Number(cfg.batteryVolt); const pct = fin(x.batteryPct) && x.batteryPct > 0 && x.batteryPct < Number(cfg.batteryPct);
        if (low || pct) { t.battery = now; out.push('battery'); }
      }
      if (cfg.low && cur.armed && now - (t.low || 0) > 10000) {
        if (x.airspeed < Number(cfg.lowAir)) { t.low = now; out.push('lowair'); } else if (x.groundspeed < Number(cfg.lowGround)) { t.low = now; out.push('lowground'); }
      }
      if (fin(x.altRel)) this.altMax = Math.max(this.altMax, x.altRel);
      if (!cur.armed) this.altMax = 0;
      if (cfg.alt && cur.armed && x.altRel && x.altRel <= Number(cfg.altHeight) && this.altMax > Number(cfg.altHeight) && now - (t.alt || 0) > 5000) { t.alt = now; out.push('alt'); }
      if (cur.armed && info.silence > 3000 && info.linkAge > 30000 && now - (t.nodata || 0) > 5000) { t.nodata = now; out.push('nodata'); }
      return out;
    }
  }

  // ---- Uçuş istatistikleri (CurrentState: distTraveled, timeInAir…) ----
  class Stats {
    constructor() { this.reset(); }
    reset() { Object.assign(this, { distTraveled: 0, timeInAir: 0, maxAlt: undefined, maxSpeed: undefined, maxAirspeed: undefined, maxClimb: undefined, maxSink: undefined, maxDist: undefined, maxCurrent: undefined, minVoltage: undefined, startedAt: null, endedAt: null, pos: null, at: null, flights: 0, wasArmed: false }); }
    step(v, now) {
      const x = (v && v.telemetry) || {};
      const armed = !!(v && v.armed);
      if (armed && !this.wasArmed) { this.flights++; if (!this.startedAt) this.startedAt = now; this.endedAt = null; }
      if (!armed && this.wasArmed) this.endedAt = now;
      this.wasArmed = armed;
      const dt = this.at === null ? 0 : (now - this.at) / 1000;
      if (this.at !== null && dt < 1 && dt >= 0) return; // saniyede bir
      this.at = now;
      const has = fin(x.lat) && fin(x.lon) && (x.lat || x.lon);
      if (has) {
        if (armed && this.pos && x.gpsFix >= 3) { const d = distance(this.pos[0], this.pos[1], x.lat, x.lon); if (d < Math.max(200, dt * 200)) this.distTraveled += d; }
        this.pos = [x.lat, x.lon];
      }
      // gaz %12'nin üstünde ya da yer hızı 3 m/s'nin üstünde → havada
      if (armed && (x.throttle > 12 || x.groundspeed > 3)) this.timeInAir += Math.min(dt, 3);
      if (!armed) return;
      const up = (k, val) => { if (fin(val) && !(this[k] >= val)) this[k] = Number(val); };
      up('maxAlt', x.altRel); up('maxSpeed', x.groundspeed); up('maxAirspeed', x.airspeed); up('maxClimb', x.climb); up('maxCurrent', x.current);
      if (fin(x.climb)) up('maxSink', -x.climb);
      if (has && (x.homeLat || x.homeLon)) up('maxDist', distance(x.lat, x.lon, x.homeLat, x.homeLon));
      if (x.voltage > 1 && !(this.minVoltage <= x.voltage)) this.minVoltage = x.voltage;
    }
    data() { const { pos, at, wasArmed, ...rest } = this; return rest; }
  }

  // ---- Bağlantı istatistikleri (ConnectionStats.cs: 3 sn pencere) ----
  class LinkStats {
    constructor(win = 3000) { this.win = win; this.q = []; this.base = null; this.maxGap = 0; this.lastRx = null; }
    reset() { const l = this.q[this.q.length - 1]; this.base = l ? { ...l.s } : null; this.maxGap = 0; }
    gap(now) { if (this.lastRx !== null) this.maxGap = Math.max(this.maxGap, now - this.lastRx); this.lastRx = now; }
    push(st, now) {
      const l = this.q[this.q.length - 1];
      if (l && (st.rxMsgs < l.s.rxMsgs || st.lost < l.s.lost)) { this.q = []; this.base = null; this.maxGap = 0; this.lastRx = null; }
      this.q.push({ t: now, s: { rxBytes: st.rxBytes, txBytes: st.txBytes, rxMsgs: st.rxMsgs, txMsgs: st.txMsgs || 0, lost: st.lost || 0 } });
      while (this.q.length > 2 && this.q[1].t <= now - this.win) this.q.shift();
    }
    get() {
      const a = this.q[0]; const b = this.q[this.q.length - 1];
      if (!a) return null;
      const dt = (b.t - a.t) / 1000; const d = (k) => (dt > 0 ? (b.s[k] - a.s[k]) / dt : 0); const base = this.base || { rxBytes: 0, txBytes: 0, rxMsgs: 0, txMsgs: 0, lost: 0 };
      const got = b.s.rxMsgs - a.s.rxMsgs; const lost = b.s.lost - a.s.lost;
      return { rxRate: d('rxBytes'), txRate: d('txBytes'), msgRate: d('rxMsgs'), quality: got + lost > 0 ? (got / (got + lost)) * 100 : dt > 0 ? 0 : 100, rxBytes: b.s.rxBytes - base.rxBytes, txBytes: b.s.txBytes - base.txBytes, rxMsgs: b.s.rxMsgs - base.rxMsgs, txMsgs: b.s.txMsgs - base.txMsgs, lost: b.s.lost - base.lost, maxGap: this.maxGap };
    }
  }

  // ---- EKF ----
  const EKF_FLAGS = [[1, 'attitude'], [2, 'velocity_horiz'], [4, 'velocity_vert'], [8, 'pos_horiz_rel'], [16, 'pos_horiz_abs'], [32, 'pos_vert_abs'], [64, 'pos_vert_agl'], [128, 'const_pos_mode'], [256, 'pred_pos_horiz_rel'], [512, 'pred_pos_horiz_abs'], [1024, 'uninitialized']];
  const EKF_MUST = new Set(['velocity_horiz', 'pos_horiz_abs', 'pos_vert_abs']); // kapalıysa kırmızı (EKFStatus.cs)
  const EKF_BAD = new Set(['const_pos_mode', 'uninitialized']);
  const ekfFlags = (flags) => EKF_FLAGS.map(([bit, name]) => { const on = (Number(flags) & bit) !== 0; return { name, on, bad: (EKF_MUST.has(name) && !on) || (EKF_BAD.has(name) && on) }; });
  const ekfLevel = (v) => (!fin(v) ? '' : v > 0.8 ? 'bad' : v > 0.5 ? 'warn' : 'ok');
  const vibeLevel = (v) => (!fin(v) ? '' : v > 60 ? 'bad' : v > 30 ? 'warn' : 'ok');

  // ---- Kurma öncesi denetim (PrearmStatus.cs) ----
  const PREARM_BIT = 0x10000000; // MAV_SYS_STATUS_PREARM_CHECK
  function prearmState(sys) {
    if (!sys) return { known: false, ok: false };
    const has = (k) => Math.floor(Number(sys[k]) / PREARM_BIT) % 2 === 1;
    return { known: has('onboard_control_sensors_present'), ok: has('onboard_control_sensors_health') };
  }
  // Son istekten bu yana gelen farklı "PreArm:" metinleri
  const prearmTexts = (texts, since) => [...new Set((texts || []).filter((m) => m.t >= since && /^PreArm:/i.test(m.text)).map((m) => m.text.replace(/^PreArm:\s*/i, '').trim()))];

  // ---- Yakınlık (Proximity.cs / directionState) ----
  class Proximity {
    constructor() { this.list = new Map(); }
    // DISTANCE_SENSOR: yön 0 = ileri, 1…7 = saat yönünde 45°; 24 = yukarı, 25 = aşağı. Geçerlilik 3 sn, dilim 45°
    sensor(f, now) {
      const o = Number(f.orientation);
      if (!(o <= 7) && o !== 24 && o !== 25) return;
      const key = `s${f.id}:${o}`;
      if (f.current_distance >= f.max_distance || f.current_distance <= f.min_distance) { this.list.delete(key); return; }
      this.list.set(key, { angle: o <= 7 ? o * 45 : null, up: o === 24, down: o === 25, size: 45, dist: f.current_distance / 100, max: f.max_distance / 100, until: now + 3000 });
    }
    obstacle(f, now, yaw = 0) {
      const inc = f.increment ? f.increment : f.increment_f; // ArduPilot: increment 0 ise increment_f
      for (const k of [...this.list.keys()]) if (k.startsWith('o')) this.list.delete(k);
      if (!inc) return;
      const base = (f.angle_offset || 0) - (Number(f.frame) === 0 ? yaw : 0); // GLOBAL çerçeve gövdeye çevrilir
      const d = f.distances || [];
      for (let i = 0; i < d.length; i++) {
        if (i * Math.abs(inc) >= 360) break;
        if (d[i] === 65535 || d[i] > f.max_distance || d[i] < f.min_distance) continue;
        this.list.set(`o${i}`, { angle: (((base + i * inc) % 360) + 360) % 360, size: Math.abs(inc), dist: d[i] / 100, max: f.max_distance / 100, until: now + 1000 });
      }
    }
    get(now) { for (const [k, x] of this.list) if (x.until < now) this.list.delete(k); return [...this.list.values()]; }
  }

  // ---- ADS-B ----
  const ADSB_TTL = 30000;
  class Adsb {
    constructor() { this.list = new Map(); }
    vehicle(f, now) {
      const id = Number(f.ICAO_address); const flags = Number(f.flags) || 0;
      if (!(flags & 1) && !f.lat && !f.lon) return;
      const old = this.list.get(id) || {};
      this.list.set(id, { ...old, id, lat: f.lat / 1e7, lon: f.lon / 1e7, alt: f.altitude / 1000, heading: f.heading / 100, speed: f.hor_velocity / 100, climb: f.ver_velocity / 100, squawk: f.squawk, callsign: String(f.callsign || '').replace(/\0.*$/, '').trim(), type: f.emitter_type, at: now });
    }
    collision(f) { const p = this.list.get(Number(f.id)); if (p) p.threat = Number(f.threat_level); }
    get(now) { for (const [k, x] of this.list) if (now - x.at > ADSB_TTL) this.list.delete(k); return [...this.list.values()]; }
  }

  // ---- Kamera izi (ImageProjection.cs: düz zemin) ----
  function euler(r, p, y) { // gövde → kuzey-doğu-aşağı dönüşüm matrisi
    const [cr, sr, cp, sp, cy, sy] = [Math.cos(r), Math.sin(r), Math.cos(p), Math.sin(p), Math.cos(y), Math.sin(y)];
    return [[cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy], [cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy], [-sp, sr * cp, cr * cp]];
  }
  // cam: { lat, lon, agl (yerden m), roll, pitch, yaw } derece; pitch 0 = tam aşağı bakan kamera → [[enlem, boylam]×4] | null
  function footprint({ lat, lon, agl, roll = 0, pitch = 0, yaw = 0 }, hfov = 63, vfov = 43) {
    if (!(agl > 0) || !fin(lat) || !fin(lon)) return null;
    const R = euler(roll * RAD, pitch * RAD, yaw * RAD);
    const w = Math.tan((hfov / 2) * RAD); const hgt = Math.tan((vfov / 2) * RAD);
    const out = [];
    for (const [f, r] of [[hgt, w], [hgt, -w], [-hgt, -w], [-hgt, w]]) {
      const v = [0, 1, 2].map((i) => R[i][0] * f + R[i][1] * r + R[i][2]);
      if (v[2] <= 0.05) return null; // ufka bakan köşe: yere değmez
      const n = (v[0] / v[2]) * agl; const e = (v[1] / v[2]) * agl;
      out.push(offset(lat, lon, Math.atan2(e, n) / RAD, Math.hypot(n, e)));
    }
    return out;
  }
  // Gimbal bakış noktası: pitch (− aşağı), yaw kuzeye göre → [enlem, boylam] | null
  function lookAt(lat, lon, agl, pitch, yaw) { if (!(agl > 0) || !(pitch < -2) || !fin(lat)) return null; const d = pitch <= -89.9 ? 0 : agl / Math.tan(-pitch * RAD); return offset(lat, lon, yaw, d); }
  function quatEuler(q) {
    const [w, x, y, z] = q;
    return { roll: deg(Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))), pitch: deg(Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))))), yaw: deg(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))) };
  }
  // GIMBAL_DEVICE_ATTITUDE_STATUS bayrakları: yaw araç çerçevesindeyse araç yönü eklenir (GimbalManagerProtocol.YawInVehicleFrame)
  function gimbalAngles(f, vehicleYaw = 0) {
    const e = quatEuler(f.q || [1, 0, 0, 0]); const fl = Number(f.flags) || 0;
    const inVehicle = fl & 64 ? false : fl & 32 ? true : !(fl & 16);
    return { roll: e.roll, pitch: e.pitch, yaw: (((inVehicle ? e.yaw + vehicleYaw : e.yaw) % 360) + 360) % 360, yawBody: inVehicle ? e.yaw : wrap180(e.yaw - vehicleYaw), lock: !!(fl & 16) };
  }
  const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

  // ---- POI dosyası (Utilities/POI.cs: enlem⇥boylam⇥ad) ----
  const poiKey = (p) => `${Number(p.lat).toFixed(7)}\t${Number(p.lon).toFixed(7)}\t${p.name}`;
  const poiToText = (list) => list.map((p) => `${poiKey({ ...p, name: String(p.name).replace(/[\t\r\n]+/g, ' ') })}\r\n`).join('');
  function poiFromText(text, held = []) {
    const seen = new Set(held.map(poiKey)); const out = [];
    for (const line of String(text).split(/\r?\n/)) {
      const c = line.split('\t'); if (c.length < 3) continue;
      const p = { lat: Number(c[0]), lon: Number(c[1]), name: c[2].trim() };
      if (!c[0].trim() || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180 || seen.has(poiKey(p))) continue;
      seen.add(poiKey(p)); out.push(p);
    }
    return out;
  }

  // ---- KML / KMZ (uçuşa yasak bölge ve bindirme) ----
  function parseKml(text) {
    const xml = String(text).replace(/<!--[\s\S]*?-->/g, ''); const out = [];
    const coords = (x) => unxml(x).trim().split(/\s+/).map((c) => c.split(',').map(Number)).filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[1]) <= 90 && Math.abs(c[0]) <= 180).map((c) => [c[1], c[0]]);
    const marks = tags(xml, 'Placemark');
    for (const pm of marks) {
      const name = tag(pm.inner, 'name');
      for (const pg of tags(pm.inner, 'Polygon')) { const o = tags(pg.inner, 'outerBoundaryIs')[0] || pg; const c = tags(o.inner, 'coordinates')[0]; const pts = c ? coords(c.inner) : []; if (pts.length >= 3) out.push({ kind: 'polygon', name, points: pts }); }
      for (const ls of tags(pm.inner, 'LineString')) { const c = tags(ls.inner, 'coordinates')[0]; const pts = c ? coords(c.inner) : []; if (pts.length >= 2) out.push({ kind: 'line', name, points: pts }); }
      for (const pt of tags(pm.inner, 'Point')) { const c = tags(pt.inner, 'coordinates')[0]; const pts = c ? coords(c.inner) : []; if (pts.length) out.push({ kind: 'point', name, points: pts.slice(0, 1) }); }
    }
    return out;
  }
  // KMZ içindeki ilk .kml dosyası (ZIP merkezî dizini; sıkıştırma 0 ya da 8)
  async function kmzToKml(data) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let e = b.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('zip');
    let p = dv.getUint32(e + 16, true);
    for (let i = dv.getUint16(e + 10, true); i > 0 && p + 46 <= b.length && dv.getUint32(p, true) === 0x02014b50; i--) {
      const [method, size, nl, xl, cl, at] = [dv.getUint16(p + 10, true), dv.getUint32(p + 20, true), dv.getUint16(p + 28, true), dv.getUint16(p + 30, true), dv.getUint16(p + 32, true), dv.getUint32(p + 42, true)];
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
      if (/\.kml$/i.test(name)) {
        const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
        const raw = b.slice(start, start + size);
        if (method === 0) return new TextDecoder().decode(raw);
        if (method !== 8) throw new Error('zip');
        return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      }
      p += 46 + nl + xl + cl;
    }
    throw new Error('no_kml');
  }
  function inside(lat, lon, pts) {
    let r = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if ((pts[i][0] > lat) !== (pts[j][0] > lat) && lon < ((pts[j][1] - pts[i][1]) * (lat - pts[i][0])) / (pts[j][0] - pts[i][0]) + pts[i][1]) r = !r;
    return r;
  }

  // ---- Görevi sürdür (BUT_resumemis_Click) ----
  // Hedef öğeden (1 = ilk öğe) önceki kalkışlar ve DO_/CONDITION_ komutları kalır, konum öğeleri atılır.
  // Atılan yere dönen atlamalar anlamsızlaşacağı için önceki DO_JUMP'lar da atılır, sonrakilerin hedefi yeniden numaralanır.
  function resumeMission(doc, from, mission) {
    const items = doc.items || []; const target = Math.min(Math.max(1, Math.round(from) || 1), items.length) - 1;
    const cmds = mission.toMav(doc, { firmware: 'ardupilot' }).mission.slice(1).map((o) => o.command);
    const TAKEOFF = 22; const LAST = 95; const DO_LAST = 240; const JUMP = 177;
    const keep = items.map((_, i) => i >= target || cmds[i] === TAKEOFF || (cmds[i] >= LAST && cmds[i] <= DO_LAST && cmds[i] !== JUMP));
    const index = new Map(); let n = 0;
    keep.forEach((k, i) => { if (k) index.set(i, n++); });
    const out = items.filter((_, i) => keep[i]).map((it) => {
      if (it.type !== 'jump') return it;
      let to = Math.max(0, (it.p.item || 1) - 1); while (to < items.length - 1 && !index.has(to)) to++;
      return { ...it, p: { ...it.p, item: (index.get(to) ?? 0) + 1 } };
    });
    const alt = items[target] && fin(items[target].alt) ? Number(items[target].alt) : 0;
    return { doc: { ...doc, items: out, patterns: {} }, alt, dropped: items.length - out.length };
  }
  // Tıklanan noktaya en yakın görev noktası → { index, dist } | null
  function nearestWp(path, lat, lon) { let best = null; for (const p of path || []) { if (!(p.index >= 0)) continue; const d = distance(lat, lon, p.lat, p.lon); if (!best || d < best.dist) best = { index: p.index, dist: d }; } return best; }

  // ---- Komut listesi (FlightData.actions) ----
  // cmd: MAV_CMD adı, p: parametreler, int: COMMAND_INT; msg: ileti; danger: onay kırmızı
  const NAN = NaN;
  const ACTIONS = [
    { id: 'loiter', cmd: 'NAV_LOITER_UNLIM' }, { id: 'rtl', cmd: 'NAV_RETURN_TO_LAUNCH' },
    { id: 'preflightcal', cmd: 'PREFLIGHT_CALIBRATION', p: (v) => [v && (v.vehicle === 'copter' || v.vehicle === 'heli') ? 1 : 0, 0, 1], timeoutMs: 15000 },
    { id: 'missionstart', cmd: 'MISSION_START' }, { id: 'reboot', cmd: 'PREFLIGHT_REBOOT_SHUTDOWN', p: [1], danger: true, retries: 0 },
    { id: 'trigger', cmd: 'DO_DIGICAM_CONTROL', p: [0, 0, 0, 0, 1] },
    { id: 'systime', msg: 'SYSTEM_TIME' }, { id: 'battreset', cmd: 'BATTERY_RESET', p: [255, 100] },
    { id: 'adsbident', cmd: 'DO_ADSB_OUT_IDENT' },
    { id: 'scriptrestart', cmd: 'SCRIPTING', p: [3], int: true }, { id: 'scriptstop', cmd: 'SCRIPTING', p: [2], int: true },
    { id: 'hlon', cmd: 'CONTROL_HIGH_LATENCY', p: [1] }, { id: 'hloff', cmd: 'CONTROL_HIGH_LATENCY', p: [0] },
    { id: 'safety', msg: 'SET_MODE', danger: true },
    { id: 'parachute', cmd: 'DO_PARACHUTE', p: [2], danger: true },
    { id: 'enginestart', cmd: 'DO_ENGINE_CONTROL', p: [1], danger: true }, { id: 'enginestop', cmd: 'DO_ENGINE_CONTROL', p: [0], danger: true },
    { id: 'terminate', cmd: 'DO_FLIGHTTERMINATION', p: [1], danger: true },
    { id: 'formatsd', cmd: 'STORAGE_FORMAT', p: [1, 1], int: true, danger: true, timeoutMs: 20000 },
    { id: 'massstorage', cmd: 'PREFLIGHT_REBOOT_SHUTDOWN', p: [5], danger: true, retries: 0 },
  ];
  const actionParams = (a, v) => (typeof a.p === 'function' ? a.p(v) : a.p || []);
  // Güvenlik anahtarı: SET_MODE base_mode = SAFETY_ARMED (128); custom_mode motor denetimi açıksa 1, değilse 0
  const MOTOR_BIT = 0x8000;
  const safetyFields = (sys) => ({ base_mode: 128, custom_mode: sys && Math.floor(Number(sys.onboard_control_sensors_enabled) / MOTOR_BIT) % 2 === 1 ? 1 : 0 });

  // ---- Transponder (uAvionix ADS-B Out) ----
  const NIC = ['—', '<20.0NM', '<8.0NM', '<4.0NM', '<2.0NM', '<1.0NM', '<0.3NM', '<0.2NM', '<0.1NM', '<75m', '<25m', '<7.5m'];
  const NACP = ['—', '<10.0NM', '<4.0NM', '<2.0NM', '<1.0NM', '<0.5NM', '<0.3NM', '<0.1NM', '<0.05NM', '<30m', '<10m', '<3m'];
  const XMODE = { stby: 0, on: 16 | 64 | 128, alt: 16 | 32 | 64 | 128 };
  function xpdrStatus(f) {
    const st = Number(f.state) || 0; const fl = Number(f.fault) || 0; const n = Number(f.NIC_NACp) || 0; const modes = st & 240;
    return { mode: modes === 0 ? 'stby' : modes === XMODE.on ? 'on' : modes === XMODE.alt ? 'alt' : '', modes, ident: !!(st & 8), interrogated: !!(st & 2), airborne: !!(st & 1), squawk: Number(f.squawk) || 0, flight: String(f.flight_id || '').replace(/\0.*$/, '').trim(), nic: NIC[n & 15] || '—', nacp: NACP[(n >> 4) & 15] || '—', temp: f.boardTemp, maint: !!(fl & 128), txfail: !!(fl & 64), gpsUnavail: !!(fl & 32), gpsNoFix: !!(fl & 16), offline: !!(fl & 8) };
  }
  const validSquawk = (s) => /^[0-7]{4}$/.test(String(s).trim());
  const xpdrControl = ({ modes = 0, ident = false, squawk = 1200, flight = '' }) => ({ baroAltMSL: 2147483647, squawk: Number(squawk) || 0, state: (modes & 240) | (ident ? 8 : 0), emergencyStatus: 0, flight_id: String(flight).toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 8), x_bit: 0 });

  // Gösterge sinyali: ağırlıklı video eşleme vb. için MJPEG çerçeve ayırıcısı (fdvideo hizmeti de kullanır)
  // JPEG akışından tam kareleri çıkarır: FF D8 … FF D9
  class JpegSplitter {
    constructor(max = 16 << 20) { this.buf = null; this.max = max; }
    push(chunk) {
      const out = []; let b = this.buf ? concat(this.buf, chunk) : chunk;
      for (;;) {
        const s = find(b, 0xd8, 0); if (s < 0) { b = b.length && b[b.length - 1] === 0xff ? b.subarray(b.length - 1) : null; break; }
        const e = find(b, 0xd9, s + 2); if (e < 0) { b = b.length - s > this.max ? null : b.subarray(s); break; }
        out.push(b.slice(s, e + 2)); b = b.subarray(e + 2);
      }
      this.buf = b && b.length ? b : null;
      return out;
    }
  }
  const find = (b, second, from) => { for (let i = b.indexOf(0xff, from); i >= 0 && i + 1 < b.length; i = b.indexOf(0xff, i + 1)) if (b[i + 1] === second) return i; return -1; };
  const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

  const FD = { FIELDS: F, field, value, show, conv, rawFields, distance, bearing, offset, circle, parseCoords, OPS, OP_TEXT, compare, check, fill, Warnings, CHECKLIST, checklistFromXml, checklistToXml, warningsFromXml, speech, Speaker, Stats, LinkStats, ekfFlags, ekfLevel, vibeLevel, prearmState, prearmTexts, Proximity, Adsb, footprint, lookAt, quatEuler, gimbalAngles, wrap180, poiKey, poiToText, poiFromText, parseKml, kmzToKml, inside, resumeMission, nearestWp, ACTIONS, actionParams, safetyFields, XMODE, xpdrStatus, xpdrControl, validSquawk, JpegSplitter, NAN };
  if (typeof module !== 'undefined' && module.exports) module.exports = FD; else root.FD = FD;
})(typeof self !== 'undefined' ? self : this);
