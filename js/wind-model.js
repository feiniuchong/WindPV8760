/*
 * WindPVsource 风资源模型
 * ----------------------------------------------------------------------------
 * 输入：SolarModel.prepareWeatherSeries 产出的逐时序列（含 wind100Ms、windDir100Deg、tempC）
 * 计算：
 *   - 100 m 风速统计、空气密度、风功率密度 WPD
 *   - Weibull 分布拟合（矩法 + Newton 迭代）
 *   - 16 方位风玫瑰（频率、能量占比、平均风速、平均 WPD）
 *   - 参考风电机组简化功率曲线、年发电量、等效小时与容量因子
 *   - 月度统计、风速频率直方图、功率曲线数据
 *
 * 风向约定：气象学“来向”，0° 为北，顺时针增加（90° 东、180° 南、270° 西）。
 */
(function (root, factory) {
  const windModelApi = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = windModelApi;
  }
  if (root) {
    root.WindModel = windModelApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MILLISECONDS_PER_HOUR = 3600000;
  const WIND_ROSE_NAMES = [
    '北', '北北东', '东北', '东北东', '东', '东南东', '东南', '南东南',
    '南', '南西南', '西南', '西南西', '西', '西北西', '西北', '北北西'
  ];
  const WIND_ROSE_ABBRS = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'
  ];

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

  /**
   * Lanczos 近似 Gamma 函数，用于 Weibull 矩估计。
   */
  function gammaFunction(z) {
    if (z < 0.5) {
      return Math.PI / (Math.sin(Math.PI * z) * gammaFunction(1 - z));
    }
    const coefficients = [
      0.99999999999980993,
      676.5203681218851,
      -1259.1392167224028,
      771.32342877765313,
      -176.61502916214059,
      12.507343278686905,
      -0.13857109526572012,
      9.9843695780195716e-6,
      1.5056327351493116e-7
    ];
    const shiftedZ = z - 1;
    let seriesSum = coefficients[0];
    const t = shiftedZ + 7.5;
    for (let index = 1; index < coefficients.length; index += 1) {
      seriesSum += coefficients[index] / (shiftedZ + index);
    }
    return (
      Math.sqrt(2 * Math.PI) *
      Math.pow(t, shiftedZ + 0.5) *
      Math.exp(-t) *
      seriesSum
    );
  }

  function computeAirDensity(tempC, elevationM) {
    const safeElevation = Number.isFinite(elevationM)
      ? clampNumber(elevationM, -500, 6000)
      : 0;
    const safeTempC = Number.isFinite(tempC) ? tempC : 15;
    const pressurePa = 101325 * Math.pow(1 - 2.25577e-5 * safeElevation, 5.25588);
    const temperatureK = Math.max(180, safeTempC + 273.15);
    return clampNumber(pressurePa / (287.05 * temperatureK), 0.7, 1.5);
  }

  function computeWindPowerDensity(windSpeedMs, airDensity) {
    if (!Number.isFinite(windSpeedMs) || windSpeedMs <= 0) {
      return 0;
    }
    return 0.5 * airDensity * Math.pow(windSpeedMs, 3);
  }

  /**
   * 用均值与标准差做 Weibull 矩估计：
   *   Γ(1+2/k) / Γ(1+1/k)² = 1 + (σ/μ)²
   */
  function fitWeibull(meanWindMs, standardDeviationMs) {
    if (!Number.isFinite(meanWindMs) || meanWindMs <= 0) {
      return { k: null, c: null };
    }
    if (!Number.isFinite(standardDeviationMs) || standardDeviationMs <= 1e-6) {
      const fallbackK = 8;
      return {
        k: fallbackK,
        c: meanWindMs / gammaFunction(1 + 1 / fallbackK)
      };
    }
    const coefficientOfVariation = standardDeviationMs / meanWindMs;
    const targetRatio = 1 + coefficientOfVariation * coefficientOfVariation;
    let shapeK = clampNumber(
      Math.pow(coefficientOfVariation, -1.086),
      0.6,
      20
    );

    for (let iteration = 0; iteration < 40; iteration += 1) {
      const gamma1 = gammaFunction(1 + 1 / shapeK);
      const gamma2 = gammaFunction(1 + 2 / shapeK);
      const functionValue = gamma2 / (gamma1 * gamma1) - targetRatio;
      if (Math.abs(functionValue) < 1e-11) {
        break;
      }
      const step = 1e-4;
      const upperK = shapeK + step;
      const lowerK = shapeK - step;
      const upperValue =
        gammaFunction(1 + 2 / upperK) /
          Math.pow(gammaFunction(1 + 1 / upperK), 2) -
        targetRatio;
      const lowerValue =
        gammaFunction(1 + 2 / lowerK) /
          Math.pow(gammaFunction(1 + 1 / lowerK), 2) -
        targetRatio;
      const derivative = (upperValue - lowerValue) / (2 * step);
      if (!Number.isFinite(derivative) || Math.abs(derivative) < 1e-12) {
        break;
      }
      const nextK = clampNumber(shapeK - functionValue / derivative, 0.4, 30);
      if (Math.abs(nextK - shapeK) < 1e-9) {
        shapeK = nextK;
        break;
      }
      shapeK = nextK;
    }

    return {
      k: shapeK,
      c: meanWindMs / gammaFunction(1 + 1 / shapeK)
    };
  }

  function weibullCdf(windSpeedMs, shapeK, scaleC) {
    if (!Number.isFinite(windSpeedMs) || windSpeedMs <= 0 || !shapeK || !scaleC) {
      return 0;
    }
    return 1 - Math.exp(-Math.pow(windSpeedMs / scaleC, shapeK));
  }

  function turbinePowerKw(windSpeedMs, turbineConfig) {
    const ratedPowerKw = turbineConfig.ratedPowerMw * 1000;
    const cutInMs = turbineConfig.cutInMs;
    const ratedMs = turbineConfig.ratedMs;
    const cutOutMs = turbineConfig.cutOutMs;
    if (
      !Number.isFinite(windSpeedMs) ||
      windSpeedMs < cutInMs ||
      windSpeedMs >= cutOutMs
    ) {
      return 0;
    }
    if (windSpeedMs >= ratedMs) {
      return ratedPowerKw;
    }
    const cubicFraction =
      (Math.pow(windSpeedMs, 3) - Math.pow(cutInMs, 3)) /
      Math.max(1e-6, Math.pow(ratedMs, 3) - Math.pow(cutInMs, 3));
    return ratedPowerKw * clampNumber(cubicFraction, 0, 1);
  }

  function getWindSectorIndex(directionDeg) {
    const normalized = normalizeDegrees(directionDeg);
    return Math.floor(((normalized + 11.25) % 360) / 22.5);
  }

  function getDominantSector(sectorCounts, sectorV3Sums) {
    let bestIndex = -1;
    let bestCount = 0;
    let bestV3 = -1;
    for (let index = 0; index < 16; index += 1) {
      const count = sectorCounts[index] || 0;
      const v3 = sectorV3Sums[index] || 0;
      if (count > bestCount || (count === bestCount && count > 0 && v3 > bestV3)) {
        bestIndex = index;
        bestCount = count;
        bestV3 = v3;
      }
    }
    if (bestIndex === -1) {
      return null;
    }
    return {
      index: bestIndex,
      centerDeg: bestIndex * 22.5,
      name: WIND_ROSE_NAMES[bestIndex],
      abbreviation: WIND_ROSE_ABBRS[bestIndex],
      label: WIND_ROSE_NAMES[bestIndex] + '（' + WIND_ROSE_ABBRS[bestIndex] + '）'
    };
  }

  function formatLocalDateTime(utcMs, offsetHours) {
    const shiftedDate = new Date(utcMs + offsetHours * MILLISECONDS_PER_HOUR);
    const padTwoDigits = function (value) {
      return String(value).padStart(2, '0');
    };
    return (
      shiftedDate.getUTCFullYear() +
      '-' +
      padTwoDigits(shiftedDate.getUTCMonth() + 1) +
      '-' +
      padTwoDigits(shiftedDate.getUTCDate()) +
      ' ' +
      padTwoDigits(shiftedDate.getUTCHours()) +
      ':' +
      padTwoDigits(shiftedDate.getUTCMinutes())
    );
  }

  function getLocalMonth(utcMs, offsetHours) {
    return new Date(utcMs + offsetHours * MILLISECONDS_PER_HOUR).getUTCMonth() + 1;
  }

  /**
   * 风资源主模拟。
   *
   * config:
   *   ratedPowerMw, rotorDiameterM, cutInMs, ratedMs, cutOutMs, lossRate,
   *   hubHeightM（固定 100）, elevationM, localOffsetHours, periodYears, expectedHours,
   *   hasWind100, hasWindDirection, collectMonthly（默认 true）, collectHourly（默认 true）
   */
  function simulateWind(preparedHours, config) {
    if (!preparedHours || preparedHours.length === 0) {
      throw new Error('没有可用于风资源计算的逐时气象数据');
    }
    if (config && config.hasWind100 === false) {
      throw new Error('当前数据不含 100 米风速，无法进行风资源分析。');
    }

    const ratedPowerMw = Math.max(0.05, config.ratedPowerMw || 5);
    const ratedPowerKw = ratedPowerMw * 1000;
    const rotorDiameterM = Math.max(10, config.rotorDiameterM || 160);
    const cutInMs = Math.max(0.5, config.cutInMs || 3);
    const ratedMs = Math.max(cutInMs + 0.5, config.ratedMs || 11.5);
    const cutOutMs = Math.max(ratedMs + 1, config.cutOutMs || 25);
    const lossRate = clampNumber(
      config.lossRate === undefined ? 0.12 : config.lossRate,
      0,
      0.8
    );
    const hubHeightM = 100;
    const elevationM = Number.isFinite(config.elevationM) ? config.elevationM : 0;
    const localOffsetHours = config.localOffsetHours || 0;
    const periodYears = Math.max(config.periodYears || 1, 0.01);
    const expectedHours = config.expectedHours || preparedHours.length;
    const hasWindDirection = config.hasWindDirection !== false;
    const collectMonthly = config.collectMonthly !== false;
    const collectHourly = config.collectHourly !== false;

    const turbineConfig = {
      ratedPowerMw: ratedPowerMw,
      rotorDiameterM: rotorDiameterM,
      cutInMs: cutInMs,
      ratedMs: ratedMs,
      cutOutMs: cutOutMs
    };

    let totalHours = 0;
    let sumWindSpeed = 0;
    let sumWindSpeedSquared = 0;
    let sumWindSpeedCubed = 0;
    let sumWpd = 0;
    let sumAirDensity = 0;
    let sumTempC = 0;
    let maxWindMs = 0;
    let belowCutInHours = 0;
    let totalGrossEnergyKwh = 0;
    let totalNetEnergyKwh = 0;
    let validDirectionHours = 0;
    let validDirectionV3Sum = 0;

    const sectorCounts = new Array(16).fill(0);
    const sectorSpeedSums = new Array(16).fill(0);
    const sectorV3Sums = new Array(16).fill(0);
    const sectorWpdSums = new Array(16).fill(0);

    const histogramCounts = new Array(30).fill(0);
    const monthHours = new Array(13).fill(0);
    const monthSpeedSums = new Array(13).fill(0);
    const monthV3Sums = new Array(13).fill(0);
    const monthWpdSums = new Array(13).fill(0);
    const monthGrossKwh = new Array(13).fill(0);
    const monthNetKwh = new Array(13).fill(0);
    const monthBelowCutIn = new Array(13).fill(0);
    const monthSectorCounts = [];
    const monthSectorV3Sums = [];
    for (let monthIndex = 0; monthIndex <= 12; monthIndex += 1) {
      monthSectorCounts.push(new Array(16).fill(0));
      monthSectorV3Sums.push(new Array(16).fill(0));
    }

    const windHourly = [];

    for (let hourIndex = 0; hourIndex < preparedHours.length; hourIndex += 1) {
      const hour = preparedHours[hourIndex];
      const windSpeedMs = Number.isFinite(hour.wind100Ms)
        ? Math.max(0, hour.wind100Ms)
        : 0;
      const airDensity = computeAirDensity(hour.tempC, elevationM);
      const wpdWm2 = computeWindPowerDensity(windSpeedMs, airDensity);
      const grossPowerKw = turbinePowerKw(windSpeedMs, turbineConfig);
      const netPowerKw = grossPowerKw * (1 - lossRate);
      const directionDeg = Number.isFinite(hour.windDir100Deg)
        ? normalizeDegrees(hour.windDir100Deg)
        : null;
      const windCubed = Math.pow(windSpeedMs, 3);

      totalHours += 1;
      sumWindSpeed += windSpeedMs;
      sumWindSpeedSquared += windSpeedMs * windSpeedMs;
      sumWindSpeedCubed += windCubed;
      sumWpd += wpdWm2;
      sumAirDensity += airDensity;
      sumTempC += Number.isFinite(hour.tempC) ? hour.tempC : 15;
      if (windSpeedMs > maxWindMs) {
        maxWindMs = windSpeedMs;
      }
      if (windSpeedMs < cutInMs) {
        belowCutInHours += 1;
      }
      totalGrossEnergyKwh += grossPowerKw;
      totalNetEnergyKwh += netPowerKw;

      const histogramIndex = Math.min(29, Math.max(0, Math.floor(windSpeedMs)));
      histogramCounts[histogramIndex] += 1;

      let sectorIndex = -1;
      if (directionDeg !== null && hasWindDirection) {
        sectorIndex = getWindSectorIndex(directionDeg);
        validDirectionHours += 1;
        validDirectionV3Sum += windCubed;
        sectorCounts[sectorIndex] += 1;
        sectorSpeedSums[sectorIndex] += windSpeedMs;
        sectorV3Sums[sectorIndex] += windCubed;
        sectorWpdSums[sectorIndex] += wpdWm2;
      }

      const month = getLocalMonth(hour.utcMs, localOffsetHours);
      if (collectMonthly) {
        monthHours[month] += 1;
        monthSpeedSums[month] += windSpeedMs;
        monthV3Sums[month] += windCubed;
        monthWpdSums[month] += wpdWm2;
        monthGrossKwh[month] += grossPowerKw;
        monthNetKwh[month] += netPowerKw;
        if (windSpeedMs < cutInMs) {
          monthBelowCutIn[month] += 1;
        }
        if (sectorIndex !== -1) {
          monthSectorCounts[month][sectorIndex] += 1;
          monthSectorV3Sums[month][sectorIndex] += windCubed;
        }
      }

      if (collectHourly) {
        windHourly.push({
          utcMs: hour.utcMs,
          localTime: formatLocalDateTime(hour.utcMs, localOffsetHours),
          wind100Ms: windSpeedMs,
          windDir100Deg: directionDeg,
          airDensity: airDensity,
          wpdWm2: wpdWm2,
          powerKw: netPowerKw
        });
      }
    }

    const meanWindMs = totalHours > 0 ? sumWindSpeed / totalHours : 0;
    const variance = Math.max(0, sumWindSpeedSquared / totalHours - meanWindMs * meanWindMs);
    const standardDeviationMs = Math.sqrt(variance);
    const meanWpdWm2 = totalHours > 0 ? sumWpd / totalHours : 0;
    const meanAirDensity = totalHours > 0 ? sumAirDensity / totalHours : 1.225;
    const avgTempC = totalHours > 0 ? sumTempC / totalHours : 15;
    const weibull = fitWeibull(meanWindMs, standardDeviationMs);
    const weibullWpdWm2 =
      weibull.k && weibull.c
        ? 0.5 * meanAirDensity * Math.pow(weibull.c, 3) * gammaFunction(1 + 3 / weibull.k)
        : 0;

    const windRose = [];
    for (let sectorIndex = 0; sectorIndex < 16; sectorIndex += 1) {
      const count = sectorCounts[sectorIndex];
      windRose.push({
        index: sectorIndex,
        name: WIND_ROSE_NAMES[sectorIndex],
        abbreviation: WIND_ROSE_ABBRS[sectorIndex],
        centerDeg: sectorIndex * 22.5,
        frequencyPct: validDirectionHours > 0 ? (count / validDirectionHours) * 100 : 0,
        energySharePct:
          validDirectionV3Sum > 0 ? (sectorV3Sums[sectorIndex] / validDirectionV3Sum) * 100 : 0,
        avgSpeedMs: count > 0 ? sectorSpeedSums[sectorIndex] / count : 0,
        avgWpdWm2: count > 0 ? sectorWpdSums[sectorIndex] / count : 0,
        hours: count
      });
    }

    const dominantSector = getDominantSector(sectorCounts, sectorV3Sums);
    const dominantDirection = dominantSector
      ? Object.assign({}, dominantSector, {
          sharePct:
            validDirectionHours > 0
              ? (sectorCounts[dominantSector.index] / validDirectionHours) * 100
              : 0
        })
      : null;

    const weibullHistogram = [];
    for (let binIndex = 0; binIndex < 30; binIndex += 1) {
      const binStart = binIndex;
      const binEnd = binIndex + 1;
      let weibullPct = 0;
      if (weibull.k && weibull.c) {
        weibullPct =
          (weibullCdf(binEnd, weibull.k, weibull.c) -
            weibullCdf(binStart, weibull.k, weibull.c)) *
          100;
      }
      weibullHistogram.push({
        binStart: binStart,
        binEnd: binEnd,
        center: binIndex + 0.5,
        observedPct: totalHours > 0 ? (histogramCounts[binIndex] / totalHours) * 100 : 0,
        weibullPct: weibullPct
      });
    }

    const powerCurve = [];
    for (let windSpeed = 0; windSpeed <= 30.0001; windSpeed += 0.5) {
      const roundedSpeed = Math.round(windSpeed * 10) / 10;
      powerCurve.push({
        windMs: roundedSpeed,
        powerMw: turbinePowerKw(roundedSpeed, turbineConfig) / 1000
      });
    }

    const annualGrossEnergyKwh = totalGrossEnergyKwh / periodYears;
    const annualNetEnergyKwh = totalNetEnergyKwh / periodYears;
    const equivalentHoursGross = annualGrossEnergyKwh / ratedPowerKw;
    const equivalentHoursNet = annualNetEnergyKwh / ratedPowerKw;
    const capacityFactor = equivalentHoursNet / 8760;
    const specificPowerWm2 =
      ratedPowerKw / (Math.PI * Math.pow(rotorDiameterM / 2, 2));

    const monthlyResults = [];
    if (collectMonthly) {
      for (let month = 1; month <= 12; month += 1) {
        const hours = monthHours[month];
        const monthGrossAnnualKwh = monthGrossKwh[month] / periodYears;
        const monthNetAnnualKwh = monthNetKwh[month] / periodYears;
        const monthDominant = getDominantSector(
          monthSectorCounts[month],
          monthSectorV3Sums[month]
        );
        monthlyResults.push({
          month: month,
          label: month + '月',
          hours: hours,
          avgSpeedMs: hours > 0 ? monthSpeedSums[month] / hours : 0,
          avgWpdWm2: hours > 0 ? monthWpdSums[month] / hours : 0,
          grossKwh: monthGrossAnnualKwh,
          netKwh: monthNetAnnualKwh,
          equivalentHours: monthNetAnnualKwh / ratedPowerKw,
          capacityFactor:
            hours > 0 ? monthNetKwh[month] / (ratedPowerKw * hours) : 0,
          effectiveHoursPct:
            hours > 0 ? ((hours - monthBelowCutIn[month]) / hours) * 100 : 0,
          dominantDirection: monthDominant
        });
      }
    }

    return {
      summary: {
        hubHeightM: hubHeightM,
        ratedPowerMw: ratedPowerMw,
        ratedPowerKw: ratedPowerKw,
        rotorDiameterM: rotorDiameterM,
        specificPowerWm2: specificPowerWm2,
        cutInMs: cutInMs,
        ratedMs: ratedMs,
        cutOutMs: cutOutMs,
        lossRate: lossRate,
        periodHours: totalHours,
        expectedHours: expectedHours,
        periodYears: periodYears,
        completeness: expectedHours > 0 ? Math.min(1, totalHours / expectedHours) : 1,
        meanWindMs: meanWindMs,
        standardDeviationMs: standardDeviationMs,
        meanWpdWm2: meanWpdWm2,
        weibullWpdWm2: weibullWpdWm2,
        meanAirDensity: meanAirDensity,
        avgTempC: avgTempC,
        maxWindMs: maxWindMs,
        belowCutInHours: belowCutInHours,
        effectiveHoursPct:
          totalHours > 0 ? ((totalHours - belowCutInHours) / totalHours) * 100 : 0,
        weibullK: weibull.k,
        weibullC: weibull.c,
        windDirectionAvailable: validDirectionHours > 0,
        dominantDirection: dominantDirection,
        annualGrossEnergyKwh: annualGrossEnergyKwh,
        annualNetEnergyKwh: annualNetEnergyKwh,
        equivalentHoursGross: equivalentHoursGross,
        equivalentHoursNet: equivalentHoursNet,
        capacityFactor: capacityFactor,
        totalLossRate: lossRate,
        windRose: windRose,
        weibullHistogram: weibullHistogram,
        powerCurve: powerCurve
      },
      monthly: monthlyResults,
      hourly: windHourly
    };
  }

  return {
    WIND_ROSE_NAMES: WIND_ROSE_NAMES,
    WIND_ROSE_ABBRS: WIND_ROSE_ABBRS,
    gammaFunction: gammaFunction,
    computeAirDensity: computeAirDensity,
    computeWindPowerDensity: computeWindPowerDensity,
    fitWeibull: fitWeibull,
    weibullCdf: weibullCdf,
    turbinePowerKw: turbinePowerKw,
    getWindSectorIndex: getWindSectorIndex,
    simulateWind: simulateWind
  };
});
