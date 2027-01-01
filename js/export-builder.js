/*
 * WindPVsource 导出构建器
 * ----------------------------------------------------------------------------
 * 导出列顺序固定为：时间 → 光资源（GHI）→ 风资源（100米处）→ 其他。
 * 逐时 CSV 与汇总 CSV 均遵循该分组顺序；汇总中的月度表归入对应资源分组。
 */
(function (root, factory) {
  const exportBuilderApi = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportBuilderApi;
  }
  if (root) {
    root.ExportBuilder = exportBuilderApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GROUP_DEFINITIONS = [
    { id: 'time', title: '时间', subtitle: '当地时间与 UTC 时间' },
    { id: 'solar', title: '光资源（GHI）', subtitle: '水平面、法向、散射与斜面辐照' },
    { id: 'wind', title: '风资源（100米处）', subtitle: '100 米风速、风向与风功率密度' },
    { id: 'other', title: '其他', subtitle: '气象、组件、交直流出力等' }
  ];

  // 默认电价常量：逐时记录每行等值为 0.5 元/kWh 与 0 元/kWh
  const DEFAULT_GRID_PRICE_YUAN_KWH = 0.5;
  const DEFAULT_FEED_IN_PRICE_YUAN_KWH = 0;

  // 默认勾选的逐时导出列：当地时间、GHI、100m风速、下网电价、上网电价
  const DEFAULT_EXPORT_COLUMN_KEYS = ['localTime', 'ghi', 'wind100', 'gridPrice', 'feedInPrice'];
  const PRICE_COLUMN_KEYS = ['gridPrice', 'feedInPrice'];

  function getColumnGroups(hasWind) {
    const timeColumns = [
      { key: 'localTime', label: '当地时间', unit: '', type: 'string' },
      { key: 'utcTime', label: 'UTC时间', unit: '', type: 'string' },
      { key: 'year', label: '年', unit: '', type: 'integer', digits: 0 },
      { key: 'month', label: '月', unit: '', type: 'integer', digits: 0 },
      { key: 'day', label: '日', unit: '', type: 'integer', digits: 0 },
      { key: 'hour', label: '时', unit: '', type: 'integer', digits: 0 }
    ];
    const solarColumns = [
      { key: 'ghi', label: 'GHI', unit: 'W/m²', type: 'number', digits: 2 },
      { key: 'dni', label: 'DNI', unit: 'W/m²', type: 'number', digits: 2 },
      { key: 'dhi', label: 'DHI', unit: 'W/m²', type: 'number', digits: 2 },
      { key: 'gti', label: 'GTI', unit: 'W/m²', type: 'number', digits: 2 },
      { key: 'diffuseRatio', label: '水平面散射比 DHI/GHI', unit: '%', type: 'number', digits: 2 },
      { key: 'tiltGain', label: '斜面增益 GTI/GHI − 1', unit: '%', type: 'number', digits: 2 }
    ];
    const windColumns = [
      { key: 'wind100', label: '100m风速', unit: 'm/s', type: 'number', digits: 2 },
      { key: 'windDir100', label: '100m风向', unit: '°', type: 'number', digits: 1 },
      { key: 'wpd100', label: '100m风功率密度', unit: 'W/m²', type: 'number', digits: 1 }
    ];
    const otherColumns = [
      { key: 'wind10', label: '10m风速', unit: 'm/s', type: 'number', digits: 2 },
      { key: 'temp', label: '气温', unit: '°C', type: 'number', digits: 2 },
      { key: 'rh', label: '相对湿度', unit: '%', type: 'number', digits: 1 },
      { key: 'airDensity', label: '空气密度', unit: 'kg/m³', type: 'number', digits: 3 },
      { key: 'cellTemp', label: '组件温度', unit: '°C', type: 'number', digits: 2 },
      { key: 'dcPower', label: '直流功率', unit: 'kW', type: 'number', digits: 3 },
      { key: 'acPower', label: '交流上网功率', unit: 'kW', type: 'number', digits: 3 },
      { key: 'acPerKwp', label: '单位装机交流功率', unit: 'W/kWp', type: 'number', digits: 2 }
    ];
    if (hasWind) {
      otherColumns.push({
        key: 'turbinePower',
        label: '参考机组出力',
        unit: 'kW',
        type: 'number',
        digits: 2
      });
    }
    otherColumns.push(
      { key: 'gridPrice', label: '下网电价', unit: '元/kWh', type: 'number', digits: 2 },
      { key: 'feedInPrice', label: '上网电价', unit: '元/kWh', type: 'number', digits: 2 }
    );
    return [
      { id: 'time', title: '时间', subtitle: GROUP_DEFINITIONS[0].subtitle, columns: timeColumns },
      { id: 'solar', title: '光资源（GHI）', subtitle: GROUP_DEFINITIONS[1].subtitle, columns: solarColumns },
      { id: 'wind', title: '风资源（100米处）', subtitle: GROUP_DEFINITIONS[2].subtitle, columns: windColumns },
      { id: 'other', title: '其他', subtitle: GROUP_DEFINITIONS[3].subtitle, columns: otherColumns }
    ];
  }

  function getHeaderLabel(column) {
    return column.unit ? column.label + ' (' + column.unit + ')' : column.label;
  }

  function getFlatColumns(groups) {
    const flatColumns = [];
    groups.forEach(function (group) {
      group.columns.forEach(function (column) {
        flatColumns.push(Object.assign({ groupId: group.id, groupTitle: group.title }, column));
      });
    });
    return flatColumns;
  }

  function filterColumnGroups(groups, selectedColumnKeys) {
    if (!selectedColumnKeys) {
      return groups;
    }
    const keySet = selectedColumnKeys instanceof Set ? selectedColumnKeys : new Set(selectedColumnKeys);
    return groups.map(function (group) {
      return Object.assign({}, group, {
        columns: group.columns.filter(function (column) {
          return keySet.has(column.key);
        })
      });
    }).filter(function (group) {
      return group.columns.length > 0;
    });
  }

  function resolvePrice(value, fallback) {
    if (value === null || value === undefined || value === '') {
      return fallback;
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  }

  function resolvePriceOverrides(priceOverrides) {
    return {
      gridPrice: resolvePrice(priceOverrides && priceOverrides.gridPrice, DEFAULT_GRID_PRICE_YUAN_KWH),
      feedInPrice: resolvePrice(priceOverrides && priceOverrides.feedInPrice, DEFAULT_FEED_IN_PRICE_YUAN_KWH)
    };
  }

  function buildHourlyTable(bundle, selectedColumnKeys, priceOverrides) {
    const solarResult = bundle.solarResult;
    const windResult = bundle.windResult;
    const hasWind = Boolean(windResult && windResult.hourly && windResult.hourly.length > 0);
    const groups = filterColumnGroups(getColumnGroups(hasWind), selectedColumnKeys);
    const flatColumns = getFlatColumns(groups);
    const prices = resolvePriceOverrides(priceOverrides);
    const windByUtcMs = new Map();
    if (hasWind) {
      windResult.hourly.forEach(function (windHour) {
        windByUtcMs.set(windHour.utcMs, windHour);
      });
    }

    const rows = solarResult.hourly.map(function (solarHour) {
      const localTime = solarHour.localTime;
      const year = Number(localTime.slice(0, 4));
      const month = Number(localTime.slice(5, 7));
      const day = Number(localTime.slice(8, 10));
      const hour = Number(localTime.slice(11, 13));
      const windHour = windByUtcMs.get(solarHour.utcMs) || null;
      const diffuseRatio =
        solarHour.ghiWm2 > 0 ? (solarHour.dhiWm2 / solarHour.ghiWm2) * 100 : 0;
      const tiltGain =
        solarHour.ghiWm2 > 0 ? (solarHour.poaWm2 / solarHour.ghiWm2 - 1) * 100 : 0;
      const row = {
        localTime: localTime,
        utcTime: new Date(solarHour.utcMs).toISOString().replace('T', ' ').slice(0, 19),
        year: year,
        month: month,
        day: day,
        hour: hour,
        ghi: solarHour.ghiWm2,
        dni: solarHour.dniWm2,
        dhi: solarHour.dhiWm2,
        gti: solarHour.poaWm2,
        diffuseRatio: diffuseRatio,
        tiltGain: tiltGain,
        wind100: windHour ? windHour.wind100Ms : null,
        windDir100: windHour && Number.isFinite(windHour.windDir100Deg) ? windHour.windDir100Deg : null,
        wpd100: windHour ? windHour.wpdWm2 : null,
        wind10: solarHour.windMs,
        temp: solarHour.tempC,
        rh: null,
        airDensity: windHour ? windHour.airDensity : null,
        cellTemp: solarHour.cellTempC,
        dcPower: solarHour.dcPowerKw,
        acPower: solarHour.acPowerKw,
        acPerKwp: solarHour.acPowerPerKwpW,
        turbinePower: windHour ? windHour.powerKw : null,
        gridPrice: prices.gridPrice,
        feedInPrice: prices.feedInPrice
      };
      return row;
    });

    // 相对湿度不在 SolarModel 逐时输出中，由预处理后的原始小时记录补齐
    if (bundle.dataInfo && bundle.dataInfo.hours) {
      const hoursByUtcMs = new Map();
      bundle.dataInfo.hours.forEach(function (preparedHour) {
        hoursByUtcMs.set(preparedHour.utcMs, preparedHour);
      });
      rows.forEach(function (row) {
        const preparedHour = hoursByUtcMs.get(Date.parse(row.utcTime.replace(' ', 'T') + 'Z'));
        row.rh = preparedHour && Number.isFinite(preparedHour.rhPct) ? preparedHour.rhPct : null;
      });
    }

    return {
      groups: groups,
      columns: flatColumns,
      headers: flatColumns.map(getHeaderLabel),
      rows: rows,
      hasWind: hasWind
    };
  }

  function csvEscape(value) {
    const text = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(text)) {
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function buildCsvRow(cells) {
    return cells.map(csvEscape).join(',');
  }

  function formatCsvCell(value, column) {
    if (value === null || value === undefined) {
      return '';
    }
    if (column.type === 'string') {
      return String(value);
    }
    if (!Number.isFinite(Number(value))) {
      return '';
    }
    if (column.type === 'integer') {
      return String(Math.round(Number(value)));
    }
    return Number(value).toFixed(column.digits === undefined ? 2 : column.digits);
  }

  function buildHourlyCsv(bundle, selectedColumnKeys, priceOverrides) {
    const table = buildHourlyTable(bundle, selectedColumnKeys, priceOverrides);
    const lines = [buildCsvRow(table.headers)];
    table.rows.forEach(function (row) {
      lines.push(
        buildCsvRow(
          table.columns.map(function (column) {
            return formatCsvCell(row[column.key], column);
          })
        )
      );
    });
    return lines.join('\r\n') + '\r\n';
  }

  function fixed(value, digits) {
    return Number.isFinite(value) ? Number(value).toFixed(digits === undefined ? 2 : digits) : '';
  }

  function appendSection(rows, title) {
    if (rows.length > 0) {
      rows.push('');
    }
    rows.push(buildCsvRow([title]));
  }

  function buildSummaryCsv(bundle) {
    const inputs = bundle.inputs;
    const meta = bundle.dataInfo.meta;
    const solarResult = bundle.solarResult;
    const solarSummary = solarResult.summary;
    const solarConfig = bundle.solarContext.config;
    const windResult = bundle.windResult;
    const windSummary = windResult ? windResult.summary : null;
    const windConfig = bundle.windContext ? bundle.windContext.config : null;
    const rows = [];

    appendSection(rows, '一、时间与场址');
    rows.push(buildCsvRow(['生成时间', new Date().toLocaleString('zh-CN')]));
    rows.push(buildCsvRow(['场址名称', bundle.siteName]));
    rows.push(buildCsvRow(['纬度 (°，北纬为正)', fixed(inputs.latitude, 4)]));
    rows.push(buildCsvRow(['经度 (°，东经为正)', fixed(inputs.longitude, 4)]));
    rows.push(buildCsvRow(['数据源', meta.sourceName + (meta.isDemoSample ? '（演示文件，非实测）' : '')]));
    rows.push(buildCsvRow(['数据集', meta.datasetName || meta.format || '']));
    rows.push(buildCsvRow(['统计时段', meta.startDate + ' 至 ' + meta.endDate]));
    rows.push(buildCsvRow(['统计年数', fixed(solarSummary.periodYears, 3)]));
    rows.push(buildCsvRow(['数据完整率 (%)', fixed(solarSummary.completeness * 100, 2)]));
    rows.push(buildCsvRow(['当地统计时区', bundle.dataInfo.localOffsetLabel || '']));
    if (meta.fileName) {
      rows.push(buildCsvRow(['导入文件', meta.fileName]));
    }

    appendSection(rows, '二、光资源（GHI）');
    rows.push(buildCsvRow(['指标', '数值', '单位']));
    rows.push(buildCsvRow(['年均水平面总辐射 GHI', fixed(solarSummary.annualGhiKwhM2, 2), 'kWh/m²/a']));
    rows.push(buildCsvRow(['年均斜面总辐射 GTI', fixed(solarSummary.annualPoaKwhM2, 2), 'kWh/m²/a']));
    rows.push(buildCsvRow(['斜面增益', fixed(solarSummary.poaGainPct, 2), '%']));
    rows.push(buildCsvRow(['净等效利用小时数', fixed(solarSummary.equivalentHoursNet, 2), 'h/a']));
    rows.push(buildCsvRow(['毛等效小时（温度修正后）', fixed(solarSummary.equivalentHoursGross, 2), 'h/a']));
    rows.push(buildCsvRow(['交流侧等效小时', fixed(solarSummary.equivalentHoursAcSide, 2), 'h/a']));
    rows.push(buildCsvRow(['斜面理论等效小时', fixed(solarSummary.equivalentHoursReference, 2), 'h/a']));
    rows.push(buildCsvRow(['年上网电量', fixed(solarSummary.annualNetEnergyKwh, 1), 'kWh/a']));
    rows.push(buildCsvRow(['系统效率 PR', fixed(solarSummary.performanceRatio * 100, 2), '%']));
    rows.push(buildCsvRow(['总折减率 (1-PR)', fixed(solarSummary.totalLossRate * 100, 2), '%']));
    rows.push(buildCsvRow(['容量因子', fixed(solarSummary.capacityFactor * 100, 2), '%']));
    rows.push(buildCsvRow(['平均气温', fixed(solarSummary.avgTempC, 2), '°C']));
    rows.push(buildCsvRow(['峰值斜面辐照', fixed(solarSummary.peakPoaWm2, 1), 'W/m²']));
    rows.push(buildCsvRow(['峰值组件温度', fixed(solarSummary.peakCellTempC, 1), '°C']));
    rows.push(buildCsvRow(['逆变器加权效率', fixed(solarSummary.inverterWeightedEfficiency * 100, 2), '%']));
    rows.push(buildCsvRow(['限发削峰损失', fixed(solarSummary.clippingLossAnnualKwh, 1), 'kWh/a']));
    rows.push('');
    rows.push(buildCsvRow(['月度光资源', 'GHI (kWh/m²)', 'GTI (kWh/m²)', '斜面增益 (%)', '平均气温 (°C)', '年上网电量 (MWh)', '等效小时 (h)', 'PR (%)', '容量因子 (%)']));
    solarResult.monthly.forEach(function (monthItem) {
      rows.push(
        buildCsvRow([
          monthItem.label,
          fixed(monthItem.ghiKwhM2, 2),
          fixed(monthItem.poaKwhM2, 2),
          fixed(monthItem.poaGainPct, 2),
          fixed(monthItem.avgTempC, 2),
          fixed(monthItem.netKwh / 1000, 2),
          fixed(monthItem.equivalentHours, 2),
          fixed(monthItem.performanceRatio * 100, 2),
          fixed(monthItem.capacityFactor * 100, 2)
        ])
      );
    });
    rows.push(
      buildCsvRow([
        solarSummary.periodYears === 1 ? '全年' : '年均',
        fixed(solarSummary.annualGhiKwhM2, 2),
        fixed(solarSummary.annualPoaKwhM2, 2),
        fixed(solarSummary.poaGainPct, 2),
        fixed(solarSummary.avgTempC, 2),
        fixed(solarSummary.annualNetEnergyKwh / 1000, 2),
        fixed(solarSummary.equivalentHoursNet, 2),
        fixed(solarSummary.performanceRatio * 100, 2),
        fixed(solarSummary.capacityFactor * 100, 2)
      ])
    );

    appendSection(rows, '三、风资源（100米处）');
    if (windSummary) {
      rows.push(buildCsvRow(['指标', '数值', '单位']));
      rows.push(buildCsvRow(['轮毂高度', fixed(windSummary.hubHeightM, 0), 'm']));
      rows.push(buildCsvRow(['年均风速（100 m）', fixed(windSummary.meanWindMs, 2), 'm/s']));
      rows.push(buildCsvRow(['风速标准差（100 m）', fixed(windSummary.standardDeviationMs, 2), 'm/s']));
      rows.push(buildCsvRow(['平均风功率密度', fixed(windSummary.meanWpdWm2, 1), 'W/m²']));
      rows.push(buildCsvRow(['Weibull 形状参数 k', fixed(windSummary.weibullK, 3), '']));
      rows.push(buildCsvRow(['Weibull 尺度参数 c', fixed(windSummary.weibullC, 3), 'm/s']));
      rows.push(buildCsvRow(['Weibull 理论风功率密度', fixed(windSummary.weibullWpdWm2, 1), 'W/m²']));
      rows.push(
        buildCsvRow([
          '主导风向（来向）',
          windSummary.dominantDirection
            ? windSummary.dominantDirection.name + '（' + windSummary.dominantDirection.abbreviation + '，' + fixed(windSummary.dominantDirection.centerDeg, 1) + '°）'
            : '不可用',
          ''
        ])
      );
      rows.push(
        buildCsvRow([
          '主导风向频率',
          windSummary.dominantDirection ? fixed(windSummary.dominantDirection.sharePct, 2) : '',
          '%'
        ])
      );
      rows.push(buildCsvRow(['有效风速小时占比（≥切入风速）', fixed(windSummary.effectiveHoursPct, 2), '%']));
      rows.push(buildCsvRow(['参考机组单机容量', fixed(windSummary.ratedPowerMw, 2), 'MW']));
      rows.push(buildCsvRow(['参考机组叶轮直径', fixed(windSummary.rotorDiameterM, 1), 'm']));
      rows.push(buildCsvRow(['参考机组比功率', fixed(windSummary.specificPowerWm2, 1), 'W/m²']));
      rows.push(buildCsvRow(['切入 / 额定 / 切出风速', fixed(windSummary.cutInMs, 1) + ' / ' + fixed(windSummary.ratedMs, 1) + ' / ' + fixed(windSummary.cutOutMs, 1), 'm/s']));
      rows.push(buildCsvRow(['综合折减率', fixed(windSummary.totalLossRate * 100, 2), '%']));
      rows.push(buildCsvRow(['毛等效小时', fixed(windSummary.equivalentHoursGross, 2), 'h/a']));
      rows.push(buildCsvRow(['净等效小时', fixed(windSummary.equivalentHoursNet, 2), 'h/a']));
      rows.push(buildCsvRow(['年上网电量', fixed(windSummary.annualNetEnergyKwh, 1), 'kWh/a']));
      rows.push(buildCsvRow(['容量因子', fixed(windSummary.capacityFactor * 100, 2), '%']));
      rows.push(buildCsvRow(['平均空气密度', fixed(windSummary.meanAirDensity, 4), 'kg/m³']));
      rows.push('');
      rows.push(buildCsvRow(['月度风资源', '平均风速 (m/s)', '平均风功率密度 (W/m²)', '主导风向', '毛发电量 (MWh)', '净上网电量 (MWh)', '等效小时 (h)', '容量因子 (%)', '有效风速占比 (%)']));
      windResult.monthly.forEach(function (monthItem) {
        rows.push(
          buildCsvRow([
            monthItem.label,
            fixed(monthItem.avgSpeedMs, 2),
            fixed(monthItem.avgWpdWm2, 1),
            monthItem.dominantDirection
              ? monthItem.dominantDirection.name + '（' + monthItem.dominantDirection.abbreviation + '）'
              : '—',
            fixed(monthItem.grossKwh / 1000, 2),
            fixed(monthItem.netKwh / 1000, 2),
            fixed(monthItem.equivalentHours, 2),
            fixed(monthItem.capacityFactor * 100, 2),
            fixed(monthItem.effectiveHoursPct, 2)
          ])
        );
      });
      rows.push(
        buildCsvRow([
          windSummary.periodYears === 1 ? '全年' : '年均',
          fixed(windSummary.meanWindMs, 2),
          fixed(windSummary.meanWpdWm2, 1),
          windSummary.dominantDirection
            ? windSummary.dominantDirection.name + '（' + windSummary.dominantDirection.abbreviation + '）'
            : '—',
          fixed(windSummary.annualGrossEnergyKwh / 1000, 2),
          fixed(windSummary.annualNetEnergyKwh / 1000, 2),
          fixed(windSummary.equivalentHoursNet, 2),
          fixed(windSummary.capacityFactor * 100, 2),
          fixed(windSummary.effectiveHoursPct, 2)
        ])
      );
    } else {
      rows.push(buildCsvRow(['风资源数据', '不可用（当前数据不含 100 米风速）']));
    }

    appendSection(rows, '四、其他');
    rows.push(buildCsvRow(['类别', '参数', '数值', '单位']));
    rows.push(buildCsvRow(['光伏阵列', '直流装机容量', fixed(solarSummary.dcCapacityKwp, 3), 'kWp']));
    rows.push(buildCsvRow(['光伏阵列', '交流额定容量', fixed(solarSummary.acCapacityKw, 3), 'kW']));
    rows.push(buildCsvRow(['光伏阵列', '容配比', fixed(solarSummary.acDcRatio, 3), '']));
    rows.push(buildCsvRow(['光伏阵列', '倾角', fixed(solarSummary.tiltDeg, 1), '°']));
    rows.push(buildCsvRow(['光伏阵列', '方位角（0=正南，西为正）', fixed(solarSummary.azimuthDeg, 1), '°']));
    rows.push(buildCsvRow(['光伏阵列', '地面反照率', fixed(solarSummary.albedo, 3), '']));
    rows.push(buildCsvRow(['光伏阵列', '功率温度系数 |γ|', fixed(solarSummary.tempCoefficientPerC * 100, 3), '%/°C']));
    rows.push(buildCsvRow(['光伏阵列', '斜面辐照模型', solarConfig.transpositionModel === 'isotropic' ? 'Liu-Jordan 各向同性' : 'Hay-Davies 各向异性', '']));
    rows.push(buildCsvRow(['光伏阵列', '损失模式', solarSummary.lossMode === 'composite' ? '综合折减率' : '分项设置', '']));
    rows.push(buildCsvRow(['其他气象', '平均 10 米风速', fixed(solarSummary.avgWindMs, 2), 'm/s']));
    rows.push(buildCsvRow(['其他气象', '峰值 100 米风速', windSummary ? fixed(windSummary.maxWindMs, 2) : '', windSummary ? 'm/s' : '']));
    rows.push(buildCsvRow(['其他气象', '平均空气密度', windSummary ? fixed(windSummary.meanAirDensity, 4) : '', windSummary ? 'kg/m³' : '']));
    rows.push(buildCsvRow(['数据质量', '数据完整率', fixed(solarSummary.completeness * 100, 2), '%']));
    rows.push(buildCsvRow(['数据质量', '有效逐时记录数', String(solarSummary.periodHours), '条']));
    rows.push(buildCsvRow(['模型说明', '版本', 'WindPVsource V0.15', '']));
    rows.push(buildCsvRow(['模型说明', '光伏等效小时口径', '年上网电量 ÷ 直流装机容量', '']));
    rows.push(buildCsvRow(['模型说明', '风电等效小时口径', '参考机组年上网电量 ÷ 额定容量', '']));
    void windConfig;
    return rows.join('\r\n') + '\r\n';
  }

  return {
    GROUP_DEFINITIONS: GROUP_DEFINITIONS,
    DEFAULT_EXPORT_COLUMN_KEYS: DEFAULT_EXPORT_COLUMN_KEYS,
    DEFAULT_GRID_PRICE_YUAN_KWH: DEFAULT_GRID_PRICE_YUAN_KWH,
    DEFAULT_FEED_IN_PRICE_YUAN_KWH: DEFAULT_FEED_IN_PRICE_YUAN_KWH,
    PRICE_COLUMN_KEYS: PRICE_COLUMN_KEYS,
    getColumnGroups: getColumnGroups,
    getFlatColumns: getFlatColumns,
    getHeaderLabel: getHeaderLabel,
    buildHourlyTable: buildHourlyTable,
    buildHourlyCsv: buildHourlyCsv,
    buildSummaryCsv: buildSummaryCsv
  };
});
