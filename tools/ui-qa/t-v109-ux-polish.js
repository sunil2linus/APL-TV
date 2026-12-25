// Playwright UI-QA for v1.5.0.109 Deliverable 1:
// 1. Top-tab hold-aware 250ms switching against shipped app.js + nav.js (no timer interception)
// 2. Portrait phone computed text >=13dp and tap targets >=48dp/44pt
// 3. TV 1920x1080 layout remains untouched (no --p-txt / --p-tap leak)
const assert = require("node:assert/strict");
const L = require("./lib");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    try {
        // ---- Part A: TV Top-Tab Hold-Aware Switching (real timers!) ----
        const { page, ctx } = await L.open("tv");
        await page.evaluate(() => {
            TV.setPref("sportsTab", true);
            TV.setPref("guideTab", true);
            TV.shell.retab();
            window._shownLog = [];
            Object.keys(TV.views).forEach((id) => {
                const orig = TV.views[id].show;
                TV.views[id].show = function () {
                    window._shownLog.push(id);
                    return orig.apply(this, arguments);
                };
            });
            TV.shell.go("home", false); // focusOn = "tabs", current = "home"
            window._shownLog = [];
        });

        const tvVars = await page.evaluate(() => ({
            pTxt: document.documentElement.style.getPropertyValue("--p-txt"),
            pTap: document.documentElement.style.getPropertyValue("--p-tap")
        }));
        assert.equal(tvVars.pTxt, "", "TV layout has no --p-txt");
        assert.equal(tvVars.pTap, "", "TV layout has no --p-tap");

        // Case 1: 4 Right taps, 170ms apart -> only final tab ("movies") opens, zero skipped Live/Guide/Sports!
        for (let i = 0; i < 4; i++) {
            await page.keyboard.down("ArrowRight");
            await sleep(30);
            await page.keyboard.up("ArrowRight");
            if (i < 3) await sleep(140);
        }
        await sleep(400);
        const log170 = await page.evaluate(() => window._shownLog.slice());
        assert.deepEqual(log170, ["movies"], "4 Right taps 170ms apart opens only Movies (no skipped Live/Guide/Sports)");
        console.log("OK   TV tabs: 4 Right taps (170ms apart) ->", JSON.stringify(log170));

        // Case 2: Hold Right starting from Live TV -> commits ONLY once on release!
        await page.evaluate(() => { TV.shell.go("live", false); window._shownLog = []; });
        await page.keyboard.down("ArrowRight");
        await sleep(750);
        const midHold = await page.evaluate(() => window._shownLog.slice());
        assert.deepEqual(midHold, [], "holding Right does not open intermediate tabs before release");
        await page.keyboard.up("ArrowRight");
        await sleep(350);
        const afterHold = await page.evaluate(() => window._shownLog.slice());
        assert.equal(afterHold.length, 1, "releasing Right opens exactly 1 final tab");
        console.log("OK   TV tabs: Hold Right commits once on release ->", JSON.stringify(afterHold));

        // Case 3: Right then immediate Down -> opens immediately
        await page.evaluate(() => { TV.shell.go("home", false); window._shownLog = []; });
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowDown");
        await sleep(100);
        const logDown = await page.evaluate(() => window._shownLog.slice());
        assert.deepEqual(logDown, ["live"], "Right then immediate Down opens Live TV immediately");
        console.log("OK   TV tabs: Right + immediate Down ->", JSON.stringify(logDown));

        await ctx.close();

        // ---- Part B: Portrait Phone computed sizing ----
        const { page: mPage, ctx: ctxMob } = await L.open("port");
        await sleep(300);

        const metrics = await mPage.evaluate(() => {
            const px = (el, prop) => el ? parseFloat(getComputedStyle(el)[prop]) : 0;
            const topBtn = document.querySelector(".mtop__btn");
            const botItem = document.querySelector(".mbot__item");
            return {
                pTxt: document.documentElement.style.getPropertyValue("--p-txt"),
                pTap: document.documentElement.style.getPropertyValue("--p-tap"),
                topBtnW: topBtn ? Math.round(topBtn.getBoundingClientRect().width) : 0,
                topBtnH: topBtn ? Math.round(topBtn.getBoundingClientRect().height) : 0,
                botItemH: botItem ? Math.round(botItem.getBoundingClientRect().height) : 0,
                botItemFs: Math.round(px(botItem, "fontSize"))
            };
        });
        console.log("OK   Portrait phone metrics:", JSON.stringify(metrics));
        assert.ok(parseInt(metrics.pTxt, 10) >= 23, "--p-txt computed >= 23px");
        assert.ok(parseInt(metrics.pTap, 10) >= 80, "--p-tap computed >= 80px");
        assert.ok(metrics.topBtnW >= parseInt(metrics.pTap, 10) && metrics.topBtnH >= parseInt(metrics.pTap, 10), "top button >= --p-tap");
        assert.ok(metrics.botItemH >= parseInt(metrics.pTap, 10), "bottom tab height >= --p-tap");
        assert.ok(metrics.botItemFs >= parseInt(metrics.pTxt, 10), "bottom tab font >= --p-txt");

        await ctxMob.close();
        console.log("ALL v109 PLAYWRIGHT UX POLISH TESTS PASS");
    } finally {
        await L.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
