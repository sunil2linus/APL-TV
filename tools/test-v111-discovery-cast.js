// Tests v1.5.0.111 Deliverable 3: MDBList Home rows (independent cache/IDs, dedup, offline fallback, Kids lockout)
// + Cast on Pause (deliberate pause, episode -> series fallback label, stale cancellation, PiP suppression).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const mdbSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "mdblist.js"), "utf8");
const osdSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "osd.js"), "utf8");
const homeSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "homevod.js"), "utf8");

(async () => {
    // 1. MDBList: popular lists, dedup by mediaType+ID, local catalog match, offline IDB fallback, Kids lockout
    let failNet = false, kids = false;
    const idb = Object.create(null);
    const TV = {
        PREVIEW: true,
        load: (k, d) => (k === "mdblistKey" ? "mdb-test-key" : d),
        profiles: { active: () => ({ id: "p1" }), isKids: () => kids, onChange: () => {} },
        data: {
            catalog: () => ({
                movies: { items: [{ id: "src1|m1", kind: "movie", imdb: "tt0133093", tmdb: 603, title: "The Matrix" }] },
                series: { items: [] }
            })
        },
        idb: {
            get: (k) => Promise.resolve(idb[k] || null),
            set: (k, v) => { idb[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(true); }
        },
        http: (url) => {
            if (failNet) return Promise.reject(new Error("offline"));
            if (url.includes("/lists/top")) {
                return Promise.resolve({ status: 200, text: JSON.stringify([{ id: "42", name: "Top Sci-Fi", user_name: "curator", items: 20 }]) });
            }
            if (url.includes("/lists/42/items")) {
                return Promise.resolve({
                    status: 200,
                    text: JSON.stringify({
                        movies: [
                            { id: 603, imdb_id: "tt0133093", title: "The Matrix", release_year: 1999 },
                            { id: 603, imdb_id: "tt0133093", title: "The Matrix Dup", release_year: 1999 },
                            { id: 999, imdb_id: "tt9999999", title: "Unmatched Film", release_year: 2025 }
                        ],
                        shows: [{ id: 1396, imdb_id: "tt0903747", title: "Breaking Bad", release_year: 2008 }]
                    })
                });
            }
            return Promise.resolve({ status: 404, text: "[]" });
        }
    };
    const win = { TV };
    vm.runInNewContext(mdbSrc, { window: win, TV });

    const pop = await win.TV.mdblist.popularLists();
    assert.equal(pop.length, 1);
    assert.equal(pop[0].name, "Top Sci-Fi");

    const row = await win.TV.mdblist.rowData({ rowId: "mdblist_42", listId: "42", creator: "curator", availableOnly: true }, false);
    assert.equal(row.items.length, 1, "matched playable Matrix kept and duplicate removed");
    assert.equal(row.items[0].id, "src1|m1", "matched to local catalog item");

    // 0-match availableOnly strictly returns empty array across rowData AND allRowItems (never leaks unmatched titles)
    const origHttp = TV.http;
    TV.http = () => Promise.resolve({ status: 200, text: JSON.stringify([{ id: 99999, imdb_id: "tt0000000", title: "Unmatched Only" }]) });
    const zeroRowCfg = { rowId: "mdblist_zero", listId: "99", availableOnly: true };
    const zeroRow = await win.TV.mdblist.rowData(zeroRowCfg, false);
    assert.equal(zeroRow.items.length, 0, "availableOnly returns 0 items when zero titles match");
    assert.equal(win.TV.mdblist.allRowItems(zeroRowCfg).length, 0, "allRowItems honors availableOnly: true");
    assert.equal(win.TV.mdblist.allRowItems({ rowId: "mdblist_zero", listId: "99", availableOnly: false }).length, 1, "allRowItems returns unmatched items when availableOnly: false");
    TV.http = origHttp;

    // Offline fallback retains last-good IDB cache
    failNet = true;
    const offRow = await win.TV.mdblist.rowData({ rowId: "mdblist_42", listId: "42", availableOnly: true }, false);
    assert.equal(offRow.items.length, 1, "offline fallback preserves last-good MDBList items");
    assert.ok(offRow.sub.includes("Offline"), "offline label shown");

    // Kids profile lockout
    kids = true;
    assert.equal((await win.TV.mdblist.popularLists()).length, 0);
    assert.equal(await win.TV.mdblist.rowData({ rowId: "mdblist_42", listId: "42" }, false), null);
    assert.equal(win.TV.mdblist.allRowItems({ rowId: "mdblist_42", listId: "42", availableOnly: false }).length, 0, "allRowItems locked out in Kids profile");
    console.log("OK   MDBList popular lists, dedup, local match, offline fallback, allRowItems policy & Kids lockout passed");

    // 2. Home integration & Cast on Pause checks
    assert.ok(homeSrc.includes('c.kind === "mdblist"'), "homevod.js supports mdblist rows");
    assert.ok(homeSrc.includes("makeMdblistHomeRow"), "homevod.js builds MDBList rows isolated from Trakt");
    assert.ok(homeSrc.includes("if (def && def.mdblistRow)") && homeSrc.includes("TV.mdblist.allRowItems(def.mdblistRow)"), "homevod.js handles mdblistRow in See All items & pagination");
    assert.ok(osdSrc.includes("function scheduleCastOnPause()"), "osd.js implements Cast on Pause");
    assert.ok(osdSrc.includes('"Series Cast"') && osdSrc.includes('"Episode Cast"'), "Cast on Pause clearly labels Episode vs Series fallback");
    assert.ok(osdSrc.includes("pipActive || scrub || touchSeek"), "Cast on Pause skips PiP, scrub, and touchSeek");
    console.log("OK   Home MDBList integration & Cast on Pause verified");

    // 3. Rotten Tomatoes batch ratings (Critics -> Audience fallback) & combined IMDb + RT Top Rated sort
    {
        const metaSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "meta.js"), "utf8");
        const vodviewSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "vodview.js"), "utf8");
        const detailSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "detail.js"), "utf8");
        const idb2 = Object.create(null);
        let batchPosts = 0;
        const TV2 = {
            lang: "en",
            locale: "en-US",
            PREVIEW: true,
            t: s => s,
            log: () => {},
            pref: () => "auto",
            calm: fn => fn(),
            debounce: fn => fn,
            load: (k, d) => (k === "mdblistKey" ? "mdb-rt-key" : d),
            save: () => {},
            smart: {
                title: s => ({ title: String(s || ""), year: 0 }),
                fold: s => String(s || "").toLowerCase()
            },
            profiles: { active: () => ({ id: "p1" }), isKids: () => false, onChange: () => {} },
            data: { catalog: () => null },
            idb: {
                get: k => Promise.resolve(idb2[k] || null),
                set: (k, v) => { idb2[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(true); }
            },
            http: (url, opts) => {
                if (opts && opts.method === "POST" && url.includes("/tmdb/movie")) {
                    batchPosts++;
                    return Promise.resolve({
                        status: 200,
                        text: JSON.stringify([
                            {
                                ids: { tmdb: 101, imdb: "tt0000101" },
                                ratings: [
                                    { source: "imdb", value: 8.0 },
                                    { source: "tomatoes", value: 96 },
                                    { source: "popcorn", value: 88 }
                                ]
                            },
                            {
                                ids: { tmdb: 102, imdb: "tt0000102" },
                                ratings: [
                                    { source: "imdb", value: 8.6 },
                                    { source: "tomatoes", value: 42 }
                                ]
                            },
                            {
                                ids: { tmdb: 103, imdb: "tt0000103" },
                                ratings: [
                                    { source: "imdb", value: 7.4 },
                                    { source: "popcorn", value: 90 }
                                ]
                            }
                        ])
                    });
                }
                return Promise.resolve({ status: 404, text: "[]" });
            }
        };
        const w2 = { TV: TV2, navigator: { language: "en-US" } };
        vm.runInNewContext(mdbSrc, { window: w2, TV: TV2, setTimeout, clearTimeout });
        vm.runInNewContext(metaSrc, { window: w2, TV: TV2, setTimeout, clearTimeout, WeakMap, Map });

        const m1 = { id: "m1", kind: "movie", tmdb: 101, title: "High Combined", wVote: 7.5 };
        const m2 = { id: "m2", kind: "movie", tmdb: 102, title: "High IMDb Rotten RT", wVote: 8.5 };
        const m3 = { id: "m3", kind: "movie", tmdb: 103, title: "Audience Fallback", wVote: 7.0 };
        const m4 = { id: "m4", kind: "movie", tmdb: 104, title: "No MDBList Score", wVote: 7.1 };

        const changed = await TV2.mdblist.fetchBatch([m1, m2, m3, m4]);
        assert.equal(changed, true, "batch fetch updates ratings");
        assert.equal(batchPosts, 1, "all 4 movies fetched in a single batch POST");

        // Second call hits cache with zero extra POSTs
        const changed2 = await TV2.mdblist.fetchBatch([m1, m2, m3, m4]);
        assert.equal(changed2, false, "cached ratings skip redundant batch POST");
        assert.equal(batchPosts, 1, "zero additional network requests for cached batch");

        // Critic prioritized over Audience; Audience used as fallback when Critic missing
        assert.deepEqual(Object.assign({}, TV2.meta.knownRt(m1)), { score: 96, kind: "critic" });
        assert.deepEqual(Object.assign({}, TV2.meta.knownRt(m2)), { score: 42, kind: "critic" });
        assert.deepEqual(Object.assign({}, TV2.meta.knownRt(m3)), { score: 90, kind: "audience" });
        assert.equal(TV2.meta.knownRt(m4), null);

        // Badges reflect fresh / rotten / audience
        assert.ok(TV2.meta.rtBadge(96, "critic").includes("rt--fresh") && TV2.meta.rtBadge(96, "critic").includes("96%"));
        assert.ok(TV2.meta.rtBadge(42, "critic").includes("rt--rotten") && TV2.meta.rtBadge(42, "critic").includes("42%"));
        assert.ok(TV2.meta.rtBadge(90, "audience").includes("rt--aud") && TV2.meta.rtBadge(90, "audience").includes("90%"));

        // Combined score = avg(IMDb, RT/10) when both present, fallback otherwise
        assert.ok(Math.abs(TV2.meta.combinedScore(m1) - 8.8) < 1e-6, "m1: (8.0 + 9.6)/2 = 8.8");
        assert.ok(Math.abs(TV2.meta.combinedScore(m3) - 8.2) < 1e-6, "m3: (7.4 + 9.0)/2 = 8.2 (audience fallback)");
        assert.ok(Math.abs(TV2.meta.combinedScore(m4) - 7.1) < 1e-6, "m4: fallback to wVote 7.1");
        assert.ok(Math.abs(TV2.meta.combinedScore(m2) - 6.4) < 1e-6, "m2: (8.6 + 4.2)/2 = 6.4");

        const ranked = [m2, m4, m3, m1].sort((a, b) => TV2.meta.combinedScore(b) - TV2.meta.combinedScore(a)).map(x => x.id);
        assert.deepEqual(ranked, ["m1", "m3", "m4", "m2"], "Top Rated sorts by combined IMDb + RT average");

        // Verify browse header & detail page no longer render ★ TMDB rating and do render RT badge
        assert.equal(vodviewSrc.includes("\\u2605"), false, "vodview.js no longer renders ★ TMDB rating");
        assert.ok(vodviewSrc.includes("TV.meta.rtBadge"), "vodview.js renders Rotten Tomatoes badge");
        assert.ok(vodviewSrc.includes("TV.meta.combinedScore"), "vodview.js See All Top Rated uses combinedScore");
        assert.equal(detailSrc.includes("★ "), false, "detail.js no longer renders ★ fallback rating");
        assert.ok(detailSrc.includes("TV.meta.rtBadge"), "detail.js renders Rotten Tomatoes badge");
        console.log("OK   Rotten Tomatoes MDBList batch ratings, RT badges & combined IMDb+RT Top Rated sort verified");
    }
    console.log("ALL v111 DISCOVERY & CAST ON PAUSE TESTS PASS");
})().catch((e) => { console.error(e); process.exit(1); });
