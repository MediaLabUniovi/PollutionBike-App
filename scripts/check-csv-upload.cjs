const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCsvUploadModule() {
  const filePath = path.join(__dirname, '..', 'src', 'utils', 'csvUpload.js');
  const source = fs.readFileSync(filePath, 'utf8')
    .replace(/export const /g, 'const ')
    .replace(/export function /g, 'function ');
  const exportsObj = {};
  vm.runInNewContext(
    `${source}\nObject.assign(__exports, { CSV_HEADER, MIN_MEASUREMENTS, sanitizeCsvForUpload, buildValidationErrorMessage, buildSuccessMessage, parseUploadResponse });`,
    { __exports: exportsObj }
  );
  return exportsObj;
}

const {
  CSV_HEADER,
  sanitizeCsvForUpload,
  buildValidationErrorMessage,
  buildSuccessMessage,
  parseUploadResponse,
} = loadCsvUploadModule();

// 1. Mixed real route: drops no-GPS/no-date cold-start rows and mid-ride GPS dropout,
//    keeps valid particle measurements, zero-pads month/day, replaces NAN BME with 0.
const mixedCsv = [
  'Latitud;Longitud;Año;Mes;Día;hh:mm:ss;Temp;Pres;Hum;PM2.5;PM10;MAC',
  ';;;;;;21.50;1012.30;55.00;8.10;12.40;AA:BB:CC:DD:EE:FF',
  '43.535730;-5.661520;2026;4;9;09:15:00;21.60;1012.20;54.50;9.25;14.10;AA:BB:CC:DD:EE:FF',
  ';;2026;4;9;09:15:30;21.65;1012.10;54.00;10.00;15.00;AA:BB:CC:DD:EE:FF',
  '0;0;2026;4;9;09:15:45;21.70;1012.00;53.50;10.50;16.00;AA:BB:CC:DD:EE:FF',
  '43.536100;-5.662000;2026;4;9;09:16:00;NAN;NAN;NAN;11.40;17.80;AA:BB:CC:DD:EE:FF',
  'truncated;bad',
].join('\n');

const r1 = sanitizeCsvForUpload(mixedCsv);
assert.equal(r1.ok, true);
assert.equal(r1.validCount, 2);
assert.equal(r1.droppedCount, 4);
assert.equal(r1.droppedNoGps, 3);
assert.equal(r1.droppedMalformed, 1);
const lines1 = r1.csv.trim().split('\n');
assert.equal(lines1.length, 3);
assert.equal(lines1[0], CSV_HEADER);
assert.equal(
  lines1[1],
  '43.535730;-5.661520;2026;04;09;09:15:00;21.6;1012.2;54.5;9.25;14.1;AA:BB:CC:DD:EE:FF'
);
assert.equal(
  lines1[2],
  '43.536100;-5.662000;2026;04;09;09:16:00;0;0;0;11.4;17.8;AA:BB:CC:DD:EE:FF'
);
assert.match(buildSuccessMessage(r1, 42), /Ruta #42.*2 puntos.*4 filas/s);

// 2. Simulated mode rows without RTC sync (valid coords, empty date/time) -> rejected cleanly.
const simulatedNoRtc = [
  'Latitud;Longitud;Año;Mes;Día;hh:mm:ss;Temp;Pres;Hum;PM2.5;PM10;MAC',
  '43.535730;-5.661520;;;;;22.00;1013.00;50.00;5.50;9.00;AA:BB:CC:DD:EE:FF',
  '43.535730;-5.661520;;;;;22.10;1013.00;50.00;5.60;9.20;AA:BB:CC:DD:EE:FF',
].join('\n');
const r2 = sanitizeCsvForUpload(simulatedNoRtc);
assert.equal(r2.ok, false);
assert.equal(r2.validCount, 0);
assert.equal(r2.droppedNoDate, 2);
assert.match(buildValidationErrorMessage(r2), /fecha\/hora válida.*reloj GPS/);

// 3. Dropped BLE header packet still produces a valid header so upload.php won't eat row 1.
const missingHeaderCsv = [
  '43.535730;-5.661520;2026;12;10;12:00:00;20;1013;50;7.1;10.2;AA:BB:CC:DD:EE:FF',
  '43.535900;-5.661700;2026;12;10;12:00:30;20;1013;50;7.5;11.0;AA:BB:CC:DD:EE:FF',
].join('\n');
const r3 = sanitizeCsvForUpload(missingHeaderCsv);
assert.equal(r3.ok, true);
assert.equal(r3.csv.trim().split('\n').length, 3);
assert.equal(r3.csv.trim().split('\n')[0], CSV_HEADER);

// 4. Invalid calendar date (Feb 30) or out-of-range year rejected.
const badDatesCsv = [
  '43.535730;-5.661520;2026;02;30;12:00:00;20;1013;50;7.1;10.2;AA:BB:CC:DD:EE:FF',
  '43.535900;-5.661700;1999;12;10;12:00:30;20;1013;50;7.5;11.0;AA:BB:CC:DD:EE:FF',
].join('\n');
const r4 = sanitizeCsvForUpload(badDatesCsv);
assert.equal(r4.ok, false);
assert.equal(r4.droppedNoDate, 2);

// 5. Response parsing matches bike-pollution-MdN/backend/upload.php.
const okResp = parseUploadResponse(200, true, '{"message":"Ride inserted","ride_id":"123"}');
assert.equal(okResp.ok, true);
assert.equal(okResp.rideId, '123');
assert.equal(
  parseUploadResponse(400, false, '{"error":"Not enough measurements"}').ok,
  false
);
assert.match(
  parseUploadResponse(400, false, '{"error":"Not enough measurements"}').error,
  /Not enough measurements/
);
assert.equal(parseUploadResponse(500, false, 'Fatal error').ok, false);

console.log('CSV upload checks: all assertions passed.');
