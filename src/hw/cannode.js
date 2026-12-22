'use strict';
// DroneCAN düğümü: düğüm listesi, kimlik dağıtıcı, parametre, dosya, yazılım güncelleme, inceleyici.
// Taşıyıcıdan bağımsız: `sendFrame({id,data,fd})` verilir, gelen çerçeveler `feed()` ile beslenir.
const { EventEmitter } = require('events');
const dc = require('./dronecan');

const NS = 'uavcan.protocol.NodeStatus';
const INFO = 'uavcan.protocol.GetNodeInfo';
const ALLOC = 'uavcan.protocol.dynamic_node_id.Allocation';
const GETSET = 'uavcan.protocol.param.GetSet';
const OPCODE = 'uavcan.protocol.param.ExecuteOpcode';
const RESTART = 'uavcan.protocol.RestartNode';
const BEGIN = 'uavcan.protocol.file.BeginFirmwareUpdate';
const READ = 'uavcan.protocol.file.Read';
const WRITE = 'uavcan.protocol.file.Write';
const DELETE = 'uavcan.protocol.file.Delete';
const DIRENT = 'uavcan.protocol.file.GetDirectoryEntryInfo';
const TUNNEL = 'uavcan.tunnel.Targetted';
const MODE_UPDATE = 3;
const FW_NAME = 'fw.bin';
const DESCRIPTORS = [[0xd7, 0xe4, 0xf7, 0xba, 0xd0, 0x0f, 0x9b, 0xee], [0x40, 0xa2, 0xe4, 0xf1, 0x64, 0x68, 0x91, 0x06]].map((a) => Buffer.from(a));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uidHex = (a) => Buffer.from(a || []).toString('hex').toUpperCase();
const fail = (error, detail) => Object.assign(new Error(detail || error), { code: error });

/** GetSet yanıtını düz nesneye çevirir. */
function flatParam(v) {
  const kind = Object.keys(v.value || {})[0] || 'empty';
  const one = (o) => { const k = Object.keys(o || {})[0]; return !k || k === 'empty' ? undefined : k === 'string_value' ? dc.str(o[k]) : k === 'boolean_value' ? !!o[k] : o[k]; };
  return { name: dc.str(v.name), type: { integer_value: 'int', real_value: 'real', boolean_value: 'bool', string_value: 'string' }[kind] || 'empty', value: one(v.value), def: one(v.default_value), min: one(v.min_value), max: one(v.max_value) };
}
function paramValue(type, value) {
  if (type === 'int') return { integer_value: typeof value === 'string' ? value : Math.trunc(Number(value) || 0) };
  if (type === 'real') return { real_value: Number(value) || 0 };
  if (type === 'bool') return { boolean_value: value === true || Number(value) > 0 ? 1 : 0 };
  if (type === 'string') return { string_value: String(value) };
  return { empty: {} };
}

/** Yazılım içindeki uygulama tanımlayıcısından görüntü CRC'sini bulur (yoksa null). */
function imageCrc(fw) {
  for (const sig of DESCRIPTORS) {
    const at = fw.indexOf(sig);
    if (at >= 0 && at + 16 <= fw.length) return String(fw.readBigUInt64LE(at + 8));
  }
  return null;
}

class CanNode extends EventEmitter {
  constructor({ sendFrame, nodeId = 127, name = 'org.masterplanner', version = [1, 0], allocator = true, announce = true, allocated = {} }) {
    super();
    this.setMaxListeners(50);
    this.sendFrame = sendFrame; this.nodeId = nodeId; this.name = name; this.version = version;
    this.allocator = allocator; this.announce = announce;
    this.rx = new dc.Assembler();
    this.nodes = new Map();         // id → { id, status, info, seen }
    this.allocated = new Map(Object.entries(allocated).map(([k, v]) => [Number(k), v])); // id → uid
    this.stats = new Map();         // inceleyici: src|ad|parça → { … }
    this.files = new Map();         // ad → Buffer
    this.counters = { rx: 0, tx: 0, rxBytes: 0, errors: 0 };
    this.tids = new Map(); this.pending = new Set();
    this.alloc = { bytes: [], at: 0 };
    this.start = Date.now();
    this.timer = setInterval(() => this.tick(), 1000);
    if (this.timer.unref) this.timer.unref();
  }

  close() { clearInterval(this.timer); for (const p of this.pending) p.cancel(); this.pending.clear(); this.closed = true; }

  nextTid(key) { const v = ((this.tids.get(key) ?? -1) + 1) & 31; this.tids.set(key, v); return v; }

