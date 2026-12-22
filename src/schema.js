// Bağlantı şeması: Mission Planner'daki bağlantı türleri. Hem ana süreçte (require) hem pencerelerde (<script>) çalışır.
//   serial  Seri port (COM) + hız          tcp    TCP istemci (host:port)
//   udp     UDP: yerel kapıyı dinler, araç bize gönderir (Mission Planner "UDP")
//   udpci   UDP istemci: host:port'a biz göndeririz (Mission Planner "UDPCl")
(function (root) {
  'use strict';
  const TYPES = {
    serial: { icon: 'usb', color: '#fbbf24' },
    tcp: { icon: 'swap', color: '#22d3ee' },
    udp: { icon: 'signal', color: '#34d399' },
    udpci: { icon: 'arrowRight', color: '#a78bfa' },
  };
  const TYPE_IDS = Object.keys(TYPES);
  const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 111100, 115200, 230400, 256000, 460800, 500000, 625000, 921600, 1000000, 1500000, 2000000];
  const VEHICLES = ['auto', 'copter', 'plane', 'vtol', 'heli', 'rover', 'boat', 'sub', 'tracker'];

  const DEFAULTS = {
    name: '', type: 'udp', serialPort: '', baud: 115200, host: '127.0.0.1', port: 5760, localPort: 14550,
    vehicle: 'auto', color: '', notes: '', autoReconnect: true, loadParams: true, recordTlog: true,
    streamRate: 4, gcsSysid: 255, folderId: null, createdAt: null,
  };
  const CONNECTION_KEYS = Object.keys(DEFAULTS);

  const int = (v, min, max, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== '' && v !== null && n >= min && n <= max ? n : def; };
  const bool = (v, def) => (v === undefined || v === null ? def : !!v);

  function normalize(c) {
    c = c || {};
    const type = TYPE_IDS.includes(c.type) ? c.type : DEFAULTS.type;
    return {
      name: String(c.name || '').trim().slice(0, 120),
      type,
      serialPort: String(c.serialPort || '').trim().slice(0, 200),
      baud: int(c.baud, 300, 12000000, DEFAULTS.baud),
      host: String(c.host || '').trim().slice(0, 253),
      port: int(c.port, 1, 65535, null) || (c.port === undefined || c.port === null ? (type === 'udpci' ? 14550 : 5760) : null),
      localPort: int(c.localPort, 1, 65535, null) || (c.localPort === undefined || c.localPort === null ? 14550 : null),
      vehicle: VEHICLES.includes(c.vehicle) ? c.vehicle : 'auto',
      color: /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : '',
      notes: String(c.notes || '').slice(0, 4000),
      autoReconnect: bool(c.autoReconnect, true),
      loadParams: bool(c.loadParams, true),
      recordTlog: bool(c.recordTlog, true),
      streamRate: int(c.streamRate, 1, 50, DEFAULTS.streamRate),
      gcsSysid: int(c.gcsSysid, 1, 255, DEFAULTS.gcsSysid),
      folderId: c.folderId || null,
      createdAt: c.createdAt || null,
    };
  }

  // Hatalı alan adları (boş dizi = geçerli)
  function validate(c) {
    const bad = [];
    if (c.type === 'serial' && !c.serialPort) bad.push('serialPort');
    if ((c.type === 'tcp' || c.type === 'udpci')) {
      if (!c.host || /[\s/]/.test(c.host)) bad.push('host');
      if (!c.port) bad.push('port');
    }
    if (c.type === 'udp' && !c.localPort) bad.push('localPort');
    return bad;
  }

  function display(c) {
    if (c.type === 'serial') return `${c.serialPort || '?'} @ ${c.baud}`;
    if (c.type === 'tcp') return `tcp://${c.host}:${c.port}`;
    if (c.type === 'udpci') return `udp → ${c.host}:${c.port}`;
    return `udp ← 0.0.0.0:${c.localPort}`;
  }

  // Bağlantı katmanının (src/mav/link.js) ayarı
  function linkConfig(c) {
    if (c.type === 'serial') return { type: 'serial', serialPort: c.serialPort, baud: c.baud };
    if (c.type === 'tcp') return { type: 'tcp', host: c.host, port: c.port };
    if (c.type === 'udpci') return { type: 'udp', host: c.host, port: c.port };
    return { type: 'udpin', localPort: c.localPort };
  }

  const api = { TYPES, TYPE_IDS, BAUDS, VEHICLES, DEFAULTS, CONNECTION_KEYS, normalize, validate, display, linkConfig };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SCHEMA = api;
})(typeof self !== 'undefined' ? self : this);
