'use strict';

// Benzetim parametreleri (SIM_*) ve bootloader güncelleme komutu. SIM_SHOVE_TIME ArduPilot'taki gibi uygulandıktan sonra sıfırlanır.
const I8 = 2; const I32 = 6; const F = 9;
const params = [
  ['SIM_SPEEDUP', 1, F], ['SIM_WIND_SPD', 0, F], ['SIM_WIND_DIR', 180, F], ['SIM_WIND_T', 0, F],
  ['SIM_GPS1_ENABLE', 1, I8], ['SIM_GPS2_ENABLE', 0, I8], ['SIM_GPS1_NUMSATS', 10, I8], ['SIM_GPS1_GLTCH_X', 0, F], ['SIM_GPS1_GLTCH_Y', 0, F], ['SIM_GPS1_GLTCH_Z', 0, F],
  ['SIM_BATT_VOLTAGE', 12.6, F], ['SIM_ENGINE_FAIL', 0, I32], ['SIM_ENGINE_MUL', 1, F], ['SIM_RC_FAIL', 0, I8],
  ['SIM_MAG1_FAIL', 0, I8], ['SIM_MAG2_FAIL', 0, I8], ['SIM_BARO_DISABLE', 0, I8], ['SIM_ARSPD_FAIL', 0, F], ['SIM_ACC1_RND', 0, F], ['SIM_GYR1_RND', 0, F],
  ['SIM_SHOVE_X', 0, F], ['SIM_SHOVE_Y', 0, F], ['SIM_SHOVE_Z', 0, F], ['SIM_SHOVE_TIME', 0, I32], ['SIM_ADSB_COUNT', 0, I8],
];

module.exports = {
  params,
  attach({ sim, state, onCommand, statustext }) {
    sim.sm = { flashed: 0 };
    // MAV_CMD_FLASH_BOOTLOADER: yalnız sihirli sayıyla ve kurulu değilken
    onCommand(42650, (f, p) => { if (state.armed) return 1; if (p[4] !== 290876) return 4; sim.sm.flashed++; statustext('Bootloader up-to-date', 6); return 0; });
  },
};
