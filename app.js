const state = {
  view: "home",
  city: null,
  cityCode: null,
  cityInput: "",
  location: null,
  query: "",
  routes: [],
  selectingRoute: false,
  selectedRoute: null,
  boardingStopIndex: -1,
  exitStopIndex: -1,
  pollTimer: null,
  arrivalRequest: null,
  searchRequest: null,
  searching: false,
};

const app = document.querySelector("#app");
const toast = document.querySelector("#toast");
const familyDialog = document.querySelector("#family-dialog");
const savedRoutesKey = "warm-transit.saved-routes";
const savedCityKey = "warm-transit.city";
let cityEditVersion = 0;
let savedRoutes = readSavedRoutes();
try {
  const city = localStorage.getItem(savedCityKey);
  if (city) setCity(city);
} catch {
  // The application also works when browser storage is unavailable.
}

function readSavedRoutes(fallback = []) {
  try {
    const stored = JSON.parse(localStorage.getItem(savedRoutesKey) || "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter((item) => typeof item?.city === "string"
      && typeof item.route?.id === "string" && typeof item.route.name === "string"
      && Array.isArray(item.route.stops)
      && item.route.stops.every((stop) => stop && typeof stop.name === "string"));
  } catch {
    return fallback;
  }
}

function cityIdentity(city) {
  return String(city || "").trim().replace(/市$/, "");
}

function setCity(city) {
  const value = city.trim();
  if (cityIdentity(value) !== cityIdentity(state.city)) {
    state.cityCode = null;
    state.routes = [];
  }
  state.city = value || null;
  state.cityInput = value;
  try {
    localStorage.setItem(savedCityKey, value);
  } catch {
    // Keep the chosen city in memory for this session.
  }
}

function saveRoute(route) {
  // Another tab may have added routes since this page was opened.
  savedRoutes = readSavedRoutes(savedRoutes);
  const city = cityIdentity(state.city);
  const existing = savedRoutes.findIndex((item) =>
    cityIdentity(item.city) === city && item.route.id === route.id);
  const entry = { city: state.city, route };
  if (existing < 0) savedRoutes.push(entry);
  else savedRoutes[existing] = entry;
  try {
    localStorage.setItem(savedRoutesKey, JSON.stringify(savedRoutes));
    return existing < 0;
  } catch {
    showToast("线路已查到，本机存储不可用，本次可继续查看");
    return false;
  }
}

function cityField() {
  return `<div class="city-field">
    <label for="city-input">所在城市</label>
    <input class="city-input" id="city-input" type="text" autocomplete="address-level2" placeholder="例如：南京市" value="${escapeHtml(state.cityInput || state.city || "")}" />
  </div>`;
}

function pageHeader(title, backAction) {
  return `<header class="topbar">
    <button class="icon-button" type="button" data-action="${backAction}" aria-label="返回">←</button>
    <h1>${title}</h1>
    <button class="family-call" type="button" data-action="family">☎ 呼叫家人</button>
  </header>`;
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'"]/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
  })[char]);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 2600);
}

