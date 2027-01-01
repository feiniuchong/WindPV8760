/*
 * WindPVsource 风资源图表
 * 依赖本地 vendor/echarts.min.js
 */
/*
 * echarts 改为运行时延迟解析：vendor/echarts.min.js 由 index.html 按需注入，
 * 首屏无需下载 1 MB 图表库；调用图表功能前 ensureEcharts() 保证已加载。
 */
(function (root, factory) {
  root.PVWindCharts = factory(root);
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
  let windChartContext = null;
  let currentRoseMode = 'frequency';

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
    windChartContext = null;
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

  function renderMonthlyChart(windResult) {
    const chartInstance = getChartInstance('chartWindMonthly');
    if (!chartInstance) {
      return;
    }
    const monthlyData = windResult.monthly || [];
    const monthLabels = monthlyData.map(function (item) {
      return item.label;
    });
    const speedData = monthlyData.map(function (item) {
      return Number(item.avgSpeedMs.toFixed(2));
    });
    const wpdData = monthlyData.map(function (item) {
      return Number(item.avgWpdWm2.toFixed(1));
    });

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 46, right: 48, top: 36, bottom: 26 },
        tooltip: Object.assign(tooltipBase('axis'), {
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,61,86,0.045)' } },
          formatter: function (params) {
            const monthItem = monthlyData[params[0].dataIndex];
            return (
              tooltipTitle(monthItem.label + ' · 100 m 风资源') +
              tooltipRow('#1d6a8c', '平均风速', formatNumber(monthItem.avgSpeedMs, 2) + ' m/s') +
              tooltipRow('#f59e0b', '平均风功率密度', formatNumber(monthItem.avgWpdWm2, 1) + ' W/m²') +
              tooltipRow('#0d9488', '净等效小时', formatNumber(monthItem.equivalentHours, 1) + ' h') +
              tooltipRow('#9fb6c5', '有效风速占比', formatNumber(monthItem.effectiveHoursPct, 1) + '%')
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
            name: '风速 (m/s)',
            nameTextStyle: { color: '#0f3d56', fontSize: 10, padding: [0, 0, 2, 0] },
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
            splitLine: GRID_LINE
          },
          {
            type: 'value',
            name: 'WPD (W/m²)',
            nameTextStyle: { color: '#b45309', fontSize: 10, padding: [0, 0, 2, 0] },
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: { color: '#b45309', fontSize: 10, fontFamily: FONT_FAMILY },
            splitLine: { show: false }
          }
        ],
        series: [
          {
            name: '平均风速',
            type: 'bar',
            barWidth: '44%',
            data: speedData,
            itemStyle: {
              borderRadius: [5, 5, 0, 0],
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#2a7899' },
                { offset: 1, color: '#0f3d56' }
              ], '#0f3d56')
            }
          },
          {
            name: '平均风功率密度',
            type: 'line',
            yAxisIndex: 1,
            data: wpdData,
            smooth: 0.32,
            symbol: 'circle',
            symbolSize: 6,
            lineStyle: { width: 2.4, color: '#f59e0b' },
            itemStyle: { color: '#ffffff', borderColor: '#f59e0b', borderWidth: 2.2 }
          }
        ],
        media: [
          {
            query: { maxWidth: 400 },
            option: {
              grid: { left: 40, right: 40 },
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

  function buildRoseOption(windResult, roseMode) {
    const summary = windResult.summary;
    const sectors = summary.windRose || [];
    const labels = sectors.map(function (sector) {
      return sector.abbreviation;
    });
    const isEnergyMode = roseMode === 'energy';
    const values = sectors.map(function (sector) {
      return Number((isEnergyMode ? sector.energySharePct : sector.frequencyPct).toFixed(2));
    });
    const maxValue = Math.max.apply(
      null,
      values.concat([1])
    );
    const axisMaximum = Math.max(5, Math.ceil((maxValue * 1.15) / 5) * 5);

    return {
      animationDuration: 650,
      animationEasing: 'cubicOut',
      tooltip: Object.assign(tooltipBase('item'), {
        formatter: function (params) {
          const sector = sectors[params.dataIndex];
          return (
            tooltipTitle(sector.name + '（' + sector.abbreviation + '，' + sector.centerDeg + '°）') +
            tooltipRow('#0f3d56', '出现频率', formatNumber(sector.frequencyPct, 2) + '%') +
            tooltipRow('#f59e0b', '风能占比（v³）', formatNumber(sector.energySharePct, 2) + '%') +
            tooltipRow('#0d9488', '平均风速', formatNumber(sector.avgSpeedMs, 2) + ' m/s') +
            tooltipRow('#9fb6c5', '平均风功率密度', formatNumber(sector.avgWpdWm2, 1) + ' W/m²')
          );
        }
      }),
      polar: { radius: ['12%', '72%'], center: ['50%', '52%'] },
      angleAxis: {
        type: 'category',
        data: labels,
        startAngle: 101.25,
        clockwise: true,
        axisLine: { lineStyle: { color: '#dbe5ec' } },
        axisTick: { show: false },
        axisLabel: {
          color: '#5f7484',
          fontSize: 9.5,
          fontWeight: 600,
          fontFamily: FONT_FAMILY,
          margin: 6
        },
        splitLine: { show: true, lineStyle: { color: '#edf2f5' } }
      },
      radiusAxis: {
        type: 'value',
        min: 0,
        max: axisMaximum,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: '#8496a4',
          fontSize: 9,
          fontFamily: FONT_FAMILY,
          formatter: '{value}%'
        },
        splitLine: { lineStyle: { color: '#e9eff3', type: 'dashed' } }
      },
      series: [
        {
          type: 'bar',
          coordinateSystem: 'polar',
          data: values,
          barWidth: '62%',
          itemStyle: {
            borderRadius: [2, 2, 0, 0],
            color: function (params) {
              if (isEnergyMode) {
                return linearGradient(0, 0, 1, 0, [
                  { offset: 0, color: '#f59e0b' },
                  { offset: 1, color: '#fbbf24' }
                ], '#0f3d56');
              }
              return linearGradient(0, 0, 1, 0, [
                { offset: 0, color: '#0f3d56' },
                { offset: 1, color: '#2a7899' }
              ], '#0f3d56');
            }
          },
          emphasis: { itemStyle: { color: '#f97316' } }
        }
      ]
    };
  }

  function renderRoseChart(windResult, roseMode) {
    const chartInstance = getChartInstance('chartWindRose');
    if (!chartInstance) {
      return;
    }
    if (!windResult.summary.windDirectionAvailable) {
      chartInstance.clear();
      chartInstance.setOption({
        title: {
          text: '当前数据未提供 100 米风向',
          subtext: '无法绘制风玫瑰图，仍可查看风速、风功率密度与发电量结果',
          left: 'center',
          top: '40%',
          textStyle: { color: '#52697a', fontSize: 13, fontWeight: 650, fontFamily: FONT_FAMILY },
          subtextStyle: { color: '#8496a4', fontSize: 10.5, fontFamily: FONT_FAMILY }
        }
      });
      return;
    }
    chartInstance.setOption(buildRoseOption(windResult, roseMode), true);
  }

  function renderWeibullChart(windResult) {
    const chartInstance = getChartInstance('chartWindWeibull');
    if (!chartInstance) {
      return;
    }
    const histogram = windResult.summary.weibullHistogram || [];
    const observedData = histogram.map(function (bin) {
      return [bin.center, Number(bin.observedPct.toFixed(3))];
    });
    const weibullData = histogram.map(function (bin) {
      return [bin.center, Number(bin.weibullPct.toFixed(3))];
    });

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 44, right: 14, top: 38, bottom: 28 },
        legend: {
          top: 0,
          right: 0,
          itemWidth: 10,
          itemHeight: 8,
          itemGap: 12,
          textStyle: { color: '#6b7f8e', fontSize: 10.3, fontFamily: FONT_FAMILY },
          data: ['实测频率', 'Weibull 拟合']
        },
        tooltip: Object.assign(tooltipBase('axis'), {
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,61,86,0.045)' } },
          formatter: function (params) {
            const center = params[0].value[0];
            const bin = histogram.find(function (item) {
              return Math.abs(item.center - center) < 0.01;
            });
            if (!bin) {
              return '';
            }
            return (
              tooltipTitle('风速 ' + bin.binStart + '–' + bin.binEnd + ' m/s') +
              tooltipRow('#2a7899', '实测频率', formatNumber(bin.observedPct, 2) + '%') +
              tooltipRow('#f59e0b', 'Weibull 拟合', formatNumber(bin.weibullPct, 2) + '%')
            );
          }
        }),
        xAxis: {
          type: 'value',
          min: 0,
          max: 30,
          interval: 5,
          name: '风速 (m/s)',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { lineStyle: { color: '#dbe5ec' } },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: { show: false }
        },
        yAxis: {
          type: 'value',
          name: '频率 (%)',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: GRID_LINE
        },
        series: [
          {
            name: '实测频率',
            type: 'bar',
            data: observedData,
            barWidth: '70%',
            itemStyle: {
              borderRadius: [2, 2, 0, 0],
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#2a7899' },
                { offset: 1, color: '#0f3d56' }
              ], '#0f3d56')
            }
          },
          {
            name: 'Weibull 拟合',
            type: 'line',
            data: weibullData,
            smooth: true,
            showSymbol: false,
            lineStyle: { width: 2.4, color: '#f59e0b' },
            itemStyle: { color: '#f59e0b' }
          }
        ]
      },
      true
    );
  }

  function renderPowerCurveChart(windResult, turbineConfig) {
    const chartInstance = getChartInstance('chartWindPowerCurve');
    if (!chartInstance) {
      return;
    }
    const curve = windResult.summary.powerCurve || [];
    const curveData = curve.map(function (point) {
      return [point.windMs, Number(point.powerMw.toFixed(3))];
    });
    const ratedPowerMw = windResult.summary.ratedPowerMw;
    const cutInMs = windResult.summary.cutInMs;
    const ratedMs = windResult.summary.ratedMs;
    const cutOutMs = windResult.summary.cutOutMs;

    chartInstance.setOption(
      {
        animationDuration: 650,
        animationEasing: 'cubicOut',
        grid: { left: 46, right: 20, top: 34, bottom: 28 },
        tooltip: Object.assign(tooltipBase('axis'), {
          axisPointer: { type: 'line', lineStyle: { color: 'rgba(15,61,86,0.25)', type: 'dashed' } },
          formatter: function (params) {
            const windSpeed = params[0].value[0];
            const powerMw = params[0].value[1];
            return (
              tooltipTitle('参考机组功率曲线') +
              tooltipRow('#0f3d56', '风速', formatNumber(windSpeed, 1) + ' m/s') +
              tooltipRow('#f59e0b', '出力', formatNumber(powerMw, 2) + ' MW')
            );
          }
        }),
        xAxis: {
          type: 'value',
          min: 0,
          max: 30,
          interval: 5,
          name: '风速 (m/s)',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          axisLine: { lineStyle: { color: '#dbe5ec' } },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: { show: false }
        },
        yAxis: {
          type: 'value',
          name: '出力 (MW)',
          nameTextStyle: { color: '#8496a4', fontSize: 10, padding: [0, 0, 2, 0] },
          min: 0,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: TEXT_MUTED, fontSize: 10, fontFamily: FONT_FAMILY },
          splitLine: GRID_LINE
        },
        series: [
          {
            name: '参考机组出力',
            type: 'line',
            data: curveData,
            smooth: 0.15,
            showSymbol: false,
            lineStyle: { width: 2.6, color: '#0f3d56' },
            itemStyle: { color: '#0f3d56' },
            areaStyle: {
              color: linearGradient(0, 0, 0, 1, [
                { offset: 0, color: 'rgba(15,61,86,0.16)' },
                { offset: 1, color: 'rgba(15,61,86,0.02)' }
              ], '#0f3d56')
            },
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: { color: '#94a3b8', type: 'dashed', width: 1 },
              label: {
                color: '#64748b',
                fontSize: 9.5,
                fontFamily: FONT_FAMILY,
                formatter: '{b}',
                position: 'insideEndTop'
              },
              data: [
                { xAxis: cutInMs, name: '切入 ' + cutInMs, lineStyle: { color: '#10b981' } },
                { xAxis: ratedMs, name: '额定 ' + ratedMs, lineStyle: { color: '#f59e0b' } },
                { xAxis: cutOutMs, name: '切出 ' + cutOutMs, lineStyle: { color: '#ef4444' } },
                {
                  yAxis: ratedPowerMw,
                  name: '额定 ' + ratedPowerMw + ' MW',
                  lineStyle: { color: '#cbd5e1' }
                }
              ]
            }
          }
        ]
      },
      true
    );
    void turbineConfig;
  }

  function renderAll(windResult, turbineConfig, roseMode) {
    if (!ensureEcharts() || !windResult) {
      return;
    }
    windChartContext = { windResult: windResult, turbineConfig: turbineConfig };
    currentRoseMode = roseMode === 'energy' ? 'energy' : 'frequency';
    renderMonthlyChart(windResult);
    renderRoseChart(windResult, currentRoseMode);
    renderWeibullChart(windResult);
    renderPowerCurveChart(windResult, turbineConfig);
  }

  function setRoseMode(roseMode) {
    currentRoseMode = roseMode === 'energy' ? 'energy' : 'frequency';
    if (!windChartContext) {
      return;
    }
    renderRoseChart(windChartContext.windResult, currentRoseMode);
  }

  function getRoseMode() {
    return currentRoseMode;
  }

  return {
    renderAll: renderAll,
    disposeAll: disposeAll,
    resizeAll: resizeAll,
    setRoseMode: setRoseMode,
    getRoseMode: getRoseMode
  };
});
