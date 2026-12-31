/*
 * 中国区域简明矢量坐标底板（离线可用）
 * ----------------------------------------------------------------------------
 * - 仅绘制 WGS84 经纬网、预置场址点与当前选点，不自行绘制国界 / 行政边界，
 *   避免国界、台湾及南海诸岛画法不符合国家标准的合规风险。
 * - 完整标准国界底图请使用「腾讯地图 / 天地图 / 高德地图」合规在线源。
 * - 支持点击拾取坐标、预置场址点选、缩放与拖拽平移。
 */
(function (root, factory) {
  root.ChinaVectorMap = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VIEW_WIDTH = 800;
  const VIEW_HEIGHT = 580;
  const PLOT_LEFT = 55;
  const PLOT_TOP = 25;
  const PLOT_WIDTH = 700;
  const PLOT_HEIGHT = 510;
  const MIN_LONGITUDE = 73;
  const MAX_LONGITUDE = 135;
  const MIN_LATITUDE = 17;
  const MAX_LATITUDE = 54;
  const MIN_ZOOM = 1;
  const MAX_ZOOM = 4;

  const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

  function createSvgElement(tagName, attributes) {
    const element = document.createElementNS(SVG_NAMESPACE, tagName);
    Object.keys(attributes || {}).forEach(function (attributeName) {
      element.setAttribute(attributeName, String(attributes[attributeName]));
    });
    return element;
  }

  function clampNumber(value, minimumValue, maximumValue) {
    return Math.min(maximumValue, Math.max(minimumValue, value));
  }

  function projectLongitude(longitude) {
    return PLOT_LEFT + ((longitude - MIN_LONGITUDE) / (MAX_LONGITUDE - MIN_LONGITUDE)) * PLOT_WIDTH;
  }

  function projectLatitude(latitude) {
    return PLOT_TOP + ((MAX_LATITUDE - latitude) / (MAX_LATITUDE - MIN_LATITUDE)) * PLOT_HEIGHT;
  }

  function unprojectLongitude(svgX) {
    return MIN_LONGITUDE + ((svgX - PLOT_LEFT) / PLOT_WIDTH) * (MAX_LONGITUDE - MIN_LONGITUDE);
  }

  function unprojectLatitude(svgY) {
    return MAX_LATITUDE - ((svgY - PLOT_TOP) / PLOT_HEIGHT) * (MAX_LATITUDE - MIN_LATITUDE);
  }

  function buildDefs() {
    const defs = createSvgElement('defs');
    defs.innerHTML =
      '<linearGradient id="vectorBoardBg" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#f4f9fc"/>' +
      '<stop offset="100%" stop-color="#e6f0f6"/>' +
      '</linearGradient>' +
      '<pattern id="vectorDotGrid" width="18" height="18" patternUnits="userSpaceOnUse">' +
      '<circle cx="1" cy="1" r="0.7" fill="#9ab4c5" fill-opacity="0.35"/>' +
      '</pattern>' +
      '<filter id="vectorPinShadow" x="-40%" y="-30%" width="180%" height="180%">' +
      '<feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#0f3d56" flood-opacity="0.28"/>' +
      '</filter>';
    return defs;
  }

  function buildGraticule() {
    const layer = createSvgElement('g', { 'data-layer': 'graticule' });
    layer.appendChild(
      createSvgElement('rect', {
        x: PLOT_LEFT,
        y: PLOT_TOP,
        width: PLOT_WIDTH,
        height: PLOT_HEIGHT,
        fill: '#ffffff',
        'fill-opacity': '0.42',
        stroke: '#b8cdda',
        'stroke-width': '1'
      })
    );
    layer.appendChild(
      createSvgElement('rect', {
        x: PLOT_LEFT,
        y: PLOT_TOP,
        width: PLOT_WIDTH,
        height: PLOT_HEIGHT,
        fill: 'url(#vectorDotGrid)'
      })
    );

    for (let longitude = 75; longitude <= 135; longitude += 5) {
      const svgX = projectLongitude(longitude);
      const isMajor = longitude % 10 === 0;
      layer.appendChild(
        createSvgElement('line', {
          x1: svgX,
          y1: PLOT_TOP,
          x2: svgX,
          y2: PLOT_TOP + PLOT_HEIGHT,
          stroke: isMajor ? '#89abc0' : '#c5d8e4',
          'stroke-width': isMajor ? '1' : '0.7',
          'stroke-dasharray': isMajor ? 'none' : '3 4'
        })
      );
      const label = createSvgElement('text', {
        x: svgX,
        y: PLOT_TOP + PLOT_HEIGHT + 16,
        'text-anchor': 'middle',
        fill: '#5b788b',
        'font-size': '13',
        'font-family': 'ui-sans-serif, system-ui, sans-serif'
      });
      label.textContent = longitude + '°E';
      layer.appendChild(label);
    }

    for (let latitude = 20; latitude <= 50; latitude += 5) {
      const svgY = projectLatitude(latitude);
      const isMajor = latitude % 10 === 0;
      layer.appendChild(
        createSvgElement('line', {
          x1: PLOT_LEFT,
          y1: svgY,
          x2: PLOT_LEFT + PLOT_WIDTH,
          y2: svgY,
          stroke: isMajor ? '#89abc0' : '#c5d8e4',
          'stroke-width': isMajor ? '1' : '0.7',
          'stroke-dasharray': isMajor ? 'none' : '3 4'
        })
      );
      const label = createSvgElement('text', {
        x: PLOT_LEFT - 7,
        y: svgY + 3.5,
        'text-anchor': 'end',
        fill: '#5b788b',
        'font-size': '13',
        'font-family': 'ui-sans-serif, system-ui, sans-serif'
      });
      label.textContent = latitude + '°N';
      layer.appendChild(label);
    }

    return layer;
  }

  function buildPresetLayer(presetSites, onPickPoint) {
    const layer = createSvgElement('g', { 'data-layer': 'presets' });
    (presetSites || []).forEach(function (site) {
      const svgX = projectLongitude(site.longitude);
      const svgY = projectLatitude(site.latitude);
      const markerGroup = createSvgElement('g', {
        class: 'vector-preset-point',
        'data-site-id': site.id,
        transform: 'translate(' + svgX.toFixed(2) + ',' + svgY.toFixed(2) + ')',
        style: 'cursor:pointer'
      });
      markerGroup.appendChild(
        createSvgElement('circle', {
          r: '5.8',
          fill: '#0f3d56',
          'fill-opacity': '0.16'
        })
      );
      markerGroup.appendChild(
        createSvgElement('circle', {
          r: '3.2',
          fill: '#0f3d56',
          stroke: '#ffffff',
          'stroke-width': '1.2'
        })
      );
      const labelOnLeft = ['zhangbei', 'jiuquan', 'dabancheng', 'xining'].indexOf(site.id) >= 0;
      const label = createSvgElement('text', {
        x: labelOnLeft ? '-9' : '9',
        y: '4.2',
        'text-anchor': labelOnLeft ? 'end' : 'start',
        fill: '#2a4a5e',
        'font-size': '12.6',
        'font-weight': '650',
        'font-family': 'ui-sans-serif, system-ui, sans-serif',
        'paint-order': 'stroke',
        stroke: '#f4f9fc',
        'stroke-width': '3.4'
      });
      label.textContent = site.name;
      markerGroup.appendChild(label);
      markerGroup.addEventListener('click', function (event) {
        event.stopPropagation();
        onPickPoint(site.latitude, site.longitude);
      });
      layer.appendChild(markerGroup);
    });
    return layer;
  }

  function buildSelectedMarker() {
    const group = createSvgElement('g', { 'data-layer': 'selected-marker' });
    const crosshair = createSvgElement('g', { 'data-role': 'crosshair' });
    crosshair.appendChild(
      createSvgElement('line', {
        x1: PLOT_LEFT,
        y1: 0,
        x2: PLOT_LEFT + PLOT_WIDTH,
        y2: 0,
        stroke: '#e08e2b',
        'stroke-width': '0.8',
        'stroke-dasharray': '4 4',
        'stroke-opacity': '0.75'
      })
    );
    crosshair.appendChild(
      createSvgElement('line', {
        x1: 0,
        y1: PLOT_TOP,
        x2: 0,
        y2: PLOT_TOP + PLOT_HEIGHT,
        stroke: '#e08e2b',
        'stroke-width': '0.8',
        'stroke-dasharray': '4 4',
        'stroke-opacity': '0.75'
      })
    );
    group.appendChild(crosshair);
    group.appendChild(
      createSvgElement('circle', {
        r: '13',
        fill: '#fbbf24',
        'fill-opacity': '0.22'
      })
    );
    group.appendChild(
      createSvgElement('circle', {
        r: '7',
        fill: '#fbbf24',
        'fill-opacity': '0.35'
      })
    );
    group.appendChild(
      createSvgElement('circle', {
        r: '3.5',
        fill: '#d97706',
        stroke: '#ffffff',
        'stroke-width': '1.4',
        filter: 'url(#vectorPinShadow)'
      })
    );
    return group;
  }

  /**
   * 在中国区域经纬网底板上渲染交互式选点视图
   *
   * @param {Object} options
   *   containerId: SVG 挂载容器 id
   *   latitude: 初始纬度（WGS84）
   *   longitude: 初始经度（WGS84）
   *   presetSites: 预置场址数组（id / name / latitude / longitude）
   *   onPick: 选点回调 (latitude, longitude)
   * @returns {Object|null} 控制器；容器不存在时返回 null
   */
  function render(options) {
    const settings = options || {};
    const containerElement = document.getElementById(settings.containerId || 'siteMap');
    if (!containerElement) {
      return null;
    }

    containerElement.innerHTML = '';
    containerElement.classList.remove('is-map-unavailable');

    const svg = createSvgElement('svg', {
      viewBox: '0 0 ' + VIEW_WIDTH + ' ' + VIEW_HEIGHT,
      preserveAspectRatio: 'xMidYMid meet',
      class: 'china-vector-svg',
      role: 'img',
      'aria-label': '中国区域简明矢量坐标底板，点击拾取场址坐标'
    });
    svg.appendChild(buildDefs());
    svg.appendChild(
      createSvgElement('rect', {
        x: 0,
        y: 0,
        width: VIEW_WIDTH,
        height: VIEW_HEIGHT,
        fill: 'url(#vectorBoardBg)'
      })
    );

    const rootGroup = createSvgElement('g', { id: 'vectorMapRoot' });
    rootGroup.appendChild(buildGraticule());

    const selectedMarker = buildSelectedMarker();
    let selectedLatitude = Number.isFinite(settings.latitude) ? settings.latitude : 39.9;
    let selectedLongitude = Number.isFinite(settings.longitude) ? settings.longitude : 116.4;

    function notifyPick(latitude, longitude) {
      selectedLatitude = clampNumber(latitude, MIN_LATITUDE, MAX_LATITUDE);
      selectedLongitude = clampNumber(longitude, MIN_LONGITUDE, MAX_LONGITUDE);
      updateSelectedMarker();
      if (typeof settings.onPick === 'function') {
        settings.onPick(selectedLatitude, selectedLongitude);
      }
    }

    rootGroup.appendChild(buildPresetLayer(settings.presetSites, notifyPick));
    rootGroup.appendChild(selectedMarker);
    svg.appendChild(rootGroup);

    containerElement.appendChild(svg);

    let zoomLevel = 1;
    let translateX = 0;
    let translateY = 0;
    let pointerStart = null;
    let hasDragged = false;

    function applyTransform() {
      rootGroup.setAttribute(
        'transform',
        'translate(' + translateX.toFixed(2) + ',' + translateY.toFixed(2) + ') scale(' + zoomLevel.toFixed(3) + ')'
      );
    }

    function updateSelectedMarker() {
      const svgX = projectLongitude(selectedLongitude);
      const svgY = projectLatitude(selectedLatitude);
      selectedMarker.setAttribute('transform', 'translate(' + svgX.toFixed(2) + ',' + svgY.toFixed(2) + ')');
    }

    function screenToBasePoint(clientX, clientY) {
      const svgPoint = svg.createSVGPoint();
      svgPoint.x = clientX;
      svgPoint.y = clientY;
      const screenMatrix = rootGroup.getScreenCTM();
      if (!screenMatrix) {
        return null;
      }
      return svgPoint.matrixTransform(screenMatrix.inverse());
    }

    function zoomBy(factor) {
      const nextZoom = clampNumber(zoomLevel * factor, MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(nextZoom - zoomLevel) < 0.001) {
        return;
      }
      const centerX = VIEW_WIDTH / 2;
      const centerY = VIEW_HEIGHT / 2;
      translateX = centerX - ((centerX - translateX) / zoomLevel) * nextZoom;
      translateY = centerY - ((centerY - translateY) / zoomLevel) * nextZoom;
      zoomLevel = nextZoom;
      applyTransform();
    }

    function setMarker(latitude, longitude) {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return false;
      }
      selectedLatitude = clampNumber(latitude, MIN_LATITUDE, MAX_LATITUDE);
      selectedLongitude = clampNumber(longitude, MIN_LONGITUDE, MAX_LONGITUDE);
      updateSelectedMarker();
      return true;
    }

    function focus(latitude, longitude, targetZoom) {
      setMarker(latitude, longitude);
      const desiredZoom = clampNumber(targetZoom || 1, MIN_ZOOM, MAX_ZOOM);
      zoomLevel = desiredZoom;
      translateX = VIEW_WIDTH / 2 - projectLongitude(selectedLongitude) * desiredZoom;
      translateY = VIEW_HEIGHT / 2 - projectLatitude(selectedLatitude) * desiredZoom;
      applyTransform();
      return true;
    }

    function handlePointerDown(event) {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }
      pointerStart = { x: event.clientX, y: event.clientY, translateX: translateX, translateY: translateY };
      hasDragged = false;
      if (typeof svg.setPointerCapture === 'function') {
        try {
          svg.setPointerCapture(event.pointerId);
        } catch (error) {
          // 忽略指针捕获异常
        }
      }
    }

    function handlePointerMove(event) {
      if (!pointerStart) {
        return;
      }
      const deltaX = event.clientX - pointerStart.x;
      const deltaY = event.clientY - pointerStart.y;
      if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) {
        hasDragged = true;
      }
      if (!hasDragged || zoomLevel <= 1) {
        return;
      }
      const rect = svg.getBoundingClientRect();
      const scaleToView = VIEW_WIDTH / Math.max(1, rect.width);
      translateX = pointerStart.translateX + deltaX * scaleToView;
      translateY = pointerStart.translateY + deltaY * scaleToView;
      applyTransform();
    }

    function handlePointerUp(event) {
      if (!pointerStart) {
        return;
      }
      const shouldPick = !hasDragged;
      pointerStart = null;
      if (!shouldPick) {
        return;
      }
      const basePoint = screenToBasePoint(event.clientX, event.clientY);
      if (!basePoint) {
        return;
      }
      if (
        basePoint.x < PLOT_LEFT ||
        basePoint.x > PLOT_LEFT + PLOT_WIDTH ||
        basePoint.y < PLOT_TOP ||
        basePoint.y > PLOT_TOP + PLOT_HEIGHT
      ) {
        return;
      }
      notifyPick(unprojectLatitude(basePoint.y), unprojectLongitude(basePoint.x));
    }

    svg.addEventListener('pointerdown', handlePointerDown);
    svg.addEventListener('pointermove', handlePointerMove);
    svg.addEventListener('pointerup', handlePointerUp);
    svg.addEventListener('pointercancel', function () {
      pointerStart = null;
    });

    updateSelectedMarker();
    applyTransform();

    return {
      svg: svg,
      setMarker: setMarker,
      focus: focus,
      zoomBy: zoomBy,
      getZoom: function () {
        return zoomLevel;
      },
      destroy: function () {
        containerElement.innerHTML = '';
      }
    };
  }

  return {
    render: render,
    MIN_LONGITUDE: MIN_LONGITUDE,
    MAX_LONGITUDE: MAX_LONGITUDE,
    MIN_LATITUDE: MIN_LATITUDE,
    MAX_LATITUDE: MAX_LATITUDE
  };
});
