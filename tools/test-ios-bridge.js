// Verifies Aura TV's iOS WKWebView bridge contract, platform flags, updater routing,
// player engine reporting, and safe-area inset CSS variable handling in Node VM.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeDomStub() {
    const classSet = () => {
        const s = new Set();
        return {
            add: (...xs) => xs.forEach((x) => s.add(x)),
            remove: (...xs) => xs.forEach((x) => s.delete(x)),
            contains: (x) => s.has(x),
            toggle: (x, force) => {
                if (force === undefined) {
                    if (s.has(x)) { s.delete(x); return false; }
                    s.add(x); return true;
                }
                if (force) s.add(x); else s.delete(x);
                return !!force;
            },
            _set: s
        };
    };
    const vars = {};
    const makeEl = (tag) => ({
        tagName: String(tag || "DIV").toUpperCase(),
        style: { setProperty: (k, v) => { vars[k] = v; }, getPropertyValue: (k) => vars[k] || "" },
        classList: classSet(),
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] || ""; },
        appendChild(c) { this.lastChild = c; return c; },
        removeChild() {},
        addEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        scrollHeight: 1,
        innerHTML: "",
        textContent: ""
    });
    const meta = makeEl("meta");
    meta.setAttribute("name", "viewport");
    meta.setAttribute("content", "width=1920, height=1080, user-scalable=no");
    const docEl = makeEl("html");
    const body = makeEl("body");
    const elsById = {};
    const document = {
        documentElement: docEl,
        body,
        createElement: makeEl,
        getElementById: (id) => elsById[id] || null,
        querySelector: (sel) => sel === "meta[name='viewport']" ? meta : null,
        querySelectorAll: () => [],
        addEventListener() {},
        hidden: false
    };
    return { document, docEl, body, meta, vars };
}

function makeIosBridgeMock(posted, syncCalls) {
    const state = {
        model: "Apple iPhone16,2",
        version: "1.5.0.75",
        canUhd: true,
        isMobile: true,
        isWifi: true,
        memory: JSON.stringify({ total: 8192, free: 2048, small: false, heap: 0 }),
        viewportInfo: JSON.stringify({ w: 393, h: 852, mobile: true, tv: false, insets: { t: 59, b: 34, l: 0, r: 0 } }),
        brightness: 0.7,
        volume: 0.6,
        debridStatus: JSON.stringify({ rd: true, tb: false, scrapers: true }),
        duration: 0,
        position: 0,
        tracks: "[]",
        current: "[]",
        videoTracks: "{}",
        stats: "{}"
    };
    const promptFn = (msg) => {
        syncCalls.push(msg);
        return "{}";
    };
    // Extract the actual JS template from ios/AuraTV/WebBridge.swift and execute it.
    const swift = read("ios/AuraTV/WebBridge.swift");
    const match = swift.match(/let js = """([\s\S]*?)"""/);
    assert.ok(match, "Could not locate JS bootstrap template in WebBridge.swift");
    const js = match[1]
        .replace("\\(stateJson)", JSON.stringify(state))
        .replace("\\(syncPrefix)", "__auraSync:");
    const ctx = {
        webkit: { messageHandlers: { aura: { postMessage: (m) => posted.push(m) } } },
        prompt: promptFn
    };
    ctx.window = ctx;
    vm.runInNewContext(js, ctx);
    return ctx;
}

// 1. Verify bridge API surface and omitted Android-only hooks
const posted = [];
const syncCalls = [];
const bridgeCtx = makeIosBridgeMock(posted, syncCalls);
const B = bridgeCtx.APLAndroid;
assert.ok(B, "APLAndroid must be defined on iOS");
assert.equal(B.platform(), "ios");
assert.equal(B.supportsExoSdr(), false);
assert.equal(B.isTv(), false);
assert.equal(B.isMobile(), true);
assert.equal(B.typeText, undefined, "typeText must be omitted on iOS so native <input> works");
assert.equal(B.installApkUpdate, undefined, "installApkUpdate must be omitted on iOS");
assert.equal(B.debridStatus(), JSON.stringify({ rd: true, tb: false, scrapers: true }));
B.setDebridKeys("", "tb123");
assert.deepEqual(JSON.parse(B.debridStatus()), { rd: false, tb: true, scrapers: true });
assert.equal(posted.some((m) => m.op === "setDebridKeys"), true);
assert.equal(B.exportDiagLog("{}"), "{}");
assert.ok(syncCalls.some((s) => s.startsWith("__auraSync:") && s.includes("exportDiagLog")));
assert.equal(B.exportDiagLog(JSON.stringify({ share: true, settings: {}, jsLogs: [] })), "{}");
assert.ok(syncCalls.some((s) => {
    if (!s.startsWith("__auraSync:")) return false;
    const msg = JSON.parse(s.slice("__auraSync:".length));
    return msg.op === "exportDiagLog" && JSON.parse(msg.args[0]).share === true;
}));

