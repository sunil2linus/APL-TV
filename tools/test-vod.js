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

var store = {}, mockSources = [], mockHttp = null, mockBridge = null;
var TV = {
    ANDROID: true,
    smart: {}, t: function (s) { return s; }, lang: "en",
    load: function (k, d) { return k in store ? store[k] : d; }, save: function (k, v) { store[k] = v; },
    debounce: function (f) { return function () {}; }, fetchJSON: fetchJSON, log: function () {}, toast: function () {},
    http: function (url, opts) { return mockHttp ? mockHttp(url, opts) : Promise.reject(new Error("no mockHttp for " + url)); },
    vodBudget: { wait: function () { return 0; }, note: function () {}, reserve: function () { return 0; }, delay: function () { return 0; }, activeHolds: function () { return []; } },
    data: { sources: function () { return mockSources; }, onChange: function () {} }, meta: { enabled: function () { return false; } }
};
var sandbox = { window: { TV: TV }, console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise };
sandbox.window.window = sandbox.window;
Object.defineProperty(sandbox.window, "APLAndroid", { get: function () { return mockBridge; }, configurable: true });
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
// AIOStreams subtitle line (📝) must not pollute audio languages and must detect EN Sub ✓ / No EN Sub
var aioMyName = {
    s: {
        name: "[TB\u26A1] Comet 2160p",
        description: "\uD83C\uDFA5 WEB-DL \uD83C\uDF9E\uFE0F HEVC \uD83C\uDFF7\uFE0F MOREBiTS \uD83D\uDCE1 Netflix\n\uD83D\uDCFA DV | HDR10 \uD83C\uDFA7 DD+ \uD83D\uDD0A 5.1\n\uD83D\uDCE6 7.49 GB (18.9 Mbps)\n\uD83C\uDF0E Korean\uD83D\uDCDD English | Arabic | French | Polish | Spanish\n\uD83D\uDCC1 My.Name.(2021).S01E01.2160p.NF.WEB-DL.DDP.5.1.DoVi.HDR.HEVC-MOREBiTS.mkv",
        url: "https://aiostreams.example/1"
    },
    addon: "AIOStreams | ElfHosted"
};
var aioMyNameDesc = X.describe(aioMyName);
eq("describe: AIOStreams shows Korean audio only (not French/Spanish/Polish subs)", aioMyNameDesc.indexOf("4K \u00b7 DV/HDR \u00b7 \uD83C\uDDF0\uD83C\uDDF7 KO \u00b7 EN Sub \u2713 \u00b7 7.49 GB") === 0, true);
var aioFrSubOnly = {
    s: {
        name: "[TB\u26A1] Comet 2160p",
        description: "\uD83D\uDCFA DV | HDR10\n\uD83D\uDCE6 6.77 GB\n\uD83C\uDF0E Korean | French\uD83D\uDCDD French\n\uD83D\uDCC1 My.Name.2021.S01E01.MULTi.2160p.WEB.DV.HDR10.EAC3.5.1.H265-TOXIC.mkv",
        url: "https://aiostreams.example/2"
    },
    addon: "AIOStreams | ElfHosted"
};
eq("describe: AIOStreams French-only subs reports No EN Sub", X.describe(aioFrSubOnly).indexOf("No EN Sub") > 0, true);
// Korean release with middle dot (・ U+30FB) must not be misclassified as Japanese (JA)
var koInfo = { title: "My Name", origTitle: "\uB9C8\uC774 \uB124\uC784", year: 2021, lang: "ko" };
eq("languages: middle dot U+30FB is not Japanese", X.languagesOf("\uB9C8\uC774 \uB124\uC784\u30FB Mai Neim\u30FB My Name 2160p"), []);
eq("mismatch: allows Korean 4K DV release with middle dot U+30FB",
   X.matchesTitle(st("Torrentio\n4k DV | HDR", "\uB9C8\uC774 \uB124\uC784\u30FBMai Neim\u30FBMy Name\nMai.Neim.S01E01.2160p.NF.WEB-DL.DD+5.1.DoVi.HDR.H.265-playWEB.mkv"), "series", koInfo), true);
eq("mismatch: allows AIOStreams Korean series stream with 30 subtitle languages", X.matchesTitle(aioMyName, "series", koInfo), true);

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

// adult / hentai / JAV / anime / Jackettio fuzzy-match safety (e.g. Telugu "Alcohol" 2026)
var alcoholInfo = { title: "Alcohol", origTitle: "\u0c06\u0c32\u0c4d\u0c15\u0c39\u0c3e\u0c32\u0c4d", year: 2026, lang: "te" };
eq("safety: rejects hentai stream even with no title info", X.matchesTitle(st("Jackettio", "Alcohol.Hentai.1080p.mkv"), "movie", null), false);
eq("safety: rejects uncensored adult stream", X.matchesTitle(st("Jackettio", "Alcohol.2026.1080p.Uncensored.mkv"), "movie", alcoholInfo), false);
eq("safety: rejects JAV code stream", X.matchesTitle(st("Jackettio", "SSIS-123.Alcohol.1080p.mp4"), "movie", alcoholInfo), false);
eq("safety: rejects OVA on movie", X.matchesTitle(st("Jackettio", "Alcohol.OVA.1080p.BD.mkv"), "movie", alcoholInfo), false);
eq("safety: rejects anime episode dash numbering on movie", X.matchesTitle(st("Jackettio", "[Group] Alcohol - 01 [1080p].mkv"), "movie", alcoholInfo), false);
eq("safety: rejects Japanese kana stream on Telugu movie", X.matchesTitle(st("Jackettio", "\u30a2\u30eb\u30b3\u30fc\u30eb.1080p.WEB-DL.mkv"), "movie", alcoholInfo), false);
eq("safety: rejects untagged undated Jackettio fuzzy hit on Telugu movie", X.matchesTitle(st("Jackettio", "Alcohol.1080p.BluRay.x264.mkv"), "movie", alcoholInfo), false);
eq("safety: rejects Jackettio [Fansub] bracket pack even with matching year", X.matchesTitle(st("Jackettio", "[Fansub] Alcohol (2026) [1080p].mkv"), "movie", alcoholInfo), false);
eq("safety: allows legitimate Telugu movie on Jackettio with Telugu tag", X.matchesTitle(st("Jackettio", "Alcohol.2026.1080p.Telugu.WEB-DL.mkv"), "movie", alcoholInfo), true);
eq("safety: allows legitimate Telugu movie on Jackettio with matching year", X.matchesTitle(st("Jackettio", "Alcohol.2026.1080p.WEB-DL.x264.mkv"), "movie", alcoholInfo), true);
eq("safety: allows Vin Diesel xXx movie", X.matchesTitle(st("Torrentio", "xXx.2002.1080p.BluRay.x264"), "movie", { title: "xXx", origTitle: "xXx", year: 2002, lang: "en" }), true);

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
    { url: "https://example.com/local", m: { name: "Local Files" } },
    { url: "https://watchhub.strem.io", m: { name: "WatchHub" } }
]).map(function (a) { return a.m.name; }).join(",");
eq("probeAddonsOf: direct first, AIOStreams kept as fallback, utility+WatchHub excluded", pOrder, "Torrentio RD,AIOStreams | ElfHosted");
eq("probeAddonsOf: utility-only returns empty array", X.probeAddonsOf([
    { url: "https://watchhub.strem.io", m: { name: "WatchHub" } },
    { url: "https://example.com/local", m: { name: "Local Files" } }
]).length, 0);

