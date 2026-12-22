// 目标列表仅从调试器读取；不执行小程序代码，也不启动定位模拟。
function collectTargets(targetInfos) {
    const apps = new Map();
    for (const target of targetInfos || []) {
        if (target.type !== "page") continue;
        let url;
        try { url = new URL(target.url); } catch (error) { continue; }
        if (url.protocol !== "https:" || url.hostname !== "servicewechat.com") continue;
        const match = url.pathname.match(/^\/(wx[a-f0-9]{16})\//i);
        if (!match) continue;
        const appId = match[1].toLowerCase();
        const title = String(target.title || "").trim();
        const name = /^(AppIndex|GameIndex|page-frame\.html)$/i.test(title) ? "" : title;
        if (!apps.has(appId)) apps.set(appId, { appId: appId, name: name, pageCount: 0 });
        const app = apps.get(appId);
        app.pageCount++;
        if (!app.name && name) app.name = name;
    }
    return Array.from(apps.values()).sort(function (a, b) { return a.appId.localeCompare(b.appId); });
}

function discoverTargets(WebSocket) {
    return new Promise(function (resolve, reject) {
        const socket = new WebSocket("ws://127.0.0.1:62000");
        const requestId = 700000000 + Math.floor(Math.random() * 100000000);
        let finished = false;
        const timer = setTimeout(function () { finish(new Error("读取目标超时，请检查调试器连接")); }, 4000);
        function finish(error, targets) {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
            else socket.close();
            if (error) reject(error);
            else resolve(targets);
        }
        socket.on("open", function () {
            socket.send(JSON.stringify({ id: requestId, method: "Target.getTargets" }));
        });
        socket.on("message", function (raw) {
            let message;
            try { message = JSON.parse(raw.toString()); } catch (error) { return; }
            if (message.id !== requestId) return;
            if (message.error) finish(new Error(message.error.message || "读取小程序列表失败"));
            else finish(null, collectTargets(message.result && message.result.targetInfos));
        });
        socket.on("error", function () { finish(new Error("无法连接调试器，请先启动 WMPFDebugger")); });
        socket.on("close", function () { finish(new Error("读取目标时调试连接已断开")); });
    });
}

function updateTarget(route, appId, targets, running) {
    if (running) throw new Error("请先停止模拟，再切换目标小程序");
    if (!/^wx[a-f0-9]{16}$/.test(appId || "")) throw new Error("小程序 ID 格式无效");
    if (!targets.some(function (target) { return target.appId === appId; })) {
        throw new Error("目标小程序已关闭或尚未连接，请刷新列表后重试");
    }
    // 保留路线点、时间、循环和其他配置，只替换目标 ID。
    return Object.assign({}, route, { appId: appId });
}

module.exports = { collectTargets, discoverTargets, updateTarget };
