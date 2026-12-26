// Playwright browser regressions for v1.5.0.116:
// 1. Config Sync shared-memo Undo restores exact playlists & profiles in memory and localStorage
// 2. Rejected profile write fails import, rolls back memory & storage cleanly
// 3. MDBList allRowItems honors availableOnly: true
// 4. Touch seek displays visible, clamped chapter + thumbnail bubble, keeps range indicator remote-only, and clears stale text on cancel
// 5. Enabling automatic PiP alone keeps OSD controls available until _onChange(true)
// 6. Portrait phone 320dp & 360dp meet 13dp/48dp minimums; iPad 768pt bridge agrees with explicit points
const assert = require("node:assert/strict");
const L = require("./lib");

(async () => {
    try {
        // ---- TV: Config Sync + MDBList ----
        const tv = await L.open("tv");
        const tvRes = await tv.page.evaluate(async () => {
            const stored = (k) => JSON.parse(localStorage.getItem("apltv." + k) || "[]");
            const ids = (xs) => xs.map((x) => x.id);

            const backup = TV.configSync.buildSnapshot();
            const before = ids(stored("sources"));
            backup.sources.push({ id: "new-demo", type: "m3u", url: "https://example.invalid/playlist", name: "New demo" });
            backup.profiles.push({ id: "child-demo", name: "Kid", kids: true });
            const apply = TV.configSync.applyImport(backup);
            const after = ids(stored("sources"));
            const undo = TV.configSync.rollbackLastImport();
            const rollback = {
                before, apply, after, undo,
                afterUndo: ids(stored("sources")),
                memory: ids(TV.data.sources()),
                childAfterUndo: !!TV.profiles.get("child-demo")
            };

            const s = TV.configSync.buildSnapshot();
            s.profiles.push({ id: "demo-write", name: "Write test", kids: true });
            const orig = localStorage.setItem;
            localStorage.setItem = (k, v) => {
                if (k === "apltv.profiles") throw new DOMException("Simulated full store", "QuotaExceededError");
                orig.call(localStorage, k, v);
            };
            const failedWrite = {
                result: TV.configSync.applyImport(s),
                inMemory: !!TV.profiles.get("demo-write"),
                persisted: ids(stored("profiles")).includes("demo-write")
            };
            localStorage.setItem = orig;
            TV.configSync.rollbackLastImport();

            const row = { rowId: "review", listId: "demo", availableOnly: true };
            TV.http = async () => ({ status: 200, text: JSON.stringify([{ title: "Missing demo", imdb_id: "tt0000000", id: 9012345 }]) });
            const available = {
                online: (await TV.mdblist.rowData(row, false)).items.length,
                cached: (await TV.mdblist.rowData(row, true)).items.length,
                allRowItems: TV.mdblist.allRowItems(row).length
            };
            return { rollback, failedWrite, available, errors: qa.errors };
        });
        await tv.ctx.close();

        assert.equal(tvRes.errors.length, 0, "no TV fixture errors");
        assert.equal(tvRes.rollback.apply.ok, true);
        assert.ok(tvRes.rollback.after.includes("new-demo"));
        assert.equal(tvRes.rollback.undo, true);
        assert.deepEqual(tvRes.rollback.afterUndo, tvRes.rollback.before, "Undo restores exact stored playlists");
        assert.deepEqual(tvRes.rollback.memory, tvRes.rollback.before, "Undo restores exact in-memory playlists");
        assert.equal(tvRes.rollback.childAfterUndo, false, "Undo removes imported child profile");
        assert.equal(tvRes.failedWrite.result.ok, false, "rejected profile write fails import");
        assert.equal(tvRes.failedWrite.inMemory, false, "rejected profile write leaves memory clean");
        assert.equal(tvRes.failedWrite.persisted, false, "rejected profile write leaves storage clean");
        assert.equal(tvRes.available.online, 0);
        assert.equal(tvRes.available.cached, 0);
        assert.equal(tvRes.available.allRowItems, 0, "MDBList allRowItems honors availableOnly");
        console.log("OK   TV browser regressions (Config Sync Undo, Quota rollback, MDBList allRowItems)");

        // ---- Phone: Touch preview bubble, clamping, PiP confirmation, 320dp/360dp ----
        const phone = await L.open("port");
        const phoneRes = await phone.page.evaluate(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            qa.time = 30000;
            TV.osd.vod({
                url: "https://test.invalid/movie.mkv", title: "Demo", id: "demo", item: { id: "demo", kind: "movie" },
                chapters: [{ start: 0, title: "A" }, { start: 120, title: "B" }],
                trickplay: { interval: 10, urlFor: () => "/icon.png" }
            });
            await wait(700);
            TV.osd.previewTouchSeek(0.5);
            await wait(180);
            const el = (sel) => document.querySelector(sel);
            const bubble = el(".osd__bubble"), title = el(".osd__bchap"), img = el(".osd__trick"), range = el(".osd__seek .bar em");
            const mid = {
                chapter: title.textContent,
                loaded: img.naturalWidth > 0,
                bubbleDisplay: getComputedStyle(bubble).display,
                rangeDisplay: getComputedStyle(range).display,
                chapterWidth: title.getBoundingClientRect().width,
                imageWidth: img.getBoundingClientRect().width,
                time: bubble.querySelector("span").textContent
            };
            // Edge clamping near 0% and 100%
            TV.osd.previewTouchSeek(0.01);
            await wait(80);
            const barRect = el(".osd__seek .bar").getBoundingClientRect();
            const leftRect = bubble.getBoundingClientRect();
            TV.osd.previewTouchSeek(0.99);
            await wait(80);
            const rightRect = bubble.getBoundingClientRect();
            TV.osd.endTouchSeek(true);
            await wait(60);
            const afterCancel = {
                bubbleDisplay: getComputedStyle(bubble).display,
                chapter: title.textContent,
                time: bubble.querySelector("span").textContent
            };

            TV.osd.touchShow();
            const controls = () => el("#osd").classList.contains("is-shown");
            const before = controls();
            TV.setPref("autoPip", true);
            TV.pip._onChange(false); // denied or cancelled
            await wait(150);
            const pip = { before, armed: qa.pipEnabled, active: TV.pip.active(), after: controls() };

            const sizes = [];
            for (const [sw, sh, dpr] of [[1080, 2400, 3], [640, 1280, 2], [720, 1440, 1]]) {
                Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
                TV.mobile.applyViewport(sw, sh, true);
                const logical = sw / dpr;
                const metric = (k) => Number((parseFloat(document.documentElement.style.getPropertyValue(k)) * logical / 720).toFixed(2));
                sizes.push({ sw, dpr, logical, fontDp: metric("--p-txt"), tapDp: metric("--p-tap") });
            }
            return {
                mid,
                clampedLeft: leftRect.left >= barRect.left - 2,
                clampedRight: rightRect.right <= barRect.right + 2,
                afterCancel,
                pip,
                sizes,
                errors: qa.errors
            };
        });
        await phone.ctx.close();

        assert.equal(phoneRes.errors.length, 0, "no phone fixture errors");
        assert.equal(phoneRes.mid.chapter, "B");
        assert.equal(phoneRes.mid.loaded, true);
        assert.notEqual(phoneRes.mid.bubbleDisplay, "none");
        assert.equal(phoneRes.mid.rangeDisplay, "none", "range bar remains remote-only during touch drag");
        assert.ok(phoneRes.mid.chapterWidth > 0 && phoneRes.mid.imageWidth > 0, "chapter & thumbnail have rendered width");
        assert.ok(phoneRes.mid.time.length > 0, "bubble shows preview timestamp");
        assert.equal(phoneRes.clampedLeft, true, "bubble clamped on left edge");
        assert.equal(phoneRes.clampedRight, true, "bubble clamped on right edge");
        assert.equal(phoneRes.afterCancel.bubbleDisplay, "none", "bubble hides on cancel");
        assert.equal(phoneRes.afterCancel.chapter, "", "stale chapter cleared on cancel");
        assert.equal(phoneRes.afterCancel.time, "", "stale time cleared on cancel");
        assert.equal(phoneRes.pip.before, true);
        assert.equal(phoneRes.pip.armed, true);
        assert.equal(phoneRes.pip.active, false);
        assert.equal(phoneRes.pip.after, true, "denied PiP keeps controls visible");
        assert.ok(phoneRes.sizes.some((s) => s.logical === 360 && s.fontDp >= 13 && s.tapDp >= 48), "360dp meets 13/48dp");
        assert.ok(phoneRes.sizes.some((s) => s.logical === 320 && s.fontDp >= 13 && s.tapDp >= 48), "320dp meets 13/48dp");
        console.log("OK   Phone browser regressions (touch seek bubble/clamp/cancel, PiP confirmation, 320dp/360dp)");

        // ---- iPad: bridge points agree with explicit points ----
        const tablet = await L.open("tablet", { ios: true });
        const tabRes = await tablet.page.evaluate(() => {
            Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
            function vars(explicit) {
                TV.mobile.applyViewport(768, 1024, true, null, explicit);
                return ["--p-txt", "--p-tap"].map((k) => document.documentElement.style.getPropertyValue(k));
            }
            return { ios: TV.IOS, fromBridge: vars(), explicitPoints: vars(768), errors: qa.errors };
        });
        await tablet.ctx.close();

        assert.equal(tabRes.errors.length, 0, "no tablet fixture errors");
        assert.equal(tabRes.ios, true);
        assert.deepEqual(tabRes.fromBridge, tabRes.explicitPoints, "iPad bridge points not double-divided");
        console.log("OK   iPad browser regression (points not double-divided)");
        console.log("ALL v116 BROWSER REGRESSIONS PASS");
    } finally {
        await L.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
