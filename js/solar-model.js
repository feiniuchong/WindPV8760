/*
 * PVYield 光伏物理模型
 * ----------------------------------------------------------------------------
 * 包含：
 *   1. NOAA 太阳位置算法（赤纬、时差、天顶角、方位角、太阳向量）
 *   2. Erbs 相关性分解（仅有 GHI 时估算 DNI / DHI）
 *   3. 斜面辐照转换：Hay-Davies（各向异性）与 Liu-Jordan（各向同性）
 *   4. 组件温度：Faiman 模型（考虑风速）
 *   5. 直流/交流功率链：温度修正、分项或综合损失、逆变器部分负载效率、限发削峰
 *   6. 年/月/典型日统计与能量损失瀑布
 *
 * 角度约定：
 *   - 纬度：北纬为正，南纬为负
 *   - 经度：东经为正，西经为负
 *   - 倾角：0° 水平，90° 垂直
 *   - 方位角：0° 正南，东为负，西为正，正北为 ±180°
 *   - 所有输入时间戳均为 UTC 毫秒；统计用的当地标准时偏移由 localOffsetHours 指定
 */
(function (root, factory) {
  const solarModelApi = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = solarModelApi;
  }
  if (root) {
    root.SolarModel = solarModelApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;
  const MILLISECONDS_PER_HOUR = 3600000;
  const MILLISECONDS_PER_DAY = 86400000;
  const SOLAR_CONSTANT_WM2 = 1361;

  // 逆变器固定采用 98% 峰值效率曲线；如后续需要可改为可配置项
  const INVERTER_NOMINAL_EFFICIENCY = 0.98;
  const INVERTER_STANDBY_LOSS = 0.002;
  const INVERTER_QUADRATIC_LOSS = 0.01;

  // Faiman 组件温度模型参数（W/m²/K 与 W·s/(m³·K)）
  const FAIMAN_U0 = 25;
  const FAIMAN_U1 = 6.84;

  function clampNumber(value, minimumValue, maximumValue) {
    return Math.min(Math.max(value, minimumValue), maximumValue);
  }

  function normalizeDegrees(angleDeg) {
    const wrapped = angleDeg % 360;
    return wrapped < 0 ? wrapped + 360 : wrapped;
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }

  function getDayOfYearFromUtcMs(utcMs) {
    const date = new Date(utcMs);
    const startOfYearMs = Date.UTC(date.getUTCFullYear(), 0, 1);
    return Math.floor((utcMs - startOfYearMs) / MILLISECONDS_PER_DAY) + 1;
  }

  /**
   * 返回某 UTC 时刻在指定时区偏移下的当地日期时间分量。
   */
  function getLocalDateParts(utcMs, offsetHours) {
    const shiftedDate = new Date(utcMs + offsetHours * MILLISECONDS_PER_HOUR);
    return {
      year: shiftedDate.getUTCFullYear(),
      month: shiftedDate.getUTCMonth() + 1,
      day: shiftedDate.getUTCDate(),
      hour: shiftedDate.getUTCHours(),
      minute: shiftedDate.getUTCMinutes(),
      dayOfWeek: shiftedDate.getUTCDay()
    };
  }

  function formatLocalDateTime(utcMs, offsetHours) {
    const parts = getLocalDateParts(utcMs, offsetHours);
    const padTwoDigits = function (numberValue) {
      return String(numberValue).padStart(2, '0');
    };
    return (
      parts.year +
      '-' +
      padTwoDigits(parts.month) +
      '-' +
      padTwoDigits(parts.day) +
      ' ' +
      padTwoDigits(parts.hour) +
      ':' +
      padTwoDigits(parts.minute)
    );
  }

  function formatDateKeyFromUtcMs(utcMs, offsetHours) {
    const parts = getLocalDateParts(utcMs, offsetHours);
    const padTwoDigits = function (numberValue) {
      return String(numberValue).padStart(2, '0');
    };
    return parts.year + '-' + padTwoDigits(parts.month) + '-' + padTwoDigits(parts.day);
  }

  /**
   * NOAA Solar Calculator 算法。
   * 输入为区间中点对应的 UTC 毫秒，输出太阳位置与太阳单位向量（东、北、天顶）。
   */
  function computeSolarPosition(utcMs, latitudeDeg, longitudeDeg) {
    const julianDay = utcMs / MILLISECONDS_PER_DAY + 2440587.5;
    const julianCentury = (julianDay - 2451545.0) / 36525.0;

    const geometricMeanLongitudeDeg = normalizeDegrees(
      280.46646 + julianCentury * (36000.76983 + julianCentury * 0.0003032)
    );
    const geometricMeanAnomalyDeg =
      357.52911 + julianCentury * (35999.05029 - 0.0001537 * julianCentury);
    const eccentricity =
      0.016708634 - julianCentury * (0.000042037 + 0.0000001267 * julianCentury);

    const meanAnomalyRad = geometricMeanAnomalyDeg * DEG_TO_RAD;
    const equationOfCenterDeg =
      Math.sin(meanAnomalyRad) *
        (1.914602 - julianCentury * (0.004817 + 0.000014 * julianCentury)) +
      Math.sin(2 * meanAnomalyRad) * (0.019993 - 0.000101 * julianCentury) +
      Math.sin(3 * meanAnomalyRad) * 0.000289;

    const trueLongitudeDeg = geometricMeanLongitudeDeg + equationOfCenterDeg;
    const omegaDeg = 125.04 - 1934.136 * julianCentury;
    const omegaRad = omegaDeg * DEG_TO_RAD;
    const apparentLongitudeDeg =
      trueLongitudeDeg - 0.00569 - 0.00478 * Math.sin(omegaRad);

    const meanObliquityDeg =
      23 +
      (26 +
        (21.448 -
          julianCentury *
            (46.815 + julianCentury * (0.00059 - julianCentury * 0.001813))) /
          60) /
        60;
    const correctedObliquityDeg = meanObliquityDeg + 0.00256 * Math.cos(omegaRad);
    const correctedObliquityRad = correctedObliquityDeg * DEG_TO_RAD;

    const declinationRad = Math.asin(
      Math.sin(correctedObliquityRad) * Math.sin(apparentLongitudeDeg * DEG_TO_RAD)
    );
    const declinationDeg = declinationRad * RAD_TO_DEG;

    const y = Math.tan(correctedObliquityRad / 2) * Math.tan(correctedObliquityRad / 2);
    const geometricMeanLongitudeRad = geometricMeanLongitudeDeg * DEG_TO_RAD;
    const equationOfTimeMin =
      4 *
      RAD_TO_DEG *
      (y * Math.sin(2 * geometricMeanLongitudeRad) -
        2 * eccentricity * Math.sin(meanAnomalyRad) +
        4 *
          eccentricity *
          y *
          Math.sin(meanAnomalyRad) *
          Math.cos(2 * geometricMeanLongitudeRad) -
        0.5 * y * y * Math.sin(4 * geometricMeanLongitudeRad) -
        1.25 * eccentricity * eccentricity * Math.sin(2 * meanAnomalyRad));

    const utcMinutesOfDay =
      (((utcMs % MILLISECONDS_PER_DAY) + MILLISECONDS_PER_DAY) % MILLISECONDS_PER_DAY) /
      60000;
    const trueSolarTimeMin =
      (((utcMinutesOfDay + equationOfTimeMin + 4 * longitudeDeg) % 1440) + 1440) % 1440;
    const hourAngleDeg = trueSolarTimeMin / 4 - 180;
    const hourAngleRad = hourAngleDeg * DEG_TO_RAD;

    const latitudeRad = latitudeDeg * DEG_TO_RAD;
    const sinLatitude = Math.sin(latitudeRad);
    const cosLatitude = Math.cos(latitudeRad);
    const sinDeclination = Math.sin(declinationRad);
    const cosDeclination = Math.cos(declinationRad);
    const cosHourAngle = Math.cos(hourAngleRad);
    const sinHourAngle = Math.sin(hourAngleRad);

    const cosZenith = clampNumber(
      sinLatitude * sinDeclination + cosLatitude * cosDeclination * cosHourAngle,
      -1,
      1
    );
    const zenithDeg = Math.acos(cosZenith) * RAD_TO_DEG;
    const elevationDeg = 90 - zenithDeg;

    // 太阳单位向量：东、北、天顶
    const sunEast = -cosDeclination * sinHourAngle;
    const sunNorth = sinDeclination * cosLatitude - cosDeclination * cosHourAngle * sinLatitude;
    const sunUp = sinDeclination * sinLatitude + cosDeclination * cosHourAngle * cosLatitude;
    const solarAzimuthDeg = normalizeDegrees(
      Math.atan2(sunEast, sunNorth) * RAD_TO_DEG
    );

    const dayOfYear = getDayOfYearFromUtcMs(utcMs);
    const extraterrestrialNormalWm2 =
      SOLAR_CONSTANT_WM2 * (1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365));

    return {
      dayOfYear: dayOfYear,
      declinationDeg: declinationDeg,
      equationOfTimeMin: equationOfTimeMin,
      trueSolarTimeMin: trueSolarTimeMin,
      hourAngleDeg: hourAngleDeg,
      cosZenith: cosZenith,
      zenithDeg: zenithDeg,
      elevationDeg: elevationDeg,
      solarAzimuthDeg: solarAzimuthDeg,
      sunEast: sunEast,
      sunNorth: sunNorth,
      sunUp: sunUp,
      extraterrestrialNormalWm2: extraterrestrialNormalWm2
    };
  }

  /**
   * Erbs 相关性：由水平面总辐照 GHI 与晴空指数估算散射比，再求 DHI / DNI。
   */
  function erbsDecompose(ghiWm2, cosZenith, dayOfYear) {
    if (ghiWm2 <= 0 || cosZenith <= 0.01) {
      return { dniWm2: 0, dhiWm2: 0 };
    }
    const extraterrestrialNormalWm2 =
      SOLAR_CONSTANT_WM2 * (1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365));
    const extraterrestrialHorizontalWm2 = Math.max(extraterrestrialNormalWm2 * cosZenith, 1e-6);
    const clearnessIndex = clampNumber(ghiWm2 / extraterrestrialHorizontalWm2, 0, 1.2);

    let diffuseFraction;
    if (clearnessIndex <= 0.22) {
      diffuseFraction = 1 - 0.09 * clearnessIndex;
    } else if (clearnessIndex <= 0.8) {
      diffuseFraction =
        0.9511 -
        0.1604 * clearnessIndex +
        4.388 * Math.pow(clearnessIndex, 2) -
        16.638 * Math.pow(clearnessIndex, 3) +
        12.336 * Math.pow(clearnessIndex, 4);
    } else {
      diffuseFraction = 0.165;
    }
    diffuseFraction = clampNumber(diffuseFraction, 0.05, 1);
    const dhiWm2 = diffuseFraction * ghiWm2;
    const dniWm2 = (ghiWm2 - dhiWm2) / Math.max(cosZenith, 0.02);
    return {
      dniWm2: Math.max(0, dniWm2),
      dhiWm2: Math.max(0, dhiWm2)
    };
  }

  /**
   * 预处理逐时气象记录：计算太阳位置、清洗分量、必要时用 Erbs 分解。
   * 输入记录：{ utcMs, ghiWm2, dniWm2?, dhiWm2?, tempC?, windMs?, rhPct? }
   */
  function prepareWeatherSeries(records, options) {
    const latitudeDeg = options.latitudeDeg;
    const longitudeDeg = options.longitudeDeg;

    const sortedRecords = records
      .filter(function (record) {
        return record && isFiniteNumber(record.utcMs);
      })
      .slice()
      .sort(function (firstRecord, secondRecord) {
        return firstRecord.utcMs - secondRecord.utcMs;
      });

    const deduplicatedRecords = [];
    for (let recordIndex = 0; recordIndex < sortedRecords.length; recordIndex += 1) {
      const currentRecord = sortedRecords[recordIndex];
      const previousRecord = deduplicatedRecords[deduplicatedRecords.length - 1];
      if (!previousRecord || previousRecord.utcMs !== currentRecord.utcMs) {
        deduplicatedRecords.push(currentRecord);
      }
    }

    const preparedHours = [];
    let derivedComponentsCount = 0;

    for (let recordIndex = 0; recordIndex < deduplicatedRecords.length; recordIndex += 1) {
      const record = deduplicatedRecords[recordIndex];
      const solar = computeSolarPosition(record.utcMs, latitudeDeg, longitudeDeg);

      let ghiWm2 = isFiniteNumber(record.ghiWm2) ? Math.max(0, record.ghiWm2) : 0;
      let dniWm2 =
        isFiniteNumber(record.dniWm2) && record.dniWm2 >= 0 ? record.dniWm2 : null;
      let dhiWm2 =
        isFiniteNumber(record.dhiWm2) && record.dhiWm2 >= 0 ? record.dhiWm2 : null;
      let componentsDerived = false;

      if (solar.elevationDeg <= 0 || solar.cosZenith <= 0.001) {
        // 夜间太阳辐照按 0 处理，避免时间戳偏移造成虚假夜间发电
        ghiWm2 = 0;
        dniWm2 = 0;
        dhiWm2 = 0;
      } else {
        if (dniWm2 === null && dhiWm2 === null) {
          const decomposed = erbsDecompose(ghiWm2, solar.cosZenith, solar.dayOfYear);
          dniWm2 = decomposed.dniWm2;
          dhiWm2 = decomposed.dhiWm2;
          componentsDerived = true;
        } else if (dniWm2 === null) {
          const clampedDhi = clampNumber(dhiWm2, 0, ghiWm2);
          dhiWm2 = clampedDhi;
          dniWm2 = Math.max(0, (ghiWm2 - clampedDhi) / Math.max(solar.cosZenith, 0.02));
        } else if (dhiWm2 === null) {
          dhiWm2 = clampNumber(ghiWm2 - dniWm2 * solar.cosZenith, 0, ghiWm2);
        } else {
          dhiWm2 = clampNumber(dhiWm2, 0, ghiWm2);
          if (dniWm2 <= 0 && ghiWm2 > 1) {
            // 低太阳高度角时部分数据源的 DNI 为 0，用 GHI 与 DHI 闭合补全，不计入 Erbs 分解小时数
            dniWm2 = Math.max(0, (ghiWm2 - dhiWm2) / Math.max(solar.cosZenith, 0.02));
          }
        }

        if (ghiWm2 <= 0 && (dniWm2 > 0 || dhiWm2 > 0)) {
          ghiWm2 = Math.max(0, dniWm2 * solar.cosZenith + dhiWm2);
        }
      }

      if (componentsDerived) {
        derivedComponentsCount += 1;
      }

      const windSpeed10m = isFiniteNumber(record.windMs) ? Math.max(0, record.windMs) : 1;
      const windSpeed100m = isFiniteNumber(record.wind100Ms)
        ? Math.max(0, record.wind100Ms)
        : windSpeed10m * Math.pow(10, 1 / 7);
      const windDirection100m = isFiniteNumber(record.windDir100Deg)
        ? normalizeDegrees(record.windDir100Deg)
        : null;

      preparedHours.push({
        utcMs: record.utcMs,
        ghiWm2: ghiWm2,
        dniWm2: dniWm2,
        dhiWm2: dhiWm2,
        tempC: isFiniteNumber(record.tempC) ? record.tempC : 15,
        windMs: windSpeed10m,
        wind100Ms: windSpeed100m,
        windDir100Deg: windDirection100m,
        rhPct: isFiniteNumber(record.rhPct) ? record.rhPct : null,
        componentsDerived: componentsDerived,
        solar: solar
      });
    }

    return {
      hours: preparedHours,
      derivedComponentsCount: derivedComponentsCount
    };
  }

  /**
   * 计算倾斜面总辐照 POA（W/m²）。
   * 方位角约定：0° 正南，东为负，西为正。
   */
  function computePoaIrradiance(hour, tiltDeg, azimuthDeg, albedo, transpositionModel) {
    const solar = hour.solar;
    if (solar.elevationDeg <= 0 || solar.cosZenith <= 0) {
      return {
        poaWm2: 0,
        beamWm2: 0,
        skyDiffuseWm2: 0,
        groundReflectedWm2: 0,
        cosIncidence: 0
      };
    }

    const tiltRad = clampNumber(tiltDeg, 0, 90) * DEG_TO_RAD;
    const azimuthRad = azimuthDeg * DEG_TO_RAD;
    const sinTilt = Math.sin(tiltRad);
    const cosTilt = Math.cos(tiltRad);

    // 斜面法向量（东、北、天顶）
    const normalEast = -sinTilt * Math.sin(azimuthRad);
    const normalNorth = -sinTilt * Math.cos(azimuthRad);
    const normalUp = cosTilt;
    const cosIncidence =
      normalEast * solar.sunEast + normalNorth * solar.sunNorth + normalUp * solar.sunUp;
    const positiveCosIncidence = Math.max(0, cosIncidence);

    const beamWm2 = hour.dniWm2 * positiveCosIncidence;
    const groundReflectedWm2 =
      hour.ghiWm2 * albedo * ((1 - cosTilt) / 2);

    let skyDiffuseWm2;
    if (transpositionModel === 'isotropic') {
      skyDiffuseWm2 = hour.dhiWm2 * ((1 + cosTilt) / 2);
    } else {
      // Hay-Davies 各向异性模型
      const anisotropyIndex = clampNumber(
        hour.dniWm2 / Math.max(solar.extraterrestrialNormalWm2, 1),
        0,
        1
      );
      const beamRatio =
        positiveCosIncidence > 0
          ? clampNumber(positiveCosIncidence / Math.max(solar.cosZenith, 0.02), 0, 4)
          : 0;
      const circumsolarDiffuse = hour.dhiWm2 * anisotropyIndex * beamRatio;
      const isotropicDiffuse =
        hour.dhiWm2 * (1 - anisotropyIndex) * ((1 + cosTilt) / 2);
      skyDiffuseWm2 = circumsolarDiffuse + isotropicDiffuse;
    }

    const poaWm2 = Math.max(0, beamWm2 + skyDiffuseWm2 + groundReflectedWm2);
    return {
      poaWm2: poaWm2,
      beamWm2: beamWm2,
      skyDiffuseWm2: skyDiffuseWm2,
      groundReflectedWm2: groundReflectedWm2,
      cosIncidence: cosIncidence
    };
  }

  /**
   * 根据峰值效率反解逆变器损耗模型的一次项系数。
   * y = 2(x - p0) / (A + sqrt(A² + 4 k2 (x - p0)))，A = 1 + k1。
   */
  function buildInverterCurveCoefficients() {
    const targetOutputAtUnitInput = 1 - INVERTER_STANDBY_LOSS;
    const coefficientB =
      (2 * targetOutputAtUnitInput) / INVERTER_NOMINAL_EFFICIENCY;
    const coefficientA =
      (coefficientB * coefficientB -
        4 * INVERTER_QUADRATIC_LOSS * targetOutputAtUnitInput) /
      (2 * coefficientB);
    return {
      coefficientA: coefficientA,
      standbyLoss: INVERTER_STANDBY_LOSS,
      quadraticLoss: INVERTER_QUADRATIC_LOSS
    };
  }

  function evaluateInverterOutput(normalizedInput, coefficients) {
    if (normalizedInput <= coefficients.standbyLoss) {
      return 0;
    }
    const effectiveInput = normalizedInput - coefficients.standbyLoss;
    return (
      (2 * effectiveInput) /
      (coefficients.coefficientA +
        Math.sqrt(
          coefficients.coefficientA * coefficients.coefficientA +
            4 * coefficients.quadraticLoss * effectiveInput
        ))
    );
  }

  /**
   * 主模拟函数。
   *
   * config:
   *   dcCapacityKwp, acDcRatio, tiltDeg, azimuthDeg, albedo,
   *   tempCoefficientPerC（正值，例如 0.0035 表示 -0.35%/°C）,
   *   transpositionModel: 'hay-davies' | 'isotropic',
   *   lossMode: 'itemized' | 'composite',
   *   lossRates: { soiling, mismatchDc, lowIrradiance, reflectionIam, availability, acTransformer },
   *   compositeLossRate,
   *   localOffsetHours, periodYears, expectedHours,
   *   collectMonthly（默认 true）, collectHourly（默认 true）
   */
  function simulatePhotovoltaics(preparedHours, config) {
    if (!preparedHours || preparedHours.length === 0) {
      throw new Error('没有可用于计算的逐时气象数据');
    }

    const dcCapacityKwp = Math.max(0.001, config.dcCapacityKwp);
    const acDcRatio = clampNumber(config.acDcRatio || 1.2, 0.5, 3);
    const acCapacityKw = dcCapacityKwp / acDcRatio;
    const tiltDeg = clampNumber(config.tiltDeg === undefined ? 30 : config.tiltDeg, 0, 90);
    const azimuthDeg = config.azimuthDeg === undefined ? 0 : config.azimuthDeg;
    const albedo = clampNumber(config.albedo === undefined ? 0.2 : config.albedo, 0, 1);
    const tempCoefficientPerC = clampNumber(
      config.tempCoefficientPerC === undefined ? 0.0035 : config.tempCoefficientPerC,
      0,
      0.02
    );
    const transpositionModel =
      config.transpositionModel === 'isotropic' ? 'isotropic' : 'hay-davies';
    const lossMode = config.lossMode === 'composite' ? 'composite' : 'itemized';
    const localOffsetHours = config.localOffsetHours || 0;
    const periodYears = Math.max(config.periodYears || 1, 0.01);
    const expectedHours = config.expectedHours || preparedHours.length;
    const collectMonthly = config.collectMonthly !== false;
    const collectHourly = config.collectHourly !== false;

    const lossRates = config.lossRates || {};
    const factorSoiling = 1 - clampNumber(lossRates.soiling || 0, 0, 0.95);
    const factorMismatchDc = 1 - clampNumber(lossRates.mismatchDc || 0, 0, 0.95);
    const factorLowIrradiance = 1 - clampNumber(lossRates.lowIrradiance || 0, 0, 0.95);
    const factorReflectionIam = 1 - clampNumber(lossRates.reflectionIam || 0, 0, 0.95);
    const factorAvailability = 1 - clampNumber(lossRates.availability || 0, 0, 0.95);
    const factorAcTransformer = 1 - clampNumber(lossRates.acTransformer || 0, 0, 0.95);
    const factorComposite =
      1 - clampNumber(config.compositeLossRate === undefined ? 0.11 : config.compositeLossRate, 0, 0.95);

    const inverterCoefficients = buildInverterCurveCoefficients();

    let totalGhiWh = 0;
    let totalPoaWh = 0;
    let totalTemperatureSum = 0;
    let totalWindSum = 0;
    let totalHours = 0;
    let peakPoaWm2 = 0;
    let peakCellTempC = -Infinity;

    let energyReferenceKwh = 0;
    let energyAfterTemperatureKwh = 0;
    let energyAfterSoilingKwh = 0;
    let energyAfterMismatchKwh = 0;
    let energyAfterLowIrradianceKwh = 0;
    let energyAfterReflectionKwh = 0;
    let energyAfterAvailabilityKwh = 0;
    let energyAfterCompositeKwh = 0;
    let energyDcAfterLossesKwh = 0;
    let energyUnclippedAcKwh = 0;
    let energyAcBeforeLineKwh = 0;
    let energyNetKwh = 0;
    let clippingLossKwh = 0;
    let inverterLossKwh = 0;

    const monthGhiWh = new Array(13).fill(0);
    const monthPoaWh = new Array(13).fill(0);
    const monthReferenceKwh = new Array(13).fill(0);
    const monthNetKwh = new Array(13).fill(0);
    const monthTemperatureSum = new Array(13).fill(0);
    const monthHours = new Array(13).fill(0);
    const typicalDayPoaSum = [];
    const typicalDayGhiSum = [];
    const typicalDayAcSum = [];
    const typicalDayCount = [];
    for (let monthIndex = 0; monthIndex <= 12; monthIndex += 1) {
      typicalDayPoaSum.push(new Array(24).fill(0));
      typicalDayGhiSum.push(new Array(24).fill(0));
      typicalDayAcSum.push(new Array(24).fill(0));
      typicalDayCount.push(new Array(24).fill(0));
    }

    const hourlyRows = [];

    for (let hourIndex = 0; hourIndex < preparedHours.length; hourIndex += 1) {
      const hour = preparedHours[hourIndex];
      const solar = hour.solar;
      const poaResult = computePoaIrradiance(
        hour,
        tiltDeg,
        azimuthDeg,
        albedo,
        transpositionModel
      );
      const poaWm2 = poaResult.poaWm2;
      const cellTempC =
        hour.tempC + poaWm2 / (FAIMAN_U0 + FAIMAN_U1 * Math.max(0, hour.windMs));

      const referencePowerKw = (dcCapacityKwp * poaWm2) / 1000;
      const temperatureFactor = Math.max(
        0.1,
        1 - tempCoefficientPerC * (cellTempC - 25)
      );
      const temperatureAdjustedPowerKw = referencePowerKw * temperatureFactor;

      let dcAfterLossesKw;
      if (lossMode === 'composite') {
        dcAfterLossesKw = temperatureAdjustedPowerKw * factorComposite;
      } else {
        const afterSoilingKw = temperatureAdjustedPowerKw * factorSoiling;
        const afterMismatchKw = afterSoilingKw * factorMismatchDc;
        const afterLowIrradianceKw = afterMismatchKw * factorLowIrradiance;
        const afterReflectionKw = afterLowIrradianceKw * factorReflectionIam;
        dcAfterLossesKw = afterReflectionKw * factorAvailability;

        energyAfterSoilingKwh += afterSoilingKw;
        energyAfterMismatchKwh += afterMismatchKw;
        energyAfterLowIrradianceKwh += afterLowIrradianceKw;
        energyAfterReflectionKwh += afterReflectionKw;
        energyAfterAvailabilityKwh += dcAfterLossesKw;
      }
      if (lossMode === 'composite') {
        energyAfterCompositeKwh += dcAfterLossesKw;
      }

      const normalizedInverterInput = dcAfterLossesKw / acCapacityKw;
      const unclippedOutputRatio = evaluateInverterOutput(
        normalizedInverterInput,
        inverterCoefficients
      );
      const clippedOutputRatio = Math.min(1, unclippedOutputRatio);
      const unclippedAcKw = unclippedOutputRatio * acCapacityKw;
      const acBeforeLineKw = clippedOutputRatio * acCapacityKw;
      const netAcKw =
        lossMode === 'composite'
          ? acBeforeLineKw
          : acBeforeLineKw * factorAcTransformer;

      const hourlyClippingLossKw = Math.max(0, unclippedAcKw - acBeforeLineKw);
      const hourlyInverterLossKw = Math.max(0, dcAfterLossesKw - unclippedAcKw);

      energyReferenceKwh += referencePowerKw;
      energyAfterTemperatureKwh += temperatureAdjustedPowerKw;
      energyDcAfterLossesKwh += dcAfterLossesKw;
      energyUnclippedAcKwh += unclippedAcKw;
      energyAcBeforeLineKwh += acBeforeLineKw;
      energyNetKwh += netAcKw;
      clippingLossKwh += hourlyClippingLossKw;
      inverterLossKwh += hourlyInverterLossKw;

      totalGhiWh += hour.ghiWm2;
      totalPoaWh += poaWm2;
      totalTemperatureSum += hour.tempC;
      totalWindSum += hour.windMs;
      totalHours += 1;
      if (poaWm2 > peakPoaWm2) {
        peakPoaWm2 = poaWm2;
      }
      if (cellTempC > peakCellTempC) {
        peakCellTempC = cellTempC;
      }

      let localParts = null;
      if (collectMonthly || collectHourly) {
        localParts = getLocalDateParts(hour.utcMs, localOffsetHours);
      }

      if (collectMonthly) {
        const month = localParts.month;
        monthGhiWh[month] += hour.ghiWm2;
        monthPoaWh[month] += poaWm2;
        monthReferenceKwh[month] += referencePowerKw;
        monthNetKwh[month] += netAcKw;
        monthTemperatureSum[month] += hour.tempC;
        monthHours[month] += 1;

        const localHour = localParts.hour;
        typicalDayPoaSum[month][localHour] += poaWm2;
        typicalDayGhiSum[month][localHour] += hour.ghiWm2;
        typicalDayAcSum[month][localHour] += netAcKw;
        typicalDayCount[month][localHour] += 1;
      }

      if (collectHourly) {
        hourlyRows.push({
          utcMs: hour.utcMs,
          localTime: formatLocalDateTime(hour.utcMs, localOffsetHours),
          ghiWm2: hour.ghiWm2,
          dniWm2: hour.dniWm2,
          dhiWm2: hour.dhiWm2,
          poaWm2: poaWm2,
          tempC: hour.tempC,
          windMs: hour.windMs,
          cellTempC: cellTempC,
          dcPowerKw: dcAfterLossesKw,
          acPowerKw: netAcKw,
          acPowerPerKwpW: (netAcKw / dcCapacityKwp) * 1000
        });
      }
    }

    const annualGhiKwhM2 = totalGhiWh / 1000 / periodYears;
    const annualPoaKwhM2 = totalPoaWh / 1000 / periodYears;
    const annualNetEnergyKwh = energyNetKwh / periodYears;
    const annualReferenceEnergyKwh = energyReferenceKwh / periodYears;

    const equivalentHoursNet = annualNetEnergyKwh / dcCapacityKwp;
    const equivalentHoursGross = energyAfterTemperatureKwh / periodYears / dcCapacityKwp;
    const equivalentHoursReference = annualReferenceEnergyKwh / dcCapacityKwp;
    const equivalentHoursAcSide = annualNetEnergyKwh / acCapacityKw;
    const performanceRatio =
      energyReferenceKwh > 0 ? energyNetKwh / energyReferenceKwh : 0;
    const capacityFactor = equivalentHoursNet / 8760;
    const totalLossRate = 1 - performanceRatio;
    const nonTemperatureLossRate =
      energyAfterTemperatureKwh > 0 ? 1 - energyNetKwh / energyAfterTemperatureKwh : 0;
    const inverterWeightedEfficiency =
      energyDcAfterLossesKwh > 0 ? energyAcBeforeLineKwh / energyDcAfterLossesKwh : 0;
    const clippingLossRate =
      energyDcAfterLossesKwh > 0 ? clippingLossKwh / energyDcAfterLossesKwh : 0;
    const poaGainPct =
      totalGhiWh > 0 ? (totalPoaWh / totalGhiWh - 1) * 100 : 0;

    function toAnnualEquivalentHours(energyKwh) {
      return energyKwh / periodYears / dcCapacityKwp;
    }

    const lossBreakdown = [];
    function pushLossItem(key, label, deltaKwh) {
      lossBreakdown.push({
        key: key,
        label: label,
        deltaKwh: deltaKwh,
        deltaHours: toAnnualEquivalentHours(deltaKwh),
        percentOfReference:
          energyReferenceKwh > 0 ? (deltaKwh / energyReferenceKwh) * 100 : 0
      });
    }

    pushLossItem(
      'temperature',
      '温度修正',
      energyAfterTemperatureKwh - energyReferenceKwh
    );
    if (lossMode === 'composite') {
      pushLossItem(
        'composite',
        '综合折减',
        energyAfterCompositeKwh - energyAfterTemperatureKwh
      );
    } else {
      pushLossItem(
        'soiling',
        '污损与遮挡',
        energyAfterSoilingKwh - energyAfterTemperatureKwh
      );
      pushLossItem(
        'mismatchDc',
        '失配与直流线损',
        energyAfterMismatchKwh - energyAfterSoilingKwh
      );
      pushLossItem(
        'lowIrradiance',
        '低辐照与光谱',
        energyAfterLowIrradianceKwh - energyAfterMismatchKwh
      );
      pushLossItem(
        'reflectionIam',
        '入射角反射',
        energyAfterReflectionKwh - energyAfterLowIrradianceKwh
      );
      pushLossItem(
        'availability',
        '可利用率',
        energyAfterAvailabilityKwh - energyAfterReflectionKwh
      );
    }
    pushLossItem(
      'inverter',
      '逆变器效率',
      energyUnclippedAcKwh - energyDcAfterLossesKwh
    );
    pushLossItem(
      'clipping',
      '限发削峰',
      energyAcBeforeLineKwh - energyUnclippedAcKwh
    );
    if (lossMode !== 'composite') {
      pushLossItem(
        'acTransformer',
        '交流与升压线损',
        energyNetKwh - energyAcBeforeLineKwh
      );
    }

    const monthlyResults = [];
    if (collectMonthly) {
      for (let month = 1; month <= 12; month += 1) {
        const monthGhiKwhM2 = monthGhiWh[month] / 1000 / periodYears;
        const monthPoaKwhM2 = monthPoaWh[month] / 1000 / periodYears;
        const monthNetAnnualKwh = monthNetKwh[month] / periodYears;
        const monthReferenceAnnualKwh = monthReferenceKwh[month] / periodYears;
        monthlyResults.push({
          month: month,
          label: month + '月',
          hours: monthHours[month],
          ghiKwhM2: monthGhiKwhM2,
          poaKwhM2: monthPoaKwhM2,
          poaGainPct:
            monthGhiWh[month] > 0 ? (monthPoaWh[month] / monthGhiWh[month] - 1) * 100 : 0,
          avgTempC:
            monthHours[month] > 0 ? monthTemperatureSum[month] / monthHours[month] : 0,
          referenceKwh: monthReferenceAnnualKwh,
          netKwh: monthNetAnnualKwh,
          equivalentHours: monthNetAnnualKwh / dcCapacityKwp,
          performanceRatio:
            monthReferenceKwh[month] > 0
              ? monthNetKwh[month] / monthReferenceKwh[month]
              : 0,
          capacityFactor:
            monthHours[month] > 0
              ? monthNetKwh[month] / (dcCapacityKwp * monthHours[month])
              : 0
        });
      }
    }

    const typicalDayProfiles = [];
    if (collectMonthly) {
      for (let month = 1; month <= 12; month += 1) {
        const monthProfile = [];
        for (let localHour = 0; localHour < 24; localHour += 1) {
          const count = typicalDayCount[month][localHour];
          const averagePoaWm2 = count > 0 ? typicalDayPoaSum[month][localHour] / count : 0;
          const averageGhiWm2 = count > 0 ? typicalDayGhiSum[month][localHour] / count : 0;
          const averageAcKw = count > 0 ? typicalDayAcSum[month][localHour] / count : 0;
          monthProfile.push({
            hour: localHour,
            ghiWm2: averageGhiWm2,
            poaWm2: averagePoaWm2,
            acPowerKw: averageAcKw,
            acPowerPerKwpW: (averageAcKw / dcCapacityKwp) * 1000
          });
        }
        typicalDayProfiles.push({
          month: month,
          label: month + '月',
          hours: monthProfile
        });
      }
    }

    const sumLossDeltasKwh = lossBreakdown.reduce(function (sum, item) {
      return sum + item.deltaKwh;
    }, 0);
    const lossClosureResidualKwh =
      energyNetKwh - energyReferenceKwh - sumLossDeltasKwh;

    return {
      summary: {
        dcCapacityKwp: dcCapacityKwp,
        acCapacityKw: acCapacityKw,
        acDcRatio: acDcRatio,
        tiltDeg: tiltDeg,
        azimuthDeg: azimuthDeg,
        albedo: albedo,
        tempCoefficientPerC: tempCoefficientPerC,
        transpositionModel: transpositionModel,
        lossMode: lossMode,
        periodHours: totalHours,
        expectedHours: expectedHours,
        periodYears: periodYears,
        completeness: expectedHours > 0 ? Math.min(1, totalHours / expectedHours) : 1,
        annualNetEnergyKwh: annualNetEnergyKwh,
        annualReferenceEnergyKwh: annualReferenceEnergyKwh,
        annualGhiKwhM2: annualGhiKwhM2,
        annualPoaKwhM2: annualPoaKwhM2,
        poaGainPct: poaGainPct,
        equivalentHoursNet: equivalentHoursNet,
        equivalentHoursGross: equivalentHoursGross,
        equivalentHoursReference: equivalentHoursReference,
        equivalentHoursAcSide: equivalentHoursAcSide,
        performanceRatio: performanceRatio,
        capacityFactor: capacityFactor,
        totalLossRate: totalLossRate,
        nonTemperatureLossRate: nonTemperatureLossRate,
        inverterWeightedEfficiency: inverterWeightedEfficiency,
        clippingLossKwh: clippingLossKwh,
        clippingLossAnnualKwh: clippingLossKwh / periodYears,
        clippingLossRate: clippingLossRate,
        inverterLossKwh: inverterLossKwh,
        temperatureDeltaKwh:
          energyAfterTemperatureKwh - energyReferenceKwh,
        avgTempC: totalHours > 0 ? totalTemperatureSum / totalHours : 0,
        avgWindMs: totalHours > 0 ? totalWindSum / totalHours : 0,
        peakPoaWm2: peakPoaWm2,
        peakCellTempC: totalHours > 0 ? peakCellTempC : 0,
        lossBreakdown: lossBreakdown,
        lossClosureResidualKwh: lossClosureResidualKwh
      },
      monthly: monthlyResults,
      typicalDay: typicalDayProfiles,
      hourly: hourlyRows
    };
  }

  return {
    DEG_TO_RAD: DEG_TO_RAD,
    RAD_TO_DEG: RAD_TO_DEG,
    SOLAR_CONSTANT_WM2: SOLAR_CONSTANT_WM2,
    INVERTER_NOMINAL_EFFICIENCY: INVERTER_NOMINAL_EFFICIENCY,
    clampNumber: clampNumber,
    normalizeDegrees: normalizeDegrees,
    isLeapYear: isLeapYear,
    getDayOfYearFromUtcMs: getDayOfYearFromUtcMs,
    getLocalDateParts: getLocalDateParts,
    formatLocalDateTime: formatLocalDateTime,
    formatDateKeyFromUtcMs: formatDateKeyFromUtcMs,
    computeSolarPosition: computeSolarPosition,
    erbsDecompose: erbsDecompose,
    prepareWeatherSeries: prepareWeatherSeries,
    computePoaIrradiance: computePoaIrradiance,
    buildInverterCurveCoefficients: buildInverterCurveCoefficients,
    evaluateInverterOutput: evaluateInverterOutput,
    simulatePhotovoltaics: simulatePhotovoltaics
  };
});
