'use strict';

// İş parçacığı kabuğu: { id, op, args } → { id, ok, value } | { id, ok: false, code, detail }; ara iletiler { id, progress }
const { parentPort } = require('worker_threads');
const { run } = require('./ops');

let chain = Promise.resolve();
parentPort.on('message', ({ id, op, args }) => {
  chain = chain.then(async () => {
    let last = 0;
    try { const value = await run(op, args, (p) => { const n = Date.now(); if (n - last > 100) { last = n; parentPort.postMessage({ id, progress: p }); } }); parentPort.postMessage({ id, ok: true, value }); } catch (e) { parentPort.postMessage({ id, ok: false, code: e.code || 'error', detail: String(e.detail || e.message || e) }); }
  });
});
