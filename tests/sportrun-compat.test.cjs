const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 网页会把此独立函数序列化后交给 CDP。测试以相同方式取出函数，
// 在隔离上下文中验证，不加载地图，也不连接微信或发起登录请求。
const source = fs.readFileSync(path.join(__dirname, "../editor.js"), "utf8");
const start = source.indexOf("function getSportRunDeviceProfile()");
const end = source.indexOf("\nfunction updateSportRunCompatibilityButtons", start);
assert.ok(start >= 0 && end > start);
const installer = source.slice(start, end);

function fixture(status = 1) {
    const originalInfo = { platform: "windows", brand: "microsoft", model: "microsoft",
        system: "Windows 10 x64", CPUType: "Intel desktop CPU", PCKernelVersion: "2.6.0",
        windowWidth: 400, locationAuthorized: false };
    const data = { wxappname: "SportRun", platformStatus: status, platform: "windows",
        brand: "microsoft", model: "microsoft" };
    const calls = { launch: 0, show: 0, hide: 0 };
    const wx = {
        getSystemInfoSync: function () { return originalInfo; },
        getLaunchOptionsSync: function () { return { scene: 1001 }; }
    };
    const originalFunction = wx.getSystemInfoSync;
    const app = {
        globalData: data,
        onLaunch: function (options) {
            calls.launch++;
            assert.equal(options.scene, 1001);
            data.platform = wx.getSystemInfoSync().platform;
            if ("windowsmac".includes(data.platform)) {
                data.platformStatus = 1;
                return;
            }
        }
    };
    const page = {
        data: { errormodelmsg: "小程序环境异常" },
        selectComponent: function (selector) {
            assert.equal(selector, "#errormodel");
            return { hideAlertView: function () { calls.hide++; } };
        },
        onShow: function () { calls.show++; assert.equal(data.platformStatus, 0); }
    };
    const context = vm.createContext({
        wx: wx,
        getApp: function () { return app; },
        getCurrentPages: function () { return [page]; }
    });
    vm.runInContext(installer, context);
    return { context, data, app, wx, originalInfo, originalFunction, calls };
}

test("blocked startup resumes once and preserves real system fields", function () {
    const env = fixture();
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(env.data.platformStatus, 0);
    env.data.platformStatus = 1;
    assert.equal(env.data.platformStatus, 0);
    assert.equal(env.wx.getSystemInfoSync().platform, "android");
    assert.equal(env.wx.getSystemInfoSync().windowWidth, 400);
    assert.equal(env.wx.getSystemInfoSync().locationAuthorized, false);
    assert.equal(env.originalInfo.platform, "windows");
    assert.deepEqual(env.calls, { launch: 1, show: 1, hide: 1 });
    env.context.installSportRunCompatibility(true);
    assert.deepEqual(env.calls, { launch: 1, show: 1, hide: 1 });
});

test("restore returns original functions, platform and writable flag", function () {
    const env = fixture();
    env.context.installSportRunCompatibility(true);
    assert.equal(env.context.installSportRunCompatibility(false).ok, true);
    assert.equal(env.wx.getSystemInfoSync, env.originalFunction);
    assert.equal(env.data.platform, "windows");
    assert.equal(env.data.platformStatus, 1);
    assert.equal(Object.getOwnPropertyDescriptor(env.data, "platformStatus").writable, true);
    assert.equal(env.context.__hareSportRunCompatibility, undefined);
    assert.deepEqual(env.calls, { launch: 1, show: 1, hide: 1 });
    assert.equal(env.context.installSportRunCompatibility(false).ok, true);
});

test("already initialized app does not run onLaunch or onShow again", function () {
    const env = fixture(0);
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(env.calls.launch, 0);
    assert.equal(env.calls.show, 0);
});

test("other apps with device APIs can enable without altering unrelated lifecycle flags", function () {
    const env = fixture();
    env.data.wxappname = "OtherApp";
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(env.wx.getSystemInfoSync().brand, "Xiaomi");
    assert.equal(env.data.platformStatus, 1);
    assert.equal(env.calls.launch, 0);
});

test("non-configurable legacy flag does not block generic API interception", function () {
    const env = fixture();
    Object.defineProperty(env.data, "platformStatus", { configurable: false });
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(env.wx.getSystemInfoSync().platform, "android");
    assert.equal(env.data.platformStatus, 1);
    assert.equal(env.calls.launch, 0);
});

test("initialization exception rolls back platform changes", function () {
    const env = fixture();
    env.app.onLaunch = function () { throw new Error("initialization failed"); };
    const result = env.context.installSportRunCompatibility(true);
    assert.equal(result.ok, false);
    assert.match(result.error, /initialization failed/);
    assert.equal(env.wx.getSystemInfoSync, env.originalFunction);
    assert.equal(env.data.platformStatus, 1);
    assert.equal(env.data.platform, "windows");
    assert.equal(env.context.__hareSportRunCompatibility, undefined);
});