// 7-mode workflow & fallback checks
function makeJob() {
    var cancel, j = { expired: false, limitRequests: false, fast: true, deadline: Date.now() + 45000 };
    j.stop = new Promise(function (r) { cancel = r; });
    j.cancel = cancel;
    return j;
}
function streamAddon(url, name) { return { url: url, m: { name: name, resources: ["stream"], types: ["movie", "series"] } }; }
function setNativeBridge(on, streamsOut, onScrape) {
    mockBridge = on ? {
        debridStatus: function () { return JSON.stringify({ rd: true, tb: true, scrapers: true }); },
        scrapeWithStatusAsync: function (reqId, type, imdb) {
            if (onScrape) onScrape(imdb);
            setTimeout(function () {
                if (sandbox.window.__auraCb) sandbox.window.__auraCb(reqId, JSON.stringify({ streams: streamsOut || [], incomplete: false, retryAt: 0 }));
            }, 5);
        }
    } : null;
}

// Mode 1 (IPTV only): no Stremio, no RD/TB
mockSources = [{ id: "iptv1", type: "xtream" }];
setNativeBridge(false);
eq("mode 1 (IPTV only): account is null", S.account(), null);
eq("mode 1 (IPTV only): hasStats reports native=false, streamAddons=0", { n: S.hasStats().native, a: S.hasStats().streamAddons }, { n: false, a: 0 });

// Mode 3/5 (RD/TB only): synthetic aura-debrid account
setNativeBridge(true, [{ name: "Aura [TB+]", title: "Test.Movie.2025.1080p.WEB-DL", url: "debrid://tb/1111111111111111111111111111111111111111/0" }]);
eq("mode 3/5 (RD/TB only): account is aura-debrid", S.account() && S.account().id, "aura-debrid");
eq("mode 3/5 (RD/TB only): hasStats reports native=true and providers", S.hasStats().nativeProviders, ["Real-Debrid", "TorBox"]);

// parseUrl fallback when old source ID is removed/disabled
eq("parseUrl: falls back to active account when old source is gone", X.parseUrl("stremio:oldSrc:movie:tt1234567").src.id, "aura-debrid");

