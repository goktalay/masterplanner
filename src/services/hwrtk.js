'use strict';
// RTK/GPS düzeltme aktarımı (MP: ConfigSerialInjectGPS): kaynak seri/TCP/UDP/NTRIP/CAN → GPS_RTCM_DATA.
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const dgram = require('dgram');
const path = require('path');
const { Injector } = require('../hw/inject');
const { fragments, injectChunks } = require('../hw/rtcm');
const ubx = require('../hw/ubx');
const g = require('../hw/gnss');
const slcan = require('../hw/slcan');
const { Assembler } = require('../hw/dronecan');
const { BytePort, openTcp, sleep, err } = require('../hw/port');
const { openPort, portMethods } = require('../hw/ports');

const KEY = 'hwrtk';
const BASES = 'hwrtk-bases';

function openNtrip(o) {
  return new Promise((resolve, reject) => {
    if (!o.host) { reject(err('hw_ntrip')); return; }
    const s = o.tls ? tls.connect({ host: o.host, port: o.port, servername: net.isIP(o.host) ? undefined : o.host }) : net.connect({ host: o.host, port: o.port });
    const reader = new g.NtripReader(); let settled = false; let table = '';
    const p = new BytePort({ baud: 0, write: (b) => new Promise((ok, no) => s.write(b, (e) => (e ? no(err('io', e.message)) : ok()))), close: async () => { s.destroy(); } });
    const fail = (e) => { if (settled) return; settled = true; clearTimeout(timer); s.destroy(); reject(e); };
    const timer = setTimeout(() => (reader.head && reader.head.table && table ? finishTable() : fail(err('timeout'))), 15000);
    const finishTable = () => { if (settled) return; settled = true; clearTimeout(timer); s.destroy(); resolve({ table: g.parseSourceTable(table) }); };
    s.on(o.tls ? 'secureConnect' : 'connect', () => { s.setNoDelay(true); s.setKeepAlive(true, 30000); s.write(g.ntripRequest(o)); });
    s.on('data', (d) => {
      const { status, body } = reader.push(d);
      if (status) {
        if (status.code === 401 || status.code === 403) { fail(err('hw_ntrip_auth', status.first)); return; }
        if (status.code !== 200) { fail(err('hw_ntrip', status.first)); return; }
        if (!status.table) { if (o.wantTable) { fail(err('hw_ntrip', status.first)); return; } settled = true; clearTimeout(timer); resolve({ port: p }); setImmediate(() => { if (body.length) p.push(body); }); return; }
      }
      if (reader.head && reader.head.table) { table += body.toString('utf8'); if (/ENDSOURCETABLE/.test(table)) finishTable(); return; }
      if (settled && body.length) p.push(body);
    });
    s.on('error', (e) => { fail(err('connect_failed', e.message)); });
    s.on('close', () => { if (reader.head && reader.head.table) finishTable(); fail(err('link_closed')); p.lost(); });
  });
}
function openUdp({ listen, host, port, bind = '127.0.0.1' }) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket({ type: net.isIPv6(host || '') ? 'udp6' : 'udp4', reuseAddr: true });
    let peer = listen ? null : { host, port };
    const p = new BytePort({ baud: 0, write: (b) => new Promise((ok) => (peer ? s.send(b, peer.port, peer.host, () => ok()) : ok())), close: async () => { s.close(); } });
    s.on('message', (d, r) => { if (listen) peer = { host: r.address, port: r.port }; p.push(d); });
    s.once('error', (e) => { reject(err(e.code === 'EADDRINUSE' ? 'port_in_use' : 'connect_failed', e.message)); try { s.close(); } catch { /* açılmadı */ } });
    s.on('error', () => p.lost());
    s.bind(listen ? port : 0, listen ? bind : undefined, () => { if (!listen) s.send(Buffer.from('\r\n'), port, host); resolve(p); });
  });
}

