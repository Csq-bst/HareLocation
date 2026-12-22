var map = L.map("map").setView([30.0, 104.0], 12);
var tileLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);
var line = L.polyline([], { color: "#0c8967", weight: 5, opacity: 0.9 }).addTo(map);
var points = [];
var markers = [];
var selectedIndex = -1;
var tileErrorShown = false;
var routeConfig = null;
var loadedRoute = null;
var routeDirty = false;
var targetBusy = false;
var targetList = [];
var targetListSignature = "";
var targetSimulatorRunning = false;
var simulatorRunning = false;
var debuggerRunning = false;
var debuggerReady = false;
var debuggerManaged = false;
var simulatorControls = null;
var controlBusy = false;
var runtimeSpeedDirty = false;
var sportRunCompatibilityBusy = false;
var sportRunCompatibilityConnection = null;
var jokeModeInput = document.getElementById("joke-mode");
var jokeOptions = document.getElementById("joke-options");

var speedInput = document.getElementById("speed");
var paceInput = document.getElementById("pace");
var runtimeSpeedInput = document.getElementById("runtime-speed");
var runtimePaceInput = document.getElementById("runtime-pace");
var closedLoopInput = document.getElementById("closed-loop");
var repeatCountInput = document.getElementById("repeat-count");
var statusBox = document.getElementById("status");
var list = document.getElementById("points-list");
var mapSourceInput = document.getElementById("map-source");
var tiandituKeyInput = document.getElementById("tianditu-key");
var mapSourceStatus = document.getElementById("map-source-status");
var currentMapSource = "osm";
var activeTileLayers = [tileLayer];
var simulatedMarker = null;
map.createPane("simulatedPosition");
map.getPane("simulatedPosition").style.zIndex = "640";
map.getPane("simulatedPosition").style.pointerEvents = "none";

function watchTileErrors(layer, source) {
    layer.on("tileerror", function () {
        if (source !== currentMapSource || tileErrorShown) {
            return;
        }
        tileErrorShown = true;
        mapSourceStatus.textContent = source === "osm" ?
            "OpenStreetMap 底图加载失败，请检查网络。" :
            "天地图瓦片加载失败，请检查网络和浏览器端密钥。";
    });
}

function makeTiandituLayer(type, key, showAttribution) {
    // _w 是球面墨卡托瓦片，与当前 Leaflet 地图的投影一致。
    var url = "https://t{s}.tianditu.gov.cn/" + type + "_w/wmts" +
        "?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0" +
        "&LAYER=" + type + "&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles" +
        "&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=" + encodeURIComponent(key);
    return L.tileLayer(url, {
        subdomains: "01234567",
        minZoom: 1,
        maxZoom: 19,
        maxNativeZoom: 18,
        attribution: showAttribution ? '&copy; <a href="https://www.tianditu.gov.cn/" target="_blank" rel="noopener noreferrer">天地图</a>' : ""
    });
}

function applyMapSource() {
    var requested = mapSourceInput.value;
    var key = tiandituKeyInput.value.trim();
    if (requested !== "osm" && key === "") {
        mapSourceStatus.textContent = "请先填写天地图浏览器端密钥；当前底图未切换。";
        return;
    }
    var newLayers = [];
    if (requested === "osm") {
        newLayers.push(tileLayer);
    } else {
        var baseType = requested === "tianditu-image" ? "img" : "vec";
        var labelType = requested === "tianditu-image" ? "cia" : "cva";
        newLayers.push(makeTiandituLayer(baseType, key, true));
        newLayers.push(makeTiandituLayer(labelType, key, false));
        watchTileErrors(newLayers[0], requested);
        watchTileErrors(newLayers[1], requested);
    }
    for (var index = 0; index < activeTileLayers.length; index++) {
        map.removeLayer(activeTileLayers[index]);
    }
    for (var layerIndex = 0; layerIndex < newLayers.length; layerIndex++) {
        newLayers[layerIndex].addTo(map);
    }
    activeTileLayers = newLayers;
    currentMapSource = requested;
    tileErrorShown = false;
    window.localStorage.setItem("hare-map-source", requested);
    if (key !== "") {
        window.localStorage.setItem("hare-tianditu-key", key);
    }
    mapSourceStatus.textContent = "当前底图：" + (requested === "osm" ? "OpenStreetMap" :
        requested === "tianditu-image" ? "天地图影像" : "天地图矢量");
}

watchTileErrors(tileLayer, "osm");
tiandituKeyInput.value = window.localStorage.getItem("hare-tianditu-key") || "";
var savedMapSource = window.localStorage.getItem("hare-map-source");
if (savedMapSource === "tianditu-vector" || savedMapSource === "tianditu-image") {
    mapSourceInput.value = savedMapSource;
}
applyMapSource();
document.getElementById("apply-map-source").addEventListener("click", applyMapSource);

function clearSimulatedMarker() {
    if (simulatedMarker) {
        map.removeLayer(simulatedMarker);
        simulatedMarker = null;
    }
    document.getElementById("focus-simulated-position").disabled = true;
}

function updateSimulatedMarker(status) {
    var label = document.getElementById("simulated-location");
    if (!status.running) {
        clearSimulatedMarker();
        label.textContent = "模拟位置：未启动";
        return;
    }
    var latitude = null;
    var longitude = null;
    var description = "等待开始定位";
    if (status.stats && Number.isFinite(status.stats.currentLatitude) &&
        Number.isFinite(status.stats.currentLongitude)) {
        latitude = status.stats.currentLatitude;
        longitude = status.stats.currentLongitude;
        description = status.stats.updatesStarted ? "当前位置" : "路线起点";
    } else if (status.controls && status.controls.startPoint) {
        var startPoint = status.controls.startPoint;
        var converted = coordtransform.gcj02towgs84(startPoint.longitude, startPoint.latitude);
        latitude = converted[1];
        longitude = converted[0];
        description = "路线起点（等待注入）";
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        clearSimulatedMarker();
        label.textContent = "模拟位置：等待位置数据";
        return;
    }
    var position = L.latLng(latitude, longitude);
    if (!simulatedMarker) {
        simulatedMarker = L.circleMarker(position, {
            pane: "simulatedPosition",
            radius: 9,
            color: "#ffffff",
            weight: 3,
            fillColor: "#2677dc",
            fillOpacity: 1,
            interactive: false
        }).addTo(map);
        simulatedMarker.bindTooltip("模拟位置", {
            permanent: true,
            direction: "right",
            offset: [12, 0],
            className: "simulation-tooltip"
        });
    } else {
        simulatedMarker.setLatLng(position);
    }
    label.textContent = "模拟位置：" + description + " · " + latitude.toFixed(6) + ", " + longitude.toFixed(6);
    document.getElementById("focus-simulated-position").disabled = false;
}

document.getElementById("focus-simulated-position").addEventListener("click", function () {
    if (simulatedMarker) {
        map.setView(simulatedMarker.getLatLng(), Math.max(map.getZoom(), 15));
    }
});

function syncJokeModeUi() {
    var enabled = jokeModeInput.checked;
    jokeOptions.hidden = !enabled;
    if (enabled) {
        speedInput.removeAttribute("max");
        runtimeSpeedInput.removeAttribute("max");
    } else {
        speedInput.max = "30";
        runtimeSpeedInput.max = "30";
    }
    window.localStorage.setItem("hare-joke-mode", enabled ? "1" : "0");
}

jokeModeInput.checked = window.localStorage.getItem("hare-joke-mode") === "1";
syncJokeModeUi();
L.DomEvent.disableClickPropagation(document.getElementById("joke-console"));

function showStatus(message, type) {
    statusBox.textContent = message;
    statusBox.className = "status" + (type ? " " + type : "");
}