// hashFailKey deduplication across RD/TB/Stremio
eq("hashFailKey: extracts 40-hex hash with provider", X.hashFailKey("debrid://rd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/0"), "rd:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
eq("hashFailKey: distinguishes provider namespace", X.hashFailKey("debrid://tb/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/0"), "tb:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

// Parking guard: does not escalate while already parked
X.noteAddonErr("https://dead.example.com", false);
X.noteAddonErr("https://dead.example.com", false);
X.noteAddonErr("https://dead.example.com", false);
eq("parking: 3 errors parks addon", X.addonIsDown("https://dead.example.com"), true);
S.clearHas();
eq("clearHas: resets parked addons", X.addonIsDown("https://dead.example.com"), false);

// Soft-429 detection: AIOStreams sub-addon warning cards must NOT ban aiostreams.elfhosted.com
eq("soft-429: AIOStreams playable + sub-addon 429 card -> false", X.isSoftHostRateLimit("https://aiostreams.elfhosted.com/stream/movie/tt1.json", [
    { name: "[TB] Zilean 1080p", url: "https://cdn.example.com/1.mkv" },
    { name: "MediaFusion: 429 Too Many Requests" }
]), false);
eq("soft-429: AIOStreams 0 playable + sub-addon 429 card -> false", X.isSoftHostRateLimit("https://aiostreams.elfhosted.com/stream/movie/tt1.json", [
    { name: "MediaFusion: Rate limit exceeded (429)" }
]), false);
eq("soft-429: AIOStreams explicit ElfHosted/AIOStreams rate limit card -> true", X.isSoftHostRateLimit("https://aiostreams.elfhosted.com/stream/movie/tt1.json", [
    { name: "AIOStreams | ElfHosted: Rate limit exceeded" }
]), true);
eq("soft-429: direct addon 0 playable + 429 card -> true", X.isSoftHostRateLimit("https://torrentio.strem.fun/stream/movie/tt1.json", [
    { name: "Too many requests (429)" }
]), true);

// Cinemeta: found by its original name, answered with its English one
var checks = [
    S.cinemetaFind("movie", ["Ain"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: Ain", id, "tt40597162"); }),
    S.cinemetaFind("movie", ["Tumbal Proyek"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: Tumbal Proyek", id, "tt38497679"); })
];
if (!live) checks.push(
    S.cinemetaFind("movie", ["Parasite"], 2019, /korea/i).then(function (id) { eq("Cinemeta: exact name", id, "tt6751668"); }),
    S.cinemetaFind("movie", ["Some Film"], 2026, /indonesia/i).then(function (id) { eq("Cinemeta: another country's film is not taken", id, ""); })
);

// Async multi-mode checkHas + inflightVersions dedup checks
checks.push(
    // Mode 3: RD/TB only runs nativeScrape and marks playable
    (function () {
        var scraped = 0;
        mockSources = [];
        setNativeBridge(true, [{ name: "Aura [TB+]", title: "Native.Only.2025.1080p.WEB-DL", url: "debrid://tb/2222222222222222222222222222222222222222/0" }], function () { scraped++; });
        return X.checkHas("movie", 50001, "tt5000001", makeJob()).then(function (res) {
            eq("mode 3 (RD/TB only): checkHas hits via nativeScrape", !!(res && res.v), true);
            eq("mode 3 (RD/TB only): nativeScrape called once", scraped, 1);
        });
    })().then(function () {
        // Mode 6/7 (Torrentio misses, no AIOStreams, RD/TB present) -> falls back to nativeScrape!
        var scraped = 0;
        S.clearHas();
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [streamAddon("https://torrentio.strem.fun", "Torrentio RD")] }];
        mockHttp = function () { return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [] }) }); };
        setNativeBridge(true, [{ name: "Aura [TB+]", title: "Fallback.2025.1080p.WEB-DL", url: "debrid://tb/3333333333333333333333333333333333333333/0" }], function () { scraped++; });
        return X.checkHas("movie", 50002, "tt5000002", makeJob()).then(function (res) {
            eq("mode 6/7 (Torrentio miss, no AIO): falls back to nativeScrape", !!(res && res.v), true);
            eq("mode 6/7 (Torrentio miss, no AIO): nativeScrape ran", scraped, 1);
        });
    }).then(function () {
        // Mode 6/7 (Torrentio misses + RD/TB native hits) -> nativeScrape runs BEFORE AIOStreams and skips AIOStreams!
        var scraped = 0, calls = [];
        S.clearHas();
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [
            streamAddon("https://torrentio.strem.fun", "Torrentio RD"),
            streamAddon("https://aiostreams.elfhosted.com", "AIOStreams | ElfHosted")
        ] }];
        mockHttp = function (u) { calls.push(u); return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [] }) }); };
        setNativeBridge(true, [{ name: "Aura [TB+]", title: "NativeFirst.2025.1080p.WEB-DL", url: "debrid://tb/4444444444444444444444444444444444444444/0" }], function () { scraped++; });
        return X.checkHas("movie", 50003, "tt5000003", makeJob()).then(function (res) {
            eq("mode 6/7 (native hit before AIO): returns v=true", !!(res && res.v), true);
            eq("mode 6/7 (native hit before AIO): nativeScrape ran once", scraped, 1);
            eq("mode 6/7 (native hit before AIO): skipped AIOStreams on native hit", calls.length, 1);
        });
    }).then(function () {
        // Mode 6/7 (Torrentio misses + native misses cleanly + AIOStreams rescues / clean miss)
        var scraped = 0, calls = [];
        S.clearHas();
        X.setPace(0);
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [
            streamAddon("https://torrentio.strem.fun", "Torrentio RD"),
            streamAddon("https://aiostreams.elfhosted.com", "AIOStreams | ElfHosted")
        ] }];
        mockHttp = function (u) {
            calls.push(u);
            var ok = /aiostreams/.test(u) && /tt5000004/.test(u);
            return Promise.resolve({ status: 200, text: JSON.stringify({ streams: ok ? [{ name: "AIO 1080p", title: "AioRescue.2025.1080p.WEB-DL", url: "https://cdn.example.com/r.mkv" }] : [] }) });
        };
        setNativeBridge(true, [], function () { scraped++; });
        return X.checkHas("movie", 50004, "tt5000004", makeJob()).then(function (res) {
            eq("mode 6/7 (native miss -> AIO rescue): returns v=true", !!(res && res.v), true);
            eq("mode 6/7 (native miss -> AIO rescue): ran native then AIOStreams", [scraped, calls.length], [1, 2]);
            calls = []; scraped = 0;
            return X.checkHas("movie", 50005, "tt5000005", makeJob());
        }).then(function (res) {
            eq("mode 6/7 (native miss -> AIO clean miss): returns clean v=false", [!!(res && res.v), !!(res && res.failed)], [false, false]);
            eq("mode 6/7 (native miss -> AIO clean miss): ran native then AIOStreams", [scraped, calls.length], [1, 2]);
            X.setPace(6000);
        });
    }).then(function () {
        // Interactive versions() deduplicates concurrent calls via inflightVersions
        var httpCount = 0;
        S.clearHas();
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [streamAddon("https://torrentio.strem.fun", "Torrentio RD")] }];
        setNativeBridge(false);
        mockHttp = function () {
            httpCount++;
            return new Promise(function (res) {
                setTimeout(function () {
                    res({ status: 200, text: JSON.stringify({ streams: [{ name: "Torrentio 1080p", title: "Movie.2025.1080p.WEB-DL", url: "https://cdn.example.com/a.mkv" }] }) });
                }, 15);
            });
        };
        var u = "stremio:st1:movie:tt5000004";
        return Promise.all([S.versions(u), S.versions(u)]).then(function (arr) {
            eq("versions(): concurrent callers share 1 HTTP request", httpCount, 1);
            eq("versions(): both callers receive stream", arr[0].playable.length === 1 && arr[1].playable.length === 1, true);
        });
    }).then(function () {
        // 2-pass queue: every Fast Pass (direct addon) check runs before any Deep Pass (AIOStreams) one; fast misses are not
        // cached before the deep pass; AIOStreams rescues a fast miss; a new fast job preempts the waiting deep jobs
        S.clearHas();
        X.setPace(0);
        setNativeBridge(false);
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [
            streamAddon("https://torrentio.strem.fun", "Torrentio RD"),
            streamAddon("https://aiostreams.elfhosted.com", "AIOStreams | ElfHosted")
        ] }];
        var log = [], seenAt02 = null, hit = { name: "Torrentio 1080p", title: "Film.2025.1080p.WEB-DL", url: "https://cdn.example.com/f.mkv" };
        mockHttp = function (u) {
            var im = (u.match(/tt\d+/) || [""])[0], aio = /aiostreams/.test(u);
            log.push((aio ? "aio:" : "tor:") + im);
            var ok = aio ? im === "tt7000002" : im === "tt7000001" || im === "tt7000004";
            if (aio && im === "tt7000002") {
                seenAt02 = S.knownHas("movie", 70003);
                S.wantHas("movie", 70004, function (v) { got.d = v; done(); }, false, "tt7000004");
            }
            return Promise.resolve({ status: 200, text: JSON.stringify({ streams: ok ? [hit] : [] }) });
        };
        var got = {}, left = 4, done;
        return new Promise(function (resolve) {
            done = function () { if (--left === 0) resolve(); };
            S.wantHas("movie", 70001, function (v) { got.a = v; done(); }, false, "tt7000001");
            S.wantHas("movie", 70002, function (v) { got.b = v; done(); }, false, "tt7000002");
            S.wantHas("movie", 70003, function (v) { got.c = v; done(); }, false, "tt7000003");
        }).then(function () {
            eq("2-pass: Fast Pass drains all direct checks before any AIOStreams one", log.slice(0, 4),
               ["tor:tt7000001", "tor:tt7000002", "tor:tt7000003", "aio:tt7000002"]);
            eq("2-pass: a new fast job preempts the waiting deep jobs", log.slice(4), ["tor:tt7000004", "aio:tt7000003"]);
            eq("2-pass: a fast miss is not cached before the deep pass", seenAt02, null);
            eq("2-pass: results (fast hit, AIOStreams rescue, deep miss, preempting hit)", [got.a, got.b, got.c, got.d], [true, true, false, true]);
            eq("2-pass: deep miss cached after the deep pass", S.knownHas("movie", 70003), false);
            eq("2-pass: queues empty afterwards", S.hasStats().queue, 0);
        });
    }).then(function () {
        // Deep Pass rescue by the on-device scrapers (background scrape), no shared addon
        S.clearHas();
        X.setPace(0);
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [streamAddon("https://torrentio.strem.fun", "Torrentio RD")] }];
        var calls = [], bgArg = null, knownAtScrape;
        mockHttp = function (u) { calls.push(u); return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [] }) }); };
        mockBridge = {
            debridStatus: function () { return JSON.stringify({ rd: true, tb: true, scrapers: true }); },
            scrapeWithStatusAsync: function (reqId, type, imdb, title, year, season, ep, background) {
                bgArg = background === true;
                knownAtScrape = S.knownHas("movie", 71001);
                setTimeout(function () {
                    sandbox.window.__auraCb(reqId, JSON.stringify({ streams: [{ name: "Aura [TB+]", title: "Native.2025.1080p.WEB-DL", url: "debrid://tb/5555555555555555555555555555555555555555/0" }], incomplete: false, retryAt: 0 }));
                }, 5);
            }
        };
        return new Promise(function (resolve) {
            S.wantHas("movie", 71001, function (v) { resolve(v); }, false, "tt7100001");
        }).then(function (v) {
            eq("2-pass: on-device scrapers rescue a fast miss in the deep pass", v, true);
            eq("2-pass: direct addon asked once (deep pass skips it)", calls.length, 1);
            eq("2-pass: not cached as a miss before the scrapers ran", knownAtScrape, null);
            eq("2-pass: background checks ask for the early-return scrape", bgArg, true);
        });
    }).then(function () {
        // clearHas() empties the deep queue too
        S.clearHas();
        X.setPace(0);
        setNativeBridge(false);
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [
            streamAddon("https://torrentio.strem.fun", "Torrentio RD"),
            streamAddon("https://aiostreams.elfhosted.com", "AIOStreams | ElfHosted")
        ] }];
        var aioCalls = 0, inDeep;
        var deepStarted = new Promise(function (r) { inDeep = r; });
        mockHttp = function (u) {
            if (/aiostreams/.test(u)) { aioCalls++; inDeep(); return new Promise(function (r) { setTimeout(function () { r({ status: 200, text: JSON.stringify({ streams: [] }) }); }, 100); }); }
            return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [] }) });
        };
        [72001, 72002, 72003].forEach(function (id) { S.wantHas("movie", id, null, false, "tt" + (7200000 + id - 72000)); });
        return deepStarted.then(function () {
            eq("2-pass: deep jobs wait in the queue", S.hasStats().queue, 2);
            S.clearHas();
            eq("clearHas: deep queue emptied", S.hasStats().queue, 0);
            return new Promise(function (r) { setTimeout(r, 1500); });
        }).then(function () {
            eq("clearHas: no deep job runs after the clear", aioCalls, 1);
            X.setPace(6000);
        });
    }).then(function () {
        // Hidden pause + visibility resume + OS-freeze clean requeue without parking addon or writing fail cache
        S.clearHas();
        X.setPace(0);
        setNativeBridge(false);
        var aioUrl = "https://aiostreams.elfhosted.com";
        mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [streamAddon(aioUrl, "AIOStreams | ElfHosted")] }];
        var prevDoc = sandbox.document;
        sandbox.document = { hidden: true, body: { classList: { contains: function () { return false; } } } };
        var httpCalls = 0, rejectFirst = null, gotHidden = null;
        mockHttp = function () {
            httpCalls++;
            if (httpCalls === 1) {
                return new Promise(function (_, rej) { rejectFirst = rej; });
            }
            return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [{ name: "AIO 1080p", title: "Resumed.2025.1080p.WEB-DL", url: "https://cdn.example.com/ok.mkv" }] }) });
        };
        S.wantHas("movie", 73001, function (v) { gotHidden = v; }, false, "tt7300001");
        return new Promise(function (r) { setTimeout(r, 30); }).then(function () {
            eq("hidden pause: pump launches 0 requests while hidden without CatalogService", httpCalls, 0);
            eq("hidden pause: job remains queued", X.queued(), ["m73001"]);
            // Resume visibility -> pump immediately starts request #1
            sandbox.document.hidden = false;
            X.onVisibilityChange();
            return new Promise(function (r) { setTimeout(r, 30); });
        }).then(function () {
            eq("visibility resume: pump launches queued job immediately", httpCalls, 1);
            // App goes hidden mid-flight (OS kills socket) -> must NOT park addon or cache fail; must cleanly requeue
            sandbox.document.hidden = true;
            X.onVisibilityChange();
            rejectFirst(new Error("network lost in background"));
            return new Promise(function (r) { setTimeout(r, 30); });
        }).then(function () {
            eq("mid-flight hidden error: callback not failed yet", gotHidden, null);
            eq("mid-flight hidden error: nothing cached as fail", S.knownHas("movie", 73001), null);
            eq("mid-flight hidden error: addon not parked", X.addonIsDown(aioUrl), false);
            eq("mid-flight hidden error: job cleanly requeued", X.queued(), ["m73001"]);
            // Resume again -> requeued job runs cleanly and resolves true!
            sandbox.document.hidden = false;
            X.onVisibilityChange();
            return new Promise(function (r) { setTimeout(r, 60); });
        }).then(function () {
            eq("mid-flight hidden error: resumed job succeeds on return", [httpCalls, gotHidden, S.knownHas("movie", 73001)], [2, true, true]);
            if (prevDoc === undefined) delete sandbox.document; else sandbox.document = prevDoc;
            X.setPace(6000);
        });
    })
);

