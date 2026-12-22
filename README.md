# Master Planner

Windows için ArduPilot ve PX4 yer istasyonu. [Mission Planner](https://github.com/ArduPilot/MissionPlanner)'ın işlevlerini
Mastertool ailesinin arayüzüne taşır: uçuş verisi, uçuş planı, kurulum, ayar, kayıt inceleme, simülasyon ve araçlar.
Seri port, TCP, UDP ve UDPCI ile bağlanır; her bağlantı kendi penceresinde açılır.

![Uçuş verisi](docs/screenshots/03-ucus-verisi-gece.png)

![Uçuş planı](docs/screenshots/04-ucus-plani-gece.png)

Diğer görüntüler: [ana ekran](docs/screenshots/01-ana-ekran-gece.png) · [bağlantı ekleme](docs/screenshots/02-baglanti-ekle-gunduz.png) · [pusula](docs/screenshots/05-pusula-gece.png) · [parametreler](docs/screenshots/06-parametreler-gunduz.png) · [kayıt inceleyici](docs/screenshots/07-kayit-gece.png) · [simülatör](docs/screenshots/08-simulator-gece.png)

## İndirme

Derlenmiş exe'ler [Releases](https://github.com/goktalay/masterplanner/releases) sayfasında yayınlanır:

- `Master-Planner-Setup-x.y.z.exe` — kurulum
- `Master-Planner-Portable-x.y.z.exe` — kurulumsuz, tek dosya

## Bağlantılar

Ana ekranda **Bağlantı ekle**, türü seçin, bilgileri girin, **Kaydet ve aç**. Planner o bağlantıyla ayrı pencerede açılır.
Araca ulaşılamazsa pencere yine açılır, **ÇEVRİMDIŞI** yazar ve yeniden dener; plan hazırlanabilir, kayıtlar incelenebilir,
son okunan parametreler görülebilir.

| Tür | Bilgi | Ne yapar |
|---|---|---|
| Serial | port, hız | USB ya da telemetri telsizi |
| TCP | sunucu, port | Sunucuya bağlanır (SITL: 5760) |
| UDP | yerel port | Dinler; aracı ilk gelen paketten öğrenir (14550) |
| UDPCI | sunucu, port | İstemci: paketi önce kendisi gönderir |

## Özellikler

- **Uçuş Verisi:** HUD, harita (3B arazi, iz, ADS-B, ilgi noktaları), hızlı değerler, eylemler, uçuş öncesi liste, kadranlar, servo / röle, gimbal ve kamera, video, canlı grafik, EKF ve titreşim, yakınlık, sesli uyarılar, telemetri kaydını oynatma.
- **Uçuş Planı:** görev, çit ve toplanma noktaları; tarama ızgarası ve otomatik görev üreticileri; arazi ve yükseklik profili; `.waypoints`, `.plan`, KML / KMZ, GeoPackage, SHP ve benzerleri.
- **Harita:** CesiumJS 3B küre; Google (uydu, hibrit, yol, arazi), Bing (uydu, hibrit, yol), Esri, OpenStreetMap ve diğerleri haritanın sağ altındaki düğmeden seçilir. Kendi GeoTIFF, GeoPackage, KML ve SHP dosyalarınız katman olarak eklenir; çevrimdışı harita indirilebilir.
- **Kurulum:** yazılım yükleme, sihirbaz, gövde, ivmeölçer, pusula, kumanda, servo, kipler, güvenlik önlemleri, ESC, motor testi; helikopter, uçak, kara ve su altı araçları.
- **İsteğe bağlı donanım:** SiK telsiz, RTK / NTRIP, DroneCAN, Remote ID, batarya, mesafe ölçer, hava hızı, optik akış, askı, paraşüt, anten izleyici ve diğerleri.
- **Yapılandırma / Ayar:** temel ve gelişmiş ayar, PID grafiği, titreşim filtresi önizlemesi, AutoTune, açıklamalı parametreler, karşılaştırma ve toplu yazma, OSD düzenleyici, kart dosyaları (MAVFTP), terminal, Lua betikleri.
- **Kayıtlar:** araçtan (MAVLink, MAVFTP) ya da yardımcı bilgisayardan (SSH / SCP) indirme, `.bin` / `.log` / `.tlog` / `.ulg` inceleme; KML / KMZ, GPX, MATLAB ve RINEX çıktısı, `.tlog` → `.bin` çevirme; otomatik analiz, FFT, pusula uydurma, PID incelemesi, fotoğraf konumlama.
- **Simülasyon:** ArduPilot SITL ve indirme gerektirmeyen yerleşik deneme aracı; rüzgâr ve arıza denemeleri.
- **Araçlar:** MAVLink denetçisi, komut gönderme, imzalama, MAVLink / NMEA / CoT çıkışları, HTTP ve Google Earth, oyun kumandası, beni izle, sürü, anten izleyici, JavaScript betikleri ve eklentileri.
- **Skyrex hesabı** (Mastertool ile aynı hesap) ile giriş ve bağlantıların uçtan uca şifreli eşitlenmesi; Gece / Gündüz / Sistem teması; 8 dil.

Mission Planner'daki bir ekranın yerini uygulamada **Yardım › Mission Planner'dan geçiş** sayfasında arayabilirsiniz.

### Mission Planner'dan farkları

- Betikler ve eklentiler JavaScript'tir; C# / Python eklentileri doğrudan çalışmaz.
- DFU ile yazma yoktur; kart DFU kipine alınır, yazma STM32CubeProgrammer gibi bir araçla yapılır.
- VRBRAIN, Parrot, Solo ve APM1 gibi eski donanımlar için ekran yoktur.
- Video için GStreamer yerine bilgisayarda kurulu `ffmpeg` kullanılır (HTTP MJPEG için gerekmez).

> Motor testi, kalibrasyon ve arıza denemelerinden önce **pervaneleri sökün**.

## Geliştirme

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

Araç olmadan denemek için `npm run sim -- --interactive`, sonra TCP `127.0.0.1:5760` bağlantısı ekleyin.
Yapı ve kurallar: [CLAUDE.md](CLAUDE.md).

`v*` etiketi gönderilince GitHub Actions Windows kurulumunu derleyip yayınlar.

## Lisans

[GPLv3](LICENSE). Mission Planner'dan (© Michael Oborne ve katkıda bulunanlar) türetilmiştir. Harita: [CesiumJS](https://cesium.com/platform/cesiumjs/) (Apache 2.0).
