// Tests v1.5.0.114 Deliverable 6: Encrypted Config Export/Restore (AES-256-GCM + PBKDF2, secret stripping,
// wrong-password rejection, reversible rollback, HTTPS WebDAV enforcement) + Simkl linking & Trakt mutual exclusion.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const cfgSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "config-sync.js"), "utf8");
const simklSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "simkl.js"), "utf8");

(async () => {
    // 1. Encrypted config export/restore, secret stripping, wrong-password rejection, rollback & HTTPS WebDAV
    const store = {
        sources: [{ id: "s1", type: "xtream", name: "My IPTV", server: "http://user:secret@panel.example", user: "alice", pass: "SUPERSECRET", url: "https://ex.com/list.m3u?password=LEAK" }],
        profiles: [{ id: "p1", name: "Main", kids: false, pin: "1234" }, { id: "p2", name: "Kids", kids: true, pin: "9999" }]
    };
    let savedHome = { categories: [{ kind: "lang", code: "en" }] };
    const TV = {
        load: (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d),
        save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); return true; },
        data: { sources: () => JSON.parse(JSON.stringify(store.sources)) },
        profiles: { list: () => JSON.parse(JSON.stringify(store.profiles)), active: () => ({ id: "p1" }), isKids: () => false },
        homeConfig: { get: () => JSON.parse(JSON.stringify(savedHome)), save: (v) => { savedHome = JSON.parse(JSON.stringify(v)); return JSON.parse(JSON.stringify(savedHome)); } },
        http: () => Promise.resolve({ status: 200, text: "{}" })
    };
    const win = { TV, crypto: webcrypto, TextEncoder, TextDecoder, btoa: (s) => Buffer.from(s, "binary").toString("base64"), atob: (s) => Buffer.from(s, "base64").toString("binary") };
    vm.runInNewContext(cfgSrc, { window: win, TV, crypto: webcrypto, TextEncoder, TextDecoder, Buffer, Uint8Array });

    const snap = win.TV.configSync.buildSnapshot();
    const rawSnap = JSON.stringify(snap);
    assert.ok(!rawSnap.includes("SUPERSECRET"), "source password excluded from snapshot");
    assert.ok(!rawSnap.includes("LEAK"), "URL query password stripped from snapshot");
    assert.ok(!rawSnap.includes("1234") && !rawSnap.includes("9999"), "profile PINs excluded from snapshot");
    assert.equal(snap.sources[0].needsCredentials, true, "flags source needing credentials on receiving device");
    assert.equal(snap.profiles[1].kids, true, "preserves Kids flag");

    const enc = await win.TV.configSync.encryptExport("correct-horse-battery", snap);
    assert.ok(!enc.includes("My IPTV"), "ciphertext does not leak plaintext");

    // Wrong passphrase rejected cleanly
    await assert.rejects(() => win.TV.configSync.decryptImport(enc, "wrong-password"), /Wrong passphrase/);

    // Decrypt + preview + apply + rollback (including child profile restore & rollback!)
    const dec = await win.TV.configSync.decryptImport(enc, "correct-horse-battery");
    dec.sources.push({ id: "s2", type: "m3u", name: "Imported", url: "https://example.com/a.m3u", needsCredentials: false });
    dec.profiles.push({ id: "p3-kid", name: "Restored Kid", kids: true });
    const pv = win.TV.configSync.previewImport(dec);
    assert.equal(pv.sourcesAdded, 1);
    assert.equal(pv.kidsPreserved, 2);
    win.TV.configSync.applyImport(dec);
    assert.equal(store.sources.length, 2, "import adds new source");
    assert.ok(store.profiles.some((p) => p.id === "p3-kid" && p.kids === true), "import restores child profile to storage");
    assert.equal(win.TV.configSync.rollbackLastImport(), true, "rollback succeeds");
    assert.equal(store.sources.length, 1, "rollback restores original sources");
    assert.ok(!store.profiles.some((p) => p.id === "p3-kid"), "rollback removes restored child profile");

    // WebDAV rejects non-HTTPS
    await assert.rejects(() => win.TV.configSync.webdavPush("http://insecure.example/aura.json", "", "correct-horse-battery"), /HTTPS/);
    console.log("OK   Encrypted config export/restore, secret stripping, rollback & HTTPS WebDAV passed");

    // 1b. Real shared-memo core.js + real profiles.js: Undo playlist isolation & per-store write-failure rollback + recovery
    {
        const coreSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "core.js"), "utf8");
        const profSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "profiles.js"), "utf8");
        const lsMap = Object.create(null);
        lsMap["apltv.sources"] = JSON.stringify([{ id: "orig-1", type: "m3u", name: "Original", url: "https://example.invalid/orig.m3u" }]);
        lsMap["apltv.profiles"] = JSON.stringify([{ id: "default", name: "Default", color: "#0a84ff", kids: false, pin: "" }]);
        lsMap["apltv.auraHomeConfig"] = JSON.stringify({ categories: [{ kind: "lang", code: "en", type: "both", genres: [] }], showMyList: true, showRecommended: true });
        let failKey = null;
        const lsObj = {
            get length() { return Object.keys(lsMap).length; },
            key: (i) => Object.keys(lsMap)[i] || null,
            getItem: (k) => (k in lsMap ? lsMap[k] : null),
            setItem: (k, v) => {
                if (failKey && (failKey === "*" || k === failKey)) {
                    const err = new Error("Simulated QuotaExceededError on " + k);
                    err.name = "QuotaExceededError";
                    throw err;
                }
                lsMap[k] = String(v);
            },
            removeItem: (k) => { delete lsMap[k]; }
        };
        const mkStubEl = () => ({ style: {}, scrollHeight: 1, appendChild() {}, removeChild() {}, classList: { toggle() {}, add() {}, remove() {} } });
        const docStub = { documentElement: mkStubEl(), body: mkStubEl(), createElement: mkStubEl, addEventListener() {} };
        const realWin = {
            document: docStub,
            navigator: { language: "en-US", userAgent: "Node" },
            localStorage: lsObj,
            addEventListener() {},
            console,
            TV: { t: (s) => s }
        };
        realWin.window = realWin;
        const sandbox = {
            window: realWin, document: docStub, navigator: realWin.navigator, localStorage: lsObj,
            setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
            console, Date, Math, Promise, crypto: webcrypto, TextEncoder, TextDecoder, Buffer, Uint8Array,
            btoa: (s) => Buffer.from(s, "binary").toString("base64"),
            atob: (s) => Buffer.from(s, "base64").toString("binary")
        };
        vm.runInNewContext(coreSrc, sandbox);
        vm.runInNewContext(profSrc, sandbox);
        realWin.TV.data = { sources: () => realWin.TV.load("sources", []) };
        let curHome = JSON.parse(lsMap["apltv.auraHomeConfig"]);
        realWin.TV.homeConfig = {
            get: () => JSON.parse(JSON.stringify(curHome)),
            save: (cfg) => {
                if (realWin.TV.save("auraHomeConfig", cfg) === false) return null;
                curHome = JSON.parse(JSON.stringify(cfg));
                return JSON.parse(JSON.stringify(curHome));
            }
        };
        vm.runInNewContext(cfgSrc, sandbox);

        // Shared-memo Undo test (also verifies duplicate IDs in snapshot are deduped)
        const b1 = realWin.TV.configSync.buildSnapshot();
        b1.sources.push({ id: "dup-1", type: "m3u", name: "Dup A", url: "https://example.invalid/a" });
        b1.sources.push({ id: "dup-1", type: "m3u", name: "Dup B", url: "https://example.invalid/b" });
        b1.profiles.push({ id: "kid-real", name: "Kid Real", kids: true });
        const app1 = realWin.TV.configSync.applyImport(b1);
        assert.equal(app1.ok, true);
        assert.deepEqual(JSON.parse(lsMap["apltv.sources"]).map((x) => x.id), ["orig-1", "dup-1"], "deduped source persisted");
        assert.ok(realWin.TV.profiles.get("kid-real"), "real profiles.js holds restored child");
        assert.equal(realWin.TV.configSync.rollbackLastImport(), true);
        assert.deepEqual(JSON.parse(lsMap["apltv.sources"]).map((x) => x.id), ["orig-1"], "persisted sources exact after Undo");
        assert.deepEqual(Array.from(realWin.TV.data.sources().map((x) => x.id)), ["orig-1"], "in-memory sources exact after Undo");
        assert.equal(realWin.TV.profiles.get("kid-real"), null, "real profiles.js removed child on Undo");

        // Test independent write failure on each store (sources, profiles, auraHomeConfig)
        for (const targetKey of ["apltv.sources", "apltv.profiles", "apltv.auraHomeConfig"]) {
            const snapFail = realWin.TV.configSync.buildSnapshot();
            snapFail.sources.push({ id: "fail-src-" + targetKey, type: "m3u", name: "FailSrc", url: "https://example.invalid/f" });
            snapFail.profiles.push({ id: "fail-kid-" + targetKey, name: "FailKid", kids: true });
            snapFail.homeConfig = { active: { categories: [{ kind: "lang", code: "fr", type: "both", genres: [] }], showMyList: true, showRecommended: true } };
            failKey = targetKey;
            const res = realWin.TV.configSync.applyImport(snapFail);
            failKey = null;
            assert.equal(res.ok, false, "import fails when " + targetKey + " write is rejected");
            assert.deepEqual(JSON.parse(lsMap["apltv.sources"]).map((x) => x.id), ["orig-1"], "sources rolled back in storage after " + targetKey + " fail");
            assert.deepEqual(Array.from(realWin.TV.data.sources().map((x) => x.id)), ["orig-1"], "sources rolled back in memory after " + targetKey + " fail");
            assert.equal(realWin.TV.profiles.get("fail-kid-" + targetKey), null, "profiles rolled back in memory after " + targetKey + " fail");
            assert.ok(!JSON.parse(lsMap["apltv.profiles"]).some((p) => p.id === "fail-kid-" + targetKey), "profiles rolled back in storage after " + targetKey + " fail");
            assert.equal(realWin.TV.homeConfig.get().categories[0].code, "en", "homeConfig preserved after " + targetKey + " fail");
        }

        // Test recoverable snapshot kept if rollback itself fails, then succeeds once storage recovers
        const snapRec = realWin.TV.configSync.buildSnapshot();
        snapRec.sources.push({ id: "rec-src", type: "m3u", name: "Rec", url: "https://example.invalid/r" });
        snapRec.profiles.push({ id: "rec-kid", name: "RecKid", kids: true });
        assert.equal(realWin.TV.configSync.applyImport(snapRec).ok, true);
        failKey = "*";
        assert.equal(realWin.TV.configSync.rollbackLastImport(), false, "rollback returns false when storage is full");
        failKey = null;
        assert.equal(realWin.TV.configSync.rollbackLastImport(), true, "retained snapshot recovers once storage is writable");
        assert.deepEqual(JSON.parse(lsMap["apltv.sources"]).map((x) => x.id), ["orig-1"], "recovered sources match pre-import");
        assert.equal(realWin.TV.profiles.get("rec-kid"), null, "recovered profiles match pre-import");
        console.log("OK   Real core.js + profiles.js shared-memo Undo, per-store write-failure rollback & recovery passed");
    }

    // 2. Simkl PIN linking, preview & Trakt mutual-exclusion guard
    let traktOn = false;
    const ls = Object.create(null);
    const TV2 = {
        PREVIEW: true,
        load: (k, d) => (k === "simklClientId" ? "simkl-cid" : d),
        profiles: { active: () => ({ id: "p1" }), isKids: () => false },
        traktAccount: { isConnected: () => traktOn, getOpts: () => ({ scrobble: traktOn, history: false, resume: false }) },
        http: (url) => {
            if (url.includes("/oauth/pin?")) return Promise.resolve({ status: 200, text: JSON.stringify({ user_code: "ABCD", verification_url: "https://simkl.com/pin" }) });
            if (url.includes("/oauth/pin/ABCD")) return Promise.resolve({ status: 200, text: JSON.stringify({ result: "OK", access_token: "sk_tok" }) });
            if (url.includes("/sync/all-items/")) return Promise.resolve({ status: 200, text: JSON.stringify({ movies: [1, 2], shows: [1], anime: [1, 2, 3] }) });
            return Promise.resolve({ status: 404, text: "{}" });
        }
    };
    const win2 = {
        TV: TV2,
        localStorage: { getItem: (k) => ls[k] || null, setItem: (k, v) => { ls[k] = v; }, removeItem: (k) => { delete ls[k]; } }
    };
    vm.runInNewContext(simklSrc, { window: win2, TV: TV2 });

    const pin = await win2.TV.simkl.startPinPair();
    assert.equal(pin.user_code, "ABCD");
    const polled = await win2.TV.simkl.pollPin("ABCD");
    assert.equal(polled.connected, true);
    assert.equal(win2.TV.simkl.canEnableAutoSync(), true, "auto-sync allowed when Trakt auto-sync is off");
    traktOn = true;
    assert.equal(win2.TV.simkl.canEnableAutoSync(), false, "auto-sync blocked while Trakt auto-sync is active on same profile");
    const spv = await win2.TV.simkl.previewImport();
    assert.equal(spv.movies, 2);
    assert.equal(spv.shows, 1);
    assert.equal(spv.anime, 3);
    win2.TV.simkl.disconnect();
    assert.equal(win2.TV.simkl.isConnected(), false);
    console.log("OK   Simkl PIN linking, import preview & Trakt mutual-exclusion guard passed");
    console.log("ALL v114 CONFIG SYNC & SIMKL TESTS PASS");
})().catch((e) => { console.error(e); process.exit(1); });
