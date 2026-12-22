const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const net = require("node:net");
const targetTools = require("./targets.cjs");

if (Number(process.versions.node.split(".")[0]) < 22) {
    console.error("需要 Node.js 22 或以上版本；请先运行 Setup.ps1 检查环境。");
    process.exit(1);
}

const host = "127.0.0.1";
const port = 8766;
const projectPath = path.join(__dirname, "WMPFDebugger");
const routePath = path.join(__dirname, "route.json");
const routeExamplePath = path.join(__dirname, "route.example.json");
const activeRoutePath = path.join(__dirname, "active-route.json");
const portableNodePath = path.join(projectPath, ".runtime", "node-v22.23.5-win-x64", "node.exe");
const nodePath = fs.existsSync(portableNodePath) ? portableNodePath : process.execPath;
const debuggerEntryPath = path.join(projectPath, "src", "index.ts");

// 首次从源码启动时创建本地路线；示例文件不含个人路线。
if (!fs.existsSync(routePath)) {
    fs.copyFileSync(routeExamplePath, routePath);
}
let debuggerProcess = null;
let debuggerStarting = false;
let debuggerReady = false;
let debuggerState = "未启动";
let debuggerLogs = [];
let debuggerStopTimer = null;
let debuggerPortReleaseBusy = false;
let simulator = null;
let simulatorState = "未启动";
let simulatorLogs = [];
let simulatorControls = null;
let simulatorStats = null;
let nextControlId = 0;
const pendingControls = new Map();
const files = {
    "/": ["editor.html", "text/html; charset=utf-8"],
    "/editor.css": ["editor.css", "text/css; charset=utf-8"],
    "/editor.js": ["editor.js", "text/javascript; charset=utf-8"],
    "/preset-routes.js": ["preset-routes.js", "text/javascript; charset=utf-8"],
    "/gallery.js": ["gallery.js", "text/javascript; charset=utf-8"],
    "/picture/hare-1.jpg": ["PIcture/微信图片_20261208233609_180_545.jpg", "image/jpeg"],
    "/picture/hare-2.png": ["PIcture/微信图片_20261208233607_179_545.png", "image/png"],
    "/picture/hare-3.png": ["PIcture/微信图片_20261208233602_178_545.png", "image/png"],
    "/vendor/leaflet.js": ["vendor/leaflet.js", "text/javascript; charset=utf-8"],
    "/vendor/leaflet.css": ["vendor/leaflet.css", "text/css; charset=utf-8"],
    "/vendor/coordtransform.js": ["vendor/coordtransform.js", "text/javascript; charset=utf-8"]
};

function sendJson(response, status, value) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
}

function readRunningTargets() {
    // 依赖安装前也可以打开编辑器；只在使用发现功能时加载 ws。
    const WebSocket = require(path.join(projectPath, "node_modules", "ws"));
    return targetTools.discoverTargets(WebSocket);
}

async function listTargets(response) {
    try {
        const targets = await readRunningTargets();
        const route = JSON.parse(fs.readFileSync(routePath, "utf8"));
        sendJson(response, 200, { targets: targets, appId: route.appId, running: simulator !== null });
    } catch (error) {
        sendJson(response, 503, { error: error.message });
    }
}

function selectTarget(request, response) {
    readBody(request, response, async function (input) {
        if (simulator) {
            sendJson(response, 409, { error: "请先停止模拟，再切换目标小程序" });
            return;
        }
        try {
            const targets = await readRunningTargets();
            // 发现目标期间用户仍可能保存路线或启动模拟，因此写入前再次读取和检查。
            const current = JSON.parse(fs.readFileSync(routePath, "utf8"));
            const updated = targetTools.updateTarget(current, input && input.appId, targets, simulator !== null);
            fs.writeFileSync(routePath + ".tmp", JSON.stringify(updated, null, 2) + "\n", "utf8");
            fs.renameSync(routePath + ".tmp", routePath);
            sendJson(response, 200, { ok: true, appId: updated.appId });
        } catch (error) {
            sendJson(response, 409, { error: error.message });
        }
    });
}

function validatePoints(points) {
    if (!Array.isArray(points) || points.length < 2 || points.length > 2000) {
        return "路线需要 2 到 2000 个点";
    }
    for (let index = 0; index < points.length; index++) {
        const point = points[index];
        if (!point || !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
            !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
            !Number.isFinite(point.timeSec) || point.timeSec < 0) {
            return "第 " + (index + 1) + " 个点的坐标或时间无效";
        }
        if (index === 0 && point.timeSec !== 0) {
            return "第一个点的时间必须为 0 秒";
        }
        if (index > 0 && point.timeSec <= points[index - 1].timeSec) {
            return "路线时间必须逐点递增";
        }
    }
    return null;
}