function totalDistance() {
    var meters = 0;
    for (var index = 1; index < points.length; index++) {
        meters += map.distance(points[index - 1], points[index]);
    }
    if (closedLoopInput.checked && points.length > 1) {
        meters += map.distance(points[points.length - 1], points[0]);
    }
    return meters;
}

function repeatCount() {
    if (!closedLoopInput.checked) {
        return 0;
    }
    var value = Number(repeatCountInput.value);
    if (!Number.isInteger(value) || value < 0 || value > 20) {
        throw new Error("追加重复次数必须是 0 到 20 的整数");
    }
    return value;
}

function routeSpeed() {
    var speed = Number(speedInput.value);
    if (!Number.isFinite(speed) || speed < 1 || !jokeModeInput.checked && speed > 30) {
        return null;
    }
    return speed;
}

function paceFromSpeed(speed) {
    if (!Number.isFinite(speed) || speed <= 0) {
        return "";
    }
    var seconds = 3600 / speed;
    if (seconds < 1) {
        if (seconds < 0.000001) {
            return "";
        }
        return "0:" + seconds.toFixed(6).padStart(9, "0").replace(/0+$/, "");
    }
    seconds = Math.round(seconds);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function speedFromPace(text) {
    var match = /^(\d+):([0-5]\d(?:\.\d{1,6})?)$/.exec(text.trim());
    if (!match) {
        return null;
    }
    var seconds = Number(match[1]) * 60 + Number(match[2]);
    if (seconds <= 0 || seconds > 3600 || !jokeModeInput.checked && seconds < 120) {
        return null;
    }
    return 3600 / seconds;
}

function setRuntimeSpeed(speed) {
    if (!Number.isFinite(speed) || speed <= 0) {
        runtimeSpeedInput.value = "";
        runtimePaceInput.value = "";
        return;
    }
    runtimeSpeedInput.value = speed.toFixed(2);
    runtimePaceInput.value = paceFromSpeed(speed);
}

function updateRuntimeControls() {
    var active = simulatorRunning && simulatorControls !== null && !controlBusy;
    var closed = active && simulatorControls.closedLoop === true;
    runtimeSpeedInput.disabled = !active;
    runtimePaceInput.disabled = !active;
    jokeModeInput.disabled = simulatorRunning;
    document.getElementById("apply-runtime-speed").disabled = !active;
    document.getElementById("decrease-laps").disabled = !closed || simulatorControls.repeatCount <= 0;
    document.getElementById("increase-laps").disabled = !closed || simulatorControls.repeatCount >= 20;
    document.getElementById("runtime-laps").textContent = closed ?
        "目标 " + (simulatorControls.repeatCount + 1) + " 圈（追加 " + simulatorControls.repeatCount + " 次）" :
        "闭合路线启动后可调整圈数";
}

function formatDuration(seconds) {
    var total = Math.round(seconds);
    var minutes = Math.floor(total / 60);
    var remainder = total % 60;
    return minutes + ":" + String(remainder).padStart(2, "0");
}

function buildRoutePoints() {
    var speed = routeSpeed();
    if (speed === null) {
        throw new Error(jokeModeInput.checked ? "速度需大于或等于 1 公里/小时" : "速度需在 1 到 30 公里/小时之间");
    }
    var output = [];
    var seconds = 0;
    for (var index = 0; index < points.length; index++) {
        if (index > 0) {
            seconds += map.distance(points[index - 1], points[index]) / (speed / 3.6);
        }
        // 整活模式可输入高速值，保留微秒级时间，避免整秒取整抹掉速度差异。
        var timeSec = index === 0 ? 0 :
            Math.max(output[index - 1].timeSec + 0.000001, Number(seconds.toFixed(6)));
        // OSM uses WGS84; the mini-program route file uses GCJ-02.
        var converted = coordtransform.wgs84togcj02(points[index].lng, points[index].lat);
        output.push({
            timeSec: timeSec,
            latitude: Number(converted[1].toFixed(7)),
            longitude: Number(converted[0].toFixed(7))
        });
    }
    if (closedLoopInput.checked && points.length > 1) {
        var closingMeters = map.distance(points[points.length - 1], points[0]);
        if (closingMeters > 2) {
            seconds += closingMeters / (speed / 3.6);
            output.push({
                timeSec: Math.max(output[output.length - 1].timeSec + 0.000001, Number(seconds.toFixed(6))),
                latitude: output[0].latitude,
                longitude: output[0].longitude
            });
        } else {
            output[output.length - 1].latitude = output[0].latitude;
            output[output.length - 1].longitude = output[0].longitude;
        }
    }
    return output;
}

function currentRoute() {
    if (points.length < 2) {
        throw new Error("请至少添加两个路线点");
    }
    if (!routeConfig) {
        throw new Error("小程序配置尚未载入");
    }
    if (!routeDirty && loadedRoute && loadedRoute.points.length >= 2) {
        return Object.assign({}, loadedRoute, { jokeMode: jokeModeInput.checked });
    }
    return {
        appId: routeConfig.appId,
        intervalMs: routeConfig.intervalMs,
        jokeMode: jokeModeInput.checked,
        closedLoop: closedLoopInput.checked,
        repeatCount: repeatCount(),
        points: buildRoutePoints()
    };
}

function validateImportedRoute(route) {
    if (!route || route.appId !== routeConfig.appId) {
        throw new Error("文件中的 appId 与当前小程序不一致");
    }
    if (!Number.isInteger(route.intervalMs) || route.intervalMs < 250 || route.intervalMs > 10000) {
        throw new Error("文件中的 intervalMs 无效");
    }
    if (!Array.isArray(route.points) || route.points.length < 2 || route.points.length > 2000) {
        throw new Error("文件需要包含 2 到 2000 个路线点");
    }
    var repeats = route.repeatCount === undefined ? 0 : route.repeatCount;
    if (!Number.isInteger(repeats) || repeats < 0 || repeats > 20) {
        throw new Error("文件中的追加重复次数无效");
    }
    if (repeats > 0 && route.closedLoop !== true) {
        throw new Error("只有闭合路线才能设置追加重复次数");
    }
    for (var index = 0; index < route.points.length; index++) {
        var point = route.points[index];
        if (!point || !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
            !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
            !Number.isFinite(point.timeSec) || point.timeSec < 0) {
            throw new Error("第 " + (index + 1) + " 个路线点无效");
        }
        if (index === 0 && point.timeSec !== 0 ||
            index > 0 && point.timeSec <= route.points[index - 1].timeSec) {
            throw new Error("路线点时间必须从 0 开始并逐点递增");
        }
    }
    if (route.closedLoop === true) {
        var first = route.points[0];
        var last = route.points[route.points.length - 1];
        if (map.distance(L.latLng(first.latitude, first.longitude),
            L.latLng(last.latitude, last.longitude)) > 2) {
            throw new Error("闭合路线的末点必须回到起点");
        }
    }
}

function displayRoute(route) {
    routeConfig = { appId: route.appId, intervalMs: route.intervalMs };
    loadedRoute = route;
    routeDirty = false;
    if (route.jokeMode === true) {
        jokeModeInput.checked = true;
        syncJokeModeUi();
    }
    closedLoopInput.checked = route.closedLoop === true;
    repeatCountInput.value = route.repeatCount === undefined ? 0 : route.repeatCount;
    repeatCountInput.disabled = !closedLoopInput.checked;
    points = [];
    selectedIndex = -1;
    var visibleCount = route.points.length;
    if (closedLoopInput.checked && visibleCount > 2) {
        var firstPoint = route.points[0];
        var lastPoint = route.points[visibleCount - 1];
        if (map.distance(L.latLng(firstPoint.latitude, firstPoint.longitude),
            L.latLng(lastPoint.latitude, lastPoint.longitude)) <= 2) {
            visibleCount--;
        }
    }
    for (var index = 0; index < visibleCount; index++) {
        var point = route.points[index];
        var converted = coordtransform.gcj02towgs84(point.longitude, point.latitude);
        points.push(L.latLng(converted[1], converted[0]));
    }
    if (points.length > 1) {
        var duration = route.points[route.points.length - 1].timeSec;
        var averageSpeed = totalDistance() / duration * 3.6;
        if (Number.isFinite(averageSpeed) && averageSpeed >= 1) {
            if (averageSpeed > 30) {
                jokeModeInput.checked = true;
                syncJokeModeUi();
            }
            speedInput.value = averageSpeed.toFixed(1);
        }
        paceInput.value = paceFromSpeed(Number(speedInput.value));
        map.fitBounds(L.latLngBounds(points).pad(0.3), { maxZoom: 18 });
    } else if (points.length === 1) {
        map.setView(points[0], 17);
    }
    render();
}

function makeMarker(index) {
    var className = index === selectedIndex ? "route-pin selected" : "route-pin";
    var icon = L.divIcon({
        className: "",
        html: '<div class="' + className + '">' + (index + 1) + "</div>",
        iconSize: [28, 28],
        iconAnchor: [14, 14]
    });
    var marker = L.marker(points[index], { draggable: true, icon: icon, bubblingMouseEvents: false });
    marker.on("click", function () {
        selectedIndex = index;
        render();
    });
    marker.on("dragend", function () {
        points[index] = marker.getLatLng();
        selectedIndex = index;
        routeDirty = true;
        render();
        showStatus("已移动第 " + (index + 1) + " 个路线点；记得保存。", "");
    });
    marker.addTo(map);
    return marker;
}

function renderList() {
    list.replaceChildren();
    for (var index = 0; index < points.length; index++) {
        var item = document.createElement("li");
        var button = document.createElement("button");
        var number = document.createElement("span");
        var coordinate = document.createElement("span");
        number.className = "point-number";
        number.textContent = index + 1;
        coordinate.className = "point-coord";
        coordinate.textContent = points[index].lat.toFixed(6) + ", " + points[index].lng.toFixed(6);
        button.className = index === selectedIndex ? "selected" : "";
        button.append(number, coordinate);
        (function (position) {
            button.addEventListener("click", function () {
                selectedIndex = position;
                map.panTo(points[position]);
                render();
            });
        })(index);
        item.appendChild(button);
        list.appendChild(item);
    }
}

function render() {
    for (var index = 0; index < markers.length; index++) {
        map.removeLayer(markers[index]);
    }
    markers = [];
    for (var position = 0; position < points.length; position++) {
        markers.push(makeMarker(position));
    }
    line.setLatLngs(points);
    if (closedLoopInput.checked && points.length > 1 && map.distance(points[points.length - 1], points[0]) > 2) {
        line.setLatLngs(points.concat([points[0]]));
    }
    renderList();

    var meters = totalDistance();
    var laps = closedLoopInput.checked ? Number(repeatCountInput.value) + 1 : 1;
    if (!Number.isInteger(laps) || laps < 1 || laps > 21) {
        laps = 1;
    }
    meters *= laps;
    var speed = routeSpeed();
    document.getElementById("point-count").textContent = points.length;
    document.getElementById("distance").textContent = (meters / 1000).toFixed(2);
    document.getElementById("duration").textContent = speed ? formatDuration(meters / (speed / 3.6)) : "—";
    document.getElementById("undo").disabled = points.length === 0;
    document.getElementById("clear").disabled = points.length === 0;
    document.getElementById("delete").disabled = selectedIndex < 0;
    document.getElementById("save").disabled = points.length < 2;
    document.getElementById("export").disabled = points.length < 2;
    document.getElementById("start-simulator").disabled = points.length < 2 || simulatorRunning || !debuggerReady;
    document.getElementById("stop-simulator").disabled = !simulatorRunning;
    updateRuntimeControls();
}

map.on("click", function (event) {
    points.push(event.latlng);
    selectedIndex = points.length - 1;
    routeDirty = true;
    render();
    showStatus("已添加第 " + points.length + " 个路线点；记得保存。", "");
});

speedInput.addEventListener("input", function () {
    paceInput.value = paceFromSpeed(Number(speedInput.value));
    routeDirty = true;
    render();
});
paceInput.addEventListener("input", function () {
    var speed = speedFromPace(paceInput.value);
    speedInput.value = speed === null ? "" : speed.toFixed(2);
    routeDirty = true;
    render();
});
runtimeSpeedInput.addEventListener("input", function () {
    runtimePaceInput.value = paceFromSpeed(Number(runtimeSpeedInput.value));
    runtimeSpeedDirty = true;
});
runtimePaceInput.addEventListener("input", function () {
    var speed = speedFromPace(runtimePaceInput.value);
    runtimeSpeedInput.value = speed === null ? "" : speed.toFixed(2);
    runtimeSpeedDirty = true;
});
closedLoopInput.addEventListener("change", function () {
    repeatCountInput.disabled = !closedLoopInput.checked;
    if (!closedLoopInput.checked) {
        repeatCountInput.value = 0;
    }
    routeDirty = true;
    render();
});
repeatCountInput.addEventListener("input", function () {
    routeDirty = true;
    render();
});

jokeModeInput.addEventListener("change", function () {
    syncJokeModeUi();
    if (!jokeModeInput.checked && Number(speedInput.value) > 30) {
        speedInput.value = "30";
        paceInput.value = paceFromSpeed(30);
        routeDirty = true;
    }
    if (!jokeModeInput.checked && Number(runtimeSpeedInput.value) > 30) {
        setRuntimeSpeed(30);
    }
    render();
    showStatus(jokeModeInput.checked ? "整活模式已开启：速度不设上限，可载入预设线路。" :
        "整活模式已关闭：速度上限恢复为 30 公里/小时。", "success");
});

document.getElementById("load-preset").addEventListener("click", function () {
    if (!routeConfig) {
        showStatus("请等待小程序配置载入完成。", "error");
        return;
    }
    var selected = document.getElementById("preset-route").value;
    var preset = presetRoutes[selected];
    if (!preset) {
        showStatus("未找到这条预设线路。", "error");
        return;
    }
    if (points.length > 0 && !window.confirm("载入预设会替换地图上的当前路线。继续吗？")) {
        return;
    }
    points = [];
    for (var index = 0; index < preset.points.length; index++) {
        points.push(L.latLng(preset.points[index][0], preset.points[index][1]));
    }
    selectedIndex = -1;
    loadedRoute = null;
    routeDirty = true;
    closedLoopInput.checked = false;
    repeatCountInput.value = "0";
    repeatCountInput.disabled = true;
    speedInput.value = String(preset.speedKmh);
    paceInput.value = paceFromSpeed(preset.speedKmh);
    map.fitBounds(L.latLngBounds(points).pad(0.08));
    render();
    showStatus("已载入" + preset.name + "示意线路；检查后可保存或启动模拟。", "success");
});
document.getElementById("undo").addEventListener("click", function () {
    points.pop();
    selectedIndex = points.length - 1;
    routeDirty = true;
    render();
});
document.getElementById("delete").addEventListener("click", function () {
    if (selectedIndex < 0) {
        return;
    }
    points.splice(selectedIndex, 1);
    selectedIndex = Math.min(selectedIndex, points.length - 1);
    routeDirty = true;
    render();
});
document.getElementById("clear").addEventListener("click", function () {
    if (!window.confirm("确定清空当前路线吗？保存前仍可刷新页面恢复上次保存的路线。")) {
        return;
    }
    points = [];
    selectedIndex = -1;
    routeDirty = true;
    render();
});

document.getElementById("save").addEventListener("click", async function () {
    if (points.length < 2) {
        showStatus("请至少添加两个路线点。", "error");
        return;
    }
    try {
        var route = currentRoute();
        var response = await fetch("/api/route", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                intervalMs: route.intervalMs,
                jokeMode: route.jokeMode === true,
                closedLoop: route.closedLoop === true,
                repeatCount: route.repeatCount || 0,
                points: route.points
            })
        });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "保存失败");
        }
        loadedRoute = route;
        routeDirty = false;
        showStatus("已保存 " + result.pointCount + " 个路线点到 route.json。", "success");
    } catch (error) {
        showStatus(error.message, "error");
    }
});

