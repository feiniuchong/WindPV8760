/*
 * PVYield 数据导入器
 * ----------------------------------------------------------------------------
 * 支持：
 *   - 通用 CSV / TSV / 分号分隔文本（SolarGIS、Meteonorm 等导出文件）
 *   - EnergyPlus Weather (EPW)
 *   - TMY3 CSV
 *
 * 统一输出逐小时记录：
 *   { utcMs, ghiWm2, dniWm2, dhiWm2, tempC, windMs, rhPct }
 * 其中 utcMs 为小时区间中点对应的 UTC 毫秒。
 */
(function (root, factory) {
  const dataImporterApi = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = dataImporterApi;
  }
  if (root) {
    root.DataImporter = dataImporterApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MILLISECONDS_PER_HOUR = 3600000;
  const MILLISECONDS_PER_DAY = 86400000;

  const COLUMN_ALIASES = {
    time: [
      'time', 'datetime', 'timestamp', 'datetimeutc', 'timeutc', 'dateandtime',
      'period', 'interval', '时间', '日期时间', '时间戳', 'date_time', 'time_stamp'
    ],
    date: ['date', '日期'],
    year: ['year', '年'],
    month: ['month', '月'],
    day: ['day', '日'],
    hour: ['hour', '时', '小时'],
    ghi: [
      'ghi', 'globalhorizontalirradiance', 'globalhorizontalirradiation',
      'globalhorizontal', 'globalshortwave', 'globalirradiation', 'globalradiation',
      'shortwave_radiation', 'shortwaveirradiation', 'shortwaveradiation',
      'allsksfcswdwn', 'allskysfcswdwn', 'global',
      '水平面总辐射', '水平辐照', '总辐射', '水平总辐射', 'gh'
    ],
    dni: [
      'dni', 'directnormalirradiance', 'directnormalirradiation', 'directnormal', 'beam',
      '法向直射', '直接辐射', '直射辐射', '法向直接辐射'
    ],
    dhi: [
      'dhi', 'diffusehorizontalirradiance', 'diffusehorizontalirradiation',
      'diffusehorizontal', 'diffuse_radiation', 'allskysfcdiff', 'allskysfcswdiff',
      '散射', '水平散射', '散射辐射'
    ],
    gti: ['gti', 'globaltiltedirradiance', 'poa', 'tiltedirradiance', '斜面辐照', '倾斜面辐照'],
    temp: [
      'temp', 'temperature', 'temperature_2m', 't2m', 'drybulb', 'drybulbtemperature',
      'airtemperature', 'airtemp', '气温', '温度', '干球温度'
    ],
    wind: ['ws', 'windspeed', 'windspeed10m', 'windspeedat10m', 'ws10m', 'ws2m', '风速'],
    wind100: [
      'ws100m', 'windspeed100m', 'windspeedat100m', 'wind100m', 'wind100', 'ws100',
      '100m风速', '100米风速'
    ],
    windDir100: [
      'wd100m', 'winddirection100m', 'winddirectionat100m', 'winddir100m', 'wd100',
      '100m风向', '100米风向'
    ],
    wind50: ['ws50m', 'windspeed50m', 'windspeedat50m', 'wind50m', 'ws50', '50m风速', '50米风速'],
    windDir50: ['wd50m', 'winddirection50m', 'winddir50m', 'wd50', '50m风向', '50米风向'],
    windDir10: ['wd10m', 'winddirection10m', 'winddir10m', 'winddirection', 'wd10', '10m风向', '风向'],
    rh: ['rh', 'relativehumidity', 'rh2m', 'humidity', '相对湿度']
  };

  function normalizeHeaderName(rawHeader) {
    if (rawHeader === null || rawHeader === undefined) {
      return '';
    }
    let headerText = String(rawHeader).replace(/^\uFEFF/, '').trim();
    headerText = headerText.replace(/^#+\s*/, '');
    headerText = headerText.replace(/\([^)]*\)/g, '');
    headerText = headerText.replace(/（[^）]*）/g, '');
    headerText = headerText.replace(/\[[^\]]*\]/g, '');
    headerText = headerText.replace(/\{[^}]*\}/g, '');
    return headerText.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
  }

  function findColumnIndex(normalizedHeaders, targetKey) {
    const aliases = COLUMN_ALIASES[targetKey] || [];
    for (let aliasIndex = 0; aliasIndex < aliases.length; aliasIndex += 1) {
      const alias = aliases[aliasIndex];
      for (let headerIndex = 0; headerIndex < normalizedHeaders.length; headerIndex += 1) {
        const normalizedHeader = normalizedHeaders[headerIndex];
        if (!normalizedHeader) {
          continue;
        }
        if (normalizedHeader === alias) {
          return headerIndex;
        }
        if (alias.length >= 3 && normalizedHeader.indexOf(alias) === 0) {
          return headerIndex;
        }
      }
    }
    return -1;
  }

  function deriveWind100mSpeed(wind10Ms, wind50Ms) {
    if (Number.isFinite(wind50Ms) && wind50Ms > 0) {
      if (Number.isFinite(wind10Ms) && wind10Ms > 0) {
        const shearExponent = Math.min(
          0.6,
          Math.max(0.05, Math.log(wind50Ms / wind10Ms) / Math.log(5))
        );
        return wind50Ms * Math.pow(2, shearExponent);
      }
      return wind50Ms * Math.pow(2, 1 / 7);
    }
    if (Number.isFinite(wind10Ms) && wind10Ms > 0) {
      return wind10Ms * Math.pow(10, 1 / 7);
    }
    return null;
  }

  function parseNumberToken(token, delimiter) {
    if (token === null || token === undefined) {
      return NaN;
    }
    let numberText = String(token).trim().replace(/^"|"$/g, '').trim();
    if (!numberText || numberText === '-' || /^n\/?a$/i.test(numberText) || /^null$/i.test(numberText)) {
      return NaN;
    }
    numberText = numberText.replace(/\s+/g, '');
    const hasComma = numberText.indexOf(',') !== -1;
    const hasDot = numberText.indexOf('.') !== -1;
    if (hasComma && hasDot) {
      if (numberText.lastIndexOf(',') > numberText.lastIndexOf('.')) {
        // 欧洲格式：1.234,56
        numberText = numberText.replace(/\./g, '').replace(',', '.');
      } else {
        numberText = numberText.replace(/,/g, '');
      }
    } else if (hasComma) {
      if (delimiter !== ',') {
        numberText = numberText.replace(',', '.');
      } else {
        numberText = numberText.replace(/,/g, '');
      }
    }
    const parsedValue = Number(numberText);
    return Number.isFinite(parsedValue) ? parsedValue : NaN;
  }

  function countDelimiterOutsideQuotes(line, delimiterCharacter) {
    let count = 0;
    let insideQuotes = false;
    for (let characterIndex = 0; characterIndex < line.length; characterIndex += 1) {
      const character = line[characterIndex];
      if (character === '"') {
        insideQuotes = !insideQuotes;
      } else if (character === delimiterCharacter && !insideQuotes) {
        count += 1;
      }
    }
    return count;
  }

  function detectDelimiter(headerLine) {
    const candidates = [',', ';', '\t', '|'];
    let bestDelimiter = ',';
    let bestCount = 0;
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const candidate = candidates[candidateIndex];
      const count = countDelimiterOutsideQuotes(headerLine, candidate);
      if (count > bestCount) {
        bestCount = count;
        bestDelimiter = candidate;
      }
    }
    return bestDelimiter;
  }

  function splitDelimitedLine(line, delimiter) {
    const cells = [];
    let currentCell = '';
    let insideQuotes = false;
    for (let characterIndex = 0; characterIndex < line.length; characterIndex += 1) {
      const character = line[characterIndex];
      if (character === '"') {
        if (insideQuotes && line[characterIndex + 1] === '"') {
          currentCell += '"';
          characterIndex += 1;
        } else {
          insideQuotes = !insideQuotes;
        }
      } else if (character === delimiter && !insideQuotes) {
        cells.push(currentCell.trim());
        currentCell = '';
      } else {
        currentCell += character;
      }
    }
    cells.push(currentCell.trim());
    return cells;
  }

  function parseUtcOffsetMinutes(offsetToken) {
    if (!offsetToken || offsetToken === 'Z' || offsetToken === 'z') {
      return 0;
    }
    const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offsetToken);
    if (!match) {
      return 0;
    }
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * 60 + Number(match[3]));
  }

  function buildNaiveUtcMs(year, month, day, hour, minute, second, options) {
    const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    if (options.timeBasis === 'utc') {
      return naiveUtcMs;
    }
    // auto / local：无时区信息的时间戳按场址当地标准时处理
    return naiveUtcMs - options.localOffsetHours * MILLISECONDS_PER_HOUR;
  }

  function parseTimestampToken(rawToken, options) {
    if (rawToken === null || rawToken === undefined) {
      return null;
    }
    const token = String(rawToken).trim().replace(/^"|"$/g, '').trim();
    if (!token) {
      return null;
    }

    // ISO 或 YYYY-MM-DD HH:mm[:ss] [Z|±HH:mm]
    let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2})(?::?(\d{2}))?(?::?(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      token
    );
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const hour = Number(match[4] || 0);
      const minute = Number(match[5] || 0);
      const second = Number(match[6] || 0);
      const offsetToken = match[7];
      let utcMs;
      if (offsetToken) {
        utcMs =
          Date.UTC(year, month - 1, day, hour, minute, second) -
          parseUtcOffsetMinutes(offsetToken) * 60000;
      } else {
        utcMs = buildNaiveUtcMs(year, month, day, hour, minute, second, options);
      }
      return { utcMs: utcMs, explicitOffset: Boolean(offsetToken) };
    }

    // 紧凑格式 YYYYMMDDHH[MM]
    match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(token);
    if (match) {
      const utcMs = buildNaiveUtcMs(
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        Number(match[5] || 0),
        0,
        options
      );
      return { utcMs: utcMs, explicitOffset: false };
    }

    // 日-月-年（欧洲常见格式），如 01.01.2025 00:00 或 01/01/2025 00:00
    match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[T\s]+(\d{1,2})(?::?(\d{2}))?(?::?(\d{2}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      token
    );
    if (match) {
      const firstNumber = Number(match[1]);
      const secondNumber = Number(match[2]);
      let day = firstNumber;
      let month = secondNumber;
      if (firstNumber <= 12 && secondNumber > 12) {
        month = firstNumber;
        day = secondNumber;
      }
      const year = Number(match[3]);
      const hour = Number(match[4] || 0);
      const minute = Number(match[5] || 0);
      const second = Number(match[6] || 0);
      const offsetToken = match[7];
      let utcMs;
      if (offsetToken) {
        utcMs =
          Date.UTC(year, month - 1, day, hour, minute, second) -
          parseUtcOffsetMinutes(offsetToken) * 60000;
      } else {
        utcMs = buildNaiveUtcMs(year, month, day, hour, minute, second, options);
      }
      return { utcMs: utcMs, explicitOffset: Boolean(offsetToken) };
    }

    return null;
  }

  function parseGenericCsv(text, options) {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    let headerLineIndex = -1;
    let headerCells = null;
    let normalizedHeaders = null;
    let delimiter = ',';

    const searchLimit = Math.min(lines.length, 100);
    for (let lineIndex = 0; lineIndex < searchLimit; lineIndex += 1) {
      const rawLine = lines[lineIndex];
      if (!rawLine || !rawLine.trim()) {
        continue;
      }
      const candidateLine = rawLine.replace(/^#+\s*/, '');
      const candidateDelimiter = detectDelimiter(candidateLine);
      if (candidateDelimiter === ',' && countDelimiterOutsideQuotes(candidateLine, ',') === 0) {
        continue;
      }
      const candidateCells = splitDelimitedLine(candidateLine, candidateDelimiter);
      const candidateNormalized = candidateCells.map(normalizeHeaderName);
      const hasGhi = findColumnIndex(candidateNormalized, 'ghi') !== -1;
      const hasSingleTime = findColumnIndex(candidateNormalized, 'time') !== -1;
      const hasDateParts =
        findColumnIndex(candidateNormalized, 'year') !== -1 &&
        findColumnIndex(candidateNormalized, 'month') !== -1 &&
        findColumnIndex(candidateNormalized, 'day') !== -1;
      const hasDateAndTime =
        findColumnIndex(candidateNormalized, 'date') !== -1 &&
        (findColumnIndex(candidateNormalized, 'time') !== -1 ||
          findColumnIndex(candidateNormalized, 'hour') !== -1);
      if (hasGhi && (hasSingleTime || hasDateParts || hasDateAndTime)) {
        headerLineIndex = lineIndex;
        headerCells = candidateCells;
        normalizedHeaders = candidateNormalized;
        delimiter = candidateDelimiter;
        break;
      }
    }

    if (headerLineIndex === -1) {
      throw new Error(
        '未识别到表头。CSV 至少需要包含时间列与 GHI 列（例如 time,GHI,DNI,DHI,TEMP,WS）。'
      );
    }

    const singleTimeIndex = findColumnIndex(normalizedHeaders, 'time');
    const dateIndex = findColumnIndex(normalizedHeaders, 'date');
    const yearIndex = findColumnIndex(normalizedHeaders, 'year');
    const monthIndex = findColumnIndex(normalizedHeaders, 'month');
    const dayIndex = findColumnIndex(normalizedHeaders, 'day');
    const hourIndex = findColumnIndex(normalizedHeaders, 'hour');
    const ghiIndex = findColumnIndex(normalizedHeaders, 'ghi');
    const dniIndex = findColumnIndex(normalizedHeaders, 'dni');
    const dhiIndex = findColumnIndex(normalizedHeaders, 'dhi');
    const gtiIndex = findColumnIndex(normalizedHeaders, 'gti');
    const tempIndex = findColumnIndex(normalizedHeaders, 'temp');
    const wind100Index = findColumnIndex(normalizedHeaders, 'wind100');
    const windDir100Index = findColumnIndex(normalizedHeaders, 'windDir100');
    const windIndex = findColumnIndex(normalizedHeaders, 'wind');
    const wind50Index = findColumnIndex(normalizedHeaders, 'wind50');
    const windDir50Index = findColumnIndex(normalizedHeaders, 'windDir50');
    const windDir10Index = findColumnIndex(normalizedHeaders, 'windDir10');
    const rhIndex = findColumnIndex(normalizedHeaders, 'rh');

    const hasYearMonthDay = yearIndex !== -1 && monthIndex !== -1 && dayIndex !== -1;
    const hasDateAndTimeOnly = singleTimeIndex === -1 && dateIndex !== -1 && hourIndex !== -1;
    const hasDatePlusTime = singleTimeIndex === -1 && dateIndex !== -1 && hourIndex === -1;

    if (singleTimeIndex === -1 && !hasYearMonthDay && !hasDateAndTimeOnly && !hasDatePlusTime) {
      throw new Error('未识别到时间列（支持 time/datetime/timestamp，或 year+month+day+hour）。');
    }

    // 同时存在 date 与 time 两列时，判断 time 列是否只是“时:分”，避免把它当作完整日期时间
    let useSeparateDateAndTime = false;
    if (dateIndex !== -1 && singleTimeIndex !== -1) {
      for (let lineIndex = headerLineIndex + 1; lineIndex < lines.length; lineIndex += 1) {
        const sampleLine = lines[lineIndex].trim();
        if (!sampleLine || sampleLine.charAt(0) === '#' || sampleLine.indexOf('//') === 0) {
          continue;
        }
        const sampleCells = splitDelimitedLine(sampleLine, delimiter);
        const timeSample = String(sampleCells[singleTimeIndex] || '').trim();
        if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(timeSample)) {
          useSeparateDateAndTime = true;
        }
        break;
      }
    }

    const warnings = [];
    if (gtiIndex !== -1) {
      warnings.push('已忽略文件中的 GTI 列：斜面辐照将按您设置的倾角与方位角重新计算。');
    }
    if (dniIndex === -1 || dhiIndex === -1) {
      warnings.push(
        '文件未同时提供 DNI 与 DHI：仅缺一项时按 GHI 闭合推算，两项都缺失时由 Erbs 模型按 GHI 分解。'
      );
    }
    if (tempIndex === -1) {
      warnings.push('文件未提供气温列：组件温度计算将按 15°C 恒定气温处理。');
    }
    if (windIndex === -1) {
      warnings.push('文件未提供 10 米风速列：组件温度计算将按 1 m/s 恒定风速处理。');
    }
    if (wind100Index === -1) {
      if (wind50Index !== -1 && windIndex !== -1) {
        warnings.push('文件未提供 100 米风速：已按 10 米与 50 米风速用幂律外推至 100 米。');
      } else if (wind50Index !== -1) {
        warnings.push('文件未提供 100 米风速：已按 50 米风速以 1/7 幂律外推至 100 米。');
      } else if (windIndex !== -1) {
        warnings.push('文件未提供 100 米风速：已按 10 米风速以 1/7 幂律外推至 100 米。');
      } else {
        warnings.push('文件未提供任何风速数据：风资源分析与风资源导出列不可用。');
      }
    }
    if (windDir100Index === -1 && windDir50Index === -1 && windDir10Index === -1) {
      warnings.push('文件未提供风向数据：风玫瑰图与主导风向将不可用。');
    }

    const rawRecords = [];
    let skippedRowCount = 0;
    let firstExplicitOffsetSeen = false;
    let naiveTimestampSeen = false;

    for (let lineIndex = headerLineIndex + 1; lineIndex < lines.length; lineIndex += 1) {
      const rawLine = lines[lineIndex];
      if (!rawLine || !rawLine.trim()) {
        continue;
      }
      const trimmedLine = rawLine.trim();
      if (trimmedLine.charAt(0) === '#' || trimmedLine.indexOf('//') === 0) {
        continue;
      }
      const cells = splitDelimitedLine(rawLine, delimiter);
      if (cells.length < 2) {
        continue;
      }

      let parsedTime = null;
      if (useSeparateDateAndTime) {
        const dateText = String(cells[dateIndex] || '').trim();
        const timeText = String(cells[singleTimeIndex] || '').trim();
        if (dateText && timeText) {
          parsedTime = parseTimestampToken(dateText + ' ' + timeText, options);
        }
      } else if (singleTimeIndex !== -1) {
        parsedTime = parseTimestampToken(cells[singleTimeIndex], options);
      } else if (hasYearMonthDay) {
        const yearValue = parseNumberToken(cells[yearIndex], delimiter);
        const monthValue = parseNumberToken(cells[monthIndex], delimiter);
        const dayValue = parseNumberToken(cells[dayIndex], delimiter);
        const hourValue =
          hourIndex !== -1 ? parseNumberToken(cells[hourIndex], delimiter) : 0;
        if (
          Number.isFinite(yearValue) &&
          Number.isFinite(monthValue) &&
          Number.isFinite(dayValue) &&
          Number.isFinite(hourValue)
        ) {
          const utcMs = buildNaiveUtcMs(
            Math.round(yearValue),
            Math.round(monthValue),
            Math.round(dayValue),
            Math.round(hourValue),
            0,
            0,
            options
          );
          parsedTime = { utcMs: utcMs, explicitOffset: false };
        }
      } else if (hasDateAndTimeOnly) {
        const dateText = String(cells[dateIndex] || '').trim();
        const hourValue = parseNumberToken(cells[hourIndex], delimiter);
        if (dateText && Number.isFinite(hourValue)) {
          const hourText = String(Math.round(hourValue)).padStart(2, '0') + ':00:00';
          parsedTime = parseTimestampToken(dateText + ' ' + hourText, options);
        }
      } else if (hasDatePlusTime) {
        const dateText = String(cells[dateIndex] || '').trim();
        const timeText = String(cells[singleTimeIndex] || '').trim();
        if (dateText && timeText) {
          parsedTime = parseTimestampToken(dateText + ' ' + timeText, options);
        }
      }

      if (!parsedTime) {
        skippedRowCount += 1;
        continue;
      }
      if (parsedTime.explicitOffset) {
        firstExplicitOffsetSeen = true;
      } else {
        naiveTimestampSeen = true;
      }

      const ghiRaw = parseNumberToken(cells[ghiIndex], delimiter);
      if (!Number.isFinite(ghiRaw)) {
        skippedRowCount += 1;
        continue;
      }
      const dniRaw = dniIndex !== -1 ? parseNumberToken(cells[dniIndex], delimiter) : NaN;
      const dhiRaw = dhiIndex !== -1 ? parseNumberToken(cells[dhiIndex], delimiter) : NaN;
      const tempRaw = tempIndex !== -1 ? parseNumberToken(cells[tempIndex], delimiter) : NaN;
      const windRaw = windIndex !== -1 ? parseNumberToken(cells[windIndex], delimiter) : NaN;
      const wind100Raw = wind100Index !== -1 ? parseNumberToken(cells[wind100Index], delimiter) : NaN;
      const windDir100Raw = windDir100Index !== -1 ? parseNumberToken(cells[windDir100Index], delimiter) : NaN;
      const wind50Raw = wind50Index !== -1 ? parseNumberToken(cells[wind50Index], delimiter) : NaN;
      const windDir50Raw = windDir50Index !== -1 ? parseNumberToken(cells[windDir50Index], delimiter) : NaN;
      const windDir10Raw = windDir10Index !== -1 ? parseNumberToken(cells[windDir10Index], delimiter) : NaN;
      const rhRaw = rhIndex !== -1 ? parseNumberToken(cells[rhIndex], delimiter) : NaN;

      const timestampMeaning = options.timestampMeaning === 'end' ? 'end' : 'start';
      const midpointUtcMs =
        parsedTime.utcMs + (timestampMeaning === 'end' ? -0.5 : 0.5) * MILLISECONDS_PER_HOUR;

      rawRecords.push({
        utcMs: midpointUtcMs,
        ghiRaw: ghiRaw,
        dniRaw: Number.isFinite(dniRaw) ? dniRaw : null,
        dhiRaw: Number.isFinite(dhiRaw) ? dhiRaw : null,
        tempC: Number.isFinite(tempRaw) ? tempRaw : null,
        windMs: Number.isFinite(windRaw) ? Math.max(0, windRaw) : null,
        wind100Ms: Number.isFinite(wind100Raw) ? Math.max(0, wind100Raw) : null,
        windDir100Deg: Number.isFinite(windDir100Raw) ? windDir100Raw : null,
        wind50Ms: Number.isFinite(wind50Raw) ? Math.max(0, wind50Raw) : null,
        windDir50Deg: Number.isFinite(windDir50Raw) ? windDir50Raw : null,
        windDir10Deg: Number.isFinite(windDir10Raw) ? windDir10Raw : null,
        rhPct: Number.isFinite(rhRaw) ? rhRaw : null
      });
    }

    if (rawRecords.length === 0) {
      throw new Error('文件中没有可用的逐时记录，请检查时间格式与 GHI 列。');
    }

    const ghiHeaderRaw = String(headerCells[ghiIndex] || '');
    const radiationUnitFactor = detectRadiationUnitFactor(
      options.radiationUnit,
      rawRecords,
      ghiHeaderRaw
    );

    const records = rawRecords.map(function (rawRecord) {
      const wind100Ms =
        rawRecord.wind100Ms !== null
          ? rawRecord.wind100Ms
          : deriveWind100mSpeed(rawRecord.windMs, rawRecord.wind50Ms);
      const windDir100Deg =
        rawRecord.windDir100Deg !== null
          ? rawRecord.windDir100Deg
          : rawRecord.windDir50Deg !== null
            ? rawRecord.windDir50Deg
            : rawRecord.windDir10Deg;
      return {
        utcMs: rawRecord.utcMs,
        ghiWm2: rawRecord.ghiRaw * radiationUnitFactor,
        dniWm2: rawRecord.dniRaw === null ? null : rawRecord.dniRaw * radiationUnitFactor,
        dhiWm2: rawRecord.dhiRaw === null ? null : rawRecord.dhiRaw * radiationUnitFactor,
        tempC: rawRecord.tempC,
        windMs: rawRecord.windMs,
        wind100Ms: wind100Ms,
        windDir100Deg: windDir100Deg,
        rhPct: rawRecord.rhPct
      };
    });

    const timestampNotes = [];
    if (firstExplicitOffsetSeen && !naiveTimestampSeen) {
      timestampNotes.push('时间戳含明确时区偏移，已按其转换为 UTC。');
    } else if (naiveTimestampSeen && !firstExplicitOffsetSeen) {
      timestampNotes.push(
        options.timeBasis === 'utc'
          ? '无时区时间戳按 UTC 处理。'
          : '无时区时间戳按场址当地标准时（UTC' +
            formatOffsetLabel(options.localOffsetHours) +
            '）处理。'
      );
    } else if (naiveTimestampSeen && firstExplicitOffsetSeen) {
      timestampNotes.push('文件混用带时区与不带时区的时间戳，无时区部分按场址当地标准时处理。');
    }

    return {
      format: 'CSV',
      records: records,
      columns: headerCells,
      columnMap: {
        time: singleTimeIndex !== -1 ? headerCells[singleTimeIndex] : null,
        ghi: headerCells[ghiIndex],
        dni: dniIndex !== -1 ? headerCells[dniIndex] : null,
        dhi: dhiIndex !== -1 ? headerCells[dhiIndex] : null,
        temp: tempIndex !== -1 ? headerCells[tempIndex] : null,
        wind: windIndex !== -1 ? headerCells[windIndex] : null,
        wind100: wind100Index !== -1 ? headerCells[wind100Index] : null,
        windDir100: windDir100Index !== -1 ? headerCells[windDir100Index] : null,
        rh: rhIndex !== -1 ? headerCells[rhIndex] : null
      },
      radiationUnitFactor: radiationUnitFactor,
      skippedRowCount: skippedRowCount,
      warnings: warnings.concat(timestampNotes)
    };
  }

  function detectRadiationUnitFactor(radiationUnitOption, rawRecords, ghiHeaderRaw) {
    if (radiationUnitOption === 'kwhm2') {
      return 1000;
    }
    if (radiationUnitOption === 'wm2') {
      return 1;
    }
    const headerText = String(ghiHeaderRaw || '').toLowerCase();
    if (headerText.indexOf('kwh') !== -1) {
      return 1000;
    }
    let maximumRadiationValue = 0;
    for (let recordIndex = 0; recordIndex < rawRecords.length; recordIndex += 1) {
      const record = rawRecords[recordIndex];
      maximumRadiationValue = Math.max(
        maximumRadiationValue,
        Math.abs(record.ghiRaw),
        record.dniRaw === null ? 0 : Math.abs(record.dniRaw),
        record.dhiRaw === null ? 0 : Math.abs(record.dhiRaw)
      );
    }
    // 逐小时 kWh/m² 的峰值通常不超过 1.2；W/m² 的峰值通常在数百以上
    if (maximumRadiationValue > 0 && maximumRadiationValue <= 2.5) {
      return 1000;
    }
    return 1;
  }

  function parseEpw(text, options) {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const records = [];
    let skippedRowCount = 0;

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const rawLine = lines[lineIndex].trim();
      if (!rawLine) {
        continue;
      }
      const cells = rawLine.split(',');
      if (cells.length < 22) {
        continue;
      }
      const year = Number(cells[0]);
      const month = Number(cells[1]);
      const day = Number(cells[2]);
      const hour = Number(cells[3]);
      if (
        !Number.isFinite(year) ||
        !Number.isFinite(month) ||
        !Number.isFinite(day) ||
        !Number.isFinite(hour) ||
        year < 1900 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour < 1 ||
        hour > 24
      ) {
        continue;
      }
      const ghi = Number(cells[13]);
      if (!Number.isFinite(ghi)) {
        skippedRowCount += 1;
        continue;
      }
      const temp = Number(cells[6]);
      const rh = Number(cells[8]);
      const dni = Number(cells[14]);
      const dhi = Number(cells[15]);
      const wind = Number(cells[21]);
      const windDirection = Number(cells[20]);
      // EPW 小时 1–24 表示小时结束时刻；区间中点为 hour-1 的 :30
      const localMidpointUtcMs =
        Date.UTC(year, month - 1, day, hour - 1, 30, 0) -
        options.localOffsetHours * MILLISECONDS_PER_HOUR;
      records.push({
        utcMs: localMidpointUtcMs,
        ghiWm2: ghi,
        dniWm2: Number.isFinite(dni) ? dni : null,
        dhiWm2: Number.isFinite(dhi) ? dhi : null,
        tempC: Number.isFinite(temp) ? temp : null,
        windMs: Number.isFinite(wind) ? Math.max(0, wind) : null,
        wind100Ms: deriveWind100mSpeed(wind, null),
        windDir100Deg: Number.isFinite(windDirection) ? windDirection : null,
        rhPct: Number.isFinite(rh) ? rh : null
      });
    }

    if (records.length === 0) {
      throw new Error('EPW 文件中未解析到逐时记录，请确认文件为标准 EPW 格式。');
    }

    return {
      format: 'EPW',
      records: records,
      columns: [
        'Year', 'Month', 'Day', 'Hour', 'Minute', 'Data Source Flags', 'Dry Bulb',
        'Dew Point', 'RH', 'Pressure', 'Extraterrestrial Horizontal', 'Extraterrestrial Direct Normal',
        'Horizontal Infrared', 'GHI', 'DNI', 'DHI', 'Global Illuminance', 'Direct Illuminance',
        'Diffuse Illuminance', 'Zenith Luminance', 'Wind Direction', 'Wind Speed'
      ],
      columnMap: {
        time: 'Year/Month/Day/Hour (EPW)',
        ghi: 'GHI (col 14)',
        dni: 'DNI (col 15)',
        dhi: 'DHI (col 16)',
        temp: 'Dry Bulb (col 7)',
        wind: 'Wind Speed (col 22)',
        wind100: '100m wind derived from 10m',
        windDir100: 'Wind Direction (col 21)',
        rh: 'RH (col 9)'
      },
      radiationUnitFactor: 1,
      skippedRowCount: skippedRowCount,
      warnings: [
        'EPW 时间按场址当地标准时（无夏令时）解析，小时 1–24 按小时结束时刻处理。',
        'EPW 仅提供 10 米风速与风向：100 米风速按 1/7 幂律外推，100 米风向采用 10 米风向。'
      ]
    };
  }

  function parseTmy3(text, options) {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    let dataStartLineIndex = -1;
    for (let lineIndex = 0; lineIndex < Math.min(lines.length, 20); lineIndex += 1) {
      const normalizedHeaders = splitDelimitedLine(lines[lineIndex], ',').map(normalizeHeaderName);
      if (
        normalizedHeaders.indexOf('etz') !== -1 &&
        normalizedHeaders.indexOf('year') !== -1 &&
        normalizedHeaders.indexOf('ghi') !== -1
      ) {
        dataStartLineIndex = lineIndex + 1;
        break;
      }
    }
    if (dataStartLineIndex === -1) {
      // 无表头的 TMY3：查找第一行 60 列以上且前几列为数字的记录
      for (let lineIndex = 0; lineIndex < Math.min(lines.length, 40); lineIndex += 1) {
        const cells = splitDelimitedLine(lines[lineIndex], ',');
        if (cells.length >= 60 && Number.isFinite(Number(cells[1])) && Number(cells[2]) >= 1) {
          dataStartLineIndex = lineIndex;
          break;
        }
      }
    }
    if (dataStartLineIndex === -1) {
      throw new Error('未识别到 TMY3 数据表头或数据行。');
    }

    const records = [];
    let skippedRowCount = 0;
    for (let lineIndex = dataStartLineIndex; lineIndex < lines.length; lineIndex += 1) {
      const rawLine = lines[lineIndex].trim();
      if (!rawLine) {
        continue;
      }
      const cells = splitDelimitedLine(rawLine, ',');
      if (cells.length < 23) {
        continue;
      }
      const year = Number(cells[1]);
      const month = Number(cells[2]);
      const day = Number(cells[3]);
      const hour = Number(cells[4]);
      if (
        !Number.isFinite(year) ||
        !Number.isFinite(month) ||
        !Number.isFinite(day) ||
        !Number.isFinite(hour) ||
        year < 1900 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour < 1 ||
        hour > 24
      ) {
        continue;
      }
      const ghi = Number(cells[14]);
      if (!Number.isFinite(ghi)) {
        skippedRowCount += 1;
        continue;
      }
      const temp = Number(cells[7]);
      const rh = Number(cells[9]);
      const dni = Number(cells[15]);
      const dhi = Number(cells[16]);
      const wind = Number(cells[22]);
      const windDirection = Number(cells[21]);
      const localMidpointUtcMs =
        Date.UTC(year, month - 1, day, hour - 1, 30, 0) -
        options.localOffsetHours * MILLISECONDS_PER_HOUR;
      records.push({
        utcMs: localMidpointUtcMs,
        ghiWm2: ghi,
        dniWm2: Number.isFinite(dni) ? dni : null,
        dhiWm2: Number.isFinite(dhi) ? dhi : null,
        tempC: Number.isFinite(temp) ? temp : null,
        windMs: Number.isFinite(wind) ? Math.max(0, wind) : null,
        wind100Ms: deriveWind100mSpeed(wind, null),
        windDir100Deg: Number.isFinite(windDirection) ? windDirection : null,
        rhPct: Number.isFinite(rh) ? rh : null
      });
    }

    if (records.length === 0) {
      throw new Error('TMY3 文件中未解析到逐时记录。');
    }

    return {
      format: 'TMY3',
      records: records,
      columns: ['TMY3 standard 68-column format'],
      columnMap: {
        time: 'Year/Month/Day/Hour (TMY3)',
        ghi: 'GHI (col 15)',
        dni: 'DNI (col 16)',
        dhi: 'DHI (col 17)',
        temp: 'Dry Bulb (col 8)',
        wind: 'Wind Speed (col 23)',
        wind100: '100m wind derived from 10m',
        windDir100: 'Wind Direction (col 22)',
        rh: 'RH (col 10)'
      },
      radiationUnitFactor: 1,
      skippedRowCount: skippedRowCount,
      warnings: [
        'TMY3 时间按场址当地标准时解析，小时 1–24 按小时结束时刻处理。',
        'TMY3 仅提供 10 米风速与风向：100 米风速按 1/7 幂律外推，100 米风向采用 10 米风向。'
      ]
    };
  }

  function formatDateKeyFromUtcMs(utcMs, offsetHours) {
    const shiftedDate = new Date(utcMs + offsetHours * MILLISECONDS_PER_HOUR);
    const year = shiftedDate.getUTCFullYear();
    const month = String(shiftedDate.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shiftedDate.getUTCDate()).padStart(2, '0');
    return year + '-' + month + '-' + day;
  }

  function formatOffsetLabel(offsetHours) {
    const sign = offsetHours >= 0 ? '+' : '-';
    const absoluteHours = Math.abs(offsetHours);
    const wholeHours = Math.floor(absoluteHours);
    const minutes = Math.round((absoluteHours - wholeHours) * 60);
    return sign + String(wholeHours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  }

  function fillCircularSeriesNearest(records, fieldName) {
    let missingCount = 0;
    let validCount = 0;
    for (let index = 0; index < records.length; index += 1) {
      const value = records[index][fieldName];
      if (value === null || value === undefined || !Number.isFinite(value)) {
        missingCount += 1;
      } else {
        validCount += 1;
      }
    }
    if (missingCount === 0) {
      return { filledCount: 0, allMissing: false };
    }
    if (validCount === 0) {
      return { filledCount: 0, allMissing: true };
    }
    let previousValidValue = null;
    for (let index = 0; index < records.length; index += 1) {
      const value = records[index][fieldName];
      if (Number.isFinite(value)) {
        previousValidValue = value;
      } else if (previousValidValue !== null) {
        records[index][fieldName] = previousValidValue;
      }
    }
    let nextValidValue = null;
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const value = records[index][fieldName];
      if (Number.isFinite(value)) {
        nextValidValue = value;
      } else if (nextValidValue !== null) {
        records[index][fieldName] = nextValidValue;
      }
    }
    return { filledCount: missingCount, allMissing: false };
  }

  function fillMissingSeries(records, fieldName, options) {
    const series = records.map(function (record) {
      return record[fieldName];
    });
    let missingCount = 0;
    let validCount = 0;
    for (let index = 0; index < series.length; index += 1) {
      if (series[index] === null || series[index] === undefined || !Number.isFinite(series[index])) {
        missingCount += 1;
      } else {
        validCount += 1;
      }
    }
    if (missingCount === 0) {
      return { filledCount: 0, missingCount: 0, allMissing: false };
    }
    if (validCount === 0) {
      return { filledCount: 0, missingCount: missingCount, allMissing: true };
    }

    const filledSeries = series.slice();
    let firstValidIndex = -1;
    for (let index = 0; index < filledSeries.length; index += 1) {
      if (Number.isFinite(filledSeries[index])) {
        firstValidIndex = index;
        break;
      }
    }
    // 前导缺失：用第一个有效值
    for (let index = 0; index < firstValidIndex; index += 1) {
      filledSeries[index] = filledSeries[firstValidIndex];
    }
    // 中间缺失：线性插值
    let previousValidIndex = firstValidIndex;
    for (let index = firstValidIndex + 1; index < filledSeries.length; index += 1) {
      if (Number.isFinite(filledSeries[index])) {
        if (index - previousValidIndex > 1) {
          const startValue = filledSeries[previousValidIndex];
          const endValue = filledSeries[index];
          const gapLength = index - previousValidIndex;
          for (let gapOffset = 1; gapOffset < gapLength; gapOffset += 1) {
            filledSeries[previousValidIndex + gapOffset] =
              startValue + ((endValue - startValue) * gapOffset) / gapLength;
          }
        }
        previousValidIndex = index;
      }
    }
    // 尾部缺失：用最后一个有效值
    for (let index = previousValidIndex + 1; index < filledSeries.length; index += 1) {
      filledSeries[index] = filledSeries[previousValidIndex];
    }

    for (let index = 0; index < records.length; index += 1) {
      records[index][fieldName] = filledSeries[index];
    }
    return { filledCount: missingCount, missingCount: missingCount, allMissing: false };
  }

  function computePeriodYears(startDateKey, endDateKey, periodDays) {
    const startParts = startDateKey.split('-').map(Number);
    const endParts = endDateKey.split('-').map(Number);
    const isFullCalendarYears =
      startParts[1] === 1 &&
      startParts[2] === 1 &&
      endParts[1] === 12 &&
      endParts[2] === 31 &&
      startParts[0] <= endParts[0];
    if (isFullCalendarYears) {
      return endParts[0] - startParts[0] + 1;
    }
    return periodDays / 365.25;
  }

  function finalizeImportedRecords(parsedResult, options) {
    const records = parsedResult.records
      .filter(function (record) {
        return record && Number.isFinite(record.utcMs) && Number.isFinite(record.ghiWm2);
      })
      .slice()
      .sort(function (firstRecord, secondRecord) {
        return firstRecord.utcMs - secondRecord.utcMs;
      });

    const deduplicatedRecords = [];
    let duplicateCount = 0;
    for (let recordIndex = 0; recordIndex < records.length; recordIndex += 1) {
      const currentRecord = records[recordIndex];
      const previousRecord = deduplicatedRecords[deduplicatedRecords.length - 1];
      if (previousRecord && previousRecord.utcMs === currentRecord.utcMs) {
        duplicateCount += 1;
        deduplicatedRecords[deduplicatedRecords.length - 1] = currentRecord;
      } else {
        deduplicatedRecords.push(currentRecord);
      }
    }

    if (deduplicatedRecords.length === 0) {
      throw new Error('没有可用的逐时记录。');
    }

    const localOffsetHours = options.localOffsetHours;
    const dateKeyCounts = new Map();
    let startDateKey = null;
    let endDateKey = null;
    for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
      const localDateKey = formatDateKeyFromUtcMs(
        deduplicatedRecords[recordIndex].utcMs,
        localOffsetHours
      );
      dateKeyCounts.set(localDateKey, (dateKeyCounts.get(localDateKey) || 0) + 1);
      if (!startDateKey || localDateKey < startDateKey) {
        startDateKey = localDateKey;
      }
      if (!endDateKey || localDateKey > endDateKey) {
        endDateKey = localDateKey;
      }
    }

    const countsPerDay = Array.from(dateKeyCounts.values()).sort(function (firstCount, secondCount) {
      return firstCount - secondCount;
    });
    const medianRowsPerDay = countsPerDay[Math.floor(countsPerDay.length / 2)];
    if (medianRowsPerDay > 30) {
      throw new Error(
        '检测到每日约 ' +
          medianRowsPerDay +
          ' 条记录，当前模型需要逐小时数据（每日 24 条）。请先聚合为逐小时值。'
      );
    }
    if (medianRowsPerDay < 20) {
      throw new Error(
        '检测到每日约 ' +
          medianRowsPerDay +
          ' 条记录，数据不是逐小时分辨率（每日应约 24 条）。'
      );
    }

    const startDateParts = startDateKey.split('-').map(Number);
    const endDateParts = endDateKey.split('-').map(Number);
    const periodDays =
      Math.round(
        (Date.UTC(endDateParts[0], endDateParts[1] - 1, endDateParts[2]) -
          Date.UTC(startDateParts[0], startDateParts[1] - 1, startDateParts[2])) /
          MILLISECONDS_PER_DAY
      ) + 1;
    const expectedHours = periodDays * 24;
    const completeness = Math.min(1, deduplicatedRecords.length / expectedHours);
    const periodYears = computePeriodYears(startDateKey, endDateKey, periodDays);

    if (completeness < 0.5) {
      throw new Error(
        '数据完整率仅 ' +
          Math.round(completeness * 100) +
          '%（应有 ' +
          expectedHours +
          ' 小时，实际 ' +
          deduplicatedRecords.length +
          ' 小时），无法可靠计算。'
      );
    }

    const warnings = (parsedResult.warnings || []).slice();
    if (duplicateCount > 0) {
      warnings.push('发现 ' + duplicateCount + ' 条重复时间戳记录，已保留最后一条。');
    }
    if (completeness < 0.9) {
      warnings.push(
        '数据完整率为 ' +
          (completeness * 100).toFixed(1) +
          '%，缺失时段可能影响年化结果。'
      );
    }
    if (periodDays < 330) {
      warnings.push(
        '导入时段为 ' +
          periodDays +
          ' 天（不足一年），发电量指标已按年化展示，季节代表性有限。'
      );
    }

    const filledCounts = {};
    const ghiFill = fillMissingSeries(deduplicatedRecords, 'ghiWm2');
    if (ghiFill.allMissing) {
      throw new Error('GHI 列没有有效数值。');
    }
    filledCounts.ghiWm2 = ghiFill.filledCount;

    const dniFill = fillMissingSeries(deduplicatedRecords, 'dniWm2');
    filledCounts.dniWm2 = dniFill.filledCount;
    const dhiFill = fillMissingSeries(deduplicatedRecords, 'dhiWm2');
    filledCounts.dhiWm2 = dhiFill.filledCount;
    if (dniFill.allMissing && dhiFill.allMissing) {
      // 仅当两者都缺失时改用 Erbs 分解；只缺一个时保留另一个，由模型闭合推算
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].dniWm2 = null;
        deduplicatedRecords[recordIndex].dhiWm2 = null;
      }
    }

    const tempFill = fillMissingSeries(deduplicatedRecords, 'tempC');
    if (tempFill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].tempC = 15;
      }
      filledCounts.tempC = deduplicatedRecords.length;
    } else {
      filledCounts.tempC = tempFill.filledCount;
    }

    const windFill = fillMissingSeries(deduplicatedRecords, 'windMs');
    if (windFill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].windMs = 1;
      }
      filledCounts.windMs = deduplicatedRecords.length;
    } else {
      filledCounts.windMs = windFill.filledCount;
    }

    const wind100Fill = fillMissingSeries(deduplicatedRecords, 'wind100Ms');
    let hasWind100 = !wind100Fill.allMissing;
    if (hasWind100) {
      filledCounts.wind100Ms = wind100Fill.filledCount;
    } else {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].wind100Ms = null;
      }
      filledCounts.wind100Ms = 0;
      warnings.push('文件未提供可用的风速数据：风资源分析与风资源导出列不可用。');
    }

    const windDir100Fill = fillCircularSeriesNearest(deduplicatedRecords, 'windDir100Deg');
    let hasWindDirection = !windDir100Fill.allMissing;
    if (hasWindDirection) {
      filledCounts.windDir100Deg = windDir100Fill.filledCount;
    } else {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].windDir100Deg = null;
      }
      filledCounts.windDir100Deg = 0;
    }

    const rhFill = fillMissingSeries(deduplicatedRecords, 'rhPct');
    filledCounts.rhPct = rhFill.filledCount;

    if (filledCounts.ghiWm2 > 0) {
      warnings.push('已对 ' + filledCounts.ghiWm2 + ' 个缺失的 GHI 小时值做线性插值。');
    }
    if (filledCounts.wind100Ms > 0) {
      warnings.push('已对 ' + filledCounts.wind100Ms + ' 个缺失的 100 米风速小时值做线性插值。');
    }

    return {
      records: deduplicatedRecords,
      meta: {
        format: parsedResult.format,
        fileName: options.fileName || '未命名文件',
        columns: parsedResult.columns || [],
        columnMap: parsedResult.columnMap || {},
        radiationUnitFactor: parsedResult.radiationUnitFactor || 1,
        skippedRowCount: (parsedResult.skippedRowCount || 0) + 0,
        duplicateCount: duplicateCount,
        rowCount: deduplicatedRecords.length,
        startDate: startDateKey,
        endDate: endDateKey,
        periodDays: periodDays,
        periodYears: periodYears,
        expectedHours: expectedHours,
        completeness: completeness,
        medianRowsPerDay: medianRowsPerDay,
        filledCounts: filledCounts,
        hasWind100: hasWind100,
        hasWindDirection: hasWindDirection,
        warnings: warnings,
        isDemoSample: Boolean(options.isDemoSample),
        sampleDescription: options.sampleDescription || ''
      }
    };
  }

  function parseFileContent(fileName, text, options) {
    if (!text || !String(text).trim()) {
      throw new Error('文件内容为空。');
    }
    const normalizedOptions = {
      localOffsetHours: options && Number.isFinite(options.localOffsetHours) ? options.localOffsetHours : 0,
      timestampMeaning: options && options.timestampMeaning === 'end' ? 'end' : 'start',
      timeBasis: options && options.timeBasis === 'utc' ? 'utc' : 'auto',
      radiationUnit: options && options.radiationUnit ? options.radiationUnit : 'auto',
      fileName: fileName,
      isDemoSample: options && options.isDemoSample,
      sampleDescription: options && options.sampleDescription
    };

    const normalizedText = String(text).replace(/^\uFEFF/, '');
    const firstLines = normalizedText.replace(/\r\n?/g, '\n').split('\n').slice(0, 40);
    const firstContentLine = firstLines.find(function (line) {
      return line.trim().length > 0;
    }) || '';
    const upperFirstContentLine = firstContentLine.toUpperCase();
    const headerLooksLikeEpw =
      upperFirstContentLine.indexOf('LOCATION,') === 0 ||
      firstLines.some(function (line) {
        return line.trim().toUpperCase().indexOf('DATA PERIODS') === 0;
      });
    const headerLooksLikeTmy3 = firstLines.some(function (line) {
      const normalized = splitDelimitedLine(line, ',').map(normalizeHeaderName);
      return normalized.indexOf('etz') !== -1 && normalized.indexOf('year') !== -1;
    });

    let parsedResult;
    if (headerLooksLikeEpw) {
      parsedResult = parseEpw(normalizedText, normalizedOptions);
    } else if (headerLooksLikeTmy3) {
      parsedResult = parseTmy3(normalizedText, normalizedOptions);
    } else {
      parsedResult = parseGenericCsv(normalizedText, normalizedOptions);
    }
    return finalizeImportedRecords(parsedResult, normalizedOptions);
  }

  return {
    normalizeHeaderName: normalizeHeaderName,
    findColumnIndex: findColumnIndex,
    parseNumberToken: parseNumberToken,
    parseTimestampToken: parseTimestampToken,
    parseGenericCsv: parseGenericCsv,
    parseEpw: parseEpw,
    parseTmy3: parseTmy3,
    parseFileContent: parseFileContent,
    formatOffsetLabel: formatOffsetLabel,
    computePeriodYears: computePeriodYears
  };
});