function distanceMeters(first, second) {
    const radius = 6371000;
    const lat1 = first.latitude * Math.PI / 180;
    const lat2 = second.latitude * Math.PI / 180;
    const deltaLat = (second.latitude - first.latitude) * Math.PI / 180;
    const deltaLon = (second.longitude - first.longitude) * Math.PI / 180;
    let value = Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2);
    value += Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) * Math.sin(deltaLon / 2);
    return 2 * radius * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function validateLoop(route) {
    if (route.closedLoop !== undefined && typeof route.closedLoop !== "boolean") {
        return "closedLoop 必须为布尔值";
    }
    const repeats = route.repeatCount === undefined ? 0 : route.repeatCount;
    if (!Number.isInteger(repeats) || repeats < 0 || repeats > 20) {
        return "追加重复次数必须为 0 到 20";
    }
    if (repeats > 0 && route.closedLoop !== true) {
        return "只有闭合路线才能设置追加重复次数";
    }
    if (route.closedLoop === true && route.points.length > 1 &&
        distanceMeters(route.points[0], route.points[route.points.length - 1]) > 2) {
        return "闭合路线的末点必须回到起点";
    }
    return null;
}

function validateRoute(route) {
    if (!route || typeof route !== "object") {
        return "路线文件格式无效";
    }
    let current;
    try {
        current = JSON.parse(fs.readFileSync(routePath, "utf8"));
    } catch (error) {
        return "无法读取当前小程序配置";
    }
    if (route.appId !== current.appId) {
        return "路线文件的 appId 与当前小程序不一致";
    }
    if (route.jokeMode !== undefined && typeof route.jokeMode !== "boolean") {
        return "jokeMode 必须为布尔值";
    }
    if (!Number.isInteger(route.intervalMs) || route.intervalMs < 250 || route.intervalMs > 10000) {
        return "intervalMs 应为 250 到 10000 之间的整数";
    }
    return validatePoints(route.points) || validateLoop(route);
}

function readBody(request, response, callback) {
    let body = "";
    let tooLarge = false;
    request.on("data", function (chunk) {
        body += chunk;
        if (body.length > 1024 * 1024) {
            tooLarge = true;
            body = "";
        }
    });
    request.on("end", function () {
        if (tooLarge) {
            sendJson(response, 413, { error: "路线文件过大" });
            return;
        }
        let input;
        try {
            input = JSON.parse(body);
        } catch (error) {
            sendJson(response, 400, { error: "提交的 JSON 无效" });
            return;
        }
        callback(input);
    });
}

function saveRoute(request, response) {
    readBody(request, response, function (input) {
        if (!input || typeof input !== "object") {
            sendJson(response, 400, { error: "路线格式无效" });
            return;
        }
        const error = validatePoints(input.points) || validateLoop(input) ||
            (input.jokeMode !== undefined && typeof input.jokeMode !== "boolean" ? "jokeMode 必须为布尔值" : null);
        if (error) {
            sendJson(response, 400, { error: error });
            return;
        }
        try {
            const current = JSON.parse(fs.readFileSync(routePath, "utf8"));
            const intervalMs = input.intervalMs === undefined ? current.intervalMs : input.intervalMs;
            if (!Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 10000) {
                sendJson(response, 400, { error: "intervalMs 应为 250 到 10000 之间的整数" });
                return;
            }
            const updated = {
                appId: current.appId,
                intervalMs: intervalMs,
                jokeMode: input.jokeMode === true,
                closedLoop: input.closedLoop === true,
                repeatCount: input.repeatCount === undefined ? 0 : input.repeatCount,
                points: input.points
            };
            const temporaryPath = routePath + ".tmp";
            fs.writeFileSync(temporaryPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
            fs.renameSync(temporaryPath, routePath);
            sendJson(response, 200, { ok: true, pointCount: updated.points.length });
        } catch (writeError) {
            sendJson(response, 500, { error: "保存路线失败：" + writeError.message });
        }
    });
}

function addSimulatorLog(message) {
    const lines = String(message).trim().split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
        if (lines[index]) {
            simulatorLogs.push(lines[index]);
        }
    }
    simulatorLogs = simulatorLogs.slice(-25);
}