document.getElementById("export").addEventListener("click", async function () {
    try {
        var route = currentRoute();
        var content = JSON.stringify(route, null, 2) + "\n";
        if (window.showSaveFilePicker) {
            var handle = await window.showSaveFilePicker({
                suggestedName: "location-route.json",
                types: [{ description: "路线 JSON", accept: { "application/json": [".json"] } }]
            });
            var writable = await handle.createWritable();
            await writable.write(content);
            await writable.close();
            showStatus("已将路线保存到所选的本地文件。", "success");
            return;
        }
        var blob = new Blob([content], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        var link = document.createElement("a");
        link.href = url;
        link.download = "location-route.json";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        showStatus("已准备下载路线 JSON 文件。", "success");
    } catch (error) {
        if (error.name === "AbortError") {
            showStatus("已取消保存文件。", "");
            return;
        }
        showStatus(error.message, "error");
    }
});

document.getElementById("route-file").addEventListener("change", async function (event) {
    var file = event.target.files[0];
    if (!file) {
        return;
    }
    try {
        var route = JSON.parse(await file.text());
        if (!routeConfig) {
            throw new Error("请等待小程序配置载入后再选择文件");
        }
        validateImportedRoute(route);
        displayRoute(route);
        showStatus("已载入本地文件：" + file.name + "。可以直接启动模拟。", "success");
    } catch (error) {
        showStatus("读取文件失败：" + error.message, "error");
    }
    event.target.value = "";
});

async function refreshSimulatorStatus() {
    try {
        var response = await fetch("/api/simulator/status");
        if (!response.ok) {
            throw new Error("读取模拟程序状态失败");
        }
        var status = await response.json();
        simulatorRunning = status.running;
        simulatorControls = status.controls || null;
        updateSimulatedMarker(status);
        if (simulatorControls && !runtimeSpeedDirty) {
            setRuntimeSpeed(simulatorControls.speedKmh);
        }
        var progress = "";
        if (status.stats && status.stats.closedLoop && status.stats.updatesStarted) {
            progress = " · 已完成 " + status.stats.completedLaps + "/" +
                (status.stats.repeatCount + 1) + " 圈";
        }
        document.getElementById("simulator-status").textContent = "模拟程序：" + status.state + progress;
        document.getElementById("simulator-log").textContent = status.logs.join("\n");
        document.getElementById("start-simulator").disabled = points.length < 2 || simulatorRunning || !debuggerReady;
        document.getElementById("stop-simulator").disabled = !simulatorRunning;
        updateRuntimeControls();
    } catch (error) {
        document.getElementById("simulator-status").textContent = error.message;
        clearSimulatedMarker();
        document.getElementById("simulated-location").textContent = "模拟位置：状态暂不可用";
    }
}

async function refreshDebuggerStatus() {
    try {
        var response = await fetch("/api/debugger/status");
        if (!response.ok) {
            throw new Error("读取调试器状态失败");
        }
        var status = await response.json();
        debuggerRunning = status.running;
        debuggerReady = status.ready;
        debuggerManaged = status.managed;
        document.getElementById("debugger-status").textContent = "调试器：" + status.state;
        document.getElementById("debugger-log").textContent = status.logs.join("\n");
        document.getElementById("start-debugger").disabled = debuggerRunning;
        document.getElementById("stop-debugger").disabled = !debuggerRunning || !debuggerManaged;
        document.getElementById("start-simulator").disabled = points.length < 2 || simulatorRunning || !debuggerReady;
    } catch (error) {
        debuggerReady = false;
        document.getElementById("debugger-status").textContent = error.message;
        document.getElementById("start-simulator").disabled = true;
    }
    updateSportRunCompatibilityButtons();
}

document.getElementById("start-debugger").addEventListener("click", async function () {
    document.getElementById("start-debugger").disabled = true;
    try {
        var response = await fetch("/api/debugger/start", { method: "POST" });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "启动调试器失败");
        }
        showStatus("正在启动调试器，请等待显示 script loaded。", "success");
    } catch (error) {
        showStatus(error.message, "error");
    }
    await refreshDebuggerStatus();
});

