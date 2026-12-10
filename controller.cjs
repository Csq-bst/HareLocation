const fs = require("node:fs");
const path = require("node:path");
if (Number(process.versions.node.split(".")[0]) < 22) {
    console.error("需要 Node.js 22 或以上版本；请先运行 Setup.ps1 检查环境。");
    process.exit(1);
}
const WebSocket = require("./WMPFDebugger/node_modules/ws");
const coordtransform = require("./vendor/coordtransform.js");

const mode = process.argv[2];
const routePath = process.argv[3] ? path.resolve(process.argv[3]) : path.join(__dirname, "route.json");
const route = JSON.parse(fs.readFileSync(routePath, "utf8"));
const injectionRoute = JSON.parse(JSON.stringify(route));
if (mode === "--run") {
    const markerPath = path.join(__dirname, "simulated-location.png");
    injectionRoute.mapMarkerIcon = "data:image/png;base64," + fs.readFileSync(markerPath).toString("base64");
}
if (Array.isArray(injectionRoute.points)) {
    for (let index = 0; index < injectionRoute.points.length; index++) {
        const point = injectionRoute.points[index];
        const wgs84 = coordtransform.gcj02towgs84(point.longitude, point.latitude);
        point.wgs84Latitude = wgs84[1];
        point.wgs84Longitude = wgs84[0];
    }
}

if (mode !== "--probe" && mode !== "--run") {
    console.error("用法：node controller.cjs --probe 或 node controller.cjs --run");
    process.exit(1);
}

if (!/^wx[a-f0-9]+$/i.test(route.appId)) {
    console.error("route.json 中的 appId 无效");
    process.exit(1);
}

if (mode === "--run") {
    if (!Array.isArray(route.points) || route.points.length < 2) {
        console.error("先在 route.json 中填写至少两个路线点");
        process.exit(1);
    }
    if (!Number.isInteger(route.intervalMs) || route.intervalMs < 250 || route.intervalMs > 10000) {
        console.error("intervalMs 应为 250 到 10000 之间的整数");
        process.exit(1);
    }
    for (let index = 0; index < route.points.length; index++) {
        const point = route.points[index];
        if (!Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
            !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
            !Number.isFinite(point.timeSec) || point.timeSec < 0) {
            console.error("路线点 " + index + " 的坐标或 timeSec 无效");
            process.exit(1);
        }
        if (index === 0 && point.timeSec !== 0) {
            console.error("第一个路线点的 timeSec 必须为 0");
            process.exit(1);
        }
        if (index > 0 && point.timeSec <= route.points[index - 1].timeSec) {
            console.error("路线点的 timeSec 必须逐个递增");
            process.exit(1);
        }
    }
    const repeats = route.repeatCount === undefined ? 0 : route.repeatCount;
    if (route.closedLoop !== undefined && typeof route.closedLoop !== "boolean") {
        console.error("closedLoop 必须为布尔值");
        process.exit(1);
    }
    if (!Number.isInteger(repeats) || repeats < 0 || repeats > 20 ||
        repeats > 0 && route.closedLoop !== true) {
        console.error("追加重复次数无效；只有闭合路线可重复 0 到 20 次");
        process.exit(1);
    }
    if (route.closedLoop === true) {
        const first = route.points[0];
        const last = route.points[route.points.length - 1];
        const northMeters = (last.latitude - first.latitude) * 111000;
        const eastMeters = (last.longitude - first.longitude) * 111000 * Math.cos(first.latitude * Math.PI / 180);
        if (Math.sqrt(northMeters * northMeters + eastMeters * eastMeters) > 2) {
            console.error("闭合路线的末点必须回到起点");
            process.exit(1);
        }
    }
}

const shimSource = mode === "--run"
    ? fs.readFileSync(path.join(__dirname, "shim.js"), "utf8")
    : null;
const socket = new WebSocket("ws://127.0.0.1:62000");
const pending = new Map();
const installedContexts = new Set();
const checkedContexts = new Set();
const lastInitialCalls = new Map();
let lastMapMarkerCount = null;
let nextId = 800000000;
let targetId = null;
let sessionId = null;
let scanTimer = null;
let statsTimer = null;
let stopping = false;

function send(method, params, session, callback) {
    if (socket.readyState !== WebSocket.OPEN) {
        return;
    }
    nextId++;
    const command = { id: nextId, method: method, params: params || {} };
    if (session) {
        command.sessionId = session;
    }
    if (callback) {
        pending.set(nextId, callback);
    }
    socket.send(JSON.stringify(command));
}

