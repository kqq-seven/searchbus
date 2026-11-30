const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");
const { createApizeroArrivals, isNanjing } = require("./apizero");

loadEnv(path.join(__dirname, ".env"));
const port = Number(process.env.PORT || 4173);
const root = __dirname;
const amapKey = process.env.AMAP_WEB_SERVICE_KEY || "";
const apizeroKey = process.env.APIZERO_API_KEY?.trim() || "";
const apizeroArrivals = createApizeroArrivals(apizeroKey);
const feedConfig = readJson(path.join(root, "config", "city-feeds.json"), {});

const publicFiles = {
  "/index.html": "text/html; charset=utf-8",
  "/styles.css": "text/css; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/manifest.webmanifest": "application/manifest+json",
};

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const payload = await response.json();
    if (!response.ok) throw new Error(`上游服务返回 ${response.status}`);
    return payload;
  } finally { clearTimeout(timer); }
}

function requireAmap(response) {
  if (amapKey) return true;
  json(response, 503, { code: "AMAP_KEY_MISSING", message: "尚未配置高德 Web 服务 Key，无法查询真实城市和公交线路" });
  return false;
}

async function reverseLocation(requestUrl, response) {
  if (!requireAmap(response)) return;
  const lat = Number(requestUrl.searchParams.get("lat"));
  const lng = Number(requestUrl.searchParams.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json(response, 400, { code: "INVALID_COORDINATES", message: "定位坐标无效" });
  const url = new URL("https://restapi.amap.com/v3/geocode/regeo");
  url.search = new URLSearchParams({ key: amapKey, location: `${lng},${lat}`, extensions: "base", radius: "1000" });
  const data = await fetchJson(url);
  if (data.status !== "1" || !data.regeocode) throw new Error(data.info || "城市识别失败");
  const component = data.regeocode.addressComponent || {};
  const city = Array.isArray(component.city) || !component.city ? component.province : component.city;
  json(response, 200, {
    city, cityCode: component.adcode || component.citycode || city,
    district: component.district || "", address: data.regeocode.formatted_address || city,
  });
}

async function searchRoutes(requestUrl, response) {
  if (!requireAmap(response)) return;
  const city = requestUrl.searchParams.get("city")?.trim();
  const keyword = requestUrl.searchParams.get("keyword")?.trim();
  if (!city || !keyword) return json(response, 400, { code: "MISSING_QUERY", message: "城市和线路名称不能为空" });
  const url = new URL("https://restapi.amap.com/v3/bus/linename");
  url.search = new URLSearchParams({ key: amapKey, city, keywords: keyword, extensions: "all", offset: "30", page: "1" });
  const data = await fetchJson(url);
  if (data.status !== "1") throw new Error(data.info || "公交线路查询失败");
  json(response, 200, { source: "amap", city, routes: (data.buslines || []).map(normalizeAmapRoute) });
}

function normalizeAmapRoute(route) {
  const stops = (route.busstops || []).map((stop) => {
    const [lng, lat] = String(stop.location || "").split(",").map(Number);
    return { id: stop.id || stop.name, name: stop.name, ...gcj02ToWgs84(lng, lat) };
  });
  const pathPoints = String(route.polyline || "").split(";").map((pair) => {
    const [lng, lat] = pair.split(",").map(Number);
    return gcj02ToWgs84(lng, lat);
  }).filter((point) => Number.isFinite(point.lng) && Number.isFinite(point.lat));
  return {
    id: route.id, name: route.name,
    direction: route.name?.includes("下行") ? "下行" : "上行",
    startStop: route.start_stop || stops[0]?.name || "起点站",
    endStop: route.end_stop || stops.at(-1)?.name || "终点站",
    schedule: [route.start_time, route.end_time].filter(Boolean).join(" - "),
    distanceMeters: Number(route.distance) || null, stops, path: pathPoints,
  };
}

function findFeed(city, cityName, urlField) {
  const keys = new Set([city, cityName].filter(Boolean));
  if (/^\d{6}$/.test(city)) {
    keys.add(`${city.slice(0, 4)}00`);
    if (/^(11|12|31|50)/.test(city)) keys.add(`${city.slice(0, 2)}0000`);
  }
  for (const key of keys) {
    if (Object.hasOwn(feedConfig, key) && feedConfig[key]?.[urlField]) return feedConfig[key];
  }
  return Object.values(feedConfig).find((item) => item?.[urlField] && item.aliases?.some((alias) => keys.has(alias)));
}

async function readFeed(feed, urlField, params, field) {
  const template = feed[urlField];
  const url = new URL(template.replace(
    /\{(city|cityName|routeId|routeName|endStop|stopId|stopName|stopSequence)\}/g,
    (_, key) => encodeURIComponent(params.get(key) || ""),
  ));
  if (url.origin !== new URL(template).origin) throw new Error("实时数据源地址配置无效");
  const payload = await fetchJson(url, { headers: { Accept: "application/json", ...(feed.headers || {}) } });
  const entries = Array.isArray(payload) ? payload : payload?.[field];
  if (!Array.isArray(entries)) throw new Error("实时数据源格式不符合接口约定");
  return entries;
}

async function getVehicles(requestUrl, response) {
  const params = requestUrl.searchParams;
  const city = params.get("city") || "";
  const feed = findFeed(city, params.get("cityName"), "url");
  if (!feed?.url) return json(response, 503, { code: "REALTIME_FEED_NOT_CONFIGURED", message: `${city} 尚未配置授权实时公交数据源` });
  const sourceVehicles = await readFeed(feed, "url", params, "vehicles");
  const vehicles = [];
  for (const vehicle of sourceVehicles) {
    const lat = numberOrNull(vehicle?.lat ?? vehicle?.latitude);
    const lng = numberOrNull(vehicle?.lng ?? vehicle?.longitude);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const position = feed.coordinateSystem === "GCJ-02" ? gcj02ToWgs84(lng, lat) : { lat, lng };
    vehicles.push({
      ...position,
      id: String(vehicle.id ?? vehicle.vehicleId ?? "unknown"),
      label: vehicle.label ?? vehicle.plateNumber ?? vehicle.id,
      bearing: numberOrNull(vehicle.bearing),
      speed: numberOrNull(vehicle.speed),
      nextStop: typeof vehicle.nextStop === "string" ? vehicle.nextStop : null,
      nextStopId: vehicle.nextStopId ?? null,
      etaSeconds: numberOrNull(vehicle.etaSeconds),
      updatedAt: vehicle.updatedAt ?? null,
    });
  }
  json(response, 200, { provider: feed.name || "城市实时公交", vehicles });
}

async function getArrivals(requestUrl, response) {
  const params = requestUrl.searchParams;
  const city = params.get("city");
  const stopId = params.get("stopId");
  const stopName = params.get("stopName");
  if (!city || !params.get("routeId") || !stopId || !stopName) {
    return json(response, 400, { code: "MISSING_QUERY", message: "请提供城市、线路和上车站" });
  }

  const cityName = params.get("cityName");
  const arrivalFeed = findFeed(city, cityName, "arrivalUrl");
  const vehicleFeed = arrivalFeed ? null : findFeed(city, cityName, "url");
  const useApizero = !arrivalFeed && !vehicleFeed && isNanjing(city, cityName);
  if (!arrivalFeed && !vehicleFeed && !useApizero) {
    return json(response, 503, { code: "REALTIME_FEED_NOT_CONFIGURED", message: "本市尚未接入实时到站数据" });
  }

  let predictions;
  if (arrivalFeed) {
    predictions = await readFeed(arrivalFeed, "arrivalUrl", params, "arrivals");
  } else if (vehicleFeed) {
    const vehicles = await readFeed(vehicleFeed, "url", params, "vehicles");
    const uniqueName = params.get("stopNameIsUnique") === "true";
    predictions = vehicles.filter((vehicle) => {
      if (vehicle?.nextStopId != null) return String(vehicle.nextStopId) === stopId;
      return uniqueName && vehicle?.nextStop === stopName;
    });
  } else {
    try {
      const result = await apizeroArrivals({
        routeName: params.get("routeName"),
        endStop: params.get("endStop"),
        stopName,
      });
      predictions = result.predictions;
      if (!predictions.length) {
        const updatedAt = result.updatedAt?.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2+08:00");
        const ageMs = updatedAt ? Date.now() - Date.parse(updatedAt) : Infinity;
        const status = ageMs > 120_000
          ? "STALE_PREDICTION"
          : result.status;
        return json(response, 200, { etaSeconds: null, manualRefresh: true, status });
      }
    } catch (error) {
      const errors = {
        ARRIVAL_QUOTA_EXCEEDED: { status: 429, code: error.code, message: "今日免费查询次数已用完" },
        APIZERO_HTTP_QUOTA_EXCEEDED: { status: 429, code: error.code, message: "今日查询次数已用完，请申请平台 Key" },
        APIZERO_RATE_LIMITED: { status: 429, code: error.code, message: "查询太频繁，请稍等片刻再刷新" },
        APIZERO_PLATFORM_ERROR: { status: 502, code: error.code, message: "实时公交平台暂时出错，请稍后重试" },
      };
      const details = errors[error.code] || { status: 502, code: "APIZERO_UNAVAILABLE", message: "实时到站服务暂不可用" };
      return json(response, details.status, details);
    }
  }

  const now = Date.now();
  let nextEta = null;
  for (const prediction of predictions) {
    const etaSeconds = currentEta(prediction, now);
    if (etaSeconds !== null && (nextEta === null || etaSeconds < nextEta)) nextEta = etaSeconds;
  }
  json(response, 200, useApizero
    ? { etaSeconds: nextEta, manualRefresh: true, status: "OK" }
    : { etaSeconds: nextEta });
}

function currentEta(prediction, now) {
  const etaSeconds = numberOrNull(prediction?.etaSeconds);
  if (etaSeconds === null || etaSeconds < 0) return null;
  if (prediction.updatedAt == null) return etaSeconds;
  const numericTimestamp = numberOrNull(prediction.updatedAt);
  const timestamp = numericTimestamp === null
    ? Date.parse(prediction.updatedAt)
    : numericTimestamp < 1e12 ? numericTimestamp * 1000 : numericTimestamp;
  const ageSeconds = (now - timestamp) / 1000;
  if (!Number.isFinite(ageSeconds) || ageSeconds > 120) return null;
  const remaining = etaSeconds - Math.max(0, ageSeconds);
  if (remaining < -10) return null;
  return Math.max(0, Math.ceil(remaining));
}

function numberOrNull(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(lng, lat) {
  let result = -100 + 2 * lng + 3 * lat + 0.2 * lat * lat + 0.1 * lng * lat + 0.2 * Math.sqrt(Math.abs(lng));
  result += ((20 * Math.sin(6 * lng * Math.PI) + 20 * Math.sin(2 * lng * Math.PI)) * 2) / 3;
  result += ((20 * Math.sin(lat * Math.PI) + 40 * Math.sin((lat / 3) * Math.PI)) * 2) / 3;
  result += ((160 * Math.sin((lat / 12) * Math.PI) + 320 * Math.sin((lat * Math.PI) / 30)) * 2) / 3;
  return result;
}

function transformLng(lng, lat) {
  let result = 300 + lng + 2 * lat + 0.1 * lng * lng + 0.1 * lng * lat + 0.1 * Math.sqrt(Math.abs(lng));
  result += ((20 * Math.sin(6 * lng * Math.PI) + 20 * Math.sin(2 * lng * Math.PI)) * 2) / 3;
  result += ((20 * Math.sin(lng * Math.PI) + 40 * Math.sin((lng / 3) * Math.PI)) * 2) / 3;
  result += ((150 * Math.sin((lng / 12) * Math.PI) + 300 * Math.sin((lng / 30) * Math.PI)) * 2) / 3;
  return result;
}

function gcj02ToWgs84(lng, lat) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || outOfChina(lng, lat)) return { lng, lat };
  const axis = 6378245;
  const eccentricity = 0.006693421622965943;
  let dLat = transformLat(lng - 105, lat - 35);
  let dLng = transformLng(lng - 105, lat - 35);
  const radLat = (lat / 180) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - eccentricity * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / (((axis * (1 - eccentricity)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180) / ((axis / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lng: lng * 2 - (lng + dLng), lat: lat * 2 - (lat + dLat) };
}

function serveStatic(requestUrl, response) {
  const requested = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
  if (!Object.hasOwn(publicFiles, requested)) {
    response.writeHead(404); response.end("Not found"); return;
  }
  const file = path.join(root, requested.slice(1));
  response.writeHead(200, { "Content-Type": publicFiles[requested], "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(response);
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (request.method === "GET" && requestUrl.pathname === "/api/health") return json(response, 200, { ok: true, amapConfigured: Boolean(amapKey), apizeroKeyConfigured: Boolean(apizeroKey), feeds: Object.keys(feedConfig).length });
    if (request.method === "GET" && requestUrl.pathname === "/api/location/reverse") return await reverseLocation(requestUrl, response);
    if (request.method === "GET" && requestUrl.pathname === "/api/routes/search") return await searchRoutes(requestUrl, response);
    if (request.method === "GET" && requestUrl.pathname === "/api/arrivals") return await getArrivals(requestUrl, response);
    if (request.method === "GET" && requestUrl.pathname === "/api/vehicles") return await getVehicles(requestUrl, response);
    if (request.method === "GET") return serveStatic(requestUrl, response);
    json(response, 405, { code: "METHOD_NOT_ALLOWED", message: "请求方法不支持" });
  } catch (error) {
    console.error(error);
    json(response, 502, { code: "UPSTREAM_ERROR", message: error.name === "AbortError" ? "上游公交服务响应超时" : error.message || "服务暂时不可用" });
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`暖行公交已启动：http://localhost:${port}`);
  if (!amapKey) console.log("提示：请在 .env 中配置 AMAP_WEB_SERVICE_KEY 后使用真实城市和线路查询。");
});
