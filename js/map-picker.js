/*
 * 多源合规地图选址组件
 * ----------------------------------------------------------------------------
 * 支持地图源：
 *   - amapVector（默认）：高德官方免 Key 矢量瓦片，中国省级轮廓浅色底图
 *   - amapSatellite：高德官方免 Key 卫星影像瓦片（含注记叠加）
 *   - chinaVector：中国区域简明矢量坐标底板（经纬网 + 预置场址点，纯离线兜底）
 *   - tencent：腾讯地图 GL JS（WorkBuddy 代理免 Key，或自有 Key）
 *   - tianditu：天地图 JavaScript API 4.0（自有 Key）
 *   - amap：高德地图 JS API 2.0（自有 Key）
 *
 * 合规约束：
 *   - 仅使用国内具备测绘资质的地图服务，不接入境外底图，不自绘国界；
 *   - 前端不写入任何有效 Key，非代理场景只接受用户自行填写的 Key；
 *   - 高德 / 腾讯为 GCJ-02，对外统一转换为 WGS84；天地图与矢量底板按 WGS84 / CGCS2000 处理。
 */
(function (root, factory) {
  root.MapPicker = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const EARTH_AXIS_A = 6378245.0;
  const EARTH_ECCENTRICITY_SQUARED = 0.00669342162296594323;
  const DEFAULT_SOURCE_ID = window.PVYIELD_MAP_SOURCE_DEFAULT || 'amapVector';
  const DEFAULT_LATITUDE = Number.isFinite(window.PVYIELD_DEFAULT_LATITUDE) ? window.PVYIELD_DEFAULT_LATITUDE : 37.7;
  const DEFAULT_LONGITUDE = Number.isFinite(window.PVYIELD_DEFAULT_LONGITUDE) ? window.PVYIELD_DEFAULT_LONGITUDE : 118.8;
  const SDK_LOAD_TIMEOUT_MS = 9000;

  const MAP_SOURCE_DEFINITIONS = {
    amapVector: {
      id: 'amapVector',
      name: '高德矢量底图',
      requiresKey: false,
      coordinateSystem: 'GCJ-02',
      note: '免 Key · 中国省级轮廓矢量底图，点击选点自动转 WGS84'
    },
    amapSatellite: {
      id: 'amapSatellite',
      name: '高德卫星影像',
      requiresKey: false,
      coordinateSystem: 'GCJ-02',
      note: '免 Key · 高德卫星影像 + 地名注记'
    },
    chinaVector: {
      id: 'chinaVector',
      name: '中国简明矢量底板',
      requiresKey: false,
      coordinateSystem: 'WGS84',
      note: '离线可用 · 经纬网与场址点，不含国界'
    },
    tencent: {
      id: 'tencent',
      name: '腾讯地图',
      requiresKey: false,
      coordinateSystem: 'GCJ-02',
      note: '矢量底图 · WorkBuddy 代理免 Key，独立部署需自有 Key'
    },
    tianditu: {
      id: 'tianditu',
      name: '天地图',
      requiresKey: true,
      coordinateSystem: 'CGCS2000',
      note: '矢量底图 · 需天地图开放平台自有 Key'
    },
    amap: {
      id: 'amap',
      name: '高德地图 JS API',
      requiresKey: true,
      coordinateSystem: 'GCJ-02',
      note: '完整 SDK · 需高德开放平台自有 Key'
    }
  };

  let currentSourceId = DEFAULT_SOURCE_ID;
  let mapInstance = null;
  let markerLayer = null;
  let vectorController = null;
  let tileController = null;
  let containerElement = null;
  let fallbackElement = null;
  let statusCallback = null;
  let pickCallback = null;
  let sourceChangeCallback = null;
  let presetSites = [];
  let lastMarkerPosition = null;
  let sdkPromises = {};
  let initializationToken = 0;

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function outOfChina(longitude, latitude) {
    return (
      longitude < 72.004 ||
      longitude > 137.8347 ||
      latitude < 0.8293 ||
      latitude > 55.8271
    );
  }

  function transformLatitude(x, y) {
    let result =
      -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    result += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    result += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
    result += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
    return result;
  }

  function transformLongitude(x, y) {
    let result =
      300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    result += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    result += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
    result += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
    return result;
  }

  function wgs84ToGcj02(longitude, latitude) {
    if (outOfChina(longitude, latitude)) {
      return { longitude: longitude, latitude: latitude };
    }
    let deltaLatitude = transformLatitude(longitude - 105.0, latitude - 35.0);
    let deltaLongitude = transformLongitude(longitude - 105.0, latitude - 35.0);
    const radianLatitude = (latitude / 180.0) * Math.PI;
    let magic = Math.sin(radianLatitude);
    magic = 1 - EARTH_ECCENTRICITY_SQUARED * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    deltaLatitude =
      (deltaLatitude * 180.0) /
      (((EARTH_AXIS_A * (1 - EARTH_ECCENTRICITY_SQUARED)) / (magic * sqrtMagic)) * Math.PI);
    deltaLongitude =
      (deltaLongitude * 180.0) /
      ((EARTH_AXIS_A / sqrtMagic) * Math.cos(radianLatitude) * Math.PI);
    return {
      longitude: longitude + deltaLongitude,
      latitude: latitude + deltaLatitude
    };
  }

  function gcj02ToWgs84(longitude, latitude) {
    if (outOfChina(longitude, latitude)) {
      return { longitude: longitude, latitude: latitude };
    }
    let estimatedLongitude = longitude;
    let estimatedLatitude = latitude;
    for (let iteration = 0; iteration < 4; iteration += 1) {
      const converted = wgs84ToGcj02(estimatedLongitude, estimatedLatitude);
      estimatedLongitude += longitude - converted.longitude;
      estimatedLatitude += latitude - converted.latitude;
    }
    return { longitude: estimatedLongitude, latitude: estimatedLatitude };
  }

  function isPlaceholderKey(keyValue) {
    if (!keyValue) {
      return true;
    }
    return String(keyValue).indexOf('Please apply for your own key') === 0;
  }

  function getConfiguredKey(sourceId) {
    const keyMap = window.PVYIELD_MAP_KEYS || {};
    const candidate = keyMap[sourceId] || '';
    return isPlaceholderKey(candidate) ? '' : String(candidate).trim();
  }

  function setConfiguredKey(sourceId, keyValue) {
    if (!window.PVYIELD_MAP_KEYS) {
      window.PVYIELD_MAP_KEYS = {};
    }
    window.PVYIELD_MAP_KEYS[sourceId] = isPlaceholderKey(keyValue) ? '' : String(keyValue || '').trim();
    if (sourceId === 'tencent') {
      window.PVYIELD_TMAP_KEY = window.PVYIELD_MAP_KEYS.tencent;
    }
  }

  function isTencentProxyReady() {
    const securityConfig = window._TMapSecurityConfig || {};
    const serviceHost = String(securityConfig.serviceHost || '');
    try {
      const parsedServiceHost = new URL(serviceHost);
      return (
        parsedServiceHost.hostname === '127.0.0.1' &&
        /^[0-9]+$/.test(parsedServiceHost.port) &&
        parsedServiceHost.pathname.indexOf('/_TMapService/_wbt/') === 0
      );
    } catch (error) {
      return false;
    }
  }

  function buildMarkerSvgDataUri() {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="44" viewBox="0 0 34 44">' +
      '<defs><filter id="s" x="-30%" y="-20%" width="160%" height="160%">' +
      '<feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#0f3d56" flood-opacity="0.28"/></filter></defs>' +
      '<path filter="url(#s)" d="M17 1.5C8.4 1.5 1.5 8.3 1.5 16.8c0 10.9 13.2 23.6 14.8 25.1.4.4 1 .4 1.4 0 1.6-1.5 14.8-14.2 14.8-25.1C32.5 8.3 25.6 1.5 17 1.5z" fill="#0f3d56"/>' +
      '<circle cx="17" cy="16.6" r="8.4" fill="#fbbf24"/>' +
      '<circle cx="17" cy="16.6" r="4.2" fill="#fff7e8"/>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function setStatus(statusType, message) {
    if (typeof statusCallback === 'function') {
      statusCallback(statusType, message);
    }
  }

  function notifySourceChange() {
    if (typeof sourceChangeCallback === 'function') {
      sourceChangeCallback(currentSourceId);
    }
  }

  function showFallback(message) {
    if (fallbackElement) {
      fallbackElement.hidden = false;
      const detailElement = fallbackElement.querySelector('[data-map-fallback-detail]');
      if (detailElement && message) {
        detailElement.textContent = message;
      }
    }
    if (containerElement) {
      containerElement.classList.add('is-map-unavailable');
    }
  }

  function hideFallback() {
    if (fallbackElement) {
      fallbackElement.hidden = true;
    }
    if (containerElement) {
      containerElement.classList.remove('is-map-unavailable');
    }
  }

  function notifyPick(latitude, longitude) {
    if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
      return;
    }
    lastMarkerPosition = { latitude: latitude, longitude: longitude };
    if (typeof pickCallback === 'function') {
      pickCallback(latitude, longitude);
    }
  }

  function loadSdkOnce(cacheKey, scriptUrl, waitCondition, setupBeforeLoad) {
    if (sdkPromises[cacheKey]) {
      return sdkPromises[cacheKey];
    }
    sdkPromises[cacheKey] = new Promise(function (resolve, reject) {
      if (typeof setupBeforeLoad === 'function') {
        setupBeforeLoad();
      }
      const scriptElement = document.createElement('script');
      scriptElement.src = scriptUrl;
      scriptElement.async = true;
      let settled = false;
      const timeoutId = setTimeout(function () {
        if (settled) {
          return;
        }
        settled = true;
        scriptElement.remove();
        delete sdkPromises[cacheKey];
        reject(new Error('地图 SDK 加载超时'));
      }, SDK_LOAD_TIMEOUT_MS);

      scriptElement.onload = function () {
        if (settled) {
          return;
        }
        if (waitCondition()) {
          settled = true;
          clearTimeout(timeoutId);
          resolve();
        } else {
          settled = true;
          clearTimeout(timeoutId);
          delete sdkPromises[cacheKey];
          reject(new Error('地图 SDK 未正确初始化'));
        }
      };
      scriptElement.onerror = function () {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutId);
        scriptElement.remove();
        delete sdkPromises[cacheKey];
        reject(new Error('地图 SDK 网络不可达'));
      };
      document.head.appendChild(scriptElement);
    });
    return sdkPromises[cacheKey];
  }

  function loadTencentSdk() {
    if (typeof window.TMap !== 'undefined' && window.TMap.Map) {
      return Promise.resolve();
    }
    const explicitKey = getConfiguredKey('tencent');
    const useProxy = !explicitKey && isTencentProxyReady();
    if (!useProxy && !explicitKey) {
      return Promise.reject(new Error('腾讯地图代理未连接，且未填写自有 Key'));
    }
    const scriptUrl = useProxy
      ? 'https://map.qq.com/api/gljs?v=1.exp'
      : 'https://map.qq.com/api/gljs?v=1.exp&key=' + encodeURIComponent(explicitKey);
    return loadSdkOnce(
      useProxy ? 'tencent-proxy' : 'tencent-key',
      scriptUrl,
      function () {
        return typeof window.TMap !== 'undefined' && Boolean(window.TMap.Map);
      },
      function () {
        if (!useProxy) {
          delete window._TMapSecurityConfig;
        }
      }
    );
  }

  function loadTiandituSdk() {
    if (typeof window.T !== 'undefined' && window.T.Map) {
      return Promise.resolve();
    }
    const explicitKey = getConfiguredKey('tianditu');
    if (!explicitKey) {
      return Promise.reject(new Error('请填写天地图自有 Key'));
    }
    const scriptUrl = 'https://api.tianditu.gov.cn/api?v=4.0&tk=' + encodeURIComponent(explicitKey);
    return loadSdkOnce('tianditu-' + explicitKey, scriptUrl, function () {
      return typeof window.T !== 'undefined' && Boolean(window.T.Map);
    });
  }

  function loadAmapSdk() {
    if (typeof window.AMap !== 'undefined' && window.AMap.Map) {
      return Promise.resolve();
    }
    const explicitKey = getConfiguredKey('amap');
    if (!explicitKey) {
      return Promise.reject(new Error('请填写高德地图自有 Key'));
    }
    const scriptUrl = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(explicitKey);
    return loadSdkOnce(
      'amap-' + explicitKey,
      scriptUrl,
      function () {
        return typeof window.AMap !== 'undefined' && Boolean(window.AMap.Map);
      },
      function () {
        const securityCode = window.PVYIELD_AMAP_SECURITY_CODE || '';
        if (!isPlaceholderKey(securityCode)) {
          window._AMapSecurityConfig = { securityJsCode: securityCode };
        }
      }
    );
  }

  function resetActiveMap() {
    if (tileController && typeof tileController.destroy === 'function') {
      tileController.destroy();
    }
    vectorController = null;
    tileController = null;
    mapInstance = null;
    markerLayer = null;
    if (containerElement) {
      containerElement.innerHTML = '';
    }
  }

  function initTileMap(latitude, longitude, sourceId, zoom) {
    if (!window.TileMap) {
      throw new Error('高德瓦片引擎未加载');
    }
    tileController = window.TileMap.render({
      containerId: containerElement.id,
      layerId: sourceId,
      latitude: latitude,
      longitude: longitude,
      zoom: zoom || 4,
      converters: {
        wgs84ToGcj02: wgs84ToGcj02,
        gcj02ToWgs84: gcj02ToWgs84
      },
      onPick: notifyPick,
      onStatus: setStatus,
      onLoadError: function (reason) {
        if (currentSourceId !== sourceId) {
          return;
        }
        currentSourceId = DEFAULT_SOURCE_ID;
        initVectorBoard(latitude, longitude, 1);
        notifySourceChange();
        setStatus('vector-fallback', reason + '，已切换中国简明矢量底板');
      }
    });
    if (!tileController) {
      throw new Error('高德瓦片容器不存在');
    }
    hideFallback();
    if (typeof statusCallback !== 'function') {
      setStatus('ready', MAP_SOURCE_DEFINITIONS[sourceId].name + '已就绪');
    }
    return true;
  }

  function initVectorBoard(latitude, longitude, vectorZoom) {
    if (tileController && typeof tileController.destroy === 'function') {
      tileController.destroy();
    }
    tileController = null;
    vectorController = window.ChinaVectorMap.render({
      containerId: containerElement ? containerElement.id : 'siteMap',
      latitude: latitude,
      longitude: longitude,
      presetSites: presetSites,
      onPick: notifyPick
    });
    if (!vectorController) {
      throw new Error('矢量底板容器不存在');
    }
    if (isFiniteNumber(vectorZoom) && vectorZoom > 1) {
      vectorController.focus(latitude, longitude, Math.min(4, Math.max(1, vectorZoom)));
    }
    hideFallback();
    setStatus('vector-ready', '中国简明矢量底板 · 点击经纬网或预置场址拾取 WGS84 坐标');
    return true;
  }

  function initTencentMap(latitude, longitude, zoom) {
    const initialGcj = wgs84ToGcj02(longitude, latitude);
    const tencentMap = new window.TMap.Map(containerElement, {
      center: new window.TMap.LatLng(initialGcj.latitude, initialGcj.longitude),
      zoom: zoom || 5,
      minZoom: 3,
      maxZoom: 16,
      viewMode: '2D',
      pitch: 0,
      rotation: 0
    });
    const siteMarkerLayer = new window.TMap.MultiMarker({
      map: tencentMap,
      styles: {
        'site-pin': new window.TMap.MarkerStyle({
          width: 34,
          height: 44,
          anchor: { x: 17, y: 42 },
          src: buildMarkerSvgDataUri()
        })
      },
      geometries: [
        {
          id: 'selected-site',
          styleId: 'site-pin',
          position: new window.TMap.LatLng(initialGcj.latitude, initialGcj.longitude)
        }
      ]
    });
    tencentMap.on('click', function (event) {
      const clickedLatLng = event && event.latLng;
      if (!clickedLatLng || typeof clickedLatLng.getLat !== 'function') {
        return;
      }
      const clickedLat = clickedLatLng.getLat();
      const clickedLng = clickedLatLng.getLng();
      if (!isFiniteNumber(clickedLat) || !isFiniteNumber(clickedLng)) {
        return;
      }
      const wgsPoint = gcj02ToWgs84(clickedLng, clickedLat);
      siteMarkerLayer.setGeometries([
        {
          id: 'selected-site',
          styleId: 'site-pin',
          position: new window.TMap.LatLng(clickedLat, clickedLng)
        }
      ]);
      notifyPick(wgsPoint.latitude, wgsPoint.longitude);
    });
    mapInstance = tencentMap;
    markerLayer = siteMarkerLayer;
    hideFallback();
    setStatus('ready', '腾讯地图已就绪 · GCJ-02 → WGS84 自动转换');
    return true;
  }

  function initTiandituMap(latitude, longitude, zoom) {
    const tiandituMap = new window.T.Map(containerElement.id);
    const initialZoom = zoom || 5;
    tiandituMap.centerAndZoom(new window.T.LngLat(longitude, latitude), initialZoom);
    const marker = new window.T.Marker(new window.T.LngLat(longitude, latitude));
    tiandituMap.addOverLay(marker);
    tiandituMap.addEventListener('click', function (event) {
      const clicked = event && event.lnglat;
      if (!clicked || !isFiniteNumber(clicked.lng) || !isFiniteNumber(clicked.lat)) {
        return;
      }
      marker.setLngLat(new window.T.LngLat(clicked.lng, clicked.lat));
      notifyPick(clicked.lat, clicked.lng);
    });
    mapInstance = tiandituMap;
    markerLayer = marker;
    hideFallback();
    setStatus('ready', '天地图已就绪 · CGCS2000 / WGS84');
    return true;
  }

  function initAmap(latitude, longitude, zoom) {
    const initialGcj = wgs84ToGcj02(longitude, latitude);
    const amapInstance = new window.AMap.Map(containerElement, {
      zoom: zoom || 5,
      center: [initialGcj.longitude, initialGcj.latitude],
      viewMode: '2D'
    });
    const marker = new window.AMap.Marker({
      position: [initialGcj.longitude, initialGcj.latitude]
    });
    amapInstance.add(marker);
    amapInstance.on('click', function (event) {
      const clicked = event && event.lnglat;
      if (!clicked || typeof clicked.getLng !== 'function') {
        return;
      }
      const clickedLng = clicked.getLng();
      const clickedLat = clicked.getLat();
      const wgsPoint = gcj02ToWgs84(clickedLng, clickedLat);
      marker.setPosition([clickedLng, clickedLat]);
      notifyPick(wgsPoint.latitude, wgsPoint.longitude);
    });
    mapInstance = amapInstance;
    markerLayer = marker;
    hideFallback();
    setStatus('ready', '高德地图已就绪 · GCJ-02 → WGS84 自动转换');
    return true;
  }

  function init(options) {
    const settings = options || {};
    containerElement = document.getElementById(settings.containerId || 'siteMap');
    fallbackElement = document.getElementById(settings.fallbackId || 'mapFallback');
    statusCallback = settings.onStatus || null;
    pickCallback = settings.onPick || null;
    sourceChangeCallback = settings.onSourceChange || null;
    presetSites = Array.isArray(settings.presetSites) ? settings.presetSites : [];

    const initialLatitude = isFiniteNumber(settings.latitude) ? settings.latitude : DEFAULT_LATITUDE;
    const initialLongitude = isFiniteNumber(settings.longitude) ? settings.longitude : DEFAULT_LONGITUDE;
    const requestedSource = MAP_SOURCE_DEFINITIONS[settings.sourceId]
      ? settings.sourceId
      : DEFAULT_SOURCE_ID;

    return setSource(requestedSource, {
      latitude: initialLatitude,
      longitude: initialLongitude,
      zoom: settings.zoom,
      allowFallback: true
    });
  }

  function setSource(sourceId, options) {
    const settings = options || {};
    const targetSource = MAP_SOURCE_DEFINITIONS[sourceId] ? sourceId : DEFAULT_SOURCE_ID;
    const token = ++initializationToken;
    const latitude = isFiniteNumber(settings.latitude)
      ? settings.latitude
      : lastMarkerPosition
        ? lastMarkerPosition.latitude
        : DEFAULT_LATITUDE;
    const longitude = isFiniteNumber(settings.longitude)
      ? settings.longitude
      : lastMarkerPosition
        ? lastMarkerPosition.longitude
        : DEFAULT_LONGITUDE;
    const zoom = settings.zoom || 5;
    const vectorZoom = isFiniteNumber(settings.vectorZoom) ? settings.vectorZoom : 1;
    const allowFallback = settings.allowFallback !== false;

    if (!containerElement) {
      return Promise.resolve(false);
    }
    resetActiveMap();
    currentSourceId = targetSource;

    if (targetSource === 'chinaVector') {
      try {
        initVectorBoard(latitude, longitude, vectorZoom);
        notifySourceChange();
        return Promise.resolve(true);
      } catch (error) {
        showFallback('矢量底板渲染失败：' + (error && error.message ? error.message : '未知错误'));
        setStatus('fallback', '地图未连接');
        return Promise.resolve(false);
      }
    }

    if (targetSource === 'amapVector' || targetSource === 'amapSatellite') {
      setStatus('loading', '正在加载' + MAP_SOURCE_DEFINITIONS[targetSource].name + '…');
      try {
        initTileMap(latitude, longitude, targetSource, zoom);
        notifySourceChange();
        return Promise.resolve(true);
      } catch (error) {
        currentSourceId = DEFAULT_SOURCE_ID;
        initVectorBoard(latitude, longitude, vectorZoom);
        notifySourceChange();
        setStatus(
          'vector-fallback',
          MAP_SOURCE_DEFINITIONS[targetSource].name + '初始化失败，已切换中国简明矢量底板'
        );
        return Promise.resolve(true);
      }
    }

    let sdkLoader = null;
    let mapInitializer = null;
    if (targetSource === 'tencent') {
      sdkLoader = loadTencentSdk;
      mapInitializer = initTencentMap;
    } else if (targetSource === 'tianditu') {
      sdkLoader = loadTiandituSdk;
      mapInitializer = initTiandituMap;
    } else if (targetSource === 'amap') {
      sdkLoader = loadAmapSdk;
      mapInitializer = initAmap;
    }

    setStatus('loading', '正在加载' + MAP_SOURCE_DEFINITIONS[targetSource].name + '…');

    return sdkLoader()
      .then(function () {
        if (token !== initializationToken) {
          return false;
        }
        mapInitializer(latitude, longitude, zoom);
        notifySourceChange();
        return true;
      })
      .catch(function (error) {
        if (token !== initializationToken) {
          return false;
        }
        const reason = error && error.message ? error.message : '未知错误';
        if (allowFallback) {
          currentSourceId = DEFAULT_SOURCE_ID;
          initVectorBoard(latitude, longitude, vectorZoom);
          notifySourceChange();
          setStatus(
            'vector-fallback',
            MAP_SOURCE_DEFINITIONS[targetSource].name + '不可用（' + reason + '），已切换中国简明矢量底板'
          );
          return true;
        }
        showFallback(MAP_SOURCE_DEFINITIONS[targetSource].name + '加载失败：' + reason);
        setStatus('fallback', '地图未连接');
        return false;
      });
  }

  function setMarker(latitude, longitude) {
    if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
      return false;
    }
    lastMarkerPosition = { latitude: latitude, longitude: longitude };
    if (tileController) {
      return tileController.setMarker(latitude, longitude);
    }
    if (vectorController) {
      return vectorController.setMarker(latitude, longitude);
    }
    if (!mapInstance) {
      return false;
    }
    if (currentSourceId === 'tencent') {
      const gcjPoint = wgs84ToGcj02(longitude, latitude);
      markerLayer.setGeometries([
        {
          id: 'selected-site',
          styleId: 'site-pin',
          position: new window.TMap.LatLng(gcjPoint.latitude, gcjPoint.longitude)
        }
      ]);
    } else if (currentSourceId === 'tianditu') {
      markerLayer.setLngLat(new window.T.LngLat(longitude, latitude));
    } else if (currentSourceId === 'amap') {
      const gcjPoint = wgs84ToGcj02(longitude, latitude);
      markerLayer.setPosition([gcjPoint.longitude, gcjPoint.latitude]);
    }
    return true;
  }

  function focus(latitude, longitude, zoom) {
    if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
      return false;
    }
    lastMarkerPosition = { latitude: latitude, longitude: longitude };
    if (tileController) {
      return tileController.focus(latitude, longitude, zoom || 7);
    }
    if (vectorController) {
      return vectorController.focus(latitude, longitude, zoom || 1);
    }
    if (!mapInstance) {
      return false;
    }
    if (currentSourceId === 'tencent') {
      const gcjPoint = wgs84ToGcj02(longitude, latitude);
      if (typeof mapInstance.setCenter === 'function') {
        mapInstance.setCenter(new window.TMap.LatLng(gcjPoint.latitude, gcjPoint.longitude));
      }
      if (typeof mapInstance.setZoom === 'function') {
        mapInstance.setZoom(zoom || 7);
      }
      setMarker(latitude, longitude);
    } else if (currentSourceId === 'tianditu') {
      mapInstance.centerAndZoom(new window.T.LngLat(longitude, latitude), zoom || 7);
      setMarker(latitude, longitude);
    } else if (currentSourceId === 'amap') {
      const gcjPoint = wgs84ToGcj02(longitude, latitude);
      mapInstance.setZoomAndCenter(zoom || 7, [gcjPoint.longitude, gcjPoint.latitude]);
      setMarker(latitude, longitude);
    }
    return true;
  }

  function zoomBy(factor) {
    if (tileController) {
      return tileController.zoomBy(factor > 1 ? 1 : -1);
    }
    if (vectorController) {
      vectorController.zoomBy(factor);
      return true;
    }
    if (!mapInstance) {
      return false;
    }
    if (currentSourceId === 'tencent' && typeof mapInstance.getZoom === 'function') {
      mapInstance.setZoom(mapInstance.getZoom() + (factor > 1 ? 1 : -1));
      return true;
    }
    if (currentSourceId === 'tianditu' && typeof mapInstance.getZoom === 'function') {
      mapInstance.setZoom(mapInstance.getZoom() + (factor > 1 ? 1 : -1));
      return true;
    }
    if (currentSourceId === 'amap' && typeof mapInstance.getZoom === 'function') {
      mapInstance.setZoom(mapInstance.getZoom() + (factor > 1 ? 1 : -1));
      return true;
    }
    return false;
  }

  function resize() {
    if (tileController) {
      tileController.resize();
      return;
    }
    if (!mapInstance) {
      return;
    }
    try {
      if (typeof mapInstance.resize === 'function') {
        mapInstance.resize();
      }
    } catch (error) {
      // 忽略地图容器隐藏时的尺寸刷新异常
    }
  }

  function getZoom() {
    if (tileController && typeof tileController.getZoom === 'function') {
      return tileController.getZoom();
    }
    if (mapInstance && typeof mapInstance.getZoom === 'function') {
      return mapInstance.getZoom();
    }
    return null;
  }

  function recenter(latitude, longitude) {
    const currentZoom = getZoom();
    return focus(latitude, longitude, currentZoom || 7);
  }

  function isReady() {
    return Boolean(tileController || vectorController || mapInstance);
  }

  function getSource() {
    return currentSourceId;
  }

  return {
    MAP_SOURCE_DEFINITIONS: MAP_SOURCE_DEFINITIONS,
    init: init,
    setSource: setSource,
    setConfiguredKey: setConfiguredKey,
    getConfiguredKey: getConfiguredKey,
    isPlaceholderKey: isPlaceholderKey,
    setMarker: setMarker,
    focus: focus,
    recenter: recenter,
    getZoom: getZoom,
    zoomBy: zoomBy,
    resize: resize,
    isReady: isReady,
    getSource: getSource,
    wgs84ToGcj02: wgs84ToGcj02,
    gcj02ToWgs84: gcj02ToWgs84
  };
});
