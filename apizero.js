const endpoint = "https://v1.apizero.cn/api/bus-realtime";
const stationCacheMs = 24 * 60 * 60 * 1000;
const arrivalCacheMs = 30 * 1000;

function isNanjing(city, cityName) {
  return /^3201\d{2}$/.test(city) || [city, cityName].some((name) => name === "南京" || name === "南京市");
}

function normalizeStop(name) {
  return String(name ?? "").normalize("NFKC").trim()
    .replace(/\((?:公交站|地铁站)\)$/, "")
    .replace(/\s*\(\s*\d+\s*站台\s*\)$/, "")
    .replace(/[\s·•・]/g, "");
}

function normalizeLine(name) {
  return String(name ?? "").normalize("NFKC").trim()
    .replace(/\([^()]*(?:--|→|—)[^()]*\)$/, "")
    .trim().toUpperCase().replace(/路$/, "");
}

function remember(cache, key, value) {
  if (!cache.has(key) && cache.size >= 256) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

function createApizeroArrivals(apiKey) {
  const responses = new Map();
  const preferredPlatforms = new Map();

  async function request(body) {
    const headers = { Accept: "application/json", "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({ city: "南京", ...body }),
      signal: AbortSignal.timeout(8000),
    });
    const payload = await response.json();
    if (response.status === 429) {
      const quotaExceeded = payload?.code === 4030 || /额度|配额|次数/.test(payload?.msg || "");
      const code = quotaExceeded ? "APIZERO_HTTP_QUOTA_EXCEEDED" : "APIZERO_RATE_LIMITED";
      throw Object.assign(new Error(payload?.msg || "公交接口请求频率受限"), { code });
    }
    if (payload?.code === 4030) {
      throw Object.assign(new Error("极数本源今日查询额度已用完"), { code: "ARRIVAL_QUOTA_EXCEEDED" });
    }
    if (payload?.code !== 0) {
      throw Object.assign(new Error(payload?.msg || "极数本源公交接口暂不可用"), { code: "APIZERO_PLATFORM_ERROR" });
    }
    if (!response.ok || !payload.data) throw new Error("极数本源实时公交查询失败");
    return payload.data;
  }

  function cachedRequest(body, cacheMs) {
    const key = JSON.stringify(body);
    const saved = responses.get(key);
    if (saved && saved.expiresAt > Date.now()) return saved.promise;

    const entry = { expiresAt: Date.now() + cacheMs };
    entry.promise = request(body).catch((error) => {
      if (responses.get(key) === entry) responses.delete(key);
      throw error;
    });
    remember(responses, key, entry);
    return entry.promise;
  }

  async function getArrivals({ routeName, endStop, stopName }) {
    const line = normalizeLine(routeName);
    const terminal = normalizeStop(endStop);
    const stationName = normalizeStop(stopName);
    if (!line || !terminal || !stationName) return [];

    const stationKeyword = stopName.normalize("NFKC").trim().replace(/\((?:公交站|地铁站)\)$/, "");
    const lookup = await cachedRequest({ type: "stations", station: stationKeyword }, stationCacheMs);
    const names = new Set((lookup.stations || [])
      .filter((station) => station.queryable && normalizeStop(station.name) === stationName)
      .map((station) => station.name));
    const station = names.has(stationKeyword) ? stationKeyword : names.size === 1 ? names.values().next().value : null;
    if (!station) return { predictions: [], status: "STATION_NOT_FOUND" };

    const trip = JSON.stringify([station, line, terminal]);
    const preferred = preferredPlatforms.get(trip) ?? 1;
    const query = (direction) => cachedRequest({ type: "query", station, direction }, arrivalCacheMs);
    const matchingLine = (data) => data.lines?.find((item) =>
      normalizeLine(item.line) === line && normalizeStop(item.terminal) === terminal);

    let data = await query(preferred);
    let match = matchingLine(data);
    let sawLine = data.platforms?.some((platform) =>
      platform.lines?.some((name) => normalizeLine(name) === line)) || false;
    if (!match) {
      const candidates = new Set((data.platforms || [])
        .filter((item) => Number.isInteger(item.direction) && item.direction > 0 && item.direction !== preferred
          && item.lines?.some((name) => normalizeLine(name) === line))
        .map((item) => item.direction));
      for (const direction of candidates) {
        data = await query(direction);
        match = matchingLine(data);
        sawLine ||= data.platforms?.some((platform) =>
          platform.lines?.some((name) => normalizeLine(name) === line)) || false;
        if (match) break;
      }
    }
    if (!match) return { predictions: [], status: sawLine ? "DIRECTION_NOT_FOUND" : "LINE_NOT_AT_STATION" };
    if (Number.isInteger(data.direction)) remember(preferredPlatforms, trip, data.direction);

    // Local timestamps in this provider's responses are in China Standard Time.
    const updatedAt = data.updated_at?.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2+08:00");
    const predictions = [];
    const buses = match.buses || [];
    if (buses.length === 0) return { predictions, status: "NO_BUSES", updatedAt };
    for (const bus of match.buses || []) {
      if (!bus || /已过站|暂无实时/.test(bus.status)) continue;
      const value = bus.travel_minutes;
      if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) continue;
      const minutes = Number(value);
      if (Number.isFinite(minutes) && minutes >= 0) predictions.push({ etaSeconds: minutes * 60, updatedAt });
    }
    return { predictions, status: predictions.length ? "OK" : "NO_ETA", updatedAt };
  }

  return getArrivals;
}

module.exports = { createApizeroArrivals, isNanjing };
