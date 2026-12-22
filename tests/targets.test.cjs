const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { collectTargets, updateTarget } = require("../targets.cjs");
const first = "wx1111111111111111";
const second = "wx2222222222222222";

test("discover real mini programs, exclude preload and unrelated pages, deduplicate app IDs", function () {
    const targets = collectTargets([
        { type: "page", url: "https://servicewechat.com/preload-15/15/page-frame.html" },
        { type: "worker", url: "https://servicewechat.com/" + first + "/38/worker.js" },
        { type: "page", url: "https://example.com/" + first + "/38/page-frame.html" },
        { type: "page", url: "invalid URL" },
        { type: "page", title: "AppIndex", url: "https://servicewechat.com/" + first + "/38/page-frame.html" },
        { type: "page", title: "目标名称", url: "https://servicewechat.com/" + first + "/38/another.html" },
        { type: "page", title: "AppIndex", url: "https://servicewechat.com/" + second + "/1/page-frame.html" }
    ]);
    assert.deepEqual(targets, [
        { appId: first, name: "目标名称", pageCount: 2 },
        { appId: second, name: "", pageCount: 1 }
    ]);
});

test("switch preserves route, timing and unknown settings", function () {
    const route = { appId: first, points: [{ timeSec: 0 }], repeatCount: 3, custom: { enabled: true } };
    const updated = updateTarget(route, second, [{ appId: second }], false);
    assert.equal(updated.appId, second);
    assert.equal(route.appId, first);
    assert.equal(updated.points, route.points);
    assert.equal(updated.custom, route.custom);
    assert.equal(updated.repeatCount, 3);
});

test("running simulator, invalid ID and closed target are rejected", function () {
    const route = { appId: first };
    assert.throws(() => updateTarget(route, second, [{ appId: second }], true), /停止模拟/);
    assert.throws(() => updateTarget(route, "../invalid", [], false), /格式无效/);
    assert.throws(() => updateTarget(route, second, [], false), /已关闭/);
});

const backend = fs.readFileSync(path.join(__dirname, "../editor-server.cjs"), "utf8");
const handler = backend.slice(backend.indexOf("function selectTarget("), backend.indexOf("\nfunction validatePoints("));

async function selectionFixture(run) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hare-target-test-"));
    const routePath = path.join(directory, "route.json");
    fs.writeFileSync(routePath, JSON.stringify({ appId: first, points: [{ timeSec: 0 }], repeatCount: 2 }));
    let result;
    let operation;
    const context = vm.createContext({
        fs, routePath, simulator: null, targetTools: { updateTarget },
        readRunningTargets: async function () { return [{ appId: second }]; },
        readBody: function (req, res, callback) { operation = callback(req); },
        sendJson: function (res, status, body) { result = { status, body }; }
    });
    vm.runInContext(handler, context);
    try {
        await run(context, routePath, function () { return operation; }, function () { return result; });
    } finally {
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith("hare-target-test-"));
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

test("target update reads latest route after discovery, preserving concurrent route save", async function () {
    await selectionFixture(async function (context, routePath, operation, result) {
        context.readRunningTargets = async function () {
            fs.writeFileSync(routePath, JSON.stringify({ appId: first, points: [{ timeSec: 0 }, { timeSec: 99 }], repeatCount: 5 }));
            return [{ appId: second }];
        };
        context.selectTarget({ appId: second }, {});
        await operation();
        assert.equal(result().status, 200);
        const route = JSON.parse(fs.readFileSync(routePath));
        assert.equal(route.appId, second);
        assert.equal(route.repeatCount, 5);
        assert.equal(route.points[1].timeSec, 99);
    });
});

test("simulator starting during discovery prevents target write", async function () {
    await selectionFixture(async function (context, routePath, operation, result) {
        context.readRunningTargets = async function () { context.simulator = {}; return [{ appId: second }]; };
        context.selectTarget({ appId: second }, {});
        await operation();
        assert.equal(result().status, 409);
        assert.equal(JSON.parse(fs.readFileSync(routePath)).appId, first);
    });
});

const frontend = fs.readFileSync(path.join(__dirname, "../editor.js"), "utf8");
const functions = frontend.slice(frontend.indexOf("function updateTargetButtons("), frontend.indexOf('\ndocument.getElementById("auto-target").checked'));
function frontendFixture(targets, running) {
    const elements = {};
    const requests = [];
    const current = { appId: first };
    const imported = { appId: first, points: [{ timeSec: 0 }] };
    function element(id) {
        if (!elements[id]) elements[id] = { value: "", checked: true, children: [], appendChild: function (item) { this.children.push(item); }, replaceChildren: function () { this.children = []; } };
        return elements[id];
    }
    const context = vm.createContext({
        targetBusy: false, targetList: [], targetListSignature: "", targetSimulatorRunning: false,
        sportRunCompatibilityConnection: null,
        simulatorRunning: false, debuggerReady: true, routeConfig: current, loadedRoute: imported, routeDirty: true,
        document: { getElementById: element, createElement: function () { return {}; } },
        fetch: async function (url, options) {
            requests.push({ url, options });
            return { ok: true, json: async function () {
                return url === "/api/targets" ? { targets, running: !!running, appId: current.appId } : { ok: true, appId: JSON.parse(options.body).appId };
            } };
        }
    });
    vm.runInContext(functions, context);
    return { context, requests, elements, imported };
}

test("single target auto-matches without resetting edited route", async function () {
    const env = frontendFixture([{ appId: second, name: "", pageCount: 1 }]);
    const points = env.imported.points;
    await env.context.refreshTargets();
    assert.equal(env.requests.filter(r => r.url === "/api/target").length, 1);
    assert.equal(env.context.routeConfig.appId, second);
    assert.equal(env.imported.appId, second);
    assert.equal(env.imported.points, points);
    assert.equal(env.context.routeDirty, true);
});

test("multiple targets wait for explicit choice and preserve pending selection", async function () {
    const env = frontendFixture([{ appId: first, name: "", pageCount: 1 }, { appId: second, name: "", pageCount: 1 }]);
    await env.context.refreshTargets();
    env.elements["target-app"].value = second;
    await env.context.refreshTargets();
    assert.equal(env.requests.some(r => r.url === "/api/target"), false);
    assert.equal(env.elements["target-app"].value, second);
    await env.context.applyTargetAppId(second, false);
    assert.equal(env.context.routeConfig.appId, second);
});

test("running simulator prevents auto-switch and disables target selection", async function () {
    const env = frontendFixture([{ appId: second, name: "", pageCount: 1 }], true);
    await env.context.refreshTargets();
    assert.equal(env.requests.some(r => r.url === "/api/target"), false);
    assert.equal(env.elements["target-app"].disabled, true);
    assert.equal(env.context.routeConfig.appId, first);
});

test("disabling auto-match leaves single target unchanged", async function () {
    const env = frontendFixture([{ appId: second, name: "", pageCount: 1 }]);
    env.context.document.getElementById("auto-target").checked = false;
    await env.context.refreshTargets();
    assert.equal(env.requests.some(r => r.url === "/api/target"), false);
    assert.equal(env.context.routeConfig.appId, first);
});
