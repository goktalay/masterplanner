'use strict';

// İsteğe bağlı donanım benzetimi: CAN iletimi arkasında sahte DroneCAN düğümü, pusula-motor sınaması, mesafe/hava hızı/akış/ikinci batarya,
// ESP8266 (bileşen 240), CubeID (bileşen 236), RTCM alıcısı, uzaktan kimlik durumu, PX4Flow görüntüsü.
// Seçenekler (createSim): hwCan: false (CAN iletimi yok), hwCanAnonymous (düğüm kimliğini dağıtıcıdan ister).
// sim.hw = { rtcm: Buffer[], can: FakeCanNode, esp: Map, odid: { ileti: alanlar }, cubeid: Buffer }
// Ayrıca dışa açılan: FakeCanNode, fakeSik({…}) — birim sınamaları ve seri port yerine TCP ucu için.

const path = require('path');
const src = (...a) => path.join(__dirname, '..', '..', '..', 'src', 'hw', ...a);
const dc = require(src('dronecan.js'));
const { Reassembler } = require(src('rtcm.js'));

const I8 = 2; const I16 = 4; const I32 = 6; const F = 9;
const params = [
  ['BATT_VOLT_PIN', 2, I8], ['BATT_CURR_PIN', 3, I8], ['BATT_AMP_OFFSET', 0, F], ['BATT_ARM_VOLT', 0, F],
  ['BATT2_MONITOR', 4, I8], ['BATT2_CAPACITY', 3300, I32], ['BATT2_VOLT_PIN', 13, I8], ['BATT2_CURR_PIN', 4, I8], ['BATT2_VOLT_MULT', 10.1, F], ['BATT2_AMP_PERVLT', 17, F], ['BATT2_AMP_OFFSET', 0, F],
  ['RNGFND1_TYPE', 1, I8], ['RNGFND1_PIN', 14, I8], ['RNGFND1_SCALING', 3, F], ['RNGFND1_OFFSET', 0, F], ['RNGFND1_MIN_CM', 20, I16], ['RNGFND1_MAX_CM', 700, I16], ['RNGFND1_GNDCLEAR', 10, I8], ['RNGFND1_ORIENT', 25, I8], ['RNGFND1_ADDR', 0, I8], ['RNGFND1_POS_X', 0, F], ['RNGFND1_POS_Y', 0, F], ['RNGFND1_POS_Z', 0, F],
  ['ARSPD_ENABLE', 1, I8], ['ARSPD_TYPE', 1, I8], ['ARSPD_USE', 1, I8], ['ARSPD_PIN', 15, I8], ['ARSPD_RATIO', 1.9936, F], ['ARSPD_OFFSET', 0, F], ['ARSPD_AUTOCAL', 0, I8], ['ARSPD_TUBE_ORDR', 2, I8], ['ARSPD_BUS', 1, I8], ['ARSPD_SKIP_CAL', 0, I8],
  ['FLOW_TYPE', 1, I8], ['FLOW_FXSCALER', 0, I16], ['FLOW_FYSCALER', 0, I16], ['FLOW_ORIENT_YAW', 0, I16], ['FLOW_POS_X', 0, F], ['FLOW_POS_Y', 0, F], ['FLOW_POS_Z', 0, F], ['FLOW_ADDR', 0, I8], ['FLOW_HGT_OVR', 0, F],
  ['CHUTE_ENABLED', 1, I8], ['CHUTE_TYPE', 10, I8], ['CHUTE_SERVO_ON', 1300, I16], ['CHUTE_SERVO_OFF', 1100, I16], ['CHUTE_ALT_MIN', 10, I16], ['CHUTE_DELAY_MS', 500, I16], ['CHUTE_CRT_SINK', 10, F], ['CHUTE_OPTIONS', 0, I32],
  ['MNT1_TYPE', 1, I8], ['MNT1_DEFLT_MODE', 3, I8], ['MNT1_RC_RATE', 0, I16], ['MNT1_ROLL_MIN', -30, I16], ['MNT1_ROLL_MAX', 30, I16], ['MNT1_PITCH_MIN', -90, I16], ['MNT1_PITCH_MAX', 20, I16], ['MNT1_YAW_MIN', -180, I16], ['MNT1_YAW_MAX', 180, I16],
  ['MNT1_RETRACT_X', 0, F], ['MNT1_RETRACT_Y', 0, F], ['MNT1_RETRACT_Z', 0, F], ['MNT1_NEUTRAL_X', 0, F], ['MNT1_NEUTRAL_Y', 0, F], ['MNT1_NEUTRAL_Z', 0, F], ['MNT1_LEAD_RLL', 0, F], ['MNT1_LEAD_PTCH', 0, F],
  ['CAM1_TYPE', 1, I8], ['CAM1_DURATION', 0.1, F], ['CAM1_SERVO_ON', 1300, I16], ['CAM1_SERVO_OFF', 1100, I16], ['CAM1_TRIGG_DIST', 0, F],
  ...[9, 10, 11, 12, 13, 14].flatMap((n) => [[`SERVO${n}_FUNCTION`, { 9: 7, 10: 8, 11: 27, 12: 28 }[n] || 0, I16], [`SERVO${n}_MIN`, 1100, I16], [`SERVO${n}_MAX`, 1900, I16], [`SERVO${n}_TRIM`, 1500, I16], [`SERVO${n}_REVERSED`, 0, I8]]),
  ['GRIP_ENABLE', 1, I8], ['GRIP_TYPE', 1, I8], ['GRIP_GRAB', 1900, I16], ['GRIP_RELEASE', 1100, I16], ['GRIP_NEUTRAL', 1500, I16], ['GRIP_REGRAB', 0, I16], ['GRIP_AUTOCLOSE', 0, F],
  ['WINCH_TYPE', 1, I8], ['WINCH_RATE_MAX', 1, F], ['WINCH_POS_P', 1, F], ['WINCH_OPTIONS', 7, I16],
  ['SPRAY_ENABLE', 1, I8], ['SPRAY_PUMP_RATE', 10, F], ['SPRAY_SPINNER', 1300, I16], ['SPRAY_SPEED_MIN', 100, F], ['SPRAY_PUMP_MIN', 0, I8],
  ['ICE_ENABLE', 1, I8], ['ICE_START_TIME', 3, F], ['ICE_START_DELAY', 2, F], ['ICE_RPM_THRESH', 100, F], ['ICE_PWM_IGN_ON', 2000, I16], ['ICE_PWM_IGN_OFF', 1000, I16], ['ICE_START_PCT', 5, I8], ['ICE_IDLE_PCT', 0, I8], ['ICE_RPM_CHAN', 1, I8],
  ['GEN_TYPE', 1, I8], ['GEN_OPTIONS', 0, I32],
  ['EFI_TYPE', 1, I8], ['EFI_COEF1', 0, F], ['EFI_COEF2', 0, F],
  ['RPM1_TYPE', 2, I8], ['RPM1_PIN', 54, I8], ['RPM1_SCALING', 1, F], ['RPM1_MIN', 10, F], ['RPM1_MAX', 100000, F],
  ['RELAY1_FUNCTION', 1, I8], ['RELAY1_PIN', 54, I16], ['RELAY1_DEFAULT', 0, I8], ['BTN_ENABLE', 0, I8], ['BTN_PIN1', -1, I8],
  ['NTF_LED_BRIGHT', 3, I8], ['NTF_LED_TYPES', 199, I32], ['NTF_BUZZ_TYPES', 5, I8], ['NTF_BUZZ_VOLUME', 100, I8], ['NTF_LED_LEN', 1, I8],
  ['FFT_ENABLE', 0, I8], ['FFT_MINHZ', 50, I16], ['FFT_MAXHZ', 450, I16], ['FFT_SAMPLE_MODE', 0, I8], ['FFT_WINDOW_SIZE', 128, I16], ['FFT_WINDOW_OLAP', 0.5, F], ['FFT_FREQ_HOVER', 80, F], ['FFT_THR_REF', 0.35, F], ['FFT_SNR_REF', 25, F], ['FFT_ATT_REF', 15, F], ['FFT_BW_HOVER', 20, F], ['FFT_HMNC_FIT', 10, I8], ['FFT_HMNC_PEAK', 0, I8], ['FFT_NUM_FRAMES', 0, I8], ['FFT_OPTIONS', 0, I8],
  ['INS_HNTC2_MODE', 1, I8], ['INS_HNTC2_REF', 0, F], ['INS_HNTC2_FREQ', 80, F], ['INS_HNTC2_BW', 40, F], ['INS_HNTC2_ATT', 40, F], ['INS_HNTC2_HMNCS', 3, I32], ['INS_HNTC2_OPTS', 0, I16], ['INS_HNTC2_FM_RAT', 1, F],
  ['CAN_P1_DRIVER', 1, I8], ['CAN_P1_BITRATE', 1000000, I32], ['CAN_P2_DRIVER', 0, I8], ['CAN_P2_BITRATE', 1000000, I32], ['CAN_D1_PROTOCOL', 1, I8], ['CAN_D2_PROTOCOL', 1, I8], ['CAN_D1_UC_NODE', 10, I8], ['CAN_D1_UC_SRV_BM', 0, I32], ['CAN_D1_UC_ESC_BM', 0, I32], ['CAN_D1_UC_SRV_RT', 50, I16], ['CAN_D1_UC_OPTION', 0, I16], ['CAN_SLCAN_CPORT', 0, I8], ['CAN_SLCAN_SERNUM', -1, I8], ['CAN_SLCAN_TIMOUT', 0, I16], ['CAN_SLCAN_SDELAY', 1, I16], ['CAN_LOGLEVEL', 0, I8],
  ['DID_ENABLE', 1, I8], ['DID_OPTIONS', 1, I16], ['DID_MAVPORT', -1, I8], ['DID_CANDRIVER', 1, I8], ['DID_BARO_ACC', -1, F],
  ['SERIAL_PASS1', 0, I8], ['SERIAL_PASS2', -1, I8], ['SERIAL_PASSTIMO', 15, I8],
  ['LOG_BITMASK', 176126, I32],
  ...['EXT_STAT', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'POSITION', 'RAW_CTRL', 'RAW_SENS', 'RC_CHAN'].map((n) => [`SR3_${n}`, 0, I16]),
];

