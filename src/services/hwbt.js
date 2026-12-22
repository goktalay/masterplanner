'use strict';
// HC-05/HC-06 Bluetooth modülü ayarı (MP: ConfigHWBT).
const { sleep } = require('../hw/port');
const { openPort, portMethods } = require('../hw/ports');

const BAUDS = [57600, 38400, 9600, 19200, 115200, 1200, 2400, 4800];
const INDEX = { 1200: 1, 2400: 2, 4800: 3, 9600: 4, 19200: 5, 38400: 6, 57600: 7, 115200: 8 };
/** İki modül ailesi için komutlar: HC-05 ('=' ve \r\n) ile HC-06 (sonlandırıcısız). */
const commands = ({ name, pin, baud }) => ['AT', 'AT+VERSION', 'AT+ROLE=0\r\n', `AT+NAME=${name}\r\n`, `AT+NAME${name}`, `AT+BAUD=${baud}\r\n`, `AT+BAUD${INDEX[baud]}`, `AT+PSWD=${pin}\r\n`, `AT+PIN${pin}`, 'AT+RESET'];

function create(ctx, { gap = 1000, guard = 1100 } = {}) {
  let busy = false;
  return {
    methods: {
      ...portMethods(ctx),
      async apply({ path, name, pin, baud }) {
        if (busy) return { ok: false, error: 'busy' };
        if (!/^[\x21-\x7e]{1,20}$/.test(name || '') || !/^\d{4}$/.test(pin || '') || !INDEX[baud]) return { ok: false, error: 'hw_bt_input' };
        busy = true; let port = null;
        try {
          for (const b of BAUDS) {
            ctx.emit('step', { stage: 'scan', baud: b });
            if (!port) port = await openPort(ctx, { path, baud: b }); else await port.setBaud(b);
            port.flush(); await port.write('AT'); await sleep(guard); await port.write('\r\n'); await sleep(200);
            const answer = port.buf.toString('latin1');
            if (!/OK|ERROR/.test(answer)) continue;
            const list = commands({ name, pin, baud });
            for (let i = 0; i < list.length; i++) { port.flush(); await port.write(list[i]); await sleep(gap); ctx.emit('step', { stage: 'write', index: i + 1, total: list.length, sent: list[i].trim(), reply: port.buf.toString('latin1').trim().slice(0, 80) }); }
            return { ok: true, baud: b };
          }
          return { ok: false, error: 'hw_bt_none' };
        } finally { busy = false; if (port) await port.close(); }
      },
    },
  };
}
module.exports = { name: 'hwbt', create, commands };