test("WeChat getter API is replaced and restored as a getter", function () {
    const env = fixture();
    const originalGetter = function () { return env.originalFunction; };
    Object.defineProperty(env.wx, "getSystemInfoSync", {
        configurable: true, enumerable: true, get: originalGetter
    });
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(env.wx.getSystemInfoSync().platform, "android");
    env.context.installSportRunCompatibility(false);
    assert.equal(Object.getOwnPropertyDescriptor(env.wx, "getSystemInfoSync").get, originalGetter);
    assert.equal(env.wx.getSystemInfoSync().platform, "windows");
});

test("device info, CPU and cached brand use one profile and restore correctly", function () {
    const env = fixture();
    env.wx.getDeviceInfo = function () { return env.originalInfo; };
    env.context.installSportRunCompatibility(true);
    for (const name of ["getSystemInfoSync", "getDeviceInfo"]) {
        const result = env.wx[name]();
        assert.equal(result.brand, "Xiaomi");
        assert.equal(result.model, "Xiaomi");
        assert.equal(result.system, "Android 15");
        assert.equal(result.CPUType, "arm64-v8a");
        assert.equal("PCKernelVersion" in result, false);
    }
    assert.equal(env.data.brand, "Xiaomi");
    env.data.brand = "microsoft";
    assert.equal(env.data.brand, "Xiaomi");
    assert.equal(env.originalInfo.brand, "microsoft");
    env.context.installSportRunCompatibility(false);
    assert.equal(env.data.brand, "microsoft");
    assert.equal(env.data.model, "microsoft");
    assert.equal(env.wx.getDeviceInfo(), env.originalInfo);
});

test("async success and complete are normalized without mutating options", function () {
    const env = fixture(0);
    const task = {};
    env.wx.getSystemInfo = function (options) {
        options.success(env.originalInfo);
        options.complete(env.originalInfo);
        return task;
    };
    env.context.installSportRunCompatibility(true);
    let count = 0;
    const callback = function (result) { count++; assert.equal(result.brand, "Xiaomi"); };
    const options = { success: callback, complete: callback };
    assert.equal(env.wx.getSystemInfo(options), task);
    assert.equal(options.success, callback);
    assert.equal(options.complete, callback);
    assert.equal(count, 2);
});

test("Promise info is normalized and rejection remains a rejection", async function () {
    const env = fixture(0);
    let fail = false;
    const rejected = new Error("permission denied");
    env.wx.getSystemInfoAsync = function () {
        return fail ? Promise.reject(rejected) : Promise.resolve(env.originalInfo);
    };
    env.context.installSportRunCompatibility(true);
    assert.equal((await env.wx.getSystemInfoAsync()).platform, "android");
    fail = true;
    await assert.rejects(env.wx.getSystemInfoAsync(), function (error) { return error === rejected; });
});

test("failure callbacks do not receive fake successful device info", function () {
    const env = fixture(0);
    const failure = { errMsg: "getSystemInfo:fail denied" };
    env.wx.getSystemInfo = function (options) { options.fail(failure); options.complete(failure); };
    env.context.installSportRunCompatibility(true);
    let count = 0;
    env.wx.getSystemInfo({
        fail: function (value) { assert.equal(value, failure); count++; },
        complete: function (value) { assert.equal(value, failure); count++; }
    });
    assert.equal(count, 2);
});