// ---------- profiles & Kids mode (js/profiles.js, with core.js's TV.storeKey and a second copy of stremio.js) ----------
(function () {
    var pstore = {}, clears = 0;
    var P2 = {
        ANDROID: true, smart: {}, t: function (s) { return s; }, lang: "en",
        storeKey: function (k) { return k; },
        load: function (k, d) { k = P2.storeKey(k); return k in pstore ? pstore[k] : d; },
        save: function (k, v) { pstore[P2.storeKey(k)] = v; },
        debounce: function () { return function () {}; }, fetchJSON: fetchJSON, log: function () {}, toast: function () {},
        http: function () { return Promise.reject(new Error("offline")); },
        vodBudget: TV.vodBudget, data: { sources: function () { return []; }, onChange: function () {} }, meta: { enabled: function () { return false; } }
    };
    // an existing install: bare keys, and a Stremio title already known to play
    pstore.resume = { m1: { pos: 10 } }; pstore.mylist = ["a"]; pstore.auraHomeConfig = { categories: [{ kind: "lang", code: "te" }] };
    pstore.stremioHas = { m550: [1, Date.now(), 0] }; pstore.stremioHasV = 10; pstore.stremioPicks = { "t:x": { a: "A" } };
    var box = { window: { TV: P2 }, console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise };
    box.window.window = box.window;
    vm.createContext(box);
    vm.runInContext(fs.readFileSync(path.join(root, "profiles.js"), "utf8"), box, { filename: "profiles.js" });
    vm.runInContext(fs.readFileSync(path.join(root, "stremio.js"), "utf8"), box, { filename: "stremio.js" });
    var PR = P2.profiles, S2 = P2.stremio;
    var realClear = S2.clearHas; S2.clearHas = function () { clears++; return realClear.apply(this, arguments); };

    eq("profiles: starts in default", PR.activeId(), "default");
    eq("profiles: default keeps bare keys", P2.profileKey("resume"), "resume");
    eq("profiles: default reads legacy resume", P2.load("resume", {}), { m1: { pos: 10 } });
    eq("profiles: default reads legacy My List", P2.load("mylist", []), ["a"]);
    eq("profiles: Stremio has-cache warm", S2.knownHas("movie", 550), true);

    var kid = PR.create({ name: "Kiddo", kids: true });
    eq("profiles: two profiles", PR.list().length, 2);
    eq("profiles: kids flag kept", PR.get(kid.id).kids, true);
    PR.switchTo(kid.id);                                       // going into Kids is never PIN-locked
    eq("profiles: switched to kids", PR.activeId(), kid.id);
    eq("profiles: last used profile saved (zero-friction launch)", pstore.activeProfile, kid.id);
    eq("profiles: isKids", PR.isKids(), true);
    eq("profiles: secondary key namespaced", P2.profileKey("resume"), "p:" + kid.id + ":resume");
    eq("profiles: storeKey scopes resume", P2.storeKey("resume"), "p:" + kid.id + ":resume");
    eq("profiles: kids starts with empty resume", P2.load("resume", {}), {});
    eq("profiles: kids starts with empty My List", P2.load("mylist", []), []);
    eq("profiles: kids has no adult Home config", P2.load("auraHomeConfig", null), null);
    P2.save("mylist", ["k1"]);
    eq("profiles: kids My List stored under its key", pstore["p:" + kid.id + ":mylist"], ["k1"]);
    eq("profiles: adult My List untouched", pstore.mylist, ["a"]);
    ["stremioHas", "stremioImdb", "stremioHasV", "stremioStreamMeta", "sources", "tmdbKey", "prefs", "vodHostHolds", "vodRetryAfter", "teluguTeIds", "hostUA", "profiles", "activeProfile"]
        .forEach(function (k) { eq("profiles: shared key " + k, P2.storeKey(k), k); });
    ["auraHomeConfig", "resume", "resumeForgot", "lastWatch", "mylist", "favs", "recent", "hidden", "hiddenChans", "prefVersion", "stremioPicks", "stremioSeries"]
        .forEach(function (k) { eq("profiles: per-profile key " + k, P2.storeKey(k), "p:" + kid.id + ":" + k); });
    eq("profiles: stremioHas stays warm after switch (no re-probe)", S2.knownHas("movie", 550), true);
    eq("profiles: switching never clears stremioHas", clears, 0);

    // kids filters
    var dm = PR.kidsDiscover("movies", "en", []), ds = PR.kidsDiscover("series", "en", []);
    eq("kids: movies default genres", dm.withParam, "&with_genres=16%7C10751");
    eq("kids: series default genres", ds.withParam, "&with_genres=16%7C10762%7C10751");
    eq("kids: movies US PG cap", dm.cert, "&certification_country=US&certification.lte=PG");
    eq("kids: no US rating on series", ds.cert, "");
    eq("kids: movies exclude Horror/Thriller/Crime", [27, 53, 80].every(function (g) { return dm.without.indexOf(g) >= 0; }), true);
    eq("kids: series exclude Horror/Thriller/Crime", [27, 53, 80].every(function (g) { return ds.without.indexOf(g) >= 0; }), true);
    eq("kids: series keep the Kids genre", ds.without.indexOf(10762), -1);
    eq("kids: blocked genre dropped from choice", PR.kidsDiscover("movies", "en", [27, 35]).genres, [35]);
    eq("kids: non-English stays family & animation", PR.kidsDiscover("movies", "te", [35]).genres, []);
    eq("kids: TMDB animation ok", PR.kidsTmdbOk({ genre_ids: [16, 35] }), true);
    eq("kids: TMDB family ok", PR.kidsTmdbOk({ genre_ids: [10751] }), true);
    eq("kids: TMDB horror animation blocked", PR.kidsTmdbOk({ genre_ids: [16, 27] }), false);
    eq("kids: TMDB crime blocked", PR.kidsTmdbOk({ genre_ids: [80, 10751] }), false);
    eq("kids: TMDB drama blocked", PR.kidsTmdbOk({ genre_ids: [18] }), false);
    eq("kids: TMDB adult flag blocked", PR.kidsTmdbOk({ genre_ids: [16], adult: true }), false);
    eq("kids: IPTV cartoon category", PR.kidsCatOk({ name: "Cartoon Network", raw: "US| Cartoon Network" }), true);
    eq("kids: IPTV Disney category", PR.kidsCatOk({ name: "Disney Junior" }), true);
    eq("kids: IPTV kids category", PR.kidsCatOk({ name: "IN| KIDS" }), true);
    eq("kids: IPTV news blocked", PR.kidsCatOk({ name: "US| News" }), false);
    eq("kids: IPTV adult blocked", PR.kidsCatOk({ name: "Kids", adult: true }), false);
    eq("kids: IPTV horror blocked", PR.kidsCatOk({ name: "Horror Cartoons" }), false);
    eq("kids: not safe before a kids list", PR.kidsSafe({ kind: "movie", tmdb: "862" }), false);
    PR.markSafe("movies", 862);
    eq("kids: safe after a kids list (movie)", PR.kidsSafe({ kind: "movie", _ref: { id: 862 } }), true);
    eq("kids: safe is per kind", PR.kidsSafe({ kind: "series", tmdb: "862" }), false);

    // PIN: leaving Kids needs the parent PIN; delete keeps default
    PR.update("default", { pin: "1234" });
    eq("profiles: default PIN saved", PR.get("default").pin, "1234");
    eq("profiles: kids settings locked by parent PIN", PR.settingsLocked(), true);
    eq("profiles: default cannot be kids", PR.update("default", { kids: true }).kids, false);
    eq("profiles: bad PIN refused", PR.update(kid.id, { pin: "12a" }).pin, "");
    eq("profiles: default cannot be deleted", PR.remove("default"), false);
    pstore["p:" + kid.id + ":resume"] = { x: 1 };
    // (switching out of Kids asks the PIN on screen; here the profile is deleted, which falls back to default)
    var lsKeys = { "apltv.mylist": 1 };
    lsKeys["apltv.p:" + kid.id + ":mylist"] = 1; lsKeys["p:" + kid.id + ":aura_rec_v1"] = 1;
    box.window.localStorage = { get length() { return Object.keys(lsKeys).length; }, key: function (i) { return Object.keys(lsKeys)[i]; }, removeItem: function (k) { delete lsKeys[k]; } };
    eq("profiles: kids deleted", PR.remove(kid.id), true);
    eq("profiles: back to default after delete", PR.activeId(), "default");
    eq("profiles: deleted profile's stored data gone", Object.keys(lsKeys), ["apltv.mylist"]);
    eq("profiles: default resume intact", P2.load("resume", {}), { m1: { pos: 10 } });
    eq("profiles: picks of default restored", Object.keys(P2.load("stremioPicks", {})), ["t:x"]);
})();