async function api(path, signal) {
  const response = await fetch(path, { signal, headers: { Accept: "application/json" } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || "服务暂时不可用");
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function renderShell(content, showHeader = true) {
  app.innerHTML = `
    <section class="screen live-app-screen">
      ${showHeader ? `<header class="live-header">
        <div class="brand-mini"><span class="brand-mark">公</span><span><strong>暖行公交</strong></span></div>
        <button class="family-call" type="button" data-action="family"><span>☎</span> 呼叫家人</button>
      </header>` : ""}
      ${content}
    </section>`;
}

function routeCards() {
  if (!state.routes.length) return "";
  return `<section class="results-section">
    <div class="section-title"><h2>${escapeHtml(state.city)}公交线路</h2></div>
    <div class="route-list live-route-list">
      ${state.routes.map((route) => `<button class="route-card" type="button" data-route-id="${escapeHtml(route.id)}">
        <span><span class="route-number">${escapeHtml(route.name)}</span><strong>${escapeHtml(route.startStop)} → ${escapeHtml(route.endStop)}</strong><p>${escapeHtml(route.schedule || "运营时间以公交公司公告为准")}</p></span>
        <span class="route-arrow">›</span>
      </button>`).join("")}
    </div>
  </section>`;
}

function homeView() {
  stopArrivalUpdates();
  state.searchRequest?.abort();
  state.searchRequest = null;
  state.searching = false;
  state.view = "home";
  state.selectedRoute = null;
  renderShell(`
    <div class="home-content">
      <div class="brand-lockup">
        <div class="bus-visual" aria-hidden="true"><span class="bus-halo"></span><span class="bus-emoji">🚌</span></div>
        <h1>公交查询助手</h1>
      </div>
      ${cityField()}
      <div class="home-actions">
        <button class="primary-button" type="button" data-action="add"><span class="button-icon" aria-hidden="true">＋</span>新增公交车</button>
        <button class="secondary-button" type="button" data-action="routes"><span aria-hidden="true">🚍</span>查看公交车</button>
      </div>
    </div>
  `);
  document.querySelector(".screen").classList.add("home-screen");
}

function addView() {
  state.view = "add";
  renderShell(`
    ${pageHeader("新增公交车", "home")}
    ${cityField()}
    <label class="entry-label" for="route-search">请输入公交车号</label>
    <div class="entry-display">
      <input class="route-input" id="route-search" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="几路？" value="${escapeHtml(state.query)}" autocomplete="off" />
      <span class="route-unit" aria-hidden="true">路</span>
    </div>
    <div class="keypad" aria-label="公交车号数字键盘">
      ${["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) =>
        `<button class="key" type="button" data-digit="${digit}">${digit}</button>`).join("")}
      <button class="key delete-key" type="button" data-action="clear-number">清空</button>
      <button class="key" type="button" data-digit="0">0</button>
      <button class="key delete-key" type="button" data-action="delete-number" aria-label="删除一位">⌫</button>
    </div>
    <button class="primary-button wide-button" type="button" data-action="search" ${state.query ? "" : "disabled"}>查询公交车</button>
  `, false);
  document.querySelector(".screen").classList.add("number-entry-screen");
}

function routesView(selecting = false) {
  stopArrivalUpdates();
  state.selectingRoute = selecting;
  state.view = selecting ? "results" : "routes";
  state.selectedRoute = null;
  renderShell(`
    ${pageHeader(selecting ? "选择公交车" : "查看公交车", "home")}
    ${routeCards() || `<div class="saved-empty">
      <p>${state.city ? `${escapeHtml(state.city)}还没有添加公交车` : "请先设置所在城市"}</p>
      <button class="primary-button" type="button" data-action="add">＋ 新增公交车</button>
    </div>`}
  `, false);
}

function showSavedRoutes() {
  savedRoutes = readSavedRoutes(savedRoutes);
  state.routes = savedRoutes
    .filter((item) => cityIdentity(item.city) === cityIdentity(state.city))
    .map((item) => item.route);
  routesView();
}

function updateRouteNumber(value) {
  state.query = value.replace(/\D/g, "").slice(0, 6);
  document.querySelector("#route-search").value = state.query;
  document.querySelector('[data-action="search"]').disabled = state.searching || !state.query;
}

const radians = Math.PI / 180;

function hasCoordinates(point) {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90
    && Number.isFinite(point.lng) && Math.abs(point.lng) <= 180;
}

function distanceMeters(from, to) {
  const latDelta = (to.lat - from.lat) * radians;
  const lngDelta = (to.lng - from.lng) * radians;
  const halfChord = Math.sin(latDelta / 2) ** 2
    + Math.cos(from.lat * radians) * Math.cos(to.lat * radians) * Math.sin(lngDelta / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, halfChord)));
}

