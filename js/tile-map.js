/*
 * 高德免 Key 瓦片地图引擎（矢量底图 / 卫星影像）
 * ----------------------------------------------------------------------------
 * - 使用高德官方公开瓦片接口（与用户本地实测配置一致），无需 Key，版权归高德地图。
 * - 高德瓦片坐标系为 GCJ-02 / WebMercator；点击拾取时通过坐标转换器转为 WGS84。
 * - 不引入第三方地图框架或境外瓦片源；瓦片不可达时回调 onLoadError 由上层降级。
 */
(function (root, factory) {
  root.TileMap = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TILE_SIZE = 256;
  const MIN_ZOOM = 3;
  const MAX_ZOOM = 16;
  const DEFAULT_ZOOM = 3.4;
  const DEFAULT_CENTER_GCJ = { longitude: 104.0, latitude: 35.5 };

  const LAYER_DEFINITIONS = {
    amapVector: {
      id: 'amapVector',
      name: '高德矢量底图',
      urlTemplate:
        'https://webrd0{sub}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}',
      overlayTemplate: null,
      attribution: '© 高德地图',
      statusLabel: '高德矢量底图'
    },
    amapSatellite: {
      id: 'amapSatellite',
      name: '高德卫星影像',
      urlTemplate: 'https://webst0{sub}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
      overlayTemplate: 'https://webst0{sub}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
      attribution: '© 高德地图 · 卫星影像',
      statusLabel: '高德卫星影像'
    }
  };

  function clampNumber(value, minimumValue, maximumValue) {
    return Math.min(maximumValue, Math.max(minimumValue, value));
  }

  function longitudeToWorldX(longitude, zoom) {
    return ((longitude + 180) / 360) * TILE_SIZE * Math.pow(2, zoom);
  }

  function latitudeToWorldY(latitude, zoom) {
    const clampedLatitude = clampNumber(latitude, -85.05112878, 85.05112878);
    const radianLatitude = (clampedLatitude * Math.PI) / 180;
    return (
      ((1 - Math.log(Math.tan(radianLatitude) + 1 / Math.cos(radianLatitude)) / Math.PI) / 2) *
      TILE_SIZE *
      Math.pow(2, zoom)
    );
  }

  function worldXToLongitude(worldX, zoom) {
    return (worldX / (TILE_SIZE * Math.pow(2, zoom))) * 360 - 180;
  }

  function worldYToLatitude(worldY, zoom) {
    const normalized = 1 - (worldY / (TILE_SIZE * Math.pow(2, zoom))) * 2;
    return (Math.atan(Math.sinh(normalized * Math.PI)) * 180) / Math.PI;
  }

  function buildTileUrl(template, tileX, tileY, zoom) {
    const subdomain = ((tileX + tileY) % 4) + 1;
    return template
      .replace('{sub}', String(subdomain))
      .replace('{x}', String(tileX))
      .replace('{y}', String(tileY))
      .replace('{z}', String(zoom));
  }

  function createElement(tagName, className) {
    const element = document.createElement(tagName);
    if (className) {
      element.className = className;
    }
    return element;
  }

  function buildMarkerNode() {
    const wrapper = createElement('div', 'tile-map-marker');
    wrapper.innerHTML =
      '<div class="tile-map-pin">' +
      '<svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">' +
      '<circle cx="14" cy="14" r="11" fill="#dc2626" fill-opacity="0.16"/>' +
      '<circle cx="14" cy="14" r="6.5" fill="#dc2626" stroke="#ffffff" stroke-width="2"/>' +
      '</svg></div>' +
      '<span class="tile-map-marker-label"></span>';
    return wrapper;
  }

  /**
   * 在指定容器内渲染高德免 Key 瓦片地图
   *
   * @param {Object} options
   *   containerId, layerId, latitude, longitude, zoom,
   *   converters: { wgs84ToGcj02, gcj02ToWgs84 },
   *   onPick(latitude, longitude), onStatus(type, message), onLoadError(message)
   * @returns {Object|null}
   */
  function render(options) {
    const settings = options || {};
    const containerElement = document.getElementById(settings.containerId || 'siteMap');
    if (!containerElement) {
      return null;
    }
    const converters = settings.converters || {};
    const wgs84ToGcj02 = converters.wgs84ToGcj02 || function (lon, lat) { return { longitude: lon, latitude: lat }; };
    const gcj02ToWgs84 = converters.gcj02ToWgs84 || function (lon, lat) { return { longitude: lon, latitude: lat }; };

    containerElement.innerHTML = '';
    containerElement.classList.remove('is-map-unavailable');

    let layerId = LAYER_DEFINITIONS[settings.layerId] ? settings.layerId : 'amapVector';
    let zoom = clampNumber(Number(settings.zoom) || DEFAULT_ZOOM, MIN_ZOOM, MAX_ZOOM);
    let markerPosition = {
      latitude: Number.isFinite(settings.latitude)
        ? settings.latitude
        : window.PVYIELD_DEFAULT_LATITUDE || 37.7,
      longitude: Number.isFinite(settings.longitude)
        ? settings.longitude
        : window.PVYIELD_DEFAULT_LONGITUDE || 118.8
    };
    const initialGcj = wgs84ToGcj02(markerPosition.longitude, markerPosition.latitude);
    let centerGcj = { longitude: initialGcj.longitude, latitude: initialGcj.latitude };

    const rootElement = createElement('div', 'tile-map-root');
    const tilePane = createElement('div', 'tile-map-pane');
    const markerElement = buildMarkerNode();
    const markerLabel = markerElement.querySelector('.tile-map-marker-label');
    const attributionElement = createElement('div', 'tile-map-attribution');
    const viewInfoElement = createElement('div', 'tile-map-view-info');
    rootElement.appendChild(tilePane);
    rootElement.appendChild(markerElement);
    rootElement.appendChild(attributionElement);
    rootElement.appendChild(viewInfoElement);
    containerElement.appendChild(rootElement);

    const tileCache = new Map();
    let loadSuccessCount = 0;
    let loadFailureCount = 0;
    let hasReportedLoadError = false;
    let pointerStart = null;
    let hasDragged = false;

    function getViewSize() {
      return {
        width: Math.max(1, rootElement.clientWidth || containerElement.clientWidth || 460),
        height: Math.max(1, rootElement.clientHeight || containerElement.clientHeight || 420)
      };
    }

    function getViewOrigin() {
      const size = getViewSize();
      return {
        width: size.width,
        height: size.height,
        startWorldX: longitudeToWorldX(centerGcj.longitude, zoom) - size.width / 2,
        startWorldY: latitudeToWorldY(centerGcj.latitude, zoom) - size.height / 2
      };
    }

    function handleTileLoad() {
      loadSuccessCount += 1;
      if (loadSuccessCount === 1 && typeof settings.onStatus === 'function') {
        settings.onStatus('ready', LAYER_DEFINITIONS[layerId].statusLabel + '已就绪 · 点击地图拾取场址');
      }
    }

    function handleTileError() {
      loadFailureCount += 1;
      if (
        !hasReportedLoadError &&
        loadSuccessCount === 0 &&
        loadFailureCount >= 3 &&
        typeof settings.onLoadError === 'function'
      ) {
        hasReportedLoadError = true;
        settings.onLoadError('高德瓦片网络不可达');
      }
    }

    function makeTileImage(tileKey, tileUrl) {
      const imageElement = createElement('img', 'tile-map-tile');
      imageElement.src = tileUrl;
      imageElement.alt = '';
      imageElement.draggable = false;
      imageElement.onload = handleTileLoad;
      imageElement.onerror = handleTileError;
      imageElement.dataset.tileKey = tileKey;
      tilePane.appendChild(imageElement);
      return imageElement;
    }

    function getDetailZoom() {
      return clampNumber(zoom < 4 ? Math.round(zoom) + 1 : Math.round(zoom), MIN_ZOOM, MAX_ZOOM);
    }

    function renderTiles() {
      const view = getViewOrigin();
      const detailZoom = getDetailZoom();
      const tileDisplaySize = TILE_SIZE * Math.pow(2, zoom - detailZoom);
      const maxTileIndex = Math.pow(2, detailZoom);
      const firstTileX = Math.floor(view.startWorldX / tileDisplaySize);
      const lastTileX = Math.floor((view.startWorldX + view.width) / tileDisplaySize);
      const firstTileY = Math.floor(view.startWorldY / tileDisplaySize);
      const lastTileY = Math.floor((view.startWorldY + view.height) / tileDisplaySize);
      const layerDefinition = LAYER_DEFINITIONS[layerId];
      const activeKeys = new Set();

      for (let tileY = firstTileY; tileY <= lastTileY; tileY += 1) {
        if (tileY < 0 || tileY >= maxTileIndex) {
          continue;
        }
        for (let tileX = firstTileX; tileX <= lastTileX; tileX += 1) {
          const wrappedTileX = ((tileX % maxTileIndex) + maxTileIndex) % maxTileIndex;
          const tileTop = tileY * tileDisplaySize - view.startWorldY;
          const tileLeft = tileX * tileDisplaySize - view.startWorldX;

          [
            { kind: 'base', template: layerDefinition.urlTemplate },
            { kind: 'overlay', template: layerDefinition.overlayTemplate }
          ].forEach(function (layerPass) {
            if (!layerPass.template) {
              return;
            }
            const tileKey = layerId + '/' + layerPass.kind + '/' + detailZoom + '/' + wrappedTileX + '/' + tileY;
            activeKeys.add(tileKey);
            let tileElement = tileCache.get(tileKey);
            if (!tileElement) {
              tileElement = makeTileImage(
                tileKey,
                buildTileUrl(layerPass.template, wrappedTileX, tileY, detailZoom)
              );
              tileCache.set(tileKey, tileElement);
            }
            tileElement.style.width = tileDisplaySize.toFixed(2) + 'px';
            tileElement.style.height = tileDisplaySize.toFixed(2) + 'px';
            tileElement.style.left = tileLeft.toFixed(1) + 'px';
            tileElement.style.top = tileTop.toFixed(1) + 'px';
            if (layerPass.kind === 'overlay') {
              tileElement.classList.add('is-overlay-tile');
            }
          });
        }
      }

      tileCache.forEach(function (tileElement, tileKey) {
        if (!activeKeys.has(tileKey)) {
          tileElement.remove();
          tileCache.delete(tileKey);
        }
      });

      attributionElement.textContent = layerDefinition.attribution;
      viewInfoElement.textContent =
        '视野中心 ' +
        centerGcj.longitude.toFixed(2) +
        '°E, ' +
        centerGcj.latitude.toFixed(2) +
        '°N · Z' +
        zoom.toFixed(1);
      updateMarkerPosition();
    }

    function updateMarkerPosition() {
      const view = getViewOrigin();
      const gcjPoint = wgs84ToGcj02(markerPosition.longitude, markerPosition.latitude);
      const markerWorldX = longitudeToWorldX(gcjPoint.longitude, zoom);
      const markerWorldY = latitudeToWorldY(gcjPoint.latitude, zoom);
      const left = markerWorldX - view.startWorldX;
      const top = markerWorldY - view.startWorldY;
      markerElement.style.left = left.toFixed(1) + 'px';
      markerElement.style.top = top.toFixed(1) + 'px';
      markerElement.classList.toggle('is-label-left', left > view.width - 130);
      markerLabel.textContent =
        markerPosition.latitude.toFixed(2) + '°N, ' + markerPosition.longitude.toFixed(3) + '°E';
    }

    function notifyPick(latitude, longitude) {
      markerPosition = { latitude: latitude, longitude: longitude };
      updateMarkerPosition();
      if (typeof settings.onPick === 'function') {
        settings.onPick(latitude, longitude);
      }
    }

    function handlePointerDown(event) {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }
      const view = getViewOrigin();
      pointerStart = {
        clientX: event.clientX,
        clientY: event.clientY,
        startWorldX: view.startWorldX,
        startWorldY: view.startWorldY
      };
      hasDragged = false;
    }

    function handlePointerMove(event) {
      if (!pointerStart) {
        return;
      }
      const deltaX = event.clientX - pointerStart.clientX;
      const deltaY = event.clientY - pointerStart.clientY;
      if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) {
        hasDragged = true;
      }
      if (!hasDragged) {
        return;
      }
      const viewSize = getViewSize();
      const nextStartWorldX = pointerStart.startWorldX - deltaX;
      const nextStartWorldY = pointerStart.startWorldY - deltaY;
      centerGcj = {
        longitude: worldXToLongitude(nextStartWorldX + viewSize.width / 2, zoom),
        latitude: worldYToLatitude(nextStartWorldY + viewSize.height / 2, zoom)
      };
      renderTiles();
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
      const rect = rootElement.getBoundingClientRect();
      const view = getViewOrigin();
      const worldX = view.startWorldX + (event.clientX - rect.left);
      const worldY = view.startWorldY + (event.clientY - rect.top);
      const gcjLongitude = worldXToLongitude(worldX, zoom);
      const gcjLatitude = worldYToLatitude(worldY, zoom);
      const wgsPoint = gcj02ToWgs84(gcjLongitude, gcjLatitude);
      notifyPick(wgsPoint.latitude, wgsPoint.longitude);
    }

    function handleWheel(event) {
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1 : -1);
    }

    rootElement.addEventListener('pointerdown', handlePointerDown);
    rootElement.addEventListener('pointermove', handlePointerMove);
    rootElement.addEventListener('pointerup', handlePointerUp);
    rootElement.addEventListener('pointercancel', function () { pointerStart = null; });
    rootElement.addEventListener('wheel', handleWheel, { passive: false });

    let resizeObserver = null;
    let lastObservedWidth = getViewSize().width;
    let lastObservedHeight = getViewSize().height;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(function () {
        const currentSize = getViewSize();
        if (
          Math.abs(currentSize.width - lastObservedWidth) > 1 ||
          Math.abs(currentSize.height - lastObservedHeight) > 1
        ) {
          lastObservedWidth = currentSize.width;
          lastObservedHeight = currentSize.height;
          renderTiles();
        }
      });
      resizeObserver.observe(rootElement);
    }

    function setLayer(nextLayerId) {
      if (!LAYER_DEFINITIONS[nextLayerId]) {
        return false;
      }
      layerId = nextLayerId;
      tileCache.forEach(function (tileElement) { tileElement.remove(); });
      tileCache.clear();
      loadSuccessCount = 0;
      loadFailureCount = 0;
      hasReportedLoadError = false;
      renderTiles();
      return true;
    }

    function setMarker(latitude, longitude) {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return false;
      }
      markerPosition = { latitude: latitude, longitude: longitude };
      updateMarkerPosition();
      return true;
    }

    function focus(latitude, longitude, targetZoom) {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return false;
      }
      markerPosition = { latitude: latitude, longitude: longitude };
      const gcjPoint = wgs84ToGcj02(longitude, latitude);
      centerGcj = { longitude: gcjPoint.longitude, latitude: gcjPoint.latitude };
      if (Number.isFinite(targetZoom)) {
        zoom = clampNumber(Number(targetZoom), MIN_ZOOM, MAX_ZOOM);
      }
      renderTiles();
      return true;
    }

    function zoomBy(deltaLevels) {
      const step = Math.abs(deltaLevels) >= 1 ? deltaLevels * 0.8 : deltaLevels;
      const nextZoom = clampNumber(zoom + step, MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(nextZoom - zoom) < 0.01) {
        return false;
      }
      zoom = nextZoom;
      tileCache.forEach(function (tileElement) { tileElement.remove(); });
      tileCache.clear();
      renderTiles();
      return true;
    }

    function resize() {
      renderTiles();
    }

    function getZoom() {
      return zoom;
    }

    function destroy() {
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      rootElement.removeEventListener('pointerdown', handlePointerDown);
      rootElement.removeEventListener('pointermove', handlePointerMove);
      rootElement.removeEventListener('pointerup', handlePointerUp);
      rootElement.removeEventListener('wheel', handleWheel);
      containerElement.innerHTML = '';
    }

    renderTiles();

    return {
      rootElement: rootElement,
      getLayer: function () { return layerId; },
      setLayer: setLayer,
      setMarker: setMarker,
      focus: focus,
      zoomBy: zoomBy,
      getZoom: getZoom,
      resize: resize,
      destroy: destroy
    };
  }

  return {
    LAYER_DEFINITIONS: LAYER_DEFINITIONS,
    render: render,
    longitudeToWorldX: longitudeToWorldX,
    latitudeToWorldY: latitudeToWorldY,
    worldXToLongitude: worldXToLongitude,
    worldYToLatitude: worldYToLatitude,
    buildTileUrl: buildTileUrl
  };
});
