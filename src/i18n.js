// Çeviri motoru. Hem ana süreçte (require) hem pencerelerde (<script>) çalışır.
// Mastertool standardı: 8 dil. Metinler src/i18n/<modül>.js paketlerindedir; her anahtar tek satırda sekiz dildir:
//     'anahtar': ['tr', 'en', 'fr', 'de', 'es', 'ar', 'zh', 'ru'],
// Paketler kendiliğinden bulunur (ana süreçte klasörden okunur, pencerelerde <!--i18n--> yerine eklenir; bkz. main.js).
// Eksik çeviri İngilizceye, o da yoksa anahtarın kendisine düşer.
(function (root) {
  'use strict';

  const ORDER = ['tr', 'en', 'fr', 'de', 'es', 'ar', 'zh', 'ru'];
  const LANGUAGES = {
    tr: { name: 'Türkçe', dir: 'ltr' },
    en: { name: 'English', dir: 'ltr' },
    fr: { name: 'Français', dir: 'ltr' },
    de: { name: 'Deutsch', dir: 'ltr' },
    es: { name: 'Español', dir: 'ltr' },
    ar: { name: 'العربية', dir: 'rtl' },
    zh: { name: '中文', dir: 'ltr' },
    ru: { name: 'Русский', dir: 'ltr' },
  };

  const isNode = typeof module !== 'undefined' && module.exports;
  let packs;
  if (isNode) {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, 'i18n');
    packs = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => ({ file: f, dict: require(path.join(dir, f)) }));
  } else packs = (root.I18N_PACKS || []).map((dict) => ({ dict }));

  const STRINGS = Object.fromEntries(ORDER.map((l) => [l, {}]));
  for (const { dict } of packs) {
    for (const key of Object.keys(dict)) {
      const row = dict[key];
      for (let i = 0; i < ORDER.length; i++) if (row[i] !== undefined && row[i] !== null) STRINGS[ORDER[i]][key] = row[i];
    }
  }

  function resolveLanguage(locale) {
    const l = String(locale || '').toLowerCase().split(/[-_]/)[0];
    return LANGUAGES[l] ? l : 'en';
  }

  // t('anahtar', { ad: değer }) — {ad} yer tutucuları değiştirilir
  function createT(lang) {
    const dict = STRINGS[lang] || STRINGS.en;
    return (key, vars) => {
      let s = dict[key];
      if (s === undefined) s = STRINGS.en[key];
      if (s === undefined) s = key;
      return vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m)) : s;
    };
  }

  const api = { ORDER, LANGUAGES, STRINGS, packs, resolveLanguage, createT };
  if (isNode) module.exports = api; else root.I18N = api;
})(typeof self !== 'undefined' ? self : this);
