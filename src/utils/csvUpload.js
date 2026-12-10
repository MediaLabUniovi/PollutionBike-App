export const CSV_HEADER = 'lat;lon;year;month;day;time;temp;pres;hum;pm2_5;pm10;mac';
export const MIN_MEASUREMENTS = 2;

function parseFiniteNumber(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseOptionalMetric(value) {
  const num = parseFiniteNumber(value);
  return num === null ? 0 : num;
}

function parseValidDateTime(yearRaw, monthRaw, dayRaw, timeRaw) {
  const yearStr = (yearRaw ?? '').trim();
  const monthStr = (monthRaw ?? '').trim();
  const dayStr = (dayRaw ?? '').trim();
  const timeStr = (timeRaw ?? '').trim();

  if (!/^\d{4}$/.test(yearStr) || !/^\d{1,2}$/.test(monthStr) || !/^\d{1,2}$/.test(dayStr)) {
    return null;
  }

  const timeMatch = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(timeStr);
  if (!timeMatch) return null;

  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3]);

  // MySQL TIMESTAMP supports up to 2038-01-19; firmware requires >= 2020.
  if (year < 2020 || year > 2037) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() + 1 !== month ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  return {
    year: String(year),
    month: pad2(month),
    day: pad2(day),
    time: `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
  };
}

function isHeaderRow(cols) {
  const first = (cols[0] ?? '').trim().toLowerCase();
  return first === 'lat' || first === 'latitud';
}

/**
 * Sanitizes a CSV received from the ESP32 sensor so it strictly complies with
 * bike-pollution-MdN/backend/upload.php without modifying the backend.
 */
export function sanitizeCsvForUpload(rawContent) {
  const lines = typeof rawContent === 'string'
    ? rawContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
    : [];

  const validRows = [];
  let totalDataRows = 0;
  let droppedNoGps = 0;
  let droppedNoDate = 0;
  let droppedMalformed = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const cols = line.split(';');
    if (isHeaderRow(cols)) continue;

    totalDataRows += 1;

    if (cols.length < 11) {
      droppedMalformed += 1;
      continue;
    }

    const lat = parseFiniteNumber(cols[0]);
    const lon = parseFiniteNumber(cols[1]);
    const hasValidCoords =
      lat !== null &&
      lon !== null &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180 &&
      !(lat === 0 && lon === 0);

    if (!hasValidCoords) {
      droppedNoGps += 1;
      continue;
    }

    const dt = parseValidDateTime(cols[2], cols[3], cols[4], cols[5]);
    if (!dt) {
      droppedNoDate += 1;
      continue;
    }

    const pm25 = parseFiniteNumber(cols[9]);
    const pm10 = parseFiniteNumber(cols[10]);
    if (pm25 === null || pm10 === null || pm25 < 0 || pm10 < 0) {
      droppedMalformed += 1;
      continue;
    }

    const temp = parseOptionalMetric(cols[6]);
    const pres = parseOptionalMetric(cols[7]);
    const hum = parseOptionalMetric(cols[8]);
    const mac = (cols[11] ?? '').trim();

    validRows.push([
      cols[0].trim(),
      cols[1].trim(),
      dt.year,
      dt.month,
      dt.day,
      dt.time,
      String(temp),
      String(pres),
      String(hum),
      String(pm25),
      String(pm10),
      mac,
    ].join(';'));
  }

  const droppedCount = totalDataRows - validRows.length;
  const csv = [CSV_HEADER, ...validRows].join('\n') + '\n';

  return {
    ok: validRows.length >= MIN_MEASUREMENTS,
    csv,
    validCount: validRows.length,
    totalDataRows,
    droppedCount,
    droppedNoGps,
    droppedNoDate,
    droppedMalformed,
  };
}

export function buildValidationErrorMessage(result) {
  if (!result || result.totalDataRows === 0) {
    return 'El archivo no contiene mediciones válidas para subir.';
  }
  if (result.droppedNoDate > 0 && result.droppedNoGps === 0) {
    return `No hay suficientes puntos con fecha/hora válida (${result.validCount}/${MIN_MEASUREMENTS}). Se descartaron ${result.droppedNoDate} filas sin reloj GPS sincronizado.`;
  }
  return `No hay suficientes puntos con GPS y fecha válidos (${result.validCount}/${MIN_MEASUREMENTS}). Se descartaron ${result.droppedCount} filas incompletas.`;
}

export function buildSuccessMessage(result, rideId) {
  const base = rideId
    ? `Ruta #${rideId} subida correctamente (${result.validCount} puntos).`
    : `Archivo subido correctamente (${result.validCount} puntos).`;

  if (result.droppedCount > 0) {
    return `${base}\n(${result.droppedCount} filas sin GPS o fecha válidas descartadas)`;
  }
  return base;
}

export function parseUploadResponse(status, ok, text) {
  const bodyText = typeof text === 'string' ? text : '';
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = null;
  }

  const isInserted =
    ok &&
    (parsed?.message === 'Ride inserted' ||
      bodyText.includes('Ride inserted') ||
      bodyText.includes('El archivo es valido'));

  if (isInserted) {
    return {
      ok: true,
      rideId: parsed?.ride_id ?? null,
    };
  }

  const serverError = parsed?.error || parsed?.message || '';
  return {
    ok: false,
    error: serverError
      ? `Error del servidor (${status}): ${serverError}`
      : `Fallo al subir archivo (HTTP ${status}).`,
  };
}