function addDebuggerLog(message) {
    const lines = String(message).trim().split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
        if (lines[index]) {
            debuggerLogs.push(lines[index]);
        }
    }
    debuggerLogs = debuggerLogs.slice(-40);
}

function debuggerPortOpen(callback) {
    const socket = net.connect({ host: host, port: 62000 });
    let finished = false;
    function finish(open) {
        if (finished) {
            return;
        }
        finished = true;
        socket.destroy();
        callback(open);
    }
    socket.once("connect", function () { finish(true); });
    socket.once("error", function () { finish(false); });
    socket.setTimeout(300, function () { finish(false); });
}

function listDebuggerPortOwners(callback) {
    // 只查询两个调试端口的监听进程，不根据进程名批量结束程序。
    const script = [
        "$items = @()",
        "$connections = @(Get-NetTCPConnection -State Listen -LocalPort 62000,9421 -ErrorAction SilentlyContinue)",
        "foreach ($connection in $connections) {",
        "$owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $connection.OwningProcess) -ErrorAction SilentlyContinue",
        "$name = ''; $commandLine = ''",
        "if ($owner) { $name = $owner.Name; $commandLine = $owner.CommandLine }",
        "$items += [PSCustomObject]@{ port = [int]$connection.LocalPort; pid = [int]$connection.OwningProcess; name = $name; commandLine = $commandLine }",
        "}",
        "ConvertTo-Json -InputObject $items -Compress"
    ].join("\n");
    childProcess.execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 1024 * 1024
    }, function (error, stdout) {
        if (error) {
            callback(error);
            return;
        }
        try {
            const owners = JSON.parse(stdout.trim());
            callback(null, Array.isArray(owners) ? owners : [owners]);
        } catch (parseError) {
            callback(parseError);
        }
    });
}

function isWmpfDebuggerOwner(owner) {
    const name = String(owner.name || "").toLowerCase();
    const commandLine = String(owner.commandLine || "").toLowerCase().replaceAll("/", "\\");
    return name === "node.exe" &&
        commandLine.includes("\\wmpfdebugger\\src\\index.ts") &&
        commandLine.includes("--auto-detect");
}

function debuggerPortOwners(response) {
    listDebuggerPortOwners(function (error, owners) {
        if (error) {
            sendJson(response, 500, { error: "查询调试端口失败：" + error.message });
            return;
        }
        const details = owners.map(function (owner) {
            return {
                port: owner.port,
                pid: owner.pid,
                name: owner.name,
                recognized: isWmpfDebuggerOwner(owner)
            };
        });
        sendJson(response, 200, { owners: details });
    });
}

function releaseDebuggerPorts(response) {
    if (debuggerPortReleaseBusy || debuggerStarting) {
        sendJson(response, 409, { error: "调试器正在启动或释放端口，请稍后重试" });
        return;
    }
    debuggerPortReleaseBusy = true;
    listDebuggerPortOwners(function (error, owners) {
        if (error) {
            debuggerPortReleaseBusy = false;
            sendJson(response, 500, { error: "查询调试端口失败：" + error.message });
            return;
        }
        const unknown = owners.filter(function (owner) { return !isWmpfDebuggerOwner(owner); });
        if (unknown.length > 0) {
            debuggerPortReleaseBusy = false;
            const names = unknown.map(function (owner) {
                return owner.port + " 端口：" + (owner.name || "未知进程") + " (PID " + owner.pid + ")";
            });
            sendJson(response, 409, { error: "占用者并非可确认的 WMPFDebugger，未结束进程。" + names.join("；") });
            return;
        }
        const processIds = Array.from(new Set(owners.map(function (owner) { return owner.pid; })));
        try {
            for (const processId of processIds) {
                process.kill(processId, "SIGKILL");
            }
        } catch (killError) {
            debuggerPortReleaseBusy = false;
            sendJson(response, 500, { error: "结束调试器进程失败：" + killError.message });
            return;
        }
        setTimeout(function () {
            listDebuggerPortOwners(function (checkError, remaining) {
                debuggerPortReleaseBusy = false;
                if (checkError) {
                    sendJson(response, 500, { error: "已发送结束命令，但复查端口失败：" + checkError.message });
                } else if (remaining.length > 0) {
                    sendJson(response, 409, { error: "已发送结束命令，但调试端口仍被占用；请稍后重试" });
                } else {
                    addDebuggerLog(processIds.length > 0 ? "已强制释放调试端口" : "调试端口未被占用");
                    sendJson(response, 200, { ok: true, killed: processIds });
                }
            });
        }, 700);
    });
}

