/* ============================================================
   subfind.js (Aura TV): online subtitles from several places at once, ranked like Kodi's a4kSubtitles.
   Providers: OpenSubtitles (Stremio's public OpenSubtitles v3 service, asked with this file's fingerprint when
   there is one), SubDL (with your SubDL API key, Settings › Movie and Series Information) and the subtitle addons
   of a linked Stremio account. All are asked together; their answers are put into one list:
     1. your languages first (subLang, subLang2, the screen's, English)
     2. Exact hash match: timed on this very file (OpenSubtitles' fingerprint)
     3. Release match (osd.js releaseMatchScore: source, service, group, resolution)
     4. Download count
   and the same subtitle given by two providers is kept once (the better copy).
   The fingerprint itself is read by the Android helper (Helper.java /subs/hash: two 64 KB HTTP Range reads), and
   zipped/gzipped files are opened there too (/subs/get). Everything here is plain functions, tested by
   tools/test-vod.js.
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV;

    var OS = "https://opensubtitles-v3.strem.io/subtitles/";
    var SUBDL = "https://api.subdl.com/api/v1/subtitles";
    var SUBDL_DL = "https://dl.subdl.com";
    var PROVIDER_ORDER = { opensubtitles: 0, addon: 1, subdl: 2 };
    var NAMES = { english: "en", french: "fr", spanish: "es", german: "de", italian: "it", portuguese: "pt", "brazillian portuguese": "pb",
                  "brazilian portuguese": "pb", "br_pt": "pb", arabic: "ar", turkish: "tr", dutch: "nl", russian: "ru", japanese: "ja", korean: "ko",
                  chinese: "zh", "chinese bg code": "zh", "big 5 code": "zh", hindi: "hi", polish: "pl", greek: "el", romanian: "ro", swedish: "sv", hebrew: "he",
                  hungarian: "hu", czech: "cs", danish: "da", finnish: "fi", norwegian: "no", ukrainian: "uk", bulgarian: "bg", croatian: "hr", serbian: "sr",
                  slovenian: "sl", slovak: "sk", vietnamese: "vi", thai: "th", indonesian: "id", malay: "ms", farsi_persian: "fa", persian: "fa", farsi: "fa",
                  lithuanian: "lt", latvian: "lv", albanian: "sq", tamil: "ta", telugu: "te", kannada: "kn", malayalam: "ml", bengali: "bn", urdu: "ur" };

    /* a provider's language ("EN", "english", "eng", "pt-BR") as the app's two-letter code; norm is osd.js' own */
    function langOf(s, norm) {
        var c = String(s || "").toLowerCase().trim();
        if (NAMES[c]) return NAMES[c];
        if (c === "pt-br" || c === "pt_br" || c === "pob") return "pb";
        return norm ? norm(c) : c.slice(0, 2);
    }
    function cleanRelease(s) { return String(s || "").replace(/\.(srt|sub|ass|ssa|vtt|zip)$/i, "").trim(); }
    function relKey(s) { return cleanRelease(s).toLowerCase().replace(/[^a-z0-9]+/g, ""); }

    /* ---------- the providers' addresses ---------- */
    function stremioExtra(h, filename) {
        var bits = [];
        if (h && h.hash && h.size) bits.push("videoHash=" + encodeURIComponent(h.hash), "videoSize=" + encodeURIComponent(h.size));
        if (filename) bits.push("filename=" + encodeURIComponent(filename));
        return bits.join("&");
    }
    // OpenSubtitles v3 (or any Stremio subtitles addon): /subtitles/{type}/{id}[/{extra}].json
    function stremioUrl(base, imdb, ep, h, filename) {
        if (!imdb) return "";
        var type = ep ? "series" : "movie", id = ep ? imdb + ":" + ep.season + ":" + ep.episode : imdb;
        var extra = stremioExtra(h, filename);
        return String(base).replace(/\/+$/, "/") + type + "/" + id + (extra ? "/" + extra : "") + ".json";
    }
    function osUrl(imdb, ep, h) { return stremioUrl(OS, imdb, ep, h, ""); }
    function subdlUrl(key, imdb, ep, langs, tmdb) {
        if (!key || !(imdb || tmdb)) return "";
        var codes = [];
        (langs || []).forEach(function (l) {
            var c = l === "pb" ? "BR_PT" : String(l || "").toUpperCase();
            if (/^[A-Z_]{2,5}$/.test(c) && c !== "AUTO" && c !== "OFF" && c !== "NONE" && codes.indexOf(c) < 0) codes.push(c);
        });
        var q = "api_key=" + encodeURIComponent(key) + (imdb ? "&imdb_id=" + encodeURIComponent(imdb) : "&tmdb_id=" + encodeURIComponent(tmdb)) + "&type=" + (ep ? "tv" : "movie") +
                (ep ? "&season_number=" + (+ep.season) + "&episode_number=" + (+ep.episode) : "") +
                (codes.length ? "&languages=" + codes.join(",") : "") + "&subs_per_page=30&client=other";
        return SUBDL + "?" + q;
    }
    /* A linked Stremio account's subtitles addons (OpenSubtitles v3 itself is asked anyway) */
    function addonBases(acct, type, id) {
        return ((acct && acct.addons) || []).filter(function (a) {
            var m = a && a.m;
            if (!m || !a.url || /opensubtitles-v3\.strem\.io/i.test(a.url)) return false;
            return (m.resources || []).some(function (r) {
                var name = typeof r === "string" ? r : r && r.name;
                if (name !== "subtitles") return false;
                var types = (typeof r === "object" && r.types) || m.types || [], pre = (typeof r === "object" && r.idPrefixes) || m.idPrefixes;
                if (types.length && types.indexOf(type) < 0) return false;
                return !pre || !pre.length || pre.some(function (p) { return String(id).indexOf(p) === 0; });
            });
        }).map(function (a) { return { url: a.url.replace(/\/+$/, "") + "/subtitles/", name: (a.m && a.m.name) || "Stremio" }; }).slice(0, 4);
    }

    /* ---------- the answers, as one kind of item ---------- */
    // { id, url, lang, release, exact, downloads, fps, provider, label, zip }
    function fromStremio(j, provider, label, norm) {
        return ((j && j.subtitles) || []).map(function (s) {
            var rel = cleanRelease(s.movieReleaseName || s.releaseName || s.subtitleFileName || s.title || "");
            return { id: provider + ":" + (s.id || s.url), url: s.url, lang: langOf(s.lang, norm), release: rel, exact: s.m === "h",
                     downloads: +s.downloads || +s.SubDownloadsCnt || 0, fps: +s.fpsMilli > 0 ? +s.fpsMilli / 1000 : 0,
                     provider: provider, label: label, zip: /\.zip(\?|$)/i.test(String(s.url || "")) };
        }).filter(function (s) { return s.url && /^https?:/i.test(s.url); });
    }
    function fromSubdl(j, norm) {
        if (!j || j.status === false) return [];
        return (j.subtitles || []).map(function (s) {
            var u = String(s.url || "");
            return { id: "subdl:" + u, url: /^https?:/i.test(u) ? u : SUBDL_DL + (u.charAt(0) === "/" ? "" : "/") + u, lang: langOf(s.language || s.lang, norm),
                     release: cleanRelease(s.release_name || s.name || ""), exact: false, downloads: +s.downloads || 0, fps: +s.fps || +s.framerate || 0,
                     provider: "subdl", label: "SubDL", zip: true, hi: !!s.hi };
        }).filter(function (s) { return s.url && s.url !== SUBDL_DL + "/"; });
    }

    /* ---------- ranking ---------- */
    // order: [subLang, subLang2, screen language, "en"]; relScore: osd.js releaseMatchScore against the playing stream
    function score(list, order, relScore) {
        list.forEach(function (s, i) {
            var r = order.indexOf(s.lang);
            s.rank = r < 0 ? 9 : r;
            s.relScore = relScore ? relScore(s.release) || 0 : (s.relScore || 0);
            if (s.i === undefined) s.i = i;
        });
        return list;
    }
    function cmp(a, b) {
        return a.rank - b.rank ||
               (b.exact ? 1 : 0) - (a.exact ? 1 : 0) ||                     // Exact hash match: timed on this very file
               (b.relScore || 0) - (a.relScore || 0) ||                     // Release match (source, service, group)
               (b.downloads || 0) - (a.downloads || 0) ||                   // Download count
               (b.hi ? 0 : 1) - (a.hi ? 0 : 1) ||                           // without the hearing-impaired lines first
               (PROVIDER_ORDER[a.provider] || 0) - (PROVIDER_ORDER[b.provider] || 0) ||
               a.i - b.i;
    }
    /* The same subtitle from two providers (same language and release name, or the same address): the better copy
       stays, and it keeps "exact" when either copy was made for this file */
    function dedup(list) {
        var seen = {}, out = [];
        list.forEach(function (s) {
            var k1 = "u:" + s.url, k2 = s.release ? "r:" + s.lang + ":" + relKey(s.release) : "";
            var at = seen[k1] !== undefined ? seen[k1] : k2 && seen[k2] !== undefined ? seen[k2] : -1;
            if (at < 0) { seen[k1] = out.length; if (k2) seen[k2] = out.length; out.push(s); return; }
            var kept = out[at], exact = kept.exact || s.exact, dl = Math.max(kept.downloads || 0, s.downloads || 0);
            seen[k1] = at; if (k2) seen[k2] = at;                          // both copies' keys lead here
            if (cmp(s, kept) < 0) out[at] = s;
            out[at].exact = exact; out[at].downloads = dl;
        });
        return out;
    }
    function rank(list, order, relScore) {
        return dedup(score(list, order, relScore).sort(cmp)).sort(cmp);
    }
    /* The one to put on by itself: the best in the language wanted, else in English */
    function best(list, want) {
        return list.filter(function (s) { return s.lang === want; })[0] || list.filter(function (s) { return s.lang === "en"; })[0] || null;
    }

    /* ---------- chosen this session, per title / episode ---------- */
    var picked = {};
    function keyOf(item, ep) {
        if (!item) return "";
        var id = item.sid || item.seriesId || item.id || item.url || item.name || "";
        return String(id) + (ep ? ":" + ep.season + ":" + ep.episode : "");
    }
    function remember(item, ep, s) { var k = keyOf(item, ep); if (k && s) picked[k] = { id: s.id, url: s.url, lang: s.lang }; }
    function recall(item, ep, list) {
        var p = picked[keyOf(item, ep)];
        if (!p) return null;
        return (list || []).filter(function (s) { return s.id === p.id || s.url === p.url; })[0] || null;
    }

    function chosen(item, ep) { return !!picked[keyOf(item, ep)]; }

    TV.subfind = {
        OS: OS, osUrl: osUrl, stremioUrl: stremioUrl, subdlUrl: subdlUrl, addonBases: addonBases,
        fromStremio: fromStremio, fromSubdl: fromSubdl, langOf: langOf,
        rank: rank, dedup: dedup, cmp: cmp, best: best,
        remember: remember, recall: recall, chosen: chosen, keyOf: keyOf
    };
})(window);
