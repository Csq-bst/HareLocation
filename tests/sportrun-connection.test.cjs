const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../editor.js"), "utf8");
const start = source.indexOf("function getSportRunDeviceProfile()");
const end = source.indexOf('\ndocument.getElementById("enable-sportrun-compat")', start);
assert.ok(start >= 0 && end > start);

function fixture(options = {}) {
    const commands = [];
    const elements = {};
    const timers = new Map();
    let nextTimer = 0;
    let lastSocket;
    class FakeSocket {
        static OPEN = 1;
        constructor() {
            this.readyState = 0;
            this.listeners = {};
            lastSocket = this;
            setImmediate(() => { this.readyState = 1; this.emit("open", {}); });
        }
        addEventListener(name, callback, settings) {
            if (!this.listeners[name]) this.listeners[name] = [];
            this.listeners[name].push({ callback, once: settings && settings.once });
        }
        emit(name, event) {
            const list = this.listeners[name] || [];
            this.listeners[name] = list.filter(item => !item.once);
            for (const item of list) item.callback(event);
        }
        message(value) { this.emit("message", { data: JSON.stringify(value) }); }
        send(raw) {
            const request = JSON.parse(raw);
            commands.push(request);
            setImmediate(() => {
                let result = {};
                if (request.method === "Target.getTargets") {
                    result = { targetInfos: options.missingTarget ? [] : (options.targets || [{ type: "page", targetId: "sport", url: "https://servicewechat.com/wx1111111111111111/58/page-frame.html" }]) };
                }
                if (request.method === "Target.attachToTarget") result = { sessionId: "sport-session" };
                if (request.method === "Runtime.enable") {
                    for (const id of options.contexts || [1, 2]) this.message({ sessionId: "sport-session", method: "Runtime.executionContextCreated", params: { context: { id } } });
                }
                if (request.method === "Page.addScriptToEvaluateOnNewDocument") result = { identifier: "renderer-rule" };
                if (request.method === "Network.setUserAgentOverride" && request.params.userAgent && options.nativeFailure) {
                    this.message({ id: request.id, error: { message: "native override unavailable" } });
                    return;
                }
                if (request.method === "Runtime.evaluate") {
                    const expression = request.params.expression;
                    let value = { ok: true, message: "profile enabled" };
                    if (expression.startsWith("typeof wx")) value = !options.noApis && (options.eligibleContexts || [1]).includes(request.params.contextId);
                    if (expression.includes("return (function installSportRunCompatibility")) {
                        value = options.businessFailure ? { ok: false, error: "initialization failed" } :
                            { ok: true, apis: ["getDeviceInfo"], stats: { totalCalls: options.calls || 0, skipped: [] } };
                    }
                    result = { result: { value } };
                }
                this.message({ id: request.id, result });
            });
        }
        close() { this.readyState = 3; this.emit("close", {}); }
    }
    const context = vm.createContext({
        WebSocket: FakeSocket, setTimeout, clearTimeout,
        setInterval: function (fn) { timers.set(++nextTimer, fn); return nextTimer; },
        clearInterval: function (id) { timers.delete(id); },
        routeConfig: { appId: options.appId || "wx1111111111111111" },
        debuggerReady: true, sportRunCompatibilityBusy: false, sportRunCompatibilityConnection: null,
        document: { getElementById: function (id) {
            if (!elements[id]) elements[id] = { className: "", textContent: "", disabled: false };
            return elements[id];
        } }
    });
    vm.runInContext(source.slice(start, end), context);
    return { context, commands, elements, timers, socket: () => lastSocket };
}

