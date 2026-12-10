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
var simulatorRunning = false;
var debuggerRunning = false;
var debuggerReady = false;
var debuggerManaged = false;
var simulatorControls = null;
var controlBusy = false;
var runtimeSpeedDirty = false;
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
        showStatus(points.length ? "已载入上次保存的路线。" : "点击地图添加第一个路线点。", "");
    } catch (error) {
        showStatus(error.message, "error");
    }
}

loadRoute();
refreshDebuggerStatus();
refreshSimulatorStatus();
setInterval(refreshDebuggerStatus, 2000);
setInterval(refreshSimulatorStatus, 1000);