document.getElementById("stop-debugger").addEventListener("click", async function () {
    document.getElementById("stop-debugger").disabled = true;
    try {
        var response = await fetch("/api/debugger/stop", { method: "POST" });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "停止调试器失败");
        }
        showStatus("正在停止调试器。", "success");
    } catch (error) {
        showStatus(error.message, "error");
    }
    await refreshDebuggerStatus();
});

document.getElementById("release-debug-ports").addEventListener("click", async function () {
    var button = document.getElementById("release-debug-ports");
    button.disabled = true;
    try {
        var response = await fetch("/api/debugger/release-ports", { method: "POST" });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "释放调试端口失败");
        }
        if (result.killed.length > 0) {
            showStatus("已结束占用调试端口的 WMPFDebugger 进程。", "success");
        } else {
            showStatus("调试端口没有被占用。", "success");
        }
    } catch (error) {
        showStatus(error.message, "error");
    }
    button.disabled = false;
    await refreshDebuggerStatus();
});

document.getElementById("start-simulator").addEventListener("click", async function () {
    try {
        var route = currentRoute();
        var response = await fetch("/api/simulator/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ route: route })
        });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "启动失败");
        }
        runtimeSpeedDirty = false;
        showStatus("已提交路线，正在启动模拟程序。", "success");
        await refreshSimulatorStatus();
    } catch (error) {
        showStatus(error.message, "error");
    }
});

async function sendRuntimeControl(action, value) {
    controlBusy = true;
    updateRuntimeControls();
    try {
        var response = await fetch("/api/simulator/control", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: action, value: value })
        });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "运行参数调整失败");
        }
        runtimeSpeedDirty = false;
        showStatus(result.pending ? "设置已保存，等待小程序定位接口注入。" : "运行参数已生效。", "success");
        await refreshSimulatorStatus();
    } catch (error) {
        showStatus(error.message, "error");
    } finally {
        controlBusy = false;
        updateRuntimeControls();
    }
}

document.getElementById("apply-runtime-speed").addEventListener("click", function () {
    var speed = Number(runtimeSpeedInput.value);
    if (!Number.isFinite(speed) || speed < 1 || !jokeModeInput.checked && speed > 30) {
        showStatus(jokeModeInput.checked ? "运行速度需大于或等于 1 公里/小时。" :
            "运行速度需在 1 到 30 公里/小时之间；配速格式如 7:30。", "error");
        return;
    }
    sendRuntimeControl("setSpeedKmh", speed);
});

document.getElementById("decrease-laps").addEventListener("click", function () {
    if (simulatorControls && simulatorControls.repeatCount > 0) {
        sendRuntimeControl("setRepeatCount", simulatorControls.repeatCount - 1);
    }
});

document.getElementById("increase-laps").addEventListener("click", function () {
    if (simulatorControls && simulatorControls.repeatCount < 20) {
        sendRuntimeControl("setRepeatCount", simulatorControls.repeatCount + 1);
    }
});

