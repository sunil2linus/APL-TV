package com.knikt.apltv;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Debrid preferences, key validation, TorBox instant-cache checks, and on-demand
 * magnet/infoHash resolution for Real-Debrid and TorBox.
 */
final class Debrid {
    private static final String PREFS_NAME = "aura_debrid";
    private static final String KEY_RD = "rd_key";
    private static final String KEY_TB = "tb_key";
    private static final String KEY_SCRAPERS = "scrapers_enabled";
    private static final String PLAYED_PREFS = "aura_debrid_played";
    private static final int PLAYED_MAX = 300;

    private static final String UA = "APL TV (Android)";
    private static final int VALIDATE_TIMEOUT_MS = 8000;
    private static final int TB_CACHE_CONNECT_MS = 1800;
    private static final int TB_CACHE_READ_MS = 2200;
    private static final int RESOLVE_CONNECT_TIMEOUT_MS = 6000;
    private static final int RESOLVE_READ_TIMEOUT_MS = 8000;
    private static final int RD_META_ATTEMPTS = 2;
    private static final long RD_META_INTERVAL_MS = 150L;
    private static final int RD_POLL_ATTEMPTS = 2;
    private static final long RD_POLL_INTERVAL_MS = 200L;

    private static final String RD_BASE = "https://api.real-debrid.com/rest/1.0";
    private static final String TB_BASE = "https://api.torbox.app/v1/api";

    private static final Pattern HASH_PATTERN = Pattern.compile("^[0-9a-fA-F]{40}$");
    private static final Pattern SEASON_TAG_PATTERN = Pattern.compile("(?i)(?:^|[^a-z0-9])s0*(\\d+)");
    private static final String[] VIDEO_EXTS = {
            ".mkv", ".mp4", ".m4v", ".avi", ".ts", ".m2ts", ".webm"
    };