  emitTransfer(name, part, value, opts = {}) {
    if (this.closed) return;
    const tid = opts.tid ?? this.nextTid(`${name}|${part}|${opts.dest || 0}`);
    const frames = dc.pack({ name, part, value, source: this.nodeId, dest: opts.dest || 0, priority: opts.priority ?? 30, tid });
    for (const f of frames) { this.counters.tx++; this.emit('frame', f, 'tx'); this.sendFrame(f); }
    return tid;
  }
  broadcast(name, value, opts) { return this.emitTransfer(name, 'msg', value, opts); }

  tick() {
    const now = Date.now();
    if (this.announce) this.broadcast(NS, { uptime_sec: Math.floor((now - this.start) / 1000), health: 0, mode: 0, sub_mode: 0, vendor_specific_status_code: 0 });
    for (const n of this.nodes.values()) {
      const online = now - n.seen < 3000;
      if (n.online !== online) { n.online = online; this.emit('nodes'); }
      if (online && !n.info && now - (n.asked || 0) > 2500) { n.asked = now; this.emitTransfer(INFO, 'req', {}, { dest: n.id }); }
    }
    for (const s of this.stats.values()) { s.rate = s.window * 1000 / Math.max(1, now - s.windowAt); s.window = 0; s.windowAt = now; }
  }

  feed(frame) {
    if (this.closed) return;
    this.counters.rx++; this.counters.rxBytes += frame.data.length;
    this.emit('frame', frame, 'rx');
    const t = this.rx.feed(frame);
    if (!t) return;
    if (t.error) { this.counters.errors++; this.emit('badframe', t); return; }
    this.track(t);
    if (!t.name) return;
    if (t.service && t.dest !== this.nodeId) return;
    this.handle(t);
    this.emit('transfer', t);
  }

  track(t) {
    const now = Date.now();
    const key = `${t.source}|${t.service ? `s${t.typeId}${t.part}` : `m${t.typeId}`}`;
    let s = this.stats.get(key);
    if (!s) { s = { key, source: t.source, name: t.name, typeId: t.typeId, part: t.part, count: 0, window: 0, windowAt: now, rate: 0 }; this.stats.set(key, s); }
    s.count++; s.window++; s.last = now; s.size = t.size; s.value = t.value; s.raw = t.raw ? t.raw.toString('hex') : undefined;
  }

  node(id) { let n = this.nodes.get(id); if (!n) { n = { id, online: true, seen: Date.now() }; this.nodes.set(id, n); this.emit('nodes'); } return n; }

  handle(t) {
    const v = t.value;
    if (t.name === NS) { const n = this.node(t.source); const reborn = n.status && v.uptime_sec < n.status.uptime_sec; n.status = v; n.seen = Date.now(); if (reborn) { n.info = null; n.asked = 0; } this.emit('status', n); return; }
    if (t.name === INFO) {
      if (t.part === 'res') {
        const n = this.node(t.source);
        n.info = { name: dc.str(v.name), hw: `${v.hardware_version.major}.${v.hardware_version.minor}`, hwMajor: v.hardware_version.major, sw: `${v.software_version.major}.${v.software_version.minor}`, commit: (v.software_version.vcs_commit >>> 0).toString(16).toUpperCase().padStart(8, '0'), crc: String(v.software_version.image_crc), uid: uidHex(v.hardware_version.unique_id) };
        if (v.status) { n.status = v.status; n.seen = Date.now(); }
        this.allocated.set(t.source, n.info.uid);
        this.emit('nodes');
      } else {
        this.emitTransfer(INFO, 'res', {
          status: { uptime_sec: Math.floor((Date.now() - this.start) / 1000), health: 0, mode: 0 },
          software_version: { major: this.version[0], minor: this.version[1] }, hardware_version: { major: 0, minor: 0, unique_id: [...Buffer.from('MasterPlanner'.padEnd(16, '\0'))] }, name: this.name,
        }, { dest: t.source, tid: t.tid, priority: t.priority });
      }
      return;
    }
    if (t.name === ALLOC && t.anonymous) { this.allocate(t); return; }
    if (t.name === READ && t.part === 'req') { this.serveFile(t); return; }
    if (t.name === 'uavcan.protocol.debug.LogMessage') {
      this.emit('log', { node: t.source, level: Object.values(v.level)[0], source: dc.str(v.source), text: dc.str(v.text), t: Date.now() });
    }
  }