// Online subtitles (js/subfind.js): Exact hash match > release match > downloads, your languages first, one copy per subtitle
(function () {
    var box = { window: { TV: { log: function () {} } }, console: console };
    box.window.window = box.window;
    vm.createContext(box);
    vm.runInContext(fs.readFileSync(path.join(root, "subfind.js"), "utf8"), box, { filename: "subfind.js" });
    var SF = box.window.TV.subfind, order = ["en", "off", "en", "en"];
    function norm(c) { c = String(c || "").toLowerCase(); return { eng: "en", en: "en", fre: "fr", fr: "fr", ind: "id", id: "id" }[c] || c; }
    var hint = "Movie.2024.1080p.NF.WEB-DL.DDP5.1.x264-FLUX";
    function rel(r) { return /flux/i.test(r) ? 40 : /web-dl/i.test(r) ? 30 : 0; }   // stands in for osd.js releaseMatchScore
    var os = SF.fromStremio({ subtitles: [
        { id: "1", url: "https://os/1.srt", lang: "eng", movieReleaseName: "Movie.2024.1080p.NF.WEB-DL.DDP5.1.x264-FLUX", m: "i" },
        { id: "2", url: "https://os/2.srt", lang: "eng", movieReleaseName: "Movie.2024.BluRay.x264-OTHER", m: "h" },
        { id: "3", url: "https://os/3.srt", lang: "fre", movieReleaseName: "Movie.2024.FRENCH-X", m: "h" },
        { id: "4", url: "https://os/4.srt", lang: "eng", movieReleaseName: "Movie.2024.HDTV-ABC", m: "i", downloads: 900 },
        { id: "5", url: "https://os/5.srt", lang: "eng", movieReleaseName: "Movie.2024.DVDRip-ZZZ", m: "i", downloads: 50 }
    ] }, "opensubtitles", "OpenSubtitles", norm);
    var sd = SF.fromSubdl({ status: true, subtitles: [
        { release_name: "Movie.2024.1080p.NF.WEB-DL.DDP5.1.x264-FLUX", name: "SUBDL::x", lang: "english", language: "EN", url: "/subtitle/11-22.zip" },
        { release_name: "Movie.2024.BluRay.x264-OTHER", lang: "english", language: "EN", url: "/subtitle/33-44.zip" },
        { release_name: "Movie 2024 WEBRip", language: "ID", url: "/subtitle/55-66.zip" }
    ] }, norm);
    eq("subfind: SubDL address built", sd[0].url, "https://dl.subdl.com/subtitle/11-22.zip");
    eq("subfind: SubDL language", [sd[0].lang, sd[2].lang], ["en", "id"]);
    eq("subfind: SubDL zipped", sd[0].zip, true);
    var ranked = SF.rank(os.concat(sd), order, rel);
    eq("subfind: exact hash match first, then release match, then downloads",
       ranked.map(function (s) { return s.id; }).slice(0, 4), ["opensubtitles:2", "opensubtitles:1", "opensubtitles:4", "opensubtitles:5"]);
    eq("subfind: hash match beats a better release name", ranked[0].exact && ranked[1].relScore > ranked[0].relScore, true);
    eq("subfind: downloads break a release tie", ranked[2].downloads > ranked[3].downloads, true);
    eq("subfind: SubDL copies of the same release dropped", ranked.filter(function (s) { return s.provider === "subdl" && s.lang === "en"; }).length, 0);
    eq("subfind: other languages last", ranked.slice(-2).map(function (s) { return s.lang; }).sort(), ["fr", "id"]);
    eq("subfind: one per subtitle", ranked.length, 6);
    // dedup keeps the exact flag of either copy, and the better copy
    var d = SF.rank([
        { id: "a", url: "https://a/1.srt", lang: "en", release: "Show.S01E02.1080p.WEB-DL-GRP", exact: false, downloads: 10, provider: "subdl" },
        { id: "b", url: "https://b/1.srt", lang: "en", release: "Show.S01E02.1080p.WEB-DL-GRP.srt", exact: true, downloads: 3, provider: "opensubtitles" },
        { id: "c", url: "https://a/1.srt", lang: "en", release: "other name", exact: false, provider: "addon" }
    ], order, null);
    eq("subfind: dedup by release name and address", d.map(function (s) { return s.id; }), ["b"]);
    eq("subfind: dedup keeps exact and best downloads", [d[0].exact, d[0].downloads], [true, 10]);
    eq("subfind: best in the language wanted", SF.best(ranked, "fr").id, "opensubtitles:3");
    eq("subfind: best falls back to English", SF.best(ranked, "ko").id, "opensubtitles:2");
    // addresses
    eq("subfind: OpenSubtitles with fingerprint", SF.osUrl("tt1", null, { hash: "8e245d9679d31e12", size: 12909756 }),
       "https://opensubtitles-v3.strem.io/subtitles/movie/tt1/videoHash=8e245d9679d31e12&videoSize=12909756.json");
    eq("subfind: OpenSubtitles episode without fingerprint", SF.osUrl("tt2", { season: 1, episode: 3 }, null), "https://opensubtitles-v3.strem.io/subtitles/series/tt2:1:3.json");
    eq("subfind: SubDL episode query", SF.subdlUrl("K", "tt2", { season: 1, episode: 3 }, ["en", "pb", "auto"]),
       "https://api.subdl.com/api/v1/subtitles?api_key=K&imdb_id=tt2&type=tv&season_number=1&episode_number=3&languages=EN,BR_PT&subs_per_page=30&client=other");
    eq("subfind: SubDL by TMDB id when there is no IMDb id", SF.subdlUrl("K", "", null, ["en"], "1234567"),
       "https://api.subdl.com/api/v1/subtitles?api_key=K&tmdb_id=1234567&type=movie&languages=EN&subs_per_page=30&client=other");
    eq("subfind: no SubDL without a key", SF.subdlUrl("", "tt2", null, ["en"]), "");
    eq("subfind: linked subtitle addons (not OpenSubtitles v3 again)", SF.addonBases({ addons: [
        { url: "https://opensubtitles-v3.strem.io", m: { name: "OpenSubtitles v3", resources: ["subtitles"], types: ["movie", "series"] } },
        { url: "https://subsource.example", m: { name: "SubSource", resources: [{ name: "subtitles", types: ["movie"] }] } },
        { url: "https://torrentio.example", m: { name: "Torrentio", resources: ["stream"] } }
    ] }, "movie", "tt1").map(function (a) { return a.url; }), ["https://subsource.example/subtitles/"]);
    // Subtitle Cat: search page by name and year, then one .srt per language
    var catSearch = '<table><tr><td><a href="subs/1840/Arwah%20Tumbal%20Nyai-%20Nyai%20_%20HORROR.html">Arwah Tumbal Nyai- Nyai _ HORROR</a></td></tr>' +
        '<tr><td><a href="subs/1812/Arwah_Sinden_2025_1080p_MovieKHHD.biz.html">Arwah_Sinden_2025_1080p_MovieKHHD.biz</a></td></tr>' +
        '<tr><td><a href="subs/1317/ARWAH%20%282025%29.html">ARWAH (2025)</a></td></tr>' +
        '<tr><td><a href="subs/1317/Arwah%202025%201080p%20WEB.x264.AAC.MSM.html">Arwah 2025 1080p WEB.x264.AAC.MSM</a></td></tr>' +
        '<tr><td><a href="subs/764/Arwah.Noni.Belanda.2019.AOD.WEB-DL.html">Arwah.Noni.Belanda.2019.AOD.WEB-DL</a></td></tr>' +
        '<tr><td><a href="subs/9/Arwah.2019.WEB-DL.html">Arwah.2019.WEB-DL</a></td></tr>' +
        '<tr><td><a href="subs/1212/Pernikahan.%20Arwah.%202025.%201080p.html">Pernikahan. Arwah. 2025. 1080p</a></td></tr></table>';
    var pages = SF.subcatResults(catSearch, { title: "Arwah", year: 2025 });
    eq("subcat: only this film (title then year or release words, not another year)", pages.map(function (p) { return p.name; }), ["ARWAH (2025)", "Arwah 2025 1080p WEB.x264.AAC.MSM"]);
    eq("subcat: absolute page address", pages[1].url, "https://www.subtitlecat.com/subs/1317/Arwah%202025%201080p%20WEB.x264.AAC.MSM.html");
    var catPage = '<a id="download_en" href="/subs/1318/Arwah 2025 1080p WEB.x264.AAC.MSM-en.srt" class="green-link">Download</a>' +
        '<a id="download_id" href="/subs/1317/Arwah 2025 1080p WEB.x264.AAC.MSM-id.srt">Download</a>' +
        '<a href="/subs/1351/Arwah 2025 1080p WEB.x264.AAC.MSM-pt-BR.srt">Download</a>';
    var cs = SF.subcatSubs(catPage, pages[1], norm);
    eq("subcat: languages", cs.map(function (s) { return s.lang; }), ["en", "id", "pb"]);
    eq("subcat: download address encoded", cs[0].url, "https://www.subtitlecat.com/subs/1318/Arwah%202025%201080p%20WEB.x264.AAC.MSM-en.srt");
    eq("subcat: episode names only for that episode", SF.subcatResults('<a href="/subs/1/Show.S01E02.1080p.html">Show.S01E02.1080p</a><a href="/subs/2/Show.S01E03.html">Show.S01E03</a>',
       { title: "Show", ep: { season: 1, episode: 2 } }).map(function (p) { return p.name; }), ["Show.S01E02.1080p"]);
    checks.push(SF.subcat(function (u) {
        if (/index\.php\?search=Arwah$/.test(u)) return Promise.resolve(catSearch);
        if (/\.html$/.test(u)) return Promise.resolve(catPage);
        return Promise.reject(new Error("no " + u));
    }, { title: "Arwah", year: 2025 }, norm).then(function (l) { eq("subcat: whole search (2 pages, dedup by address)", l.length, 3); }));
    // SubSource: IMDb search, then subtitles in up to 2 languages, downloaded through the helper with the key
    eq("subsource: language names", [SF.subsourceLang("en"), SF.subsourceLang("id"), SF.subsourceLang("pb")], ["english", "indonesian", "brazilian_portuguese"]);
    var asked = [];
    checks.push(SF.subsource(function (u) {
        asked.push(u.replace(/api_key=K/, "KEY"));
        if (/movies\/search\?searchType=imdb&imdb=tt37544044/.test(u)) return Promise.resolve({ success: true, data: [{ movieId: 777, title: "Arwah", releaseYear: 2025, imdbId: "tt37544044" }] });
        if (/subtitles\?movieId=777&language=english/.test(u)) return Promise.resolve({ success: true, data: [
            { subtitleId: 5, language: "english", releaseInfo: ["Arwah.2025.1080p.WEB.x264.AAC-MSM"], downloads: 40 },
            { subtitleId: 6, language: "english", releaseInfo: "Arwah.2025.720p.WEB", downloads: 3 }] });
        if (/language=indonesian/.test(u)) return Promise.resolve({ success: true, data: [{ subtitleId: 7, language: "indonesian", releaseInfo: ["Arwah.2025.WEB"] }] });
        return Promise.reject(new Error("no " + u));
    }, "K", { imdb: "tt37544044", title: "Arwah", year: 2025, langs: ["en", "id"] }, norm).then(function (l) {
        eq("subsource: subtitles found", l.map(function (s) { return [s.lang, s.release, s.downloads]; }), [["en", "Arwah.2025.1080p.WEB.x264.AAC-MSM", 40], ["en", "Arwah.2025.720p.WEB", 3], ["id", "Arwah.2025.WEB", 0]]);
        eq("subsource: download address and key", [l[0].url, l[0].key, l[0].zip], ["https://api.subsource.net/api/v1/subtitles/5/download?api_key=K", "K", true]);
        eq("subsource: asked", asked.length, 3);
        var r = SF.rank(l, ["en", "id", "en", "en"], null);
        eq("subsource: downloads rank within a language", r.map(function (s) { return s.id; }), ["subsource:5", "subsource:6", "subsource:7"]);
    }));
    checks.push(SF.subsource(function () { return Promise.resolve({ data: [] }); }, "", { imdb: "tt1" }, norm).then(function (l) { eq("subsource: nothing without a key", l, []); }));
    // the video's own text: an upload ripped from the same release is recognised
    var own = ["Mo, what's wrong with you? Wake up!", "<i>Why did you leave me?</i>", "Stay with me.", "Roy! I'm sorry!"];
    eq("subfind: same text as the video's own", SF.sameText(own, [{ h: "Mo, what&#39;s wrong with you? Wake up!" }, { h: "Why did you leave me?" }, { h: "Stay with me." }, { h: "Roy! I'm sorry!" }]) >= 0.6, true);
    eq("subfind: a different subtitle", SF.sameText(own, [{ h: "Mo, wake up, please." }, { h: "Why did you go?" }, { h: "Stay here." }]), 0);
    eq("subfind: too few lines seen to say", SF.sameText(["Stay with me."], [{ h: "Stay with me." }]), 0);
    // chosen this session, per title / episode
    var item = { sid: "tt9" }, ep = { season: 1, episode: 2 };
    SF.remember(item, ep, ranked[3]);
    eq("subfind: chosen subtitle recalled for that episode", SF.recall(item, ep, ranked).id, ranked[3].id);
    eq("subfind: not for another episode", SF.recall(item, { season: 1, episode: 3 }, ranked), null);
    eq("subfind: chosen()", [SF.chosen(item, ep), SF.chosen(item, null)], [true, false]);
})();
// OpenSubtitles' fingerprint (osd.js osSum, 16-bit parts for TVs without BigInt) equals the 64-bit sum (Helper.java)
(function () {
    var src = fs.readFileSync(path.join(root, "osd.js"), "utf8");
    var m = src.match(/function osSum\(size, head, tail\) \{[\s\S]*?\r?\n    \}\r?\n/);
    eq("osSum found in osd.js", !!m, true);
    if (!m) return;
    var osSum = vm.runInNewContext("(" + m[0].replace(/^function osSum/, "function") + ")", { DataView: DataView });
    var head = new ArrayBuffer(65536), tail = new ArrayBuffer(65536), hv = new Uint8Array(head), tv = new Uint8Array(tail);
    for (var i = 0; i < 65536; i++) { hv[i] = (i * 31 + 7) & 255; tv[i] = (i * 17 + (i >> 8) * 13 + 3) & 255; }
    var size = 3456789012;
    var big = BigInt(size), mask = (BigInt(1) << BigInt(64)) - BigInt(1), dh = new DataView(head), dt = new DataView(tail);
    for (var k = 0; k < 65536; k += 8) { big = (big + dh.getBigUint64(k, true) + dt.getBigUint64(k, true)) & mask; }
    eq("osSum matches the 64-bit sum", osSum(size, head, tail), ("0000000000000000" + big.toString(16)).slice(-16));
})();

