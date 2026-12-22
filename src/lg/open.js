'use strict';

// Kayıt dosyasını biçimini tanıyıp akışla açar: openLog(yol, { onProgress(0…1), cancelled() }) → Log
const fs = require('fs');
const path = require('path');
const { BinParser, TextParser } = require('./dflog');
const { TlogParser } = require('./tlog');
const { UlogParser } = require('./ulog');

function detect(head, name) {
  const ext = path.extname(name).toLowerCase();
  if (head.toString('latin1', 0, 4) === 'ULog') return 'ulog';
  if (head[0] === 0xa3 && head[1] === 0x95) return 'bin';
  if (head.length > 9 && (head[8] === 0xfe || head[8] === 0xfd)) return 'tlog';
  if (/^\s*(FMT|PARM|MSG|GPS|ATT),/.test(head.toString('latin1', 0, 200))) return 'text';
  return { '.tlog': 'tlog', '.rlog': 'tlog', '.bin': 'bin', '.ulg': 'ulog', '.log': 'text' }[ext] || null;
}

async function openLog(file, { onProgress, cancelled } = {}) {
  const st = await fs.promises.stat(file);
  if (!st.isFile() || !st.size) throw Object.assign(new Error('boş dosya'), { code: 'bad_log' });
  const fd = await fs.promises.open(file, 'r'); const head = Buffer.alloc(Math.min(512, st.size)); await fd.read(head, 0, head.length, 0); await fd.close();
  const kind = detect(head, file);
  const p = kind === 'bin' ? new BinParser() : kind === 'text' ? new TextParser() : kind === 'tlog' ? new TlogParser() : kind === 'ulog' ? new UlogParser() : null;
  if (!p) throw Object.assign(new Error('tanınmayan kayıt'), { code: 'bad_log' });
  let done = 0;
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 * 1048576 })) {
    if (cancelled && cancelled()) throw Object.assign(new Error('iptal'), { code: 'cancelled' });
    p.push(c); done += c.length;
    if (onProgress) onProgress(done / st.size);
  }
  const log = p.end();
  log.path = file; log.mtime = st.mtimeMs; log.size = st.size;
  // Biçim tanımlarından başka kayıt yoksa dosya kullanılamaz
  if (!log.list.some((T) => T.n && !/^(FMT|FMTU|UNIT|MULT)$/.test(T.name))) throw Object.assign(new Error('kayıtta ileti yok'), { code: 'bad_log' });
  return log;
}

module.exports = { openLog, detect };