document.getElementById("stop-simulator").addEventListener("click", async function () {
    try {
        var response = await fetch("/api/simulator/stop", { method: "POST" });
        var result = await response.json();
        if (!response.ok) {
            throw new Error(result.error || "停止失败");
        }
        runtimeSpeedDirty = false;
        showStatus("正在停止模拟程序。", "success");
        await refreshSimulatorStatus();
    } catch (error) {
        showStatus(error.message, "error");
    }
});

async function loadRoute() {
    try {
        var response = await fetch("/api/route");
        if (!response.ok) {
            throw new Error("读取已有路线失败");
        }
        var route = await response.json();
        routeConfig = route;
        displayRoute(route);
        document.getElementById("current-target").textContent = route.appId;
        showStatus(points.length ? "已载入上次保存的路线。" : "点击地图添加第一个路线点。", "");
    } catch (error) {
        showStatus(error.message, "error");
    }
}

function updateTargetButtons() {
    var running = simulatorRunning || targetSimulatorRunning;
    document.getElementById("target-app").disabled = targetBusy || running;
    document.getElementById("refresh-targets").disabled = targetBusy;
    document.getElementById("apply-target").disabled = targetBusy || running ||
        !routeConfig || !document.getElementById("target-app").value;
}

function syncTargetAppId(appId) {
    if (routeConfig) routeConfig.appId = appId;
    if (loadedRoute) loadedRoute.appId = appId;
    document.getElementById("current-target").textContent = appId;
}

async function applyTargetAppId(appId, automatic) {
    if (targetBusy || !routeConfig) return;
    targetBusy = true;
    updateTargetButtons();
    var status = document.getElementById("target-status");
    try {
        if (sportRunCompatibilityConnection && sportRunCompatibilityConnection.appId !== appId) {
            await sportRunCompatibilityConnection.stop();
            document.getElementById("sportrun-compat-status").textContent = "目标切换后，请重新启用移动设备模拟。";
        }
        var response = await fetch("/api/target", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ appId: appId })
        });
        var result = await response.json();
        if (!response.ok) throw new Error(result.error || "切换目标失败");
        // 只同步 ID，保留编辑器里尚未保存的路线点与速度设置。
        syncTargetAppId(result.appId);
        document.getElementById("target-app").value = result.appId;
        status.className = "status success";
        status.textContent = (automatic ? "已自动匹配：" : "已切换目标：") + result.appId + "。下次启动模拟时生效。";
    } catch (error) {
        status.className = "status error";
        status.textContent = error.message;
    } finally {
        targetBusy = false;
        updateTargetButtons();
    }
}

async function refreshTargets() {
    if (targetBusy) return;
    var status = document.getElementById("target-status");
    if (!debuggerReady) {
        status.className = "status";
        status.textContent = "请先启动调试器，再打开目标小程序。";
        return;
    }
    targetBusy = true;
    updateTargetButtons();
    var autoAppId = null;
    try {
        var response = await fetch("/api/targets");
        var result = await response.json();
        if (!response.ok) throw new Error(result.error || "读取目标列表失败");
        targetList = result.targets;
        targetSimulatorRunning = result.running;
        syncTargetAppId(result.appId);
        var select = document.getElementById("target-app");
        var signature = JSON.stringify(targetList);
        if (signature !== targetListSignature) {
            var selected = select.value;
            select.replaceChildren();
            var placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = targetList.length ? "请选择目标小程序" : "未发现运行中的小程序";
            select.appendChild(placeholder);
            targetList.forEach(function (target) {
                var option = document.createElement("option");
                option.value = target.appId;
                option.textContent = target.name ? target.name + " · " + target.appId : target.appId;
                select.appendChild(option);
            });
            var selectedExists = targetList.some(function (target) { return target.appId === selected; });
            select.value = selectedExists ? selected : result.appId;
            targetListSignature = signature;
        }
        status.className = "status";
        if (result.running || simulatorRunning) {
            status.textContent = "模拟正在运行，目标保持为 " + result.appId + "；切换前请先停止模拟。";
        } else if (targetList.length === 0) {
            status.textContent = "未发现已连接的小程序；请在调试器启动后重新打开小程序。";
        } else if (targetList.length > 1) {
            status.textContent = "检测到 " + targetList.length + " 个小程序，请选择目标并点击应用。";
        } else if (document.getElementById("auto-target").checked && routeConfig && targetList[0].appId !== result.appId) {
            autoAppId = targetList[0].appId;
        } else {
            status.textContent = "检测到 1 个小程序；当前保存目标为 " + result.appId + "。";
        }
    } catch (error) {
        status.className = "status error";
        status.textContent = error.message;
    } finally {
        targetBusy = false;
        updateTargetButtons();
    }
    if (autoAppId) await applyTargetAppId(autoAppId, true);
}

document.getElementById("auto-target").checked = window.localStorage.getItem("hare-auto-target") !== "0";
document.getElementById("auto-target").addEventListener("change", function () {
    window.localStorage.setItem("hare-auto-target", this.checked ? "1" : "0");
    refreshTargets();
});
document.getElementById("target-app").addEventListener("change", updateTargetButtons);
document.getElementById("refresh-targets").addEventListener("click", refreshTargets);
document.getElementById("apply-target").addEventListener("click", function () {
    applyTargetAppId(document.getElementById("target-app").value, false);
});

function getSportRunDeviceProfile() {
    // 这是一套一致的测试资料，不是从真实手机读取的硬件信息。
    // wx 返回值、渲染页面和原生请求头都使用它，避免多个接口互相矛盾。
    return {
        version: 4,
        fields: {
            platform: "android", brand: "Xiaomi", model: "Xiaomi",
            system: "Android 15", deviceType: "phone", version: "8.0.65",
            CPUType: "arm64-v8a", cpuType: "arm64-v8a",
            deviceAbi: "arm64-v8a", abi: "arm64-v8a",
            memorySize: 8192, benchmarkLevel: 50, pixelRatio: 3, devicePixelRatio: 3
        },
        navigatorPlatform: "Linux aarch64",
        hardwareConcurrency: 8,
        deviceMemory: 8,
        maxTouchPoints: 5,
        userAgent: "Mozilla/5.0 (Linux; Android 15; Xiaomi) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36 " +
            "MicroMessenger/8.0.65 NetType/WIFI Language/zh_CN MiniProgramEnv/android",
        userAgentMetadata: {
            brands: [{ brand: "Chromium", version: "150" }],
            platform: "Android", platformVersion: "15.0.0",
            architecture: "arm", bitness: "64", model: "Xiaomi", mobile: true
        }
    };
}