const NS = 'uavcan.protocol.NodeStatus';
const VALUES = { empty: { empty: {} } };

/** Hattaki sahte aygıt: sendFrame ile yayınlar, feed ile dinler. */
class FakeCanNode {
  constructor({ sendFrame, id = 25, uid = [...Buffer.from('MPLSIMNODE000001')], version = [1, 4], canStats = true }) {
    Object.assign(this, { sendFrame, id, uid, version, canStats, mode: 0, start: Date.now(), rx: new dc.Assembler(), tid: 0, log: [] });
    this.config = [
      { name: 'CAN_NODE', value: { integer_value: 0 }, def: { integer_value: 0 }, min: { integer_value: 0 }, max: { integer_value: 127 } },
      { name: 'GPS_TYPE', value: { integer_value: 1 }, def: { integer_value: 1 }, min: { integer_value: 0 }, max: { integer_value: 25 } },
      { name: 'BARO_ALT_OFFSET', value: { real_value: 1.5 }, def: { real_value: 0 }, min: { real_value: -50 }, max: { real_value: 50 } },
      { name: 'LED_ENABLE', value: { boolean_value: 1 }, def: { boolean_value: 1 } },
      { name: 'OWNER', value: { string_value: 'demo' }, def: { string_value: '' } },
    ];
    this.saved = 0;
    this.files = new Map([['/logs/log1.txt', Buffer.from('CAN dugumu kaydi\n'.repeat(40))], ['/boot.cfg', Buffer.from('baud=1000000\n')]]);
  }
  tx(name, part, value, o = {}) { for (const f of dc.pack({ name, part, value, source: this.id, dest: o.dest || 0, priority: o.priority ?? 20, tid: o.tid ?? (this.tid = (this.tid + 1) & 31), ...o })) this.sendFrame(f); }
  /** Saniyede bir çağrılır. */
  tick() {
    if (!this.id) { this.askId(); return; }
    this.tx(NS, 'msg', { uptime_sec: Math.floor((Date.now() - this.start) / 1000), health: 0, mode: this.mode, vendor_specific_status_code: 7 });
    if (this.mode) return;
    this.tx('uavcan.equipment.air_data.StaticPressure', 'msg', { static_pressure: 91234.5, static_pressure_variance: 1 });
    if (this.canStats) this.tx('dronecan.protocol.CanStats', 'msg', { interface: 0, tx_requests: 1200, tx_rejected: 1, tx_overflow: 0, tx_success: 1199, tx_timedout: 0, tx_abort: 0, rx_received: 5400, rx_overflow: 0, rx_errors: 2, busoff_errors: 0 });
    if (!this.logged) { this.logged = true; this.tx('uavcan.protocol.debug.LogMessage', 'msg', { level: { value: 1 }, source: 'sim', text: 'GPS bulundu' }); }
  }
  askId() { this.sendAnon(0, true); }
  sendAnon(offset, first) {
    const part = this.uid.slice(offset, offset + 6);
    const data = Buffer.from([first ? 1 : 0, ...part, 0xC0 | (this.tid = (this.tid + 1) & 31)]);
    const disc = dc.crc16(data.subarray(0, -1)) & 0x3FFF;
    this.sendFrame({ id: ((30 << 24) | (disc << 10) | (1 << 8)) >>> 0, data, fd: false });
  }
  feed(frame) {
    const t = this.rx.feed(frame); if (!t || t.error || !t.name) return;
    const v = t.value;
    if (t.name === 'uavcan.protocol.dynamic_node_id.Allocation' && !this.id && t.source) {
      const got = [...v.unique_id];
      if (!got.every((b, i) => b === this.uid[i])) return;
      if (v.node_id && got.length === 16) { this.id = v.node_id; this.tick(); } else setTimeout(() => this.sendAnon(got.length, false), 5);
      return;
    }
    if (t.name === 'uavcan.tunnel.Targetted' && v.target_node === this.id) { this.tunnel = v; if (v.buffer.length) this.tx('uavcan.tunnel.Targetted', 'msg', { protocol: v.protocol, target_node: t.source, serial_id: v.serial_id, options: 0, baudrate: v.baudrate, buffer: Buffer.from([...v.buffer].reverse()) }); return; }
    if (t.name === 'uavcan.equipment.gnss.RTCMStream') { this.log.push(Buffer.from(v.data)); return; }
    if (!t.service || t.dest !== this.id) return;
    if (t.part === 'res') { if (this.onFile && t.name === 'uavcan.protocol.file.Read') this.onFile(v); return; }
    const reply = (value) => this.tx(t.name, 'res', value, { dest: t.source, tid: t.tid, priority: t.priority });
    switch (t.name) {
      case 'uavcan.protocol.GetNodeInfo': reply({ status: { uptime_sec: Math.floor((Date.now() - this.start) / 1000), health: 0, mode: this.mode }, software_version: { major: this.version[0], minor: this.version[1], optional_field_flags: 3, vcs_commit: 0xABCDEF12, image_crc: 1234567 }, hardware_version: { major: 1, minor: 0, unique_id: this.uid }, name: 'org.ardupilot.SimGPS' }); break;
      case 'uavcan.protocol.param.GetSet': {
        const name = dc.str(v.name); const p = name ? this.config.find((x) => x.name === name) : this.config[Number(v.index)];
        if (p && name && Object.keys(v.value)[0] !== 'empty') { const k = Object.keys(p.value)[0]; if (Object.keys(v.value)[0] === k) { let x = k === 'string_value' ? dc.str(v.value[k]) : v.value[k]; if (p.max && x > p.max[k]) x = p.max[k]; p.value = { [k]: x }; } }
        reply(p ? { value: p.value, default_value: p.def || VALUES.empty, max_value: p.max || VALUES.empty, min_value: p.min || VALUES.empty, name: p.name } : { value: VALUES.empty, default_value: VALUES.empty, max_value: VALUES.empty, min_value: VALUES.empty, name: '' });
        break;
      }
      case 'uavcan.protocol.param.ExecuteOpcode': if (v.opcode === 0) this.saved++; else for (const p of this.config) p.value = p.def; reply({ argument: 0, ok: 1 }); break;
      case 'uavcan.protocol.RestartNode': reply({ ok: 1 }); this.start = Date.now(); this.restarts = (this.restarts || 0) + 1; break;
      case 'uavcan.protocol.file.BeginFirmwareUpdate': reply({ error: 0, optional_error_message: '' }); this.fetch(t.source, dc.str(v.image_file_remote_path.path)); break;
      case 'uavcan.protocol.file.GetDirectoryEntryInfo': {
        const dir = dc.str(v.directory_path.path).replace(/\/$/, ''); const set = new Map();
        for (const f of this.files.keys()) if (f.startsWith(`${dir}/`)) { const rest = f.slice(dir.length + 1).split('/'); set.set(`${dir}/${rest[0]}`, rest.length > 1); }
        const e = [...set][Number(v.entry_index)];
        reply(e ? { error: { value: 0 }, entry_type: { flags: e[1] ? 2 : 1 }, entry_full_path: { path: e[0] } } : { error: { value: 2 }, entry_type: { flags: 0 }, entry_full_path: { path: '' } }); break;
      }
      case 'uavcan.protocol.file.Read': { const f = this.files.get(dc.str(v.path.path)); const o = Number(v.offset); reply({ error: { value: f ? 0 : 2 }, data: f ? f.subarray(o, o + 256) : Buffer.alloc(0) }); break; }
      case 'uavcan.protocol.file.Write': { const p = dc.str(v.path.path); const o = Number(v.offset); this.files.set(p, Buffer.concat([(this.files.get(p) || Buffer.alloc(0)).subarray(0, o), Buffer.from(v.data)])); reply({ error: { value: 0 } }); break; }
      case 'uavcan.protocol.file.Delete': reply({ error: { value: this.files.delete(dc.str(v.path.path)) ? 0 : 2 } }); break;
      default:
    }
  }
  /** Yeni yazılımı istemciden parça parça okur. */
  fetch(from, file) {
    this.mode = 3; const chunks = []; let offset = 0; let timer;
    const ask = () => { this.tx('uavcan.protocol.file.Read', 'req', { offset, path: { path: file } }, { dest: from }); clearTimeout(timer); timer = setTimeout(ask, 400); };
    this.onFile = (r) => {
      if (r.error.value) return; const d = Buffer.from(r.data);
      chunks.push(d); offset += d.length;
      if (d.length === 256) { ask(); return; }
      clearTimeout(timer); this.onFile = null; this.firmware = Buffer.concat(chunks);
      setTimeout(() => { this.mode = 0; this.version = [this.version[0], this.version[1] + 1]; this.start = Date.now(); }, 300);
    };
    setTimeout(ask, 20);
  }
}

