'use strict';

const dgram = require('dgram');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mpl-test-'));

function waitFor(fn, ms = 20000, label = 'koşul') {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      let v;
      try { v = await fn(); } catch (e) { return reject(e); }
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error(`zaman aşımı: ${label}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}
const udpPort = () => new Promise((resolve, reject) => { const s = dgram.createSocket('udp4'); s.on('error', reject); s.bind(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const tcpPort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

module.exports = { tmp, waitFor, udpPort, tcpPort };