function checkContext(context) {
    if (stopping) {
        return;
    }
    if (!context.auxData || context.auxData.isDefault !== true) {
        return;
    }
    if (checkedContexts.has(context.id)) {
        return;
    }
    checkedContexts.add(context.id);

    const expression = "JSON.stringify({wxType:typeof wx,startType:typeof wx==='undefined'?'':typeof wx.startLocationUpdate,onType:typeof wx==='undefined'?'':typeof wx.onLocationChange})";
    send("Runtime.evaluate", {
        contextId: context.id,
        expression: expression,
        returnByValue: true
    }, sessionId, function (message) {
        if (stopping) {
            return;
        }
        const rawValue = message.result && message.result.result && message.result.result.value;
        if (!rawValue) {
            return;
        }
        const value = JSON.parse(rawValue);
        if (value.wxType !== "object" || value.startType !== "function" || value.onType !== "function") {
            return;
        }
        console.log("找到小程序定位上下文，ID=" + context.id);
        if (mode === "--probe") {
            console.log("已确认 wx.startLocationUpdate 和 wx.onLocationChange 可见");
            return;
        }
        const injection = "(" + shimSource + ")(" + JSON.stringify(injectionRoute) + ")";
        send("Runtime.evaluate", {
            contextId: context.id,
            expression: injection,
            returnByValue: true
        }, sessionId, function (result) {
            if (result.error || result.result && result.result.exceptionDetails) {
                console.error("注入失败：" + JSON.stringify(result.error || result.result.exceptionDetails));
                return;
            }
            const status = result.result && result.result.result && result.result.result.value;
            console.log("上下文 " + context.id + "：" + status);
            if (status === "location shim installed") {
                installedContexts.add(context.id);
                // 注入请求在路上时也可能收到网页控制命令；这里补齐最新设置。
                if (typeof injectionRoute.speedKmh === "number") {
                    send("Runtime.evaluate", {
                        contextId: context.id,
                        expression: "globalThis.__locationShim.setSpeedKmh(" +
                            JSON.stringify(injectionRoute.speedKmh) + ")"
                    }, sessionId);
                }
                if (injectionRoute.closedLoop === true) {
                    send("Runtime.evaluate", {
                        contextId: context.id,
                        expression: "globalThis.__locationShim.setRepeatCount(" +
                            JSON.stringify(injectionRoute.repeatCount || 0) + ")"
                    }, sessionId);
                }
                console.log("首点预定位已启用（路线 GCJ-02）：" + route.points[0].latitude + ", " + route.points[0].longitude);
                if (stopping) {
                    send("Runtime.evaluate", {
                        contextId: context.id,
                        expression: "globalThis.__locationShim && globalThis.__locationShim.restore()"
                    }, sessionId);
                }
            }
        });
    });
}

function attach(target) {
    if (stopping) {
        return;
    }
    if (targetId === target.targetId) {
        return;
    }
    targetId = target.targetId;
    sessionId = null;
    checkedContexts.clear();
    installedContexts.clear();
    lastInitialCalls.clear();
    lastMapMarkerCount = null;
    send("Target.attachToTarget", {
        targetId: targetId,
        flatten: true
    }, null, function (result) {
        if (result.error || !result.result || !result.result.sessionId) {
            console.error("连接小程序失败：" + JSON.stringify(result.error));
            targetId = null;
            return;
        }
        sessionId = result.result.sessionId;
        console.log("已连接小程序：" + route.appId);
        send("Runtime.enable", {}, sessionId, function (enabled) {
            if (enabled.error) {
                console.error("启用运行时检查失败：" + JSON.stringify(enabled.error));
            }
        });
    });
}

function scan() {
    if (stopping) {
        return;
    }
    send("Target.getTargets", {}, null, function (message) {
        if (stopping) {
            return;
        }
        const list = message.result && message.result.targetInfos;
        if (!list) {
            return;
        }
        let found = null;
        for (let index = 0; index < list.length; index++) {
            const target = list[index];
            if (target.type === "page" && target.url.indexOf("/" + route.appId + "/") !== -1) {
                found = target;
                break;
            }
        }
        if (!found) {
            targetId = null;
            sessionId = null;
            checkedContexts.clear();
            installedContexts.clear();
            lastMapMarkerCount = null;
            return;
        }
        attach(found);
    });
}

function pollLocationStats() {
    if (stopping || !sessionId) {
        return;
    }
    for (const contextId of installedContexts) {
        send("Runtime.evaluate", {
            contextId: contextId,
            expression: "JSON.stringify(globalThis.__locationShim && globalThis.__locationShim.stats())",
            returnByValue: true
        }, sessionId, function (message) {
            const rawValue = message.result && message.result.result && message.result.result.value;
            if (!rawValue) {
                return;
            }
            let value;
            try {
                value = JSON.parse(rawValue);
            } catch (error) {
                return;
            }
            if (!value) {
                return;
            }
            const previous = lastInitialCalls.get(contextId) || 0;
            if (value.initialGetLocationCalls > previous) {
                console.log("已拦截开始前的 getLocation：" + value.initialGetLocationCalls +
                    " 次，按 " + value.lastInitialType + " 返回路线首点");
                lastInitialCalls.set(contextId, value.initialGetLocationCalls);
            }
            if (value.mapMarkerCount !== lastMapMarkerCount) {
                if (value.mapMarkerCount > 0) {
                    console.log("已在小程序地图叠加橙色模拟点；原生蓝点仍显示系统位置");
                }
                lastMapMarkerCount = value.mapMarkerCount;
            }
            if (process.send) {
                process.send({ type: "simulatorStats", stats: value });
            }
        });
    }
}