// ─── Sahte SiK telsiz çifti (AT/RT komutları, RSSI, önyükleyici) ───────────────
const SIK = ['S0:FORMAT=26', 'S1:SERIAL_SPEED=57', 'S2:AIR_SPEED=64', 'S3:NETID=25', 'S4:TXPOWER=20', 'S5:ECC=0', 'S6:MAVLINK=1', 'S7:OPPRESEND=0', 'S8:MIN_FREQ=433050', 'S9:MAX_FREQ=434790', 'S10:NUM_CHANNELS=10', 'S11:DUTY_CYCLE=100', 'S12:LBT_RSSI=0', 'S13:MANCHESTER=0', 'S14:RTSCTS=0', 'S15:MAX_WINDOW=131'];
/** write(Buffer) ile yanıt verir; dönen nesnenin feed(Buffer) işlevi gelen baytları alır. */
function fakeSik({ write, remote = true, board = 0x4E, freq = 0x43 } = {}) {
  const make = () => new Map(SIK.map((s) => { const m = /^(S\d+):(\w+)=(\d+)$/.exec(s); return [m[1], { name: m[2], value: Number(m[3]) }]; }));
  const r = { mode: 'data', local: make(), remote: make(), saved: { AT: 0, RT: 0 }, resets: { AT: 0, RT: 0 }, flash: new Map(), erased: 0, sent: [] };
  let line = ''; let quiet = 0; let boot = []; let addr = 0; let test = false; let timer = null;
  const say = (s) => write(Buffer.from(s, 'latin1'));
  const rssi = () => { if (test && r.mode === 'data') say(`L/R RSSI: ${200 + Math.floor(Math.random() * 10)}/${190 + Math.floor(Math.random() * 10)}  L/R noise: 45/50 pkts: 12  txe=0 rxe=0 stx=0 srx=0 ecc=0/0 temp=31 dco=0\r\n`); };
  const command = (raw) => {
    const c = raw.trim(); if (!c) return; r.sent.push(c); say(`${c}\r\n`);
    const p = c.slice(0, 2).toUpperCase(); const a = c.slice(2);
    if (p === 'RT' && !remote) return;
    const regs = p === 'RT' ? r.remote : r.local; let m;
    if (a === 'I') say('SiK 2.0 on HM-TRP\r\n'); else if (a === 'I2') say(`${board}\r\n`); else if (a === 'I3') say(`${freq}\r\n`);
    else if (a === 'I5') say([...regs].map(([k, v]) => `${k}:${v.name}=${v.value}\r\n`).join('')); else if (a === 'I7') say('L/R RSSI: 210/205  L/R noise: 45/50 pkts: 0  txe=0 rxe=0 stx=0 srx=0 ecc=0/0 temp=31 dco=0\r\n');
    else if ((m = /^(S\d+)=(\d+)$/.exec(a)) && regs.has(m[1])) { regs.get(m[1]).value = Number(m[2]); say('OK\r\n'); } else if (a === '&W') { r.saved[p]++; say('OK\r\n'); } else if (a === '&F') { for (const [k, v] of make()) regs.set(k, v); say('OK\r\n'); } else if (a === '&T') { test = false; say('OK\r\n'); } else if (a === '&T=RSSI') { test = true; say('RSSI\r\n'); } else if (a === '&R') say('OK\r\n');
    else if (a === 'Z') { r.resets[p]++; if (p === 'AT') r.mode = 'data'; } else if (a === 'O') r.mode = 'data'; else if (a === '&UPDATE') r.mode = 'boot'; else say('ERROR\r\n');
  };
  const LEN = { 0x21: 2, 0x22: 2, 0x23: 2, 0x24: board & 0x80 ? 5 : 4, 0x28: 3, 0x30: 1 };
  const bootByte = (b) => {
    if (!boot.length && !LEN[b] && b !== 0x27) return;
    boot.push(b); const need = boot[0] === 0x27 ? (boot.length > 1 ? boot[1] + 3 : 99) : LEN[boot[0]];
    if (boot.length < need) return;
    const c = boot; boot = []; const ok = [0x12, 0x10];
    if (c[0] === 0x21) write(Buffer.from(ok)); else if (c[0] === 0x22) write(Buffer.from([board, freq, ...ok])); else if (c[0] === 0x23) { r.erased++; r.flash.clear(); write(Buffer.from(ok)); } else if (c[0] === 0x24) { addr = c[1] | (c[2] << 8) | (board & 0x80 ? c[3] << 16 : 0); write(Buffer.from(ok)); } else if (c[0] === 0x27) { for (const x of c.slice(2, 2 + c[1])) r.flash.set(addr++, x); write(Buffer.from(ok)); } else if (c[0] === 0x28) { const o = []; for (let i = 0; i < c[1]; i++) o.push(r.flash.get(addr++) ?? 0xFF); write(Buffer.from([...o, ...ok])); } else if (c[0] === 0x30) r.mode = 'data';
  };
  r.feed = (d) => {
    if (r.mode === 'boot') { for (const b of d) bootByte(b); return; }
    if (r.mode === 'data') { const now = Date.now(); if (d.toString('latin1') === '+++' && now - quiet > 500) { r.mode = 'at'; line = ''; say('OK\r\n'); } quiet = now; return; }
    line += d.toString('latin1'); let i; while ((i = line.indexOf('\r\n')) >= 0) { const c = line.slice(0, i); line = line.slice(i + 2); command(c); if (r.mode !== 'at') { line = ''; break; } }
  };
  timer = setInterval(rssi, 200); if (timer.unref) timer.unref();
  r.stop = () => clearInterval(timer);
  return r;
}