function create(ctx) {
  let port = null; let inj = null; let running = false; let cfg = ctx.load(KEY, {}) || {}; let baseFile = null;
  let seq = 0; let lastRx = 0; let timer = null; let ggaAt = 0; let svin = null; let pvt = null; let tmode = null; let ver = null; let hwinfo = null; let phase = 'idle'; let error = null; let run = 0; let pollAt = 0;

  const bases = () => ctx.load(BASES, []) || [];
  const state = () => ({ ok: true, running, phase, error, file: baseFile && baseFile.path });
  const push = () => ctx.emit('state', state());
  const setPhase = (p, e = null) => { phase = p; error = e; push(); };
  const publicCfg = () => { const { pass, ...rest } = cfg; return { ...rest, hasPass: !!pass }; };

  function sendToVehicles(data) {
    const s = seq++;
    const frags = cfg.legacy ? null : fragments(data, s);
    if (!cfg.legacy && !frags) return;
    for (const { session } of ctx.sessions()) {
      const v = session.vehicle; if (!v || session.replay) continue;
      if (cfg.legacy) for (const c of injectChunks(data)) v.send('GPS_INJECT_DATA', c);
      else for (const f of frags) v.send('GPS_RTCM_DATA', f); // iletide hedef yok: bağlantı başına bir kez
    }
  }
  const pos = () => {
    if (cfg.ggaFixed && Number.isFinite(cfg.ggaLat)) return { lat: cfg.ggaLat, lng: cfg.ggaLng, alt: cfg.ggaAlt || 0 };
    return gpsRaw;
  };
  // GPS_RAW_INT / HOME_POSITION doğrudan dinlenir (araç durum biçiminden bağımsız)
  let gpsRaw = null;
  const onMsg = (m) => { const f = m.fields; if (m.name === 'GPS_RAW_INT' && f.fix_type >= 3) gpsRaw = { lat: f.lat / 1e7, lng: f.lon / 1e7, alt: f.alt / 1000, fixType: f.fix_type, sats: f.satellites_visible, hdop: f.eph < 65535 ? f.eph / 100 : 1 }; else if (m.name === 'HOME_POSITION' && !gpsRaw) gpsRaw = { lat: f.latitude / 1e7, lng: f.longitude / 1e7, alt: f.altitude / 1000 }; };
  ctx.session.on('message', onMsg);

  async function openSource() {
    switch (cfg.source) {
      case 'tcp': return openTcp({ host: cfg.host, port: Number(cfg.port) });
      case 'udpin': return openUdp({ listen: true, port: Number(cfg.localPort) || 14551, bind: cfg.bindAll ? '0.0.0.0' : '127.0.0.1' });
      case 'udp': return openUdp({ listen: false, host: cfg.host, port: Number(cfg.port) });
      case 'ntrip': { const r = await openNtrip({ ...ntripOpts(), mount: cfg.mount }); if (r.table) throw err('hw_ntrip_mount'); return r.port; }
      default: return openPort(ctx, { path: cfg.serialPort, baud: cfg.baud });
    }
  }
  const ntripOpts = () => ({ host: cfg.nhost, port: Number(cfg.nport) || 2101, user: cfg.user || '', pass: cfg.pass ? ctx.decrypt(cfg.pass) : '', v1: !!cfg.v1, tls: !!cfg.tls });

  // ─── Alıcı yapılandırması ───────────────────────────────────────────────────
  const canConfigure = () => ['serial', 'tcp', undefined].includes(cfg.source);
  async function setupUbx() {
    const isSerial = cfg.source === 'serial' || !cfg.source;
    if (isSerial && !/^tcp:/i.test(cfg.serialPort || '')) {
      for (const b of [...new Set([Number(cfg.baud) || 115200, ...ubx.BAUDS])]) { await port.setBaud(b); await sleep(50); await port.write('UU'); await port.write(ubx.cfgPort(ubx.TARGET_BAUD)); await sleep(100); }
      await port.setBaud(ubx.TARGET_BAUD);
    }
    await port.write(ubx.cfgUsb()); await sleep(300);
    for (const m of ubx.setupMessages(!!cfg.msm4)) { await port.write(m); await sleep(10); }
    await sleep(100);
  }
  async function applyBase({ restart = false } = {}) {
    if (restart) { await port.write(ubx.tmodeDisable()); await port.write(ubx.saveConfig()); await sleep(1000); await port.write(ubx.resetGnss()); await sleep(3000); await setupUbx(); }
    const b = cfg.base && bases().find((x) => x.id === cfg.base);
    await port.write(b ? ubx.tmodeFixed(b.lat, b.lng, b.alt) : ubx.tmodeSurvey(Number(cfg.svinTime) || 60, Number(cfg.svinAcc) || 2));
    await port.write(ubx.poll(0x06, 0x71));
  }
  async function ackLine(cmd, ms = 1000) { port.stream(false); port.flush(); await port.write(cmd); if ((await port.waitFor(cmd.trim(), ms)) < 0) throw err('hw_ack', cmd.trim()); }
  let septPort = null;
  async function setupSept() {
    septPort = null;
    for (const b of [...new Set([Number(cfg.baud) || 115200, ...g.SEPT_BAUDS])]) {
      await port.setBaud(b); port.stream(false); port.flush(); await port.write(g.septentrio.detect);
      const until = Date.now() + 1000; while (Date.now() < until && !septPort) { await sleep(50); septPort = g.septentrio.portOf(port.buf.toString('latin1')); }
      if (septPort) break;
      if (cfg.source === 'tcp') break;
    }
    if (!septPort) throw err('hw_ack', 'gecm');
    const com = g.septentrio.com(septPort);
    if (com) { try { await ackLine(com); } catch (e) { if (Number(port.baud) === 115200) throw e; } await port.setBaud(115200); }
    for (const c of g.septentrio.base(septPort)) await ackLine(c);
    await applySept();
  }
  async function applySept() {
    const sec = Number(cfg.septInterval) || 1;
    if (sec < 0.1 || sec > 600) throw err('hw_interval');
    const cmds = cfg.septFixed ? g.septentrio.fixed(Number(cfg.septLat) || 0, Number(cfg.septLng) || 0, Number(cfg.septAlt) || 0) : g.septentrio.auto();
    if (cfg.septFixed && !(Math.abs(cfg.septLat) <= 90 && Math.abs(cfg.septLng) <= 180 && cfg.septAlt >= -1000 && cfg.septAlt <= 30000)) throw err('hw_pos');
    for (const c of [...cmds, g.septentrio.output(septPort, cfg.septLevel || 'basic', cfg.septSystems || ['G', 'R', 'E', 'C']), g.septentrio.interval(sec)]) await ackLine(c);
  }
  async function configure() {
    if (!cfg.auto || !canConfigure()) return;
    setPhase('configuring');
    if (cfg.receiver === 'septentrio') { try { await setupSept(); } finally { if (port) port.stream(true); } }
    else if (cfg.receiver === 'unicore') { await port.setBaud(115200); for (const c of g.unicoreCommands()) { await port.write(c); await sleep(50); } }
    else { await setupUbx(); await applyBase({ restart: false }); }
  }

  // ─── Çalışma döngüsü ────────────────────────────────────────────────────────
  async function connectOnce(id) {
    setPhase('connecting');
    const p = await openSource();
    if (id !== run) { await p.close(); return; }
    port = p; lastRx = Date.now(); p.stream(true);
    const can = cfg.source === 'serial' && cfg.slcan ? new Assembler() : null;
    const lines = can && new slcan.LineReader((l) => { const f = slcan.parse(l); const t = f && can.feed(f); if (t && !t.error) { inj.bump(`CAN ${t.name || t.typeId}`); inj.known = true; if (/RTCMStream$|MovingBaselineData$/.test(t.name || '')) for (const b of t.value.data) { const r = inj.rtcm.push(b); if (r) inj.onRtcm(r); } } });
    p.on('data', (d) => { if (id !== run) return; lastRx = Date.now(); if (baseFile) baseFile.stream.write(d); if (lines) lines.feed(d); else inj.feed(d); });
    p.on('close', () => { if (id === run && running) reconnect(id); });
    if (can) for (const s of slcan.openSequence(8)) { await p.write(s); await sleep(50); }
    if (id === run) await configure();
    if (id === run) setPhase('running');
  }
  let retry = null;
  function reconnect(id, e) {
    if (id !== run || !running) return;
    port = null; setPhase('waiting', e ? { code: e.code || 'connect_failed', detail: e.message } : { code: 'link_closed' });
    clearTimeout(retry); retry = setTimeout(() => { if (id === run && running) connectOnce(id).catch((x) => reconnect(id, x)); }, 5000);
  }
  function tick() {
    if (!running) return;
    const now = Date.now();
    if (port && phase === 'running' && ['serial', 'tcp', undefined].includes(cfg.source) && now - lastRx > 10000 && !/^udp/.test(cfg.source || '')) { const p = port; port = null; p.removeAllListeners('close'); p.close(); reconnect(run, err('hw_no_data')); }
    if (port && cfg.source === 'ntrip' && cfg.gga && now - ggaAt > 30000) { const at = pos(); if (at) { ggaAt = now; const line = g.gga(at); port.write(line).catch(() => {}); ctx.emit('gga', { t: now, line: line.trim() }); } }
    if (port && phase === 'running' && cfg.auto && (cfg.receiver || 'ubx') === 'ubx' && canConfigure() && now - pollAt > 30000) { pollAt = now; port.write(ubx.poll(0x06, 0x71)).catch(() => {}); port.write(ubx.poll(0x0A, 0x04)).catch(() => {}); }
    ctx.emit('stats', { ...inj.summary(now), svin, pvt, tmode, ver, hw: hwinfo });
  }
  async function stop() {
    run++; running = false; clearInterval(timer); clearTimeout(retry); timer = null;
    const p = port; port = null; if (p) { p.removeAllListeners('close'); await p.close(); }
    if (baseFile) { baseFile.stream.end(); baseFile = null; }
    setPhase('idle');
  }

  return {
    methods: {
      ...portMethods(ctx),
      state,
      config: () => ({ ok: true, config: publicCfg(), bases: bases() }),
      saveConfig: (o) => { const { pass, hasPass, ...rest } = o || {}; cfg = { ...cfg, ...rest }; if (pass !== undefined) cfg.pass = pass ? ctx.encrypt(pass) : ''; ctx.save(KEY, cfg); return { ok: true, config: publicCfg() }; },
      parseUrl: (url) => { const u = g.parseUrl(url); return u ? { ok: true, ...u } : { ok: false, error: 'hw_ntrip' }; },
      async start() {
        if (running) await stop();
        running = true; const id = ++run;
        inj = new Injector(); svin = pvt = tmode = ver = hwinfo = null; seq = 0; ggaAt = 0; pollAt = Date.now();
        inj.on('packet', sendToVehicles);
        inj.on('ubx', (d) => { if (d.type === 'svin') svin = d; else if (d.type === 'pvt') pvt = d; else if (d.type === 'tmode') tmode = d; else if (d.type === 'ver') ver = d; else if (d.type === 'hw') hwinfo = d; else if (d.type === 'nack') ctx.emit('nack', d); });
        try {
          await connectOnce(id);
        } catch (e) { await stop(); throw e; }
        if (id !== run) return { ok: false, error: 'user' };
        if (cfg.record !== false) { const file = path.join(ctx.dirs.logs(), `${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.gpsbase`); try { fs.mkdirSync(path.dirname(file), { recursive: true }); const stream = fs.createWriteStream(file); stream.on('error', () => { baseFile = null; }); baseFile = { path: file, stream }; } catch { baseFile = null; } }
        timer = setInterval(tick, 1000); push();
        return state();
      },
      stop: async () => { await stop(); return { ok: true }; },
      clearCounts: () => { if (inj) inj.clear(); return { ok: true }; },
      async sourceTable() { const r = await openNtrip({ ...ntripOpts(), mount: '', wantTable: true }); return { ok: true, list: r.table }; },
      /** Ölçümü baştan başlat (kayıtlı baz seçimi kalkar). */
      async restartSurvey() { if (!port) return { ok: false, error: 'not_connected' }; cfg.base = null; ctx.save(KEY, cfg); svin = null; tmode = null; setPhase('configuring'); try { await applyBase({ restart: true }); } finally { if (running) setPhase('running'); } return { ok: true }; },
      async applySeptentrio() { if (!port) return { ok: false, error: 'not_connected' }; try { await applySept(); } finally { if (port) port.stream(true); } return { ok: true }; },
      /** Şu anki baz konumunu adıyla sakla. */
      saveBase(name, manual) {
        const b = manual || (svin && svin.valid ? svin : inj && inj.base) || (pvt && pvt.ok ? pvt : null);
        if (!b || !Number.isFinite(Number(b.lat)) || !Number.isFinite(Number(b.lng)) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) return { ok: false, error: 'hw_pos' };
        const list = bases(); list.push({ id: `${Date.now()}`, name: String(name || '').slice(0, 60), lat: Number(b.lat), lng: Number(b.lng), alt: Number(b.alt) || 0, at: Date.now() }); ctx.save(BASES, list);
        return { ok: true, bases: list };
      },
      updateBase(id, patch) { const list = bases(); const b = list.find((x) => x.id === id); if (!b) return { ok: false, error: 'not_found' }; for (const k of ['name', 'lat', 'lng', 'alt']) if (patch[k] !== undefined) b[k] = k === 'name' ? String(patch[k]).slice(0, 60) : Number(patch[k]); if (![b.lat, b.lng, b.alt].every(Number.isFinite) || Math.abs(b.lat) > 90 || Math.abs(b.lng) > 180) return { ok: false, error: 'hw_pos' }; ctx.save(BASES, list); return { ok: true, bases: list }; },
      deleteBase(id) { const list = bases().filter((x) => x.id !== id); ctx.save(BASES, list); if (cfg.base === id) { cfg.base = null; ctx.save(KEY, cfg); } return { ok: true, bases: list }; },
      async useBase(id) { cfg.base = id || null; ctx.save(KEY, cfg); if (port && cfg.auto && (cfg.receiver || 'ubx') === 'ubx') await applyBase(); return { ok: true, config: publicCfg() }; },
    },
    dispose() { ctx.session.off('message', onMsg); stop(); },
  };
}

module.exports = { name: 'hwrtk', create, openNtrip, openUdp };
