/* tools/test-vod.js: the fork's VOD checks, run by node (CI: .github/workflows/ci.yml).
   Loads js/stremio.js with a small stand-in for the app and checks what decides which streams and titles show:
   the camera-copy filter, the quality rule (720p and unlabelled WEB-DL only where allowed), the languages shown in
   Versions, the stream order (betting-ad and foreign-dub copies last), and the Cinemeta lookup by name.
   Offline: Cinemeta's answers below are the ones it gave for the 2026 Indonesian horror films (Dec 2026).
   node tools/test-vod.js            the checks
   node tools/test-vod.js --live     also asks Cinemeta itself for those films */
"use strict";
var fs = require("fs"), path = require("path"), vm = require("vm");
var root = path.join(__dirname, "..", "app", "js");
var live = process.argv.indexOf("--live") >= 0;

var FAKE = {
    "/catalog/movie/top/search=Ain.json": { metas: [{ id: "tt40597162", name: "Evil Eye", releaseInfo: "2026" }, { id: "tt0000001", name: "Ain", releaseInfo: "1998" }] },
    "/meta/movie/tt40597162.json": { meta: { id: "tt40597162", name: "Evil Eye", country: "Indonesia", releaseInfo: "2026" } },
    "/catalog/movie/top/search=Tumbal%20Proyek.json": { metas: [{ id: "tt38497679", name: "Project Sacrifice", releaseInfo: "2026" }] },
    "/meta/movie/tt38497679.json": { meta: { id: "tt38497679", name: "Project Sacrifice", country: "Indonesia", releaseInfo: "2026" } },
    "/catalog/movie/top/search=Parasite.json": { metas: [{ id: "tt6751668", name: "Parasite", releaseInfo: "2019" }] },
    "/catalog/movie/top/search=Some%20Film.json": { metas: [{ id: "tt999", name: "Another Film", releaseInfo: "2026" }] },
    "/meta/movie/tt999.json": { meta: { id: "tt999", name: "Another Film", country: "United States", releaseInfo: "2026" } }
};
function fetchJSON(url, opts, hops) {
    if (live) {
        var n = typeof hops === "number" ? hops : 0;
        return new Promise(function (ok, ko) {
            require("https").get(url, { headers: { "User-Agent": "Mozilla/5.0" } }, function (r) {
                if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && n < 5) {
                    r.resume();
                    fetchJSON(r.headers.location, opts, n + 1).then(ok, ko);
                    return;
                }
                var b = ""; r.on("data", function (d) { b += d; }); r.on("end", function () { try { ok(JSON.parse(b)); } catch (e) { ko(e); } });
            }).on("error", ko);
        });
    }
    var k = url.replace(/^https:\/\/v3-cinemeta\.strem\.io/, "");
    return FAKE[k] ? Promise.resolve(FAKE[k]) : Promise.reject(new Error("no answer for " + k));
}

var store = {};
var TV = {
    smart: {}, t: function (s) { return s; }, lang: "en",
    load: function (k, d) { return k in store ? store[k] : d; }, save: function (k, v) { store[k] = v; },
    debounce: function (f) { return function () {}; }, fetchJSON: fetchJSON, log: function () {},
    data: { sources: function () { return []; }, onChange: function () {} }, meta: { enabled: function () { return false; } }
};
var sandbox = { window: { TV: TV }, console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "stremio.js"), "utf8"), sandbox, { filename: "stremio.js" });
var S = TV.stremio, X = S._test;

var fails = 0, n = 0;
function eq(what, got, want) {
    n++;
    if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log("FAIL " + what + ": got " + JSON.stringify(got) + ", want " + JSON.stringify(want)); }
}
function st(name, title) { return { s: { name: name || "Torrentio", title: title } }; }

