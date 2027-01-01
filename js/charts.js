/*
 * PVYield 图表渲染
 * 依赖本地 vendor/echarts.min.js
 */
/*
 * echarts 改为运行时延迟解析：vendor/echarts.min.js 由 index.html 按需注入，
 * 首屏无需下载 1 MB 图表库；调用图表功能前 ensureEcharts() 保证已加载。
 */
(function (root, factory) {
  root.PVCharts = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  function echartsRef() {
    return root.echarts || null;
  }
  function ensureEcharts() {
    return Boolean(echartsRef());
  }

  function linearGradient(x1, y1, x2, y2, colorStops, fallbackColor) {
    var echartsLib = echartsRef();
    if (echartsLib && echartsLib.graphic && typeof echartsLib.graphic.LinearGradient === 'function') {
      try {
        return new echartsLib.graphic.LinearGradient(x1, y1, x2, y2, colorStops);
      } catch (error) {
        // 极端时序下 ECharts 内部对象未就绪，退回纯色渐变端点中间值
        return fallbackColor || colorStops[colorStops.length - 1].color;
      }
    }
    return fallbackColor || (colorStops.length ? colorStops[colorStops.length - 1].color : '#0f3d56');
  }
  'use strict';

  const FONT_FAMILY = '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  const TEXT_MUTED = '#7b8d9b';
  const GRID_LINE = { lineStyle: { color: '#e9eff3', type: 'dashed' } };
  const CHART_INSTANCES = new Map();
  let typicalDayContext = null;

  const SHORT_WATERFALL_LABELS = {
    temperature: '温度',
    composite: '综合折减',
    soiling: '污损遮挡',
    mismatchDc: '失配线损',
    lowIrradiance: '低辐照',
    reflectionIam: '反射损失',
    availability: '可用率',
    inverter: '逆变器',
    clipping: '限发削峰',
    acTransformer: '交流线损'
  };

  function formatNumber(value, digits) {
    const safeDigits = digits === undefined ? 0 : digits;
    return Number(value).toLocaleString('zh-CN', {
      minimumFractionDigits: safeDigits,
      maximumFractionDigits: safeDigits
    });
  }

  function tooltipBase(triggerType) {
    return {
      trigger: triggerType || 'axis',
      backgroundColor: '#0f2533',
      borderWidth: 0,
      padding: [9, 12],
      textStyle: { color: '#f8fafc', fontSize: 11.5, fontFamily: FONT_FAMILY },
      confine: true,
      extraCssText: 'border-radius:10px;box-shadow:0 12px 30px rgba(15,37,54,.22);'
    };
  }

  function tooltipRow(color, label, valueText) {
    return (
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:20px;line-height:1.8;">' +
      '<span style="display:inline-flex;align-items:center;gap:6px;opacity:.82;"><i style="display:inline-block;width:7px;height:7px;border-radius:50%;background:' +
      color +
      ';"></i>' +
      label +
      '</span><b style="font-weight:700;">' +
      valueText +
      '</b></div>'
    );
  }

  function tooltipTitle(text) {
    return (
      '<div style="font-weight:750;margin-bottom:4px;font-size:12px;letter-spacing:.01em;">' +
      text +
      '</div>'
    );
  }

  function getChartInstance(containerId) {
    if (!ensureEcharts()) {
      return null;
    }
    const container = document.getElementById(containerId);
    if (!container) {
      return null;
    }
    let chartInstance = echartsRef().getInstanceByDom(container);
    if (!chartInstance) {
      chartInstance = echartsRef().init(container, null, { renderer: 'canvas' });
      CHART_INSTANCES.set(containerId, chartInstance);
    }
    return chartInstance;
  }

  function disposeAll() {
    CHART_INSTANCES.forEach(function (chartInstance) {
      try {
        chartInstance.dispose();
      } catch (error) {
        // 忽略已销毁实例
      }
    });
    CHART_INSTANCES.clear();
    typicalDayContext = null;
  }

  function resizeAll() {
    CHART_INSTANCES.forEach(function (chartInstance) {
      try {
        chartInstance.resize();
      } catch (error) {
        // 忽略隐藏容器
      }
    });
  }

  function renderMonthlyChart(result) {
    const chartInstance = getChartInstance('chartMonthly');
    if (!chartInstance) {
      return;
    }
    const monthlyData = result.monthly || [];
    const monthLabels = monthlyData.map(function (monthItem) {
      return monthItem.label;
    });
    const equivalentHoursData = monthlyData.map(function (monthItem) {
      return Number(monthItem.equivalentHours.toFixed(1));
    });
    const prData = monthlyData.map(function (monthItem) {
      return Number((monthItem.performanceRatio * 100).toFixed(1));
    });

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 48, right: 46, top: 34, bottom: 26 },
        tooltip: Object.assign(tooltipBase('axis'), {
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,61,86,0.045)' } },
          formatter: function (params) {
            const monthItem = monthlyData[params[0].dataIndex];
            return (
              tooltipTitle(monthItem.label) +
              tooltipRow('#2b7ea3', '净等效小时', formatNumber(monthItem.equivalentHours, 1) + ' h') +
              tooltipRow('#f59e0b', '系统效率 PR', (monthItem.performanceRatio * 100).toFixed(1) + '%') +
              tooltipRow('#9fb6c5', '净上网电量', formatNumber(monthItem.netKwh / 1000, 1) + ' MWh')
            );
          }
        }),
        legend: { show: false },
        xAxis: {
          type: 'category',
          data: monthLabels,
          axisLine: { lineStyle: { color: '#dbe5ec' } },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10.5, fontFamily: FONT_FAMILY, interval: 0 }
        },
        yAxis: [
          {
            type: 'value',
            name: '等效小时 (h)',
            nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
            splitLine: GRID_LINE
          },
          {
            type: 'value',
            name: 'PR (%)',
            nameTextStyle: { color: '#b45309', fontSize: 10, padding: [0, 0, 2, 0] },
            min: 60,
            max: 100,
            interval: 10,
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: '#b45309',
              fontSize: 10,
              fontFamily: FONT_FAMILY,
              formatter: '{value}%'
            },
            splitLine: { show: false }
          }
        ],
        series: [
          {
            name: '净等效小时',
            type: 'bar',
            barWidth: '46%',
            data: equivalentHoursData,
            itemStyle: {
              borderRadius: [5, 5, 0, 0],
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#2a7899' },
                { offset: 1, color: '#0f3d56' }
              ], '#0f3d56')
            },
            emphasis: { itemStyle: { color: '#f59e0b' } }
          },
          {
            name: '系统效率 PR',
            type: 'line',
            yAxisIndex: 1,
            data: prData,
            smooth: 0.32,
            symbol: 'circle',
            symbolSize: 6,
            lineStyle: { width: 2.4, color: '#f59e0b' },
            itemStyle: { color: '#ffffff', borderColor: '#f59e0b', borderWidth: 2.2 },
            emphasis: { scale: 1.35 }
          }
        ],
        media: [
          {
            query: { maxWidth: 400 },
            option: {
              grid: { left: 40, right: 38 },
              xAxis: {
                axisLabel: {
                  fontSize: 9.5,
                  formatter: function (value) {
                    return String(value).replace('月', '');
                  }
                }
              }
            }
          }
        ]
      },
      true
    );
  }

  function renderIrradianceChart(result) {
    const chartInstance = getChartInstance('chartIrradiance');
    if (!chartInstance) {
      return;
    }
    const monthlyData = result.monthly || [];
    const monthLabels = monthlyData.map(function (monthItem) {
      return monthItem.label;
    });
    const ghiData = monthlyData.map(function (monthItem) {
      return Number(monthItem.ghiKwhM2.toFixed(1));
    });
    const gtiData = monthlyData.map(function (monthItem) {
      return Number(monthItem.poaKwhM2.toFixed(1));
    });

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 44, right: 14, top: 38, bottom: 26 },
        legend: {
          top: 0,
          right: 0,
          itemWidth: 9,
          itemHeight: 9,
          itemGap: 12,
          icon: 'roundRect',
          textStyle: { color: '#6b7f8e', fontSize: 10.5, fontFamily: FONT_FAMILY },
          data: ['水平面 GHI', '斜面 GTI']
        },
        tooltip: Object.assign(tooltipBase('axis'), {
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,61,86,0.045)' } },
          formatter: function (params) {
            const monthItem = monthlyData[params[0].dataIndex];
            const gainText = (monthItem.poaGainPct >= 0 ? '+' : '') + monthItem.poaGainPct.toFixed(1) + '%';
            return (
              tooltipTitle(monthItem.label) +
              tooltipRow('#9fb6c5', '水平面 GHI', formatNumber(monthItem.ghiKwhM2, 1) + ' kWh/m²') +
              tooltipRow('#f59e0b', '斜面 GTI', formatNumber(monthItem.poaKwhM2, 1) + ' kWh/m²') +
              tooltipRow('#0d9488', '斜面增益', gainText)
            );
          }
        }),
        xAxis: {
          type: 'category',
          data: monthLabels,
          axisLine: { lineStyle: { color: '#dbe5ec' } },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10.5, fontFamily: FONT_FAMILY, interval: 0 }
        },
        yAxis: {
          type: 'value',
          name: 'kWh/m²',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: GRID_LINE
        },
        series: [
          {
            name: '水平面 GHI',
            type: 'bar',
            barWidth: '31%',
            barGap: '18%',
            data: ghiData,
            itemStyle: {
              borderRadius: [4, 4, 0, 0],
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#b8cbd7' },
                { offset: 1, color: '#8fa8b9' }
              ], '#0f3d56')
            }
          },
          {
            name: '斜面 GTI',
            type: 'bar',
            barWidth: '31%',
            data: gtiData,
            itemStyle: {
              borderRadius: [4, 4, 0, 0],
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#fbbf24' },
                { offset: 1, color: '#f59e0b' }
              ], '#0f3d56')
            }
          }
        ],
        media: [
          {
            query: { maxWidth: 400 },
            option: {
              grid: { left: 38, right: 8 },
              xAxis: {
                axisLabel: {
                  fontSize: 9.5,
                  formatter: function (value) {
                    return String(value).replace('月', '');
                  }
                }
              }
            }
          }
        ]
      },
      true
    );
  }

  function buildTypicalDayOption(profiles, month, dcCapacityKwp) {
    const profileEntry = profiles.find(function (entry) {
      return entry.month === month;
    }) || profiles[0];
    if (!profileEntry) {
      return null;
    }
    const hours = profileEntry.hours;
    const hourLabels = hours.map(function (hourEntry) {
      return String(hourEntry.hour).padStart(2, '0') + ':00';
    });
    const ghiData = hours.map(function (hourEntry) {
      return Number(hourEntry.ghiWm2.toFixed(1));
    });
    const poaData = hours.map(function (hourEntry) {
      return Number(hourEntry.poaWm2.toFixed(1));
    });
    const powerData = hours.map(function (hourEntry) {
      return Number(hourEntry.acPowerPerKwpW.toFixed(1));
    });

    return {
      animationDuration: 500,
      animationEasing: 'cubicOut',
      grid: { left: 48, right: 50, top: 56, bottom: 26 },
      legend: {
        top: 0,
        left: 'center',
        itemWidth: 14,
        itemHeight: 7,
        itemGap: 12,
        textStyle: { color: '#6b7f8e', fontSize: 10.3, fontFamily: FONT_FAMILY },
        data: ['斜面辐照 GTI', '交流出力', '水平面 GHI']
      },
      tooltip: Object.assign(tooltipBase('axis'), {
        axisPointer: { type: 'line', lineStyle: { color: 'rgba(15,61,86,0.25)', type: 'dashed' } },
        formatter: function (params) {
          const hourIndex = params[0].dataIndex;
          const hourEntry = hours[hourIndex];
          const actualPowerKw = (hourEntry.acPowerPerKwpW / 1000) * dcCapacityKwp;
          return (
            tooltipTitle(profileEntry.label + '典型日 · ' + hourLabels[hourIndex]) +
            tooltipRow('#f59e0b', '斜面辐照 GTI', formatNumber(hourEntry.poaWm2, 0) + ' W/m²') +
            tooltipRow('#0f3d56', '交流出力', formatNumber(hourEntry.acPowerPerKwpW, 0) + ' W/kWp') +
            tooltipRow('#0d9488', '折合交流功率', formatNumber(actualPowerKw / 1000, 2) + ' MW') +
            tooltipRow('#9fb6c5', '水平面 GHI', formatNumber(hourEntry.ghiWm2, 0) + ' W/m²')
          );
        }
      }),
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: hourLabels,
        axisLine: { lineStyle: { color: '#dbe5ec' } },
        axisTick: { show: false },
        axisLabel: {
          color: TEXT_MUTED,
          fontSize: 10,
          fontFamily: FONT_FAMILY,
          interval: 2
        }
      },
      yAxis: [
        {
          type: 'value',
          name: '辐照 (W/m²)',
          nameTextStyle: { color: '#b45309', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: GRID_LINE
        },
        {
          type: 'value',
          name: '出力 (W/kWp)',
          nameTextStyle: { color: '#0f3d56', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: '斜面辐照 GTI',
          type: 'line',
          data: poaData,
          smooth: 0.35,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2.4, color: '#f59e0b' },
          itemStyle: { color: '#f59e0b' },
          areaStyle: {
            color: linearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(245,158,11,0.22)' },
              { offset: 1, color: 'rgba(245,158,11,0.02)' }
            ], '#0f3d56')
          }
        },
        {
          name: '交流出力',
          type: 'line',
          yAxisIndex: 1,
          data: powerData,
          smooth: 0.35,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2.4, color: '#0f3d56' },
          itemStyle: { color: '#0f3d56' }
        },
        {
          name: '水平面 GHI',
          type: 'line',
          data: ghiData,
          smooth: 0.35,
          showSymbol: false,
          lineStyle: { width: 1.5, color: '#a9bdca', type: 'dashed' },
          itemStyle: { color: '#a9bdca' }
        }
      ]
    };
  }

  function renderTypicalDayChart(profiles, month, dcCapacityKwp) {
    typicalDayContext = {
      profiles: profiles,
      month: month,
      dcCapacityKwp: dcCapacityKwp
    };
    const chartInstance = getChartInstance('chartTypicalDay');
    if (!chartInstance) {
      return;
    }
    const option = buildTypicalDayOption(profiles, month, dcCapacityKwp);
    if (option) {
      chartInstance.setOption(option, true);
    }
  }

  function updateTypicalMonth(month) {
    if (!typicalDayContext) {
      return;
    }
    typicalDayContext.month = month;
    const chartInstance = getChartInstance('chartTypicalDay');
    if (!chartInstance) {
      return;
    }
    const option = buildTypicalDayOption(
      typicalDayContext.profiles,
      month,
      typicalDayContext.dcCapacityKwp
    );
    if (option) {
      chartInstance.setOption(option, true);
    }
  }

  function buildWaterfallItems(result, compact) {
    const summary = result.summary;
    const sourceLosses = summary.lossBreakdown || [];
    let effectiveLosses = sourceLosses;

    if (compact) {
      const compactLosses = [];
      let combinedSystemDelta = 0;
      let combinedSystemPercent = 0;
      let hasCombinedSystemLoss = false;
      sourceLosses.forEach(function (lossItem) {
        if (
          lossItem.key === 'temperature' ||
          lossItem.key === 'inverter' ||
          lossItem.key === 'clipping' ||
          lossItem.key === 'acTransformer'
        ) {
          // 移动端省略数值为 0 的限发/交流线损，减少坐标轴标签数量
          if (
            (lossItem.key === 'clipping' || lossItem.key === 'acTransformer') &&
            Math.abs(lossItem.deltaHours) < 0.05
          ) {
            return;
          }
          compactLosses.push(lossItem);
        } else {
          combinedSystemDelta += lossItem.deltaHours;
          combinedSystemPercent += lossItem.percentOfReference;
          hasCombinedSystemLoss = true;
        }
      });
      if (hasCombinedSystemLoss) {
        const mergedItem = {
          key: 'systemCombined',
          label: summary.lossMode === 'composite' ? '综合折减' : '系统损失',
          deltaHours: combinedSystemDelta,
          percentOfReference: combinedSystemPercent
        };
        const temperatureIndex = compactLosses.findIndex(function (item) {
          return item.key === 'temperature';
        });
        if (temperatureIndex >= 0) {
          compactLosses.splice(temperatureIndex + 1, 0, mergedItem);
        } else {
          compactLosses.unshift(mergedItem);
        }
      }
      effectiveLosses = compactLosses;
    }

    const items = [];
    let runningValue = summary.equivalentHoursReference;

    items.push({
      label: '理论电量',
      fullLabel: '斜面辐照理论电量（温度与损失前）',
      start: 0,
      end: runningValue,
      delta: runningValue,
      isTotal: true,
      color: '#0f3d56',
      displayText: formatNumber(runningValue, 1)
    });

    effectiveLosses.forEach(function (lossItem) {
      const deltaValue = lossItem.deltaHours;
      const startValue = runningValue;
      const endValue = runningValue + deltaValue;
      runningValue = endValue;
      const isGain = deltaValue > 0.005;
      const isLoss = deltaValue < -0.005;
      const fullLabel =
        lossItem.key === 'systemCombined'
          ? summary.lossMode === 'composite'
            ? '综合折减（不含温度、逆变器与限发）'
            : '污损遮挡、失配与直流线损、低辐照、反射与可利用率合计'
          : lossItem.label;
      items.push({
        label:
          lossItem.key === 'systemCombined'
            ? summary.lossMode === 'composite'
              ? '综合折减'
              : '系统损失'
            : SHORT_WATERFALL_LABELS[lossItem.key] || lossItem.label,
        fullLabel: fullLabel,
        start: startValue,
        end: endValue,
        delta: deltaValue,
        isTotal: false,
        isGain: isGain,
        isLoss: isLoss,
        percentOfReference: lossItem.percentOfReference,
        color: isGain ? '#0d9488' : isLoss ? '#f59e0b' : '#b8c7d1',
        displayText:
          Math.abs(deltaValue) < 0.05
            ? '0.0'
            : (deltaValue > 0 ? '+' : '−') + formatNumber(Math.abs(deltaValue), 1)
      });
    });

    items.push({
      label: '净上网电量',
      fullLabel: '净上网电量（交流侧）',
      start: 0,
      end: runningValue,
      delta: runningValue,
      isTotal: true,
      color: '#0f3d56',
      displayText: formatNumber(runningValue, 1)
    });

    return items;
  }

  function renderWaterfallChart(result) {
    const chartInstance = getChartInstance('chartWaterfall');
    if (!chartInstance) {
      return;
    }
    const chartContainer = document.getElementById('chartWaterfall');
    const isCompactLayout = Boolean(
      chartContainer && chartContainer.clientWidth > 0 && chartContainer.clientWidth < 400
    );
    const items = buildWaterfallItems(result, isCompactLayout);

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 44, right: 12, top: 26, bottom: isCompactLayout ? 42 : 58 },
        tooltip: Object.assign(tooltipBase('item'), {
          formatter: function (params) {
            const item = items[params.dataIndex];
            if (item.isTotal) {
              return (
                tooltipTitle(item.fullLabel) +
                tooltipRow(item.color, '等效小时', formatNumber(item.end, 1) + ' h/a')
              );
            }
            const signText = item.delta >= 0 ? '+' : '−';
            return (
              tooltipTitle(item.fullLabel) +
              tooltipRow(
                item.color,
                '对净电量的影响',
                signText + formatNumber(Math.abs(item.delta), 1) + ' h/a'
              ) +
              tooltipRow('#9fb6c5', '占理论电量', item.percentOfReference.toFixed(2) + '%')
            );
          }
        }),
        xAxis: {
          type: 'category',
          data: items.map(function (item) {
            return item.label;
          }),
          axisLine: { lineStyle: { color: '#dbe5ec' } },
          axisTick: { show: false },
          axisLabel: {
            color: TEXT_MUTED,
            fontSize: isCompactLayout ? 10.5 : 10,
            fontFamily: FONT_FAMILY,
            interval: 0,
            rotate: isCompactLayout ? 16 : 30
          }
        },
        yAxis: {
          type: 'value',
          name: '等效小时 (h/a)',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: GRID_LINE,
          max: function (value) {
            return Math.ceil((value.max * 1.14) / 50) * 50;
          }
        },
        series: [
          {
            type: 'custom',
            encode: { x: 0, y: [1, 2] },
            data: items.map(function (item, itemIndex) {
              return {
                value: [itemIndex, item.start, item.end],
                itemStyle: { color: item.color }
              };
            }),
            renderItem: function (params, api) {
              const categoryIndex = api.value(0);
              const startCoordinate = api.coord([categoryIndex, api.value(1)]);
              const endCoordinate = api.coord([categoryIndex, api.value(2)]);
              const categoryWidth = api.size([1, 0])[0];
              const barWidth = Math.max(14, Math.min(38, categoryWidth * 0.5));
              const rawRect = {
                x: startCoordinate[0] - barWidth / 2,
                y: Math.min(startCoordinate[1], endCoordinate[1]),
                width: barWidth,
                height: Math.max(1.2, Math.abs(endCoordinate[1] - startCoordinate[1]))
              };
              const clippedRect = echartsRef().graphic.clipRectByRect(rawRect, {
                x: params.coordSys.x,
                y: params.coordSys.y,
                width: params.coordSys.width,
                height: params.coordSys.height
              });
              if (!clippedRect) {
                return null;
              }
              return {
                type: 'rect',
                shape: clippedRect,
                style: api.style(),
                emphasis: { style: { opacity: 0.88 } }
              };
            },
            label: {
              show: true,
              position: 'top',
              distance: 4,
              color: '#42596a',
              fontSize: isCompactLayout ? 10.2 : 10,
              fontWeight: 700,
              fontFamily: FONT_FAMILY,
              formatter: function (params) {
                return items[params.dataIndex].displayText;
              }
            },
            labelLayout: { hideOverlap: false }
          }
        ]
      },
      true
    );
  }

  function renderAll(result, dcCapacityKwp, selectedMonth) {
    if (!ensureEcharts()) {
      return;
    }
    renderMonthlyChart(result);
    renderIrradianceChart(result);
    renderTypicalDayChart(result.typicalDay || [], selectedMonth || 7, dcCapacityKwp);
    renderWaterfallChart(result);
  }

  return {
    disposeAll: disposeAll,
    resizeAll: resizeAll,
    renderAll: renderAll,
    updateTypicalMonth: updateTypicalMonth
  };
});
