'use strict';

// Araçlar alanının sim davranışı: gönderilen ham iletileri kaydeder (sim.tl)
module.exports = {
  params: [['MNT1_DEFLT_MODE', 3, 2], ['GND_ABS_PRESS', 101325, 9]],
  attach({ sim, on }) {
    const got = {}; sim.tl = got;
    const rec = (n, handled) => { got[n] = []; on(n, (f) => { got[n].push(f); if (got[n].length > 2000) got[n].shift(); return handled; }); };
    for (const n of ['RC_CHANNELS_OVERRIDE', 'MANUAL_CONTROL', 'SETUP_SIGNING', 'LED_CONTROL', 'RALLY_POINT', 'SET_ATTITUDE_TARGET', 'BUTTON_CHANGE']) rec(n, true);
    rec('SET_POSITION_TARGET_GLOBAL_INT', undefined);
  },
};
