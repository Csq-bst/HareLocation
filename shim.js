function installLocationShim(config) {
    if (typeof wx === "undefined") {
        return "wx is unavailable";
    }

    if (globalThis.__locationShim && globalThis.__locationShim.restore) {
        globalThis.__locationShim.restore();
    }

    var points = config.points;
    var listeners = [];
    var originals = {};
    var timer = null;
    var startTime = null;
    var lastWallTime = null;
    var routeSeconds = 0;
    var intervalMs = config.intervalMs || 1000;
    var closedLoop = config.closedLoop === true;
    var jokeMode = config.jokeMode === true;
    var repeatCount = closedLoop ? (config.repeatCount || 0) : 0;
    var lapDuration = points[points.length - 1].timeSec;
    var lapDistance = 0;
    var baseSpeedKmh = 1;
    var speedKmh = 1;
    var speedMultiplier = 1;
    var getLocationCalls = 0;
    var initialGetLocationCalls = 0;
    var lastInitialType = null;
    var updateType = "gcj02";
    var mapMarkerId = 999999;
    var mapComponents = [];
    var names = [
        "getLocation", "startLocationUpdate", "startLocationUpdateBackground",
        "stopLocationUpdate", "onLocationChange", "offLocationChange"
    ];

    function distanceMeters(first, second) {
        var radius = 6371000;
        var lat1 = first.latitude * Math.PI / 180;
        var lat2 = second.latitude * Math.PI / 180;
        var deltaLat = (second.latitude - first.latitude) * Math.PI / 180;
        var deltaLon = (second.longitude - first.longitude) * Math.PI / 180;
        var value = Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2);
        value += Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) * Math.sin(deltaLon / 2);
        return 2 * radius * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
    }

    for (var segment = 1; segment < points.length; segment++) {
        lapDistance += distanceMeters(points[segment - 1], points[segment]);
    }
    if (lapDuration > 0 && lapDistance > 0) {
        baseSpeedKmh = lapDistance / lapDuration * 3.6;
    }
    if (typeof config.speedKmh === "number" && isFinite(config.speedKmh) &&
        config.speedKmh >= 1 && (jokeMode || config.speedKmh <= 30)) {
        speedKmh = config.speedKmh;
    } else {
        speedKmh = baseSpeedKmh;
    }
    speedMultiplier = speedKmh / baseSpeedKmh;

    function advanceClock() {
        if (startTime === null) {
            return;
        }
        var now = Date.now();
        // 路线时间独立于墙上时间。调速前先结算旧速度，位置便不会跳回起点。
        routeSeconds += (now - lastWallTime) / 1000 * speedMultiplier;
        lastWallTime = now;
        var maximum = lapDuration * (repeatCount + 1);
        routeSeconds = Math.min(routeSeconds, maximum);
    }

    function currentLocation(type) {
        advanceClock();
        var elapsed = routeSeconds;
        var totalDuration = lapDuration * (repeatCount + 1);
        var finished = startTime !== null && routeSeconds >= totalDuration;
        if (closedLoop && lapDuration > 0) {
            if (!finished) {
                elapsed = elapsed % lapDuration;
            } else {
                elapsed = lapDuration;
            }
        }
        var index = 0;
        while (index + 1 < points.length && points[index + 1].timeSec <= elapsed) {
            index++;
        }

        var first = points[index];
        var second = points[Math.min(index + 1, points.length - 1)];
        var useWgs84 = type === "wgs84";
        var firstLatitude = useWgs84 ? first.wgs84Latitude : first.latitude;
        var firstLongitude = useWgs84 ? first.wgs84Longitude : first.longitude;
        var secondLatitude = useWgs84 ? second.wgs84Latitude : second.latitude;
        var secondLongitude = useWgs84 ? second.wgs84Longitude : second.longitude;
        var duration = second.timeSec - first.timeSec;
        var fraction = duration > 0 ? (elapsed - first.timeSec) / duration : 0;
        fraction = Math.max(0, Math.min(1, fraction));
        var speed = duration > 0 ? distanceMeters(first, second) / duration * speedMultiplier : 0;
        if (startTime === null || finished || index === points.length - 1) {
            speed = 0;
        }

        return {
            latitude: firstLatitude + (secondLatitude - firstLatitude) * fraction,
            longitude: firstLongitude + (secondLongitude - firstLongitude) * fraction,
            speed: speed,
            accuracy: 5,
            altitude: 0,
            verticalAccuracy: 5,
            horizontalAccuracy: 5,
            errMsg: "getLocation:ok"
        };
    }

    function emitLocation() {
        var location = currentLocation(updateType);
        syncMapMarkers();
        var copy = listeners.slice();
        for (var index = 0; index < copy.length; index++) {
            try {
                copy[index](location);
            } catch (error) {
                // A listener error must not stop later location updates.
            }
        }
    }

    function updateMapComponent(component, location) {
        var existingIndex = -1;
        for (var index = 0; index < component.markers.length; index++) {
            if (component.markers[index].id === mapMarkerId) {
                existingIndex = index;
                break;
            }
        }
        // 不覆盖小程序自己使用的同 ID 标记。
        if (existingIndex !== -1 && component.markers[existingIndex].iconPath !== config.mapMarkerIcon) {
            return false;
        }
        var marker = {
            id: mapMarkerId,
            latitude: location.latitude,
            longitude: location.longitude,
            title: "模拟位置",
            iconPath: config.mapMarkerIcon,
            width: 28,
            height: 28,
            anchor: { x: 0.5, y: 0.5 }
        };
        if (existingIndex !== -1) {
            var previous = component.markers[existingIndex];
            if (previous.latitude === marker.latitude && previous.longitude === marker.longitude) {
                return true;
            }
            var updated = component.markers.slice();
            updated[existingIndex] = marker;
            component.markers = updated;
        } else {
            component.markers = component.markers.concat([marker]);
        }
        if (mapComponents.indexOf(component) === -1) {
            mapComponents.push(component);
        }
        return true;
    }

    function syncMapMarkers() {
        if (!config.mapMarkerIcon || typeof getCurrentPages !== "function") {
            return 0;
        }
        var pages = getCurrentPages();
        if (!pages.length || !pages[pages.length - 1].$vm) {
            return 0;
        }
        var location = currentLocation("gcj02");
        var pending = [pages[pages.length - 1].$vm];
        var count = 0;
        while (pending.length) {
            var component = pending.pop();
            // 当前小程序的路线地图组件拥有 markers、mapCtx 和 _drawLineEndpoint。
            // 只匹配这一结构，避免改动页面上其他地图或其他小程序。
            if (Array.isArray(component.markers) && component.mapCtx &&
                typeof component._drawLineEndpoint === "function") {
                try {
                    if (updateMapComponent(component, location)) {
                        count++;
                    }
                } catch (error) {
                    // 地图卸载期间可能无法写入；下一次状态轮询会重试。
                }
            }
            var children = component.$children || [];
            for (var childIndex = 0; childIndex < children.length; childIndex++) {
                pending.push(children[childIndex]);
            }
        }
        return count;
    }

    function restoreMapMarkers() {
        for (var index = 0; index < mapComponents.length; index++) {
            var component = mapComponents[index];
            if (!Array.isArray(component.markers)) {
                continue;
            }
            try {
                component.markers = component.markers.filter(function (marker) {
                    return marker.id !== mapMarkerId || marker.iconPath !== config.mapMarkerIcon;
                });
            } catch (error) {
                // 页面已经销毁时无需再清理它的标记。
            }
        }
        mapComponents = [];
    }

    function resolveCall(options, method, result) {
        var value = result || { errMsg: method + ":ok" };
        setTimeout(function () {
            if (options && typeof options.success === "function") {
                options.success(value);
            }
            if (options && typeof options.complete === "function") {
                options.complete(value);
            }
        }, 0);
        return Promise.resolve(value);
    }

    function startUpdates(options, method) {
        updateType = options && options.type === "wgs84" ? "wgs84" : "gcj02";
        if (startTime === null) {
            startTime = Date.now();
            lastWallTime = startTime;
            routeSeconds = 0;
        }
        if (timer === null) {
            timer = setInterval(emitLocation, intervalMs);
        }
        setTimeout(emitLocation, 100);
        return resolveCall(options, method);
    }

    var replacements = {
        getLocation: function (options) {
            var type = options && options.type === "gcj02" ? "gcj02" : "wgs84";
            getLocationCalls++;
            if (startTime === null) {
                initialGetLocationCalls++;
                lastInitialType = type;
            }
            return resolveCall(options, "getLocation", currentLocation(type));
        },
        startLocationUpdate: function (options) {
            return startUpdates(options, "startLocationUpdate");
        },
        startLocationUpdateBackground: function (options) {
            return startUpdates(options, "startLocationUpdateBackground");
        },
        stopLocationUpdate: function (options) {
            if (timer !== null) {
                clearInterval(timer);
                timer = null;
            }
            startTime = null;
            lastWallTime = null;
            routeSeconds = 0;
            return resolveCall(options, "stopLocationUpdate");
        },
        onLocationChange: function (listener) {
            if (typeof listener === "function" && listeners.indexOf(listener) === -1) {
                listeners.push(listener);
            }
        },
        offLocationChange: function (listener) {
            if (typeof listener !== "function") {
                listeners = [];
                return;
            }
            var index = listeners.indexOf(listener);
            if (index !== -1) {
                listeners.splice(index, 1);
            }
        }
    };

    for (var index = 0; index < names.length; index++) {
        var name = names[index];
        var descriptor = Object.getOwnPropertyDescriptor(wx, name);
        if (descriptor && descriptor.configurable === false) {
            return name + " cannot be replaced";
        }
        originals[name] = descriptor;
    }

    for (var item = 0; item < names.length; item++) {
        var key = names[item];
        Object.defineProperty(wx, key, {
            configurable: true,
            enumerable: true,
            writable: true,
            value: replacements[key]
        });
    }

    globalThis.__locationShim = {
        setSpeedKmh: function (value) {
            if (typeof value !== "number" || !isFinite(value) || value < 1 ||
                !jokeMode && value > 30) {
                return { ok: false, error: jokeMode ?
                    "速度需大于或等于 1 公里/小时" : "速度需在 1 到 30 公里/小时之间" };
            }
            advanceClock();
            speedKmh = value;
            speedMultiplier = speedKmh / baseSpeedKmh;
            return { ok: true, speedKmh: speedKmh };
        },
        setRepeatCount: function (value) {
            if (!closedLoop || !Number.isInteger(value) || value < 0 || value > 20) {
                return { ok: false, error: "只有闭合路线可追加 0 到 20 次" };
            }
            advanceClock();
            repeatCount = value;
            routeSeconds = Math.min(routeSeconds, lapDuration * (repeatCount + 1));
            return { ok: true, repeatCount: repeatCount };
        },
        stats: function () {
            // 当前坐标与小程序读取的坐标使用同一套插值逻辑。网页底图使用 WGS84。
            var location = currentLocation("wgs84");
            var mapMarkerCount = syncMapMarkers();
            return {
                getLocationCalls: getLocationCalls,
                initialGetLocationCalls: initialGetLocationCalls,
                lastInitialType: lastInitialType,
                firstLatitude: points[0].latitude,
                firstLongitude: points[0].longitude,
                currentLatitude: location.latitude,
                currentLongitude: location.longitude,
                mapMarkerCount: mapMarkerCount,
                closedLoop: closedLoop,
                repeatCount: repeatCount,
                speedKmh: speedKmh,
                routeSeconds: routeSeconds,
                totalRouteSeconds: lapDuration * (repeatCount + 1),
                completedLaps: lapDuration > 0 ? Math.min(repeatCount + 1, Math.floor(routeSeconds / lapDuration)) : 0,
                updatesStarted: startTime !== null
            };
        },
        restore: function () {
            if (timer !== null) {
                clearInterval(timer);
                timer = null;
            }
            restoreMapMarkers();
            for (var position = 0; position < names.length; position++) {
                var originalName = names[position];
                if (originals[originalName]) {
                    Object.defineProperty(wx, originalName, originals[originalName]);
                } else {
                    delete wx[originalName];
                }
            }
            delete globalThis.__locationShim;
        }
    };
    syncMapMarkers();
    return "location shim installed";
}