function debuggerStatus(response) {
    if (debuggerProcess || debuggerStarting) {
        sendJson(response, 200, {
            running: debuggerProcess !== null || debuggerStarting,
            ready: debuggerReady,
            managed: true,
            state: debuggerState,
            logs: debuggerLogs
        });
        return;
    }
    debuggerPortOpen(function (open) {
        sendJson(response, 200, {
            running: open,
            ready: open,
            managed: false,
            state: open ? "已有其他实例运行" : debuggerState,
            logs: open ? ["调试端口已被其他实例占用；可从原窗口停止，或点击“强制释放调试端口”。"] : debuggerLogs
        });
    });
}

function startDebugger(response) {
    if (debuggerPortReleaseBusy) {
        sendJson(response, 409, { error: "正在释放调试端口，请稍后重试" });
        return;
    }
    if (!fs.existsSync(path.join(projectPath, "node_modules", "tsx", "dist", "cli.mjs"))) {
        sendJson(response, 400, { error: "缺少调试器依赖；请先运行 Setup.ps1" });
        return;
    }
    if (debuggerProcess || debuggerStarting) {
        sendJson(response, 409, { error: "调试器已在启动或运行" });
        return;
    }
    debuggerStarting = true;
    debuggerPortOpen(function (open) {
        if (open) {
            debuggerStarting = false;
            sendJson(response, 409, { error: "调试器已在其他实例运行；请先停止原实例" });
            return;
        }
        try {
            const environment = Object.assign({}, process.env);
            let pathKey = "Path";
            for (const key of Object.keys(environment)) {
                if (key.toLowerCase() === "path") {
                    pathKey = key;
                    break;
                }
            }
            environment[pathKey] = path.dirname(nodePath) + ";" + (environment[pathKey] || "");
            debuggerLogs = [];
            debuggerReady = false;
            debuggerState = "正在启动";
            debuggerProcess = childProcess.spawn(nodePath, ["--import", "tsx", debuggerEntryPath, "--auto-detect"], {
                cwd: projectPath,
                env: environment,
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe", "ipc"]
            });
            debuggerStarting = false;
            const child = debuggerProcess;
            child.stdout.on("data", addDebuggerLog);
            child.stderr.on("data", function (data) {
                addDebuggerLog(data);
                if (!debuggerReady) {
                    debuggerState = "启动异常";
                }
            });
            child.on("message", function (message) {
                if (message && message.type === "ready") {
                    debuggerReady = true;
                    debuggerState = "已就绪（script loaded）";
                }
            });
            child.on("error", function (error) {
                addDebuggerLog(error.message);
                debuggerReady = false;
                debuggerState = "启动失败";
                debuggerProcess = null;
            });
            child.on("exit", function (code, signal) {
                if (debuggerStopTimer) {
                    clearTimeout(debuggerStopTimer);
                    debuggerStopTimer = null;
                }
                addDebuggerLog("调试器已退出，代码 " + code);
                debuggerReady = false;
                debuggerState = signal === "SIGKILL" ? "已强制停止" :
                    code === 0 ? "已停止" : "已退出（代码 " + code + "）";
                if (debuggerProcess === child) {
                    debuggerProcess = null;
                }
            });
            sendJson(response, 202, { ok: true });
        } catch (error) {
            debuggerStarting = false;
            debuggerProcess = null;
            debuggerState = "启动失败";
            sendJson(response, 500, { error: "启动调试器失败：" + error.message });
        }
    });
}

function stopDebugger(response) {
    if (!debuggerProcess) {
        sendJson(response, 409, { error: "网页没有托管正在运行的调试器" });
        return;
    }
    if (debuggerState === "正在停止") {
        sendJson(response, 202, { ok: true });
        return;
    }
    const child = debuggerProcess;
    debuggerState = "正在停止";
    try {
        child.send("stop");
        debuggerStopTimer = setTimeout(function () {
            if (debuggerProcess === child) {
                addDebuggerLog("调试器未及时响应停止命令，正在结束进程");
                child.kill();
            }
        }, 8000);
        sendJson(response, 202, { ok: true });
    } catch (error) {
        sendJson(response, 500, { error: "停止调试器失败：" + error.message });
    }
}