// 此函数通过 CDP 序列化后在 SportRun 运行时执行。
// 注入表达式同时携带上面的资料函数，不引用网页状态或 DOM。
function installSportRunCompatibility(enable) {
    var installed = globalThis.__hareSportRunCompatibility;
    if (!enable) {
        if (!installed) {
            return { ok: true, message: "移动设备模拟尚未启用。" };
        }
        installed.restore();
        return { ok: true, message: "已恢复原始设备环境。" };
    }
    var settings = getSportRunDeviceProfile();
    if (installed && installed.version === settings.version) {
        return { ok: true, apis: installed.apis, stats: installed.stats(), message: "移动设备模拟已启用。" };
    }
    if (typeof wx === "undefined") {
        return { ok: false, error: "未找到小程序的运行环境。" };
    }
    var app = null;
    try {
        if (typeof getApp === "function") app = getApp();
    } catch (error) {}
    var data = app && app.globalData;
    // 通用接管只依赖 wx 信息接口。旧的启动恢复逻辑单独保留在已知适配器中，
    // 不对其他小程序猜测 platformStatus 的含义或重放其生命周期。
    var legacyAdapter = !!(data && data.wxappname === "SportRun");
    // 旧版只接管 platform。升级时先恢复旧描述符，再安装统一资料，
    // 避免新旧包装层叠加；升级不会重放已执行过的 onLaunch。
    var upgrading = !!installed;
    if (installed) {
        installed.restore();
    }
    var profile = settings.fields;
    var userAgent = settings.userAgent;
    var syncNames = ["getSystemInfoSync", "getDeviceInfo", "getAppBaseInfo"];
    var asyncNames = ["getSystemInfo", "getSystemInfoAsync", "getRendererUserAgent"];
    var names = syncNames.concat(asyncNames);
    var originals = {};
    var originalFunctions = {};
    var cachedDescriptors = {};
    var calls = {};
    var skipped = [];
    var statusDescriptor = legacyAdapter ? Object.getOwnPropertyDescriptor(data, "platformStatus") : null;
    var replaceStatus = !!(statusDescriptor && statusDescriptor.configurable);
    for (var index = 0; index < names.length; index++) {
        var name = names[index];
        if (typeof wx[name] !== "function") {
            continue;
        }
        var descriptor = Object.getOwnPropertyDescriptor(wx, name);
        if (!descriptor || !descriptor.configurable) {
            skipped.push(name);
            continue;
        }
        originals[name] = descriptor;
        originalFunctions[name] = wx[name];
        calls[name] = 0;
    }
    if (Object.keys(originals).length === 0) {
        return { ok: false, error: "未发现可接管的设备信息接口，请进入小程序业务页面后重试。", skipped: skipped };
    }
    var profileKeys = Object.keys(profile);
    for (var fieldIndex = 0; fieldIndex < profileKeys.length; fieldIndex++) {
        var field = profileKeys[fieldIndex];
        var cached = data ? Object.getOwnPropertyDescriptor(data, field) : null;
        if (cached && !cached.configurable) {
            continue;
        }
        // 只接管业务已经缓存的设备字段，不向业务状态中添加无关属性。
        if (cached) {
            cachedDescriptors[field] = cached;
        }
    }
    var blocked = legacyAdapter && replaceStatus && data.platformStatus === 1 && !upgrading;
    if (blocked && typeof app.onLaunch !== "function") {
        return { ok: false, error: "启动流程已中断，且未找到可恢复的初始化入口。" };
    }
    function normalize(name, result) {
        if (!result || typeof result !== "object" ||
            typeof result.errMsg === "string" && result.errMsg.indexOf(":fail") !== -1) {
            return result;
        }
        var output = Object.assign({}, result);
        // 这是 PC 微信专属字段，安卓资料中不保留该字段。
        delete output.PCKernelVersion;
        if (name === "getAppBaseInfo") {
            output.version = profile.version;
            return output;
        }
        if (name === "getRendererUserAgent") {
            if (typeof output.userAgent === "string") {
                output.userAgent = userAgent;
            }
            return output;
        }
        output.platform = profile.platform;
        output.brand = profile.brand;
        output.model = profile.model;
        output.system = profile.system;
        for (var fieldIndex = 0; fieldIndex < profileKeys.length; fieldIndex++) {
            var key = profileKeys[fieldIndex];
            if (Object.prototype.hasOwnProperty.call(output, key)) {
                output[key] = profile[key];
            }
        }
        return output;
    }
    function makeReplacement(name) {
        var original = originalFunctions[name];
        return function () {
            calls[name]++;
            var args = Array.prototype.slice.call(arguments);
            if (asyncNames.indexOf(name) !== -1 && args[0] && typeof args[0] === "object") {
                var options = Object.assign({}, args[0]);
                // success 和 complete 都会收到设备信息，必须使用同一套资料。
                // 保留 fail 的原始行为，也不改调用者传入的 options 对象。
                ["success", "complete"].forEach(function (key) {
                    var callback = options[key];
                    if (typeof callback === "function") {
                        options[key] = function (result) {
                            return callback.call(this, normalize(name, result));
                        };
                    }
                });
                args[0] = options;
            }
            var result = original.apply(wx, args);
            // 新基础库可能以 Promise 返回异步信息；不把拒绝转换成成功。
            if (result && typeof result.then === "function") {
                return result.then(function (value) { return normalize(name, value); });
            }
            return asyncNames.indexOf(name) === -1 ? normalize(name, result) : result;
        };
    }
    function restore() {
        Object.keys(originals).forEach(function (name) {
            Object.defineProperty(wx, name, originals[name]);
        });
        if (replaceStatus) Object.defineProperty(data, "platformStatus", statusDescriptor);
        Object.keys(cachedDescriptors).forEach(function (key) {
            Object.defineProperty(data, key, cachedDescriptors[key]);
        });
        delete globalThis.__hareSportRunCompatibility;
    }
    try {
        Object.keys(originals).forEach(function (name) {
            // 微信原始 API 可能由 getter 提供，完整描述符留给 restore 使用。
            Object.defineProperty(wx, name, {
                configurable: true, enumerable: originals[name].enumerable,
                writable: true, value: makeReplacement(name)
            });
        });
        if (replaceStatus) {
            Object.defineProperty(data, "platformStatus", {
                configurable: true,
                enumerable: statusDescriptor.enumerable,
                get: function () { return 0; },
                set: function () {}
            });
        }
        Object.keys(cachedDescriptors).forEach(function (key) {
            Object.defineProperty(data, key, {
                configurable: true, enumerable: cachedDescriptors[key].enumerable,
                get: function () { return profile[key]; },
                set: function () {}
            });
        });
        globalThis.__hareSportRunCompatibility = {
            version: settings.version, restore: restore, apis: Object.keys(originals),
            stats: function () {
                var total = 0;
                Object.keys(calls).forEach(function (key) { total += calls[key]; });
                return { calls: Object.assign({}, calls), totalCalls: total, skipped: skipped.slice() };
            }
        };
        if (blocked) {
            // 原 onLaunch 在平台检查处提前 return，不能只把标记改成 0。
            // 仅首次恢复这一被中断的启动；重复启用会在函数入口直接返回。
            var options = typeof wx.getLaunchOptionsSync === "function" ? wx.getLaunchOptionsSync() : {};
            app.onLaunch(options);
        }
        var pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
        var page = pages.length ? pages[pages.length - 1] : null;
        // 仅关闭旧的前端平台弹窗，保留服务端返回的真实错误提示。
        if (legacyAdapter && page && page.data && page.data.errormodelmsg === "小程序环境异常" &&
            typeof page.selectComponent === "function") {
            var dialog = page.selectComponent("#errormodel");
            if (dialog && typeof dialog.hideAlertView === "function") {
                dialog.hideAlertView();
            }
        }
        if (blocked && page && typeof page.onShow === "function") {
            page.onShow();
        }
        return { ok: true, apis: Object.keys(originals), stats: globalThis.__hareSportRunCompatibility.stats(), message:
            "移动设备模拟已启用。" + (blocked ? "请等待小程序初始化。" :
            "请刷新小程序首页检查服务端结果。") };
    } catch (error) {
        restore();
        return { ok: false, error: "初始化恢复失败，已撤销补丁：" + error.message };
    }
}