// Check required methods across core/player/updater/stremio/settings/osd/touch/helper
const requiredMethods = [
    "platform", "model", "version", "canUhd", "isTv", "isMobile", "viewportInfo",
    "setDisplayMode", "setFullscreen", "setOrientation", "isWifi", "memory", "light",
    "exit", "background", "startHelper", "openLink", "openExternal", "request", "shelf",
    "editing", "toneSession", "adjustTone", "supportsExoSdr", "open", "prepare", "play",
    "pause", "stop", "close", "seek", "duration", "position", "rect", "method", "tracks",
    "current", "select", "subtitles", "property", "stats", "audioVad", "videoTracks",
    "selectVideo", "audioDelay", "suspend", "restore", "getBrightness", "setBrightness",
    "resetBrightness", "getVolume", "setVolume", "debridStatus", "setDebridKeys",
    "setScrapersEnabled", "setScraperIndexes", "testDebridAsync", "scrapeAsync",
    "scrapeWithStatusAsync", "resolveDebridAsync", "vodLog", "exportVodLog",
    "exportDiagLog", "clearVodLog", "crashReport", "crashDone"
];
for (const m of requiredMethods) {
    assert.equal(typeof B[m], "function", `Missing iOS bridge method: APLAndroid.${m}`);
}

// 2. Verify core.js sets TV.IOS=true, TV.ANDROID=true, TV.PLATFORM="ios", TV.SMALL=false
const dom = makeDomStub();
const storage = {};
const coreWindow = {
    APLAndroid: B,
    navigator: { language: "en-US", userAgent: "AuraTV-iOS" },
    localStorage: {
        getItem: (k) => (k in storage ? storage[k] : null),
        setItem: (k, v) => { storage[k] = String(v); },
        removeItem: (k) => { delete storage[k]; },
        key: () => null,
        length: 0
    },
    addEventListener() {},
    document: dom.document,
    console,
    TV: { t: (s) => s }
};
coreWindow.window = coreWindow;
const coreSrc = read("app/js/core.js");
const noop = () => {};
vm.runInNewContext(coreSrc, {
    window: coreWindow,
    document: dom.document,
    navigator: coreWindow.navigator,
    localStorage: coreWindow.localStorage,
    setTimeout: noop,
    setInterval: noop,
    clearTimeout: noop,
    clearInterval: noop,
    console,
    Date,
    Math,
    Promise
});
assert.equal(coreWindow.TV.IOS, true);
assert.equal(coreWindow.TV.ANDROID, true);
assert.equal(coreWindow.TV.PLATFORM, "ios");
assert.equal(coreWindow.TV.SMALL, false);
assert.equal(dom.docEl.classList.contains("is-ios"), true);
assert.equal(coreWindow.TV.RAM_MB, 8192);

// 3. Verify player.js reports engine="KSPlayer" on iOS
const playerWin = {
    TV: { IOS: true, ANDROID: true, pref: () => null, onPref: noop, load: (k, d) => d, save: noop, log: noop, toast: noop, t: (s) => s },
    webapis: { avplay: new Proxy({ open: noop, setListener: noop, prepareAsync: (ok) => ok && ok() }, { get: (o, k) => o[k] || noop }) },
    APLAndroid: B
};
vm.runInNewContext(read("app/js/player.js"), {
    window: playerWin,
    document: dom.document,
    setTimeout: noop,
    clearTimeout: noop,
    setInterval: noop,
    clearInterval: noop,
    console
});
playerWin.TV.player.play("https://example.invalid/test.mkv", { live: false });
assert.equal(playerWin.TV.player.stats().engine, "KSPlayer");

