'use strict';
// SiK telsiz (3DR / RFD900 / HM-TRP) AT-RT komut kipi ve ayar çözümü.
// Kaynak: Radio/Sikradio.cs, SikRadio/RFD900.cs (TSession, TSetting), Radio/Models.cs.
const { sleep, err } = require('./port');
const { BOARDS, FREQS } = require('./sikboot');

const LINE = /^\s*(?:\[\d+\])?\s*([A-Z]\d+):\s*([^(=]+?)\s*(?:\(([^)]*)\)\[(\d+)\.\.(\d+)\])?\s*=\s*(\d+)\s*(?:\{([^}]*)\})?/;
const STEP = { MIN_FREQ: 500, MAX_FREQ: 500, MAX_WINDOW: 20 };

const range = (a, step, b) => { const o = []; for (let v = a; v < b; v += step) o.push(v); o.push(b); return o; };

/** Seçenek adlarını değerlerle eşler (CreateOptions). */
function optionList(name, min, max, value, labels) {
  if (!labels || !labels.length) return null;
  const ints = labels.map((l) => (/^-?\d+$/.test(l) ? Number(l) : null));
  if (ints.every((v) => v !== null)) {
    let scale = 1;
    if (name === 'SERIAL_SPEED') scale = ints.some((v) => v < 1000) ? 1 : 1 / 1000;
    else if (value && !ints.includes(value) && ints.some((v) => Math.trunc(v / 1000) === value)) scale = 1 / 1000;
    return ints.map((v, i) => ({ value: Math.trunc(v * scale + 1e-9), label: labels[i] }));
  }
  if (labels.length === 2) return [{ value: min, label: labels[0] }, { value: max, label: labels[1] }];
  if (labels.length === max - min + 1) return labels.map((label, i) => ({ value: min + i, label }));
  return null;
}