function nearestStopIndex(stops, location) {
  if (!hasCoordinates(location)) return -1;
  let nearest = -1;
  let shortest = Infinity;
  stops.forEach((stop, index) => {
    if (!hasCoordinates(stop)) return;
    const distance = distanceMeters(location, stop);
    if (distance >= shortest) return;
    shortest = distance;
    nearest = index;
  });
  return nearest;
}

function stopOptions(stops, selected, placeholder, firstIndex = 0) {
  const names = stops.map((stop) => stop.name);
  return `<option value="">${placeholder}</option>` + stops.slice(firstIndex).map((stop, offset) => {
    const index = firstIndex + offset;
    const stationNumber = names.indexOf(stop.name) === names.lastIndexOf(stop.name) ? "" : `（第 ${index + 1} 站）`;
    return `<option value="${index}" ${index === selected ? "selected" : ""}>${escapeHtml(stop.name)}${stationNumber}</option>`;
  }).join("");
}

function exitStopOptions(stops) {
  const firstExitIndex = state.boardingStopIndex + 1;
  if (state.boardingStopIndex < 0) return stopOptions([], -1, "请先选择上车站");
  if (firstExitIndex >= stops.length) return stopOptions([], -1, "本方向没有后续站点");
  return stopOptions(stops, state.exitStopIndex, "请选择下车站", firstExitIndex);
}

function boardingStops(route) {
  return route.stops.slice(0, -1);
}

function detailView() {
  state.view = "detail";
  const route = state.selectedRoute;
  const stops = boardingStops(route);
  const canSelectExit = state.boardingStopIndex >= 0 && state.boardingStopIndex + 1 < route.stops.length;
  renderShell(`
    <button class="back-row" type="button" data-action="routes-back">← 返回线路列表</button>
    <h1 class="trip-route-title">${escapeHtml(route.name)}</h1>
    <section class="boarding-panel">
      <label for="boarding-stop">上车站</label>
      <select id="boarding-stop" ${stops.length ? "" : "disabled"}>
        ${stopOptions(stops, state.boardingStopIndex, stops.length ? "请选择上车站" : "暂无可选行程")}
      </select>
      <label for="exit-stop">下车站</label>
      <select id="exit-stop" ${canSelectExit ? "" : "disabled"}>
        ${exitStopOptions(route.stops)}
      </select>
    </section>
    <div id="arrival-result" class="arrival-panel" hidden>
      <div role="status" aria-atomic="true">
        <span>下一班预计到上车站</span>
        <strong></strong>
      </div>
      <button class="arrival-refresh" type="button" data-action="refresh-arrival" hidden>刷新</button>
    </div>`, false);
}

