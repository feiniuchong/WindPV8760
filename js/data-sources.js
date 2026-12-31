/*
 * PVYield 在线数据源
 * ----------------------------------------------------------------------------
 * 直接在线获取（浏览器 CORS 可用，无需密钥）：
 *   - Open-Meteo Historical Weather API（ERA5 / IFS 再分析）
 *   - NASA POWER Hourly API（MERRA-2 / SYN1DEG）
 *
 * SolarGIS / Meteonorm 为商业数据源，由 data-importer.js 通过文件导入。
 */
(function (root, factory) {
  const dataSourcesApi = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = dataSourcesApi;
  }
  if (root) {
    root.DataSources = dataSourcesApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MILLISECONDS_PER_HOUR = 3600000;
  const MILLISECONDS_PER_DAY = 86400000;
  const OPEN_METEO_ENDPOINT = 'https://archive-api.open-meteo.com/v1/archive';
  const NASA_POWER_ENDPOINT = 'https://power.larc.nasa.gov/api/temporal/hourly/point';

  const DATA_SOURCE_DEFINITIONS = {
    openMeteo: {
      id: 'openMeteo',
      name: 'Open-Meteo',
      shortName: 'Open-Meteo',
      datasetName: 'Historical Weather API（ERA5 / IFS 再分析）',
      tagline: 'ERA5 / IFS 再分析',
      resolution: '约 9–25 km',
      temporalResolution: '逐小时',
      accessLabel: '免费 · 无需密钥',
      mode: 'live',
      recommended: true,
      description: '全球覆盖，逐小时 GHI、DNI、DHI、气温、湿度与风速，适合快速评估。',
      website: 'https://open-meteo.com/'
    },
    nasaPower: {
      id: 'nasaPower',
      name: 'NASA POWER',
      shortName: 'NASA POWER',
      datasetName: 'POWER Hourly API（MERRA-2 / SYN1DEG）',
      tagline: 'MERRA-2 再分析',
      resolution: '0.5° × 0.625°',
      temporalResolution: '逐小时',
      accessLabel: '免费 · 无需密钥',
      mode: 'live',
      recommended: false,
      description: 'NASA 全球能源与气象数据，逐小时数据自 2001 年起，适合交叉复核。',
      website: 'https://power.larc.nasa.gov/'
    },
    solargis: {
      id: 'solargis',
      name: 'SolarGIS',
      shortName: 'SolarGIS',
      datasetName: 'SolarGIS 导出数据（文件导入）',
      tagline: '卫星校正 · 商业数据',
      resolution: '最高约 250 m（视产品）',
      temporalResolution: '逐小时（导入）',
      accessLabel: '商业订阅 · 文件导入',
      mode: 'import',
      recommended: false,
      description: '商业卫星辐照数据库。请导入 SolarGIS 导出的逐时 CSV（至少含时间与 GHI）。',
      website: 'https://solargis.com/'
    },
    meteonorm: {
      id: 'meteonorm',
      name: 'Meteonorm',
      shortName: 'Meteonorm',
      datasetName: 'Meteonorm 导出数据（文件导入）',
      tagline: 'TMY 典型气象年',
      resolution: '站点插值 + 卫星（视产品）',
      temporalResolution: '逐小时（导入）',
      accessLabel: '商业许可 · 文件导入',
      mode: 'import',
      recommended: false,
      description: '商业典型气象年数据库。支持导入 Meteonorm 导出的 CSV、EPW 或 TMY3 文件。',
      website: 'https://meteonorm.com/'
    }
  };

  function addDaysToDateKey(dateKey, dayDelta) {
    const parts = dateKey.split('-').map(Number);
    const shiftedMs = Date.UTC(parts[0], parts[1] - 1, parts[2]) + dayDelta * MILLISECONDS_PER_DAY;
    const shiftedDate = new Date(shiftedMs);
    return (
      shiftedDate.getUTCFullYear() +
      '-' +
      String(shiftedDate.getUTCMonth() + 1).padStart(2, '0') +
      '-' +
      String(shiftedDate.getUTCDate()).padStart(2, '0')
    );
  }

  function getExpectedHours(startDateKey, endDateKey) {
    const startParts = startDateKey.split('-').map(Number);
    const endParts = endDateKey.split('-').map(Number);
    const periodDays =
      Math.round(
        (Date.UTC(endParts[0], endParts[1] - 1, endParts[2]) -
          Date.UTC(startParts[0], startParts[1] - 1, startParts[2])) /
          MILLISECONDS_PER_DAY
      ) + 1;
    return periodDays * 24;
  }

  function getLocalDateKey(utcMs, offsetHours) {
    const shiftedDate = new Date(utcMs + offsetHours * MILLISECONDS_PER_HOUR);
    return (
      shiftedDate.getUTCFullYear() +
      '-' +
      String(shiftedDate.getUTCMonth() + 1).padStart(2, '0') +
      '-' +
      String(shiftedDate.getUTCDate()).padStart(2, '0')
    );
  }

  async function fetchJsonWithTimeout(url, timeoutMs) {
    const abortController = new AbortController();
    const timeoutHandle = setTimeout(function () {
      abortController.abort();
    }, timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: abortController.signal
      });
      const responseText = await response.text();
      let payload = null;
      try {
        payload = responseText ? JSON.parse(responseText) : null;
      } catch (parseError) {
        payload = null;
      }
      if (!response.ok) {
        const reason =
          payload && (payload.reason || payload.message || payload.error)
            ? payload.reason || payload.message || payload.error
            : 'HTTP ' + response.status;
        throw new Error('数据服务返回错误：' + reason);
      }
      if (!payload) {
        throw new Error('数据服务返回了无法解析的内容。');
      }
      return payload;
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new Error('数据请求超时，请检查网络连接或缩短统计时段后重试。');
      }
      if (error instanceof TypeError) {
        throw new Error('无法连接数据服务，请检查网络连接或切换数据源。');
      }
      throw error;
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  function interpolateMissingValues(records, fieldName, options) {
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
      return { filledCount: 0, allMissing: false };
    }
    if (validCount === 0) {
      return { filledCount: 0, allMissing: true };
    }

    const filledSeries = series.slice();
    let firstValidIndex = -1;
    for (let index = 0; index < filledSeries.length; index += 1) {
      if (Number.isFinite(filledSeries[index])) {
        firstValidIndex = index;
        break;
      }
    }
    for (let index = 0; index < firstValidIndex; index += 1) {
      filledSeries[index] = filledSeries[firstValidIndex];
    }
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
    for (let index = previousValidIndex + 1; index < filledSeries.length; index += 1) {
      filledSeries[index] = filledSeries[previousValidIndex];
    }
    for (let index = 0; index < records.length; index += 1) {
      records[index][fieldName] = filledSeries[index];
    }
    return { filledCount: missingCount, allMissing: false };
  }

  function interpolateNearestCircular(records, fieldName) {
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

  function normalizeLiveRecords(records, request) {
    const filteredRecords = records
      .filter(function (record) {
        const localDateKey = getLocalDateKey(record.utcMs, request.localOffsetHours);
        return localDateKey >= request.startDate && localDateKey <= request.endDate;
      })
      .sort(function (firstRecord, secondRecord) {
        return firstRecord.utcMs - secondRecord.utcMs;
      });

    const deduplicatedRecords = [];
    for (let recordIndex = 0; recordIndex < filteredRecords.length; recordIndex += 1) {
      const currentRecord = filteredRecords[recordIndex];
      const previousRecord = deduplicatedRecords[deduplicatedRecords.length - 1];
      if (!previousRecord || previousRecord.utcMs !== currentRecord.utcMs) {
        deduplicatedRecords.push(currentRecord);
      }
    }

    const expectedHours = getExpectedHours(request.startDate, request.endDate);
    const completeness = Math.min(1, deduplicatedRecords.length / expectedHours);
    if (deduplicatedRecords.length === 0) {
      throw new Error('所选时段没有返回逐时数据，请调整日期或更换数据源。');
    }
    if (completeness < 0.9) {
      throw new Error(
        '数据完整率仅 ' +
          (completeness * 100).toFixed(1) +
          '%（应有 ' +
          expectedHours +
          ' 小时，实际 ' +
          deduplicatedRecords.length +
          ' 小时）。请缩短时段或更换数据源。'
      );
    }

    const filledCounts = {};
    const ghiFill = interpolateMissingValues(deduplicatedRecords, 'ghiWm2');
    if (ghiFill.allMissing) {
      throw new Error('返回数据中没有有效的 GHI 辐照值。');
    }
    filledCounts.ghiWm2 = ghiFill.filledCount;

    const dniFill = interpolateMissingValues(deduplicatedRecords, 'dniWm2');
    const dhiFill = interpolateMissingValues(deduplicatedRecords, 'dhiWm2');
    filledCounts.dniWm2 = dniFill.filledCount;
    filledCounts.dhiWm2 = dhiFill.filledCount;
    if (dniFill.allMissing && dhiFill.allMissing) {
      // 两者都缺失时交给 Erbs 模型由 GHI 分解；仅缺一个时保留另一个，由模型闭合推算
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].dniWm2 = null;
        deduplicatedRecords[recordIndex].dhiWm2 = null;
      }
    }

    const tempFill = interpolateMissingValues(deduplicatedRecords, 'tempC');
    if (tempFill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].tempC = 15;
      }
      filledCounts.tempC = deduplicatedRecords.length;
    } else {
      filledCounts.tempC = tempFill.filledCount;
    }

    const windFill = interpolateMissingValues(deduplicatedRecords, 'windMs');
    if (windFill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].windMs = 1;
      }
      filledCounts.windMs = deduplicatedRecords.length;
    } else {
      filledCounts.windMs = windFill.filledCount;
    }

    const rhFill = interpolateMissingValues(deduplicatedRecords, 'rhPct');
    filledCounts.rhPct = rhFill.filledCount;

    const wind100Fill = interpolateMissingValues(deduplicatedRecords, 'wind100Ms');
    let wind100FallbackCount = 0;
    if (wind100Fill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].wind100Ms =
          Math.max(0, deduplicatedRecords[recordIndex].windMs) * Math.pow(10, 1 / 7);
        wind100FallbackCount += 1;
      }
      filledCounts.wind100Ms = deduplicatedRecords.length;
    } else {
      filledCounts.wind100Ms = wind100Fill.filledCount;
    }

    const windDir100Fill = interpolateNearestCircular(deduplicatedRecords, 'windDir100Deg');
    filledCounts.windDir100Deg = windDir100Fill.filledCount;
    let windDirectionMissingCount = 0;
    if (windDir100Fill.allMissing) {
      for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
        deduplicatedRecords[recordIndex].windDir100Deg = null;
        windDirectionMissingCount += 1;
      }
    }

    const startParts = request.startDate.split('-').map(Number);
    const endParts = request.endDate.split('-').map(Number);
    const coversFullCalendarYears =
      startParts[1] === 1 &&
      startParts[2] === 1 &&
      endParts[1] === 12 &&
      endParts[2] === 31 &&
      startParts[0] <= endParts[0];
    const periodYears = coversFullCalendarYears
      ? endParts[0] - startParts[0] + 1
      : (expectedHours / 24) / 365.25;

    return {
      records: deduplicatedRecords,
      completeness: completeness,
      expectedHours: expectedHours,
      filledCounts: filledCounts,
      wind100FallbackCount: wind100FallbackCount,
      windDirectionMissingCount: windDirectionMissingCount,
      periodYears: periodYears
    };
  }

  function formatOffsetLabel(offsetHours) {
    const sign = offsetHours >= 0 ? '+' : '-';
    const absoluteHours = Math.abs(offsetHours);
    return 'UTC' + sign + String(absoluteHours).padStart(2, '0') + ':00';
  }

  async function fetchOpenMeteoWeather(request) {
    const paddedStartDate = addDaysToDateKey(request.startDate, -1);
    const paddedEndDate = addDaysToDateKey(request.endDate, 1);
    const queryParameters = new URLSearchParams({
      latitude: String(request.latitude),
      longitude: String(request.longitude),
      start_date: paddedStartDate,
      end_date: paddedEndDate,
      hourly:
        'shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m,relative_humidity_2m,wind_speed_10m,wind_speed_100m,wind_direction_100m',
      timezone: 'UTC',
      wind_speed_unit: 'ms'
    });
    const requestUrl = OPEN_METEO_ENDPOINT + '?' + queryParameters.toString();
    const payload = await fetchJsonWithTimeout(requestUrl, 60000);
    const hourly = payload.hourly;
    if (!hourly || !Array.isArray(hourly.time)) {
      throw new Error('Open-Meteo 返回数据格式异常（缺少 hourly.time）。');
    }

    const records = [];
    for (let timeIndex = 0; timeIndex < hourly.time.length; timeIndex += 1) {
      const timestampText = hourly.time[timeIndex];
      const timestampMs = Date.parse(timestampText + ':00Z');
      if (!Number.isFinite(timestampMs)) {
        continue;
      }
      // Open-Meteo 的辐射值为“前一时段平均”，因此区间中点为时间戳减去 30 分钟
      const midpointUtcMs = timestampMs - 0.5 * MILLISECONDS_PER_HOUR;
      const readValue = function (fieldName) {
        if (!hourly[fieldName] || hourly[fieldName][timeIndex] === null) {
          return null;
        }
        const value = Number(hourly[fieldName][timeIndex]);
        return Number.isFinite(value) ? value : null;
      };
      records.push({
        utcMs: midpointUtcMs,
        ghiWm2: readValue('shortwave_radiation'),
        dniWm2: readValue('direct_normal_irradiance'),
        dhiWm2: readValue('diffuse_radiation'),
        tempC: readValue('temperature_2m'),
        windMs: readValue('wind_speed_10m'),
        wind100Ms: readValue('wind_speed_100m'),
        windDir100Deg: readValue('wind_direction_100m'),
        rhPct: readValue('relative_humidity_2m')
      });
    }

    const normalized = normalizeLiveRecords(records, request);
    const filledTotal = Object.values(normalized.filledCounts).reduce(function (sum, value) {
      return sum + value;
    }, 0);

    return {
      sourceId: 'openMeteo',
      records: normalized.records,
      meta: {
        sourceId: 'openMeteo',
        sourceName: 'Open-Meteo',
        datasetName: DATA_SOURCE_DEFINITIONS.openMeteo.datasetName,
        resolution: DATA_SOURCE_DEFINITIONS.openMeteo.resolution,
        gridLatitude: Number.isFinite(payload.latitude) ? payload.latitude : request.latitude,
        gridLongitude: Number.isFinite(payload.longitude) ? payload.longitude : request.longitude,
        elevationM: Number.isFinite(payload.elevation) ? payload.elevation : null,
        timezoneNote:
          '请求采用 UTC，统计按经度当地标准时 ' +
          formatOffsetLabel(request.localOffsetHours),
        startDate: request.startDate,
        endDate: request.endDate,
        expectedHours: normalized.expectedHours,
        rowCount: normalized.records.length,
        completeness: normalized.completeness,
        periodYears: normalized.periodYears,
        hasWind100: true,
        hasWindDirection: normalized.windDirectionMissingCount === 0,
        filledFieldCount: filledTotal,
        requestUrl: requestUrl,
        retrievedAt: new Date().toISOString(),
        isDemoSample: false,
        warnings: (filledTotal > 0
          ? ['接口返回 ' + filledTotal + ' 个缺失字段值，已按相邻小时线性插值。']
          : []
        )
          .concat(
            normalized.wind100FallbackCount > 0
              ? ['接口未返回 100 米风速，已按 10 米风速以 1/7 幂律外推。']
              : []
          )
          .concat(
            normalized.windDirectionMissingCount > 0
              ? ['接口未返回 100 米风向，风玫瑰图与主导风向将不可用。']
              : []
          )
      }
    };
  }

  async function fetchNasaPowerWeather(request) {
    if (request.startDate < '2001-01-01') {
      throw new Error('NASA POWER 逐小时数据最早从 2001-01-01 开始，请调整开始日期或改用 Open-Meteo。');
    }
    const paddedStartDate = addDaysToDateKey(request.startDate, -1).replace(/-/g, '');
    const paddedEndDate = addDaysToDateKey(request.endDate, 1).replace(/-/g, '');
    const queryParameters = new URLSearchParams({
      parameters: 'ALLSKY_SFC_SW_DWN,ALLSKY_SFC_SW_DIFF,T2M,RH2M,WS2M,WS10M,WS50M,WD10M,WD50M',
      community: 'RE',
      longitude: String(request.longitude),
      latitude: String(request.latitude),
      start: paddedStartDate,
      end: paddedEndDate,
      format: 'JSON',
      'time-standard': 'UTC'
    });
    const requestUrl = NASA_POWER_ENDPOINT + '?' + queryParameters.toString();
    const payload = await fetchJsonWithTimeout(requestUrl, 60000);
    const parameterData = payload.properties && payload.properties.parameter;
    if (!parameterData || !parameterData.ALLSKY_SFC_SW_DWN) {
      throw new Error('NASA POWER 返回数据格式异常（缺少 properties.parameter）。');
    }

    const ghiSeries = parameterData.ALLSKY_SFC_SW_DWN;
    const diffusedSeries = parameterData.ALLSKY_SFC_SW_DIFF || {};
    const tempSeries = parameterData.T2M || {};
    const rhSeries = parameterData.RH2M || {};
    const windSeries = parameterData.WS2M || {};
    const wind10Series = parameterData.WS10M || {};
    const wind50Series = parameterData.WS50M || {};
    const windDir10Series = parameterData.WD10M || {};
    const windDir50Series = parameterData.WD50M || {};
    const fillValue = payload.header && Number.isFinite(payload.header.fill_value)
      ? payload.header.fill_value
      : -999;

    const readSeriesValue = function (series, timestampKey) {
      if (!series || !(timestampKey in series)) {
        return null;
      }
      const value = Number(series[timestampKey]);
      if (!Number.isFinite(value) || value <= fillValue + 1) {
        return null;
      }
      return value;
    };

    const records = [];
    const timestampKeys = Object.keys(ghiSeries).sort();
    for (let keyIndex = 0; keyIndex < timestampKeys.length; keyIndex += 1) {
      const timestampKey = timestampKeys[keyIndex];
      if (!/^\d{10}$/.test(timestampKey)) {
        continue;
      }
      const year = Number(timestampKey.slice(0, 4));
      const month = Number(timestampKey.slice(4, 6));
      const day = Number(timestampKey.slice(6, 8));
      const hour = Number(timestampKey.slice(8, 10));
      // NASA POWER 逐小时时间戳为小时起点，区间中点为 +30 分钟
      const midpointUtcMs =
        Date.UTC(year, month - 1, day, hour, 0, 0) + 0.5 * MILLISECONDS_PER_HOUR;
      const wind10Value = readSeriesValue(wind10Series, timestampKey);
      const wind50Value = readSeriesValue(wind50Series, timestampKey);
      const windDir50Value = readSeriesValue(windDir50Series, timestampKey);
      const windDir10Value = readSeriesValue(windDir10Series, timestampKey);
      records.push({
        utcMs: midpointUtcMs,
        ghiWm2: readSeriesValue(ghiSeries, timestampKey),
        dniWm2: null,
        dhiWm2: readSeriesValue(diffusedSeries, timestampKey),
        tempC: readSeriesValue(tempSeries, timestampKey),
        windMs: readSeriesValue(windSeries, timestampKey),
        wind100Ms: deriveWind100mSpeed(wind10Value, wind50Value),
        windDir100Deg: Number.isFinite(windDir50Value)
          ? windDir50Value
          : Number.isFinite(windDir10Value)
            ? windDir10Value
            : null,
        rhPct: readSeriesValue(rhSeries, timestampKey)
      });
    }

    const normalized = normalizeLiveRecords(records, request);
    const geometryCoordinates =
      payload.geometry && Array.isArray(payload.geometry.coordinates)
        ? payload.geometry.coordinates
        : [];
    const filledTotal = Object.values(normalized.filledCounts).reduce(function (sum, value) {
      return sum + value;
    }, 0);

    return {
      sourceId: 'nasaPower',
      records: normalized.records,
      meta: {
        sourceId: 'nasaPower',
        sourceName: 'NASA POWER',
        datasetName: DATA_SOURCE_DEFINITIONS.nasaPower.datasetName,
        resolution: DATA_SOURCE_DEFINITIONS.nasaPower.resolution,
        gridLatitude: Number.isFinite(geometryCoordinates[1])
          ? geometryCoordinates[1]
          : request.latitude,
        gridLongitude: Number.isFinite(geometryCoordinates[0])
          ? geometryCoordinates[0]
          : request.longitude,
        elevationM: Number.isFinite(geometryCoordinates[2])
          ? geometryCoordinates[2]
          : null,
        timezoneNote:
          '请求采用 UTC，统计按经度当地标准时 ' +
          formatOffsetLabel(request.localOffsetHours),
        startDate: request.startDate,
        endDate: request.endDate,
        expectedHours: normalized.expectedHours,
        rowCount: normalized.records.length,
        completeness: normalized.completeness,
        periodYears: normalized.periodYears,
        hasWind100: true,
        hasWindDirection: normalized.windDirectionMissingCount === 0,
        filledFieldCount: filledTotal,
        requestUrl: requestUrl,
        retrievedAt: new Date().toISOString(),
        isDemoSample: false,
        warnings: [
          'NASA POWER 未提供 DNI：已由 GHI 与 DHI 闭合推算 DNI = (GHI − DHI) / cos(天顶角)。',
          'NASA POWER 未直接提供 100 米风速：已用 10 米与 50 米风速按幂律外推至 100 米（切变指数逐时限幅 0.05–0.60），100 米风向采用 50 米风向。'
        ].concat(
          filledTotal > 0
            ? ['接口返回 ' + filledTotal + ' 个缺失字段值，已按相邻小时线性插值。']
            : []
        )
      }
    };
  }

  async function fetchLiveWeather(sourceId, request) {
    if (sourceId === 'openMeteo') {
      return fetchOpenMeteoWeather(request);
    }
    if (sourceId === 'nasaPower') {
      return fetchNasaPowerWeather(request);
    }
    throw new Error('数据源 "' + sourceId + '" 不支持在线获取。');
  }

  function getSampleFileText(sourceId) {
    if (
      typeof window !== 'undefined' &&
      window.PV_SAMPLE_FILES &&
      window.PV_SAMPLE_FILES[sourceId]
    ) {
      return window.PV_SAMPLE_FILES[sourceId];
    }
    return null;
  }

  return {
    DATA_SOURCE_DEFINITIONS: DATA_SOURCE_DEFINITIONS,
    OPEN_METEO_ENDPOINT: OPEN_METEO_ENDPOINT,
    NASA_POWER_ENDPOINT: NASA_POWER_ENDPOINT,
    addDaysToDateKey: addDaysToDateKey,
    getExpectedHours: getExpectedHours,
    getLocalDateKey: getLocalDateKey,
    fetchOpenMeteoWeather: fetchOpenMeteoWeather,
    fetchNasaPowerWeather: fetchNasaPowerWeather,
    fetchLiveWeather: fetchLiveWeather,
    getSampleFileText: getSampleFileText
  };
});