  // ─── Dinamik düğüm kimliği dağıtımı (merkezî) ───────────────────────────────
  allocate(t) {
    if (!this.allocator) return;
    const v = t.value; const now = Date.now();
    if (v.first_part_of_unique_id) this.alloc = { bytes: [...v.unique_id], at: now };
    else if (this.alloc.bytes.length && now - this.alloc.at < 1500) { this.alloc.bytes.push(...v.unique_id); this.alloc.at = now; }
    else { this.alloc.bytes = []; return; }
    let id = 0;
    const uid = this.alloc.bytes.slice(0, 16);
    if (uid.length >= 16) { id = this.pickId(uidHex(uid), v.node_id); this.alloc.bytes = []; }
    this.broadcast(ALLOC, { node_id: id, first_part_of_unique_id: false, unique_id: uid }, { priority: t.priority, tid: t.tid });
    if (id) this.emit('allocated', { id, uid: uidHex(uid) });
  }
  pickId(uid, wanted) {
    for (const [id, u] of this.allocated) if (u === uid) return id;
    const free = (id) => id !== this.nodeId && !this.nodes.has(id) && !this.allocated.has(id);
    let id = wanted > 0 && wanted <= 125 && free(wanted) ? wanted : 0;
    for (let a = 125; !id && a >= 1; a--) if (free(a)) id = a;
    if (id) this.allocated.set(id, uid);
    return id;
  }

  // ─── İstek/yanıt ────────────────────────────────────────────────────────────
  request(dest, name, value = {}, { timeoutMs = 1000, retries = 3, match } = {}) {
    return new Promise((resolve, reject) => {
      let tries = 0; let timer = null; const tids = new Set();
      const done = (fn, arg) => { clearTimeout(timer); this.off('transfer', on); this.pending.delete(entry); fn(arg); };
      const on = (t) => { if (t.name === name && t.part === 'res' && t.source === dest && tids.has(t.tid) && (!match || match(t.value))) done(resolve, t.value); };
      const entry = { cancel: () => done(reject, fail('link_closed')) };
      const send = () => {
        if (tries++ > retries) { done(reject, fail('timeout')); return; }
        tids.add(this.emitTransfer(name, 'req', value, { dest }));
        timer = setTimeout(send, timeoutMs);
      };
      if (this.closed) { reject(fail('link_closed')); return; }
      this.pending.add(entry);
      this.on('transfer', on);
      send();
    });
  }

  // ─── Parametreler ───────────────────────────────────────────────────────────
  async getParams(dest, onProgress) {
    const out = []; const seen = new Set();
    for (let index = 0; index < 8192; index++) {
      const p = flatParam(await this.request(dest, GETSET, { index, value: { empty: {} }, name: '' }, { timeoutMs: 400, retries: 5 }));
      if (!p.name || seen.has(p.name)) break;
      seen.add(p.name); out.push({ index, ...p });
      if (onProgress) onProgress(out.length, p);
    }
    return out;
  }
  async setParam(dest, name, type, value) {
    const r = flatParam(await this.request(dest, GETSET, { index: 0, value: paramValue(type, value), name }, { match: (v) => dc.str(v.name) === name }));
    return r;
  }
  /** op: 'save' | 'erase' */
  async opcode(dest, op) {
    const c = dc.constants(OPCODE, 'req');
    const r = await this.request(dest, OPCODE, { opcode: op === 'erase' ? c.OPCODE_ERASE : c.OPCODE_SAVE, argument: 0 });
    return !!r.ok;
  }
  async restart(dest) {
    const r = await this.request(dest, RESTART, { magic_number: dc.constants(RESTART, 'req').MAGIC_NUMBER });
    return !!r.ok;
  }

