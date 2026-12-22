'use strict';

// Araç türü çizimleri (kartlar ve planner başlığı). Renk: currentColor.
const VEHICLE_ART = {
  copter: '<circle cx="14" cy="14" r="8"/><circle cx="50" cy="14" r="8"/><circle cx="14" cy="50" r="8"/><circle cx="50" cy="50" r="8"/><path d="M20 20l7 7M44 20l-7 7M20 44l7-7M44 44l-7-7"/><rect x="25" y="25" width="14" height="14" rx="4"/><path d="M32 25v-4"/>',
  plane: '<path d="M32 6c3 0 4 5 4 10v6l20 10v6l-20-5v13l7 5v5l-11-3-11 3v-5l7-5V33L8 38v-6l20-10v-6c0-5 1-10 4-10z"/>',
  vtol: '<path d="M32 8c2.6 0 3.5 4 3.5 9v6L56 29v6l-20.5-3v14l6 4v4L32 52l-9.5 2v-4l6-4V32L8 35v-6l20.5-6v-6c0-5 .9-9 3.5-9z"/><circle cx="16" cy="18" r="6"/><circle cx="48" cy="18" r="6"/><circle cx="16" cy="46" r="6"/><circle cx="48" cy="46" r="6"/>',
  heli: '<ellipse cx="32" cy="24" rx="26" ry="3"/><path d="M32 27v5M20 40a12 9 0 0 1 24 0c0 5-5 8-12 8s-12-3-12-8zM44 38l14-4v6M22 54h22M27 48v6M38 48v6"/>',
  rover: '<rect x="12" y="20" width="40" height="18" rx="5"/><path d="M20 20l5-8h14l5 8"/><circle cx="20" cy="44" r="7"/><circle cx="44" cy="44" r="7"/><circle cx="20" cy="44" r="2"/><circle cx="44" cy="44" r="2"/>',
  boat: '<path d="M8 38h48l-7 14H15zM32 8v30M32 10l16 22H32zM28 16L16 32h12z"/>',
  sub: '<rect x="8" y="24" width="42" height="20" rx="10"/><path d="M26 24v-8h10v8M50 34l8-7v14z"/><circle cx="20" cy="34" r="3"/><circle cx="31" cy="34" r="3"/>',
  tracker: '<path d="M14 12a26 26 0 0 0 34 34zM31 29l15-15M34 46l6 10H22l6-13"/><circle cx="47" cy="13" r="3"/>',
  auto: '<path d="M32 8v10M32 46v10M8 32h10M46 32h10"/><circle cx="32" cy="32" r="14"/><circle cx="32" cy="32" r="3"/>',
};
const vehicleArt = (type, cls = '') => `<svg class="veh ${cls}" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${VEHICLE_ART[type] || VEHICLE_ART.auto}</svg>`;

// Bağlantı hatasının kullanıcıya gösterilen metni
function linkError(code) {
  if (!code) return '';
  return tOpt(`st.err.${code}`, tOpt(`pl.err.${code}`, t('st.err.io')));
}
