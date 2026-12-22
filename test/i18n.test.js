'use strict';

// Sözlükler: kodda kullanılan her anahtar 8 dilde var; yer tutucular ve HTML etiketleri dillerde aynı; paketler çakışmaz.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const I18N = require('../src/i18n');
const SCHEMA = require('../src/schema');

const SRC = path.join(__dirname, '..', 'src');
const list = (dir) => (fs.existsSync(path.join(SRC, dir)) ? fs.readdirSync(path.join(SRC, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f)) : []);
const files = ['main.js', ...list('renderer'), ...list('renderer/pages'), ...list('services')];

function usedKeys() {
  const keys = new Map();
  const add = (k, f) => keys.set(k, f);
  for (const f of files) {
    const text = fs.readFileSync(path.join(SRC, f), 'utf8');
    for (const m of text.matchAll(/(?<![\w.])(?:ctx\.)?t\(\s*'([a-zA-Z0-9_.]+)'\s*[,)]/g)) add(m[1], f);
    if (f.includes('pages')) for (const m of text.matchAll(/\b(?:title|desc|group):\s*'([a-z][a-zA-Z0-9_]*\.[a-zA-Z0-9_.]+)'/g)) add(m[1], f);
  }
  for (const k of SCHEMA.TYPE_IDS) { add(`cf.t.${k}`, 'schema'); add(`cf.h.${k}`, 'schema'); }
  for (const v of SCHEMA.VEHICLES) add(`cf.v.${v}`, 'schema');
  for (const s of ['flight', 'plan', 'setup', 'config', 'sim', 'logs', 'tools', 'help']) add(`sec.${s}`, 'planner');
  return keys;
}

test('kodda kullanılan her anahtar sekiz dilde tanımlı', () => {
  const missing = [];
  for (const [k, f] of usedKeys()) for (const lang of Object.keys(I18N.LANGUAGES)) if (!I18N.STRINGS[lang][k]) missing.push(`${k} [${lang}] (${f})`);
  assert.deepStrictEqual(missing, []);
});

test('yer tutucular ve HTML etiketleri bütün dillerde Türkçeyle aynı', () => {
  const marks = (s) => (String(s).match(/\{\w+\}|<\/?\w+>/g) || []).sort().join(' ');
  const bad = [];
  for (const lang of Object.keys(I18N.LANGUAGES)) for (const [k, v] of Object.entries(I18N.STRINGS[lang])) if (marks(v) !== marks(I18N.STRINGS.tr[k])) bad.push(`${lang}:${k}`);
  assert.deepStrictEqual(bad, []);
});

test('dil paketleri: her satırda 8 dil var ve aynı anahtar iki pakette yok', () => {
  const seen = new Map();
  const bad = [];
  for (const f of list('i18n')) {
    for (const [k, v] of Object.entries(require(path.join(SRC, f)))) {
      if (!Array.isArray(v) || v.length !== 8 || v.some((x) => typeof x !== 'string' || !x)) bad.push(`${f}: ${k} 8 dil değil`);
      if (seen.has(k)) bad.push(`${k}: ${seen.get(k)} ve ${f}`);
      seen.set(k, f);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('çeviri: değişkenler, anahtara düşme, dil çözümleme', () => {
  const tr = I18N.createT('tr');
  assert.strictEqual(tr('app.stats', { c: 3, f: 1 }), '3 bağlantı · 1 klasör');
  assert.strictEqual(tr('yok.boyle.anahtar'), 'yok.boyle.anahtar');
  assert.strictEqual(I18N.resolveLanguage('tr-TR'), 'tr');
  assert.strictEqual(I18N.resolveLanguage('ja'), 'en');
  assert.strictEqual(I18N.LANGUAGES.ar.dir, 'rtl');
});