    // Separate identities even during key validation. Never serialize credentials or request URLs.
    private static final Map<String, ProviderTraffic> traffic = new LinkedHashMap<String,ProviderTraffic>(4,0.75f,true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String,ProviderTraffic> entry) { return size() > 4; }
    };
    private static synchronized ProviderTraffic policy(boolean tb, String key) {
        String id = (tb ? "tb:" : "rd:") + key;
        return traffic.computeIfAbsent(id, ignored -> new ProviderTraffic(tb ? "TorBox" : "Real-Debrid", System::currentTimeMillis));
    }
    static long tbRetryAt(Context ctx, boolean background) { return policy(true, tbKey(ctx)).retryAt(background); }
    static String trafficStats(Context ctx) {
        return (hasTb(ctx) ? policy(true, tbKey(ctx)).stats() + "\n" : "")
                + (hasRd(ctx) ? policy(false, rdKey(ctx)).stats() + "\n" : "");
    }

    private Debrid() {
    }

    static final class FileItem {
        final int id;
        final String name;
        final long size;

        FileItem(int id, String name, long size) {
            this.id = id;
            this.name = name == null ? "" : name;
            this.size = size;
        }
    }

    private static final class HttpResponse {
        final int code;
        final String body;

        HttpResponse(int code, String body) {
            this.code = code;
            this.body = body;
        }
    }

    /* ---------- preferences ---------- */

    private static SharedPreferences prefs(Context ctx) {
        if (ctx == null) {
            throw new IllegalArgumentException("Context must not be null");
        }
        Context app = ctx.getApplicationContext();
        return (app != null ? app : ctx).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    static void setKeys(Context ctx, String rdKey, String tbKey) {
        String oldTb = tbKey(ctx), oldRd = rdKey(ctx);
        SharedPreferences.Editor ed = prefs(ctx).edit();
        if (rdKey != null) {
            String trimmed = rdKey.trim();
            if (trimmed.isEmpty()) {
                ed.remove(KEY_RD);
            } else {
                ed.putString(KEY_RD, trimmed);
            }
        }
        if (tbKey != null) {
            String trimmed = tbKey.trim();
            if (trimmed.isEmpty()) {
                ed.remove(KEY_TB);
            } else {
                ed.putString(KEY_TB, trimmed);
            }
        }
        ed.apply();
        if (!oldTb.equals(tbKey(ctx)) || !oldRd.equals(rdKey(ctx))) {
            synchronized (Debrid.class) {
                if (!oldTb.equals(tbKey(ctx))) traffic.remove("tb:" + oldTb);
                if (!oldRd.equals(rdKey(ctx))) traffic.remove("rd:" + oldRd);
            }
            if (!oldTb.equals(tbKey(ctx))) playedPrefs(ctx).edit().clear().apply();      // another account's torrents
            Scraper.credentialsChanged();
        }
    }

    /* ---------- TorBox files already played: hash|season|episode -> "torrent id:file id:when" ----------
       A replay, a resume or a renewed link then needs one request, without reading the whole library. */
    private static SharedPreferences playedPrefs(Context ctx) {
        Context app = ctx.getApplicationContext();
        return (app != null ? app : ctx).getSharedPreferences(PLAYED_PREFS, Context.MODE_PRIVATE);
    }
    private static String playedKey(String hash, int season, int episode) { return hash + "|" + season + "|" + episode; }
    private static void rememberPlayed(Context ctx, String hash, int season, int episode, long torrentId, int fileId) {
        try {
            SharedPreferences p = playedPrefs(ctx);
            SharedPreferences.Editor ed = p.edit();
            Map<String, ?> all = p.getAll();
            if (all.size() >= PLAYED_MAX) {
                String oldest = null;
                long at = Long.MAX_VALUE;
                for (Map.Entry<String, ?> e : all.entrySet()) {
                    String[] v = String.valueOf(e.getValue()).split(":");
                    long t = 0L;
                    try { if (v.length == 3) t = Long.parseLong(v[2]); } catch (NumberFormatException ignored) {}
                    if (t < at) { at = t; oldest = e.getKey(); }
                }
                if (oldest != null) ed.remove(oldest);
            }
            ed.putString(playedKey(hash, season, episode), torrentId + ":" + fileId + ":" + System.currentTimeMillis()).apply();
        } catch (RuntimeException ignored) {}
    }
    /** The link of a file played before, or "" when it is not known or TorBox no longer has it. */
    private static String playedLink(Context ctx, String key, String hash, int season, int episode) throws IOException {
        String name = playedKey(hash, season, episode);
        String[] v = playedPrefs(ctx).getString(name, "").split(":");
        if (v.length != 3) return "";
        try {
            return requestTbLink(key, Long.parseLong(v[0]), Integer.parseInt(v[1]));
        } catch (ProviderTraffic.Blocked e) {
            throw e;                                  // the account is on hold: the torrent itself is fine
        } catch (IOException | NumberFormatException e) {
            playedPrefs(ctx).edit().remove(name).apply();
            return "";
        }
    }
    private static String requestTbLink(String key, long torrentId, int fileId) throws IOException {
        JSONObject root = tbGetJson(TB_BASE + "/torrents/requestdl?token=" + urlEncode(key)
                + "&torrent_id=" + torrentId
                + "&file_id=" + fileId
                + "&zip_link=false", key);
        String link = optStr(root, "data");
        if (!link.startsWith("http")) throw new IOException("TorBox returned an invalid download URL");
        return link;
    }

    static void setScrapersEnabled(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean(KEY_SCRAPERS, on).apply();
    }

    static boolean scrapersEnabled(Context ctx) {
        if (ctx == null) return true;
        return prefs(ctx).getBoolean(KEY_SCRAPERS, true);
    }

    static String rdKey(Context ctx) {
        if (ctx == null) return "";
        String key = prefs(ctx).getString(KEY_RD, "");
        return key == null ? "" : key.trim();
    }

    static String tbKey(Context ctx) {
        if (ctx == null) return "";
        String key = prefs(ctx).getString(KEY_TB, "");
        return key == null ? "" : key.trim();
    }

    static boolean hasRd(Context ctx) {
        return !rdKey(ctx).isEmpty();
    }

    static boolean hasTb(Context ctx) {
        return !tbKey(ctx).isEmpty();
    }

    static boolean hasAny(Context ctx) {
        return hasRd(ctx) || hasTb(ctx);
    }

    static String statusJson(Context ctx) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("rd", hasRd(ctx));
            obj.put("tb", hasTb(ctx));
            obj.put("scrapers", scrapersEnabled(ctx));
        } catch (JSONException ignored) {
        }
        return obj.toString();
    }

    /* ---------- key validation ---------- */

    static boolean testRd(String key) {
        if (key == null) return false;
        String trimmed = key.trim();
        if (trimmed.isEmpty()) return false;
        try {
            HttpResponse res = request(
                    "GET",
                    RD_BASE + "/user",
                    trimmed,
                    null,
                    null,
                    VALIDATE_TIMEOUT_MS,
                    VALIDATE_TIMEOUT_MS
            );
            if (res.code != 200) return false;
            JSONObject obj = new JSONObject(res.body);
            return obj.has("id") && !obj.isNull("id");
        } catch (Exception e) {
            return false;
        }
    }

    static boolean testTb(String key) {
        if (key == null) return false;
        String trimmed = key.trim();
        if (trimmed.isEmpty()) return false;
        try {
            HttpResponse res = request(
                    "GET",
                    TB_BASE + "/user/me",
                    trimmed,
                    null,
                    null,
                    VALIDATE_TIMEOUT_MS,
                    VALIDATE_TIMEOUT_MS
            );
            if (res.code != 200) return false;
            JSONObject obj = new JSONObject(res.body);
            return obj.optBoolean("success", false);
        } catch (Exception e) {
            return false;
        }
    }

    /* ---------- TorBox instant cache check ---------- */

    /** The hashes TorBox has cached. Preserve partial hits and flag unconfirmed batches, so a TorBox
     *  failure (429, no network) is never taken for "not cached" (Scraper.java would save a 24-hour miss). */
    static Set<String> checkTorBoxCached(Context ctx, List<String> hashes, boolean background) throws IOException {
        String key = tbKey(ctx);
        if (key.isEmpty() || hashes == null || hashes.isEmpty()) {
            return Collections.emptySet();
        }
        List<String> unique = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (String h : hashes) {
            if (h == null) continue;
            String norm = h.trim().toLowerCase(Locale.US);
            if (!norm.isEmpty() && seen.add(norm)) {
                unique.add(norm);
            }
        }
        if (unique.isEmpty()) {
            return Collections.emptySet();
        }

        return policy(true, key).cached(unique, background, batch -> {
            StringBuilder url = new StringBuilder(TB_BASE).append("/torrents/checkcached?");
            for (int i = 0; i < batch.size(); i++) {
                if (i > 0) url.append('&');
                url.append("hash=").append(urlEncode(batch.get(i)));
            }
            url.append("&format=object&list_files=false");
            HttpResponse res = request("GET", url.toString(), key, null, null, TB_CACHE_CONNECT_MS, TB_CACHE_READ_MS);
            JSONObject root = parseTbResponse(res);
            JSONObject data = root.optJSONObject("data");
            if (data == null) throw new IOException("Invalid TorBox availability response");
            Set<String> hits = new HashSet<>();
            Iterator<String> keys = data.keys();
            while (keys.hasNext()) {
                String h = keys.next();
                if (!data.isNull(h)) hits.add(h.toLowerCase(Locale.US));
            }
            return hits;
        });
    }

    /* ---------- on-demand resolution ---------- */

    static String resolve(Context ctx, String debridUri) throws IOException {
        if (ctx == null) {
            throw new IOException("Missing Android context");
        }
        if (debridUri == null || debridUri.trim().isEmpty()) {
            throw new IOException("Empty debrid URI");
        }

        Uri uri = Uri.parse(debridUri.trim());
        if (!"debrid".equalsIgnoreCase(uri.getScheme())) {
            throw new IOException("Invalid debrid URI scheme");
        }

        String host = uri.getHost();
        String service = host == null ? "" : host.trim().toLowerCase(Locale.US);
        String rawPath = uri.getPath();
        String hash = rawPath == null ? "" : rawPath.replaceFirst("^/+", "").trim();
        if (!HASH_PATTERN.matcher(hash).matches()) {
            throw new IOException("Invalid infoHash in debrid URI");
        }
        String infoHash = hash.toLowerCase(Locale.US);

        int season = parsePositiveInt(uri.getQueryParameter("s"));
        int episode = parsePositiveInt(uri.getQueryParameter("e"));

        if ("rd".equals(service)) {
            return resolveRd(ctx, infoHash, season, episode);
        }
        if ("tb".equals(service)) {
            return resolveTb(ctx, infoHash, season, episode);
        }
        throw new IOException("Unsupported debrid service: " + service);
    }

    private static JSONObject findExistingRdTorrent(String key, String hash) throws IOException {
        try {
            String body = policy(false, key).library(() -> {
                HttpResponse res = request("GET", RD_BASE + "/torrents?limit=50", key, null, null,
                        RESOLVE_CONNECT_TIMEOUT_MS, RESOLVE_READ_TIMEOUT_MS);
                if (res.code == 204) return "[]";
                if (res.code != 200 || !res.body.trim().startsWith("[")) throw new IOException("Real-Debrid library unavailable");
                return res.body;
            });
            JSONArray arr = new JSONArray(body);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                if (!hash.equalsIgnoreCase(optStr(obj, "hash"))) continue;
                if ("downloaded".equals(optStr(obj, "status"))) {
                    JSONArray links = obj.optJSONArray("links");
                    if (links != null && links.length() > 0 && !links.isNull(0)) {
                        return obj;
                    }
                }
            }
        } catch (JSONException malformed) { throw new IOException("Invalid Real-Debrid library", malformed); }
        return null;
    }

    private static String resolveRd(Context ctx, String hash, int season, int episode) throws IOException {
        String key = rdKey(ctx);
        if (key.isEmpty()) {
            throw new IOException("Real-Debrid API key not configured");
        }

        // Reuse an already-downloaded Real-Debrid torrent with the same hash (both movies and episodes)
        // (a shortcut only: when the list cannot be read, the link goes on without it)
        JSONObject existing = null;
        try {
            existing = findExistingRdTorrent(key, hash);
        } catch (ProviderTraffic.Blocked e) {
            throw e;
        } catch (IOException e) {
            VodTrace.log("DEBRID", "Real-Debrid list not read, going on without it: " + VodTrace.sanitize(e.getMessage()));
        }
        if (existing != null) {
            try {
                String reuseLink = "";
                if (season <= 0 && episode <= 0) {
                    JSONArray links = existing.optJSONArray("links");
                    if (links != null && links.length() > 0 && !links.isNull(0)) {
                        reuseLink = links.optString(0, "").trim();
                    }
                } else {
                    String existId = optStr(existing, "id");
                    if (!existId.isEmpty()) {
                        JSONObject info = rdGetJson(RD_BASE + "/torrents/info/" + urlEncode(existId), key);
                        JSONArray rawFiles = info.optJSONArray("files");
                        JSONArray links = info.optJSONArray("links");
                        if (rawFiles != null && links != null && links.length() > 0) {
                            List<FileItem> selected = new ArrayList<>();
                            for (int i = 0; i < rawFiles.length(); i++) {
                                JSONObject f = rawFiles.optJSONObject(i);
                                if (f != null && f.optInt("selected", 0) == 1) {
                                    int fid = f.optInt("id", -1);
                                    String fname = optStr(f, "path");
                                    if (fname.isEmpty()) fname = optStr(f, "name");
                                    if (fid >= 0) selected.add(new FileItem(fid, fname, f.optLong("bytes", 0L)));
                                }
                            }
                            FileItem hit = pickVideoFile(selected, season, episode, true);
                            if (hit != null) {
                                int linkIdx = selected.indexOf(hit);
                                if (linkIdx >= 0 && linkIdx < links.length() && !links.isNull(linkIdx)) {
                                    reuseLink = links.optString(linkIdx, "").trim();
                                } else if (links.length() == 1 && !links.isNull(0)) {
                                    reuseLink = links.optString(0, "").trim();
                                }
                            }
                        }
                    }
                }
                if (!reuseLink.isEmpty()) {
                    JSONObject unrestricted = rdPostForm(RD_BASE + "/unrestrict/link", key, "link=" + urlEncode(reuseLink));
                    String downloadUrl = optStr(unrestricted, "download");
                    if (!downloadUrl.isEmpty()) return downloadUrl;
                    throw new IOException("Real-Debrid returned an invalid download URL");
                }
            } catch (IOException e) {
                policy(false, key).invalidateLibrary();
                throw e;
            }
        }

        String magnet = "magnet:?xt=urn:btih:" + hash;
        JSONObject added = rdPostForm(
                RD_BASE + "/torrents/addMagnet",
                key,
                "magnet=" + urlEncode(magnet)
        );
        String torrentId = optStr(added, "id");
        if (torrentId.isEmpty()) {
            throw new IOException("Real-Debrid did not return a torrent ID");
        }

        boolean keep = false;
        try {
            JSONObject info = null;
            List<FileItem> files = Collections.emptyList();
            for (int attempt = 0; attempt < RD_META_ATTEMPTS; attempt++) {
                if (attempt > 0) {
                    sleepSilently(RD_META_INTERVAL_MS, "Interrupted while loading Real-Debrid torrent info");
                }
                info = rdGetJson(RD_BASE + "/torrents/info/" + urlEncode(torrentId), key);
                files = parseRdFiles(info.optJSONArray("files"));
                if (!files.isEmpty()) break;
                String status = optStr(info, "status");
                if (!"magnet_conversion".equals(status)) break;
            }

            FileItem chosen = pickVideoFile(files, season, episode);
            if (chosen == null) {
                throw new IOException("No playable video file found in Real-Debrid torrent");
            }

            rdPostForm(
                    RD_BASE + "/torrents/selectFiles/" + urlEncode(torrentId),
                    key,
                    "files=" + chosen.id
            );

            String link = null;
            String lastStatus = "";
            for (int attempt = 0; attempt < RD_POLL_ATTEMPTS; attempt++) {
                if (attempt > 0) {
                    sleepSilently(RD_POLL_INTERVAL_MS, "Interrupted while waiting for Real-Debrid");
                }
                JSONObject polled = rdGetJson(RD_BASE + "/torrents/info/" + urlEncode(torrentId), key);
                lastStatus = optStr(polled, "status");
                if ("magnet_error".equals(lastStatus) || "error".equals(lastStatus)
                        || "virus".equals(lastStatus) || "dead".equals(lastStatus)) {
                    throw new IOException("Real-Debrid torrent failed (" + lastStatus + ")");
                }
                JSONArray links = polled.optJSONArray("links");
                if (links != null && links.length() > 0 && !links.isNull(0)) {
                    String first = links.optString(0, "").trim();
                    if (!first.isEmpty()) {
                        link = first;
                        break;
                    }
                }
                if ("downloading".equals(lastStatus) || "queued".equals(lastStatus)
                        || "compressing".equals(lastStatus) || "uploading".equals(lastStatus)) {
                    break;
                }
            }

            if (link == null) {
                if ("downloading".equals(lastStatus) || "queued".equals(lastStatus)
                        || "compressing".equals(lastStatus) || "uploading".equals(lastStatus)
                        || "magnet_conversion".equals(lastStatus)
                        || "waiting_files_selection".equals(lastStatus)) {
                    throw new IOException("Not cached on Real-Debrid yet");
                }
                throw new IOException("Real-Debrid returned no playable links"
                        + (lastStatus.isEmpty() ? "" : " (" + lastStatus + ")"));
            }

            JSONObject unrestricted = rdPostForm(
                    RD_BASE + "/unrestrict/link",
                    key,
                    "link=" + urlEncode(link)
            );
            String downloadUrl = optStr(unrestricted, "download");
            if (downloadUrl.isEmpty()) {
                throw new IOException("Real-Debrid unrestrict returned no download URL");
            }
            keep = true;
            return downloadUrl;
        } finally {
            if (!keep) {
                deleteRdTorrentQuietly(key, torrentId);
            }
        }
    }

    private static void deleteRdTorrentQuietly(final String key, final String torrentId) {
        Thread t = new Thread(() -> {
            try {
                request("DELETE", RD_BASE + "/torrents/delete/" + urlEncode(torrentId), key, null, null, 4000, 4000);
            } catch (Throwable ignored) {}
        }, "aura-rd-clean");
        t.setDaemon(true);
        t.start();
    }

    private static JSONObject findExistingTbTorrent(String key, String hash) throws IOException {
        try {
            String body = policy(true, key).library(() ->
                    tbGetJson(TB_BASE + "/torrents/mylist?bypass_cache=false", key).toString());
            JSONObject root = new JSONObject(body);
            Object data = root.opt("data");
            if (!(data instanceof JSONArray)) throw new IOException("Invalid TorBox library");
            JSONArray arr = (JSONArray) data;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                if (!hash.equalsIgnoreCase(optStr(obj, "hash"))) continue;
                JSONArray files = obj.optJSONArray("files");
                if (files != null && files.length() > 0) return obj;
            }
        } catch (JSONException malformed) { throw new IOException("Invalid TorBox library", malformed); }
        return null;
    }

    private static String resolveTb(Context ctx, String hash, int season, int episode) throws IOException {
        String key = tbKey(ctx);
        if (key.isEmpty()) {
            throw new IOException("TorBox API key not configured");
        }

        String played = playedLink(ctx, key, hash, season, episode);
        if (!played.isEmpty()) return played;

        // Reuse an existing TorBox torrent with the same hash so replays/failovers never consume extra active slots.
        // The library is only a shortcut: when it cannot be read, the link goes on without it.
        JSONObject existing = null;
        try {
            existing = findExistingTbTorrent(key, hash);
        } catch (ProviderTraffic.Blocked e) {
            throw e;
        } catch (IOException e) {
            VodTrace.log("DEBRID", "TorBox library not read, going on without it: " + VodTrace.sanitize(e.getMessage()));
        }
        if (existing != null) {
            long existingId = existing.optLong("id", -1L);
            FileItem chosen = pickVideoFile(parseTbFiles(existing.optJSONArray("files")), season, episode);
            if (existingId >= 0L && chosen != null) {
                try {
                    String downloadUrl = requestTbLink(key, existingId, chosen.id);
                    rememberPlayed(ctx, hash, season, episode, existingId, chosen.id);
                    return downloadUrl;
                } catch (IOException e) {
                    policy(true, key).invalidateLibrary();
                    throw e;
                }
            }
        }

        String magnet = "magnet:?xt=urn:btih:" + hash;
        Map<String, String> fields = new LinkedHashMap<>();
        fields.put("magnet", magnet);
        fields.put("allow_zip", "false");
        fields.put("add_only_if_cached", "true");
        fields.put("details", "true");

        JSONObject created = tbPostMultipart(TB_BASE + "/torrents/createtorrent", key, fields);
        JSONObject createdData = created.optJSONObject("data");
        long torrentId = -1L;
        if (createdData != null) {
            torrentId = createdData.optLong("torrent_id", -1L);
            if (torrentId < 0L) {
                torrentId = createdData.optLong("id", -1L);
            }
        }
        if (torrentId < 0L) {
            throw new IOException("TorBox did not return a torrent ID");
        }

        boolean keep = false;
        try {
            JSONObject torrentObj = createdData == null ? null : createdData.optJSONObject("details");
            if (torrentObj == null || torrentObj.optLong("id", -1L) != torrentId ||
                    torrentObj.optJSONArray("files") == null || torrentObj.optJSONArray("files").length() == 0) {
                torrentObj = extractTorBoxTorrent(tbGetJson(
                        TB_BASE + "/torrents/mylist?id=" + torrentId + "&bypass_cache=true", key));
            }
            if (torrentObj == null) {
                throw new IOException("TorBox torrent details unavailable");
            }

            List<FileItem> files = parseTbFiles(torrentObj.optJSONArray("files"));
            FileItem chosen = pickVideoFile(files, season, episode);
            if (chosen == null) {
                String state = optStr(torrentObj, "download_state");
                if ("downloading".equalsIgnoreCase(state) || "metaDL".equalsIgnoreCase(state)) {
                    throw new IOException("Not cached on TorBox yet");
                }
                throw new IOException("No playable video file found in TorBox torrent");
            }

            String downloadUrl = requestTbLink(key, torrentId, chosen.id);
            keep = true;
            rememberPlayed(ctx, hash, season, episode, torrentId, chosen.id);
            return downloadUrl;
        } finally {
            if (!keep) {
                deleteTbTorrentQuietly(key, torrentId);
            }
        }
    }

    private static void deleteTbTorrentQuietly(final String key, final long torrentId) {
        Thread t = new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("torrent_id", torrentId);
                body.put("operation", "delete");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                request("POST", TB_BASE + "/torrents/controltorrent", key, "application/json; charset=UTF-8", bytes, 4000, 4000);
            } catch (Throwable ignored) {}
        }, "aura-tb-clean");
        t.setDaemon(true);
        t.start();
    }

    /* ---------- file selection ---------- */

    static FileItem pickVideoFile(List<FileItem> files, int season, int episode) {
        return pickVideoFile(files, season, episode, false);
    }

    static FileItem pickVideoFile(List<FileItem> files, int season, int episode, boolean strictEpisode) {
        if (files == null || files.isEmpty()) return null;

        List<FileItem> candidates = new ArrayList<>();
        for (FileItem item : files) {
            if (item == null || item.name.isEmpty()) continue;
            String lower = item.name.trim().toLowerCase(Locale.US);
            if (lower.contains("sample")) continue;
            if (isVideoFilename(lower)) {
                candidates.add(item);
            }
        }
        if (candidates.isEmpty()) return null;

        if (season > 0 && episode > 0) {
            Pattern sxe = Pattern.compile(
                    "(?i)(?:^|[^a-z0-9])s0*" + season + "[ ._-]*e0*" + episode + "(?:[^0-9]|$)"
            );
            Pattern xPattern = Pattern.compile(
                    "(?i)(?:^|[^0-9])0*" + season + "x0*" + episode + "(?:[^0-9]|$)"
            );
            Pattern ePattern = Pattern.compile(
                    "(?i)(?:^|[^a-z0-9])e(?:p)?0*" + episode + "(?:[^0-9]|$)"
            );

            FileItem bestStrict = null;
            FileItem bestEpisodeOnly = null;
            for (FileItem item : candidates) {
                if (sxe.matcher(item.name).find() || xPattern.matcher(item.name).find()) {
                    if (bestStrict == null || item.size > bestStrict.size) {
                        bestStrict = item;
                    }
                } else if (ePattern.matcher(item.name).find() && !hasDifferentSeason(item.name, season)) {
                    if (bestEpisodeOnly == null || item.size > bestEpisodeOnly.size) {
                        bestEpisodeOnly = item;
                    }
                }
            }
            if (bestStrict != null) return bestStrict;
            if (bestEpisodeOnly != null) return bestEpisodeOnly;
            if (strictEpisode || candidates.size() > 1) return null;
        }

        FileItem largest = null;
        for (FileItem item : candidates) {
            if (largest == null || item.size > largest.size) {
                largest = item;
            }
        }
        return largest;
    }

    private static boolean isVideoFilename(String lowerName) {
        for (String ext : VIDEO_EXTS) {
            if (lowerName.endsWith(ext)) return true;
        }
        return false;
    }

    private static boolean hasDifferentSeason(String name, int targetSeason) {
        Matcher m = SEASON_TAG_PATTERN.matcher(name);
        while (m.find()) {
            try {
                int found = Integer.parseInt(m.group(1));
                if (found != targetSeason) return true;
            } catch (NumberFormatException ignored) {
            }
        }
        return false;
    }

    private static List<FileItem> parseRdFiles(JSONArray arr) {
        if (arr == null || arr.length() == 0) return Collections.emptyList();
        List<FileItem> out = new ArrayList<>(arr.length());
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            int id = obj.optInt("id", -1);
            if (id < 0) continue;
            String name = optStr(obj, "path");
            if (name.isEmpty()) {
                name = optStr(obj, "name");
            }
            long size = obj.optLong("bytes", obj.optLong("size", 0L));
            out.add(new FileItem(id, name, size));
        }
        return out;
    }

    private static List<FileItem> parseTbFiles(JSONArray arr) {
        if (arr == null || arr.length() == 0) return Collections.emptyList();
        List<FileItem> out = new ArrayList<>(arr.length());
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) continue;
            int id = obj.optInt("id", -1);
            if (id < 0) continue;
            String name = optStr(obj, "name");
            if (name.isEmpty()) {
                name = optStr(obj, "short_name");
            }
            long size = obj.optLong("size", 0L);
            out.add(new FileItem(id, name, size));
        }
        return out;
    }

    private static JSONObject extractTorBoxTorrent(JSONObject root) {
        Object data = root.opt("data");
        if (data instanceof JSONObject) {
            return (JSONObject) data;
        }
        if (data instanceof JSONArray) {
            JSONArray arr = (JSONArray) data;
            if (arr.length() > 0) {
                return arr.optJSONObject(0);
            }
        }
        return null;
    }

    /* ---------- HTTP & JSON helpers ---------- */

    private static JSONObject rdGetJson(String url, String key) throws IOException {
        HttpResponse res = request(
                "GET",
                url,
                key,
                null,
                null,
                RESOLVE_CONNECT_TIMEOUT_MS,
                RESOLVE_READ_TIMEOUT_MS
        );
        return parseRdResponse(res);
    }

    private static JSONObject rdPostForm(String url, String key, String formBody) throws IOException {
        byte[] bodyBytes = formBody.getBytes(StandardCharsets.UTF_8);
        HttpResponse res = request(
                "POST",
                url,
                key,
                "application/x-www-form-urlencoded; charset=UTF-8",
                bodyBytes,
                RESOLVE_CONNECT_TIMEOUT_MS,
                RESOLVE_READ_TIMEOUT_MS
        );
        return parseRdResponse(res);
    }

    private static JSONObject parseRdResponse(HttpResponse res) throws IOException {
        if (res.code < 200 || res.code >= 300) {
            String apiErr = extractJsonField(res.body, "error");
            if (apiErr.isEmpty()) {
                throw new IOException("Real-Debrid HTTP " + res.code);
            }
            throw new IOException("Real-Debrid error (" + res.code + "): " + apiErr);
        }
        if (res.body.isEmpty()) {
            return new JSONObject();
        }
        try {
            return new JSONObject(res.body);
        } catch (JSONException e) {
            throw new IOException("Invalid JSON from Real-Debrid", e);
        }
    }

    private static JSONObject tbGetJson(String url, String key) throws IOException {
        HttpResponse res = request(
                "GET",
                url,
                key,
                null,
                null,
                RESOLVE_CONNECT_TIMEOUT_MS,
                RESOLVE_READ_TIMEOUT_MS
        );
        return parseTbResponse(res);
    }

    private static JSONObject tbPostMultipart(String url, String key, Map<String, String> fields) throws IOException {
        String boundary = "----AuraDebrid" + System.currentTimeMillis();
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        for (Map.Entry<String, String> entry : fields.entrySet()) {
            String part = "--" + boundary + "\r\n"
                    + "Content-Disposition: form-data; name=\"" + entry.getKey() + "\"\r\n\r\n"
                    + entry.getValue() + "\r\n";
            baos.write(part.getBytes(StandardCharsets.UTF_8));
        }
        baos.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));

        HttpResponse res = request(
                "POST",
                url,
                key,
                "multipart/form-data; boundary=" + boundary,
                baos.toByteArray(),
                RESOLVE_CONNECT_TIMEOUT_MS,
                RESOLVE_READ_TIMEOUT_MS
        );
        return parseTbResponse(res);
    }

    private static JSONObject parseTbResponse(HttpResponse res) throws IOException {
        JSONObject obj = null;
        if (!res.body.isEmpty()) {
            try {
                obj = new JSONObject(res.body);
            } catch (JSONException e) {
                if (res.code >= 200 && res.code < 300) {
                    throw new IOException("Invalid JSON from TorBox", e);
                }
            }
        }
        if (res.code < 200 || res.code >= 300) {
            String detail = extractTbError(obj);
            if (detail.isEmpty()) {
                throw new IOException("TorBox HTTP " + res.code);
            }
            throw new IOException("TorBox error (" + res.code + "): " + detail);
        }
        if (obj == null) {
            throw new IOException("Empty response from TorBox");
        }
        if (!obj.optBoolean("success", true)) {
            String detail = extractTbError(obj);
            throw new IOException(detail.isEmpty() ? "TorBox request failed" : detail);
        }
        return obj;
    }

    private static String extractTbError(JSONObject obj) {
        if (obj == null) return "";
        String detail = optStr(obj, "detail");
        if (!detail.isEmpty()) return detail;
        return optStr(obj, "error");
    }

    private static String extractJsonField(String body, String field) {
        if (body == null || body.isEmpty()) return "";
        try {
            return optStr(new JSONObject(body), field);
        } catch (JSONException e) {
            return "";
        }
    }

    private static String optStr(JSONObject obj, String key) {
        if (obj == null || key == null || obj.isNull(key)) return "";
        String val = obj.optString(key, "");
        return val == null ? "" : val.trim();
    }

    private static HttpResponse request(
            String method,
            String urlStr,
            String bearerToken,
            String contentType,
            byte[] body,
            int connectTimeoutMs,
            int readTimeoutMs
    ) throws IOException {
        boolean tb = urlStr.startsWith(TB_BASE + "/");
        ProviderTraffic guard = policy(tb, bearerToken);
        guard.start();
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "application/json");
            if (bearerToken != null && !bearerToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
            }
            if (body != null) {
                conn.setDoOutput(true);
                if (contentType != null) {
                    conn.setRequestProperty("Content-Type", contentType);
                }
                conn.setFixedLengthStreamingMode(body.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body);
                }
            }
            int code = conn.getResponseCode();
            if (code == 401 || code == 429 || code == 503) guard.response(code, conn.getHeaderField("Retry-After"), false);
            if (code >= 200 && code < 300 && !"GET".equals(method) && urlStr.contains("/torrents/")) {
                guard.invalidateLibrary();
            }
            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String respBody = stream == null ? "" : readStream(stream);
            if (tb && code == 403 && respBody.toLowerCase(Locale.US).contains("api feature not available on your plan")) {
                guard.response(code, conn.getHeaderField("Retry-After"), true);
            }
            return new HttpResponse(code, respBody);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String readStream(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        try (InputStream stream = in) {
            while ((n = stream.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String urlEncode(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            throw new IllegalStateException("UTF-8 encoding unsupported", e);
        }
    }

    private static int parsePositiveInt(String raw) {
        if (raw == null) return 0;
        try {
            int v = Integer.parseInt(raw.trim());
            return Math.max(v, 0);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static void sleepSilently(long ms, String interruptedMessage) throws IOException {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException(interruptedMessage, e);
        }
    }
}
