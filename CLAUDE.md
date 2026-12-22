# Master Planner — geliştirici rehberi

ArduPilot/PX4 yer istasyonu; Mastertool ailesinin (mastertool.download) uygulaması. Özellikler [Mission Planner](https://github.com/ArduPilot/MissionPlanner)'dan
taşınmıştır (GPLv3 → bu depo da GPLv3). Electron 33, saf JavaScript: çerçeve, derleme adımı ve TypeScript yok.
Arayüz metinleri 8 dilde, kod yorumları ve belgeler Türkçe.

## Çalıştırma

- `npm install` (CesiumJS'i `src/vendor/cesium`'a kopyalar), `npm start`, `npm test` (`node --test`), `npm run dist` (Windows kurulum + taşınabilir)
- Araç olmadan: `npm run sim -- --interactive` (TCP 5760'ı dinler, UDP 14550'ye gönderir)
- Gerçek pencerelerle uçtan uca: `xvfb-run -a node scripts/e2e.js --pages <sayfa,sayfa> --shots <klasör> [--theme light] [--lang en] [--offline]`;
  betikten: `const { launch } = require('./scripts/e2e')` → `x.planner` (Playwright sayfası), `x.open('sayfaId')`, `x.params()`, `x.sim`, `x.errors`, `x.close()`. Paketli uygulamayı sınamak için `MPL_E2E_APP=<çalıştırılabilir dosya>`

## Yapı

| Yol | İş |
|---|---|
| `src/main.js`, `preload.js` | Pencereler, depo (`userData/store.json`), hesap, IPC, `mpl://` protokolü |
| `src/schema.js` | Bağlantı tanımı: serial, tcp, udp (dinle), udpci (istemci) |
| `src/sessions.js` | Planner penceresi başına araç oturumu: bağlan/çevrimdışı/yeniden dene, tlog kaydı ve oynatma |
| `src/mav/` | MAVLink (`mavlink.js` + `mavdefs.json`), araç modeli (`vehicle.js`), görev modeli ve dosya biçimleri (`mission.js`), parametre açıklamaları |
| `src/services/<ad>.js` | Ana süreç hizmetleri; **kendiliğinden bulunur** |
| `src/renderer/pages/<ad>.js/.css` | Planner sayfaları; **kendiliğinden bulunur** |
| `src/fp/`, `src/lg/` | Uçuş planı ve kayıt inceleme hesapları (arayüzsüz, sınanabilir; `lg` ağır işi Worker'da yapar) |
| `src/gis/` | Harita katmanları: GeoTIFF, GeoPackage (SQLite) okuyucuları, izdüşümler, karo üretimi (`layers.js` ortak liste; haritaya `mpl://layer/<id>/z/x/y`). Yerel kitaplık yok |
| `scripts/screenshots.js` | Tanıtım görüntüleri → `docs/screenshots` (`en/`, `manifest.json`); mastertool.download sayfası bunları kullanır |
| `src/i18n/<paket>.js` | Dil paketleri; **kendiliğinden bulunur** |
| `src/renderer/planner.js` | Sayfa kaydı ve `ctx` (baştaki açıklama sözleşmedir) |
| `src/renderer/planner-kit.js` | `Kit`: parametre formu, kart, tablo, grafik, birimler |
| `src/renderer/ui.js` | `h, esc, icon, t, tOpt, toast, openModal, prompt, confirmBox, contextMenu` |
| `test/sim/vehicle-sim.js`, `test/sim/ext/*.js` | ArduCopter benzetimcisi ve ekleri (baştaki açıklamalara bak) |

## Kurallar

- **Yeni sayfa/hizmet/dil paketi = yeni dosya.** Ortak dosyaları (main, planner, kit) yalnız gerçekten ortak bir ihtiyaç için değiştir.
- Sayfa dosyaları aynı global alanı paylaşır: içeriği `(() => { … })();` ile sar. CSS sınıflarını sayfaya özgü önekle.
- `mount(el, ctx)` içindeki her abonelik `ctx` üzerinden yapılır (`ctx.on, onMessage, onSvc, interval, listen`), sayfa kapanınca kendiliğinden kalkar.
- Araca giden her şey sonuç döndürür: `{ ok: true, … }` ya da `{ ok: false, error: 'kod', detail? }`. Hata `Kit.done(r)`/`ctx.err(r)` ile gösterilir. Başarısız işlem asla başarı gibi gösterilmez.
- Tehlikeli işlemler (motor çevirme, kurma, silme, yazılım yükleme, yeniden başlatma) `confirmBox` ile onay ister.
- Çevrimdışıyken sayfa açılır; araç gerektiren düğmelere `data-online` verilir (`Kit.needOnline`), formlar önbellekteki parametreleri gösterir.
- Kullanıcıya ya da araca ait metin HTML'e yalnız `esc()` ile girer.
- Dil paketi: `{ 'önek.anahtar': [tr, en, fr, de, es, ar, zh, ru] }` — sıra sabit, 8'i de zorunlu, yer tutucular (`{n}`) aynı. Kodda `t('önek.anahtar')`. Eksikler `test/i18n.test.js`'te kırılır.
  Teknik kimlikler (parametre adı, MAVLink iletisi, "PID") çevrilmez. Türkçe metin sade ve doğal olsun.
- Renkler yalnız `common.css` değişkenleri (`--bg --surface --text --accent --ok --warn --err …`): sayfa Gece ve Gündüz temasında okunmalı. Arapça için `inset-inline-*`, `margin-inline-*`.
- `src/mav/mavdefs.json` ve `motorlayouts.json` üretilir (`src/mav/tools/`), elle düzenlenmez.
- Dış ağ: tarayıcı kısmında yalnız `mpl://` ve https görselleri; indirme ana süreçte `ctx.fetch` ile.
