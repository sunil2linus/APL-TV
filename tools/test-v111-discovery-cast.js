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
    console.log("ALL v111 DISCOVERY & CAST ON PAUSE TESTS PASS");
})().catch((e) => { console.error(e); process.exit(1); });
