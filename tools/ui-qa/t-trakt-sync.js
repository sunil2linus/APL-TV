"use strict";
const { chromium } = require("playwright");
const path = require("path");
const http = require("http");
const fs = require("fs");

const APP_DIR = path.join(__dirname, "..", "..", "app");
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
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    await page.route("**/*", r => r.request().url().startsWith("http://127.0.0.1:") ? r.continue() : r.abort());
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.addInitScript(() => {
        localStorage.setItem("apltv.auraFirstRunV2", "1");
        localStorage.setItem("apltv.auraHomeSetupV1", "1");
        localStorage.setItem("apltv.traktClientId", "qa-trakt-cid");
        localStorage.setItem("aura.sec.traktAcct:default:main", JSON.stringify({
            accessToken: "qa-tok", refreshToken: "qa-ref", expiresAt: Date.now() + 86400000, username: "qasync"
        }));
    });

    await page.route("https://api.trakt.tv/**", (route) => {
        const u = route.request().url();
        if (u.includes("/sync/last_activities")) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ movies: { watched_at: "2026-12-25T00:00:00Z", paused_at: "2026-12-25T00:00:00Z" }, episodes: {} }) });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });

    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.TV && window.TV.traktSync && window.TV.settings && window.TV.shell, { timeout: 10000 });

    const res = await page.evaluate(async () => {
        const out = {};
        out.hasApi = typeof TV.traktSync.syncNow === "function" && typeof TV.traktSync.previewFirstSync === "function";
        out.firstSyncBefore = TV.traktSync.hasFirstSync();
        const pv = await TV.traktSync.previewFirstSync();
        out.previewOk = typeof pv.localWatched === "number" && typeof pv.localResume === "number";
        await TV.traktSync.completeFirstSync("import_preserve_local");
        out.firstSyncAfter = TV.traktSync.hasFirstSync();
        out.pending = TV.traktAccount.pendingCount();
        return out;
    });

    if (!res.hasApi || !res.previewOk || !res.firstSyncAfter || res.pending !== 0 || errors.length) {
        console.error("FAIL t-trakt-sync:", res, errors);
        await browser.close();
        srv.close();
        process.exit(1);
    }
    console.log("OK   t-trakt-sync: first-sync preview, preserve-local completion, pending=0, 0 page errors");
    await browser.close();
    srv.close();
})();
