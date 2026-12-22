'use strict';

// Cursor on Target (TAK) olay XML'i: CotOutput.cs + Utilities/CoT ile aynı alanlar ve biçimler
const { undulation } = require('./geo');

const DECL = '<?xml version="1.0" encoding="utf-8" standalone="yes"?>';
const UNKNOWN = '9999999.0';
const DEFAULT_TYPE = 'a-f-A-M-F-Q';
const x = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const time = (d) => { const s = new Date(d).toISOString(); return `${s.slice(0, 22)}Z`; };

// v: { lat, lon, altMsl, course, speed, hAcc, vAcc (m) }, o: { uid, type, callsign, endpoint, takv, vmf, interval (sn), now, indent, ended }
function event(v, o = {}) {
  const now = o.now || Date.now(); const stale = o.ended ? now - 1000 : now + Math.max(120, 3 * (o.interval || 10)) * 1000;
  const a = (list) => list.filter(([, val]) => val !== undefined && val !== null && val !== '');
  const tag = (name, attrs, depth, kids) => {
    const nl = o.indent ? `\r\n${'  '.repeat(depth + 1)}` : ' ';
    const at = a(attrs).map(([k, val]) => `${nl}${k}="${x(val)}"`).join('');
    if (!kids) return `<${name}${at} />`;
    const sep = o.indent ? `\r\n${'  '.repeat(depth + 1)}` : '';
    return `<${name}${at}>${kids.map((k) => sep + k).join('')}${o.indent ? `\r\n${'  '.repeat(depth)}` : ''}</${name}>`;
  };
  const kids = [];
  if (o.takv) kids.push(tag('takv', [], 2));
  if (o.callsign || o.endpoint) kids.push(tag('contact', [['callsign', o.callsign], ['endpoint', o.endpoint]], 2));
  if (o.vmf) kids.push(tag('uid', [['vmf', o.vmf]], 2));
  kids.push(tag('track', [['course', (v.course || 0).toFixed(2)], ['speed', (v.speed || 0).toFixed(2)]], 2));
  const acc = (n) => (Number.isFinite(n) && n > 0 ? n.toFixed(1) : UNKNOWN);
  return `${DECL}\r\n${tag('event', [['version', '2.0'], ['uid', o.uid || `NOsysid${v.sysid || 1}`], ['type', o.type || DEFAULT_TYPE], ['time', time(now)], ['start', time(now - 5000)], ['stale', time(stale)], ['how', 'm-g']], 0, [
    tag('detail', [], 1, kids),
    tag('point', [['lat', v.lat.toFixed(7)], ['lon', v.lon.toFixed(7)], ['hae', ((v.altMsl || 0) + undulation(v.lat, v.lon)).toFixed(2)], ['ce', acc(v.hAcc)], ['le', acc(v.vAcc)]], 1),
  ])}`;
}
module.exports = { event, DEFAULT_TYPE, UNKNOWN };