// camera copies
["The.Hunger.Games.2025.HDCAM.x264", "Movie 2026 HDTSRip", "Film.2026.CAM-HD", "Film 2026 TELESYNC 1080p", "Film.2026.HDTC.720p",
 "Film 2026 PreDVDRip", "Film.2026.SCR.x264", "Film 2026 WORKPRINT"].forEach(function (t) { eq("camera copy: " + t, S.isCam(t), true); });
["Film.2026.1080p.WEB-DL.DDP5.1", "Television.Show.S01E01.1080p", "film.2026.1080p.ts", "Telenovela.2026.1080p.WEB", "Film.2026.2160p.BluRay"]
    .forEach(function (t) { eq("not a camera copy: " + t, S.isCam(t), false); });

// quality
eq("1080p plays", X.goodQ(st("", "Film.2026.1080p.WEB-DL"), false), true);
eq("4K plays", X.goodQ(st("", "Film.2026.2160p.WEB-DL"), false), true);
eq("720p only when allowed", X.goodQ(st("", "Film.2026.720p.WEB-DL"), false), false);
eq("720p when allowed", X.goodQ(st("", "Film.2026.720p.WEB-DL"), true), true);
eq("unlabelled WEB-DL when 720p allowed (Ain)", X.goodQ(st("Torrentio WEB-DL", "Evil.Eye.2026.Pm.WEB-DLRip"), true), true);
eq("unlabelled WEB-DL not for Full HD only", X.goodQ(st("Torrentio WEB-DL", "Evil.Eye.2026.Pm.WEB-DLRip"), false), false);
eq("480p never", X.goodQ(st("", "Film.2026.480p.WEB-DL"), true), false);
eq("1080p camera copy never", X.goodQ(st("", "Film.2026.1080p.HDCAM"), true), false);

// languages in Versions
eq("languages: Telugu, Tamil", X.languagesOf("Film 2026 1080p Telugu + Tamil"), ["TEL", "TAM"]);
eq("languages: MULTI", X.languagesOf("Film.2026.MULTI.1080p"), ["MULTI"]);
eq("languages: none", X.languagesOf("Film.2026.1080p"), []);

// stream order: betting ads and foreign dubs last
var clean = X.score(st("Torrentio\n1080p", "Film.2026.1080p.WEB-DL")), bet = X.score(st("Torrentio\n1080p", "Film.2026.1080p.WEB-DL.LAT.DUB.1XBET")),
    pl = X.score(st("Torrentio\n1080p", "Film.2026.1080p.WEB-DL [ONLY POLISH AUDIO] Lektor PL")), br = X.score(st("Torrentio\n1080p", "Film.2026.1080p.WEB-DL Dublado"));
eq("betting-ad copy after the clean one", bet < clean, true);
eq("Polish voice-over after the clean one", pl < clean, true);
eq("Portuguese dub after the clean one", br < clean, true);

// the quality shown in the VOD tab
eq("badge: 4K DV", X.badgeOf("Film.2026.2160p.DV.HDR.WEB-DL"), "4K \u00b7 DV");
eq("badge: 1080p", X.badgeOf("Film.2026.1080p.WEB-DL"), "1080p");
eq("badge: unlabelled WEB-DL", X.badgeOf("Evil.Eye.2026.WEB-DLRip"), "WEB");

// Versions label: resolution, DV/HDR/SDR, language flags, English subtitles
eq("describe: 4K DV + Korean + EN Sub", X.describe(st("AIOStreams\n[TB\u26A1]", "Film.2026.2160p.DV.Korean.ESub.5.2 GB")).indexOf("4K \u00b7 DV \u00b7 \uD83C\uDDF0\uD83C\uDDF7 KO \u00b7 EN Sub \u2713 \u00b7 5.2 GB") === 0, true);
eq("describe: 1080p SDR + EN Sub ?", X.describe(st("Torrentio\n1080p", "Film.2026.1080p.WEB-DL.2.1 GB")).indexOf("1080p \u00b7 SDR \u00b7 EN Sub ? \u00b7 2.1 GB") === 0, true);
eq("describe: No EN Sub on Legendado", X.describe(st("Torrentio\n1080p", "Film.2026.1080p.WEBRip.Legendado")).indexOf("No EN Sub") > 0, true);

