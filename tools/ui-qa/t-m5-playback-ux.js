"use strict";
const { chromium } = require("playwright");
const path = require("path");
const http = require("http");
const fs = require("fs");

const APP_DIR = path.join(__dirname, "..", "..", "app");
const SHOT_DIR = process.env.SHOT_DIR || "";
const MIME = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

function startServer() {
    return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
            const p = path.join(APP_DIR, (req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0]));
            if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
            res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" });
            fs.createReadStream(p).pipe(res);
        });
        srv.listen(0, "127.0.0.1", () => resolve({ srv, url: "http://127.0.0.1:" + srv.address().port }));
    });
}

(async () => {
    const { srv, url } = await startServer();
    const browser = await chromium.launch({ headless: true, channel: process.env.QA_BROWSER || undefined });
    const errors = [];

    // 1. TV (1920x1080) tests: E1 badges in TV.menu, E4 password reveal + Finish Setup Later, E5 Recent Searches, M2/M3 shots
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.route("**/*", r => r.request().url().startsWith("http://127.0.0.1:") ? r.continue() : r.abort());
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.addInitScript(() => {
        localStorage.setItem("apltv.auraFirstRunV2", "1");
        localStorage.setItem("apltv.auraHomeSetupV1", "1");
        localStorage.setItem("apltv.traktClientId", "qa-trakt-cid");
    });
    await page.route("https://api.trakt.tv/**", (route) => {
        const u = route.request().url();
        if (u.includes("/lists/popular")) {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "X-Pagination-Page": "1", "X-Pagination-Page-Count": "1" },
                body: JSON.stringify([
                    { like_count: 1420, comment_count: 12, list: { name: "Top Sci-Fi Classics", description: "Essential sci-fi films curated by the community.", item_count: 42, likes: 1420, updated_at: "2026-12-20T00:00:00Z", ids: { trakt: 101, slug: "top-scifi" }, user: { username: "scififan" } } },
                    { like_count: 980, comment_count: 8, list: { name: "Weekend Thrillers", description: "Fast-paced thrillers for movie night.", item_count: 28, likes: 980, updated_at: "2026-12-22T00:00:00Z", ids: { trakt: 102, slug: "weekend-thrillers" }, user: { username: "cinephile" } } }
                ])
            });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });

    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.TV && window.TV.menu && window.TV.fieldPrompt && window.TV.firstRun && window.TV.views && window.TV.views.search, { timeout: 10000 });

    // Test E1 TV.menu structured badges + rightText + swatch
    const menuRes = await page.evaluate(() => {
        TV.menu("Versions", [
            { header: "On-Device Scrapers (2)" },
            { label: "Torrentio", badges: [{ text: "4K", kind: "res" }, { text: "DV", kind: "hdr" }, { text: "Atmos", kind: "audio" }, { text: "\u26A1 Cached", kind: "cached" }], rightText: "18.4 GB", check: true, focus: true, run: function () {} },
            { label: "Comet", badges: [{ text: "1080p", kind: "res" }, { text: "EN", kind: "lang" }], rightText: "3.1 GB", run: function () {} }
        ]);
        return {
            badges: document.querySelectorAll("#menu .vbadge").length,
            rightTexts: Array.from(document.querySelectorAll("#menu .menu__right")).map((n) => n.textContent)
        };
    });
    if (menuRes.badges < 6 || menuRes.rightTexts[0] !== "18.4 GB") {
        throw new Error("E1 menu badges failed: " + JSON.stringify(menuRes));
    }
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, "m5_versions_badges_tv.png") });
    console.log("OK   E1 Versions menu renders structured badges and right-aligned sizes");

    // Capture M2 Trakt picker screenshot if SHOT_DIR set
    if (SHOT_DIR) {
        await page.evaluate(() => { TV.$("menu").classList.remove("is-open"); TV.trakt.openPicker(); });
        await page.waitForSelector(".tpick__card", { timeout: 6000 });
        await page.screenshot({ path: path.join(SHOT_DIR, "m2_trakt_picker_tv.png") });
        await page.evaluate(() => { const el = document.querySelector(".tpick"); if (el && el.parentNode) el.parentNode.removeChild(el); });
    }

    // Test E4 password reveal toggle in TV.fieldPrompt
    const eyeRes = await page.evaluate(() => {
        const close = TV.fieldPrompt({ title: "Password Test", value: "s3cr3t", secret: true, onSave: function () {} });
        const inp = document.querySelector(".kprompt__in");
        const eye = document.querySelector(".kprompt__eye");
        const before = inp.type;
        eye.click();
        const after = inp.type;
        close();
        return { before, after, label: eye.textContent };
    });
    if (eyeRes.before !== "password" || eyeRes.after !== "text") {
        throw new Error("E4 password reveal failed: " + JSON.stringify(eyeRes));
    }
    console.log("OK   E4 fieldPrompt password reveal toggles password <-> text");

    // Test E4 Finish Setup Later
    const frunRes = await page.evaluate(() => {
        TV.firstRun.open(null, true);
        const btn = document.querySelector(".frun__later");
        const exists = !!btn;
        if (btn) btn.click();
        return { exists, deferred: TV.firstRun.isDeferred() };
    });
    if (!frunRes.exists || !frunRes.deferred) {
        throw new Error("E4 Finish Setup Later failed: " + JSON.stringify(frunRes));
    }
    console.log("OK   E4 Finish Setup Later dismisses setup and marks deferred");

    // Capture M3 Trakt Account screenshot if SHOT_DIR set
    if (SHOT_DIR) {
        await page.evaluate(() => {
            localStorage.setItem("aura.sec.traktAcct:default:main", JSON.stringify({
                accessToken: "qa-tok", refreshToken: "qa-ref", expiresAt: Date.now() + 86400000, username: "auraviewer"
            }));
            TV.shell.go("settings", true);
        });
        await page.waitForTimeout(300);
        await page.evaluate(() => {
            const rows = Array.from(document.querySelectorAll(".srow"));
            const tr = rows.find((r) => r.textContent && r.textContent.includes("Trakt Account"));
            if (tr) tr.click();
        });
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(SHOT_DIR, "m3_trakt_account_tv.png") });
    }

    // 2. Mobile portrait (720x1600) test: E5 Recent Searches & Clear Recent + mobile screenshot
    const mob = await browser.newPage({ viewport: { width: 720, height: 1600 }, hasTouch: true });
    await mob.route("**/*", r => r.request().url().startsWith("http://127.0.0.1:") ? r.continue() : r.abort());
    mob.on("pageerror", (e) => errors.push(String(e)));
    await mob.addInitScript(() => {
        localStorage.setItem("apltv.auraFirstRunV2", "1");
        localStorage.setItem("apltv.auraHomeSetupV1", "1");
        localStorage.setItem("apltv.recentSearches", JSON.stringify(["Inception", "Interstellar", "Dune"]));
    });
    await mob.goto(url, { waitUntil: "domcontentloaded" });
    await mob.waitForFunction(() => window.TV && window.TV.mobile && window.TV.shell, { timeout: 10000 });
    await mob.evaluate(() => {
        TV.mobile.applyViewport(720, 1600, true, null);
        TV.shell.go("search", true);
    });
    await mob.waitForSelector(".search__chip", { timeout: 5000 });
    if (SHOT_DIR) await mob.screenshot({ path: path.join(SHOT_DIR, "m5_mobile_search_ux.png") });
    const searchRes = await mob.evaluate(() => {
        const chipsBefore = Array.from(document.querySelectorAll(".search__chip")).map((c) => c.textContent);
        const clr = Array.from(document.querySelectorAll(".search__chip")).find((c) => c.textContent === "Clear Recent");
        if (clr) clr.click();
        const chipsAfter = Array.from(document.querySelectorAll(".search__chip")).map((c) => c.textContent);
        return { chipsBefore, chipsAfter };
    });
    if (!searchRes.chipsBefore.includes("Inception") || searchRes.chipsAfter.includes("Inception")) {
        throw new Error("E5 Recent Searches failed: " + JSON.stringify(searchRes));
    }
    console.log("OK   E5 Search renders per-profile Recent Searches and Clear Recent works");

    if (errors.length) {
        console.error("FAIL t-m5-playback-ux page errors:", errors);
        process.exit(1);
    }
    await browser.close();
    srv.close();
    console.log("ALL M5 PLAYBACK UX PLAYWRIGHT TESTS PASS");
})();
