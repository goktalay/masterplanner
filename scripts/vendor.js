// npm install / npm ci sonrasında kendiliğinden çalışır; kurulum paketine yalnızca bu dosyalar girer.
const fs = require('fs');
const path = require('path');
// Harita (uçuş verisi ve uçuş planı): CesiumJS hazır derlemesi — yalnız gerekli parçalar
const csFrom = path.join(__dirname, '..', 'node_modules', 'cesium', 'Build', 'Cesium');
const csTo = path.join(__dirname, '..', 'src', 'vendor', 'cesium');
if (fs.existsSync(csFrom)) {
  fs.rmSync(csTo, { recursive: true, force: true });
  fs.mkdirSync(csTo, { recursive: true });
  fs.copyFileSync(path.join(csFrom, 'Cesium.js'), path.join(csTo, 'Cesium.js'));
  for (const d of ['Assets', 'Workers', 'ThirdParty']) fs.cpSync(path.join(csFrom, d), path.join(csTo, d), { recursive: true });
  console.log('vendor: cesium → src/vendor/cesium');
}