// title mismatch filtering & native-title ranking (e.g. Indonesian "Terkutuk" / "Cursed" 2024)
var cursedInfo = { title: "Cursed", origTitle: "Terkutuk", year: 2024, lang: "id" };
eq("mismatch: rejects wrong year (2005)", X.matchesTitle(st("Torrentio", "Cursed.2005.1080p.BluRay.x264"), "movie", cursedInfo), false);
eq("mismatch: rejects anime episode on movie", X.matchesTitle(st("Torrentio", "[SubsPlease] Cursed - Episode 01 (1080p)"), "movie", cursedInfo), false);
eq("mismatch: rejects S01E01 on movie", X.matchesTitle(st("Torrentio", "Cursed.S01E01.1080p.NF.WEB-DL"), "movie", cursedInfo), false);
eq("mismatch: rejects Japanese stream on Indonesian movie", X.matchesTitle(st("Torrentio", "Cursed.2024.1080p.Japanese.WEB-DL"), "movie", cursedInfo), false);
eq("mismatch: rejects explicit English-tagged stream for generic short title", X.matchesTitle(st("Torrentio", "Cursed.2024.1080p.English.WEB-DL"), "movie", cursedInfo), false);
eq("mismatch: allows untagged/default stream with matching year", X.matchesTitle(st("Torrentio", "Cursed.2024.1080p.WEB-DL.Eng.Subs"), "movie", cursedInfo), true);
eq("mismatch: allows native Indonesian title", X.matchesTitle(st("Torrentio", "Terkutuk.2024.1080p.NF.WEB-DL.Indonesian.EngSub"), "movie", cursedInfo), true);
eq("mismatch: allows MULTI stream", X.matchesTitle(st("Torrentio", "Cursed.2024.1080p.MULTI.WEB-DL"), "movie", cursedInfo), true);
eq("mismatch: allows year inside title (Blade Runner 2049)", X.matchesTitle(st("Torrentio", "Blade.Runner.2049.2017.2160p.BluRay"), "movie", { title: "Blade Runner 2049", origTitle: "Blade Runner 2049", year: 2017, lang: "en" }), true);
var sNative = X.score(st("Torrentio\n1080p", "Terkutuk.2024.1080p.WEB-DL.Indonesian"), cursedInfo);
var sGeneric = X.score(st("Torrentio\n1080p", "Cursed.2024.1080p.WEB-DL"), cursedInfo);
eq("score: native Indonesian release ranks above generic untagged", sNative > sGeneric, true);

// smart step-down ladder: big 4K -> lighter 4K (<=65% size) -> 1080p -> 720p
var stepList = [
    { link: "u1", s: { name: "Torrentio\n4K", title: "Film.2024.2160p.REMUX.55 GB" } },
    { link: "u2", s: { name: "Torrentio\n4K", title: "Film.2024.2160p.REMUX.48 GB" } },
    { link: "u3", s: { name: "Torrentio\n4K", title: "Film.2024.2160p.WEB-DL.12.4 GB" } },
    { link: "u4", s: { name: "Torrentio\n1080p", title: "Film.2024.1080p.WEB-DL.4.2 GB" } },
    { link: "u5", s: { name: "Torrentio\n720p", title: "Film.2024.720p.WEB-DL.1.8 GB" } }
];
var d1 = X.nextStepDown("", "u1", stepList);
eq("stepDown: 55GB 4K skips 48GB 4K -> picks 12.4GB 4K", d1 && d1.stream.link, "u3");
eq("stepDown: lighter 4K label", d1 && d1.label, "Switch to lighter 4K (12.4 GB)");
var d2 = X.nextStepDown("", "u3", stepList);
eq("stepDown: 12.4GB 4K -> picks 1080p", d2 && d2.stream.link, "u4");
eq("stepDown: 1080p label", d2 && d2.label, "Switch to 1080p (4.2 GB)");
var d3 = X.nextStepDown("", "u4", stepList);
eq("stepDown: 1080p -> picks 720p", d3 && d3.stream.link, "u5");