function installSportRunRendererProfile(enable, settings) {
    if (typeof navigator === "undefined") {
        return { ok: true, skipped: true };
    }
    var installed = globalThis.__hareSportRunRendererProfile;
    if (!enable) {
        if (installed) {
            installed.restore();
        }
        return { ok: true };
    }
    if (installed && installed.version === settings.version) {
        return { ok: true };
    }
    if (installed) {
        installed.restore();
    }
    var saved = [];
    function replace(object, key, value) {
        var descriptor = Object.getOwnPropertyDescriptor(object, key);
        if (descriptor && !descriptor.configurable) {
            throw new Error(key + " 无法替换");
        }
        saved.push({ object: object, key: key, descriptor: descriptor });
        Object.defineProperty(object, key, {
            configurable: true, enumerable: descriptor ? descriptor.enumerable : true,
            get: function () { return value; }
        });
    }
    function restore() {
        // 原来从原型读取的属性需要删除覆盖项，而不是写回一个固定值。
        saved.forEach(function (item) {
            if (item.descriptor) {
                Object.defineProperty(item.object, item.key, item.descriptor);
            } else {
                delete item.object[item.key];
            }
        });
        delete globalThis.__hareSportRunRendererProfile;
    }
    try {
        replace(navigator, "platform", settings.navigatorPlatform);
        replace(navigator, "userAgent", settings.userAgent);
        replace(navigator, "appVersion", settings.userAgent.replace(/^Mozilla\//, ""));
        replace(navigator, "hardwareConcurrency", settings.hardwareConcurrency);
        replace(navigator, "deviceMemory", settings.deviceMemory);
        replace(navigator, "maxTouchPoints", settings.maxTouchPoints);
        if (Object.prototype.hasOwnProperty.call(globalThis, "devicePixelRatio")) {
            replace(globalThis, "devicePixelRatio", settings.fields.pixelRatio);
        }
        globalThis.__hareSportRunRendererProfile = { version: settings.version, restore: restore };
        return { ok: true };
    } catch (error) {
        restore();
        return { ok: false, error: error.message };
    }
}

function updateSportRunCompatibilityButtons() {
    var disabled = sportRunCompatibilityBusy || !debuggerReady;
    document.getElementById("enable-sportrun-compat").disabled = disabled;
    document.getElementById("restore-sportrun-compat").disabled = disabled;
}

async function applySportRunCompatibility(enable) {
    if (sportRunCompatibilityBusy) {
        return;
    }
    sportRunCompatibilityBusy = true;
    updateSportRunCompatibilityButtons();
    var status = document.getElementById("sportrun-compat-status");
    status.className = "status";
    status.textContent = "正在连接小程序…";
    var selectedAppId = routeConfig && routeConfig.appId;
    if (sportRunCompatibilityConnection) {
        var switchDeviceTarget = false;
        try {
            if (enable && sportRunCompatibilityConnection.appId === selectedAppId) {
                status.className = "status success";
                status.textContent = "移动设备模拟已启用，请保持本控制台打开。";
            } else {
                await sportRunCompatibilityConnection.stop();
                status.className = "status success";
                status.textContent = "已恢复原始设备环境。";
                switchDeviceTarget = enable;
            }
        } catch (error) {
            status.className = "status error";
            status.textContent = error.message;
        } finally {
            sportRunCompatibilityBusy = false;
            updateSportRunCompatibilityButtons();
        }
        if (!switchDeviceTarget) return;
        sportRunCompatibilityBusy = true;
        updateSportRunCompatibilityButtons();
    }
    if (!/^wx[a-f0-9]{16}$/.test(selectedAppId || "")) {
        sportRunCompatibilityBusy = false;
        updateSportRunCompatibilityButtons();
        status.className = "status error";
        status.textContent = "请先在目标小程序区域选择目标。";
        return;
    }
    // 复用本地调试器的 CDP 端口，独立于路线模拟，不会改动 appId 或路线。
    var socket = new WebSocket("ws://127.0.0.1:62000");
    var pending = new Map();
    var contexts = new Set();
    var sessionId = null;
    var settings = getSportRunDeviceProfile();
    var retained = false;
    var nativeApplied = false;
    var businessApplied = false;
    var scriptIdentifier = null;
    var monitorTimer = null;
    var monitorBusy = false;
    var connection = { stop: null, closing: false, appId: selectedAppId };
    var nextId = 100000000 + Math.floor(Math.random() * 500000000);
    function send(method, params, session) {
        return new Promise(function (resolve, reject) {
            if (socket.readyState !== WebSocket.OPEN) {
                reject(new Error("调试连接未打开"));
                return;
            }
            var id = ++nextId;
            var timer = setTimeout(function () {
                pending.delete(id);
                reject(new Error(method + " 响应超时"));
            }, 5000);
            pending.set(id, { resolve: resolve, reject: reject, timer: timer });
            var request = { id: id, method: method, params: params || {} };
            if (session) {
                request.sessionId = session;
            }
            socket.send(JSON.stringify(request));
        });
    }
    function rendererExpression(enabled) {
        return "(" + installSportRunRendererProfile.toString() + ")(" +
            JSON.stringify(enabled) + "," + JSON.stringify(settings) + ")";
    }
    function businessExpression(enabled) {
        return "(function(){" + getSportRunDeviceProfile.toString() +
            ";return (" + installSportRunCompatibility.toString() + ")(" +
            JSON.stringify(enabled) + ");})()";
    }
    async function applyRenderer(contextId, enabled) {
        var result = await send("Runtime.evaluate", {
            contextId: contextId, expression: rendererExpression(enabled), returnByValue: true
        }, sessionId);
        var value = result.result && result.result.value;
        if (result.exceptionDetails || !value || !value.ok) {
            throw new Error(value && value.error || "渲染页面资料接管失败");
        }
    }
    var deviceProbeExpression = "typeof wx !== 'undefined' && " +
        "['getSystemInfoSync','getSystemInfo','getSystemInfoAsync','getDeviceInfo','getAppBaseInfo','getRendererUserAgent']" +
        ".some(function(name){return typeof wx[name] === 'function';})";
    async function findDeviceContexts() {
        var result = [];
        for (var contextId of contexts) {
            if (connection.closing) break;
            var probe = await send("Runtime.evaluate", {
                contextId: contextId, expression: deviceProbeExpression, returnByValue: true
            }, sessionId);
            if (probe.result && probe.result.value === true) result.push(contextId);
        }
        return result;
    }
    async function installDeviceContexts(candidates) {
        var apis = new Set();
        var skipped = new Set();
        var total = 0;
        var failure = "未发现可接管的设备信息接口，请进入业务页面后重试。";
        for (var contextId of candidates) {
            if (connection.closing) break;
            var result = await send("Runtime.evaluate", {
                contextId: contextId, expression: businessExpression(true), returnByValue: true
            }, sessionId);
            var value = result.result && result.result.value;
            if (result.exceptionDetails || !value || !value.ok) {
                failure = value && value.error || "设备信息接口接管失败";
                continue;
            }
            businessApplied = true;
            (value.apis || []).forEach(function (name) { apis.add(name); });
            if (value.stats) {
                total += value.stats.totalCalls || 0;
                (value.stats.skipped || []).forEach(function (name) { skipped.add(name); });
            }
        }
        return { count: apis.size, calls: total, skipped: Array.from(skipped), error: failure };
    }
    function showDeviceStatus(summary) {
        status.className = "status success";
        status.textContent = "已接管 " + summary.count + " 类设备信息接口，" +
            (summary.calls ? "已响应 " + summary.calls + " 次调用。" : "等待小程序调用。") +
            "请保持本控制台打开。" + (summary.skipped.length ? "只读接口未接管：" + summary.skipped.join("、") : "");
    }
    async function monitorDeviceCalls() {
        if (monitorBusy || connection.closing) return;
        monitorBusy = true;
        try {
            // 业务上下文可能晚于渲染页面创建，周期检测也会接管随后出现的接口。
            var summary = await installDeviceContexts(await findDeviceContexts());
            if (connection.closing) return;
            if (summary.count) showDeviceStatus(summary);
            else {
                status.className = "status";
                status.textContent = "移动设备模拟已连接，正在等待业务页面的设备信息接口。";
            }
        } catch (error) {
            if (!connection.closing) {
                status.className = "status error";
                status.textContent = "设备接口检测失败：" + error.message;
            }
        } finally {
            monitorBusy = false;
        }
    }
    async function closeConnection(restore) {
        if (connection.closing) {
            return;
        }
        connection.closing = true;
        if (monitorTimer) clearInterval(monitorTimer);
        var errors = [];
        if (socket.readyState === WebSocket.OPEN && sessionId) {
            if (restore) {
                for (var contextId of contexts) {
                    try {
                        // 所有还存活的上下文一起恢复，包括异步创建的渲染页面。
                        var restored = await send("Runtime.evaluate", {
                            contextId: contextId,
                            expression: "(function(){" +
                                "if(globalThis.__hareSportRunCompatibility)globalThis.__hareSportRunCompatibility.restore();" +
                                "if(globalThis.__hareSportRunRendererProfile)globalThis.__hareSportRunRendererProfile.restore();" +
                                "return true;})()", returnByValue: true
                        }, sessionId);
                        if (restored.exceptionDetails) {
                            errors.push("部分页面属性恢复失败");
                        }
                    } catch (error) {
                        // 页面关闭后，其注入属性已随上下文销毁，无需再恢复。
                        if (!/context|target.*closed|session.*closed/i.test(error.message)) {
                            errors.push(error.message);
                        }
                    }
                }
            }
            if (scriptIdentifier) {
                try {
                    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptIdentifier }, sessionId);
                } catch (error) { errors.push("新页面注入规则清理失败：" + error.message); }
            }
            if (nativeApplied) {
                try {
                    // 空 UA 撤销此调试会话的原生覆盖；不是写一个伪造的 Windows UA。
                    await send("Network.setUserAgentOverride", { userAgent: "", platform: "", acceptLanguage: "" }, sessionId);
                } catch (error) { errors.push("原生 UA 恢复失败：" + error.message); }
            }
            try { await send("Target.detachFromTarget", { sessionId: sessionId }); } catch (error) {}
        }
        socket.close();
        if (sportRunCompatibilityConnection === connection) {
            sportRunCompatibilityConnection = null;
        }
        if (errors.length) {
            throw new Error(errors.join("；") + "。可关闭并重新打开小程序恢复原始环境。");
        }
    }
    connection.stop = function () { return closeConnection(true); };
    socket.addEventListener("message", function (event) {
        var message;
        try { message = JSON.parse(event.data); } catch (error) { return; }
        var callback = pending.get(message.id);
        if (callback) {
            pending.delete(message.id);
            clearTimeout(callback.timer);
            if (message.error) {
                callback.reject(new Error(message.error.message || "调试请求失败"));
            } else {
                callback.resolve(message.result);
            }
        }
        if (message.sessionId === sessionId && message.method === "Runtime.executionContextCreated") {
            contexts.add(message.params.context.id);
            if (retained && !connection.closing) {
                applyRenderer(message.params.context.id, true).catch(function (error) {
                    status.className = "status error";
                    status.textContent = "新页面接管失败：" + error.message;
                });
            }
        }
        if (message.sessionId === sessionId && message.method === "Runtime.executionContextDestroyed") {
            contexts.delete(message.params.executionContextId);
        }
        if (message.method === "Target.detachedFromTarget" && message.params &&
            message.params.sessionId === sessionId && retained && !connection.closing) {
            // 调试器仍在运行时，小程序自身也可能已关闭；此时不能继续显示接管成功。
            socket.close();
        }
    });
    socket.addEventListener("close", function () {
        if (monitorTimer) clearInterval(monitorTimer);
        pending.forEach(function (callback) {
            clearTimeout(callback.timer);
            callback.reject(new Error("调试连接已断开"));
        });
        pending.clear();
        if (!connection.closing && sportRunCompatibilityConnection === connection) {
            sportRunCompatibilityConnection = null;
            status.className = "status error";
            status.textContent = "调试连接已断开，资料接管已不完整；请重新启用或重开小程序。";
        }
    });
    try {
        await new Promise(function (resolve, reject) {
            var timer = setTimeout(function () { reject(new Error("连接调试器超时")); }, 5000);
            socket.addEventListener("open", function () { clearTimeout(timer); resolve(); }, { once: true });
            socket.addEventListener("error", function () {
                clearTimeout(timer);
                reject(new Error("无法连接调试器，请先启动 WMPFDebugger。"));
            }, { once: true });
        });
        var targets = await send("Target.getTargets");
        var target = targets.targetInfos.find(function (item) {
            return item.type === "page" && item.url.indexOf("/" + selectedAppId + "/") !== -1;
        });
        if (!target) {
            throw new Error("选定的小程序尚未连接调试器，请重新打开目标小程序或更新目标选择。");
        }
        var attached = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
        sessionId = attached.sessionId;
        await send("Runtime.enable", {}, sessionId);
        if (!enable) {
            nativeApplied = true;
            await closeConnection(true);
            status.className = "status success";
            status.textContent = "已恢复原始设备环境。";
            return;
        }
        var candidates = await findDeviceContexts();
        if (!candidates.length) throw new Error("尚未检测到设备信息接口，请进入目标小程序业务页面后重试。");
        if (enable) {
            // wx.request 的 UA 由 Chromium 网络层产生，改 JS 返回值并不能替换它。
            // 必须在可能恢复 onLaunch、触发请求之前设置原生 UA 和 Client Hints。
            await send("Network.setUserAgentOverride", {
                userAgent: settings.userAgent, platform: settings.navigatorPlatform,
                acceptLanguage: "zh-CN,zh", userAgentMetadata: settings.userAgentMetadata
            }, sessionId);
            nativeApplied = true;
            var script = await send("Page.addScriptToEvaluateOnNewDocument", {
                source: rendererExpression(true)
            }, sessionId);
            scriptIdentifier = script.identifier;
        } else {
            // 网页刷新后没有旧连接句柄，也允许清理小程序中的剩余 JS 补丁。
            await send("Network.setUserAgentOverride", { userAgent: "", platform: "", acceptLanguage: "" }, sessionId);
        }
        for (var rendererContextId of contexts) {
            await applyRenderer(rendererContextId, enable);
        }
        var summary = await installDeviceContexts(candidates);
        if (!summary.count) throw new Error(summary.error);
        status.className = "status success";
        if (enable) {
            // 原生覆盖随调试会话存在，不能在函数结束时立即 detach。
            retained = true;
            sportRunCompatibilityConnection = connection;
            showDeviceStatus(summary);
            monitorTimer = setInterval(monitorDeviceCalls, 1500);
        } else {
            status.textContent = "已恢复原始设备环境。";
        }
    } catch (error) {
        status.className = "status error";
        status.textContent = error.message;
    } finally {
        if (!retained) {
            try {
                await closeConnection(businessApplied || nativeApplied);
            } catch (error) {
                status.className = "status error";
                status.textContent += "；" + error.message;
            }
        }
        sportRunCompatibilityBusy = false;
        updateSportRunCompatibilityButtons();
    }
}

document.getElementById("enable-sportrun-compat").addEventListener("click", function () {
    applySportRunCompatibility(true);
});
document.getElementById("restore-sportrun-compat").addEventListener("click", function () {
    applySportRunCompatibility(false);
});

loadRoute();
refreshDebuggerStatus();
refreshSimulatorStatus();
setInterval(refreshDebuggerStatus, 2000);
setInterval(refreshSimulatorStatus, 1000);
setInterval(refreshTargets, 3000);