function routeAverageSpeed(route) {
    let meters = 0;
    for (let index = 1; index < route.points.length; index++) {
        meters += distanceMeters(route.points[index - 1], route.points[index]);
    }
    const seconds = route.points[route.points.length - 1].timeSec;
    return seconds > 0 ? meters / seconds * 3.6 : 0;
}

function finishPendingControls(error) {
    for (const request of pendingControls.values()) {
        clearTimeout(request.timer);
        sendJson(request.response, 500, { error: error });
    }
    pendingControls.clear();
}

function controlSimulator(request, response) {
    if (!simulator) {
        sendJson(response, 409, { error: "模拟程序未运行" });
        return;
    }
    readBody(request, response, function (input) {
        const action = input && input.action;
        const value = input && input.value;
        if (action === "setSpeedKmh") {
            if (typeof value !== "number" || !Number.isFinite(value) || value < 1 ||
                !simulatorControls.jokeMode && value > 30) {
                sendJson(response, 400, { error: simulatorControls.jokeMode ?
                    "速度需大于或等于 1 公里/小时" : "速度需在 1 到 30 公里/小时之间" });
                return;
            }
        } else if (action === "setRepeatCount") {
            if (!simulatorControls.closedLoop || !Number.isInteger(value) || value < 0 || value > 20) {
                sendJson(response, 400, { error: "只有闭合路线可追加 0 到 20 次" });
                return;
            }
        } else {
            sendJson(response, 400, { error: "未知控制命令" });
            return;
        }
        nextControlId++;
        const requestId = nextControlId;
        const timer = setTimeout(function () {
            pendingControls.delete(requestId);
            sendJson(response, 504, { error: "定位控制响应超时" });
        }, 5000);
        pendingControls.set(requestId, { response: response, timer: timer, action: action, value: value });
        try {
            simulator.send({ type: "control", requestId: requestId, action: action, value: value });
        } catch (error) {
            clearTimeout(timer);
            pendingControls.delete(requestId);
            sendJson(response, 500, { error: "发送控制命令失败：" + error.message });
        }
    });
}

function startSimulator(request, response) {
    if (!fs.existsSync(path.join(projectPath, "node_modules", "ws"))) {
        sendJson(response, 400, { error: "缺少模拟程序依赖；请先运行 Setup.ps1" });
        return;
    }
    if (simulator) {
        sendJson(response, 409, { error: "模拟程序已在运行" });
        return;
    }
    readBody(request, response, function (input) {
        const route = input && input.route;
        const error = validateRoute(route);
        if (error) {
            sendJson(response, 400, { error: error });
            return;
        }
        try {
            fs.writeFileSync(activeRoutePath, JSON.stringify(route, null, 2) + "\n", "utf8");
            simulatorLogs = [];
            simulatorState = "正在启动";
            simulatorStats = null;
            simulatorControls = {
                closedLoop: route.closedLoop === true,
                repeatCount: route.repeatCount || 0,
                jokeMode: route.jokeMode === true,
                speedKmh: routeAverageSpeed(route),
                startPoint: {
                    latitude: route.points[0].latitude,
                    longitude: route.points[0].longitude
                }
            };
            simulator = childProcess.spawn(nodePath, [path.join(__dirname, "controller.cjs"), "--run", activeRoutePath], {
                cwd: projectPath,
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe", "ipc"]
            });
            const child = simulator;
            child.on("message", function (message) {
                if (message && message.type === "simulatorStats") {
                    simulatorStats = message.stats;
                    return;
                }
                if (!message || message.type !== "controlResult") {
                    return;
                }
                const pending = pendingControls.get(message.requestId);
                if (!pending) {
                    return;
                }
                clearTimeout(pending.timer);
                pendingControls.delete(message.requestId);
                if (!message.ok) {
                    sendJson(pending.response, 500, { error: message.error || "定位控制未生效" });
                    return;
                }
                if (pending.action === "setSpeedKmh") {
                    simulatorControls.speedKmh = pending.value;
                } else {
                    simulatorControls.repeatCount = pending.value;
                }
                addSimulatorLog(pending.action === "setSpeedKmh" ?
                    "运行速度已设为 " + pending.value + " 公里/小时" :
                    "目标圈数已设为 " + (pending.value + 1) + " 圈");
                sendJson(pending.response, 200, { ok: true, pending: message.pending === true,
                    controls: simulatorControls });
            });
            child.stdout.on("data", function (data) {
                addSimulatorLog(data);
                if (String(data).indexOf("location shim installed") !== -1) {
                    simulatorState = "定位接口已注入";
                } else if (simulatorState === "正在启动") {
                    simulatorState = "正在等待小程序";
                }
            });
            child.stderr.on("data", function (data) {
                addSimulatorLog(data);
                simulatorState = "运行异常";
            });
            child.on("error", function (spawnError) {
                addSimulatorLog(spawnError.message);
                simulatorState = "启动失败";
                simulator = null;
                finishPendingControls("模拟程序启动失败");
            });
            child.on("exit", function (code) {
                addSimulatorLog("模拟程序已退出，代码 " + code);
                simulatorState = "已停止";
                if (simulator === child) {
                    simulator = null;
                }
                finishPendingControls("模拟程序已退出");
            });
            sendJson(response, 202, { ok: true });
        } catch (startError) {
            simulator = null;
            simulatorState = "启动失败";
            sendJson(response, 500, { error: "启动失败：" + startError.message });
        }
    });
}

