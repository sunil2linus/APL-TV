/* ============================================================
   subfind.js (Aura TV): online subtitles from several places at once, ranked like Kodi's a4kSubtitles.
   Providers: OpenSubtitles (Stremio's public OpenSubtitles v3 service, asked with this file's fingerprint when
   there is one), SubDL and SubSource (each with your API key, Settings › Movie and Series Information), Subtitle Cat
   (no key, searched by title and year) and the subtitle addons of a linked Stremio account. All are asked together; their answers are put into one list:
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
    var SUBSOURCE = "https://api.subsource.net/api/v1/";
    var SUBCAT = "https://www.subtitlecat.com";
    var PROVIDER_ORDER = { opensubtitles: 0, addon: 1, subdl: 2, subsource: 3, subcat: 4 };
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

    /* ---------- SubSource (api.subsource.net, with your free SubSource API key) ---------- */
    // its languages are lowercase names: "english", "indonesian", "brazilian_portuguese", "farsi_persian"
    function subsourceLang(code) {
        if (code === "pb") return "brazilian_portuguese";
        if (code === "fa") return "farsi_persian";
        var hit = "";
        Object.keys(NAMES).forEach(function (n) { if (!hit && NAMES[n] === code && /^[a-z]+$/.test(n)) hit = n; });
        return hit;
    }
    function ssList(j) { return (j && (j.data || j.results || j.movies || j.subtitles || j.items)) || (Array.isArray(j) ? j : []); }
    /* imdb (or the title and year): the SubSource title (for a series, its season), then its subtitles in up to two
       languages. get(url) gives the parsed JSON. */
    function subsource(get, key, o, norm) {
        if (!key) return Promise.resolve([]);
        var q = "api_key=" + encodeURIComponent(key);
        var find = o.imdb ? get(SUBSOURCE + "movies/search?searchType=imdb&imdb=" + encodeURIComponent(o.imdb) + "&" + q) : Promise.resolve(null);
        return find.then(function (j) {
            var l = ssList(j);
            if (l.length || !o.title) return l;
            return get(SUBSOURCE + "movies/search?searchType=text&q=" + encodeURIComponent(o.title) + "&" + q).then(ssList);
        }).then(function (titles) {
            var ep = o.ep, year = +o.year || 0;
            var hit = titles.filter(function (t) {
                if (ep && t.season !== undefined && +t.season !== +ep.season) return false;
                if (o.imdb && (t.imdbId || t.imdb_id || t.imdb)) return String(t.imdbId || t.imdb_id || t.imdb) === o.imdb;
                var ty = +(t.releaseYear || t.year || 0);
                return !year || !ty || Math.abs(ty - year) <= 1;
            })[0];
            var id = hit && (hit.movieId || hit.id);
            if (!id) return [];
            var langs = [];
            (o.langs || []).forEach(function (c) { var n = subsourceLang(c); if (n && langs.indexOf(n) < 0 && langs.length < 2) langs.push(n); });
            if (!langs.length) langs = ["english"];
            return Promise.all(langs.map(function (ln) {
                return get(SUBSOURCE + "subtitles?movieId=" + encodeURIComponent(id) + "&language=" + ln + "&limit=50&" + q).then(ssList, function () { return []; });
            })).then(function (lists) {
                var out = [];
                lists.forEach(function (l) { out = out.concat(l); });
                var epRe = ep ? new RegExp("s0*" + (+ep.season) + "\\W?e0*" + (+ep.episode) + "(?!\\d)", "i") : null;
                return out.map(function (s) {
                    var sid = s.subtitleId || s.id, ri = s.releaseInfo || s.release_info || s.releaseName || s.release || "";
                    var rel = cleanRelease(Array.isArray(ri) ? ri[0] || "" : ri);
                    return { id: "subsource:" + sid, url: SUBSOURCE + "subtitles/" + encodeURIComponent(sid) + "/download?" + q, lang: langOf(s.language || s.lang, norm),
                             release: rel, allReleases: Array.isArray(ri) ? ri.join(" ") : ri, exact: false, downloads: +(s.downloads || s.downloadCount || s.download_count || 0),
                             fps: +s.framerate || +s.fps || 0, provider: "subsource", label: "SubSource", zip: true, key: key, hi: !!(s.hearingImpaired || s.hi) };
                }).filter(function (s) {
                    if (!s.url || !s.id || s.id === "subsource:undefined") return false;
                    return !epRe || epRe.test(s.allReleases);             // a series: this episode (or its season pack)
                });
            });
        });
    }

    /* ---------- Subtitle Cat (subtitlecat.com: no key, searched by name; many languages machine-translated) ---------- */
    function subcatSearchUrl(title) { return SUBCAT + "/index.php?search=" + encodeURIComponent(title); }
    function words(s) { return String(s || "").toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim(); }
    function unhtml(s) { return String(s || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#0?39;/g, "'").replace(/\s+/g, " ").trim(); }
    /* The search page's results for this title: the name starts with the title (or the original title); with a year,
       a name that names another year is left out; for an episode, its SxxEyy must be in the name */
    function subcatResults(html, o) {
        var titles = [words(o.title), words(o.original)].filter(function (t, i, a) { return t && a.indexOf(t) === i; });
        var year = +o.year || 0, ep = o.ep, out = [], seen = {};
        var re = /<a[^>]+href="((?:[^"]*\/)?subs\/\d+\/[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi, m;
        while ((m = re.exec(String(html || "")))) {
            var href = m[1], name = unhtml(m[2]) || decodeURIComponent(href.split("/").pop().replace(/\.html$/, ""));
            var w = words(name);
            // the title, then nothing, its year, an episode or release words: "Arwah 2025 1080p WEB" yes, "Arwah Sinden 2025" no
            if (!titles.some(function (t) {
                if (w === t) return true;
                if (w.indexOf(t + " ") !== 0) return false;
                return /^((19|20)\d{2}|s\d{1,2}\s?e\d+|\d{3,4}p|4k|uhd|web|webrip|webdl|bluray|bdrip|brrip|hdrip|dvdrip|hdtv|x26[45]|h26[45]|hevc|nf|amzn|dsnp|en|eng|english|id|ind|indo|sub|subs)\b/.test(w.slice(t.length + 1));
            })) continue;
            var years = (w.match(/\b(19|20)\d{2}\b/g) || []).map(Number);
            if (year && years.length && years.every(function (y) { return Math.abs(y - year) > 1; })) continue;
            if (ep && !new RegExp("s0*" + (+ep.season) + "\\s?e0*" + (+ep.episode) + "(?!\\d)", "i").test(w)) continue;
            if (!ep && /\bs\d{1,2}\s?e\d{1,3}\b/.test(w)) continue;
            var url = /^https?:/i.test(href) ? href : SUBCAT + (href.charAt(0) === "/" ? "" : "/") + href;
            if (seen[url]) continue;
            seen[url] = 1;
            out.push({ url: url, name: name, year: years.indexOf(year) >= 0 });
        }
        // the ones naming the year first
        return out.sort(function (a, b) { return (b.year ? 1 : 0) - (a.year ? 1 : 0); }).slice(0, 3);
    }
    /* A title's page: one .srt per language ("…-en.srt", "…-pt-BR.srt") */
    function subcatSubs(html, page, norm) {
        var out = [], seen = {}, re = /href="((?:[^"]*\/)?subs\/\d+\/[^"]+?-([a-zA-Z]{2,3}(?:-[a-zA-Z]{2,4})?)\.srt)"/g, m;
        while ((m = re.exec(String(html || "")))) {
            var href = m[1].replace(/&amp;/g, "&"), code = m[2];
            var url = /^https?:/i.test(href) ? href : SUBCAT + (href.charAt(0) === "/" ? "" : "/") + href;
            url = encodeURI(decodeURI(url));                                   // spaces in the names
            if (seen[url]) continue;
            seen[url] = 1;
            var l = /^pt-br$/i.test(code) ? "pb" : langOf(code.split("-")[0], norm);
            out.push({ id: "subcat:" + url, url: url, lang: l, release: page.name, exact: false, downloads: 0, fps: 0,
                       provider: "subcat", label: "Subtitle Cat", zip: false });
        }
        return out;
    }
    function subcat(getText, o, norm) {
        if (!o.title) return Promise.resolve([]);
        return getText(subcatSearchUrl(o.title)).then(function (html) {
            var pages = subcatResults(html, o);
            if (!pages.length && o.original && words(o.original) !== words(o.title)) {
                return getText(subcatSearchUrl(o.original)).then(function (h2) { return subcatResults(h2, o); });
            }
            return pages;
        }).then(function (pages) {
            return Promise.all(pages.slice(0, 2).map(function (p) {
                return getText(p.url).then(function (h) { return subcatSubs(h, p, norm); }, function () { return []; });
            })).then(function (lists) {
                /* both pages kept (each shows its own release name in the menu): two uploads can be two different
                   subtitles, and one of them the very text of the video's own (osd.js then tries the other) */
                var out = [], seen = {};
                lists.forEach(function (l) { l.forEach(function (x) { if (!seen[x.url]) { seen[x.url] = 1; out.push(x); } }); });
                return out;
            });
        });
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

    /* How much of the video's own subtitles (the lines seen on screen) is in a downloaded file, 0 to 1: an upload
       ripped from the same release is the very same text (Subtitle Cat names them after the release) */
    function lineKey(h) { return String(h || "").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, " ").trim(); }
    function sameText(own, cues) {
        var ownKeys = [], have = {}, hit = 0;
        (own || []).forEach(function (l) { var k = lineKey(l); if (k.length >= 8 && ownKeys.indexOf(k) < 0) ownKeys.push(k); });
        if (ownKeys.length < 3) return 0;
        (cues || []).forEach(function (c) { var k = lineKey(c.h !== undefined ? c.h : c); if (k) have[k] = 1; });
        ownKeys.forEach(function (k) { if (have[k]) hit++; });
        return hit / ownKeys.length;
    }
    function chosen(item, ep) { return !!picked[keyOf(item, ep)]; }

    TV.subfind = {
        OS: OS, osUrl: osUrl, stremioUrl: stremioUrl, subdlUrl: subdlUrl, addonBases: addonBases,
        fromStremio: fromStremio, fromSubdl: fromSubdl, langOf: langOf,
        subsource: subsource, subsourceLang: subsourceLang, subcat: subcat, subcatResults: subcatResults, subcatSubs: subcatSubs, subcatSearchUrl: subcatSearchUrl,
        rank: rank, dedup: dedup, cmp: cmp, best: best,
        remember: remember, recall: recall, chosen: chosen, keyOf: keyOf, sameText: sameText, lineKey: lineKey
    };
})(window);
