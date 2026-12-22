'use strict';
// DroneCAN hizmeti (MP: ConfigDroneCAN, DroneCANInspector, DroneCANParams, DroneCANFileUI): MAVLink CAN iletimi, SLCAN ve çoklu yayın.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const dgram = require('dgram');
const { CanNode, TUNNEL } = require('../hw/cannode');
const dc = require('../hw/dronecan');
const slcan = require('../hw/slcan');
const { packMcast, parseMcast, group, PORT } = require('../hw/canlink');
const fw = require('../hw/periphfw');
const { sleep, err } = require('../hw/port');
const { openPort, portMethods } = require('../hw/ports');

const CMD_CAN_FORWARD = 32000;
const EXT = 0x80000000;
// MP'nin öntanımlı süzgeci: yalnız düğüm yönetimi için gerekenler
const ESSENTIAL = [0, 341, 1, 5, 11, 10, 40, 48, 45, 16383];
const KEY = 'hwcan-nodes';
const plain = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : Buffer.isBuffer(x) ? [...x] : x)));

function create(ctx) {
  let node = null; let link = null; let opts = {}; let log = null; let watch = null; let cancel = false; let busy = false; let lost = null;
  const tunnels = new Map(); const logs = []; let pushTimer = null;

  const list = () => (node ? [...node.nodes.values()].sort((a, b) => a.id - b.id).map((n) => ({ id: n.id, online: n.online !== false, status: n.status && plain(n.status), info: n.info })) : []);
  const state = () => ({ ok: true, running: !!node, transport: opts.transport, bus: opts.bus, counters: node && node.counters, log: log && log.path, lost, logs, tunnels: [...tunnels].map(([id, t]) => ({ node: id, port: t.port, kind: t.kind, clients: t.clients.size })) });
  const push = () => ctx.emit('state', state());
  const need = () => { if (!node) throw err('not_connected'); return node; };
  const pushNodes = () => { if (pushTimer) return; pushTimer = setTimeout(() => { pushTimer = null; ctx.emit('nodes', list()); }, 250); };

  // ─── Taşıyıcılar ────────────────────────────────────────────────────────────
  function viaMavlink({ bus = 1, reduce }) {
    let v = null; const onFrame = (m) => {
      if (m.name !== 'CAN_FRAME' && m.name !== 'CANFD_FRAME') return;
      const f = m.fields; if (f.bus !== bus - 1 || !(f.id & EXT)) return;
      const n = m.name === 'CANFD_FRAME' && f.len <= 15 && f.len > 8 ? dc.dlcToLen(f.len) : f.len;
      node.feed({ id: (f.id & 0x1FFFFFFF) >>> 0, data: Buffer.from(f.data).subarray(0, n), fd: m.name === 'CANFD_FRAME', ext: true });
    };
    const forward = (b) => { const x = ctx.vehicle(); if (x) x.send('COMMAND_LONG', { target_system: x.sysid, target_component: x.compid, command: CMD_CAN_FORWARD, confirmation: 0, param1: b, param2: 0, param3: 0, param4: 0, param5: 0, param6: 0, param7: 0 }); };
    const filter = (ids) => { const x = ctx.vehicle(); if (x) x.send('CAN_FILTER_MODIFY', { target_system: x.sysid, target_component: x.compid, bus: bus - 1, operation: 0, num_ids: ids.length, ids: [...ids, ...Array(16 - ids.length).fill(0)] }); };
    let timer = null;
    return {
      async open() {
        v = ctx.vehicle(); if (!v) throw err('not_connected');
        const r = await v.command(CMD_CAN_FORWARD, [bus], { timeoutMs: 2000, retries: 2 });
        if (!r.ok) throw err(r.error === 'unsupported' ? 'hw_can_forward' : r.error || 'failed', r.detail);
        ctx.session.on('message', onFrame);
        filter(reduce ? ESSENTIAL : []);
        timer = setInterval(() => forward(bus), 1000);
      },
      send(f) {
        const x = ctx.vehicle(); if (!x) return;
        const big = f.fd || f.data.length > 8; const data = Buffer.alloc(big ? 64 : 8); Buffer.from(f.data).copy(data);
        x.send(big ? 'CANFD_FRAME' : 'CAN_FRAME', { target_system: x.sysid, target_component: x.compid, bus: bus - 1, len: f.data.length, id: (f.id | EXT) >>> 0, data });
      },
      close() { clearInterval(timer); ctx.session.off('message', onFrame); filter([]); forward(0); },
    };
  }
  function viaSlcan({ path: p, baud = 115200 }) {
    let port = null;
    return {
      async open() {
        port = await openPort(ctx, { path: p, baud }); port.stream(true);
        const r = new slcan.LineReader((l) => { const f = slcan.parse(l); if (f && f.ext && node) node.feed(f); });
        port.on('data', (d) => r.feed(d));
        for (const s of slcan.openSequence(8)) { await port.write(s); await sleep(50); }
        port.on('close', () => { if (node && link && link.port === port) stop('link_closed'); });
        this.port = port;
      },
      send(f) { port.write(slcan.format(f)).catch(() => {}); },
      async close() { const x = port; port = null; this.port = null; if (!x || x.closed) return; try { await x.write(slcan.closeSequence()); } catch { /* kapandı */ } await x.close(); },
    };
  }
  function viaMcast({ bus = 1, iface }) {
    let s = null; const g = group(bus - 1);
    return {
      open: () => new Promise((resolve, reject) => {
        s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        s.on('message', (b) => { const f = parseMcast(b); if (f && node && (f.id & 0x7F) !== node.nodeId) node.feed(f); }); // kendi yankımız atlanır
        s.once('error', (e) => reject(err('connect_failed', e.message)));
        s.bind(PORT, g, () => { try { s.addMembership(g, iface || '127.0.0.1'); s.setMulticastInterface(iface || '127.0.0.1'); s.setMulticastLoopback(true); s.setMulticastTTL(1); s.on('error', () => {}); resolve(); } catch (e) { reject(err('connect_failed', e.message)); } });
      }),
      send(f) { if (s) s.send(packMcast(f), PORT, g); },
      close() { const x = s; s = null; if (x) x.close(); },
    };
  }

  async function start(o) {
    if (node) await stop();
    opts = { transport: 'mavlink', bus: 1, ...o }; lost = null; logs.length = 0;
    const l = opts.transport === 'slcan' ? viaSlcan(opts) : opts.transport === 'mcast' ? viaMcast(opts) : viaMavlink(opts);
    node = new CanNode({ sendFrame: (f) => { if (link) link.send(f); }, nodeId: Math.min(127, Math.max(1, Number(opts.nodeId) || 127)), allocator: opts.allocator !== false, allocated: ctx.load(KEY, {}) || {} });
    node.on('nodes', pushNodes); node.on('status', pushNodes);
    node.on('allocated', (a) => { ctx.save(KEY, Object.fromEntries(node.allocated)); ctx.emit('allocated', a); });
    node.on('log', (e) => { logs.push(e); if (logs.length > 100) logs.shift(); ctx.emit('log', e); });
    node.on('frame', (f, dir) => { if (log) log.stream.write(`${slcan.format(f)}\n`); if (dir === 'rx' && watch) watch.raw = f; });
    node.on('transfer', (t) => { if (t.name === TUNNEL && t.value.target_node === node.nodeId) { const u = tunnels.get(t.source); if (u && u.kind === 'gps') for (const c of u.clients) c.write(Buffer.from(t.value.buffer)); } });
    try { await l.open(); link = l; } catch (e) { node.close(); node = null; try { await l.close(); } catch { /* açılmadı */ } throw e; }
    tick = setInterval(() => { if (!node) return; push(); if (watch) ctx.emit('stats', stats()); }, 1000);
    push();
    return state();
  }
  let tick = null;
  async function stop(reason) {
    clearInterval(tick); cancel = true; watch = null; lost = reason || null;
    for (const id of [...tunnels.keys()]) tunnelStop(id);
    const n = node; const l = link; node = null; link = null;
    if (n) { ctx.save(KEY, Object.fromEntries(n.allocated)); n.close(); }
    if (l) await l.close();
    if (log) { log.stream.end(); log = null; }
    push(); ctx.emit('nodes', []);
  }
  // Araç bağlantısı koparsa iletim de biter; yeniden bağlanınca kendiliğinden sürer (1 sn'lik CAN_FORWARD).

  function stats() {
    const rows = [...node.stats.values()].map((s) => ({ key: s.key, source: s.source, name: s.name || `#${s.typeId}`, part: s.part, count: s.count, rate: s.rate, size: s.size, age: Date.now() - s.last }));
    const sel = watch.key && node.stats.get(watch.key);
    return { rows, selected: sel ? { key: sel.key, value: sel.value === undefined ? null : plain(sel.value), raw: sel.raw } : null };
  }

  // ─── Düğüm yazılımı ─────────────────────────────────────────────────────────
  async function get(url) { let r; try { r = await ctx.fetch(url); } catch (e) { throw err('hw_download', e.message); } if (!r.ok) throw Object.assign(err('hw_download', `HTTP ${r.status} · ${url}`), { status: r.status }); return Buffer.from(await r.arrayBuffer()); }
  async function findFirmware(id, source) {
    if (source === 'file') {
      const file = await ctx.openFile({ filters: [{ name: 'AP_Periph', extensions: ['bin', 'apj', 'zip'] }] });
      if (!file) throw err('user');
      return fw.firmwareImage(file, await fs.promises.readFile(file));
    }
    const n = need().nodes.get(id); if (!n || !n.info) throw err('hw_can_info');
    const beta = source === 'beta'; const [maj, min] = n.info.hw.split('.');
    ctx.emit('fw', { node: id, stage: 'download', ratio: 0 });
    const direct = fw.cubepilotUrl(n.info.name, maj, min, beta);
    if (direct) { try { return fw.firmwareImage(direct, await get(direct)); } catch (e) { if (e.status !== 404) throw e; } }
    const e = fw.periphEntry(JSON.parse(zlib.gunzipSync(await get(fw.MANIFEST), { maxOutputLength: 256 << 20 }).toString('utf8')), n.info.name, beta);
    if (!e || !/^https?:\/\//.test(e.url)) throw err('hw_fw_none');
    return fw.firmwareImage(e.url, await get(e.url.replace(/^http:/, 'https:')));
  }
  const exclusive = async (fn) => { if (busy) return { ok: false, error: 'busy' }; busy = true; cancel = false; try { return await fn(); } finally { busy = false; } };
  const prog = (kind, id) => { let at = 0; return (done, size) => { const now = Date.now(); if (now - at < 100 && done !== size) return; at = now; ctx.emit('file', { kind, node: id, done, size }); }; };

  // ─── TCP geçişi ─────────────────────────────────────────────────────────────
  /** kind 'gps': uavcan.tunnel üzerinden alıcının seri portu; 'rtcm': gelen veri RTCMStream olarak yayınlanır. */
  function tunnelStart({ id, kind = 'gps', port = 500, baud = 230400, bindAll }) {
    const n = need(); tunnelStop(id);
    return new Promise((resolve, reject) => {
      const t = { kind, port, clients: new Set() };
      const srv = net.createServer((c) => {
        t.clients.add(c); c.setNoDelay(true); push();
        c.on('data', (d) => { if (!node) return; if (kind === 'rtcm') n.sendRtcm(d); else for (let i = 0; i < d.length; i += 120) n.tunnelSend(id, d.subarray(i, i + 120), { baud }); });
        c.on('error', () => {}); c.on('close', () => { t.clients.delete(c); push(); });
      });
      srv.once('error', (e) => reject(err(e.code === 'EADDRINUSE' ? 'port_in_use' : 'io', e.message)));
      srv.listen(Number(port), bindAll ? '0.0.0.0' : '127.0.0.1', () => {
        t.port = srv.address().port; t.srv = srv; tunnels.set(id, t);
        if (kind === 'gps') t.keep = setInterval(() => { if (node && t.clients.size) n.tunnelSend(id, Buffer.alloc(0), { baud }); }, 500);
        push(); resolve({ ok: true, port: t.port });
      });
    });
  }
  function tunnelStop(id) { const t = tunnels.get(id); if (!t) return; tunnels.delete(id); clearInterval(t.keep); for (const c of t.clients) c.destroy(); t.srv.close(); push(); }

  return {
    methods: {
      ...portMethods(ctx),
      state, start,
      stop: async () => { await stop(); return { ok: true }; },
      nodes: () => ({ ok: true, nodes: list() }),
      interfaces: () => ({ ok: true, list: Object.entries(os.networkInterfaces()).flatMap(([name, a]) => (a || []).filter((x) => x.family === 'IPv4').map((x) => ({ name, address: x.address }))) }),
      /** Otopilotu SLCAN köprüsüne çevirip aynı seri portu açar (MP: BusInUse + SLCAN düğmesi). */
      async bridge(bus) {
        const v = ctx.vehicle(); const c = ctx.session.conn;
        if (!v || !c) return { ok: false, error: 'not_connected' };
        if (c.type !== 'serial') return { ok: false, error: 'hw_need_serial' };
        const get1 = (n) => { const p = v.getParams().find((x) => x.name === n); return p && p.value; };
        if (get1('CAN_SLCAN_CPORT') === undefined) return { ok: false, error: 'hw_can_slcan' };
        const before = get1('CAN_SLCAN_CPORT');
        for (const [n, x] of [['CAN_SLCAN_TIMOUT', 2], [`CAN_P${bus}_DRIVER`, 1], ['CAN_SLCAN_CPORT', bus], ['CAN_SLCAN_SERNUM', 0]]) if (get1(n) !== undefined && get1(n) !== x) { const r = await v.setParam(n, x); if (!r.ok) return r; }
        if (!before) return { ok: true, reboot: true };
        const { serialPort, baud } = c; await ctx.session.disconnect(); await sleep(2500);
        return start({ transport: 'slcan', path: serialPort, baud });
      },

      watch: (key) => { watch = key === false ? null : { key: key || null }; return watch && node ? { ok: true, ...stats() } : { ok: true, rows: [] }; },
      clearStats: () => { if (node) node.stats.clear(); return { ok: true }; },
      logStart() {
        need(); const file = path.join(ctx.dirs.logs(), `${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.can`);
        fs.mkdirSync(path.dirname(file), { recursive: true }); const stream = fs.createWriteStream(file); stream.on('error', () => { log = null; push(); }); log = { path: file, stream }; push(); return { ok: true, path: file };
      },
      logStop: () => { const p = log && log.path; if (log) { log.stream.end(); log = null; push(); } return { ok: true, path: p }; },

      params: (id) => exclusive(async () => ({ ok: true, params: await need().getParams(id, (n) => ctx.emit('params', { node: id, count: n })) })),
      async setParam(id, name, type, value) {
        const p = await need().setParam(id, name, type, value);
        const same = type === 'string' ? p.value === String(value) : type === 'bool' ? !!p.value === !!Number(value) : Math.abs(Number(p.value) - Number(value)) <= Math.abs(Number(value)) * 1e-5 + 1e-6;
        return same ? { ok: true, param: p } : { ok: false, error: 'hw_can_param', detail: `${name} = ${p.value}`, param: p };
      },
      opcode: async (id, op) => ((await need().opcode(id, op)) ? { ok: true } : { ok: false, error: 'failed' }),
      restart: async (id) => ((await need().restart(id)) ? { ok: true } : { ok: false, error: 'failed' }),
      exportParams: async (id, params) => { const f = await ctx.saveFile({ defaultPath: `can-node-${Number(id)}.param`, filters: [{ name: 'Parameters', extensions: ['param'] }], data: `${params.map((p) => `${p.name},${p.value}`).join('\n')}\n` }); return f ? { ok: true, path: f } : { ok: false, error: 'user' }; },
      update: (id, source) => exclusive(async () => {
        const image = await findFirmware(id, source);
        const r = await need().updateFirmware(id, image, { cancelled: () => cancel, onProgress: (done, size, stage) => ctx.emit('fw', { node: id, stage, ratio: size ? done / size : 0 }) });
        ctx.emit('fw', { node: id, stage: 'done', ratio: 1 });
        return { ok: true, skipped: !!r.skipped, info: r.info };
      }),
      cancel: () => { cancel = true; return { ok: true }; },

      listDir: async (id, p) => ({ ok: true, entries: await need().listDir(id, p || '/') }),
      download: (id, p) => exclusive(async () => {
        const data = await need().readFile(id, p, prog('get', id), () => cancel);
        const f = await ctx.saveFile({ defaultPath: path.basename(p), data }); return f ? { ok: true, path: f, size: data.length } : { ok: false, error: 'user' };
      }),
      upload: (id, dir) => exclusive(async () => {
        const f = await ctx.openFile({}); if (!f) return { ok: false, error: 'user' };
        await need().writeFile(id, `${dir.replace(/\/$/, '')}/${path.basename(f)}`, await fs.promises.readFile(f), prog('put', id), () => cancel); return { ok: true };
      }),
      remove: async (id, p) => { await need().deleteFile(id, p); return { ok: true }; },

      tunnelStart, tunnelStop: (id) => { tunnelStop(id); return { ok: true }; },
    },
    dispose() { clearTimeout(pushTimer); stop(); },
  };
}
module.exports = { name: 'hwcan', create };