/** 'S2:AIR_SPEED(L)[4..1000]=125{4,64,…}' ya da 'S2: AIR_SPEED=64' → ayar; tanınmazsa null. */
function parseSetting(line) {
  const m = LINE.exec(line);
  if (!m || m[2] === 'RESERVED') return null;
  const s = { reg: m[1], name: m[2].replace(/\//g, '_').trim(), raw: m[2].trim(), value: Number(m[6]) };
  if (m[4] !== undefined) {
    s.min = Number(m[4]); s.max = Number(m[5]); s.step = STEP[s.name] || 1;
    const opts = optionList(s.name, s.min, s.max, s.value, m[7] ? m[7].split(',').filter(Boolean) : null);
    if (opts) s.options = opts;
  }
  return s;
}
const parseSettings = (text) => String(text || '').split(/\r?\n/).map(parseSetting).filter(Boolean);

const BAUDS = [1, 2, 4, 9, 19, 38, 57, 115];
const baudOpts = (list) => list.map((v) => ({ value: v, label: { 1: '1200', 2: '2400', 4: '4800', 9: '9600', 19: '19200', 38: '38400', 57: '57600', 111: '111100', 115: '115200', 230: '230400', 460: '460800' }[v] }));
const plain = (list) => list.map((v) => ({ value: v, label: String(v) }));
const FLAGS = new Set(['ECC', 'OPPRESEND', 'MANCHESTER', 'RTSCTS', 'GPI1_1R_CIN', 'GPO1_1R_COUT', 'GPO1_3SBUSIN', 'GPO1_3SBUSOUT', 'ENCRYPTION_LEVEL', 'SYNCANY', 'MASTERBACKUP']);

/** Telsiz ATI5? desteklemiyorsa Mission Planner'ın öntanımlı aralık/seçenekleri. */
function defaults(name, { board = 0, freq = 0, version = '' } = {}) {
  const x = !!(BOARDS[board] && BOARDS[board].x);
  const rfd = board === 0x42 || board === 0x43 || (board >= 0x81 && board <= 0x88);
  const async = /async/i.test(version);
  if (FLAGS.has(name)) return { flag: true, min: 0, max: 1, step: 1 };
  switch (name) {
    case 'SERIAL_SPEED': return { options: baudOpts(x ? [...BAUDS, 230, 460] : BAUDS) };
    case 'AIR_SPEED': return { options: plain(x ? [4, 64, 125, 250, 500] : [2, 4, 8, 16, 19, 24, 32, 48, 64, 96, 128, 192, 250]) };
    case 'NETID': return { min: 0, max: async ? 255 : x ? 65535 : 499, step: 1 };
    case 'TXPOWER': return { min: 0, max: rfd ? 30 : 20, step: 1 };
    case 'MIN_FREQ': case 'MAX_FREQ': {
      const f = FREQS[freq] || freq;
      if (f === 433) return { min: 414000, max: 460000, step: 50 };
      if (f === 470) return { min: 450000, max: 490000, step: 50 };
      if (f === 868) return { min: 849000, max: 889000, step: 1000 };
      return { min: 902000, max: 928000, step: 1000 };
    }
    case 'NUM_CHANNELS': return { min: 1, max: 50, step: 1 };
    case 'DUTY_CYCLE': return { min: 10, max: 100, step: 10 };
    case 'LBT_RSSI': return x ? { min: 0, max: 220, step: 25 } : { min: 0, max: 255, step: 1 };
    case 'MAX_WINDOW': return x ? { min: 20, max: 400, step: 20 } : { min: 33, max: 131, step: 1 };
    default: return {};
  }
}
/** Okunan ayarı sorgu aralıkları ve öntanımlılarla tamamlar. */
function describe(setting, ranges, ctx) {
  const r = ranges && ranges.find((x) => x.name === setting.name);
  const d = defaults(setting.name, ctx);
  const o = { reg: setting.reg, name: setting.name, value: setting.value };
  const src = r && (r.options || r.min !== undefined) ? r : d;
  for (const k of ['min', 'max', 'step', 'options']) if (src[k] !== undefined) o[k] = src[k];
  if (setting.name === 'MAVLINK' && !(r && r.options)) { delete o.min; delete o.max; o.mavlink = true; o.options = [0, 1, 2].map((v) => ({ value: v, label: ['RawData', 'Mavlink', 'LowLatency'][v] })); }
  if (d.flag || (o.min === 0 && o.max === 1 && !o.options)) o.flag = true;
  if (setting.name === 'FORMAT') o.readonly = true;
  if (o.options && !o.options.some((x) => x.value === o.value)) o.options = [...o.options, { value: o.value, label: String(o.value) }];
  return o;
}

const REQUIRED = ['AIR_SPEED', 'NETID', 'ECC', 'MAVLINK', 'MIN_FREQ', 'MAX_FREQ', 'NUM_CHANNELS', 'MAX_WINDOW', 'ENCRYPTION_LEVEL'];
const PRESETS = { mavlink: { MAVLINK: 1, MAX_WINDOW: 131 }, lowlatency: { MAVLINK: 2, MAX_WINDOW: 33 } };

const RSSI = /RSSI:\s*(\d+)\/(\d+)\s+L\/R noise:\s*(\d+)\/(\d+)(?:\s+pkts:\s*(\d+)\s+txe=(\d+)\s+rxe=(\d+)\s+stx=(\d+)\s+srx=(\d+)\s+ecc=(\d+)\/(\d+)\s+temp=(-?\d+)\s+dco=(-?\d+))?/;
/** 'L/R RSSI: 12/0  L/R noise: 17/0 pkts: 0 …' */
function parseRssi(line) {
  const m = RSSI.exec(line);
  if (!m) return null;
  const n = m.slice(1).map((v) => (v === undefined ? undefined : Number(v)));
  return { rssi: n[0], remRssi: n[1], noise: n[2], remNoise: n[3], pkts: n[4], txe: n[5], rxe: n[6], ecc: n[9], temp: n[11] };
}

/** Ayar dosyası ('AD = değer') */
const toFile = (settings, key) => `${[...settings.map((s) => `${s.name} = ${s.value}`), ...(key ? [`AESKEY = ${key}`] : [])].sort().join('\n')}\n`;
function fromFile(text) {
  const o = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*[;#]/.test(line)) continue;
    const m = /^\s*([\w/]+)\s*=\s*([^;#]*?)\s*(?:[;#].*)?$/.exec(line);
    if (m) o[m[1].replace(/\//g, '_')] = m[1] === 'AESKEY' ? m[2] : Number(m[2]);
  }
  return o;
}
/** Çelişkiler; MIN_FREQ > MAX_FREQ (CheckValid). */
function check(values) {
  const e = [];
  if (values.MIN_FREQ > values.MAX_FREQ) e.push('freq');
  if (values.MAVLINK === undefined && values.NETID === undefined) e.push('empty');
  return e;
}

const node = (s) => String(s || '').trim().replace(/^\[\d+\]\s*/, '');

class SikModem {
  constructor(port, { guardMs = 1500 } = {}) { this.port = port; this.guardMs = guardMs; }

  /** Saydam kipten AT kipine geçer; zaten AT kipindeyse hemen döner. */
  async enter(tries = 3) {
    for (let i = 0; i < tries; i++) {
      if (i === 0 && (await this.command('ATI', { ms: 300, retry: false }).then((r) => /SiK|RFD/i.test(r), () => false))) return true;
      await sleep(this.guardMs); this.port.flush();
      await this.port.write('+++');
      if ((await this.port.waitFor(['OK\r\n', 'OK\n'], Math.max(1500, this.guardMs * 2))) >= 0) return true;
    }
    return false;
  }
  leave() { return this.port.write('ATO\r\n'); }

  /** Komut gönderir; yankıdan sonraki yanıtı döndürür. multi: sessizliğe kadar bütün satırlar. */
  async command(cmd, { multi = false, ms = 1000, quietMs, retry = true } = {}) {
    for (let t = 0; t < (retry ? 2 : 1); t++) {
      await this.port.write('\r\n'); await sleep(50); this.port.flush();
      await this.port.write(`${cmd}\r\n`);
      let first = null; const until = Date.now() + ms;
      while (Date.now() < until) { const l = await this.port.readLine(Math.max(1, until - Date.now())); if (l === null) break; if (l.includes(cmd)) { first = true; break; } }
      if (!first) continue;
      const out = [];
      for (;;) {
        const l = await this.port.readLine(out.length ? (quietMs ?? ms) : ms * (cmd.startsWith('RT') ? 2 : 1));
        if (l === null) break;
        if (l) out.push(l);
        if (!multi && l) break;
      }
      return out.join('\n');
    }
    return '';
  }
  async ok(cmd) { return /OK/.test(await this.command(cmd)); }

  /** Yerel ya da uzak telsizin kimliği, ayarları ve anahtarı. */
  async read(remote = false, progress = () => {}) {
    const p = remote ? 'RT' : 'AT';
    progress(remote ? 'remote' : 'local');
    const version = node(await this.command(`${p}I`));
    if (!version || /ERROR/i.test(version)) return null;
    const num = (s) => { const v = node(s); return /^0x/i.test(v) ? parseInt(v, 16) : /^\d+$/.test(v) ? Number(v) : 0; };
    const board = num(await this.command(`${p}I2`));
    const freq = remote ? 0 : num(await this.command('ATI3'));
    this.freq = freq || this.freq;
    const lines = parseSettings(await this.command(`${p}I5`, { multi: true, quietMs: 300 }));
    if (!lines.length) return null;
    const ranges = await this.ranges(p);
    if (!remote) this.localRanges = ranges;
    const ctx = { board: board || this.board, freq: this.freq, version };
    if (!remote) this.board = board;
    const enc = node(await this.command(`${p}&E?`));
    const key = enc && !/ERROR/i.test(enc) && /^[0-9a-f]+$/i.test(enc) ? enc : null;
    const rssi = remote ? '' : await this.command('ATI7');
    return {
      version, board, boardName: (BOARDS[board] || {}).name || '', freq: FREQS[freq] || 0, key, rssi: parseRssi(rssi), rssiText: rssi,
      settings: lines.map((s) => describe(s, ranges || this.localRanges, ctx)),
    };
  }
  /** Aralık/seçenekler: yeni ATI10:n, yoksa ATI5?. */
  async ranges(p) {
    const out = [];
    for (let i = 0; i < 100; i++) {
      const l = await this.command(`${p}I10:${i}`, { retry: false });
      if (!l || /error/i.test(l)) { if (!i) break; return out; }
      if (/eof/i.test(l) || !l.includes('=')) return out.length ? out : null;
      const s = parseSetting(l); if (s) out.push(s);
    }
    const r = parseSettings(await this.command(`${p}I5?`, { multi: true, quietMs: 300 })).filter((s) => s.min !== undefined);
    return r.length ? r : null;
  }

  /** Değişen ayarları yazar. changes: [{ name, reg, value }] */
  async writeSettings(remote, changes, { key } = {}) {
    const p = remote ? 'RT' : 'AT'; const failed = [];
    for (const c of changes) {
      if (c.name === 'FORMAT') continue;
      let ok = await this.ok(`${p}${c.reg}=${c.value}`);
      if (!ok && remote && c.name === 'ENCRYPTION_LEVEL') { await this.command(`AT${c.reg}=${c.value}`); ok = true; }
      if (ok && (c.name === 'GPO1_1R_COUT' || c.name === 'GPO1_3SBUSOUT')) ok = await this.ok(`${p}P${c.value ? 'O' : 'I'}=1`);
      else if (ok && (c.name === 'GPI1_1R_CIN' || c.name === 'GPO1_3SBUSIN')) ok = await this.ok(`${p}PI=1`);
      if (!ok) failed.push(c.name);
    }
    if (key) if (/ERROR/i.test(await this.command(`${p}&E=${key}`))) failed.push('AESKEY');
    return failed;
  }
  async commit(remote) { const p = remote ? 'RT' : 'AT'; const ok = await this.ok(`${p}&W`); await this.port.write(`${p}Z\r\n`); await sleep(remote ? 300 : 100); return ok; }
  async factoryReset(remote) {
    const p = remote ? 'RT' : 'AT';
    await this.command(`${p}&T`, { retry: false });
    const ok = await this.ok(`${p}&F`);
    return (await this.commit(remote)) && ok;
  }
}

/** AES anahtarı uzunluğu (onaltılık hane); seviye etiketi '128b' gibi olabilir. */
function keyLength(setting) {
  if (!setting || !setting.value) return 0;
  const o = (setting.options || []).find((x) => x.value === setting.value);
  const m = o && /(\d+)b/.exec(o.label);
  return m ? Number(m[1]) / 4 : 32;
}

module.exports = { SikModem, parseSetting, parseSettings, describe, defaults, parseRssi, toFile, fromFile, check, keyLength, REQUIRED, PRESETS, range, err };