// 4. Verify touch.js safe-area CSS vars and viewport-fit=cover on iOS vs 0px on Android
const touchWin = {
    TV: { IOS: true, ANDROID: true, KEY: { RETURN: 10009, LEFT: 37, RIGHT: 39, UP: 38, DOWN: 40, ENTER: 13 }, t: (s) => s, esc: (s) => s, onLayout: [] },
    addEventListener: noop,
    APLAndroid: B
};
vm.runInNewContext(read("app/js/touch.js"), {
    window: touchWin,
    document: dom.document,
    setTimeout: noop,
    clearTimeout: noop,
    console,
    Date,
    Math
});
assert.equal(dom.meta.getAttribute("content").includes("viewport-fit=cover"), true);
// Portrait iPhone 393x852 -> virtual width 720, scale = 720/393 ~= 1.832, sat = round(59*scale)=108, sab = round(34*scale)=62
assert.equal(dom.vars["--sat"], "108px");
assert.equal(dom.vars["--sab"], "62px");
assert.equal(dom.vars["--sal"], "0px");
assert.equal(dom.vars["--sar"], "0px");

// Android call without insets must reset vars to 0px and omit viewport-fit=cover
touchWin.TV.IOS = false;
touchWin.TV.mobile.applyViewport(1920, 1080, false);
assert.equal(dom.meta.getAttribute("content").includes("viewport-fit=cover"), false);
assert.equal(dom.vars["--sat"], "0px");
assert.equal(dom.vars["--sab"], "0px");

// 5. Verify updater.js targets aura-tv-ios-latest & aura-tv-ios.ipa on iOS
const fetched = [];
const updWin = {
    TV: {
        IOS: true, ANDROID: true, PLATFORM: "ios", PREVIEW: false,
        t: (s, m) => s, esc: (s) => s, log: noop, toast: noop, pref: () => null, setPref: noop,
        $: () => null, el: () => dom.document.createElement("div")
    },
    TV_UPDATE: {
        LOADER: 1, REPO: "sunil2linus/APL-TV", BRANCH: "aura-tv",
        RAW: "https://raw.githubusercontent.com/sunil2linus/APL-TV/aura-tv/app/",
        KEY: "apltv.bundle", running: "1.5.0.74", installed: "1.5.0.74", fromBundle: false,
        cmp: (a, b) => {
            const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
            for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
                if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
            }
            return 0;
        }
    },
    APLAndroid: Object.assign({}, B, { version: () => "1.5.0.74" }),
    fetch: (url) => {
        fetched.push(url);
        if (url.includes("version.json")) {
            return Promise.resolve({
                ok: true,
                text: () => Promise.resolve(JSON.stringify({
                    version: "1.5.0.75",
                    platforms: {
                        android: { package: "1.5.0.73", apkUrl: "https://example.invalid/android.apk" },
                        ios: { package: "1.5.0.75", ipaUrl: "https://example.invalid/aura-tv-ios.ipa" }
                    }
                }))
            });
        }
        return Promise.resolve({
            ok: true,
            text: () => Promise.resolve(JSON.stringify({
                body: "Aura TV 1.5.0.75 for iPhone & iPad",
                assets: [{ name: "aura-tv-ios.ipa", state: "uploaded", size: 123456 }]
            }))
        });
    },
    localStorage: coreWindow.localStorage
};
vm.runInNewContext(read("app/js/updater.js"), {
    window: updWin,
    document: dom.document,
    setTimeout: noop,
    clearTimeout: noop,
    setInterval: noop,
    console,
    Promise,
    Date
});
// 6. Verify HelperServer.swift timeshift URL pre-validation & URLSession lifecycle
const helperSwift = read("ios/AuraTV/HelperServer.swift");
assert.ok(helperSwift.includes("var sessionClosed = false"), "TsRec must track sessionClosed for single-invalidation");