function stopSimulator(response) {
    if (!simulator) {
        sendJson(response, 200, { ok: true, running: false });
        return;
    }
    simulatorState = "正在停止";
    try {
        simulator.send("stop");
        sendJson(response, 202, { ok: true, running: true });
    } catch (error) {
        sendJson(response, 500, { error: "停止失败：" + error.message });
    }
}

const server = http.createServer(function (request, response) {
    const expectedHost = host + ":" + port;
    const origin = request.headers.origin;
    if (request.headers.host !== expectedHost || origin && origin !== "http://" + expectedHost) {
        sendJson(response, 403, { error: "仅允许本地编辑器访问" });
        return;
    }
    const url = new URL(request.url, "http://" + host + ":" + port);
    if (request.method === "GET" && url.pathname === "/api/targets") {
        listTargets(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/target") {
        selectTarget(request, response);
        return;
    }
    if (request.method === "GET" && url.pathname === "/api/route") {
        try {
            const route = fs.readFileSync(routePath, "utf8");
            response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            response.end(route);
        } catch (error) {
            sendJson(response, 500, { error: "读取路线失败" });
        }
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/route") {
        saveRoute(request, response);
        return;
    }
    if (request.method === "GET" && url.pathname === "/api/simulator/status") {
        sendJson(response, 200, {
            running: simulator !== null,
            state: simulatorState,
            logs: simulatorLogs,
            controls: simulatorControls,
            stats: simulatorStats
        });
        return;
    }
    if (request.method === "GET" && url.pathname === "/api/debugger/status") {
        debuggerStatus(response);
        return;
    }
    if (request.method === "GET" && url.pathname === "/api/debugger/ports") {
        debuggerPortOwners(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/debugger/start") {
        startDebugger(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/debugger/stop") {
        stopDebugger(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/debugger/release-ports") {
        releaseDebuggerPorts(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/simulator/start") {
        startSimulator(request, response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/simulator/stop") {
        stopSimulator(response);
        return;
    }
    if (request.method === "POST" && url.pathname === "/api/simulator/control") {
        controlSimulator(request, response);
        return;
    }
    const file = files[url.pathname];
    if (request.method !== "GET" || !file) {
        sendJson(response, 404, { error: "未找到页面" });
        return;
    }
    try {
        const content = fs.readFileSync(path.join(__dirname, file[0]));
        response.writeHead(200, { "Content-Type": file[1] });
        response.end(content);
    } catch (error) {
        sendJson(response, 500, { error: "读取页面失败" });
    }
});

server.listen(port, host, function () {
    const address = "http://" + host + ":" + port + "/";
    console.log("路线编辑器已启动：" + address);
    if (process.argv.indexOf("--no-open") !== -1) {
        return;
    }
    // Open the system default browser only after the local server is ready.
    childProcess.execFile("cmd.exe", ["/c", "start", "", address], { windowsHide: true }, function (error) {
        if (error) {
            console.log("请手动在浏览器中打开：" + address);
        }
    });
});

server.on("error", function (error) {
    if (error.code === "EADDRINUSE") {
        const address = "http://" + host + ":" + port + "/";
        console.log("路线编辑器已经在运行：" + address);
        childProcess.execFile("cmd.exe", ["/c", "start", "", address], { windowsHide: true });
        return;
    }
    console.error("启动路线编辑器失败：" + error.message);
    process.exit(1);
});