function attach(api) {
  const { sim, state, opts, send, statustext, on, onCommand, every, later, start } = api;
  const v = (n) => (sim.params.get(n) || {}).value;
  const hw = sim.hw = { rtcm: [], odid: {}, esp: new Map(), cubeid: null, can: null, filter: null };

  // CAN iletimi
  let bus = 0; let busAt = 0;
  const toMav = (f) => { if (!bus || Date.now() - busAt > 5000) return; const n = f.data.length; const data = Buffer.alloc(f.fd ? 64 : 8); f.data.copy(data); send(f.fd ? 'CANFD_FRAME' : 'CAN_FRAME', { target_system: 255, target_component: 190, bus: bus - 1, len: n, id: (f.id | 0x80000000) >>> 0, data }); };
  hw.can = new FakeCanNode({ sendFrame: toMav, id: opts.hwCanAnonymous ? 0 : 25 });
  onCommand(32000, (_c, p) => { if (opts.hwCan === false) return 3; bus = p[0]; busAt = Date.now(); return 0; });
  for (const n of ['CAN_FRAME', 'CANFD_FRAME']) on(n, (f) => { if (f.bus === bus - 1) hw.can.feed({ id: (f.id & 0x1FFFFFFF) >>> 0, data: Buffer.from(f.data).subarray(0, f.len), fd: n === 'CANFD_FRAME', ext: true }); return true; });
  on('CAN_FILTER_MODIFY', (f) => { hw.filter = [...f.ids].slice(0, f.num_ids); return true; });
  onCommand(243, () => 0);

  // Pusula–motor
  let cm = null;
  onCommand(241, (_c, p) => {
    if (p[5] !== 1) return undefined;
    if (state.armed) return 4;
    statustext('Starting calibration', 6); let n = 0; clearInterval(cm);
    cm = every(() => { n++; const thr = Math.min(1000, Math.abs(((n * 25) % 2000) - (n * 25 % 2000 > 1000 ? 2000 : 0))); const cur = thr / 1000 * 30; send('COMPASSMOT_STATUS', { throttle: thr, current: cur, interference: Math.round(thr / 1000 * 22), CompensationX: -1.2 * thr / 1000, CompensationY: 0.8 * thr / 1000, CompensationZ: 2.1 * thr / 1000 }); }, 100);
    return 0;
  });
  on('COMMAND_ACK', () => { if (!cm) return; clearInterval(cm); cm = null; statustext('Calibration successful', 6); return true; });

  on('GPS_RTCM_DATA', (f) => { const p = join.push({ flags: f.flags, len: f.len, data: Buffer.from(f.data) }); if (p) hw.rtcm.push(p); return true; });
  const join = new Reassembler();
  for (const n of ['BASIC_ID', 'SYSTEM', 'SELF_ID', 'OPERATOR_ID', 'SYSTEM_UPDATE']) on(`OPEN_DRONE_ID_${n}`, (f) => { hw.odid[n] = { ...f, at: Date.now() }; return true; });

  // ESP8266 köprüsü (bileşen 240)
  const u32 = (s) => { const b = Buffer.alloc(16); b.write(s, 'latin1'); return [0, 4, 8, 12].map((o) => b.readUInt32LE(o)); };
  const ip = (s) => Buffer.from(s.split('.').map(Number)).readUInt32LE(0);
  const espDefaults = () => { hw.esp.clear(); for (const [n, s] of [['WIFI_SSID', 'ArduPilot'], ['WIFI_PASSWORD', 'ardupilot'], ['WIFI_SSIDSTA', ''], ['WIFI_PWDSTA', '']]) u32(s).forEach((x, i) => hw.esp.set(`${n}${i + 1}`, x)); for (const [n, x] of [['SW_VER', 0x01020200], ['DEBUG_ENABLED', 0], ['WIFI_MODE', 0], ['WIFI_CHANNEL', 11], ['UART_BAUDRATE', 921600], ['WIFI_IPADDRESS', ip('192.168.4.1')], ['WIFI_UDP_HPORT', 14550], ['WIFI_UDP_CPORT', 14555], ['WIFI_IPSTA', 0], ['WIFI_GATEWAYSTA', 0], ['WIFI_SUBNET_STA', 0]]) hw.esp.set(n, x); };
  espDefaults();
  const f32 = Buffer.alloc(4); const enc = (x) => { f32.writeUInt32LE(x >>> 0); return f32.readFloatLE(0); };
  const espSend = (n) => send('PARAM_VALUE', { param_id: n, param_value: enc(hw.esp.get(n)), param_type: 5, param_count: hw.esp.size, param_index: [...hw.esp.keys()].indexOf(n) }, 240);
  on('PARAM_REQUEST_LIST', (f) => { if (f.target_component !== 240) return undefined; if (opts.hwEsp !== false) [...hw.esp.keys()].forEach((n, i) => later(() => espSend(n), i * 3)); return true; });
  on('PARAM_SET', (f) => { if (f.target_component !== 240) return undefined; const n = String(f.param_id).replace(/\0.*$/, ''); if (hw.esp.has(n)) { f32.writeFloatLE(f.param_value); hw.esp.set(n, f32.readUInt32LE(0)); espSend(n); } return true; });
  on('COMMAND_LONG', (f) => { if (f.target_component !== 240) return undefined; if (f.command === 245) { hw.espStore = f.param1; if (f.param1 === 2) espDefaults(); } if (f.command === 246) hw.espReboot = (hw.espReboot || 0) + 1; send('COMMAND_ACK', { command: f.command, result: 0 }, 240); return true; });

  // CubeID (bileşen 236)
  on('CUBEPILOT_FIRMWARE_UPDATE_START', (f) => { if (!hw.cube || hw.cube.crc !== f.crc) hw.cube = { size: f.size, crc: f.crc, parts: [], offset: 0 }; send('CUBEPILOT_FIRMWARE_UPDATE_RESP', { target_system: 255, target_component: 190, offset: hw.cube.offset }, 236); return true; });
  on('ENCAPSULATED_DATA', (f) => { const c = hw.cube; if (!c || f.seqnr !== c.offset / 252 || c.offset >= c.size) return true; const n = Math.min(252, c.size - c.offset); c.parts.push(Buffer.from(f.data).subarray(0, n)); c.offset += n; if (c.offset >= c.size) hw.cubeid = Buffer.concat(c.parts); send('CUBEPILOT_FIRMWARE_UPDATE_RESP', { target_system: 255, target_component: 190, offset: c.offset }, 236); return true; });

  start(() => {
    every(() => { if (bus && Date.now() - busAt < 5000) hw.can.tick(); }, 500);
    let k = 0;
    every(() => {
      k++; const t = Date.now() % 4294967295;
      if (v('RNGFND1_TYPE')) { const d = 1.8 + Math.sin(k / 12) * 0.9; send('RANGEFINDER', { distance: d, voltage: d / 3 }); send('DISTANCE_SENSOR', { time_boot_ms: t, min_distance: 20, max_distance: 700, current_distance: Math.round(d * 100), type: 1, id: 0, orientation: 25, covariance: 0 }); }
      if (v('BATT2_MONITOR')) send('BATTERY_STATUS', { id: 1, battery_function: 0, type: 1, temperature: 2450, voltages: [Math.round(1230 * v('BATT2_VOLT_MULT')), ...Array(9).fill(65535)], current_battery: Math.round(42 * v('BATT2_AMP_PERVLT')), current_consumed: 120 + k, energy_consumed: -1, battery_remaining: 88 });
      if (v('FLOW_TYPE')) send('OPTICAL_FLOW', { time_usec: t, sensor_id: 0, flow_x: Math.round(Math.sin(k / 5) * 30), flow_y: Math.round(Math.cos(k / 7) * 20), flow_comp_m_x: Math.sin(k / 5) * 0.4, flow_comp_m_y: Math.cos(k / 7) * 0.3, quality: 180, ground_distance: 1.8 });
      if (v('ARSPD_ENABLE') && k % 2) send('SCALED_PRESSURE', { time_boot_ms: t, press_abs: 912.3, press_diff: 0.9 + Math.sin(k / 9) * 0.3, temperature: 2310 });
    }, 200);
    if (v('DID_ENABLE')) every(() => { const ok = hw.odid.BASIC_ID && Date.now() - hw.odid.BASIC_ID.at < 5000; send('OPEN_DRONE_ID_ARM_STATUS', { status: ok ? 0 : 1, error: ok ? '' : 'missing basic_id message' }); }, 1000);
    if (v('GEN_TYPE')) every(() => send('GENERATOR_STATUS', { status: 2, generator_speed: 4200, battery_current: 3.2, load_current: 11.5, power_generated: 540, bus_voltage: 47.8, rectifier_temperature: 55, bat_current_setpoint: 4, generator_temperature: 71, runtime: 4210, time_until_maintenance: 90000 }), 1000);
    if (v('WINCH_TYPE')) every(() => send('WINCH_STATUS', { time_usec: 1, line_length: 2.5, speed: 0, tension: 1.2, voltage: 12.1, current: 0.4, temperature: 31, status: 3 }), 1000);
    if (v('EFI_TYPE')) every(() => send('EFI_STATUS', { health: 1, ecu_index: 0, rpm: 5200, fuel_consumed: 120, fuel_flow: 14, engine_load: 45, throttle_position: 52, spark_dwell_time: 2, barometric_pressure: 91, intake_manifold_pressure: 60, intake_manifold_temperature: 30, cylinder_head_temperature: 142, ignition_timing: 25, injection_time: 3, exhaust_gas_temperature: 610, throttle_out: 52, pt_compensation: 1 }), 1000);
    if (sim.params.has('VIDEO_ONLY')) every(() => {
      const w = 64; const ht = 64; const img = Buffer.alloc(w * ht); for (let y = 0; y < ht; y++) for (let x = 0; x < w; x++) img[y * w + x] = ((x + k) % 16 < 8) === (y % 16 < 8) ? 210 : 45;
      const n = Math.ceil(img.length / 253); send('DATA_TRANSMISSION_HANDSHAKE', { type: 4, size: img.length, width: w, height: ht, packets: n, payload: 253, jpg_quality: 100 });
      for (let i = 0; i < n; i++) { const d = Buffer.alloc(253); img.copy(d, 0, i * 253); send('ENCAPSULATED_DATA', { seqnr: i, data: d }); }
    }, 500);
  });
}

module.exports = { params, attach, FakeCanNode, fakeSik };