// phones: a title that played stays while it is checked again (behind new titles); "Updating catalog" for a big backlog
(function () {
    var calls = [], wasWifi = TV.isWifi;
    TV.isWifi = function () { return false; };   // the pump waits: these checks only look at the queue
    var prevBridge = mockBridge;
    setNativeBridge(true, []);
    var svcRunning = false;
    mockBridge.catalogScan = function (on, left) { svcRunning = !!on; calls.push(on ? "on:" + left : "off"); };
    mockBridge.isCatalogScanRunning = function () { return svcRunning; };
    sandbox.T = function (s, o) { return o && o.n !== undefined ? s.replace("{n}", o.n) : s; };
    var old = Date.now() - 4 * 86400000;
    X.setHasEntry("m501", [1, old, 0, "", ""]);
    X.setHasEntry("m502", [1, Date.now() - 9 * 86400000, 0, "", ""]);
    eq("stale hit on a TV: unknown again", S.knownHas("movie", 501), null);
    sandbox.document = { hidden: false, body: { classList: { contains: function (c) { return c === "is-mobile"; } } } };
    eq("stale hit on a phone: still shown", S.knownHas("movie", 501), true);
    eq("stale hit on a phone: queued once as a quiet recheck", (S.knownHas("movie", 501), X.queued()), ["m501:stale"]);
    eq("hit past the 4-day grace: unknown", S.knownHas("movie", 502), null);
    eq("quiet rechecks do not count as a backlog", X.freshWaiting(), 0);
    X.syncCatalog();
    eq("no catalog service for rechecks only", [X.catalogOn(), calls], [false, []]);
    for (var i = 0; i < 20; i++) S.wantHas("movie", 600 + i);
    X.syncCatalog();
    eq("20 new titles: catalog service on", [X.catalogOn(), calls[0], X.catalogActive()], [true, "on:20", true]);
    S.clearHas();
    eq("cleared: catalog service off", [X.catalogOn(), calls[calls.length - 1]], [false, "off"]);
    // Native service stops on 30-min cap / onTimeout -> catalogActive syncs off immediately
    for (var j2 = 0; j2 < 20; j2++) S.wantHas("movie", 650 + j2);
    X.syncCatalog();
    eq("re-started catalog service active", [X.catalogOn(), X.catalogActive()], [true, true]);
    svcRunning = false;
    eq("native service stopped: catalogActive syncs off", [X.catalogActive(), X.catalogOn()], [false, false]);
    S.clearHas();
    sandbox.document.hidden = true;
    for (var k = 0; k < 25; k++) S.wantHas("movie", 700 + k);
    X.syncCatalog();
    eq("app hidden: the service is never started", X.catalogOn(), false);
    // clearMisses preserves verified hits while clearing misses/fails/noImdb
    S.clearHas();
    var nowT = Date.now();
    X.setHasEntry("m801", [1, nowT, 0, "4K", "EN"]);
    X.setHasEntry("m802", [0, nowT, 0]);
    X.setHasEntry("m803", [0, nowT, 1]);
    X.setHasEntry("m804", [0, nowT, 2]);
    S.clearMisses();
    eq("clearMisses: preserves verified hit and clears misses/fails/noImdb",
       [S.knownHas("movie", 801), S.knownHas("movie", 802), S.knownHas("movie", 803), S.knownHas("movie", 804)],
       [true, null, null, null]);
    // NATIVE_SCRAPER_HOSTS excludes foreground-only apibay & bg:false indexes
    var nh = X.nativeScraperHosts();
    eq("NATIVE_SCRAPER_HOSTS excludes apibay and bg:false indexes",
       [nh.indexOf("https://apibay.org") < 0,
        nh.some(function (u) { return /torrentsdb|mediafusion|stremthru/i.test(u); }),
        nh.indexOf("https://api.knaben.org") >= 0,
        nh.indexOf("https://torrentio.strem.fun") >= 0],
       [true, false, true, true]);
    S.clearHas();
    delete sandbox.document;
    mockBridge = prevBridge;
    TV.isWifi = wasWifi;
})();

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
