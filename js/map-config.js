/*
 * 地图源与 Key 配置
 * ----------------------------------------------------------------------------
 * 合规要求：仅可使用腾讯地图、天地图、高德地图、百度地图等国内具备资质的底图服务；
 * 代码中不得内置任何有效 Key，非代理场景统一使用显式占位符，由使用者自行申请替换。
 *
 * - amapVector（默认）：高德官方免 Key 矢量瓦片，中国省级轮廓浅色底图，点击选点。
 * - amapSatellite：高德官方免 Key 卫星影像瓦片（含地名注记叠加）。
 * - chinaVector：中国区域简明矢量坐标底板（经纬网 + 预置场址点，纯离线兜底，不绘国界）。
 * - tencent：腾讯地图 GL JS（WorkBuddy 代理免 Key，独立部署需自有 Key）。
 * - tianditu：天地图 JavaScript API 4.0（需自有 Key）。
 * - amap：高德地图 JS API 2.0（需自有 Key，完整 SDK 能力）。
 */
window.PVYIELD_MAP_SOURCE_DEFAULT = 'amapVector';

/* 默认场址坐标（WGS84）：山东 37.70°N, 118.80°E */
window.PVYIELD_DEFAULT_LATITUDE = 37.7;
window.PVYIELD_DEFAULT_LONGITUDE = 118.8;

window.PVYIELD_MAP_KEY_PLACEHOLDERS = {
  tencent: 'Please apply for your own key at the Tencent Location Service Open Platform and replace this placeholder',
  tianditu: 'Please apply for your own key at the Tianditu Open Platform and replace this placeholder',
  amap: 'Please apply for your own key at the AMap Open Platform and replace this placeholder'
};

window.PVYIELD_MAP_KEY_APPLY_URLS = {
  tencent: 'https://lbs.qq.com/',
  tianditu: 'https://lbs.tianditu.gov.cn/authorization/authorization.html',
  amap: 'https://lbs.amap.com/'
};

/* 独立部署时可在下方填入自有 Key；留空即使用占位符或在工作区界面中临时输入 */
window.PVYIELD_MAP_KEYS = {
  tencent: '',
  tianditu: '',
  amap: ''
};

/* 兼容旧版配置名 */
window.PVYIELD_TMAP_KEY = window.PVYIELD_MAP_KEYS.tencent;