function reportControl(requestId, ok, error, pending) {
    if (process.send) {
        process.send({ type: "controlResult", requestId: requestId, ok: ok, error: error, pending: pending === true });
    }
}

function applyControl(message) {
    if (!message || message.type !== "control") {
        return;
    }
    const action = message.action;
    const value = message.value;
    if (action === "setSpeedKmh") {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 1 ||
            injectionRoute.jokeMode !== true && value > 30) {
            reportControl(message.requestId, false, injectionRoute.jokeMode === true ?
                "速度需大于或等于 1 公里/小时" : "速度需在 1 到 30 公里/小时之间");
            return;
        }
        injectionRoute.speedKmh = value;
    } else if (action === "setRepeatCount") {
        if (injectionRoute.closedLoop !== true || !Number.isInteger(value) || value < 0 || value > 20) {
            reportControl(message.requestId, false, "只有闭合路线可追加 0 到 20 次");
            return;
        }
        injectionRoute.repeatCount = value;
    } else {
        reportControl(message.requestId, false, "未知控制命令");
        return;
    }

    if (installedContexts.size === 0) {
        reportControl(message.requestId, true, null, true);
        return;
    }
    let remaining = installedContexts.size;
    let firstError = null;
    for (const contextId of installedContexts) {
        const expression = "JSON.stringify(globalThis.__locationShim && globalThis.__locationShim[" +
            JSON.stringify(action) + "](" + JSON.stringify(value) + "))";
        send("Runtime.evaluate", {
            contextId: contextId,
            expression: expression,
            returnByValue: true
        }, sessionId, function (result) {
            const rawValue = result.result && result.result.result && result.result.result.value;
            let applied = null;
            try {
                applied = JSON.parse(rawValue);
            } catch (error) {
                firstError = firstError || "无法读取定位控制结果";
            }
            if (result.error || !applied || applied.ok !== true) {
                firstError = firstError || applied && applied.error || "定位控制未生效";
            }
            remaining--;
            if (remaining === 0) {
                reportControl(message.requestId, firstError === null, firstError);
            }
        });
    }
}

socket.on("open", function () {
    console.log("已连接 WMPFDebugger；等待小程序运行");
    send("Target.setDiscoverTargets", { discover: true }, null, function (result) {
        if (result.error) {
            console.log("目标事件订阅不可用，继续使用定时查找");
        }
    });
    scan();
    scanTimer = setInterval(scan, 1000);
    statsTimer = setInterval(pollLocationStats, 1000);
});

socket.on("message", function (raw) {
    let message;
    try {
        message = JSON.parse(raw.toString());
    } catch (error) {
        return;
    }
    if (message.id && pending.has(message.id)) {
        const callback = pending.get(message.id);
        pending.delete(message.id);
        callback(message);
    }
    if (message.method === "Target.targetCreated" || message.method === "Target.targetInfoChanged") {
        const info = message.params && message.params.targetInfo;
        if (info && info.type === "page" && info.url.indexOf("/" + route.appId + "/") !== -1) {
            attach(info);
        }
    }
    if (message.sessionId === sessionId && message.method === "Runtime.executionContextCreated") {
        checkContext(message.params.context);
    }
    if (message.sessionId === sessionId && message.method === "Runtime.executionContextDestroyed") {
        checkedContexts.delete(message.params.executionContextId);
        installedContexts.delete(message.params.executionContextId);
        lastInitialCalls.delete(message.params.executionContextId);
    }
});

socket.on("error", function (error) {
    console.error("连接失败：" + error.message + "；请先启动 WMPFDebugger");
});

socket.on("close", function () {
    if (!stopping) {
        console.error("WMPFDebugger 调试连接已断开");
        process.exit(1);
    }
});

function stopController() {
    if (stopping) {
        return;
    }
    stopping = true;
    if (scanTimer) {
        clearInterval(scanTimer);
    }
    if (statsTimer) {
        clearInterval(statsTimer);
    }
    for (const contextId of installedContexts) {
        send("Runtime.evaluate", {
            contextId: contextId,
            expression: "globalThis.__locationShim && globalThis.__locationShim.restore()"
        }, sessionId);
    }
    setTimeout(function () {
        socket.close();
        process.exit(0);
    }, 500);
}

process.on("SIGINT", stopController);
process.on("message", function (message) {
    if (message === "stop") {
        stopController();
        return;
    }
    applyControl(message);
});
process.on("disconnect", stopController);