  // ─── Dosyalar ───────────────────────────────────────────────────────────────
  serveFile(t) {
    const path = dc.str(t.value.path.path);
    const key = [...this.files.keys()].find((k) => k === path || (path && k.startsWith(path) && path.length >= k.length - 1));
    const file = key && this.files.get(key);
    const offset = Number(t.value.offset);
    const data = file ? file.subarray(offset, offset + 256) : Buffer.alloc(0);
    this.emitTransfer(READ, 'res', { error: { value: file ? 0 : 2 }, data }, { dest: t.source, tid: t.tid, priority: t.priority });
    if (file) this.emit('fileread', { node: t.source, name: key, sent: Math.min(file.length, offset + data.length), size: file.length, done: offset + data.length >= file.length });
  }
  async listDir(dest, path = '/') {
    const out = [];
    for (let i = 0; i < 1000; i++) {
      const r = await this.request(dest, DIRENT, { entry_index: i, directory_path: { path } }, { timeoutMs: 2000, retries: 2 });
      if (r.error.value !== 0) break;
      const full = dc.str(r.entry_full_path.path);
      const c = dc.typeOf('uavcan.protocol.file.EntryType').msg.c;
      out.push({ name: full.replace(/\/$/, '').split('/').pop(), path: full, dir: !!(r.entry_type.flags & c.FLAG_DIRECTORY) });
    }
    return out;
  }
  async readFile(dest, path, onProgress, cancelled = () => false) {
    const chunks = []; let offset = 0;
    for (;;) {
      if (cancelled()) throw fail('user');
      const r = await this.request(dest, READ, { offset, path: { path } }, { timeoutMs: 2000, retries: 5 });
      if (r.error.value !== 0) throw fail('hw_can_file', String(r.error.value));
      if (r.data.length) { chunks.push(Buffer.from(r.data)); offset += r.data.length; if (onProgress) onProgress(offset); }
      if (r.data.length < 256) return Buffer.concat(chunks);
    }
  }
  async writeFile(dest, path, data, onProgress, cancelled = () => false) {
    const room = dc.typeOf(WRITE).req.f.find((f) => f[0] === 'data')[1].d;
    for (let offset = 0; ; offset += room) {
      if (cancelled()) throw fail('user');
      const part = data.subarray(offset, offset + room);
      const r = await this.request(dest, WRITE, { offset, path: { path }, data: part }, { timeoutMs: 600, retries: 8 });
      if (r.error.value !== 0) throw fail('hw_can_file', String(r.error.value));
      if (onProgress) onProgress(Math.min(data.length, offset + part.length));
      if (!part.length) return true; // boş yazma: dosya sonu
    }
  }
  async deleteFile(dest, path) {
    const r = await this.request(dest, DELETE, { path: { path } });
    if (r.error.value !== 0) throw fail('hw_can_file', String(r.error.value));
    return true;
  }

  // ─── Yazılım güncelleme ─────────────────────────────────────────────────────
  async updateFirmware(dest, fw, { onProgress = () => {}, cancelled = () => false, stallMs = 60000 } = {}) {
    const crc = imageCrc(fw);
    const n = this.nodes.get(dest);
    if (crc !== null && n && n.info && n.info.crc === crc) return { skipped: true };
    this.files.set(FW_NAME, fw);
    let sent = 0; let last = Date.now(); let done = false;
    const onRead = (e) => { if (e.node !== dest || e.name !== FW_NAME) return; if (e.sent > sent) { sent = e.sent; last = Date.now(); onProgress(sent, fw.length, 'send'); } if (e.done) done = true; };
    this.on('fileread', onRead);
    try {
      onProgress(0, fw.length, 'begin');
      const c = dc.constants(BEGIN, 'res');
      const r = await this.request(dest, BEGIN, { source_node_id: this.nodeId, image_file_remote_path: { path: FW_NAME } }, { retries: 5 });
      if (r.error !== c.ERROR_OK && r.error !== c.ERROR_IN_PROGRESS) throw fail('hw_can_begin', dc.str(r.optional_error_message));
      while (!done) {
        await sleep(100);
        if (cancelled()) throw fail('user');
        if (this.closed) throw fail('link_closed');
        if (Date.now() - last > stallMs) throw fail('timeout');
      }
      onProgress(fw.length, fw.length, 'verify');
      // Düğüm yeni yazılımla dönene kadar bekle (en çok 30 sn).
      const until = Date.now() + 30000;
      while (Date.now() < until && !cancelled() && !this.closed) {
        const s = this.nodes.get(dest);
        if (s && s.status && s.status.mode !== MODE_UPDATE && s.online && s.info) return { ok: true, info: s.info };
        await sleep(200);
      }
      return { ok: true };
    } finally { this.off('fileread', onRead); this.files.delete(FW_NAME); }
  }

  // ─── Seri tünel (u-center vb. için) ─────────────────────────────────────────
  tunnelSend(target, data, { baud = 230400, lock = true, serialId = -1 } = {}) {
    const p = dc.typeOf('uavcan.tunnel.Protocol').msg.c; const o = dc.typeOf(TUNNEL).msg.c;
    this.broadcast(TUNNEL, { protocol: { protocol: p.GPS_GENERIC }, target_node: target, serial_id: serialId, options: lock ? o.OPTION_LOCK_PORT : 0, baudrate: baud, buffer: data });
  }
  sendRtcm(data) { for (let i = 0; i < data.length; i += 128) this.broadcast('uavcan.equipment.gnss.RTCMStream', { protocol_id: 3, data: data.subarray(i, i + 128) }); }
}

module.exports = { CanNode, imageCrc, flatParam, paramValue, TUNNEL };