// Dolby Vision Profile 7 Remux demoted below Profile 8 DV and HDR10
var sDvP8 = X.score(st("Torrentio\n4K", "Film.2024.2160p.WEB-DL.DV.P8.12 GB"));
var sHdr10 = X.score(st("Torrentio\n4K", "Film.2024.2160p.WEB-DL.HDR10.12 GB"));
var sDvP7 = X.score(st("Torrentio\n4K", "Film.2024.2160p.UHD.BluRay.REMUX.DV.55 GB"));
eq("score: DV P8 ranks above DV P7 Remux", sDvP8 > sDvP7, true);
eq("score: HDR10 ranks above DV P7 Remux", sHdr10 > sDvP7, true);

// Regional-only addons skipped on mismatched title languages
eq("regional addon: tollywood matches Telugu", X.addonMatchesLang({ url: "https://example.com", m: { name: "tollywood" } }, "te"), true);
eq("regional addon: tollywood skipped for Indonesian", X.addonMatchesLang({ url: "https://example.com", m: { name: "tollywood" } }, "id"), false);
eq("regional addon: tollywood skipped for Korean", X.addonMatchesLang({ url: "https://example.com", m: { name: "tollywood" } }, "ko"), false);
eq("regional addon: Torrentio RD matches any language", X.addonMatchesLang({ url: "https://torrentio.strem.fun", m: { name: "Torrentio RD" } }, "id"), true);

// Shared/proxy addons (AIOStreams | ElfHosted) are kept as fallback after direct addons, never dropped
var pOrder = X.probeAddonsOf([
    { url: "https://aiostreams.elfhosted.com", m: { name: "AIOStreams | ElfHosted" } },
    { url: "https://torrentio.strem.fun", m: { name: "Torrentio RD" } },
    { url: "https://example.com/local", m: { name: "Local Files" } }
]).map(function (a) { return a.m.name; }).join(",");
eq("probeAddonsOf: direct first, AIOStreams kept as fallback, utility excluded", pOrder, "Torrentio RD,AIOStreams | ElfHosted");

// Cinemeta: found by its original name, answered with its English one
var checks = [
    S.cinemetaFind("movie", ["Ain"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: Ain", id, "tt40597162"); }),
    S.cinemetaFind("movie", ["Tumbal Proyek"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: Tumbal Proyek", id, "tt38497679"); })
];
if (!live) checks.push(
    S.cinemetaFind("movie", ["Parasite"], 2019, /korea/i).then(function (id) { eq("Cinemeta: exact name", id, "tt6751668"); }),
    S.cinemetaFind("movie", ["Some Film"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: another country's film is not taken", id, ""); })
);

// the tab files: no comment swallowing code (a "// ..." after code that hides a call, as in stremio.js languagesOf)
["stremio.js", "world.js", "telugu.js"].forEach(function (f) {
    fs.readFileSync(path.join(root, f), "utf8").split("\n").forEach(function (line, i) {
        var c = line.indexOf("// ");
        if (c > 0 && /\.(forEach|map|filter|then)\(function/.test(line.slice(c)) && !/^\s*\/\//.test(line)) eq(f + ":" + (i + 1) + " code inside a comment", line.slice(c, c + 60), "");
    });
});

Promise.all(checks).then(function () {
    console.log((fails ? fails + " of " + n + " checks failed" : "all " + n + " VOD checks passed") + (live ? " (live Cinemeta)" : ""));
    process.exit(fails ? 1 : 0);
}, function (e) { console.log("FAIL " + e.message); process.exit(1); });