test("renderer UA and app base info remove PC-specific identity", function () {
    const env = fixture(0);
    const base = { PCKernelVersion: "2.6.0", SDKVersion: "3.18.2", enableDebug: false };
    env.wx.getAppBaseInfo = function () { return base; };
    env.wx.getRendererUserAgent = function (options) {
        options.success({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
    };
    env.context.installSportRunCompatibility(true);
    const info = env.wx.getAppBaseInfo();
    assert.equal(info.SDKVersion, "3.18.2");
    assert.equal(info.enableDebug, false);
    assert.equal("PCKernelVersion" in info, false);
    env.wx.getRendererUserAgent({ success: function (result) {
        assert.match(result.userAgent, /Android 15; Xiaomi/);
        assert.doesNotMatch(result.userAgent, /Windows|Win64/);
    } });
    assert.equal(base.PCKernelVersion, "2.6.0");
});

test("upgrading old patch does not initialize app twice", function () {
    const env = fixture();
    let restores = 0;
    env.context.__hareSportRunCompatibility = { restore: function () { restores++; } };
    assert.equal(env.context.installSportRunCompatibility(true).ok, true);
    assert.equal(restores, 1);
    assert.equal(env.context.__hareSportRunCompatibility.version, 4);
    assert.equal(env.calls.launch, 0);
    assert.equal(env.calls.show, 0);
});

test("server error dialog is not hidden by device profile installation", function () {
    const env = fixture(0);
    vm.runInContext("getCurrentPages()[0].data.errormodelmsg = '小程序运行环境异常！null'", env.context);
    env.context.installSportRunCompatibility(true);
    assert.equal(env.calls.hide, 0);
});

test("PC version, memory and pixel ratio use the shared mobile profile", function () {
    const env = fixture(0);
    Object.assign(env.originalInfo, { version: "4.2.0.53", memorySize: 32627, pixelRatio: 1, devicePixelRatio: 1, benchmarkLevel: -1 });
    env.wx.getAppBaseInfo = function () { return { version: "4.2.0.53", SDKVersion: "3.18.2" }; };
    env.context.installSportRunCompatibility(true);
    const info = env.wx.getSystemInfoSync();
    assert.equal(info.version, "8.0.65");
    assert.equal(info.memorySize, 8192);
    assert.equal(info.pixelRatio, 3);
    assert.equal(info.devicePixelRatio, 3);
    assert.equal(info.benchmarkLevel, 50);
    assert.equal(env.wx.getAppBaseInfo().version, "8.0.65");
    env.context.installSportRunCompatibility(false);
    assert.equal(env.wx.getSystemInfoSync().version, "4.2.0.53");
    assert.equal(env.wx.getSystemInfoSync().memorySize, 32627);
});

test("renderer navigator and pixel ratio are restored to their original descriptors", function () {
    const env = fixture(0);
    const originalNavigator = Object.create({ platform: "Win32", hardwareConcurrency: 12 });
    env.context.navigator = originalNavigator;
    env.context.devicePixelRatio = 1;
    const settings = env.context.getSportRunDeviceProfile();
    const result = env.context.installSportRunRendererProfile(true, settings);
    assert.equal(result.ok, true);
    assert.equal(originalNavigator.platform, "Linux aarch64");
    assert.equal(originalNavigator.hardwareConcurrency, 8);
    assert.equal(originalNavigator.deviceMemory, 8);
    assert.equal(originalNavigator.maxTouchPoints, 5);
    assert.doesNotMatch(originalNavigator.userAgent, /Windows|Win32/);
    assert.equal(env.context.devicePixelRatio, 3);
    env.context.installSportRunRendererProfile(false, settings);
    assert.equal(originalNavigator.platform, "Win32");
    assert.equal(originalNavigator.hardwareConcurrency, 12);
    assert.equal(Object.hasOwn(originalNavigator, "platform"), false);
    assert.equal(Object.hasOwn(originalNavigator, "deviceMemory"), false);
    assert.equal(env.context.devicePixelRatio, 1);
});

test("renderer failure rolls back earlier navigator changes", function () {
    const env = fixture(0);
    env.context.navigator = { platform: "Win32" };
    Object.defineProperty(env.context.navigator, "userAgent", { configurable: false, value: "Windows UA" });
    const result = env.context.installSportRunRendererProfile(true, env.context.getSportRunDeviceProfile());
    assert.equal(result.ok, false);
    assert.equal(env.context.navigator.platform, "Win32");
    assert.equal(env.context.__hareSportRunRendererProfile, undefined);
});

test("device-info-only context works without getApp or getSystemInfoSync", function () {
    const env = fixture();
    env.context.getApp = undefined;
    delete env.wx.getSystemInfoSync;
    env.wx.getDeviceInfo = function () { return env.originalInfo; };
    const result = env.context.installSportRunCompatibility(true);
    assert.equal(result.ok, true);
    assert.equal(result.apis.length, 1);
    assert.equal(result.apis[0], "getDeviceInfo");
    assert.equal(env.wx.getDeviceInfo().brand, "Xiaomi");
    env.context.installSportRunCompatibility(false);
    assert.equal(env.wx.getDeviceInfo(), env.originalInfo);
});

test("read-only APIs are reported while writable APIs remain usable", function () {
    const env = fixture(0);
    Object.defineProperty(env.wx, "getDeviceInfo", { configurable: false, value: function () { return env.originalInfo; } });
    const result = env.context.installSportRunCompatibility(true);
    assert.equal(result.ok, true);
    assert.equal(env.wx.getSystemInfoSync().brand, "Xiaomi");
    assert.equal(result.stats.skipped[0], "getDeviceInfo");
});

test("no matching API leaves application and flags untouched", function () {
    const env = fixture();
    delete env.wx.getSystemInfoSync;
    const result = env.context.installSportRunCompatibility(true);
    assert.equal(result.ok, false);
    assert.equal(env.context.__hareSportRunCompatibility, undefined);
    assert.equal(env.data.platformStatus, 1);
    assert.equal(env.calls.launch, 0);
});

test("counters measure invocations, not discovery or stats reads", function () {
    const env = fixture(0);
    env.context.installSportRunCompatibility(true);
    const installed = env.context.__hareSportRunCompatibility;
    assert.equal(installed.stats().totalCalls, 0);
    env.wx.getSystemInfoSync();
    env.wx.getSystemInfoSync();
    assert.equal(installed.stats().totalCalls, 2);
    const snapshot = installed.stats();
    snapshot.calls.getSystemInfoSync = 999;
    assert.equal(installed.stats().totalCalls, 2);
    assert.equal(installed.stats().calls.getSystemInfoSync, 2);
});