test("enable keeps native UA session alive and restore clears every override", async function () {
    const env = fixture();
    await env.context.applySportRunCompatibility(true);
    assert.ok(env.context.sportRunCompatibilityConnection);
    assert.equal(env.socket().readyState, 1);
    assert.equal(env.commands.some(c => c.method === "Target.detachFromTarget"), false);
    const nativeIndex = env.commands.findIndex(c => c.method === "Network.setUserAgentOverride");
    const businessIndex = env.commands.findIndex(c => c.method === "Runtime.evaluate" && c.params.expression.includes("return (function installSportRunCompatibility"));
    assert.ok(nativeIndex >= 0 && businessIndex > nativeIndex);
    assert.equal(env.commands[nativeIndex].params.userAgentMetadata.platform, "Android");
    await env.context.applySportRunCompatibility(false);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.equal(env.socket().readyState, 3);
    assert.ok(env.commands.some(c => c.method === "Network.setUserAgentOverride" && c.params.userAgent === ""));
    assert.ok(env.commands.some(c => c.method === "Page.removeScriptToEvaluateOnNewDocument"));
    assert.ok(env.commands.some(c => c.method === "Target.detachFromTarget"));
    assert.equal(env.elements["sportrun-compat-status"].className, "status success");
});

test("missing target does not change native UA", async function () {
    const env = fixture({ missingTarget: true });
    await env.context.applySportRunCompatibility(true);
    assert.equal(env.commands.some(c => c.method === "Network.setUserAgentOverride"), false);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.equal(env.elements["sportrun-compat-status"].className, "status error");
});

test("failed native override does not report partial success", async function () {
    const env = fixture({ nativeFailure: true });
    await env.context.applySportRunCompatibility(true);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.equal(env.elements["sportrun-compat-status"].className, "status error");
    assert.match(env.elements["sportrun-compat-status"].textContent, /native override unavailable/);
});

test("failed business injection clears successful native override", async function () {
    const env = fixture({ businessFailure: true });
    await env.context.applySportRunCompatibility(true);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.ok(env.commands.some(c => c.method === "Network.setUserAgentOverride" && c.params.userAgent === ""));
    assert.equal(env.elements["sportrun-compat-status"].className, "status error");
});

test("connection loss is shown and does not leave a success indicator", async function () {
    const env = fixture();
    await env.context.applySportRunCompatibility(true);
    env.socket().close();
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.equal(env.elements["sportrun-compat-status"].className, "status error");
    assert.match(env.elements["sportrun-compat-status"].textContent, /连接已断开/);
});

test("closing the mini program invalidates the retained connection", async function () {
    const env = fixture();
    await env.context.applySportRunCompatibility(true);
    env.socket().message({ method: "Target.detachedFromTarget", params: { sessionId: "sport-session" } });
    assert.equal(env.socket().readyState, 3);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.equal(env.elements["sportrun-compat-status"].className, "status error");
});

test("uses the selected ID rather than a fixed program ID", async function () {
    const env = fixture({ appId: "wx2222222222222222", targets: [
        { type: "page", targetId: "other", url: "https://servicewechat.com/wx1111111111111111/1/page-frame.html" },
        { type: "page", targetId: "chosen", url: "https://servicewechat.com/wx2222222222222222/1/page-frame.html" }
    ] });
    await env.context.applySportRunCompatibility(true);
    assert.equal(env.commands.find(c => c.method === "Target.attachToTarget").params.targetId, "chosen");
    assert.equal(env.context.sportRunCompatibilityConnection.appId, "wx2222222222222222");
    await env.context.applySportRunCompatibility(false);
});

test("no device APIs means native and renderer profiles are not installed", async function () {
    const env = fixture({ noApis: true });
    await env.context.applySportRunCompatibility(true);
    assert.equal(env.commands.some(c => c.method === "Network.setUserAgentOverride"), false);
    assert.equal(env.context.sportRunCompatibilityConnection, null);
    assert.match(env.elements["sportrun-compat-status"].textContent, /设备信息接口/);
});

test("live counter updates and monitor is removed on restore", async function () {
    const options = { calls: 0 };
    const env = fixture(options);
    await env.context.applySportRunCompatibility(true);
    assert.match(env.elements["sportrun-compat-status"].textContent, /等待小程序调用/);
    options.calls = 3;
    await Array.from(env.timers.values())[0]();
    assert.match(env.elements["sportrun-compat-status"].textContent, /3 次调用/);
    await env.context.applySportRunCompatibility(false);
    assert.equal(env.timers.size, 0);
});