function locate() {
  if (!navigator.geolocation) return;
  const version = cityEditVersion;
  navigator.geolocation.getCurrentPosition(async (position) => {
    const { latitude, longitude, accuracy } = position.coords;
    state.location = { lat: latitude, lng: longitude, accuracy };
    try {
      const result = await api(`/api/location/reverse?lat=${latitude}&lng=${longitude}`);
      // A delayed response must preserve a manually chosen city or an active trip.
      if (cityEditVersion !== version || state.searching || !["home", "add"].includes(state.view)) return;
      setCity(result.city);
      state.cityCode = result.cityCode;
      const cityInput = document.querySelector("#city-input");
      if (cityInput) cityInput.value = result.city;
    } catch {
      // The city field remains available if city identification fails.
    }
  }, () => {
    if (!state.city) showToast("可以手动填写所在城市");
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}

async function searchRoutes() {
  if (state.searching) return;
  const input = document.querySelector("#route-search");
  const cityInput = document.querySelector("#city-input");
  updateRouteNumber(input.value);
  const enteredCity = cityInput.value.trim();
  if (!enteredCity) {
    cityInput.focus();
    return showToast("请先填写所在城市，例如：南京市");
  }
  if (!state.query) return showToast("请输入公交车号");
  setCity(enteredCity);
  const request = new AbortController();
  state.searchRequest = request;
  state.searching = true;
  const button = document.querySelector('[data-action="search"]');
  if (button) { button.disabled = true; button.textContent = "查询中"; }
  cityInput.disabled = true;
  input.disabled = true;
  document.querySelectorAll(".key").forEach((key) => { key.disabled = true; });
  try {
    const result = await api(`/api/routes/search?city=${encodeURIComponent(state.cityCode || enteredCity)}&keyword=${encodeURIComponent(state.query)}`, request.signal);
    if (request.signal.aborted) return;
    const number = String(Number(state.query));
    const exactRoutes = result.routes.filter((route) =>
      route.name.normalize("NFKC").split("(")[0].trim() === `${number}路`);
    state.routes = exactRoutes.length ? exactRoutes : result.routes;
    if (state.routes.length) {
      routesView(true);
    } else {
      showToast(`未找到 ${state.city} 的 ${state.query} 路`);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    showToast(error.message);
  } finally {
    if (state.searchRequest === request) {
      state.searchRequest = null;
      state.searching = false;
      if (state.view === "add") {
        button.textContent = "查询公交车";
        button.disabled = !state.query;
        cityInput.disabled = false;
        input.disabled = false;
        document.querySelectorAll(".key").forEach((key) => { key.disabled = false; });
      }
    }
  }
}

function openRoute(routeId) {
  const route = state.routes.find((item) => item.id === routeId);
  if (!route) return;
  if (state.view === "results" && saveRoute(route)) {
    showToast("已添加这路公交车");
  }
  stopArrivalUpdates();
  state.selectedRoute = route;
  state.boardingStopIndex = nearestStopIndex(boardingStops(route), state.location);
  state.exitStopIndex = -1;
  detailView();
}

function stopArrivalUpdates() {
  window.clearTimeout(state.pollTimer);
  state.pollTimer = null;
  state.arrivalRequest?.abort();
  state.arrivalRequest = null;
}

function showArrival(text, hasEstimate = false, canRefresh = false) {
  const result = document.querySelector("#arrival-result");
  result.hidden = !text;
  result.classList.toggle("has-estimate", hasEstimate);
  const value = result.querySelector("strong");
  if (value.textContent !== text) value.textContent = text;
  result.querySelector(".arrival-refresh").hidden = !canRefresh;
}

function updateArrivalSelection() {
  stopArrivalUpdates();
  if (state.exitStopIndex < 0) {
    showArrival("");
    return;
  }
  showArrival("正在查询…");
  refreshArrival();
}

async function refreshArrival() {
  const route = state.selectedRoute;
  const stop = route?.stops[state.boardingStopIndex];
  if (!stop || state.exitStopIndex < 0) return;
  const request = new AbortController();
  state.arrivalRequest = request;
  let shouldPoll = true;
  try {
    const params = new URLSearchParams({
      city: state.cityCode || state.city,
      cityName: state.city,
      routeId: route.id,
      routeName: route.name,
      endStop: route.endStop,
      stopId: stop.id,
      stopName: stop.name,
      stopSequence: state.boardingStopIndex + 1,
      stopNameIsUnique: route.stops.filter((item) => item.name === stop.name).length === 1,
    });
    const { etaSeconds, manualRefresh, status } = await api(`/api/arrivals?${params}`, request.signal);
    if (request.signal.aborted) return;
    shouldPoll = !manualRefresh;
    if (Number.isFinite(etaSeconds) && etaSeconds >= 0) {
      showArrival(etaSeconds < 60 ? "不到 1 分钟" : `约 ${Math.ceil(etaSeconds / 60)} 分钟`, true, manualRefresh);
    } else {
      const messages = {
        NO_BUSES: "该方向目前没有在途车辆",
        NO_ETA: "找到车辆了，平台暂未提供预计到站时间",
        LINE_NOT_AT_STATION: "该站点没有查到这条线路的实时信息",
        DIRECTION_NOT_FOUND: "这个上车站暂未匹配到所选行驶方向",
        STATION_NOT_FOUND: "上车站名称与实时公交站名未匹配",
        STALE_PREDICTION: "到站数据较旧，刷新后再试",
        QUOTA_EXCEEDED: "今日查询次数已用完，请申请平台 Key",
        PLATFORM_ERROR: "实时公交平台暂时出错，请稍后重试",
      };
      showArrival(messages[status] || "暂无到站预测", false, manualRefresh);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    const messages = {
      REALTIME_FEED_NOT_CONFIGURED: "本市尚未接入实时到站数据",
      ARRIVAL_QUOTA_EXCEEDED: "今日免费查询次数已用完",
      APIZERO_UNAVAILABLE: "暂时无法获取到站时间",
      APIZERO_HTTP_QUOTA_EXCEEDED: "今日免费查询次数已用完，请申请平台 Key",
      APIZERO_RATE_LIMITED: "查询太频繁，请稍等片刻再刷新",
      APIZERO_PLATFORM_ERROR: "实时公交平台暂时出错，请稍后重试",
    };
    shouldPoll = !Object.hasOwn(messages, error.code);
    showArrival(messages[error.code] || "暂时无法获取到站时间", false, error.code === "APIZERO_UNAVAILABLE");
  }

  state.arrivalRequest = null;
  if (shouldPoll) state.pollTimer = window.setTimeout(refreshArrival, 10000);
}

app.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.action === "family") familyDialog.showModal();
  if (button.dataset.action === "search") searchRoutes();
  if (button.dataset.action === "home") homeView();
  if (button.dataset.action === "routes-back") routesView(state.selectingRoute);
  if (button.dataset.action === "add") {
    state.query = "";
    addView();
  }
  if (button.dataset.action === "routes") showSavedRoutes();
  if (state.view === "add" && !state.searching) {
    if (button.dataset.digit !== undefined) updateRouteNumber(state.query + button.dataset.digit);
    if (button.dataset.action === "clear-number") updateRouteNumber("");
    if (button.dataset.action === "delete-number") updateRouteNumber(state.query.slice(0, -1));
  }
  if (button.dataset.action === "refresh-arrival") updateArrivalSelection();
  if (button.dataset.routeId) openRoute(button.dataset.routeId);
});

app.addEventListener("keydown", (event) => {
  if (state.view !== "add") return;
  if (event.key === "Enter" && event.target.matches("#route-search, #city-input")) {
    event.preventDefault();
    searchRoutes();
    return;
  }
  if (state.searching || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.matches("input, select, button")) return;
  if (/^\d$/.test(event.key)) {
    event.preventDefault();
    updateRouteNumber(state.query + event.key);
  }
  if (event.key === "Backspace") {
    event.preventDefault();
    updateRouteNumber(state.query.slice(0, -1));
  }
});

app.addEventListener("input", (event) => {
  if (event.target.id === "city-input") {
    cityEditVersion += 1;
    setCity(event.target.value);
  }
  if (event.target.id === "route-search") updateRouteNumber(event.target.value);
});

app.addEventListener("change", (event) => {
  const { id, value } = event.target;
  if (id !== "boarding-stop" && id !== "exit-stop") return;
  const stopIndex = value === "" ? -1 : Number(value);
  if (id === "boarding-stop") {
    state.boardingStopIndex = stopIndex;
    if (stopIndex < 0 || state.exitStopIndex <= stopIndex) state.exitStopIndex = -1;
    const stops = state.selectedRoute.stops;
    const exitSelect = document.querySelector("#exit-stop");
    exitSelect.innerHTML = exitStopOptions(stops);
    exitSelect.disabled = stopIndex < 0 || stopIndex + 1 >= stops.length;
  } else {
    state.exitStopIndex = stopIndex;
  }
  updateArrivalSelection();
});

window.addEventListener("storage", (event) => {
  if (event.key !== savedRoutesKey && event.key !== null) return;
  savedRoutes = readSavedRoutes(savedRoutes);
  if (state.view === "routes") showSavedRoutes();
});

window.addEventListener("beforeunload", stopArrivalUpdates);
homeView();
locate();
