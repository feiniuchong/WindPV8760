/*
 * WindPVsource 应用控制器（V0.02）
 * ----------------------------------------------------------------------------
 * 页面：整体选址 / 光资源分析 / 风资源分析 / 导出数据
 * 负责：全局场址与数据源状态、腾讯地图选址、导入解析、光/风模型调用、结果渲染、
 *      图表联动、导出分组列顺序、异常处理与页面导航。
 */
(function () {
  'use strict';

  const $ = function (elementId) {
    return document.getElementById(elementId);
  };

  const $$ = function (selector, root) {
    return Array.from((root || document).querySelectorAll(selector));
  };

  const PAGE_DEFINITIONS = {
    site: { id: 'site', label: '整体选址' },
    solar: { id: 'solar', label: '光资源分析' },
    wind: { id: 'wind', label: '风资源分析' },
    export: { id: 'export', label: '导出数据' }
  };

  const DEFAULT_DC_CAPACITY_MW = 1.2;
  const DEFAULT_DC_AC_RATIO = 1.2;

  const SITE_PRESETS = {
    beijing: { id: 'beijing', name: '北京', label: '北京 · 华北温带季风', latitude: 39.9, longitude: 116.4 },
    shanghai: { id: 'shanghai', name: '上海', label: '上海 · 华东亚热带', latitude: 31.23, longitude: 121.47 },
    lhasa: { id: 'lhasa', name: '拉萨', label: '拉萨 · 青藏高原', latitude: 29.65, longitude: 91.1 },
    dunhuang: { id: 'dunhuang', name: '敦煌', label: '敦煌 · 甘西戈壁', latitude: 40.14, longitude: 94.66 },
    xining: { id: 'xining', name: '西宁', label: '西宁 · 西北高原', latitude: 36.62, longitude: 101.78 },
    urumqi: { id: 'urumqi', name: '乌鲁木齐', label: '乌鲁木齐 · 西北干旱', latitude: 43.83, longitude: 87.62 },
    guangzhou: { id: 'guangzhou', name: '广州', label: '广州 · 华南湿热', latitude: 23.13, longitude: 113.26 },
    harbin: { id: 'harbin', name: '哈尔滨', label: '哈尔滨 · 东北高纬', latitude: 45.8, longitude: 126.53 },
    zhangbei: { id: 'zhangbei', name: '张北', label: '张北 · 坝上高原风区', latitude: 41.16, longitude: 114.7 },
    dabancheng: { id: 'dabancheng', name: '达坂城', label: '达坂城 · 新疆山谷风区', latitude: 43.36, longitude: 88.31 },
    jiuquan: { id: 'jiuquan', name: '酒泉', label: '酒泉 · 河西走廊风区', latitude: 39.74, longitude: 98.51 },
    rudong: { id: 'rudong', name: '如东近海', label: '如东近海 · 江苏海上风区', latitude: 32.6, longitude: 121.3 }
  };

  const STATUS_ELEMENTS = {
    site: { lineId: 'siteStatusLine', textId: 'siteStatusText' },
    solar: { lineId: 'statusLine', textId: 'statusText' },
    wind: { lineId: 'windStatusLine', textId: 'windStatusText' },
    export: { lineId: 'exportStatusLine', textId: 'exportStatusText' }
  };

  const appState = {
    activePage: 'site',
    dataSourceId: 'openMeteo',
    lossMode: 'itemized',
    siteId: 'beijing',
    siteName: '北京',
    dataCache: new Map(),
    importedData: { solargis: null, meteonorm: null },
    dataInfo: null,
    solarContext: null,
    windContext: null,
    siteAssessment: null,
    exportBundle: null,
    selectedExportColumnKeys: new Set(ExportBuilder.DEFAULT_EXPORT_COLUMN_KEYS),
    priceOverrides: {
      gridPrice: ExportBuilder.DEFAULT_GRID_PRICE_YUAN_KWH,
      feedInPrice: ExportBuilder.DEFAULT_FEED_IN_PRICE_YUAN_KWH
    },
    selectedTypicalMonth: 7,
    optimizationResult: null,
    windRoseMode: 'frequency',
    isLoading: false,
    loadingScope: null,
    isOptimizing: false,
    hasCompletedFirstRun: false,
    mapInitialized: false,
    mapSourceId: (window.PVYIELD_MAP_SOURCE_DEFAULT || 'chinaVector')
  };

  /* --------------------------------------------------------------------------
   * 基础工具
   * -------------------------------------------------------------------------- */

  function clampNumber(value, minimumValue, maximumValue) {
    return Math.min(Math.max(value, minimumValue), maximumValue);
  }

  function parseNumberInput(elementId) {
    const element = $(elementId);
    if (!element) {
      return NaN;
    }
    const value = Number(String(element.value).trim());
    return Number.isFinite(value) ? value : NaN;
  }

  function formatNumber(value, digits) {
    const safeDigits = digits === undefined ? 0 : digits;
    if (!Number.isFinite(value)) {
      return '—';
    }
    return Number(value).toLocaleString('zh-CN', {
      minimumFractionDigits: safeDigits,
      maximumFractionDigits: safeDigits
    });
  }

  function formatInteger(value) {
    return formatNumber(value, 0);
  }

  function formatSignedNumber(value, digits) {
    const safeDigits = digits === undefined ? 1 : digits;
    const sign = value > 0 ? '+' : value < 0 ? '−' : '';
    return sign + formatNumber(Math.abs(value), safeDigits);
  }

  function formatDegrees(value) {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function formatCapacityShort(capacityMw) {
    const rounded = Math.round(capacityMw * 1000) / 1000;
    return rounded.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) + ' MWp';
  }

  function formatCoordinate(value, positiveLabel, negativeLabel) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    return Math.abs(value).toFixed(2) + '°' + (value >= 0 ? positiveLabel : negativeLabel);
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value).replace(
      /[&<>"']/g,
      function (character) {
        return {
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        }[character];
      }
    );
  }

  function nextFrame() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () {
        setTimeout(resolve, 0);
      });
    });
  }

  function formatDateKeyLocal(dateObject) {
    return (
      dateObject.getFullYear() +
      '-' +
      String(dateObject.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(dateObject.getDate()).padStart(2, '0')
    );
  }

  function addDaysToDateKey(dateKey, dayDelta) {
    const parts = dateKey.split('-').map(Number);
    const shiftedDate = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) + dayDelta * 86400000);
    return (
      shiftedDate.getUTCFullYear() +
      '-' +
      String(shiftedDate.getUTCMonth() + 1).padStart(2, '0') +
      '-' +
      String(shiftedDate.getUTCDate()).padStart(2, '0')
    );
  }

  function getPeriodDays(startDateKey, endDateKey) {
    const startParts = startDateKey.split('-').map(Number);
    const endParts = endDateKey.split('-').map(Number);
    return (
      Math.round(
        (Date.UTC(endParts[0], endParts[1] - 1, endParts[2]) -
          Date.UTC(startParts[0], startParts[1] - 1, startParts[2])) /
          86400000
      ) + 1
    );
  }

  function getLocalOffsetHours(longitudeDeg) {
    return clampNumber(Math.round(longitudeDeg / 15), -12, 14);
  }

  function formatOffsetHours(offsetHours) {
    const sign = offsetHours >= 0 ? '+' : '-';
    const absoluteValue = Math.abs(offsetHours);
    return 'UTC' + sign + String(absoluteValue).padStart(2, '0') + ':00';
  }

  function getLastCompleteYear() {
    return new Date().getFullYear() - 1;
  }

  function getQuickRange(rangeKey) {
    const lastYear = getLastCompleteYear();
    if (rangeKey === 'lastYear') {
      return {
        key: 'lastYear',
        startDate: lastYear + '-01-01',
        endDate: lastYear + '-12-31',
        label: lastYear + ' 完整年'
      };
    }
    if (rangeKey === 'yearBefore') {
      const year = lastYear - 1;
      return {
        key: 'yearBefore',
        startDate: year + '-01-01',
        endDate: year + '-12-31',
        label: year + ' 年'
      };
    }
    return {
      key: 'last3y',
      startDate: lastYear - 2 + '-01-01',
      endDate: lastYear + '-12-31',
      label: '近三年 ' + (lastYear - 2) + '–' + lastYear
    };
  }

  function normalizeAzimuth(azimuthDeg) {
    let normalized = ((azimuthDeg + 180) % 360 + 360) % 360 - 180;
    if (normalized === -180 && azimuthDeg > 0) {
      normalized = 180;
    }
    return normalized;
  }

  function describeAzimuth(azimuthDeg) {
    const az = ((azimuthDeg + 180) % 360 + 360) % 360 - 180;
    const absoluteAz = Math.abs(az);
    const absText = formatDegrees(absoluteAz);
    if (absoluteAz < 0.5) {
      return '正南';
    }
    if (Math.abs(absoluteAz - 180) < 0.5) {
      return '正北';
    }
    if (az > 0) {
      if (absoluteAz < 89.5) {
        return '正南偏西 ' + absText + '°';
      }
      if (absoluteAz <= 90.5) {
        return '正西';
      }
      return '正西偏北 ' + formatDegrees(absoluteAz - 90) + '°';
    }
    if (absoluteAz < 89.5) {
      return '正南偏东 ' + absText + '°';
    }
    if (absoluteAz <= 90.5) {
      return '正东';
    }
    return '正东偏北 ' + formatDegrees(absoluteAz - 90) + '°';
  }

  function describeAzimuthWithValue(azimuthDeg) {
    const normalized = Math.round(azimuthDeg * 10) / 10;
    const signText = normalized > 0 ? '+' : '';
    return describeAzimuth(normalized) + '（' + signText + formatDegrees(normalized) + '°）';
  }

  function formatEnergyDisplay(energyKwh) {
    if (!Number.isFinite(energyKwh)) {
      return { value: '—', unit: 'kWh' };
    }
    if (Math.abs(energyKwh) >= 1e8) {
      return { value: formatNumber(energyKwh / 1e8, 2), unit: '亿kWh' };
    }
    if (Math.abs(energyKwh) >= 1e4) {
      return { value: formatNumber(energyKwh / 1e4, 1), unit: '万kWh' };
    }
    return { value: formatNumber(energyKwh, 0), unit: 'kWh' };
  }

  function getSourceDefinition(sourceId) {
    return DataSources.DATA_SOURCE_DEFINITIONS[sourceId];
  }

  function getSelectedSourceId() {
    const checkedRadio = document.querySelector('input[name="dataSource"]:checked');
    return checkedRadio ? checkedRadio.value : 'openMeteo';
  }

  function getSiteName(siteInputs) {
    if (siteInputs.siteId && siteInputs.siteId !== 'custom' && SITE_PRESETS[siteInputs.siteId]) {
      return SITE_PRESETS[siteInputs.siteId].name;
    }
    return '自定义场址';
  }

  /* --------------------------------------------------------------------------
   * 读取输入与签名
   * -------------------------------------------------------------------------- */

  function readInputs() {
    const sitePresetValue = $('sitePreset').value;
    return {
      sitePreset: sitePresetValue,
      siteId: sitePresetValue === 'custom' ? 'custom' : sitePresetValue,
      latitude: parseNumberInput('latitude'),
      longitude: parseNumberInput('longitude'),
      startDate: $('startDate').value,
      endDate: $('endDate').value,
      sourceId: getSelectedSourceId(),
      dcCapacityMw: parseNumberInput('dcCapacityMw'),
      dcAcRatio: parseNumberInput('dcAcRatio'),
      tiltDeg: parseNumberInput('tiltDeg'),
      azimuthDeg: parseNumberInput('azimuthDeg'),
      albedo: parseNumberInput('albedo'),
      tempCoefficientPct: parseNumberInput('tempCoefficientPct'),
      transpositionModel: $('transpositionModel').value,
      lossMode: appState.lossMode,
      lossSoiling: parseNumberInput('lossSoiling'),
      lossMismatch: parseNumberInput('lossMismatch'),
      lossLowIrradiance: parseNumberInput('lossLowIrradiance'),
      lossIam: parseNumberInput('lossIam'),
      lossAvailability: parseNumberInput('lossAvailability'),
      lossAc: parseNumberInput('lossAc'),
      compositeLossRate: parseNumberInput('compositeLossRate'),
      windTurbinePreset: $('windTurbinePreset').value,
      windRatedMw: parseNumberInput('windRatedMw'),
      windRotorM: parseNumberInput('windRotorM'),
      windCutIn: parseNumberInput('windCutIn'),
      windRatedMs: parseNumberInput('windRatedMs'),
      windCutOut: parseNumberInput('windCutOut'),
      windLossRate: parseNumberInput('windLossRate')
    };
  }

  function computeDcCapacityKwp(inputs) {
    return Number.isFinite(inputs.dcCapacityMw) ? inputs.dcCapacityMw * 1000 : NaN;
  }

  function getImportOptions() {
    return {
      timestampMeaning: $('importTimestampMeaning').value,
      timeBasis: $('importTimeBasis').value,
      radiationUnit: $('importRadiationUnit').value
    };
  }

  function roundSignatureValue(value, digits) {
    if (!Number.isFinite(value)) {
      return null;
    }
    return Number(value.toFixed(digits === undefined ? 4 : digits));
  }

  function computeSiteSignature(inputs) {
    const localOffsetHours = getLocalOffsetHours(inputs.longitude);
    const sourceDefinition = getSourceDefinition(inputs.sourceId);
    const baseParts = [
      inputs.sourceId,
      roundSignatureValue(inputs.latitude, 4),
      roundSignatureValue(inputs.longitude, 4),
      localOffsetHours
    ];
    if (sourceDefinition && sourceDefinition.mode === 'import') {
      const importedEntry = appState.importedData[inputs.sourceId];
      if (!importedEntry) {
        return baseParts.concat(['no-file']).join('|');
      }
      return baseParts
        .concat([
          importedEntry.parsed.meta.startDate,
          importedEntry.parsed.meta.endDate,
          'v' + (importedEntry.version || 0),
          JSON.stringify(importedEntry.optionsUsed || {})
        ])
        .join('|');
    }
    return baseParts.concat([inputs.startDate, inputs.endDate]).join('|');
  }

  function computeSolarConfigSignature(inputs) {
    return JSON.stringify({
      dcCapacityMw: roundSignatureValue(inputs.dcCapacityMw, 4),
      dcAcRatio: roundSignatureValue(inputs.dcAcRatio, 4),
      tiltDeg: roundSignatureValue(inputs.tiltDeg, 2),
      azimuthDeg: roundSignatureValue(inputs.azimuthDeg, 2),
      albedo: roundSignatureValue(inputs.albedo, 4),
      tempCoefficientPct: roundSignatureValue(inputs.tempCoefficientPct, 3),
      transpositionModel: inputs.transpositionModel,
      lossMode: inputs.lossMode,
      lossSoiling: roundSignatureValue(inputs.lossSoiling, 3),
      lossMismatch: roundSignatureValue(inputs.lossMismatch, 3),
      lossLowIrradiance: roundSignatureValue(inputs.lossLowIrradiance, 3),
      lossIam: roundSignatureValue(inputs.lossIam, 3),
      lossAvailability: roundSignatureValue(inputs.lossAvailability, 3),
      lossAc: roundSignatureValue(inputs.lossAc, 3),
      compositeLossRate: roundSignatureValue(inputs.compositeLossRate, 3)
    });
  }

  function computeWindConfigSignature(inputs) {
    return JSON.stringify({
      ratedPowerMw: roundSignatureValue(inputs.windRatedMw, 3),
      rotorDiameterM: roundSignatureValue(inputs.windRotorM, 2),
      cutInMs: roundSignatureValue(inputs.windCutIn, 2),
      ratedMs: roundSignatureValue(inputs.windRatedMs, 2),
      cutOutMs: roundSignatureValue(inputs.windCutOut, 2),
      lossRatePct: roundSignatureValue(inputs.windLossRate, 3)
    });
  }

  function getCurrentSiteSignature() {
    return computeSiteSignature(readInputs());
  }

  function isSolarCurrent() {
    const context = appState.solarContext;
    if (!context) {
      return false;
    }
    const inputs = readInputs();
    return (
      context.siteSignature === computeSiteSignature(inputs) &&
      context.configSignature === computeSolarConfigSignature(inputs)
    );
  }

  function isWindCurrent() {
    const context = appState.windContext;
    if (!context) {
      return false;
    }
    const inputs = readInputs();
    return (
      context.siteSignature === computeSiteSignature(inputs) &&
      context.configSignature === computeWindConfigSignature(inputs)
    );
  }

  function isExportBundleCurrent() {
    const bundle = appState.exportBundle;
    if (!bundle) {
      return false;
    }
    const inputs = readInputs();
    return (
      bundle.siteSignature === computeSiteSignature(inputs) &&
      bundle.solarConfigSignature === computeSolarConfigSignature(inputs) &&
      bundle.windConfigSignature === computeWindConfigSignature(inputs)
    );
  }

  // 首页评估已完成时，用内存中已有的数据上下文直接构建导出包，不发起任何接口请求。
  function buildExportBundleFromCurrentContexts() {
    const inputs = readInputs();
    const siteSignature = computeSiteSignature(inputs);
    if (!appState.dataInfo || appState.dataInfo.signature !== siteSignature) {
      return null;
    }
    const solarContext = appState.solarContext;
    if (
      !solarContext ||
      solarContext.siteSignature !== siteSignature ||
      solarContext.configSignature !== computeSolarConfigSignature(inputs)
    ) {
      return null;
    }
    const windCandidate = appState.windContext;
    const windContext =
      windCandidate &&
      windCandidate.siteSignature === siteSignature &&
      windCandidate.configSignature === computeWindConfigSignature(inputs)
        ? windCandidate
        : null;
    const bundle = {
      inputs: inputs,
      siteName: getSiteName(inputs),
      dataInfo: appState.dataInfo,
      solarContext: solarContext,
      windContext: windContext,
      solarResult: solarContext.result,
      windResult: windContext ? windContext.result : null,
      siteSignature: siteSignature,
      solarConfigSignature: solarContext.configSignature,
      windConfigSignature: windContext ? windContext.configSignature : computeWindConfigSignature(inputs),
      generatedAt: new Date()
    };
    appState.exportBundle = bundle;
    // 导出包生成后立即刷新按钮可用状态，否则评估完成时被禁用的导出按钮不会恢复
    updateBusyUi();
    return bundle;
  }

  /* --------------------------------------------------------------------------
   * 校验
   * -------------------------------------------------------------------------- */

  function validateSiteInputs(inputs) {
    const fail = function (message, fieldId) {
      return { valid: false, message: message, fieldId: fieldId, page: 'site' };
    };
    if (!Number.isFinite(inputs.latitude) || inputs.latitude < -90 || inputs.latitude > 90) {
      return fail('纬度需为 -90° 至 90° 之间的数值。', 'latitude');
    }
    if (!Number.isFinite(inputs.longitude) || inputs.longitude < -180 || inputs.longitude > 180) {
      return fail('经度需为 -180° 至 180° 之间的数值。', 'longitude');
    }
    const sourceDefinition = getSourceDefinition(inputs.sourceId);
    if (!sourceDefinition) {
      return fail('请选择有效的气象数据源。', null);
    }
    if (sourceDefinition.mode === 'import' && !appState.importedData[inputs.sourceId]) {
      return fail('请先导入 ' + sourceDefinition.name + ' 的逐时数据文件，或点击“载入演示文件”。', null);
    }
    if (sourceDefinition.mode === 'live') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(inputs.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(inputs.endDate)) {
        return fail('请填写有效的开始日期与结束日期。', 'startDate');
      }
      if (inputs.startDate > inputs.endDate) {
        return fail('开始日期不能晚于结束日期。', 'startDate');
      }
      const todayKey = formatDateKeyLocal(new Date());
      const latestAllowedDate = addDaysToDateKey(todayKey, -1);
      if (inputs.endDate > latestAllowedDate) {
        return fail('在线数据存在发布延迟，结束日期最晚请选择昨天（' + latestAllowedDate + '）。', 'endDate');
      }
      const periodDays = getPeriodDays(inputs.startDate, inputs.endDate);
      if (periodDays > 366 * 5 + 1) {
        return fail('在线数据源单次最多计算 5 年，请缩短统计时段。', 'startDate');
      }
      if (inputs.sourceId === 'nasaPower' && inputs.startDate < '2001-01-01') {
        return fail('NASA POWER 逐小时数据最早从 2001-01-01 开始，请调整开始日期或改用 Open-Meteo。', 'startDate');
      }
    }
    return { valid: true };
  }

  function validateSolarInputs(inputs) {
    const fail = function (message, fieldId) {
      return { valid: false, message: message, fieldId: fieldId, page: 'solar' };
    };
    if (!Number.isFinite(inputs.dcCapacityMw) || inputs.dcCapacityMw < 0.01 || inputs.dcCapacityMw > 2000) {
      return fail('直流装机容量需在 0.01–2,000 MWp 之间。', 'dcCapacityMw');
    }
    if (!Number.isFinite(inputs.dcAcRatio) || inputs.dcAcRatio < 1 || inputs.dcAcRatio > 2.5) {
      return fail('容配比需在 1.00–2.50 之间。', 'dcAcRatio');
    }
    if (!Number.isFinite(inputs.tiltDeg) || inputs.tiltDeg < 0 || inputs.tiltDeg > 90) {
      return fail('组件倾角需在 0°–90° 之间。', 'tiltDeg');
    }
    if (!Number.isFinite(inputs.azimuthDeg) || inputs.azimuthDeg < -180 || inputs.azimuthDeg > 180) {
      return fail('组件方位角需在 -180°–180° 之间（0° 正南，西为正）。', 'azimuthDeg');
    }
    if (!Number.isFinite(inputs.albedo) || inputs.albedo < 0 || inputs.albedo > 0.9) {
      return fail('地面反照率需在 0–0.90 之间。', 'albedo');
    }
    if (!Number.isFinite(inputs.tempCoefficientPct) || inputs.tempCoefficientPct < 0.1 || inputs.tempCoefficientPct > 0.6) {
      return fail('功率温度系数需在 0.10–0.60 %/°C 之间。', 'tempCoefficientPct');
    }
    if (inputs.lossMode === 'itemized') {
      const lossEntries = [
        ['lossSoiling', inputs.lossSoiling, '污损与遮挡'],
        ['lossMismatch', inputs.lossMismatch, '失配与直流线损'],
        ['lossLowIrradiance', inputs.lossLowIrradiance, '低辐照与光谱'],
        ['lossIam', inputs.lossIam, '入射角反射 IAM'],
        ['lossAvailability', inputs.lossAvailability, '系统可利用率损失'],
        ['lossAc', inputs.lossAc, '交流与升压线损']
      ];
      for (let index = 0; index < lossEntries.length; index += 1) {
        const entry = lossEntries[index];
        if (!Number.isFinite(entry[1]) || entry[1] < 0 || entry[1] > 30) {
          return fail(entry[2] + '需在 0%–30% 之间。', entry[0]);
        }
      }
    } else if (!Number.isFinite(inputs.compositeLossRate) || inputs.compositeLossRate < 0 || inputs.compositeLossRate > 60) {
      return fail('综合折减率需在 0%–60% 之间。', 'compositeLossRate');
    }
    return { valid: true };
  }

  function validateWindInputs(inputs) {
    const fail = function (message, fieldId) {
      return { valid: false, message: message, fieldId: fieldId, page: 'wind' };
    };
    if (!Number.isFinite(inputs.windRatedMw) || inputs.windRatedMw < 0.5 || inputs.windRatedMw > 20) {
      return fail('单机容量需在 0.5–20 MW 之间。', 'windRatedMw');
    }
    if (!Number.isFinite(inputs.windRotorM) || inputs.windRotorM < 30 || inputs.windRotorM > 300) {
      return fail('叶轮直径需在 30–300 m 之间。', 'windRotorM');
    }
    if (!Number.isFinite(inputs.windCutIn) || inputs.windCutIn < 1 || inputs.windCutIn > 8) {
      return fail('切入风速需在 1–8 m/s 之间。', 'windCutIn');
    }
    if (!Number.isFinite(inputs.windRatedMs) || inputs.windRatedMs < 6 || inputs.windRatedMs > 20) {
      return fail('额定风速需在 6–20 m/s 之间。', 'windRatedMs');
    }
    if (!Number.isFinite(inputs.windCutOut) || inputs.windCutOut < 12 || inputs.windCutOut > 40) {
      return fail('切出风速需在 12–40 m/s 之间。', 'windCutOut');
    }
    if (inputs.windCutIn >= inputs.windRatedMs) {
      return fail('切入风速必须小于额定风速。', 'windCutIn');
    }
    if (inputs.windRatedMs >= inputs.windCutOut) {
      return fail('额定风速必须小于切出风速。', 'windRatedMs');
    }
    if (!Number.isFinite(inputs.windLossRate) || inputs.windLossRate < 0 || inputs.windLossRate > 60) {
      return fail('风电综合折减率需在 0%–60% 之间。', 'windLossRate');
    }
    return { valid: true };
  }

  function handleValidationError(validation) {
    showToast(validation.message, 'error');
    const scope = validation.page || appState.activePage;
    setPageStatus(scope, 'error', validation.message);
    if (validation.page && validation.page !== appState.activePage) {
      navigateTo(validation.page, { skipActivation: true });
    }
    $$('.is-invalid').forEach(function (element) {
      element.classList.remove('is-invalid');
    });
    if (validation.fieldId) {
      const fieldElement = $(validation.fieldId);
      if (fieldElement) {
        fieldElement.classList.add('is-invalid');
        const pane = fieldElement.closest('.step-pane');
        if (pane && pane.id === 'paneLoss') {
          setActiveSolarStep('loss');
        } else if (pane && pane.id === 'paneArray') {
          setActiveSolarStep('array');
        }
        fieldElement.focus();
        fieldElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  /* --------------------------------------------------------------------------
   * 数据准备与缓存
   * -------------------------------------------------------------------------- */

  function getCacheKey(inputs, localOffsetHours) {
    return [
      inputs.sourceId,
      inputs.latitude.toFixed(4),
      inputs.longitude.toFixed(4),
      inputs.startDate,
      inputs.endDate,
      localOffsetHours
    ].join('|');
  }

  function storeCacheEntry(cacheKey, cacheValue) {
    if (appState.dataCache.size >= 4) {
      const oldestKey = appState.dataCache.keys().next().value;
      appState.dataCache.delete(oldestKey);
    }
    appState.dataCache.set(cacheKey, cacheValue);
  }

  function buildImportedMeta(sourceId, importedEntry, inputs) {
    const sourceDefinition = getSourceDefinition(sourceId);
    const parsedMeta = importedEntry.parsed.meta;
    const localOffsetHours = getLocalOffsetHours(inputs.longitude);
    return Object.assign({}, parsedMeta, {
      sourceId: sourceId,
      sourceName: sourceDefinition.name,
      datasetName: sourceDefinition.datasetName,
      resolution: sourceDefinition.resolution,
      gridLatitude: inputs.latitude,
      gridLongitude: inputs.longitude,
      elevationM: null,
      timezoneNote: '按经度当地标准时 ' + formatOffsetHours(localOffsetHours),
      requestUrl: null,
      retrievedAt: null,
      isDemoSample: importedEntry.isDemoSample,
      sampleDescription: importedEntry.sampleDescription,
      fileName: importedEntry.fileName,
      sourceLabel: importedEntry.sourceLabel,
      importedAt: importedEntry.importedAt,
      hasWind100: parsedMeta.hasWind100 !== false,
      hasWindDirection: parsedMeta.hasWindDirection !== false
    });
  }

  function reparseImportedEntry(sourceId, importedEntry, inputs) {
    const localOffsetHours = getLocalOffsetHours(inputs.longitude);
    const importOptions = getImportOptions();
    const parsed = DataImporter.parseFileContent(importedEntry.fileName, importedEntry.text, {
      localOffsetHours: localOffsetHours,
      timestampMeaning: importOptions.timestampMeaning,
      timeBasis: importOptions.timeBasis,
      radiationUnit: importOptions.radiationUnit,
      isDemoSample: importedEntry.isDemoSample,
      sampleDescription: importedEntry.sampleDescription
    });
    importedEntry.parsed = parsed;
    importedEntry.localOffsetHoursUsed = localOffsetHours;
    importedEntry.optionsUsed = importOptions;
    importedEntry.version = (importedEntry.version || 0) + 1;
    return importedEntry;
  }

  async function ensurePreparedData(inputs, onStatus) {
    const notify = typeof onStatus === 'function' ? onStatus : function () {};
    const sourceDefinition = getSourceDefinition(inputs.sourceId);
    const localOffsetHours = getLocalOffsetHours(inputs.longitude);
    const signature = computeSiteSignature(inputs);

    if (sourceDefinition.mode === 'import') {
      const importedEntry = appState.importedData[inputs.sourceId];
      if (!importedEntry) {
        const importError = new Error('请先导入 ' + sourceDefinition.name + ' 数据文件，或点击“载入演示文件”。');
        importError.code = 'NEED_IMPORT';
        throw importError;
      }
      if (
        importedEntry.localOffsetHoursUsed !== localOffsetHours ||
        JSON.stringify(importedEntry.optionsUsed) !== JSON.stringify(getImportOptions())
      ) {
        reparseImportedEntry(inputs.sourceId, importedEntry, inputs);
        renderFileInfo(inputs.sourceId);
      }
      const prepared = SolarModel.prepareWeatherSeries(importedEntry.parsed.records, {
        latitudeDeg: inputs.latitude,
        longitudeDeg: inputs.longitude
      });
      return {
        hours: prepared.hours,
        meta: buildImportedMeta(inputs.sourceId, importedEntry, inputs),
        periodYears: importedEntry.parsed.meta.periodYears,
        expectedHours: importedEntry.parsed.meta.expectedHours,
        localOffsetHours: localOffsetHours,
        localOffsetLabel: formatOffsetHours(localOffsetHours),
        derivedComponentsCount: prepared.derivedComponentsCount,
        sourceId: inputs.sourceId,
        fromCache: false,
        isImport: true,
        fileName: importedEntry.fileName,
        signature: signature
      };
    }

    const cacheKey = getCacheKey(inputs, localOffsetHours);
    if (appState.dataCache.has(cacheKey)) {
      const cachedEntry = appState.dataCache.get(cacheKey);
      appState.dataCache.delete(cacheKey);
      appState.dataCache.set(cacheKey, cachedEntry);
      return Object.assign({}, cachedEntry, { fromCache: true, signature: signature });
    }

    notify('正在获取 ' + sourceDefinition.name + ' 逐时气象数据…');
    await nextFrame();
    const fetchedData = await DataSources.fetchLiveWeather(inputs.sourceId, {
      latitude: inputs.latitude,
      longitude: inputs.longitude,
      startDate: inputs.startDate,
      endDate: inputs.endDate,
      localOffsetHours: localOffsetHours
    });
    notify('正在预处理太阳位置与 100 米风资源序列…');
    await nextFrame();
    const prepared = SolarModel.prepareWeatherSeries(fetchedData.records, {
      latitudeDeg: inputs.latitude,
      longitudeDeg: inputs.longitude
    });
    const preparedEntry = {
      hours: prepared.hours,
      meta: fetchedData.meta,
      periodYears: fetchedData.meta.periodYears,
      expectedHours: fetchedData.meta.expectedHours,
      localOffsetHours: localOffsetHours,
      localOffsetLabel: formatOffsetHours(localOffsetHours),
      derivedComponentsCount: prepared.derivedComponentsCount,
      sourceId: inputs.sourceId,
      fromCache: false,
      isImport: false,
      fileName: null,
      signature: signature
    };
    storeCacheEntry(cacheKey, preparedEntry);
    return Object.assign({}, preparedEntry, { fromCache: false });
  }

  /* --------------------------------------------------------------------------
   * 模型调用与上下文
   * -------------------------------------------------------------------------- */

  function buildSolarModelConfig(inputs, dataInfo, collectOptions) {
    const dcCapacityKwp = computeDcCapacityKwp(inputs);
    const config = {
      dcCapacityKwp: dcCapacityKwp,
      acDcRatio: inputs.dcAcRatio,
      tiltDeg: inputs.tiltDeg,
      azimuthDeg: inputs.azimuthDeg,
      albedo: inputs.albedo,
      tempCoefficientPerC: inputs.tempCoefficientPct / 100,
      transpositionModel: inputs.transpositionModel,
      lossMode: inputs.lossMode,
      lossRates: {
        soiling: inputs.lossSoiling / 100,
        mismatchDc: inputs.lossMismatch / 100,
        lowIrradiance: inputs.lossLowIrradiance / 100,
        reflectionIam: inputs.lossIam / 100,
        availability: inputs.lossAvailability / 100,
        acTransformer: inputs.lossAc / 100
      },
      compositeLossRate: inputs.compositeLossRate / 100,
      localOffsetHours: dataInfo.localOffsetHours,
      periodYears: dataInfo.periodYears,
      expectedHours: dataInfo.expectedHours,
      collectMonthly: true,
      collectHourly: true
    };
    if (collectOptions) {
      Object.assign(config, collectOptions);
    }
    return config;
  }

  function runSolarSimulation(inputs, dataInfo, collectOptions) {
    const config = buildSolarModelConfig(inputs, dataInfo, collectOptions);
    const result = SolarModel.simulatePhotovoltaics(dataInfo.hours, config);
    return { result: result, config: config };
  }

  function buildWindModelConfig(inputs, dataInfo, collectOptions) {
    const config = {
      ratedPowerMw: inputs.windRatedMw,
      rotorDiameterM: inputs.windRotorM,
      cutInMs: inputs.windCutIn,
      ratedMs: inputs.windRatedMs,
      cutOutMs: inputs.windCutOut,
      lossRate: inputs.windLossRate / 100,
      hubHeightM: 100,
      elevationM: Number.isFinite(dataInfo.meta.elevationM) ? dataInfo.meta.elevationM : 0,
      localOffsetHours: dataInfo.localOffsetHours,
      periodYears: dataInfo.periodYears,
      expectedHours: dataInfo.expectedHours,
      hasWind100: dataInfo.meta.hasWind100 !== false,
      hasWindDirection: dataInfo.meta.hasWindDirection !== false,
      collectMonthly: true,
      collectHourly: true
    };
    if (collectOptions) {
      Object.assign(config, collectOptions);
    }
    return config;
  }

  function runWindSimulation(inputs, dataInfo, collectOptions) {
    const config = buildWindModelConfig(inputs, dataInfo, collectOptions);
    const result = WindModel.simulateWind(dataInfo.hours, config);
    return { result: result, config: config };
  }

  function makeSolarContext(inputs, dataInfo, simulation, durationMs, fromCache) {
    return {
      result: simulation.result,
      config: simulation.config,
      inputs: inputs,
      dataInfo: dataInfo,
      siteName: getSiteName(inputs),
      siteSignature: dataInfo.signature,
      configSignature: computeSolarConfigSignature(inputs),
      durationMs: durationMs,
      fromCache: fromCache,
      completedAt: new Date()
    };
  }

  function makeWindContext(inputs, dataInfo, simulation, durationMs, fromCache) {
    return {
      result: simulation.result,
      config: simulation.config,
      inputs: inputs,
      dataInfo: dataInfo,
      siteName: getSiteName(inputs),
      siteSignature: dataInfo.signature,
      configSignature: computeWindConfigSignature(inputs),
      durationMs: durationMs,
      fromCache: fromCache,
      completedAt: new Date()
    };
  }

  function rebuildSiteAssessmentIfPossible() {
    const inputs = readInputs();
    const siteSignature = computeSiteSignature(inputs);
    const solarContext = appState.solarContext;
    const windContext = appState.windContext;
    if (!appState.dataInfo || appState.dataInfo.signature !== siteSignature) {
      return;
    }
    if (
      !solarContext ||
      solarContext.siteSignature !== siteSignature ||
      solarContext.configSignature !== computeSolarConfigSignature(inputs)
    ) {
      return;
    }
    if (
      !windContext ||
      windContext.siteSignature !== siteSignature ||
      windContext.configSignature !== computeWindConfigSignature(inputs)
    ) {
      return;
    }
    appState.siteAssessment = {
      siteSignature: siteSignature,
      solarConfigSignature: solarContext.configSignature,
      windConfigSignature: windContext.configSignature,
      dataInfo: appState.dataInfo,
      solarContext: solarContext,
      windContext: windContext,
      windError: null,
      durationMs: Math.max(solarContext.durationMs || 0, windContext.durationMs || 0),
      completedAt: new Date()
    };
    updateSiteContextStrips();
    renderSiteOverview();
  }

  /* --------------------------------------------------------------------------
   * 状态与提示
   * -------------------------------------------------------------------------- */

  function setPageStatus(scope, statusType, message) {
    const elements = STATUS_ELEMENTS[scope];
    if (!elements) {
      return;
    }
    const lineElement = $(elements.lineId);
    const textElement = $(elements.textId);
    if (lineElement) {
      lineElement.classList.remove('is-loading', 'is-success', 'is-error', 'is-pending');
      if (statusType) {
        lineElement.classList.add('is-' + statusType);
      }
    }
    if (textElement) {
      textElement.textContent = message;
    }
  }

  function setSiteStatus(statusType, message) {
    setPageStatus('site', statusType, message);
  }

  function setSolarStatus(statusType, message) {
    setPageStatus('solar', statusType, message);
  }

  function setWindStatus(statusType, message) {
    setPageStatus('wind', statusType, message);
  }

  function setExportStatus(statusType, message) {
    setPageStatus('export', statusType, message);
  }

  function showToast(message, type) {
    const container = $('toastContainer');
    const toastElement = document.createElement('div');
    toastElement.className = 'toast' + (type ? ' is-' + type : '');
    toastElement.textContent = message;
    while (container.children.length >= 3) {
      container.removeChild(container.firstElementChild);
    }
    container.appendChild(toastElement);
    setTimeout(function () {
      toastElement.classList.add('is-leaving');
      setTimeout(function () {
        if (toastElement.parentNode) {
          toastElement.parentNode.removeChild(toastElement);
        }
      }, 240);
    }, 4200);
  }

  function updateBusyUi() {
    const sourceDefinition = getSourceDefinition(appState.dataSourceId);
    const importMissing =
      sourceDefinition.mode === 'import' && !appState.importedData[appState.dataSourceId];
    const busy = appState.isLoading || appState.isOptimizing;

    const siteButton = $('btnSiteAssess');
    siteButton.disabled = busy || importMissing;
    siteButton.classList.toggle('is-loading', appState.isLoading && appState.loadingScope === 'site');
    $('btnSiteAssessText').textContent =
      appState.isLoading && appState.loadingScope === 'site'
        ? '正在评估…'
        : importMissing
          ? '请先导入数据文件'
          : '开始评估';

    const solarButton = $('btnAnalyze');
    solarButton.disabled = busy || importMissing;
    solarButton.classList.toggle('is-loading', appState.isLoading && appState.loadingScope === 'solar');
    $('btnAnalyzeText').textContent =
      appState.isLoading && appState.loadingScope === 'solar'
        ? '正在计算…'
        : importMissing
          ? '请先导入数据文件'
          : '开始计算';

    const windButton = $('btnWindAnalyze');
    windButton.disabled = busy || importMissing;
    windButton.classList.toggle('is-loading', appState.isLoading && appState.loadingScope === 'wind');
    $('btnWindAnalyzeText').textContent =
      appState.isLoading && appState.loadingScope === 'wind'
        ? '正在计算风资源…'
        : importMissing
          ? '请先导入数据文件'
          : '开始计算风资源';

    const optimizeButton = $('btnOptimize');
    optimizeButton.disabled = busy || importMissing;
    optimizeButton.classList.toggle('is-loading', appState.isOptimizing);
    $('btnOptimizeText').textContent = appState.isOptimizing
      ? '正在寻优倾角与方位角…'
      : '自动寻优倾角与方位角';

    const exportReady = Boolean(appState.exportBundle) && !busy;
    $('btnExportHourlyGrouped').disabled = !exportReady;
    $('btnExportSummaryGrouped').disabled = !exportReady;
  }

  /* --------------------------------------------------------------------------
   * 全局上下文显示与页面导航
   * -------------------------------------------------------------------------- */

  function getSourceDisplayName(sourceId) {
    const sourceDefinition = getSourceDefinition(sourceId);
    if (!sourceDefinition) {
      return '—';
    }
    const importedEntry = appState.importedData[sourceId];
    return sourceDefinition.shortName + (importedEntry && importedEntry.isDemoSample ? '（演示）' : '');
  }

  function getPeriodLabelForSite(inputs) {
    const sourceDefinition = getSourceDefinition(inputs.sourceId);
    if (sourceDefinition && sourceDefinition.mode === 'import') {
      const importedEntry = appState.importedData[inputs.sourceId];
      if (importedEntry) {
        const meta = importedEntry.parsed.meta;
        return meta.startDate.slice(0, 4) === meta.endDate.slice(0, 4)
          ? meta.startDate.slice(0, 4) + ' 年（导入）'
          : meta.startDate.slice(0, 4) + '–' + meta.endDate.slice(0, 4) + '（导入）';
      }
      return '待导入';
    }
    if (/^\d{4}/.test(inputs.startDate) && /^\d{4}/.test(inputs.endDate)) {
      const startYear = inputs.startDate.slice(0, 4);
      const endYear = inputs.endDate.slice(0, 4);
      return startYear === endYear ? startYear + ' 年' : startYear + '–' + endYear + ' 年';
    }
    return '—';
  }

  function updateGlobalContextUi() {
    const inputs = readInputs();
    const siteName = getSiteName(inputs);
    const coordsText =
      formatCoordinate(inputs.latitude, 'N', 'S') + ', ' + formatCoordinate(inputs.longitude, 'E', 'W');
    const sourceText = getSourceDisplayName(inputs.sourceId);
    const periodText = getPeriodLabelForSite(inputs);

    $('sidebarSiteName').textContent = siteName;
    $('sidebarSiteCoords').textContent = coordsText;
    $('sidebarSourceBadge').textContent = sourceText;
    $('sidebarPeriod').textContent = periodText;
    $('topbarSite').textContent = siteName + ' · ' + coordsText;
    $('topbarSource').textContent = sourceText;
    $('topbarPeriod').textContent = periodText;

    const mapBadge = $('mapCoordBadge');
    if (mapBadge) {
      mapBadge.textContent = coordsText;
    }
    updateSiteContextStrips();
  }

  function buildSiteContextStripHtml(options) {
    const settings = options || {};
    const inputs = readInputs();
    const siteName = getSiteName(inputs);
    const coordsText =
      formatCoordinate(inputs.latitude, 'N', 'S') + ', ' + formatCoordinate(inputs.longitude, 'E', 'W');
    const sourceText = getSourceDisplayName(inputs.sourceId);
    const periodText = getPeriodLabelForSite(inputs);
    const pieces = [
      '<span class="context-item"><strong>' + escapeHtml(siteName) + '</strong></span>',
      '<span class="context-sep">·</span>',
      '<span class="context-item">' + escapeHtml(coordsText) + '</span>',
      '<span class="context-sep">·</span>',
      '<span class="context-item">数据源 <strong>' + escapeHtml(sourceText) + '</strong></span>',
      '<span class="context-sep">·</span>',
      '<span class="context-item">时段 <strong>' + escapeHtml(periodText) + '</strong></span>'
    ];
    if (settings.extraText) {
      pieces.push('<span class="context-sep">·</span>');
      pieces.push('<span class="context-item context-note">' + escapeHtml(settings.extraText) + '</span>');
    }
    pieces.push('<button type="button" class="context-action" data-goto="site">修改选址 →</button>');
    return pieces.join('');
  }

  function updateSiteContextStrips() {
    const solarStrip = $('solarSiteContext');
    const windStrip = $('windSiteContext');
    const exportStrip = $('exportSiteContext');
    if (solarStrip) {
      solarStrip.innerHTML = buildSiteContextStripHtml({
        extraText: appState.solarContext ? '光资源参数已配置' : '等待计算'
      });
    }
    if (windStrip) {
      windStrip.innerHTML = buildSiteContextStripHtml({
        extraText: appState.windContext ? '100 m 轮毂高度' : '等待计算'
      });
    }
    if (exportStrip) {
      exportStrip.innerHTML = buildSiteContextStripHtml({
        extraText: appState.exportBundle ? '导出数据已准备' : '等待准备'
      });
    }
  }

  function navigateTo(pageId, options) {
    const settings = options || {};
    const pageDefinition = PAGE_DEFINITIONS[pageId];
    if (!pageDefinition) {
      return;
    }
    const previousPage = appState.activePage;
    appState.activePage = pageId;

    $$('.nav-item').forEach(function (navElement) {
      const isActive = navElement.getAttribute('data-page') === pageId;
      navElement.classList.toggle('is-active', isActive);
      if (isActive) {
        navElement.setAttribute('aria-current', 'page');
      } else {
        navElement.removeAttribute('aria-current');
      }
    });
    $$('.app-page').forEach(function (pageElement) {
      const isActive = pageElement.getAttribute('data-page') === pageId;
      pageElement.hidden = !isActive;
      pageElement.classList.toggle('is-active', isActive);
    });
    $('topbarPageName').textContent = pageDefinition.label;

    if (previousPage !== pageId) {
      PVCharts.disposeAll();
      PVWindCharts.disposeAll();
    }
    updateGlobalContextUi();

    if (settings.skipActivation) {
      return;
    }

    if (pageId === 'site') {
      if (appState.mapInitialized) {
        requestAnimationFrame(function () {
          MapPicker.resize();
        });
      }
      renderSiteOverview();
      updateMapBadgeAndMarker();
    } else if (pageId === 'solar') {
      activateSolarPage();
    } else if (pageId === 'wind') {
      activateWindPage();
    } else if (pageId === 'export') {
      activateExportPage();
    }
  }

  function activateSolarPage() {
    updateSiteContextStrips();
    if (isSolarCurrent()) {
      renderSolarResults(appState.solarContext);
      setSolarStatus(
        'success',
        '已载入评估结果 · ' +
          formatInteger(appState.solarContext.result.summary.periodHours) +
          ' 小时' +
          (appState.solarContext.dataInfo.isImport ? '（导入文件）' : '（缓存数据）')
      );
      return;
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      renderSolarPlaceholder(siteValidation.message, 'site');
      return;
    }
    if (appState.isLoading || appState.isOptimizing) {
      renderSolarSkeletonState();
      return;
    }
    renderSolarPlaceholder('尚未计算光资源结果，请点击「开始计算」获取数据并计算。', 'retry');
    setSolarStatus('idle', '等待手动计算 · 点击「开始计算」获取数据');
  }

  function activateWindPage() {
    updateSiteContextStrips();
    if (isWindCurrent()) {
      renderWindResults(appState.windContext);
      setWindStatus(
        'success',
        '已载入评估结果 · ' +
          formatInteger(appState.windContext.result.summary.periodHours) +
          ' 小时' +
          (appState.windContext.dataInfo.isImport ? '（导入文件）' : '（缓存数据）')
      );
      return;
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      renderWindPlaceholder(siteValidation.message, 'site');
      return;
    }
    if (appState.isLoading || appState.isOptimizing) {
      renderWindSkeletonState();
      return;
    }
    renderWindPlaceholder('尚未计算风资源结果，请点击「开始计算风资源」获取数据并计算。');
    setWindStatus('idle', '等待手动计算 · 点击「开始计算风资源」获取数据');
  }

  function activateExportPage() {
    updateSiteContextStrips();
    if (!isExportBundleCurrent() && appState.siteAssessment && !appState.isLoading && !appState.isOptimizing) {
      buildExportBundleFromCurrentContexts();
    }
    if (isExportBundleCurrent()) {
      renderExportPage(appState.exportBundle);
      const table = ExportBuilder.buildHourlyTable(appState.exportBundle);
      setExportStatus(
        'success',
        '已准备 ' + formatInteger(table.rows.length) + ' 行 · ' + table.columns.length +
          ' 列 · 时间 → 光资源（GHI）→ 风资源（100米处）→ 其他'
      );
      return;
    }
    if (appState.isLoading || appState.isOptimizing) {
      renderExportSkeleton();
      return;
    }
    renderExportPlaceholder('尚未进行资源评估。请先回到「整体选址」点击「开始评估」完成评估，再进入本页导出数据。');
    setExportStatus('idle', '尚未进行资源评估 · 请先在整体选址点击「开始评估」');
  }

  /* --------------------------------------------------------------------------
   * 场址页：地图、表单、导入与整体评估
   * -------------------------------------------------------------------------- */

  function updateLocalOffsetNote() {
    const longitude = parseNumberInput('longitude');
    if (!Number.isFinite(longitude)) {
      $('localOffsetNote').textContent = '统计时区：—';
      return;
    }
    $('localOffsetNote').textContent =
      '统计时区：' + formatOffsetHours(getLocalOffsetHours(longitude)) + '（按经度）';
  }

  function updateQuickChips() {
    const quickRanges = {
      lastYear: getQuickRange('lastYear'),
      last3y: getQuickRange('last3y'),
      yearBefore: getQuickRange('yearBefore')
    };
    $('quickLastYear').textContent = quickRanges.lastYear.label;
    $('quickLast3y').textContent = quickRanges.last3y.label;
    $('quickYearBefore').textContent = quickRanges.yearBefore.label;
    const startDate = $('startDate').value;
    const endDate = $('endDate').value;
    $$('.quick-chips .mini-chip').forEach(function (chipElement) {
      const range = quickRanges[chipElement.getAttribute('data-range')];
      chipElement.classList.toggle(
        'is-active',
        Boolean(range && range.startDate === startDate && range.endDate === endDate)
      );
    });
  }

  function applySitePreset(presetId, options) {
    const preset = SITE_PRESETS[presetId];
    if (preset) {
      appState.siteId = presetId;
      appState.siteName = preset.name;
      $('sitePreset').value = presetId;
      $('latitude').value = preset.latitude.toFixed(2);
      $('longitude').value = preset.longitude.toFixed(2);
    } else {
      appState.siteId = 'custom';
      appState.siteName = '自定义场址';
      $('sitePreset').value = 'custom';
    }
    updateLocalOffsetNote();
    updateMapBadgeAndMarker();
    scheduleMapRecenter(parseNumberInput('latitude'), parseNumberInput('longitude'));
    updateGlobalContextUi();
    if (!options || !options.skipSync) {
      handleSiteChanged();
    }
  }

  function syncSitePresetFromCoordinates() {
    const latitude = parseNumberInput('latitude');
    const longitude = parseNumberInput('longitude');
    let matchedPresetId = null;
    Object.keys(SITE_PRESETS).some(function (presetId) {
      const preset = SITE_PRESETS[presetId];
      if (Math.abs(preset.latitude - latitude) < 0.006 && Math.abs(preset.longitude - longitude) < 0.006) {
        matchedPresetId = presetId;
        return true;
      }
      return false;
    });
    if (matchedPresetId) {
      appState.siteId = matchedPresetId;
      appState.siteName = SITE_PRESETS[matchedPresetId].name;
      $('sitePreset').value = matchedPresetId;
    } else {
      appState.siteId = 'custom';
      appState.siteName = '自定义场址';
      $('sitePreset').value = 'custom';
    }
  }

  let mapRecenterTimer = null;

  function scheduleMapRecenter(latitude, longitude) {
    if (!appState.mapInitialized || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return;
    }
    clearTimeout(mapRecenterTimer);
    mapRecenterTimer = setTimeout(function () {
      MapPicker.recenter(latitude, longitude);
    }, 320);
  }

  function updateMapBadgeAndMarker() {
    const latitude = parseNumberInput('latitude');
    const longitude = parseNumberInput('longitude');
    const coordsText =
      formatCoordinate(latitude, 'N', 'S') + ', ' + formatCoordinate(longitude, 'E', 'W');
    if ($('mapCoordBadge')) {
      $('mapCoordBadge').textContent = coordsText;
    }
    if (appState.mapInitialized && Number.isFinite(latitude) && Number.isFinite(longitude)) {
      MapPicker.setMarker(latitude, longitude);
    }
  }

  function handleMapPick(latitude, longitude) {
    $('latitude').value = latitude.toFixed(4);
    $('longitude').value = longitude.toFixed(4);
    $('latitude').classList.remove('is-invalid');
    $('longitude').classList.remove('is-invalid');
    syncSitePresetFromCoordinates();
    updateMapBadgeAndMarker();
    updateLocalOffsetNote();
    updateGlobalContextUi();
    handleSiteChanged();
  }

  function handleMapStatus(statusType, message) {
    const statusText = $('mapStatusText');
    if (statusText) {
      statusText.textContent = message || (statusType === 'ready' ? '地图已就绪' : '地图未连接');
    }
    if (statusType === 'vector-fallback' && $('mapSourceSelect')) {
      $('mapSourceSelect').value = 'chinaVector';
      appState.mapSourceId = 'chinaVector';
      syncMapSourceUi();
      showToast(message || '在线底图不可用，已切换为中国简明矢量底板。', 'info');
    }
  }

  function handleMapSourceChange(sourceId) {
    appState.mapSourceId = sourceId;
    syncMapSourceUi();
  }

  function syncMapSourceUi() {
    const sourceId = appState.mapSourceId || 'chinaVector';
    const definition = MapPicker.MAP_SOURCE_DEFINITIONS[sourceId] || MapPicker.MAP_SOURCE_DEFINITIONS.chinaVector;
    const sourceSelect = $('mapSourceSelect');
    const sourceNote = $('mapSourceNote');
    const keyRow = $('mapKeyRow');
    const keyInput = $('mapKeyInput');
    const keyLabel = $('mapKeyLabel');
    const keyLink = $('mapKeyApplyLink');
    const sourceFoot = $('mapSourceFoot');
    const overlayHint = $('mapOverlayHint');

    if (sourceSelect) {
      sourceSelect.value = sourceId;
    }
    if (sourceNote) {
      sourceNote.textContent = definition.note;
    }
    if (keyRow) {
      const keyRequiredForOnline = sourceId === 'tianditu' || sourceId === 'amap';
      const tencentNeedsKey = sourceId === 'tencent' && !MapPicker.getConfiguredKey('tencent');
      keyRow.hidden = !(keyRequiredForOnline || tencentNeedsKey);
    }
    if (keyInput) {
      const placeholderMap = window.PVYIELD_MAP_KEY_PLACEHOLDERS || {};
      keyInput.placeholder = placeholderMap[sourceId] || '';
      keyInput.value = MapPicker.getConfiguredKey(sourceId);
    }
    if (keyLabel) {
      keyLabel.textContent = sourceId === 'tencent' ? '腾讯 Key（可选）' : '自有 Key';
    }
    if (keyLink) {
      const applyUrls = window.PVYIELD_MAP_KEY_APPLY_URLS || {};
      keyLink.href = applyUrls[sourceId] || 'https://lbs.tianditu.gov.cn/';
    }
    if (sourceFoot) {
      const footTextMap = {
        amapVector: '底图：高德矢量底图（GCJ-02 → WGS84 自动转换） · © 高德地图',
        amapSatellite: '底图：高德卫星影像 + 注记（GCJ-02 → WGS84 自动转换） · © 高德地图',
        chinaVector: '底图：中国简明矢量底板（WGS84 · 经纬网，不含国界）',
        tencent: '底图：腾讯地图（GCJ-02 → WGS84 自动转换）',
        tianditu: '底图：天地图（CGCS2000 / WGS84）',
        amap: '底图：高德地图 JS API（GCJ-02 → WGS84 自动转换）'
      };
      sourceFoot.textContent = footTextMap[sourceId] || footTextMap.amapVector;
    }
    if (overlayHint) {
      const hintTextMap = {
        amapVector: '点击地图拾取坐标 · 滚轮缩放 · 拖动平移 · 标准地图：高德地图',
        amapSatellite: '点击影像拾取坐标 · 滚轮缩放 · 拖动平移 · 卫星影像：高德地图',
        chinaVector: '点击经纬网或预置场址选点 · 缩放后拖动平移'
      };
      overlayHint.textContent =
        hintTextMap[sourceId] || '点击地图选点 · 滚轮缩放 · 拖动平移';
    }
  }

  function handleMapSourceSelectChange() {
    const sourceId = $('mapSourceSelect') ? $('mapSourceSelect').value : 'chinaVector';
    appState.mapSourceId = sourceId;
    syncMapSourceUi();
    const latitude = parseNumberInput('latitude');
    const longitude = parseNumberInput('longitude');
    MapPicker.setSource(sourceId, {
      latitude: Number.isFinite(latitude) ? latitude : (window.PVYIELD_DEFAULT_LATITUDE || 37.7),
      longitude: Number.isFinite(longitude) ? longitude : (window.PVYIELD_DEFAULT_LONGITUDE || 118.8),
      zoom: 3.4,
      allowFallback: true
    });
  }

  function handleApplyMapKey() {
    const sourceId = appState.mapSourceId || 'chinaVector';
    const keyValue = $('mapKeyInput') ? $('mapKeyInput').value.trim() : '';
    if (!keyValue || MapPicker.isPlaceholderKey(keyValue)) {
      showToast('请先填写在对应开放平台申请的自有 Key。', 'error');
      return;
    }
    MapPicker.setConfiguredKey(sourceId, keyValue);
    syncMapSourceUi();
    handleMapSourceSelectChange();
  }

  function initMap() {
    const latitude = parseNumberInput('latitude');
    const longitude = parseNumberInput('longitude');
    appState.mapInitialized = true;
    const defaultSource = window.PVYIELD_MAP_SOURCE_DEFAULT || 'chinaVector';
    appState.mapSourceId = defaultSource;
    syncMapSourceUi();
    MapPicker.init({
      containerId: 'siteMap',
      fallbackId: 'mapFallback',
      sourceId: defaultSource,
      presetSites: Object.values(SITE_PRESETS),
      latitude: Number.isFinite(latitude) ? latitude : (window.PVYIELD_DEFAULT_LATITUDE || 37.7),
      longitude: Number.isFinite(longitude) ? longitude : (window.PVYIELD_DEFAULT_LONGITUDE || 118.8),
      zoom: 3.4,
      onPick: handleMapPick,
      onStatus: handleMapStatus,
      onSourceChange: handleMapSourceChange
    });
    updateMapBadgeAndMarker();
  }

  function handleSiteChanged() {
    clearOptimizationResult();
    appState.dataInfo = null;
    appState.solarContext = null;
    appState.windContext = null;
    appState.siteAssessment = null;
    appState.exportBundle = null;
    updateLocalOffsetNote();
    updateQuickChips();
    updateMapBadgeAndMarker();
    updateGlobalContextUi();
    syncConfigSummary();
    syncWindConfigSummary();
    updateBusyUi();
    renderSiteOverview();
    if (appState.activePage === 'site') {
      setSiteStatus('pending', '场址或数据源已修改 · 点击“开始评估”更新结果');
    }
  }

  function renderFileInfo(sourceId) {
    const importedEntry = appState.importedData[sourceId];
    const fileInfoElement = $('fileInfo');
    const clearButton = $('btnClearImport');
    const demoNote = $('importDemoNote');
    if (!importedEntry) {
      fileInfoElement.hidden = true;
      fileInfoElement.innerHTML = '';
      clearButton.hidden = true;
      demoNote.textContent = '';
      return;
    }
    const parsedMeta = importedEntry.parsed.meta;
    const columnMap = parsedMeta.columnMap || {};
    const columnLabels = {
      ghi: 'GHI',
      dni: 'DNI',
      dhi: 'DHI',
      temp: 'TEMP',
      wind: 'WS',
      wind100: 'WS100M',
      windDir100: 'WD100M',
      rh: 'RH'
    };
    const mappedColumns = Object.keys(columnLabels)
      .filter(function (key) { return Boolean(columnMap[key]); })
      .map(function (key) { return columnLabels[key]; })
      .join(' / ');
    const warningText = importedEntry.isDemoSample
      ? '演示数据：' + importedEntry.sampleDescription
      : parsedMeta.warnings && parsedMeta.warnings.length
        ? parsedMeta.warnings[0]
        : '';
    fileInfoElement.innerHTML =
      '<div class="file-info-head">' +
      '<span class="file-info-name">' + escapeHtml(importedEntry.fileName) + '</span>' +
      '<span class="file-info-badge">' + escapeHtml(parsedMeta.format) + '</span>' +
      (importedEntry.isDemoSample ? '<span class="file-info-badge is-demo">演示文件</span>' : '') +
      '</div>' +
      '<div class="file-info-grid">' +
      '<span>时段 <strong>' + escapeHtml(parsedMeta.startDate) + ' → ' + escapeHtml(parsedMeta.endDate) + '</strong></span>' +
      '<span>记录 <strong>' + formatInteger(parsedMeta.rowCount) + ' 行 · 完整率 ' + formatNumber(parsedMeta.completeness * 100, 1) + '%</strong></span>' +
      '<span>列映射 <strong>' + escapeHtml(mappedColumns || 'GHI') + '</strong></span>' +
      '<span>辐照单位 <strong>' + (parsedMeta.radiationUnitFactor === 1000 ? 'kWh/m² → W/m²' : 'W/m²') + '</strong></span>' +
      '</div>' +
      (warningText ? '<div class="file-info-warning">' + escapeHtml(warningText) + '</div>' : '');
    fileInfoElement.hidden = false;
    clearButton.hidden = false;
    demoNote.textContent = importedEntry.isDemoSample ? '演示数据由 Open-Meteo 整理，非商业源实测' : '';
  }

  function showImportError(message) {
    const errorElement = $('importError');
    errorElement.textContent = message;
    errorElement.hidden = false;
  }

  function clearImportError() {
    const errorElement = $('importError');
    errorElement.textContent = '';
    errorElement.hidden = true;
  }

  function selectDataSource(sourceId, options) {
    const sourceDefinition = getSourceDefinition(sourceId);
    if (!sourceDefinition) {
      return;
    }
    appState.dataSourceId = sourceId;
    const radio = document.querySelector('input[name="dataSource"][value="' + sourceId + '"]');
    if (radio) {
      radio.checked = true;
    }
    $$('.source-card').forEach(function (cardElement) {
      cardElement.classList.toggle('is-selected', cardElement.getAttribute('data-source') === sourceId);
    });
    $('sourceDetail').innerHTML =
      escapeHtml(sourceDefinition.description) +
      ' <a href="' + escapeHtml(sourceDefinition.website) + '" target="_blank" rel="noopener noreferrer">官网 ↗</a>';
    const isImportSource = sourceDefinition.mode === 'import';
    $('importPanel').hidden = !isImportSource;
    if (isImportSource) {
      renderFileInfo(sourceId);
      clearImportError();
    }
    updateGlobalContextUi();
    updateBusyUi();
    syncConfigSummary();
    syncWindConfigSummary();
    if (!options || !options.silent) {
      handleSiteChanged();
      if (isImportSource && !appState.importedData[sourceId]) {
        setSiteStatus('idle', '已选择 ' + sourceDefinition.name + ' · 请导入逐时数据文件，或点击“载入演示文件”');
      }
    }
  }

  async function loadImportText(sourceId, fileName, text, meta) {
    const sourceDefinition = getSourceDefinition(sourceId);
    const longitude = parseNumberInput('longitude');
    const localOffsetHours = getLocalOffsetHours(Number.isFinite(longitude) ? longitude : 0);
    try {
      const importOptions = getImportOptions();
      const parsed = DataImporter.parseFileContent(fileName, text, {
        localOffsetHours: localOffsetHours,
        timestampMeaning: importOptions.timestampMeaning,
        timeBasis: importOptions.timeBasis,
        radiationUnit: importOptions.radiationUnit,
        isDemoSample: Boolean(meta.isDemoSample),
        sampleDescription: meta.sampleDescription || ''
      });
      appState.importedData[sourceId] = {
        fileName: fileName,
        text: text,
        sourceLabel: meta.sourceLabel || sourceDefinition.name + ' 文件',
        isDemoSample: Boolean(meta.isDemoSample),
        sampleDescription: meta.sampleDescription || '',
        importedAt: new Date().toISOString(),
        parsed: parsed,
        localOffsetHoursUsed: localOffsetHours,
        optionsUsed: importOptions,
        version: 1
      };
      clearImportError();
      renderFileInfo(sourceId);
      handleSiteChanged();
      showToast(meta.isDemoSample ? '演示文件已载入。' : '文件解析成功。', 'success');
      setSiteStatus('idle', '文件已解析 · 点击「开始评估」获取数据并计算');
    } catch (error) {
      const errorMessage = error && error.message ? error.message : '文件解析失败。';
      showImportError(errorMessage);
      showToast(errorMessage, 'error');
      setSiteStatus('error', '文件解析失败：' + errorMessage);
    }
  }

  async function handleFileObject(fileObject) {
    if (!fileObject) {
      return;
    }
    if (fileObject.size > 30 * 1024 * 1024) {
      const message = '文件超过 30 MB，请提供不超过 5 年逐小时数据的文件。';
      showImportError(message);
      showToast(message, 'error');
      return;
    }
    const sourceId = appState.dataSourceId;
    try {
      const text = await fileObject.text();
      await loadImportText(sourceId, fileObject.name, text, {
        isDemoSample: false,
        sampleDescription: ''
      });
    } catch (error) {
      const errorMessage = error && error.message ? error.message : '文件读取失败。';
      showImportError(errorMessage);
      showToast(errorMessage, 'error');
    }
  }

  function applySampleSiteContext() {
    clearOptimizationResult();
    applySitePreset('beijing', { skipSync: true });
    $('startDate').value = '2025-01-01';
    $('endDate').value = '2025-12-31';
    updateQuickChips();
    updateLocalOffsetNote();
    updateMapBadgeAndMarker();
  }

  async function loadSampleFile(sourceId) {
    applySampleSiteContext();
    await loadImportText(sourceId, sampleFile.fileName, sampleFile.text, {
      isDemoSample: sampleFile.demo,
      sampleDescription: sampleFile.description,
      sourceLabel: sampleFile.sourceLabel
    });
  }

  function loadSampleFileWithDemo(sourceId) {
    PVLazyLoader.loadSampleFiles(function () {
      loadSampleFile(sourceId);
    }, function (error) {
      showToast(error && error.message ? error.message : '演示文件加载失败。', 'error');
    });
  }

  function clearImportedData(sourceId) {
    appState.importedData[sourceId] = null;
    clearImportError();
    renderFileInfo(sourceId);
    handleSiteChanged();
    setSiteStatus('idle', '已清除导入文件，请重新导入或选择其他数据源。');
    showToast('已清除导入文件。', 'info');
  }

  async function reparseCurrentImportAndRefresh() {
    const sourceId = appState.dataSourceId;
    const importedEntry = appState.importedData[sourceId];
    if (!importedEntry) {
      return;
    }
    const inputs = readInputs();
    try {
      reparseImportedEntry(sourceId, importedEntry, inputs);
      clearImportError();
      renderFileInfo(sourceId);
      handleSiteChanged();
      setSiteStatus('idle', '导入设置已更新 · 点击「开始评估」重新计算');
    } catch (error) {
      const errorMessage = error && error.message ? error.message : '按新设置解析文件失败。';
      appState.importedData[sourceId] = null;
      renderFileInfo(sourceId);
      handleSiteChanged();
      showImportError(errorMessage);
      showToast(errorMessage, 'error');
      setSiteStatus('error', '文件解析失败：' + errorMessage);
    }
  }

  function focusImportPanel() {
    navigateTo('site', { skipActivation: true });
    renderSiteOverview();
    const importPanel = $('importPanel');
    if (!importPanel.hidden) {
      importPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('dropzone').focus();
    }
  }

  function isNetworkUnavailableError(error) {
    const message = error && error.message ? error.message : '';
    return (
      message.indexOf('无法连接数据服务') !== -1 ||
      message.indexOf('请求超时') !== -1 ||
      message.indexOf('Failed to fetch') !== -1
    );
  }

  function loadPreviewDemoFallback(callback) {
    PVLazyLoader.loadSampleFiles(function () {
      const sampleFile = DataSources.getSampleFileText('solargis');
      if (!sampleFile) {
        callback(false);
        return;
      }
      const notice = $('previewNotice');
      if (notice) {
        notice.hidden = false;
      }
      selectDataSource('solargis', { silent: true });
      applySampleSiteContext();
      loadImportText('solargis', sampleFile.fileName, sampleFile.text, {
        isDemoSample: sampleFile.demo,
        sampleDescription: sampleFile.description,
        sourceLabel: sampleFile.sourceLabel
      }).then(function () {
        callback(true);
      });
    }, function () {
      callback(false);
    });
  }

  function runSiteAssessment(options) {
    const runOptions = options || {};
    if (appState.isLoading || appState.isOptimizing) {
      return Promise.resolve();
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      handleValidationError(siteValidation);
      return Promise.resolve();
    }
    const solarValidation = validateSolarInputs(inputs);
    if (!solarValidation.valid) {
      handleValidationError(solarValidation);
      return Promise.resolve();
    }
    const windValidation = validateWindInputs(inputs);
    if (!windValidation.valid) {
      handleValidationError(windValidation);
      return Promise.resolve();
    }

    appState.isLoading = true;
    appState.loadingScope = 'site';
    updateBusyUi();
    $$('.is-invalid').forEach(function (element) {
      element.classList.remove('is-invalid');
    });
    const startedAt = performance.now();
    renderSiteOverview();
    setSiteStatus('loading', '正在准备整体选址评估…');

    return (async function () {
      try {
        const dataInfo = await ensurePreparedData(inputs, function (message) {
          setSiteStatus('loading', message);
        });
        setSiteStatus('loading', '正在计算光资源与 100 米风资源…');
        await nextFrame();
        const solarSimulation = runSolarSimulation(inputs, dataInfo);
        const solarContext = makeSolarContext(inputs, dataInfo, solarSimulation, 0, dataInfo.fromCache);
        let windContext = null;
        let windError = null;
        if (dataInfo.meta.hasWind100 === false) {
          windError = '当前数据不含 100 米风速，无法进行风资源分析。';
        } else {
          try {
            const windSimulation = runWindSimulation(inputs, dataInfo);
            windContext = makeWindContext(inputs, dataInfo, windSimulation, 0, dataInfo.fromCache);
          } catch (windSimulationError) {
            windError = windSimulationError && windSimulationError.message
              ? windSimulationError.message
              : '风资源计算失败。';
          }
        }
        const durationMs = performance.now() - startedAt;
        solarContext.durationMs = durationMs;
        if (windContext) {
          windContext.durationMs = durationMs;
        }
        appState.dataInfo = dataInfo;
        appState.solarContext = solarContext;
        appState.windContext = windContext;
        appState.siteAssessment = {
          siteSignature: dataInfo.signature,
          solarConfigSignature: solarContext.configSignature,
          windConfigSignature: computeWindConfigSignature(inputs),
          dataInfo: dataInfo,
          solarContext: solarContext,
          windContext: windContext,
          windError: windError,
          durationMs: durationMs,
          completedAt: new Date()
        };
        appState.exportBundle = null;
        appState.hasCompletedFirstRun = true;
        updateGlobalContextUi();
        updateSiteContextStrips();
        if (appState.activePage === 'site') {
          renderSiteOverview();
          setSiteStatus(
            'success',
            '评估完成 · ' + formatInteger(dataInfo.meta.expectedHours) + ' 小时 · ' +
              (durationMs / 1000).toFixed(2) + ' s' +
              (dataInfo.fromCache ? '（缓存数据）' : dataInfo.isImport ? '（导入文件）' : '（在线获取）')
          );
        }
        syncActivePageAfterBackgroundRun('site');
      } catch (error) {
        console.error(error);
        const errorMessage = error && error.message ? error.message : '整体选址评估失败。';
        const sourceDefinition = getSourceDefinition(inputs.sourceId);
        const canFallbackToDemo =
          sourceDefinition &&
          sourceDefinition.mode === 'live' &&
          isNetworkUnavailableError(error) &&
          (runOptions.initial || !appState.hasCompletedFirstRun);
        if (canFallbackToDemo) {
          appState.isLoading = false;
          appState.loadingScope = null;
          updateBusyUi();
          const fallbackLoaded = await new Promise(function (resolve) {
            loadPreviewDemoFallback(resolve);
          });
          if (fallbackLoaded) {
            return;
          }
        }
        appState.siteAssessment = null;
        if (appState.activePage === 'site') {
          renderSiteOverviewError(errorMessage);
          setSiteStatus('error', errorMessage);
        }
        if (sourceDefinition && sourceDefinition.mode === 'live' && isNetworkUnavailableError(error)) {
          showToast('当前环境无法访问外部气象接口，请改用 SolarGIS / Meteonorm 演示文件，或在本地打开 index.html 获取实时数据。', 'error');
        } else {
          showToast(errorMessage, 'error');
        }
        if (error && error.code === 'NEED_IMPORT') {
          focusImportPanel();
        }
      } finally {
        appState.isLoading = false;
        appState.loadingScope = null;
        updateBusyUi();
        syncConfigSummary();
        syncWindConfigSummary();
        if (appState.activePage === 'site' && appState.siteAssessment) {
          renderSiteOverview();
        }
        if (appState.activePage === 'site' && runOptions.scrollOnMobile && window.innerWidth <= 980) {
          $('siteOverview').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    })();
  }

  function syncActivePageAfterBackgroundRun(finishedScope) {
    if (appState.activePage === 'site') {
      if (finishedScope !== 'site') {
        renderSiteOverview();
      }
    } else if (appState.activePage === 'solar') {
      if (finishedScope !== 'solar' && isSolarCurrent()) {
        renderSolarResults(appState.solarContext);
      }
    } else if (appState.activePage === 'wind') {
      if (finishedScope !== 'wind' && isWindCurrent()) {
        renderWindResults(appState.windContext);
      }
    } else if (appState.activePage === 'export') {
      if (finishedScope !== 'export' && !appState.isLoading) {
        if (!isExportBundleCurrent() && appState.siteAssessment) {
          buildExportBundleFromCurrentContexts();
        }
        if (isExportBundleCurrent()) {
          renderExportPage(appState.exportBundle);
        } else {
          renderExportPlaceholder('尚未进行资源评估。请先回到「整体选址」点击「开始评估」完成评估，再进入本页导出数据。');
          setExportStatus('idle', '尚未进行资源评估 · 请先在整体选址点击「开始评估」');
        }
      }
    }
  }

  /* --------------------------------------------------------------------------
   * 场址资源概览渲染
   * -------------------------------------------------------------------------- */

  function buildSolarOverviewCard(context) {
    const summary = context.result.summary;
    const energyDisplay = formatEnergyDisplay(summary.annualNetEnergyKwh);
    return (
      '<article class="overview-card">' +
      '<div class="overview-card-head">' +
      '<div><span class="overview-kicker"><i class="overview-dot"></i>SOLAR · 光资源</span>' +
      '<h3>' + escapeHtml(context.siteName) + ' · 光伏等效利用小时</h3></div>' +
      '<span class="overview-badge">固定式 · ' + escapeHtml(formatCapacityShort(summary.dcCapacityKwp / 1000)) + '</span>' +
      '</div>' +
      '<div class="overview-primary"><strong>' + formatInteger(summary.equivalentHoursNet) + '</strong><span class="overview-unit">h/a</span><span class="overview-caption">净等效 · 年化 · PR ' + (summary.performanceRatio * 100).toFixed(1) + '%</span></div>' +
      '<div class="overview-metrics">' +
      '<div class="overview-metric"><span>年均 GHI</span><strong>' + formatInteger(summary.annualGhiKwhM2) + '<small>kWh/m²</small></strong></div>' +
      '<div class="overview-metric"><span>年均 GTI</span><strong>' + formatInteger(summary.annualPoaKwhM2) + '<small>kWh/m²</small></strong></div>' +
      '<div class="overview-metric"><span>斜面增益</span><strong>' + escapeHtml(formatSignedNumber(summary.poaGainPct, 1)) + '<small>%</small></strong></div>' +
      '</div>' +
      '<div class="overview-foot"><span>倾角 <strong>' + formatDegrees(summary.tiltDeg) + '°</strong> / ' + escapeHtml(describeAzimuth(summary.azimuthDeg)) + ' · 年上网电量 <strong>' + escapeHtml(energyDisplay.value) + ' ' + escapeHtml(energyDisplay.unit) + '</strong></span>' +
      '<button type="button" class="overview-link" data-goto="solar">进入光资源分析 →</button></div>' +
      '</article>'
    );
  }

  function buildWindOverviewCard(context, windError) {
    if (!context || windError) {
      return (
        '<article class="overview-card is-wind">' +
        '<div class="overview-card-head">' +
        '<div><span class="overview-kicker"><i class="overview-dot"></i>WIND · 100 m 风资源</span>' +
        '<h3>100 米风资源暂不可用</h3></div>' +
        '<span class="overview-badge">无风速数据</span>' +
        '</div>' +
        '<div class="overview-empty is-error"><strong>无法计算风资源</strong>' + escapeHtml(windError || '当前数据不含 100 米风速。') + '</div>' +
        '<div class="overview-foot"><span>可更换数据源，或导入包含 100 米/10 米风速的文件后重试。</span>' +
        '<button type="button" class="overview-link" data-goto="site">修改数据源 →</button></div>' +
        '</article>'
      );
    }
    const summary = context.result.summary;
    const energyDisplay = formatEnergyDisplay(summary.annualNetEnergyKwh);
    const dominant = summary.dominantDirection;
    return (
      '<article class="overview-card is-wind">' +
      '<div class="overview-card-head">' +
      '<div><span class="overview-kicker"><i class="overview-dot"></i>WIND · 100 m 风资源</span>' +
      '<h3>' + escapeHtml(context.siteName) + ' · 100 米风资源评估</h3></div>' +
      '<span class="overview-badge">参考机组 ' + formatNumber(summary.ratedPowerMw, 2) + ' MW</span>' +
      '</div>' +
      '<div class="overview-primary"><strong>' + formatInteger(summary.equivalentHoursNet) + '</strong><span class="overview-unit">h/a</span><span class="overview-caption">净等效小时 · 容量因子 ' + (summary.capacityFactor * 100).toFixed(1) + '%</span></div>' +
      '<div class="overview-metrics">' +
      '<div class="overview-metric"><span>年均风速（100 m）</span><strong>' + formatNumber(summary.meanWindMs, 2) + '<small>m/s</small></strong></div>' +
      '<div class="overview-metric"><span>平均风功率密度</span><strong>' + formatNumber(summary.meanWpdWm2, 1) + '<small>W/m²</small></strong></div>' +
      '<div class="overview-metric"><span>主导风向（来向）</span><strong>' + escapeHtml(dominant ? dominant.name + ' ' + dominant.abbreviation : '—') + '</strong></div>' +
      '</div>' +
      '<div class="overview-foot"><span>Weibull k=<strong>' + (summary.weibullK ? summary.weibullK.toFixed(2) : '—') + '</strong> / c=<strong>' + (summary.weibullC ? summary.weibullC.toFixed(2) : '—') + ' m/s</strong> · 年上网电量 <strong>' + escapeHtml(energyDisplay.value) + ' ' + escapeHtml(energyDisplay.unit) + '</strong></span>' +
      '<button type="button" class="overview-link" data-goto="wind">进入风资源分析 →</button></div>' +
      '</article>'
    );
  }

  function renderSiteOverview() {
    const container = $('siteOverview');
    if (!container) {
      return;
    }
    if (appState.isLoading && appState.loadingScope === 'site') {
      container.innerHTML =
        '<div class="overview-skeleton-grid"><div class="overview-skeleton"></div><div class="overview-skeleton"></div></div>';
      return;
    }
    const inputs = readInputs();
    const validation = validateSiteInputs(inputs);
    const assessment = appState.siteAssessment;
    const currentSignature = computeSiteSignature(inputs);
    if (!assessment || assessment.siteSignature !== currentSignature) {
      let message = '点击“开始评估”，一次获取光资源与 100 米风资源基础结论。';
      if (!validation.valid) {
        message = validation.message;
      }
      container.innerHTML =
        '<div class="overview-empty"><strong>等待整体选址评估</strong>' + escapeHtml(message) + '</div>';
      return;
    }
    const solarContext =
      appState.solarContext && isSolarCurrent() ? appState.solarContext : assessment.solarContext;
    const windContext =
      appState.windContext && isWindCurrent() ? appState.windContext : assessment.windContext;
    container.innerHTML =
      '<div class="overview-grid">' +
      buildSolarOverviewCard(solarContext) +
      buildWindOverviewCard(windContext, assessment.windError) +
      '</div>';
  }

  function renderSiteOverviewError(message) {
    const container = $('siteOverview');
    if (!container) {
      return;
    }
    container.innerHTML =
      '<div class="overview-empty is-error"><strong>整体选址评估未完成</strong>' +
      escapeHtml(message) +
      ' <button type="button" class="overview-link" id="btnRetrySite" style="margin-left:8px;">重试</button></div>';
  }

  /* --------------------------------------------------------------------------
   * 光伏参数同步
   * -------------------------------------------------------------------------- */

  function updateCapacitySummary() {
    const inputs = readInputs();
    const dcCapacityMw = inputs.dcCapacityMw;
    const acCapacityMw = dcCapacityMw / inputs.dcAcRatio;
    if ($('acCapacityText')) {
      $('acCapacityText').textContent =
        Number.isFinite(acCapacityMw) && acCapacityMw > 0 ? formatNumber(acCapacityMw, 2) + ' MW' : '—';
    }
  }

  function updateOrientationVisual() {
    const tiltDeg = parseNumberInput('tiltDeg');
    const azimuthDeg = parseNumberInput('azimuthDeg');
    const safeTilt = Number.isFinite(tiltDeg) ? clampNumber(tiltDeg, 0, 90) : 30;
    const safeAzimuth = Number.isFinite(azimuthDeg) ? clampNumber(azimuthDeg, -180, 180) : 0;
    const compassGroup = $('compassPanelGroup');
    if (compassGroup) {
      compassGroup.style.transform = 'rotate(' + safeAzimuth + 'deg)';
    }
    $('orientationMain').textContent = describeAzimuth(safeAzimuth) + ' · 倾角 ' + formatDegrees(safeTilt) + '°';
    $('orientationDesc').textContent =
      '组件朝向' + describeAzimuth(safeAzimuth) + '，倾角 ' + formatDegrees(safeTilt) + '°（0° 水平，90° 垂直）。';
    $('orientationAzTag').textContent = '方位角 ' + describeAzimuthWithValue(safeAzimuth);
  }

  function updateLossTotal() {
    if (appState.lossMode !== 'itemized') {
      return;
    }
    const percentages = [
      parseNumberInput('lossSoiling'),
      parseNumberInput('lossMismatch'),
      parseNumberInput('lossLowIrradiance'),
      parseNumberInput('lossIam'),
      parseNumberInput('lossAvailability'),
      parseNumberInput('lossAc')
    ];
    if (percentages.some(function (value) { return !Number.isFinite(value); })) {
      $('itemizedTotalText').textContent = '—';
      return;
    }
    let remainingFactor = 1;
    percentages.forEach(function (percentage) {
      remainingFactor *= 1 - clampNumber(percentage, 0, 100) / 100;
    });
    $('itemizedTotalText').textContent = formatNumber((1 - remainingFactor) * 100, 2) + '%';
  }

  function syncConfigSummary() {
    const inputs = readInputs();
    const sourceDefinition = getSourceDefinition(inputs.sourceId);
    const dcCapacityKwp = computeDcCapacityKwp(inputs);
    const capacityText =
      Number.isFinite(dcCapacityKwp) && dcCapacityKwp > 0 ? formatCapacityShort(dcCapacityKwp / 1000) : '—';
    const tiltText = Number.isFinite(inputs.tiltDeg) ? formatDegrees(inputs.tiltDeg) + '°' : '—';
    const azimuthText = Number.isFinite(inputs.azimuthDeg) ? describeAzimuth(inputs.azimuthDeg) : '—';
    const periodText = getPeriodLabelForSite(inputs);
    const summaryElement = $('configSummary');
    if (!summaryElement) {
      return;
    }
    summaryElement.innerHTML =
      '<span class="summary-pill">装机 <strong>' + escapeHtml(capacityText) + '</strong></span>' +
      '<span class="summary-pill">朝向 <strong>' + escapeHtml(tiltText + ' / ' + azimuthText) + '</strong></span>' +
      '<span class="summary-pill">数据 <strong>' + escapeHtml(sourceDefinition.shortName) + '</strong></span>' +
      '<span class="summary-pill">时段 <strong>' + escapeHtml(periodText) + '</strong></span>';
  }

  function syncLossModeUi() {
    $$('#lossModeSegmented .seg-btn').forEach(function (button) {
      button.classList.toggle('is-active', button.getAttribute('data-loss-mode') === appState.lossMode);
    });
    $('itemizedLossFields').hidden = appState.lossMode !== 'itemized';
    $('compositeLossFields').hidden = appState.lossMode !== 'composite';
    updateLossTotal();
  }

  function syncTiltInputs(source) {
    if (source === 'range') {
      $('tiltDeg').value = $('tiltRange').value;
    } else {
      const value = clampNumber(parseNumberInput('tiltDeg') || 0, 0, 90);
      $('tiltRange').value = String(value);
    }
    updateOrientationVisual();
  }

  function syncAzimuthInputs(source) {
    if (source === 'range') {
      $('azimuthDeg').value = $('azimuthRange').value;
    } else {
      const value = clampNumber(parseNumberInput('azimuthDeg') || 0, -180, 180);
      $('azimuthRange').value = String(value);
    }
    updateOrientationVisual();
  }

  function setActiveSolarStep(stepName) {
    $$('.step-tab[data-step]').forEach(function (tabElement) {
      const isActive = tabElement.getAttribute('data-step') === stepName;
      tabElement.classList.toggle('is-active', isActive);
      tabElement.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    $('paneArray').hidden = stepName !== 'array';
    $('paneLoss').hidden = stepName !== 'loss';
    $('paneArray').classList.toggle('is-active', stepName === 'array');
    $('paneLoss').classList.toggle('is-active', stepName === 'loss');
  }

  function clearOptimizationResult() {
    if (appState.optimizationResult) {
      appState.optimizationResult = null;
      renderOptimizationResult();
    }
  }

  function invalidateAfterSolarConfigChange() {
    appState.siteAssessment = null;
    appState.exportBundle = null;
    syncConfigSummary();
    updateSiteContextStrips();
    renderSiteOverview();
  }

  function handleSolarParameterChanged() {
    clearOptimizationResult();
    updateCapacitySummary();
    updateLossTotal();
    invalidateAfterSolarConfigChange();
    updateBusyUi();
    if (appState.activePage === 'solar' && appState.solarContext) {
      setSolarStatus('pending', '参数已修改 · 点击“开始计算”更新结果');
    }
  }

  /* --------------------------------------------------------------------------
   * 光资源分析：运行与结果
   * -------------------------------------------------------------------------- */

  function runSolarAnalysis(options) {
    const runOptions = options || {};
    if (appState.isLoading || appState.isOptimizing) {
      return Promise.resolve();
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      handleValidationError(siteValidation);
      return Promise.resolve();
    }
    const solarValidation = validateSolarInputs(inputs);
    if (!solarValidation.valid) {
      handleValidationError(solarValidation);
      return Promise.resolve();
    }

    appState.isLoading = true;
    appState.loadingScope = 'solar';
    updateBusyUi();
    $$('.is-invalid').forEach(function (element) {
      element.classList.remove('is-invalid');
    });
    const startedAt = performance.now();
    const resultsPanel = $('resultsPanel');
    if (appState.activePage === 'solar') {
      if (!isSolarCurrent()) {
        renderSolarSkeletonState();
      } else {
        resultsPanel.classList.add('is-refreshing');
      }
      setSolarStatus('loading', '正在准备光资源计算…');
    }

    return (async function () {
      try {
        const dataInfo = await ensurePreparedData(inputs, function (message) {
          if (appState.activePage === 'solar') {
            setSolarStatus('loading', message);
          }
        });
        if (appState.activePage === 'solar') {
          setSolarStatus('loading', dataInfo.fromCache ? '正在使用缓存数据计算光伏模型…' : '正在计算光伏模型…');
          await nextFrame();
        }
        const simulation = runSolarSimulation(inputs, dataInfo);
        const context = makeSolarContext(inputs, dataInfo, simulation, performance.now() - startedAt, dataInfo.fromCache);
        appState.dataInfo = dataInfo;
        appState.solarContext = context;
        appState.exportBundle = null;
        if (appState.siteAssessment && appState.siteAssessment.siteSignature === dataInfo.signature) {
          appState.siteAssessment.solarContext = context;
          appState.siteAssessment.solarConfigSignature = context.configSignature;
        } else {
          rebuildSiteAssessmentIfPossible();
        }
        appState.hasCompletedFirstRun = true;
        updateSiteContextStrips();
        if (appState.activePage === 'solar') {
          renderSolarResults(context);
          setSolarStatus(
            'success',
            '计算完成 · ' + formatInteger(context.result.summary.periodHours) + ' 小时 · ' +
              (context.durationMs / 1000).toFixed(2) + ' s' +
              (dataInfo.isImport ? '（导入文件）' : dataInfo.fromCache ? '（缓存数据）' : '（在线获取）')
          );
        }
        syncActivePageAfterBackgroundRun('solar');
      } catch (error) {
        console.error(error);
        const errorMessage = error && error.message ? error.message : '光资源计算失败。';
        if (appState.activePage === 'solar') {
          renderSolarErrorState(errorMessage);
          setSolarStatus('error', errorMessage);
        }
        showToast(errorMessage, 'error');
        if (error && error.code === 'NEED_IMPORT') {
          focusImportPanel();
        }
      } finally {
        appState.isLoading = false;
        appState.loadingScope = null;
        resultsPanel.classList.remove('is-refreshing');
        updateBusyUi();
        syncConfigSummary();
        if (appState.activePage === 'solar' && runOptions.scrollOnMobile && window.innerWidth <= 980) {
          resultsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    })();
  }

  /* --------------------------------------------------------------------------
   * 风资源参数同步与运行
   * -------------------------------------------------------------------------- */

  function updateWindTurbineSummary() {
    const inputs = readInputs();
    if (
      !Number.isFinite(inputs.windRatedMw) ||
      !Number.isFinite(inputs.windRotorM) ||
      !Number.isFinite(inputs.windCutIn) ||
      !Number.isFinite(inputs.windRatedMs) ||
      !Number.isFinite(inputs.windCutOut)
    ) {
      $('windTurbineSummary').textContent = '请检查机组参数';
      $('windTurbineCurveSummary').textContent = '—';
      return;
    }
    const specificPower =
      (inputs.windRatedMw * 1e6) / (Math.PI * Math.pow(inputs.windRotorM / 2, 2));
    $('windTurbineSummary').textContent =
      formatNumber(inputs.windRatedMw, 2) + ' MW · Ø' + formatNumber(inputs.windRotorM, 0) +
      ' m · 比功率 ' + formatNumber(specificPower, 0) + ' W/m²';
    $('windTurbineCurveSummary').textContent =
      formatNumber(inputs.windCutIn, 1) + ' → ' + formatNumber(inputs.windRatedMs, 1) + ' → ' +
      formatNumber(inputs.windCutOut, 1) + ' m/s（切入 / 额定 / 切出）';
  }

  function syncWindPresetFromInputs() {
    const inputs = readInputs();
    const tuple = [
      inputs.windRatedMw,
      inputs.windRotorM,
      inputs.windCutIn,
      inputs.windRatedMs,
      inputs.windCutOut
    ].join(',');
    const selectElement = $('windTurbinePreset');
    let matchedValue = 'custom';
    $$('option', selectElement).forEach(function (optionElement) {
      if (optionElement.value !== 'custom' && optionElement.value === tuple) {
        matchedValue = optionElement.value;
      }
    });
    selectElement.value = matchedValue;
  }

  function applyWindTurbinePreset(presetValue) {
    if (!presetValue || presetValue === 'custom') {
      return;
    }
    const parts = presetValue.split(',').map(Number);
    if (parts.length !== 5 || parts.some(function (value) { return !Number.isFinite(value); })) {
      return;
    }
    $('windRatedMw').value = parts[0];
    $('windRotorM').value = parts[1];
    $('windCutIn').value = parts[2];
    $('windRatedMs').value = parts[3];
    $('windCutOut').value = parts[4];
    updateWindTurbineSummary();
    handleWindParameterChanged();
  }

  function syncWindConfigSummary() {
    const inputs = readInputs();
    const summaryElement = $('windConfigSummary');
    if (!summaryElement) {
      return;
    }
    const ratedText = Number.isFinite(inputs.windRatedMw) ? formatNumber(inputs.windRatedMw, 2) + ' MW' : '—';
    const rotorText = Number.isFinite(inputs.windRotorM) ? 'Ø' + formatNumber(inputs.windRotorM, 0) + ' m' : '—';
    const lossText = Number.isFinite(inputs.windLossRate) ? formatNumber(inputs.windLossRate, 1) + '%' : '—';
    summaryElement.innerHTML =
      '<span class="summary-pill">机组 <strong>' + escapeHtml(ratedText + ' / ' + rotorText) + '</strong></span>' +
      '<span class="summary-pill">轮毂 <strong>100 m</strong></span>' +
      '<span class="summary-pill">折减 <strong>' + escapeHtml(lossText) + '</strong></span>';
  }

  function handleWindParameterChanged() {
    updateWindTurbineSummary();
    syncWindPresetFromInputs();
    syncWindConfigSummary();
    appState.siteAssessment = null;
    appState.exportBundle = null;
    updateSiteContextStrips();
    renderSiteOverview();
    updateBusyUi();
    if (appState.activePage === 'wind' && appState.windContext) {
      setWindStatus('pending', '参数已修改 · 点击“开始计算风资源”更新结果');
    }
  }

  function runWindAnalysis(options) {
    const runOptions = options || {};
    if (appState.isLoading || appState.isOptimizing) {
      return Promise.resolve();
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      handleValidationError(siteValidation);
      return Promise.resolve();
    }
    const windValidation = validateWindInputs(inputs);
    if (!windValidation.valid) {
      handleValidationError(windValidation);
      return Promise.resolve();
    }

    appState.isLoading = true;
    appState.loadingScope = 'wind';
    updateBusyUi();
    $$('.is-invalid').forEach(function (element) {
      element.classList.remove('is-invalid');
    });
    const startedAt = performance.now();
    const windResultsPanel = $('windResultsPanel');
    if (appState.activePage === 'wind') {
      if (!isWindCurrent()) {
        renderWindSkeletonState();
      } else {
        windResultsPanel.classList.add('is-refreshing');
      }
      setWindStatus('loading', '正在准备 100 米风资源计算…');
    }

    return (async function () {
      try {
        const dataInfo = await ensurePreparedData(inputs, function (message) {
          if (appState.activePage === 'wind') {
            setWindStatus('loading', message);
          }
        });
        if (dataInfo.meta.hasWind100 === false) {
          throw new Error('当前数据不含 100 米风速，无法进行风资源分析。请更换数据源，或导入包含 100 米/10 米风速的文件。');
        }
        if (appState.activePage === 'wind') {
          setWindStatus('loading', '正在计算风资源与参考机组发电量…');
          await nextFrame();
        }
        const simulation = runWindSimulation(inputs, dataInfo);
        const context = makeWindContext(inputs, dataInfo, simulation, performance.now() - startedAt, dataInfo.fromCache);
        appState.dataInfo = dataInfo;
        appState.windContext = context;
        appState.exportBundle = null;
        if (appState.siteAssessment && appState.siteAssessment.siteSignature === dataInfo.signature) {
          appState.siteAssessment.windContext = context;
          appState.siteAssessment.windError = null;
          appState.siteAssessment.windConfigSignature = context.configSignature;
        } else {
          rebuildSiteAssessmentIfPossible();
        }
        appState.hasCompletedFirstRun = true;
        updateSiteContextStrips();
        if (appState.activePage === 'wind') {
          renderWindResults(context);
          setWindStatus(
            'success',
            '计算完成 · ' + formatInteger(context.result.summary.periodHours) + ' 小时 · ' +
              (context.durationMs / 1000).toFixed(2) + ' s' +
              (dataInfo.isImport ? '（导入文件）' : dataInfo.fromCache ? '（缓存数据）' : '（在线获取）')
          );
        }
        syncActivePageAfterBackgroundRun('wind');
      } catch (error) {
        console.error(error);
        const errorMessage = error && error.message ? error.message : '风资源计算失败。';
        if (appState.activePage === 'wind') {
          renderWindErrorState(errorMessage);
          setWindStatus('error', errorMessage);
        }
        showToast(errorMessage, 'error');
        if (error && error.code === 'NEED_IMPORT') {
          focusImportPanel();
        }
      } finally {
        appState.isLoading = false;
        appState.loadingScope = null;
        windResultsPanel.classList.remove('is-refreshing');
        updateBusyUi();
        syncWindConfigSummary();
        if (appState.activePage === 'wind' && runOptions.scrollOnMobile && window.innerWidth <= 980) {
          windResultsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    })();
  }

  /* --------------------------------------------------------------------------
   * 光资源结果渲染
   * -------------------------------------------------------------------------- */

  function renderSolarSkeletonState() {
    PVCharts.disposeAll();
    $('resultsContent').innerHTML =
      '<div class="skeleton-card"><div class="skeleton-line w-30"></div><div class="skeleton-line h-24 w-60"></div><div class="skeleton-line w-45 no-margin"></div></div>' +
      '<div class="skeleton-kpi-grid"><div class="skeleton-kpi is-primary"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div></div>' +
      '<div class="skeleton-chart-grid"><div class="skeleton-chart"></div><div class="skeleton-chart"></div><div class="skeleton-chart"></div><div class="skeleton-chart"></div></div>';
  }

  function renderSolarPlaceholder(message, actionType) {
    PVCharts.disposeAll();
    const actionLabel = actionType === 'site' ? '前往整体选址' : '开始计算';
    const actionId = actionType === 'site' ? 'btnGoSiteFromSolar' : 'btnRetrySolar';
    $('resultsContent').innerHTML =
      '<div class="state-card">' +
      '<svg class="state-illustration" viewBox="0 0 120 120" fill="none" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="54" fill="#f7fafc" stroke="#e3eaf0"/>' +
      '<circle cx="60" cy="44" r="15" fill="#fbbf24"/>' +
      '<path d="M60 20v5M60 63v-5M36 44h5M79 44h5M43 27l3.5 3.5M73.5 57.5 77 61M77 27l-3.5 3.5M46.5 57.5 43 61" stroke="#f59e0b" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M28 78h64l9 18H19z" fill="#0f3d56"/>' +
      '<path d="M60 78v18M48 78l-4 18M72 78l4 18M24 87h72" stroke="#ffffff" stroke-opacity=".55" stroke-width="1.8"/>' +
      '</svg>' +
      '<h2>光资源分析尚未计算</h2>' +
      '<p>' + escapeHtml(message || '点击「开始计算」获取数据并计算光资源结果。') + '</p>' +
      '<div class="state-actions"><button type="button" class="btn btn-primary" id="' + actionId + '">' + actionLabel + '</button></div>' +
      '</div>';
  }

  function renderSolarErrorState(errorMessage) {
    PVCharts.disposeAll();
    $('resultsContent').innerHTML =
      '<div class="state-card">' +
      '<svg class="state-illustration" viewBox="0 0 120 120" fill="none" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="54" fill="#fffaf1" stroke="#f5e2bd"/>' +
      '<circle cx="60" cy="46" r="14" fill="#fbbf24" opacity=".75"/>' +
      '<path d="M30 78h60l8 17H22z" fill="#0f3d56" opacity=".9"/>' +
      '<circle cx="86" cy="36" r="15" fill="#ffffff" stroke="#e7d3ad" stroke-width="2"/>' +
      '<path d="M86 28v9M86 42v.5" stroke="#b45309" stroke-width="3" stroke-linecap="round"/>' +
      '</svg>' +
      '<h2>光资源计算未完成</h2>' +
      '<p>当前参数或数据源暂时无法完成计算。请检查场址与日期，或重新获取数据后再试。</p>' +
      '<div class="error-detail">' + escapeHtml(errorMessage) + '</div>' +
      '<div class="state-actions">' +
      '<button type="button" class="btn btn-primary" id="btnRetrySolar">重试</button>' +
      '<button type="button" class="btn btn-secondary" id="btnGoSiteFromSolar">返回整体选址</button>' +
      '</div></div>';
  }

  function buildSolarMetaPills(context) {
    const summary = context.result.summary;
    const meta = context.dataInfo.meta;
    const pills = [];
    const completenessPercent = summary.completeness * 100;
    pills.push(
      '<span class="meta-pill' + (completenessPercent < 99.5 ? ' is-warning' : '') + '"><span class="pill-dot"></span>数据完整率 ' +
        formatNumber(completenessPercent, 1) + '%</span>'
    );
    if (summary.periodYears < 0.9) {
      pills.push('<span class="meta-pill is-warning">时段不足一年 · 指标已年化</span>');
    }
    if (meta.isDemoSample) {
      pills.push('<span class="meta-pill is-demo" title="' + escapeHtml(meta.sampleDescription || '演示导入文件') + '">演示导入文件 · 非 ' + escapeHtml(meta.sourceName) + ' 实测数据</span>');
    }
    if (context.dataInfo.isImport) {
      pills.push('<span class="meta-pill">' + escapeHtml(meta.format || 'CSV') + ' · ' + formatInteger(meta.rowCount) + ' 行</span>');
      pills.push('<span class="meta-pill">时段 ' + escapeHtml(meta.startDate) + ' 至 ' + escapeHtml(meta.endDate) + '</span>');
    } else {
      pills.push('<span class="meta-pill">网格 ' + formatCoordinate(meta.gridLatitude, 'N', 'S') + ', ' + formatCoordinate(meta.gridLongitude, 'E', 'W') + '</span>');
      if (Number.isFinite(meta.elevationM)) {
        pills.push('<span class="meta-pill">海拔 ' + formatInteger(meta.elevationM) + ' m</span>');
      }
      pills.push('<span class="meta-pill">' + escapeHtml(meta.timezoneNote || '') + '</span>');
    }
    pills.push('<span class="meta-pill">逐时 ' + formatInteger(summary.periodHours) + ' 条</span>');
    if (context.dataInfo.derivedComponentsCount > 0) {
      pills.push('<span class="meta-pill is-warning">DNI/DHI 由模型分解 ' + formatInteger(context.dataInfo.derivedComponentsCount) + ' 小时</span>');
    }
    return pills.join('');
  }

  function buildSolarKpiHtml(context) {
    const summary = context.result.summary;
    const energyDisplay = formatEnergyDisplay(summary.annualNetEnergyKwh);
    return (
      '<div class="kpi-grid">' +
      '<div class="kpi-card kpi-primary">' +
      '<div><div class="kpi-label-row"><span class="kpi-label">等效利用小时数</span><span class="kpi-tag">净 · 年化</span></div>' +
      '<div class="kpi-value"><span id="kpiEquivHours">' + formatInteger(summary.equivalentHoursNet) + '</span><span class="kpi-unit">h/a</span></div>' +
      '<div class="kpi-desc">年上网电量 ÷ 直流装机容量（' + formatNumber(summary.dcCapacityKwp, 1) + ' kWp）</div></div>' +
      '<div class="kpi-mini-row">' +
      '<div><span>毛等效小时（温度修正后）</span><strong>' + formatInteger(summary.equivalentHoursGross) + '<small>h/a</small></strong></div>' +
      '<div><span>交流侧等效小时</span><strong>' + formatInteger(summary.equivalentHoursAcSide) + '<small>h/a</small></strong></div>' +
      '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">年上网电量</div><div class="kpi-value"><span>' + escapeHtml(energyDisplay.value) + '</span><span class="kpi-unit">' + escapeHtml(energyDisplay.unit) + '</span></div><div class="kpi-desc">折合 <strong>' + formatNumber(summary.annualNetEnergyKwh / 1000, 0) + ' MWh</strong> / 年</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">系统效率 PR</div><div class="kpi-value"><span>' + (summary.performanceRatio * 100).toFixed(1) + '</span><span class="kpi-unit">%</span></div><div class="kpi-desc">总折减率 <strong>' + (summary.totalLossRate * 100).toFixed(1) + '%</strong>（相对斜面理论电量）</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">年均斜面辐照 GTI</div><div class="kpi-value"><span>' + formatInteger(summary.annualPoaKwhM2) + '</span><span class="kpi-unit">kWh/m²</span></div><div class="kpi-desc">较水平面 <strong>' + formatSignedNumber(summary.poaGainPct, 1) + '%</strong> · GHI ' + formatInteger(summary.annualGhiKwhM2) + '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">容量因子</div><div class="kpi-value"><span>' + (summary.capacityFactor * 100).toFixed(1) + '</span><span class="kpi-unit">%</span></div><div class="kpi-desc">峰值斜面辐照 <strong>' + formatInteger(summary.peakPoaWm2) + ' W/m²</strong></div></div>' +
      '</div>'
    );
  }

  function buildSolarInsightHtml(context) {
    const summary = context.result.summary;
    const tempDeltaHours = summary.temperatureDeltaKwh / context.config.dcCapacityKwp / summary.periodYears;
    return (
      '<div class="insight-strip">' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>资源条件</strong>：年均 GHI ' + formatInteger(summary.annualGhiKwhM2) + ' kWh/m²，斜面 GTI ' + formatInteger(summary.annualPoaKwhM2) + ' kWh/m²，斜面增益 ' + escapeHtml(formatSignedNumber(summary.poaGainPct, 1)) + '%。</div></div>' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>系统效率</strong>：PR ' + (summary.performanceRatio * 100).toFixed(1) + '%，总折减率 ' + (summary.totalLossRate * 100).toFixed(1) + '%，限发削峰损失 ' + (summary.clippingLossRate * 100).toFixed(2) + '%。</div></div>' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>温度与逆变</strong>：温度修正 ' + escapeHtml(formatSignedNumber(tempDeltaHours, 1)) + ' h/a，逆变器加权效率 ' + (summary.inverterWeightedEfficiency * 100).toFixed(1) + '%。</div></div>' +
      '</div>'
    );
  }

  function buildSolarChartsHtml(context) {
    const summary = context.result.summary;
    const monthPills = [];
    for (let month = 1; month <= 12; month += 1) {
      monthPills.push('<button type="button" class="month-pill' + (month === appState.selectedTypicalMonth ? ' is-active' : '') + '" data-month="' + month + '" aria-label="' + month + '月">' + month + '</button>');
    }
    return (
      '<div class="chart-grid">' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>月度等效小时与系统效率</h3><p>柱：净等效利用小时（h）；线：系统效率 PR（%）</p></div></div><div id="chartMonthly" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>月度辐照资源</h3><p>水平面 GHI 与斜面 GTI 对比（kWh/m²）</p></div><span class="heading-badge">斜面增益 ' + escapeHtml(formatSignedNumber(summary.poaGainPct, 1)) + '%</span></div><div id="chartIrradiance" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>典型日逐时曲线</h3><p id="typicalDaySubtitle">' + appState.selectedTypicalMonth + '月平均日：斜面辐照、水平面辐照与交流出力</p></div><div class="month-pills" id="typicalMonthPills" aria-label="选择典型日月份">' + monthPills.join('') + '</div></div><div id="chartTypicalDay" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>能量流与损失瀑布</h3><p>每千瓦装机的年等效小时（h/a），各项之和等于净上网电量</p></div><div class="chart-legend-inline"><span class="legend-item"><i class="legend-dot total"></i>总量</span><span class="legend-item"><i class="legend-dot loss"></i>损失</span><span class="legend-item"><i class="legend-dot gain"></i>增益</span></div></div><div id="chartWaterfall" class="chart chart-waterfall"></div></section>' +
      '</div>'
    );
  }

  function buildSolarTableHtml(context) {
    const result = context.result;
    const summary = result.summary;
    const rowsHtml = result.monthly.map(function (monthItem) {
      const gainClass = monthItem.poaGainPct >= 0 ? 'cell-positive' : 'cell-warn';
      return (
        '<tr><td>' + escapeHtml(monthItem.label) + '</td><td>' + formatNumber(monthItem.ghiKwhM2, 1) + '</td><td>' + formatNumber(monthItem.poaKwhM2, 1) + '</td><td class="' + gainClass + '">' + escapeHtml(formatSignedNumber(monthItem.poaGainPct, 1)) + '%</td><td>' + formatNumber(monthItem.avgTempC, 1) + '</td><td>' + formatNumber(monthItem.netKwh / 1000, 1) + '</td><td>' + formatNumber(monthItem.equivalentHours, 1) + '</td><td>' + formatNumber(monthItem.performanceRatio * 100, 1) + '</td><td>' + formatNumber(monthItem.capacityFactor * 100, 1) + '</td></tr>'
      );
    }).join('');
    const totalLabel = summary.periodYears === 1 ? '全年' : '年均';
    return (
      '<section class="card table-card"><div class="card-heading"><div><h3>月度统计汇总</h3><p>' +
      (summary.periodYears === 1 ? '所选时段逐月统计；末行为全年合计 / 加权平均' : '跨年时段按年均值展示；PR 为月度总量比值，末行为多年年均 / 加权平均') +
      '</p></div></div><div class="table-scroll-hint">左右滑动查看完整指标</div><div class="table-scroll"><table class="monthly-table"><thead><tr><th>月份</th><th>GHI (kWh/m²)</th><th>GTI (kWh/m²)</th><th>斜面增益</th><th>平均气温 (°C)</th><th>年上网电量 (MWh)</th><th>等效小时 (h)</th><th>PR (%)</th><th>容量因子 (%)</th></tr></thead><tbody>' +
      rowsHtml + '</tbody><tfoot><tr><td>' + totalLabel + '</td><td>' + formatNumber(summary.annualGhiKwhM2, 1) + '</td><td>' + formatNumber(summary.annualPoaKwhM2, 1) + '</td><td class="' + (summary.poaGainPct >= 0 ? 'cell-positive' : 'cell-warn') + '">' + escapeHtml(formatSignedNumber(summary.poaGainPct, 1)) + '%</td><td>' + formatNumber(summary.avgTempC, 1) + '</td><td>' + formatNumber(summary.annualNetEnergyKwh / 1000, 1) + '</td><td>' + formatNumber(summary.equivalentHoursNet, 1) + '</td><td>' + formatNumber(summary.performanceRatio * 100, 1) + '</td><td>' + formatNumber(summary.capacityFactor * 100, 1) + '</td></tr></tfoot></table></div></section>'
    );
  }

  function buildSolarSourceNoteHtml(context) {
    const meta = context.dataInfo.meta;
    if (context.dataInfo.isImport) {
      return (
        '本次结果由 <strong>' + escapeHtml(meta.sourceName) + '</strong> 格式导入文件 <strong>' + escapeHtml(meta.fileName) +
        '</strong>（' + escapeHtml(meta.format || 'CSV') + '）驱动，覆盖 ' + escapeHtml(meta.startDate) + ' 至 ' + escapeHtml(meta.endDate) +
        '，共 ' + formatInteger(meta.rowCount) + ' 条逐时记录。' +
        (meta.isDemoSample ? '该文件为演示数据：' + escapeHtml(meta.sampleDescription || '由 Open-Meteo 整理，仅演示导入格式') + '。' : '文件由用户提供，请确认其数据许可与适用性。') +
        '文件中的 GTI 列已被忽略，斜面辐照按当前倾角与方位角重新计算。'
      );
    }
    const elevationText = Number.isFinite(meta.elevationM) ? '，海拔约 ' + formatInteger(meta.elevationM) + ' m' : '';
    return (
      '本次数据来自 <strong>' + escapeHtml(meta.sourceName) + '</strong>（' + escapeHtml(meta.datasetName) + '），空间分辨率 ' + escapeHtml(meta.resolution) +
      '。实际使用网格点约 ' + formatCoordinate(meta.gridLatitude, 'N', 'S') + '，' + formatCoordinate(meta.gridLongitude, 'E', 'W') + elevationText +
      '；' + escapeHtml(meta.timezoneNote || '') + '。在线接口请求时间：' + escapeHtml(meta.retrievedAt ? new Date(meta.retrievedAt).toLocaleString('zh-CN') : '—') + '。'
    );
  }

  function buildSolarRequestDetailsHtml(context) {
    const meta = context.dataInfo.meta;
    const warnings = (meta.warnings || []).slice();
    const summary = context.result.summary;
    const parts = [];
    if (meta.requestUrl) {
      parts.push('<code class="request-url">' + escapeHtml(meta.requestUrl) + '</code>');
    } else {
      parts.push('<p class="field-hint">导入文件无在线请求 URL；数据范围由文件覆盖时段决定。</p>');
    }
    const qualityItems = [];
    qualityItems.push('数据完整率：' + (summary.completeness * 100).toFixed(1) + '%（' + formatInteger(summary.periodHours) + ' / ' + formatInteger(summary.expectedHours) + ' 小时）');
    if (context.dataInfo.isImport) {
      qualityItems.push('导入格式：' + (meta.format || 'CSV') + '；辐照单位换算系数：' + (meta.radiationUnitFactor || 1));
      qualityItems.push('跳过无效行：' + (meta.skippedRowCount || 0) + '；重复时间戳：' + (meta.duplicateCount || 0));
    } else if (Number.isFinite(meta.filledFieldCount)) {
      qualityItems.push('缺失字段插值次数：' + formatInteger(meta.filledFieldCount));
    }
    qualityItems.push('平均气温：' + formatNumber(summary.avgTempC, 1) + '°C；平均 10 米风速：' + formatNumber(summary.avgWindMs, 2) + ' m/s；峰值组件温度：' + formatNumber(summary.peakCellTempC, 1) + '°C');
    qualityItems.push('逆变器加权效率：' + (summary.inverterWeightedEfficiency * 100).toFixed(2) + '%；限发损失：' + formatNumber(summary.clippingLossAnnualKwh, 0) + ' kWh/a');
    parts.push('<ul class="warning-list" style="color:#52697a;">' + qualityItems.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') + '</ul>');
    if (warnings.length > 0) {
      parts.push('<ul class="warning-list">' + warnings.map(function (warning) { return '<li>' + escapeHtml(warning) + '</li>'; }).join('') + '</ul>');
    }
    return parts.join('');
  }

  function buildSolarMethodologyHtml(context) {
    const meta = context.dataInfo.meta;
    return (
      '<section class="card method-card" id="methodology">' +
      '<div class="card-heading"><div><h3>光资源数据与算法说明</h3><p>模型透明、可复现；以下结果均由所选时段逐时计算得到</p></div><span class="heading-badge">' + escapeHtml(meta.sourceName) + ' · 逐时</span></div>' +
      '<div class="method-grid">' +
      '<div class="method-block"><h4>1. 太阳位置与斜面辐照</h4><p>采用 NOAA 太阳位置算法计算赤纬、时差、天顶角与太阳方位角；逐时区间中点参与计算。</p><code class="formula">G_POA = G_b + G_d,sky + G_r\nG_b = DNI · max(cosθ, 0)\nG_r = GHI · ρ · (1 − cosβ) / 2</code><p>默认 Hay-Davies 各向异性天空：G_d,sky = DHI · [A · Rb + (1 − A) · (1 + cosβ)/2]，其中 A = DNI / G0n，Rb = cosθ / cosZ（限幅 0–4）。可选 Liu-Jordan 各向同性模型。</p></div>' +
      '<div class="method-block"><h4>2. 组件温度与直流功率</h4><p>组件温度采用 Faiman 模型，考虑风速散热；温度系数按负值参与功率修正。</p><code class="formula">T_cell = T_air + G_POA / (25 + 6.84 · v_wind)\nP_dc,temp = P_STC · (G_POA / 1000) · [1 − γ · (T_cell − 25)]</code><p>再依次乘以各分项损失因子（污损遮挡、失配与直流线损、低辐照与光谱、IAM、可利用率）；综合模式则一次性乘以 (1 − 综合折减率)。</p></div>' +
      '<div class="method-block"><h4>3. 逆变器与交流侧</h4><p>逆变器按 98% 峰值效率的部分负载曲线建模，交流额定容量 = 直流装机 ÷ 容配比。</p><code class="formula">x = P_dc / P_ac,rated\ny = 2(x − p0) / [A + √(A² + 4k2(x − p0))]\nP_ac = min(y, 1) · P_ac,rated · (1 − l_ac)</code><p>当 y &gt; 1 时发生限发削峰，超出部分计入“限发削峰”损失；分项模式下交流与升压线损单独计入。</p></div>' +
      '<div class="method-block"><h4>4. 等效小时、PR 与容量因子</h4><p>等效利用小时数按直流装机容量归一化；跨年或非完整年时段按年化值展示，月度表为年均值。</p><code class="formula">h_eq = E_net,annual / P_dc\nPR = E_net / (P_dc · H_POA)\nCF = h_eq / 8760</code><p>其中 H_POA 为年斜面辐照（kWh/m²），数值上等于 1000 W/m² 下的等效小时数；PR 的分母即斜面理论电量 E_ref = P_dc · H_POA。</p></div>' +
      '</div>' +
      '<div class="method-notes"><h4>计算口径与限制</h4><ul>' +
      '<li><strong>等效小时口径：</strong>净等效利用小时数 = 年上网电量 ÷ 直流装机容量（kWp），单位 h/a；同时给出毛等效小时（温度修正后、系统损失前）与交流侧等效小时（按交流额定容量归一化）。</li>' +
      '<li><strong>时间处理：</strong>Open-Meteo 辐射值为前一时段平均，区间中点取时间戳 −30 分钟；NASA POWER 与导入 CSV 按小时起点 +30 分钟（导入可切换为时段终点）；EPW / TMY3 按小时结束时刻处理。统计时区按经度取整。</li>' +
      '<li><strong>资源指标与发电量：</strong>损失、温度、逆变器与限发参数只影响发电量、PR、容量因子与等效小时，不影响 GHI、GTI 等资源指标。</li>' +
      '<li><strong>模型边界：</strong>固定式支架，不含跟踪支架、地形与阵列间阴影、逐时污损变化、光谱修正、电气拓扑、升压站空载损耗、限电与年衰减；组件温度模型参数固定。</li>' +
      '<li><strong>结果定位：</strong>本工具输出为确定性基准估算（类 P50 情景），未包含气象年际波动与模型不确定性，不能替代银行级可融资性评估（P90）、现场实测或商业软件逐项校核。</li>' +
      '<li><strong>数据源差异：</strong>再分析、卫星与 TMY 数据源之间可能存在 5%–15% 的年辐照差异；建议用 Open-Meteo 与 NASA POWER 交叉复核，商业项目以已授权的 SolarGIS / Meteonorm 数据为准。</li>' +
      '</ul></div>' +
      '<div class="source-note">' + buildSolarSourceNoteHtml(context) + '</div>' +
      '<details class="request-details"><summary>查看数据质量、请求 URL 与解析提示</summary>' + buildSolarRequestDetailsHtml(context) + '</details>' +
      '</section>'
    );
  }

  function renderSolarResults(context) {
    const result = context.result;
    const config = context.config;
    const meta = context.dataInfo.meta;
    const siteName = context.siteName;
    const capacityMw = config.dcCapacityKwp / 1000;
    const sourceDisplay = meta.sourceName + (meta.isDemoSample ? '（演示文件）' : '');
    const periodText = meta.startDate + ' 至 ' + meta.endDate;
    const titleText = siteName + ' · ' + formatCapacityShort(capacityMw) + ' 固定式光伏';
    const subtitleText =
      sourceDisplay + ' · ' + periodText + ' · 倾角 ' + formatDegrees(config.tiltDeg) + '° / ' +
      describeAzimuth(config.azimuthDeg) + ' · 容配比 ' + formatNumber(config.acDcRatio, 2);

    PVCharts.disposeAll();
    $('resultsContent').innerHTML =
      '<div class="results-header-card">' +
      '<div><span class="eyebrow">SOLAR ASSESSMENT</span><h2 class="results-title">' + escapeHtml(titleText) + '</h2>' +
      '<p class="results-subtitle">' + escapeHtml(subtitleText) + '</p></div>' +
      '<div class="results-actions"><button type="button" class="btn btn-ghost" id="btnGoExportFromSolar">前往导出数据 →</button></div>' +
      '</div>' +
      '<div class="meta-pills">' + buildSolarMetaPills(context) + '</div>' +
      buildSolarKpiHtml(context) +
      buildSolarInsightHtml(context) +
      buildSolarChartsHtml(context) +
      buildSolarTableHtml(context) +
      buildSolarMethodologyHtml(context);

    PVLazyLoader.loadEcharts(function () {
      PVCharts.disposeAll();
      PVCharts.renderAll(result, config.dcCapacityKwp, appState.selectedTypicalMonth);
      syncConfigSummary();
    });
  }

  function setTypicalMonth(month) {
    const safeMonth = clampNumber(Math.round(month), 1, 12);
    appState.selectedTypicalMonth = safeMonth;
    $$('.month-pill').forEach(function (pillElement) {
      pillElement.classList.toggle('is-active', Number(pillElement.getAttribute('data-month')) === safeMonth);
    });
    const subtitle = $('typicalDaySubtitle');
    if (subtitle) {
      subtitle.textContent = safeMonth + '月平均日：斜面辐照、水平面辐照与交流出力';
    }
    PVLazyLoader.loadEcharts(function () {
      PVCharts.updateTypicalMonth(safeMonth);
    });
  }

  /* --------------------------------------------------------------------------
   * 倾角 / 方位角寻优
   * -------------------------------------------------------------------------- */

  function renderOptimizationResult() {
    const resultBox = $('optimizeResult');
    const optimization = appState.optimizationResult;
    if (!optimization) {
      resultBox.hidden = true;
      resultBox.innerHTML = '';
      return;
    }
    const best = optimization.best;
    const gainPct = optimization.gainPct;
    const noteText =
      gainPct > 0.05
        ? '较当前方案净等效小时 ' + formatInteger(optimization.baseEq) + ' h/a，预计提升 +' + formatNumber(gainPct, 2) + '%。'
        : '当前方案已接近所选时段内的最优朝向（净等效小时 ' + formatInteger(optimization.baseEq) + ' h/a）。';
    resultBox.innerHTML =
      '<div><strong>寻优结果</strong>：推荐倾角 <strong>' + formatDegrees(best.tiltDeg) + '°</strong>，方位角 <strong>' +
      escapeHtml(describeAzimuthWithValue(best.azimuthDeg)) + '</strong>。净等效小时 <strong>' + formatInteger(best.eq) + ' h/a</strong>，' +
      escapeHtml(noteText) + '</div>' +
      '<div class="optimize-actions"><button type="button" class="btn btn-primary" id="btnApplyOptimization">应用推荐并计算</button>' +
      '<button type="button" class="btn btn-secondary" id="btnDismissOptimization">忽略</button></div>' +
      '<span class="optimize-note">基于所选时段样本内寻优，未考虑屋面朝向限制、遮挡与结构荷载，不代表长期最优。</span>';
    resultBox.hidden = false;
    requestAnimationFrame(function () {
      resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  function runOptimization() {
    if (appState.isLoading || appState.isOptimizing) {
      return Promise.resolve();
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      handleValidationError(siteValidation);
      return Promise.resolve();
    }
    const solarValidation = validateSolarInputs(inputs);
    if (!solarValidation.valid) {
      handleValidationError(solarValidation);
      return Promise.resolve();
    }
    appState.isOptimizing = true;
    appState.optimizationResult = null;
    renderOptimizationResult();
    setActiveSolarStep('array');
    updateBusyUi();
    setSolarStatus('loading', '正在寻优倾角与方位角…');

    return (async function () {
      try {
        const dataInfo = await ensurePreparedData(inputs, function (message) {
          setSolarStatus('loading', message);
        });
        setSolarStatus('loading', '正在搜索最优倾角与方位角组合…');
        await nextFrame();
        const baseConfig = buildSolarModelConfig(inputs, dataInfo, { collectMonthly: false, collectHourly: false });
        const evaluate = function (tiltDeg, azimuthDeg) {
          const config = Object.assign({}, baseConfig, { tiltDeg: tiltDeg, azimuthDeg: azimuthDeg });
          return SolarModel.simulatePhotovoltaics(dataInfo.hours, config).summary.equivalentHoursNet;
        };
        const baseEquivalentHours = evaluate(inputs.tiltDeg, inputs.azimuthDeg);
        let best = { tiltDeg: inputs.tiltDeg, azimuthDeg: inputs.azimuthDeg, eq: baseEquivalentHours };
        for (let tiltDeg = 0; tiltDeg <= 70; tiltDeg += 5) {
          for (let azimuthDeg = -180; azimuthDeg < 180; azimuthDeg += 20) {
            const candidateValue = evaluate(tiltDeg, azimuthDeg);
            if (candidateValue > best.eq + 1e-7) {
              best = { tiltDeg: tiltDeg, azimuthDeg: azimuthDeg, eq: candidateValue };
            }
          }
        }
        const coarseBestTilt = best.tiltDeg;
        const coarseBestAzimuth = best.azimuthDeg;
        for (let tiltDeg = Math.max(0, coarseBestTilt - 5); tiltDeg <= Math.min(75, coarseBestTilt + 5); tiltDeg += 1) {
          for (let deltaAzimuth = -20; deltaAzimuth <= 20; deltaAzimuth += 4) {
            const azimuthDeg = normalizeAzimuth(coarseBestAzimuth + deltaAzimuth);
            const candidateValue = evaluate(tiltDeg, azimuthDeg);
            if (candidateValue > best.eq + 1e-7) {
              best = { tiltDeg: tiltDeg, azimuthDeg: azimuthDeg, eq: candidateValue };
            }
          }
        }
        const refinedTilt = best.tiltDeg;
        const refinedAzimuth = best.azimuthDeg;
        for (let deltaAzimuth = -4; deltaAzimuth <= 4; deltaAzimuth += 1) {
          const azimuthDeg = normalizeAzimuth(refinedAzimuth + deltaAzimuth);
          const candidateValue = evaluate(refinedTilt, azimuthDeg);
          if (candidateValue > best.eq + 1e-7) {
            best = { tiltDeg: refinedTilt, azimuthDeg: azimuthDeg, eq: candidateValue };
          }
        }
        const gainPct = baseEquivalentHours > 0 ? (best.eq / baseEquivalentHours - 1) * 100 : 0;
        appState.optimizationResult = { best: best, baseEq: baseEquivalentHours, gainPct: gainPct };
        renderOptimizationResult();
        setSolarStatus(
          'success',
          '寻优完成 · 推荐 ' + formatDegrees(best.tiltDeg) + '° / ' + describeAzimuthWithValue(best.azimuthDeg) +
            ' · 净等效小时 ' + formatInteger(best.eq) + ' h/a'
        );
      } catch (error) {
        console.error(error);
        const errorMessage = error && error.message ? error.message : '寻优过程中发生未知错误。';
        setSolarStatus('error', errorMessage);
        showToast(errorMessage, 'error');
        if (error && error.code === 'NEED_IMPORT') {
          focusImportPanel();
        }
      } finally {
        appState.isOptimizing = false;
        updateBusyUi();
      }
    })();
  }

  function applyOptimizationResult() {
    const optimization = appState.optimizationResult;
    if (!optimization) {
      return;
    }
    $('tiltDeg').value = formatDegrees(optimization.best.tiltDeg);
    $('tiltRange').value = String(optimization.best.tiltDeg);
    $('azimuthDeg').value = formatDegrees(optimization.best.azimuthDeg);
    $('azimuthRange').value = String(optimization.best.azimuthDeg);
    updateOrientationVisual();
    appState.optimizationResult = null;
    renderOptimizationResult();
    handleSolarParameterChanged();
  }

  /* --------------------------------------------------------------------------
   * 风资源结果渲染
   * -------------------------------------------------------------------------- */

  function renderWindSkeletonState() {
    PVWindCharts.disposeAll();
    $('windResultsContent').innerHTML =
      '<div class="skeleton-card"><div class="skeleton-line w-30"></div><div class="skeleton-line h-24 w-60"></div><div class="skeleton-line w-45 no-margin"></div></div>' +
      '<div class="skeleton-kpi-grid"><div class="skeleton-kpi is-primary"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div></div>' +
      '<div class="skeleton-chart-grid"><div class="skeleton-chart"></div><div class="skeleton-chart"></div><div class="skeleton-chart"></div><div class="skeleton-chart"></div></div>';
  }

  function renderWindPlaceholder(message, actionType) {
    PVWindCharts.disposeAll();
    const actionMarkup = actionType === 'site'
      ? '<button type="button" class="btn btn-primary" data-goto="site">前往整体选址</button>'
      : '<button type="button" class="btn btn-primary" id="btnRetryWind">开始计算风资源</button>';
    $('windResultsContent').innerHTML =
      '<div class="state-card">' +
      '<svg class="state-illustration" viewBox="0 0 120 120" fill="none" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="#f2faf8" stroke="#d5ece7"/>' +
      '<path d="M28 44h44a8 8 0 1 0-7.5-10.5M28 62h56a8 8 0 1 1-7 11M28 80h30a7 7 0 1 1-6.5 9.5" stroke="#0f766e" stroke-width="4" stroke-linecap="round"/></svg>' +
      '<h2>风资源分析尚未计算</h2><p>' + escapeHtml(message || '点击「开始计算风资源」获取数据并计算风资源结果。') + '</p>' +
      '<div class="state-actions">' + actionMarkup + '</div></div>';
  }

  function renderWindErrorState(errorMessage) {
    PVWindCharts.disposeAll();
    $('windResultsContent').innerHTML =
      '<div class="state-card">' +
      '<svg class="state-illustration" viewBox="0 0 120 120" fill="none" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="#fffaf1" stroke="#f5e2bd"/>' +
      '<path d="M28 44h44a8 8 0 1 0-7.5-10.5M28 62h56a8 8 0 1 1-7 11M28 80h30a7 7 0 1 1-6.5 9.5" stroke="#b45309" stroke-width="4" stroke-linecap="round"/>' +
      '<circle cx="88" cy="36" r="15" fill="#ffffff" stroke="#e7d3ad" stroke-width="2"/><path d="M88 28v9M88 42v.5" stroke="#b45309" stroke-width="3" stroke-linecap="round"/></svg>' +
      '<h2>风资源计算未完成</h2><p>当前数据或参数暂时无法完成风资源评估。请检查数据源是否包含 100 米/10 米风速，或调整机组参数。</p>' +
      '<div class="error-detail">' + escapeHtml(errorMessage) + '</div>' +
      '<div class="state-actions"><button type="button" class="btn btn-primary" id="btnRetryWind">重试</button>' +
      '<button type="button" class="btn btn-secondary" data-goto="site">返回整体选址</button></div></div>';
  }

  function buildWindMetaPills(context) {
    const summary = context.result.summary;
    const meta = context.dataInfo.meta;
    const pills = [];
    const completenessPercent = summary.completeness * 100;
    pills.push('<span class="meta-pill' + (completenessPercent < 99.5 ? ' is-warning' : '') + '"><span class="pill-dot"></span>数据完整率 ' + formatNumber(completenessPercent, 1) + '%</span>');
    if (summary.periodYears < 0.9) {
      pills.push('<span class="meta-pill is-warning">时段不足一年 · 指标已年化</span>');
    }
    if (meta.isDemoSample) {
      pills.push('<span class="meta-pill is-demo" title="' + escapeHtml(meta.sampleDescription || '演示导入文件') + '">演示导入文件 · 非 ' + escapeHtml(meta.sourceName) + ' 实测数据</span>');
    }
    if (context.dataInfo.isImport) {
      pills.push('<span class="meta-pill">' + escapeHtml(meta.format || 'CSV') + ' · ' + formatInteger(meta.rowCount) + ' 行</span>');
      pills.push('<span class="meta-pill">时段 ' + escapeHtml(meta.startDate) + ' 至 ' + escapeHtml(meta.endDate) + '</span>');
    } else {
      pills.push('<span class="meta-pill">网格 ' + formatCoordinate(meta.gridLatitude, 'N', 'S') + ', ' + formatCoordinate(meta.gridLongitude, 'E', 'W') + '</span>');
      if (Number.isFinite(meta.elevationM)) {
        pills.push('<span class="meta-pill">海拔 ' + formatInteger(meta.elevationM) + ' m</span>');
      }
      pills.push('<span class="meta-pill">' + escapeHtml(meta.timezoneNote || '') + '</span>');
    }
    pills.push('<span class="meta-pill">100 m 轮毂 · 逐时 ' + formatInteger(summary.periodHours) + ' 条</span>');
    if (meta.sourceId === 'nasaPower') {
      pills.push('<span class="meta-pill is-warning">100m 风速由 10/50m 幂律外推</span>');
    }
    return pills.join('');
  }

  function buildWindKpiHtml(context) {
    const summary = context.result.summary;
    const energyDisplay = formatEnergyDisplay(summary.annualNetEnergyKwh);
    const dominant = summary.dominantDirection;
    return (
      '<div class="kpi-grid">' +
      '<div class="kpi-card kpi-primary kpi-wind"><div><div class="kpi-label-row"><span class="kpi-label">风资源等效小时</span><span class="kpi-tag">净 · 年化</span></div>' +
      '<div class="kpi-value"><span>' + formatInteger(summary.equivalentHoursNet) + '</span><span class="kpi-unit">h/a</span></div>' +
      '<div class="kpi-desc">参考机组年上网电量 ÷ 额定容量（' + formatInteger(summary.ratedPowerKw) + ' kW）</div></div>' +
      '<div class="kpi-mini-row"><div><span>毛等效小时</span><strong>' + formatInteger(summary.equivalentHoursGross) + '<small>h/a</small></strong></div>' +
      '<div><span>容量因子</span><strong>' + (summary.capacityFactor * 100).toFixed(1) + '<small>%</small></strong></div></div></div>' +
      '<div class="kpi-card"><div class="kpi-label">年均风速（100 m）</div><div class="kpi-value"><span>' + formatNumber(summary.meanWindMs, 2) + '</span><span class="kpi-unit">m/s</span></div><div class="kpi-desc">标准差 ' + formatNumber(summary.standardDeviationMs, 2) + ' m/s · 有效风速占比 <strong>' + summary.effectiveHoursPct.toFixed(1) + '%</strong></div></div>' +
      '<div class="kpi-card"><div class="kpi-label">平均风功率密度</div><div class="kpi-value"><span>' + formatNumber(summary.meanWpdWm2, 1) + '</span><span class="kpi-unit">W/m²</span></div><div class="kpi-desc">Weibull 理论值 <strong>' + formatNumber(summary.weibullWpdWm2, 1) + ' W/m²</strong></div></div>' +
      '<div class="kpi-card"><div class="kpi-label">Weibull 分布参数</div><div class="kpi-value"><span>' + (summary.weibullK ? summary.weibullK.toFixed(2) : '—') + '</span><span class="kpi-unit">k</span></div><div class="kpi-desc">尺度参数 <strong>c = ' + (summary.weibullC ? summary.weibullC.toFixed(2) : '—') + ' m/s</strong></div></div>' +
      '<div class="kpi-card"><div class="kpi-label">年上网电量（参考机组）</div><div class="kpi-value"><span>' + escapeHtml(energyDisplay.value) + '</span><span class="kpi-unit">' + escapeHtml(energyDisplay.unit) + '</span></div><div class="kpi-desc">主导风向 <strong>' + escapeHtml(dominant ? dominant.name + ' ' + dominant.abbreviation + ' · ' + dominant.sharePct.toFixed(1) + '%' : '不可用') + '</strong></div></div>' +
      '</div>'
    );
  }

  function buildWindInsightHtml(context) {
    const summary = context.result.summary;
    const dominant = summary.dominantDirection;
    return (
      '<div class="insight-strip">' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>资源条件</strong>：100 m 年均风速 ' + formatNumber(summary.meanWindMs, 2) + ' m/s，平均风功率密度 ' + formatNumber(summary.meanWpdWm2, 1) + ' W/m²，主导风向 ' + escapeHtml(dominant ? dominant.name + '（' + dominant.abbreviation + '）' : '不可用') + '。</div></div>' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>发电表现</strong>：参考机组净等效小时 ' + formatInteger(summary.equivalentHoursNet) + ' h/a，容量因子 ' + (summary.capacityFactor * 100).toFixed(1) + '%，综合折减率 ' + (summary.totalLossRate * 100).toFixed(1) + '%。</div></div>' +
      '<div class="insight-item"><span class="insight-dot"></span><div class="insight-text"><strong>分布特征</strong>：Weibull k = ' + (summary.weibullK ? summary.weibullK.toFixed(2) : '—') + '、c = ' + (summary.weibullC ? summary.weibullC.toFixed(2) : '—') + ' m/s，有效风速占比 ' + summary.effectiveHoursPct.toFixed(1) + '%，平均空气密度 ' + formatNumber(summary.meanAirDensity, 3) + ' kg/m³。</div></div>' +
      '</div>'
    );
  }

  function buildWindChartsHtml(context) {
    const summary = context.result.summary;
    const dominant = summary.dominantDirection;
    return (
      '<div class="chart-grid">' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>月度平均风速与风功率密度</h3><p>柱：100 m 平均风速（m/s）；线：平均风功率密度（W/m²）</p></div></div><div id="chartWindMonthly" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>风向玫瑰图（100 m）</h3><p>16 方位来向分布；可切换出现频率与风能占比</p></div>' +
      '<div class="rose-head-tools"><span class="heading-badge">主导 ' + escapeHtml(dominant ? dominant.name + ' ' + dominant.abbreviation : '—') + '</span>' +
      '<div class="segmented rose-mode-segmented" role="group" aria-label="风玫瑰显示模式"><button type="button" class="seg-btn' + (appState.windRoseMode === 'frequency' ? ' is-active' : '') + '" data-rose-mode="frequency">频率</button><button type="button" class="seg-btn' + (appState.windRoseMode === 'energy' ? ' is-active' : '') + '" data-rose-mode="energy">能量占比</button></div></div></div><div id="chartWindRose" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>风速频率分布与 Weibull 拟合</h3><p>柱：实测风速频率（%）；线：Weibull 概率密度积分（%）</p></div></div><div id="chartWindWeibull" class="chart"></div></section>' +
      '<section class="card chart-card"><div class="card-heading"><div><h3>参考机组功率曲线</h3><p>简化三次方模型：切入 → 额定 → 切出</p></div><span class="heading-badge">' + formatNumber(summary.ratedPowerMw, 2) + ' MW · Ø' + formatNumber(summary.rotorDiameterM, 0) + ' m</span></div><div id="chartWindPowerCurve" class="chart"></div></section>' +
      '</div>'
    );
  }

  function buildWindTableHtml(context) {
    const result = context.result;
    const summary = result.summary;
    const rowsHtml = result.monthly.map(function (monthItem) {
      return (
        '<tr><td>' + escapeHtml(monthItem.label) + '</td><td>' + formatNumber(monthItem.avgSpeedMs, 2) + '</td><td>' + formatNumber(monthItem.avgWpdWm2, 1) + '</td><td>' + escapeHtml(monthItem.dominantDirection ? monthItem.dominantDirection.name + '（' + monthItem.dominantDirection.abbreviation + '）' : '—') + '</td><td>' + formatNumber(monthItem.grossKwh / 1000, 1) + '</td><td>' + formatNumber(monthItem.netKwh / 1000, 1) + '</td><td>' + formatNumber(monthItem.equivalentHours, 1) + '</td><td>' + formatNumber(monthItem.capacityFactor * 100, 1) + '</td><td>' + formatNumber(monthItem.effectiveHoursPct, 1) + '</td></tr>'
      );
    }).join('');
    const totalLabel = summary.periodYears === 1 ? '全年' : '年均';
    const dominant = summary.dominantDirection;
    return (
      '<section class="card table-card"><div class="card-heading"><div><h3>月度风资源统计</h3><p>风速、风功率密度、主导风向与参考机组发电量；末行为全年 / 年均</p></div></div>' +
      '<div class="table-scroll-hint">左右滑动查看完整指标</div>' +
      '<div class="table-scroll"><table class="monthly-table monthly-table-wide"><thead><tr><th>月份</th><th>平均风速 (m/s)</th><th>风功率密度 (W/m²)</th><th>主导风向</th><th>毛发电量 (MWh)</th><th>净上网电量 (MWh)</th><th>等效小时 (h)</th><th>容量因子 (%)</th><th>有效风速占比 (%)</th></tr></thead><tbody>' +
      rowsHtml + '</tbody><tfoot><tr><td>' + totalLabel + '</td><td>' + formatNumber(summary.meanWindMs, 2) + '</td><td>' + formatNumber(summary.meanWpdWm2, 1) + '</td><td>' + escapeHtml(dominant ? dominant.name + '（' + dominant.abbreviation + '）' : '—') + '</td><td>' + formatNumber(summary.annualGrossEnergyKwh / 1000, 1) + '</td><td>' + formatNumber(summary.annualNetEnergyKwh / 1000, 1) + '</td><td>' + formatNumber(summary.equivalentHoursNet, 1) + '</td><td>' + formatNumber(summary.capacityFactor * 100, 1) + '</td><td>' + formatNumber(summary.effectiveHoursPct, 1) + '</td></tr></tfoot></table></div></section>'
    );
  }

  function buildWindMethodologyHtml(context) {
    const summary = context.result.summary;
    const meta = context.dataInfo.meta;
    const warnings = (meta.warnings || []).filter(function (warning) {
      return warning.indexOf('100') !== -1 || warning.indexOf('风速') !== -1 || warning.indexOf('风向') !== -1;
    });
    return (
      '<section class="card method-card" id="windMethodology">' +
      '<div class="card-heading"><div><h3>风资源数据与算法说明</h3><p>100 m 轮毂高度、逐时空气密度与参考机组简化模型</p></div><span class="heading-badge">' + escapeHtml(meta.sourceName) + ' · 逐时</span></div>' +
      '<div class="method-grid">' +
      '<div class="method-block"><h4>1. 100 m 风速与空气密度</h4><p>Open-Meteo 直接提供 100 m 风速与风向；NASA POWER 由 10 m 与 50 m 风速按幂律外推（切变指数逐时限幅 0.05–0.60），100 m 风向采用 50 m 风向；导入文件缺少 100 m 风速时按 10 m 风速以 1/7 幂律外推。</p><code class="formula">v100 = v50 · 2^α，α = ln(v50/v10) / ln(5)\nρ = p / (R · T)，p = 101325 · (1 − 2.25577e−5 · z)^5.25588</code><p>空气密度按逐时气温与场址海拔计算，R = 287.05 J/(kg·K)。</p></div>' +
      '<div class="method-block"><h4>2. 风功率密度与 Weibull 分布</h4><p>风功率密度按逐时风速立方计算；Weibull 参数由均值与标准差做矩估计，并用 Newton 迭代求解形状参数 k。</p><code class="formula">WPD = ½ · ρ · v³\nΓ(1+2/k) / Γ(1+1/k)² = 1 + (σ/μ)²\nc = μ / Γ(1+1/k)</code><p>风玫瑰按 16 方位统计来向频率、风能占比（v³）、平均风速与平均 WPD。</p></div>' +
      '<div class="method-block"><h4>3. 参考机组功率曲线</h4><p>采用简化三次方功率曲线：低于切入风速或高于切出风速出力为 0；介于切入与额定之间按风速立方插值；达到额定后保持额定功率。</p><code class="formula">P(v) = 0，v &lt; v_in 或 v ≥ v_out\nP(v) = P_r · (v³ − v_in³) / (v_r³ − v_in³)，v_in ≤ v &lt; v_r\nP(v) = P_r，v_r ≤ v &lt; v_out</code><p>参考机组：' + formatNumber(summary.ratedPowerMw, 2) + ' MW / Ø' + formatNumber(summary.rotorDiameterM, 0) + ' m，切入 ' + formatNumber(summary.cutInMs, 1) + ' m/s、额定 ' + formatNumber(summary.ratedMs, 1) + ' m/s、切出 ' + formatNumber(summary.cutOutMs, 1) + ' m/s。</p></div>' +
      '<div class="method-block"><h4>4. 等效小时与容量因子</h4><p>逐时出力累加得到毛发电量，乘以 (1 − 综合折减率) 得到净上网电量；等效小时按额定容量归一化，跨年时段按年化值展示。</p><code class="formula">h_eq = E_net,annual / P_rated\nCF = h_eq / 8760\nE_net = E_gross · (1 − l_wind)</code><p>综合折减率汇总尾流、可利用率、电气线损、限电等全部损失，默认 12%。</p></div>' +
      '</div>' +
      '<div class="method-notes"><h4>口径与限制</h4><ul>' +
      '<li><strong>轮毂高度：</strong>固定 100 m；不进行 100 m 到其他轮毂高度的外推。</li>' +
      '<li><strong>机组模型：</strong>简化三次方功率曲线，不使用厂家实测功率曲线、推力系数与湍流模型；比功率仅作展示。</li>' +
      '<li><strong>损失：</strong>综合折减率为恒定比例，不逐时模拟尾流、限电与停机。</li>' +
      '<li><strong>结果定位：</strong>用于前期风资源初判与方案比选，不替代测风塔/激光雷达实测、WAsP / WindPRO / Openwind 等专业风资源评估与银行级 P90 分析。</li>' +
      '<li><strong>数据源差异：</strong>再分析数据在复杂地形与近海区域可能偏差较大；商业项目应使用测风数据或已授权的 SolarGIS / Meteonorm 等数据校正。</li>' +
      '</ul></div>' +
      '<div class="source-note">' + (context.dataInfo.isImport
        ? '本次结果由 <strong>' + escapeHtml(meta.sourceName) + '</strong> 格式导入文件 <strong>' + escapeHtml(meta.fileName) + '</strong> 驱动，覆盖 ' + escapeHtml(meta.startDate) + ' 至 ' + escapeHtml(meta.endDate) + '。' + (meta.isDemoSample ? '该文件为演示数据，非商业源实测。' : '')
        : '本次 100 m 风资源数据来自 <strong>' + escapeHtml(meta.sourceName) + '</strong>（' + escapeHtml(meta.datasetName) + '），网格点约 ' + formatCoordinate(meta.gridLatitude, 'N', 'S') + '，' + formatCoordinate(meta.gridLongitude, 'E', 'W') + '，海拔 ' + (Number.isFinite(meta.elevationM) ? formatInteger(meta.elevationM) + ' m' : '—') + '。') +
      '</div>' +
      (warnings.length
        ? '<details class="request-details" open><summary>风资源数据提示</summary><ul class="warning-list">' + warnings.map(function (warning) { return '<li>' + escapeHtml(warning) + '</li>'; }).join('') + '</ul></details>'
        : '') +
      '</section>'
    );
  }

  function renderWindResults(context) {
    const result = context.result;
    const config = context.config;
    const meta = context.dataInfo.meta;
    const siteName = context.siteName;
    const sourceDisplay = meta.sourceName + (meta.isDemoSample ? '（演示文件）' : '');
    const titleText = siteName + ' · 100 m 风资源评估';
    const subtitleText =
      sourceDisplay + ' · ' + meta.startDate + ' 至 ' + meta.endDate + ' · 轮毂 100 m · 参考机组 ' +
      formatNumber(config.ratedPowerMw, 2) + ' MW / Ø' + formatNumber(config.rotorDiameterM, 0) + ' m';

    PVWindCharts.disposeAll();
    $('windResultsContent').innerHTML =
      '<div class="results-header-card">' +
      '<div><span class="eyebrow">WIND ASSESSMENT</span><h2 class="results-title">' + escapeHtml(titleText) + '</h2>' +
      '<p class="results-subtitle">' + escapeHtml(subtitleText) + '</p></div>' +
      '<div class="results-actions"><button type="button" class="btn btn-ghost" id="btnGoExportFromWind">前往导出数据 →</button></div>' +
      '</div>' +
      '<div class="meta-pills">' + buildWindMetaPills(context) + '</div>' +
      buildWindKpiHtml(context) +
      buildWindInsightHtml(context) +
      buildWindChartsHtml(context) +
      buildWindTableHtml(context) +
      buildWindMethodologyHtml(context);

    PVLazyLoader.loadEcharts(function () {
      PVWindCharts.disposeAll();
      PVWindCharts.renderAll(result, config, appState.windRoseMode);
      syncWindConfigSummary();
    });
  }

  function setWindRoseMode(mode) {
    appState.windRoseMode = mode === 'energy' ? 'energy' : 'frequency';
    $$('.rose-mode-segmented .seg-btn').forEach(function (button) {
      button.classList.toggle('is-active', button.getAttribute('data-rose-mode') === appState.windRoseMode);
    });
    PVLazyLoader.loadEcharts(function () {
      PVWindCharts.setRoseMode(appState.windRoseMode);
    });
  }

  /* --------------------------------------------------------------------------
   * 导出数据页
   * -------------------------------------------------------------------------- */

  function renderExportSkeleton() {
    $('exportGroups').innerHTML = '<div class="skeleton-line w-80"></div><div class="skeleton-line w-60"></div><div class="skeleton-line w-45 no-margin"></div>';
    $('exportPreview').innerHTML = '<div class="export-empty"><strong>正在准备导出数据…</strong>请稍候，正在计算光资源与 100 米风资源结果。</div>';
    $('exportColumnCountBadge').textContent = '— 列';
    $('exportRowCountBadge').textContent = '— 行';
  }

  function renderExportPlaceholder(message) {
    $('exportGroups').innerHTML =
      '<div class="export-empty"><strong>尚未进行资源评估</strong>' +
      escapeHtml(message || '请先回到「整体选址」点击「开始评估」完成评估，再进入本页导出数据。') +
      '</div>';
    $('exportPreview').innerHTML =
      '<div class="export-empty"><strong>暂无可导出的数据</strong>完成整体选址评估后，将在此生成按“时间 → 光资源（GHI）→ 风资源（100米处）→ 其他”排序的数据预览。</div>';
    $('exportColumnCountBadge').textContent = '— 列';
    $('exportRowCountBadge').textContent = '— 行';
    $('exportPreviewSubtitle').textContent = '显示前 8 行，列顺序与导出文件一致';
    $('exportSelectionHint').textContent = '尚未进行资源评估 · 请先在整体选址点击「开始评估」';
  }

  function formatPreviewCell(value, column) {
    if (value === null || value === undefined) {
      return '—';
    }
    if (column.type === 'string') {
      return String(value);
    }
    if (!Number.isFinite(Number(value))) {
      return '—';
    }
    if (column.type === 'integer') {
      return String(Math.round(Number(value)));
    }
    return formatNumber(Number(value), column.digits === undefined ? 2 : column.digits);
  }

  function buildExportPreviewTableHtml(table, rowLimit) {
    const groupClassMap = { time: 'group-time', solar: 'group-solar', wind: 'group-wind', other: 'group-other' };
    const groupRow = table.groups.map(function (group) {
      return '<th colspan="' + group.columns.length + '" class="' + groupClassMap[group.id] + '">' + escapeHtml(group.title) + '</th>';
    }).join('');
    const columnRow = table.columns.map(function (column) {
      return '<th>' + escapeHtml(column.unit ? column.label + ' (' + column.unit + ')' : column.label) + '</th>';
    }).join('');
    const bodyRows = table.rows.slice(0, rowLimit).map(function (row) {
      return '<tr>' + table.columns.map(function (column) {
        return '<td>' + escapeHtml(formatPreviewCell(row[column.key], column)) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<table class="export-preview-table"><thead><tr class="group-row">' + groupRow + '</tr><tr class="column-row">' + columnRow + '</tr></thead><tbody>' + bodyRows + '</tbody></table>';
  }

  function formatPriceInputValue(value) {
    return Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '0.00';
  }

  function renderExportPage(bundle) {
    const allGroups = ExportBuilder.buildHourlyTable(bundle).groups;
    const groupClassMap = { time: '', solar: 'is-solar', wind: 'is-wind', other: 'is-other' };
    $('exportGroups').innerHTML = allGroups.map(function (group, groupIndex) {
      return (
        '<div class="export-group ' + groupClassMap[group.id] + '"><div class="export-group-head">' +
        '<span class="export-group-index">' + (groupIndex + 1) + '</span><span class="export-group-title">' + escapeHtml(group.title) + '</span>' +
        '<span class="export-group-sub">' + escapeHtml(group.subtitle) + '</span></div><div class="export-group-columns">' +
        group.columns.map(function (column) {
          const isChecked = appState.selectedExportColumnKeys.has(column.key);
          const isPrice = ExportBuilder.PRICE_COLUMN_KEYS.indexOf(column.key) !== -1;
          const labelText = escapeHtml(column.label);
          const unitText = column.unit ? '<small>' + escapeHtml(column.unit) + '</small>' : '';
          const checkboxId = 'exportCol_' + column.key;
          const checkbox = '<input type="checkbox" class="export-col-checkbox" data-column-key="' + escapeHtml(column.key) + '"' +
            ' id="' + checkboxId + '"' + (isChecked ? ' checked' : '') + ' aria-label="导出' + labelText + '" />';
          if (isPrice) {
            return (
              '<div class="export-col-chip has-price-input' + (isChecked ? ' is-selected' : '') + '" title="勾选后导出此列，可输入自定义电价">' +
              '<label for="' + checkboxId + '">' + labelText + '</label>' +
              '<input type="number" class="export-price-input" data-price-key="' + escapeHtml(column.key) + '"' +
              ' value="' + escapeHtml(formatPriceInputValue(appState.priceOverrides[column.key])) + '"' +
              ' min="0" max="100" step="0.01" aria-label="' + labelText + '数值（元/kWh）" />' +
              unitText + checkbox + '</div>'
            );
          }
          return (
            '<label class="export-col-chip' + (isChecked ? ' is-selected' : '') + '" title="勾选后导出此列">' +
            '<span>' + labelText + '</span>' + unitText + checkbox + '</label>'
          );
        }).join('') +
        '</div></div>'
      );
    }).join('');
    updateExportPreviewAndStatus();
  }

  function updateExportPreviewAndStatus() {
    if (!appState.exportBundle) {
      return;
    }
    const bundle = appState.exportBundle;
    const table = ExportBuilder.buildHourlyTable(bundle, appState.selectedExportColumnKeys, appState.priceOverrides);
    $('exportPreview').innerHTML = table.columns.length > 0
      ? buildExportPreviewTableHtml(table, 8)
      : '<div class="export-empty"><strong>未勾选任何列</strong>请至少勾选 1 个字段后再导出逐时数据。</div>';
    $('exportColumnCountBadge').textContent = table.columns.length + ' 列';
    $('exportRowCountBadge').textContent = formatInteger(table.rows.length) + ' 行';
    $('exportSelectionHint').textContent = '已勾选 ' + table.columns.length + ' 项 · 电价可输入自定义值 · 逐时 CSV 仅导出勾选列（按固定分组排序）';
    $('exportPreviewSubtitle').textContent =
      '显示前 ' + Math.min(8, table.rows.length) + ' 行 / 共 ' + formatInteger(table.rows.length) + ' 行，列顺序与导出文件一致';
    if (bundle.windResult === null) {
      $('exportPreviewSubtitle').textContent += '（当前数据不含 100 米风速，风资源列为空）';
    }
    if (table.columns.length > 0) {
      setExportStatus(
        'success',
        '已准备 ' + formatInteger(table.rows.length) + ' 行 · ' + table.columns.length +
          ' 列 · 时间 → 光资源（GHI）→ 风资源（100米处）→ 其他'
      );
    } else {
      setExportStatus('pending', '请至少勾选 1 个导出列');
    }
  }

  function refreshExportSelectionUi() {
    if (!appState.exportBundle) {
      return;
    }
    renderExportPage(appState.exportBundle);
  }

  function runExportPreparation(options) {
    const runOptions = options || {};
    if (appState.isLoading || appState.isOptimizing) {
      return Promise.resolve();
    }
    const inputs = readInputs();
    const siteValidation = validateSiteInputs(inputs);
    if (!siteValidation.valid) {
      handleValidationError(siteValidation);
      return Promise.resolve();
    }
    const solarValidation = validateSolarInputs(inputs);
    if (!solarValidation.valid) {
      handleValidationError(solarValidation);
      return Promise.resolve();
    }
    const windValidation = validateWindInputs(inputs);
    if (!windValidation.valid) {
      handleValidationError(windValidation);
      return Promise.resolve();
    }

    appState.isLoading = true;
    appState.loadingScope = 'export';
    updateBusyUi();
    const startedAt = performance.now();
    if (appState.activePage === 'export') {
      renderExportSkeleton();
      setExportStatus('loading', '正在准备导出数据…');
    }

    return (async function () {
      try {
        const dataInfo = await ensurePreparedData(inputs, function (message) {
          if (appState.activePage === 'export') {
            setExportStatus('loading', message);
          }
        });
        if (appState.activePage === 'export') {
          setExportStatus('loading', '正在计算光资源与 100 米风资源结果…');
          await nextFrame();
        }
        const solarSimulation = runSolarSimulation(inputs, dataInfo);
        const solarContext = makeSolarContext(inputs, dataInfo, solarSimulation, 0, dataInfo.fromCache);
        let windContext = null;
        if (dataInfo.meta.hasWind100 !== false) {
          try {
            const windSimulation = runWindSimulation(inputs, dataInfo);
            windContext = makeWindContext(inputs, dataInfo, windSimulation, 0, dataInfo.fromCache);
          } catch (windError) {
            windContext = null;
          }
        }
        const durationMs = performance.now() - startedAt;
        solarContext.durationMs = durationMs;
        if (windContext) {
          windContext.durationMs = durationMs;
        }
        const bundle = {
          inputs: inputs,
          siteName: getSiteName(inputs),
          dataInfo: dataInfo,
          solarContext: solarContext,
          windContext: windContext,
          solarResult: solarContext.result,
          windResult: windContext ? windContext.result : null,
          siteSignature: dataInfo.signature,
          solarConfigSignature: solarContext.configSignature,
          windConfigSignature: computeWindConfigSignature(inputs),
          generatedAt: new Date()
        };
        appState.dataInfo = dataInfo;
        appState.solarContext = solarContext;
        appState.windContext = windContext;
        appState.exportBundle = bundle;
        if (appState.siteAssessment && appState.siteAssessment.siteSignature === dataInfo.signature) {
          appState.siteAssessment.solarContext = solarContext;
          appState.siteAssessment.windContext = windContext;
          appState.siteAssessment.windError = windContext ? null : '当前数据不含 100 米风速，无法进行风资源分析。';
        }
        appState.hasCompletedFirstRun = true;
        updateSiteContextStrips();
        if (appState.activePage === 'export') {
          renderExportPage(bundle);
          const table = ExportBuilder.buildHourlyTable(bundle, appState.selectedExportColumnKeys, appState.priceOverrides);
          setExportStatus(
            'success',
            '已准备 ' + formatInteger(table.rows.length) + ' 行 · ' + table.columns.length +
              ' 列 · 时间 → 光资源（GHI）→ 风资源（100米处）→ 其他'
          );
        }
        syncActivePageAfterBackgroundRun('export');
      } catch (error) {
        console.error(error);
        const errorMessage = error && error.message ? error.message : '导出数据准备失败。';
        appState.exportBundle = null;
        if (appState.activePage === 'export') {
          renderExportPlaceholder(errorMessage);
          setExportStatus('error', errorMessage);
        }
        showToast(errorMessage, 'error');
        if (error && error.code === 'NEED_IMPORT') {
          focusImportPanel();
        }
      } finally {
        appState.isLoading = false;
        appState.loadingScope = null;
        updateBusyUi();
        if (appState.activePage === 'export' && runOptions.scrollOnMobile && window.innerWidth <= 980) {
          $('exportGroups').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    })();
  }

  function downloadTextFile(fileName, text, mimeType) {
    const blob = new Blob([text], { type: mimeType || 'text/csv;charset=utf-8' });
    const downloadUrl = URL.createObjectURL(blob);
    const linkElement = document.createElement('a');
    linkElement.href = downloadUrl;
    linkElement.download = fileName;
    document.body.appendChild(linkElement);
    linkElement.click();
    document.body.removeChild(linkElement);
    setTimeout(function () {
      URL.revokeObjectURL(downloadUrl);
    }, 1500);
  }

  function sanitizeFileNamePart(text) {
    return String(text || '结果').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');
  }

  function getExportFileBaseName() {
    const bundle = appState.exportBundle;
    if (!bundle) {
      return 'WindPVsource';
    }
    const meta = bundle.dataInfo.meta;
    return 'WindPVsource_' + sanitizeFileNamePart(bundle.siteName) + '_' + sanitizeFileNamePart(meta.startDate + '_' + meta.endDate);
  }

  function exportHourlyGrouped() {
    const bundle = appState.exportBundle;
    if (!bundle) {
      showToast('请先等待导出数据准备完成。', 'error');
      return;
    }
    const table = ExportBuilder.buildHourlyTable(bundle, appState.selectedExportColumnKeys, appState.priceOverrides);
    if (table.columns.length === 0) {
      showToast('请至少勾选 1 个导出列。', 'error');
      return;
    }
    const csvText = ExportBuilder.buildHourlyCsv(bundle, appState.selectedExportColumnKeys, appState.priceOverrides);
    downloadTextFile(getExportFileBaseName() + '_逐时数据.csv', '\uFEFF' + csvText);
    setExportStatus(
      'success',
      '逐时数据 CSV 已生成 · ' + formatInteger(table.rows.length) + ' 行 · ' + table.columns.length +
        ' 列 · 时间 → 光资源（GHI）→ 风资源（100米处）→ 其他'
    );
    showToast('逐时数据 CSV 已生成（' + formatInteger(table.rows.length) + ' 行）。', 'success');
  }

  function exportSummaryGrouped() {
    const bundle = appState.exportBundle;
    if (!bundle) {
      showToast('请先等待导出数据准备完成。', 'error');
      return;
    }
    const csvText = ExportBuilder.buildSummaryCsv(bundle);
    downloadTextFile(getExportFileBaseName() + '_汇总数据.csv', '\uFEFF' + csvText);
    setExportStatus(
      'success',
      '汇总数据 CSV 已生成 · 依次包含时间与场址、光资源（GHI）、风资源（100米处）、其他参数及月度表'
    );
    showToast('汇总数据 CSV 已生成。', 'success');
  }

  /* --------------------------------------------------------------------------
   * 事件绑定
   * -------------------------------------------------------------------------- */

  function bindEvents() {
    $$('.nav-item').forEach(function (navElement) {
      navElement.addEventListener('click', function () {
        navigateTo(navElement.getAttribute('data-page'));
      });
    });
    $('btnSidebarSite').addEventListener('click', function () {
      navigateTo('site');
    });

    document.addEventListener('click', function (event) {
      const gotoElement = event.target.closest('[data-goto]');
      if (gotoElement) {
        event.preventDefault();
        navigateTo(gotoElement.getAttribute('data-goto'));
      }
    });

    $('btnSolarBackToSite').addEventListener('click', function () {
      navigateTo('site');
    });
    $('btnWindBackToSite').addEventListener('click', function () {
      navigateTo('site');
    });
    $('btnExportBackToSite').addEventListener('click', function () {
      navigateTo('site');
    });
    $('btnGoExportFromSite').addEventListener('click', function () {
      navigateTo('export');
    });
    $('btnDismissPreviewNotice').addEventListener('click', function () {
      $('previewNotice').hidden = true;
    });

    $('sitePreset').addEventListener('change', function () {
      const presetId = $('sitePreset').value;
      applySitePreset(presetId === 'custom' ? null : presetId);
    });
    ['latitude', 'longitude'].forEach(function (fieldId) {
      $(fieldId).addEventListener('input', function () {
        $(fieldId).classList.remove('is-invalid');
        syncSitePresetFromCoordinates();
        updateLocalOffsetNote();
        updateMapBadgeAndMarker();
        scheduleMapRecenter(parseNumberInput('latitude'), parseNumberInput('longitude'));
        updateGlobalContextUi();
        handleSiteChanged();
      });
    });
    $$('.quick-chips .mini-chip').forEach(function (chipElement) {
      chipElement.addEventListener('click', function () {
        const range = getQuickRange(chipElement.getAttribute('data-range'));
        $('startDate').value = range.startDate;
        $('endDate').value = range.endDate;
        handleSiteChanged();
      });
    });
    ['startDate', 'endDate'].forEach(function (fieldId) {
      $(fieldId).addEventListener('change', function () {
        $(fieldId).classList.remove('is-invalid');
        handleSiteChanged();
      });
    });
    $$('input[name="dataSource"]').forEach(function (radioElement) {
      radioElement.addEventListener('change', function () {
        if (radioElement.checked) {
          selectDataSource(radioElement.value);
        }
      });
    });
    $('btnSiteAssess').addEventListener('click', function () {
      runSiteAssessment({ scrollOnMobile: true });
    });
    $('btnMapLocate').addEventListener('click', function () {
      const latitude = parseNumberInput('latitude');
      const longitude = parseNumberInput('longitude');
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        showToast('请先输入有效的经纬度。', 'error');
        return;
      }
      if (!MapPicker.focus(latitude, longitude, 7)) {
        showToast('当前环境地图未连接，已保留经纬度输入方式。', 'info');
      }
    });
    $('mapSourceSelect').addEventListener('change', handleMapSourceSelectChange);
    $('btnApplyMapKey').addEventListener('click', handleApplyMapKey);
    $('mapKeyInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleApplyMapKey();
      }
    });
    $('btnMapZoomIn').addEventListener('click', function () {
      if (!MapPicker.zoomBy(1.4)) {
        showToast('当前底图不支持缩放。', 'info');
      }
    });
    $('btnMapZoomOut').addEventListener('click', function () {
      if (!MapPicker.zoomBy(1 / 1.4)) {
        showToast('当前底图不支持缩放。', 'info');
      }
    });

    const dropzone = $('dropzone');
    const fileInput = $('fileInput');
    dropzone.addEventListener('click', function () {
      fileInput.click();
    });
    dropzone.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });
    ['dragenter', 'dragover'].forEach(function (eventName) {
      dropzone.addEventListener(eventName, function (event) {
        event.preventDefault();
        event.stopPropagation();
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (eventName) {
      dropzone.addEventListener(eventName, function (event) {
        event.preventDefault();
        event.stopPropagation();
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', function (event) {
      const droppedFile = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
      handleFileObject(droppedFile);
    });
    fileInput.addEventListener('change', function () {
      const selectedFile = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
      handleFileObject(selectedFile);
      fileInput.value = '';
    });
    $('btnLoadSample').addEventListener('click', function () {
      loadSampleFileWithDemo(appState.dataSourceId);
    });
    $('btnClearImport').addEventListener('click', function () {
      clearImportedData(appState.dataSourceId);
    });
    ['importTimestampMeaning', 'importTimeBasis', 'importRadiationUnit'].forEach(function (fieldId) {
      $(fieldId).addEventListener('change', function () {
        reparseCurrentImportAndRefresh();
      });
    });

    $$('.step-tab[data-step]').forEach(function (tabElement) {
      tabElement.addEventListener('click', function () {
        setActiveSolarStep(tabElement.getAttribute('data-step'));
      });
      tabElement.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
          return;
        }
        const nextStep = tabElement.getAttribute('data-step') === 'array' ? 'loss' : 'array';
        setActiveSolarStep(nextStep);
        (nextStep === 'loss' ? $('stepTabLoss') : $('stepTabArray')).focus();
      });
    });
    ['dcCapacityMw', 'dcAcRatio'].forEach(function (fieldId) {
      $(fieldId).addEventListener('input', function () {
        $(fieldId).classList.remove('is-invalid');
        handleSolarParameterChanged();
      });
    });
    $('tiltRange').addEventListener('input', function () {
      syncTiltInputs('range');
      handleSolarParameterChanged();
    });
    $('tiltDeg').addEventListener('input', function () {
      $('tiltDeg').classList.remove('is-invalid');
      syncTiltInputs('number');
      handleSolarParameterChanged();
    });
    $('azimuthRange').addEventListener('input', function () {
      syncAzimuthInputs('range');
      handleSolarParameterChanged();
    });
    $('azimuthDeg').addEventListener('input', function () {
      $('azimuthDeg').classList.remove('is-invalid');
      syncAzimuthInputs('number');
      handleSolarParameterChanged();
    });
    $$('.azimuth-presets .mini-chip').forEach(function (chipElement) {
      chipElement.addEventListener('click', function () {
        const azimuthValue = Number(chipElement.getAttribute('data-azimuth'));
        $('azimuthDeg').value = String(azimuthValue);
        $('azimuthRange').value = String(azimuthValue);
        updateOrientationVisual();
        handleSolarParameterChanged();
      });
    });
    $('btnOptimize').addEventListener('click', function () {
      runOptimization();
    });
    $$('#lossModeSegmented .seg-btn').forEach(function (buttonElement) {
      buttonElement.addEventListener('click', function () {
        appState.lossMode = buttonElement.getAttribute('data-loss-mode');
        syncLossModeUi();
        handleSolarParameterChanged();
      });
    });
    [
      'lossSoiling',
      'lossMismatch',
      'lossLowIrradiance',
      'lossIam',
      'lossAvailability',
      'lossAc',
      'compositeLossRate',
      'tempCoefficientPct',
      'albedo'
    ].forEach(function (fieldId) {
      $(fieldId).addEventListener('input', function () {
        $(fieldId).classList.remove('is-invalid');
        handleSolarParameterChanged();
      });
    });
    $('transpositionModel').addEventListener('change', function () {
      handleSolarParameterChanged();
    });
    $('btnAnalyze').addEventListener('click', function () {
      runSolarAnalysis({ scrollOnMobile: true });
    });
    $('optimizeResult').addEventListener('click', function (event) {
      const applyButton = event.target.closest('#btnApplyOptimization');
      if (applyButton) {
        applyOptimizationResult();
        return;
      }
      const dismissButton = event.target.closest('#btnDismissOptimization');
      if (dismissButton) {
        appState.optimizationResult = null;
        renderOptimizationResult();
      }
    });

    $('windTurbinePreset').addEventListener('change', function () {
      applyWindTurbinePreset($('windTurbinePreset').value);
    });
    ['windRatedMw', 'windRotorM', 'windCutIn', 'windRatedMs', 'windCutOut', 'windLossRate'].forEach(function (fieldId) {
      $(fieldId).addEventListener('input', function () {
        $(fieldId).classList.remove('is-invalid');
        handleWindParameterChanged();
      });
    });
    $('btnWindAnalyze').addEventListener('click', function () {
      runWindAnalysis({ scrollOnMobile: true });
    });

    $('exportGroups').addEventListener('input', function (event) {
      const priceInput = event.target.closest('.export-price-input');
      if (!priceInput || !appState.exportBundle) {
        return;
      }
      const raw = priceInput.value.trim();
      if (raw === '') {
        return;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        return;
      }
      appState.priceOverrides[priceInput.getAttribute('data-price-key')] = value;
      updateExportPreviewAndStatus();
    });
    $('exportGroups').addEventListener('change', function (event) {
      if (!appState.exportBundle) {
        return;
      }
      const priceInput = event.target.closest('.export-price-input');
      if (priceInput) {
        const raw = priceInput.value.trim();
        const value = raw === '' ? 0 : Math.min(100, Math.max(0, Number(raw) || 0));
        appState.priceOverrides[priceInput.getAttribute('data-price-key')] = value;
        priceInput.value = formatPriceInputValue(value);
        updateExportPreviewAndStatus();
        return;
      }
      const checkbox = event.target.closest('.export-col-checkbox');
      if (!checkbox) {
        return;
      }
      const columnKey = checkbox.getAttribute('data-column-key');
      if (checkbox.checked) {
        appState.selectedExportColumnKeys.add(columnKey);
      } else {
        appState.selectedExportColumnKeys.delete(columnKey);
      }
      refreshExportSelectionUi();
    });
    $('btnSelectAllExportColumns').addEventListener('click', function () {
      if (!appState.exportBundle) {
        return;
      }
      const allColumns = ExportBuilder.getFlatColumns(
        ExportBuilder.buildHourlyTable(appState.exportBundle).groups
      );
      appState.selectedExportColumnKeys = new Set(allColumns.map(function (column) {
        return column.key;
      }));
      refreshExportSelectionUi();
    });
    $('btnResetExportColumns').addEventListener('click', function () {
      appState.selectedExportColumnKeys = new Set(ExportBuilder.DEFAULT_EXPORT_COLUMN_KEYS);
      refreshExportSelectionUi();
    });
    $('btnExportHourlyGrouped').addEventListener('click', function () {
      exportHourlyGrouped();
    });
    $('btnExportSummaryGrouped').addEventListener('click', function () {
      exportSummaryGrouped();
    });

    $('resultsContent').addEventListener('click', function (event) {
      if (event.target.closest('#btnGoExportFromSolar')) {
        navigateTo('export');
        return;
      }
      if (event.target.closest('#btnRetrySolar')) {
        runSolarAnalysis();
        return;
      }
      if (event.target.closest('#btnGoSiteFromSolar')) {
        navigateTo('site');
        return;
      }
      const monthPill = event.target.closest('.month-pill');
      if (monthPill) {
        setTypicalMonth(Number(monthPill.getAttribute('data-month')));
      }
    });

    $('windResultsContent').addEventListener('click', function (event) {
      if (event.target.closest('#btnGoExportFromWind')) {
        navigateTo('export');
        return;
      }
      if (event.target.closest('#btnRetryWind')) {
        runWindAnalysis();
        return;
      }
      const roseModeButton = event.target.closest('[data-rose-mode]');
      if (roseModeButton) {
        setWindRoseMode(roseModeButton.getAttribute('data-rose-mode'));
      }
    });

    $('siteOverview').addEventListener('click', function (event) {
      if (event.target.closest('#btnRetrySite')) {
        runSiteAssessment({ scrollOnMobile: true });
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        PVCharts.resizeAll();
        PVWindCharts.resizeAll();
        MapPicker.resize();
      }, 160);
    });
  }

  /* --------------------------------------------------------------------------
   * 初始化
   * -------------------------------------------------------------------------- */

  function initializeApp() {
    const lastYearRange = getQuickRange('lastYear');
    $('startDate').value = lastYearRange.startDate;
    $('endDate').value = lastYearRange.endDate;
    $('quickLastYear').textContent = lastYearRange.label;
    $('quickLast3y').textContent = getQuickRange('last3y').label;
    $('quickYearBefore').textContent = getQuickRange('yearBefore').label;

    appState.siteId = 'custom';
    appState.siteName = '自定义场址';
    $('sitePreset').value = 'custom';
    $('latitude').value = (window.PVYIELD_DEFAULT_LATITUDE || 37.7).toFixed(2);
    $('longitude').value = (window.PVYIELD_DEFAULT_LONGITUDE || 118.8).toFixed(2);

    $('dcCapacityMw').value = DEFAULT_DC_CAPACITY_MW.toFixed(2);
    $('dcAcRatio').value = DEFAULT_DC_AC_RATIO.toFixed(2);
    updateCapacitySummary();
    syncLossModeUi();
    updateOrientationVisual();
    updateWindTurbineSummary();
    syncWindConfigSummary();
    updateQuickChips();
    updateLocalOffsetNote();
    selectDataSource('openMeteo', { silent: true });
    bindEvents();
    syncConfigSummary();
    updateGlobalContextUi();
    updateBusyUi();
    renderSiteOverview();
    initMap();
    navigateTo('site', { skipActivation: true });
    setSiteStatus('idle', '准备就绪 · 点击「开始评估」获取数据并计算');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeApp);
  } else {
    initializeApp();
  }
})();