const finishMatch = helperSwift.match(/private func finishSession\(of rec: TsRec, cancel: Bool\) \{[\s\S]*?\n    \}/);
assert.ok(finishMatch, "HelperServer.swift must define finishSession(of:cancel:)");
assert.ok(finishMatch[0].includes("if !rec.sessionClosed"), "finishSession must guard single invalidation with sessionClosed");
assert.ok(finishMatch[0].includes("rec.session = nil"), "finishSession must nil out rec.session under lock");
assert.ok(finishMatch[0].includes("session.invalidateAndCancel()"), "finishSession must support invalidateAndCancel()");
assert.ok(finishMatch[0].includes("session.finishTasksAndInvalidate()"), "finishSession must support finishTasksAndInvalidate()");

const tsStopMatch = helperSwift.match(/private func tsStop\(only target: TsRec\? = nil\) \{[\s\S]*?\n    \}/);
assert.ok(tsStopMatch, "tsStop must accept optional target for per-recording ownership isolation");
assert.ok(tsStopMatch[0].includes("if tsRec === target"), "tsStop(only:) must only nil tsRec when tsRec === target");
assert.ok(tsStopMatch[0].includes("finishSession(of: rec, cancel: true)"), "tsStop must delegate session teardown to finishSession(of:cancel:true)");

const tsStartMatch = helperSwift.match(/private func tsStart\(urlStr: String\) -> String\? \{[\s\S]*?\n    \}/);
assert.ok(tsStartMatch, "Could not locate tsStart in HelperServer.swift");
const urlGuardIdx = tsStartMatch[0].indexOf("guard let url = URL(string: trimmed)");
const tsRecInitIdx = tsStartMatch[0].indexOf("TsRec(");
const urlSessionIdx = tsStartMatch[0].indexOf("URLSession(");
assert.ok(urlGuardIdx !== -1 && tsRecInitIdx !== -1 && urlSessionIdx !== -1, "tsStart must validate URL and construct TsRec/URLSession");
assert.ok(urlGuardIdx < tsRecInitIdx && urlGuardIdx < urlSessionIdx, "tsStart must validate URL before creating TsRec or URLSession");
assert.ok(tsStartMatch[0].includes('scheme == "http" || scheme == "https"') && tsStartMatch[0].includes("url.host != nil"), "tsStart must validate http/https scheme and non-nil host");
assert.ok(tsStartMatch[0].includes("tsStop(only: rec)"), "tsStart timeout/firstErr must call tsStop(only: rec)");

const delegateMatch = helperSwift.match(/private final class TsStreamDelegate[\s\S]*?\n    \}/);
assert.ok(delegateMatch, "Could not locate TsStreamDelegate in HelperServer.swift");
assert.ok(delegateMatch[0].includes("if rec.stopped || code != 200"), "didReceive response must reject stopped rec or non-200 status");
assert.ok(delegateMatch[0].includes("server?.finishSession(of: rec, cancel: true)"), "didReceive response failure must cancel session via finishSession");
assert.ok(delegateMatch[0].includes("server?.finishSession(of: rec, cancel: false)"), "didCompleteWithError must finish session without deleting segments");
assert.ok(!delegateMatch[0].includes("removeItem"), "TsStreamDelegate must preserve rec.segs on disk on natural completion");

const tsWriteMatch = helperSwift.match(/private func tsWrite\(rec: TsRec, chunk: Data\) \{[\s\S]*?\n    \}/);
assert.ok(tsWriteMatch, "Could not locate tsWrite in HelperServer.swift");
const stoppedGuards = tsWriteMatch[0].match(/guard !rec\.stopped else \{ tsLock\.unlock\(\); return \}/g) || [];
assert.equal(stoppedGuards.length, 2, "tsWrite must check !rec.stopped under tsLock before segment creation and before updating rec.total");

updWin.TV.updater.check(false).then(() => {
    assert.ok(fetched.some((u) => u.includes("/releases/tags/aura-tv-ios-latest")), "updater must query aura-tv-ios-latest on iOS");
    const avail = updWin.TV.updater.available();
    assert.ok(avail, "updater should detect available iOS IPA update");
    assert.equal(avail.version, "1.5.0.75");
    assert.equal(avail.kind, "apk");
    console.log("all iOS bridge checks passed");
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
