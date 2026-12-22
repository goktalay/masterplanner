'use strict';

// Betiği ayrı iş parçacığında başlatır.
//   run({ code, name, mode: 'script' | 'plugin', api: async (yöntem, argümanlar) → değer, onLog(satır, hata mı), onEvent(o), onReady(), onExit(kod) }) → { stop(), post(o) }
const path = require('path');
const { Worker, MessageChannel } = require('worker_threads');
const mav = require('../mav/mavlink');

const commands = {};
for (const c of Object.values(mav.COMMANDS)) { const k = c.name.replace(/^MAV_CMD_/, ''); commands[k] = c.id; const s = k.replace(/^NAV_/, ''); if (!(s in commands)) commands[s] = c.id; }

function run({ code, name = 'script.js', mode = 'script', api, onLog = () => {}, onEvent = () => {}, onReady = () => {}, onExit = () => {} }) {
  const flag = new Int32Array(new SharedArrayBuffer(4)); const { port1, port2 } = new MessageChannel(); let done = false;
  const w = new Worker(path.join(__dirname, 'sandbox-worker.js'), { workerData: { code: String(code), name, mode, flag, port: port2, consts: { commands } }, transferList: [port2], env: {}, stdin: false, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 256 } });
  port1.on('message', async ({ method, args }) => {
    let r; try { const v = await api(method, JSON.parse(args)); r = JSON.stringify({ value: v === undefined ? null : v }, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? null : typeof x === 'bigint' ? x.toString() : x)); } catch (e) { r = JSON.stringify({ error: String((e && e.message) || e) }); }
    if (done) return; port1.postMessage(r); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0);
  });
  const end = (c) => { if (done) return; done = true; port1.close(); onExit(c); };
  w.on('message', (m) => { if (m.log !== undefined) onLog(m.log, m.err); else if (m.event) onEvent(m.event); else if (m.ready) onReady(); });
  w.on('error', (e) => { onLog(String((e && e.message) || e), true); });
  w.on('exit', end);
  return { stop: () => w.terminate(), post: (o) => { if (!done) w.postMessage(JSON.stringify(o)); } };
}
module.exports = { run, commands };
