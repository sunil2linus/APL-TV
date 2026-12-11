package com.knikt.apltv;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import dev.jdtech.mpv.MPVLib;

/* VOD player backed by libmpv (dev.jdtech.mpv.MPVLib) with full software/hardware codec support,
   RAM-aware demuxer cache, AudioRouter passthrough/headphone routing, and API 30+ refresh-rate
   matching. Exposes the same AVPlay-compatible interface as Player.java. */
final class MpvPlayer {
    private static final String TAG = "MpvPlayer";
    private static final String UA = "APL TV (Android)";

    private final Activity act;
    private final FrameLayout root;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final HandlerThread mpvThread;
    private final Handler mpv;

    private volatile boolean available;
    private volatile boolean initFailed = false;
    private boolean initialized = false;

    private SurfaceView surfaceView;
    private volatile Surface currentSurface;
    private int surfaceW = 0, surfaceH = 0;
    private volatile WebView web;
    private Object audioListenerHandle;

    private volatile String url = null;
    private String userAgent = UA;
    private String lastMethod = "PLAYER_DISPLAY_MODE_LETTER_BOX";
    private double[] lastRect = {0, 0, 1920, 1080};

    private boolean prepared = false;
    private boolean wantPlay = false;
    private boolean isPaused = true;
    private boolean suspended = false;
    private boolean wasPlaying = false;
    private boolean eofReached = false;
    private boolean stoppedByUser = false;
    private boolean inFile = false;
    private int pendingStarts = 0;

    private volatile boolean subtitlesEnabled = false;
    private String lastSubText = "";
    private double audioDelaySec = 0.0;
    private double lastFrameRate = 0.0;

    private volatile double durationMs = 0.0, positionMs = 0.0;
    private volatile String tracksJson = "[]", currentJson = "[]", statsJson = "{}", videoJson = "{}";
    private volatile long statsWanted = 0;
    private volatile int videoOverride = -1;
    private String lastSummary = "";

    private final List<Integer> audioIds = new ArrayList<>();
    private final List<Integer> textIds = new ArrayList<>();
    private final List<Integer> videoIds = new ArrayList<>();

    MpvPlayer(Activity act, FrameLayout root) {
        this.act = act;
        this.root = root;
        boolean ok;
        try {
            Class.forName("dev.jdtech.mpv.MPVLib");
            ok = true;
        } catch (Throwable t) {
            ok = false;
        }
        this.available = ok;
        if (ok) {
            mpvThread = new HandlerThread("aura-mpv");
            mpvThread.start();
            mpv = new Handler(mpvThread.getLooper());
        } else {
            mpvThread = null;
            mpv = null;
        }
    }

    boolean isAvailable() {
        return available && !initFailed;
    }

    private void postMpv(Runnable r) {
        if (mpv != null && mpvThread != null && mpvThread.isAlive()) {
            mpv.post(r);
        }
    }

    void attach(WebView web) {
        this.web = web;
        surfaceView = new SurfaceView(act);
        surfaceView.setFocusable(false);
        surfaceView.setVisibility(View.GONE);
        surfaceView.getHolder().addCallback(new SurfaceHolder.Callback() {
            @Override
            public void surfaceCreated(SurfaceHolder holder) {
                final Surface s = holder.getSurface();
                currentSurface = s;
                postMpv(() -> {
                    if (!initialized || s == null || !s.isValid()) return;
                    MPVLib.attachSurface(s);
                    MPVLib.setPropertyString("vo", "gpu");
                    if (surfaceW > 0 && surfaceH > 0) {
                        MPVLib.setPropertyString("android-surface-size", surfaceW + "x" + surfaceH);
                    }
                });
            }

            @Override
            public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
                surfaceW = width;
                surfaceH = height;
                postMpv(() -> {
                    if (initialized && width > 0 && height > 0) {
                        MPVLib.setPropertyString("android-surface-size", width + "x" + height);
                    }
                });
            }

            @Override
            public void surfaceDestroyed(SurfaceHolder holder) {
                currentSurface = null;
                surfaceW = 0;
                surfaceH = 0;
                postMpv(() -> {
                    if (!initialized) return;
                    MPVLib.setPropertyString("vo", "null");
                    MPVLib.detachSurface();
                });
            }
        });
        root.addView(surfaceView, 0, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    void page(WebView web) {
        this.web = web;
    }

    private void ensure() {
        if (initialized || initFailed || !available) return;
        try {
            MPVLib.create(act.getApplicationContext());

            ActivityManager am = (ActivityManager) act.getSystemService(Context.ACTIVITY_SERVICE);
            int memClass = am != null ? am.getMemoryClass() : 128;
            if (memClass >= 256) {
                MPVLib.setOptionString("demuxer-max-bytes", "150MiB");
                MPVLib.setOptionString("demuxer-max-back-bytes", "50MiB");
            } else if (memClass >= 128) {
                MPVLib.setOptionString("demuxer-max-bytes", "48MiB");
                MPVLib.setOptionString("demuxer-max-back-bytes", "16MiB");
            } else {
                MPVLib.setOptionString("demuxer-max-bytes", "24MiB");
                MPVLib.setOptionString("demuxer-max-back-bytes", "8MiB");
            }

            MPVLib.setOptionString("vo", "gpu");
            MPVLib.setOptionString("gpu-context", "android");
            MPVLib.setOptionString("hwdec", "mediacodec,mediacodec-copy");
            MPVLib.setOptionString("hwdec-codecs", "all");
            MPVLib.setOptionString("vd-lavc-fast", "yes");
            MPVLib.setOptionString("keep-open", "no");
            MPVLib.setOptionString("ytdl", "no");
            MPVLib.setOptionString("sub-auto", "no");
            MPVLib.setOptionString("sub-visibility", "no");

            applyAudioProfile();

            MPVLib.init();
            initialized = true;

            MPVLib.addObserver(observer);
            MPVLib.observeProperty("time-pos", MPVLib.mpvFormat.MPV_FORMAT_INT64);
            MPVLib.observeProperty("duration", MPVLib.mpvFormat.MPV_FORMAT_INT64);
            MPVLib.observeProperty("pause", MPVLib.mpvFormat.MPV_FORMAT_FLAG);
            MPVLib.observeProperty("paused-for-cache", MPVLib.mpvFormat.MPV_FORMAT_FLAG);
            MPVLib.observeProperty("eof-reached", MPVLib.mpvFormat.MPV_FORMAT_FLAG);
            MPVLib.observeProperty("sub-text", MPVLib.mpvFormat.MPV_FORMAT_STRING);
            MPVLib.observeProperty("video-params/fps", MPVLib.mpvFormat.MPV_FORMAT_STRING);
            MPVLib.observeProperty("track-list/count", MPVLib.mpvFormat.MPV_FORMAT_INT64);

            Surface s = currentSurface;
            if (s != null && s.isValid()) {
                MPVLib.attachSurface(s);
                MPVLib.setPropertyString("vo", "gpu");
                if (surfaceW > 0 && surfaceH > 0) {
                    MPVLib.setPropertyString("android-surface-size", surfaceW + "x" + surfaceH);
                }
            }

            audioListenerHandle = AudioRouter.registerListener(act, () -> postMpv(this::applyAudioProfile));
            if (mpv != null) mpv.postDelayed(ticker, 500);
        } catch (Throwable t) {
            Log.e(TAG, "libmpv init failed", t);
            initFailed = true;
            initialized = false;
        }
    }

    private void applyAudioProfile() {
        try {
            AudioRouter.Profile p = AudioRouter.detect(act);
            String channels = p.isHeadphones ? "stereo" : "auto-safe";
            String spdif = p.isHeadphones ? "" : p.mpvAudioSpdif;
            if (!initialized) {
                MPVLib.setOptionString("ao", "audiotrack,opensles");
                MPVLib.setOptionString("audio-channels", channels);
                MPVLib.setOptionString("audio-spdif", spdif);
            } else {
                MPVLib.setPropertyString("audio-channels", channels);
                MPVLib.setPropertyString("audio-spdif", spdif);
            }
        } catch (Throwable t) {
            Log.w(TAG, "applyAudioProfile failed", t);
        }
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!initialized) return;
            if (prepared && wantPlay && !isPaused) {
                Double pos = MPVLib.getPropertyDouble("time-pos");
                if (pos != null && !Double.isNaN(pos) && !Double.isInfinite(pos) && pos >= 0) {
                    positionMs = pos * 1000.0;
                    event("time", String.valueOf((long) positionMs));
                }
            }
            if (inFile && System.currentTimeMillis() - statsWanted < 4000) {
                readStats();
            }
            if (mpv != null) mpv.postDelayed(this, 500);
        }
    };

    private final MPVLib.EventObserver observer = new MPVLib.EventObserver() {
        @Override
        public void eventProperty(String property) {
        }

        @Override
        public void eventProperty(String property, long value) {
            postMpv(() -> handleLongProperty(property, value));
        }

        @Override
        public void eventProperty(String property, boolean value) {
            postMpv(() -> handleBooleanProperty(property, value));
        }

        @Override
        public void eventProperty(String property, String value) {
            postMpv(() -> handleStringProperty(property, value));
        }

        public void eventProperty(String property, double value) {
            postMpv(() -> handleDoubleProperty(property, value));
        }

        @Override
        public void event(int eventId) {
            postMpv(() -> handleEvent(eventId));
        }
    };

    private void handleLongProperty(String property, long value) {
        if (!initialized) return;
        switch (property) {
            case "time-pos":
                Double pos = MPVLib.getPropertyDouble("time-pos");
                positionMs = (pos != null && !Double.isNaN(pos) && pos >= 0) ? pos * 1000.0 : value * 1000.0;
                if (prepared && wantPlay && !isPaused) {
                    event("time", String.valueOf((long) positionMs));
                }
                break;
            case "duration":
                Double dur = MPVLib.getPropertyDouble("duration");
                durationMs = (dur != null && !Double.isNaN(dur) && !Double.isInfinite(dur) && dur > 0)
                        ? dur * 1000.0 : Math.max(0, value * 1000.0);
                break;
            case "track-list/count":
                if (inFile && value > 0) readTracks();
                break;
        }
    }

    private void handleDoubleProperty(String property, double value) {
        if (!initialized || Double.isNaN(value) || Double.isInfinite(value)) return;
        switch (property) {
            case "time-pos":
                if (value >= 0) positionMs = value * 1000.0;
                break;
            case "duration":
                if (value > 0) durationMs = value * 1000.0;
                break;
            case "video-params/fps":
                applyRefreshRate(value);
                break;
        }
    }

    private void handleBooleanProperty(String property, boolean value) {
        if (!initialized) return;
        switch (property) {
            case "pause":
                isPaused = value;
                break;
            case "paused-for-cache":
                event("buffering", value ? "true" : "false");
                break;
            case "eof-reached":
                if (value) eofReached = true;
                break;
        }
    }

    private void handleStringProperty(String property, String value) {
        if (!initialized) return;
        if ("sub-text".equals(property)) {
            lastSubText = value != null ? value : "";
            if (subtitlesEnabled) {
                event("subtitle", JSONObject.quote(lastSubText));
            }
        } else if ("video-params/fps".equals(property) && value != null && !value.isEmpty()) {
            try {
                applyRefreshRate(Double.parseDouble(value));
            } catch (NumberFormatException ignored) {}
        }
    }

    private void handleEvent(int eventId) {
        if (!initialized) return;
        if (eventId == MPVLib.mpvEventId.MPV_EVENT_START_FILE) {
            if (pendingStarts > 0) pendingStarts--;
            inFile = true;
            eofReached = false;
        } else if (eventId == MPVLib.mpvEventId.MPV_EVENT_FILE_LOADED) {
            Double dur = MPVLib.getPropertyDouble("duration");
            durationMs = (dur != null && !Double.isNaN(dur) && !Double.isInfinite(dur) && dur > 0) ? dur * 1000.0 : 0.0;
            readTracks();
            readStats();
            MPVLib.setPropertyBoolean("pause", !wantPlay);
            if (!prepared) {
                prepared = true;
                event("prepared", null);
            }
            event("buffering", "false");
        } else if (eventId == MPVLib.mpvEventId.MPV_EVENT_END_FILE) {
            if (pendingStarts > 0) {
                // Replacement loadfile already queued; ignore END_FILE from the previous stream.
                return;
            }
            boolean userStop = stoppedByUser;
            boolean eof = eofReached || (prepared && durationMs > 0 && positionMs >= durationMs - 3000.0);
            inFile = false;
            if (userStop) return;
            if (eof) {
                event("ended", null);
            } else {
                event("error", JSONObject.quote(prepared ? "playback_ended" : "load_failed"));
            }
        }
    }

    private void applyRefreshRate(double fps) {
        if (Build.VERSION.SDK_INT < 30) return;
        if (fps <= 10.0 || fps >= 125.0) return;
        if (Math.abs(fps - lastFrameRate) <= 0.01) return;
        lastFrameRate = fps;
        final float targetFps = (float) fps;
        ui.post(() -> {
            Surface s = surfaceView != null ? surfaceView.getHolder().getSurface() : null;
            if (s != null && s.isValid()) Api30.setFrameRate(s, targetFps);
        });
    }

    private void resetRefreshRateUi() {
        lastFrameRate = 0.0;
        if (Build.VERSION.SDK_INT < 30) return;
        Surface s = surfaceView != null ? surfaceView.getHolder().getSurface() : null;
        if (s != null && s.isValid()) Api30.setFrameRate(s, 0f);
    }

    private void event(String name, String arg) {
        if (web == null) return;
        final String js = "window.__aplEvent&&__aplEvent('" + name + "'" + (arg != null ? "," + arg : "") + ")";
        ui.post(() -> {
            WebView w = web;
            if (w != null) w.evaluateJavascript(js, null);
        });
    }

    /* ---------- AVPlay-compatible API ---------- */

    void open(String u) {
        url = u;
        prepared = false;
        wantPlay = false;
        durationMs = 0.0;
        positionMs = 0.0;
        lastSummary = "";
        lastSubText = "";
        lastFrameRate = 0.0;
        videoOverride = -1;
        tracksJson = "[]";
        currentJson = "[]";
        videoJson = "{}";
        statsJson = "{}";
        ui.post(() -> {
            if (surfaceView != null) surfaceView.setVisibility(View.VISIBLE);
        });
        postMpv(() -> {
            ensure();
            if (!initialized) return;
            audioIds.clear();
            textIds.clear();
            videoIds.clear();
            eofReached = false;
            stoppedByUser = true;
            MPVLib.command(new String[]{"stop"});
        });
    }

    void prepare() {
        final String targetUrl = url;
        if (targetUrl == null) return;
        postMpv(() -> {
            ensure();
            if (!initialized) {
                event("error", JSONObject.quote("mpv_init_failed"));
                return;
            }
            applyAudioProfile();
            MPVLib.setPropertyString("user-agent", userAgent != null && !userAgent.isEmpty() ? userAgent : UA);
            MPVLib.setPropertyDouble("panscan", lastMethod != null && lastMethod.contains("FULL_SCREEN") ? 1.0 : 0.0);
            if (audioDelaySec != 0.0) {
                MPVLib.setPropertyDouble("audio-delay", audioDelaySec);
            }
            MPVLib.setPropertyString("vid", "auto");
            MPVLib.setPropertyBoolean("pause", true);
            stoppedByUser = false;
            eofReached = false;
            pendingStarts++;
            MPVLib.command(new String[]{"loadfile", targetUrl, "replace"});
        });
    }

    void play() {
        wantPlay = true;
        postMpv(() -> {
            if (initialized) MPVLib.setPropertyBoolean("pause", false);
        });
    }

    void pause() {
        wantPlay = false;
        postMpv(() -> {
            if (initialized) MPVLib.setPropertyBoolean("pause", true);
        });
    }

    void stop() {
        wantPlay = false;
        postMpv(() -> {
            if (!initialized) return;
            stoppedByUser = true;
            MPVLib.command(new String[]{"stop"});
        });
    }

    void close() {
        wantPlay = false;
        url = null;
        prepared = false;
        durationMs = 0.0;
        positionMs = 0.0;
        tracksJson = "[]";
        currentJson = "[]";
        videoJson = "{}";
        statsJson = "{}";
        lastSubText = "";
        ui.post(() -> {
            resetRefreshRateUi();
            if (surfaceView != null) surfaceView.setVisibility(View.GONE);
        });
        postMpv(() -> {
            audioIds.clear();
            textIds.clear();
            videoIds.clear();
            if (!initialized) return;
            stoppedByUser = true;
            MPVLib.command(new String[]{"stop"});
        });
    }

    void seek(long ms, int id) {
        final long clampedMs = Math.max(0L, ms);
        positionMs = clampedMs;
        postMpv(() -> {
            if (!initialized) return;
            eofReached = false;
            MPVLib.command(new String[]{"seek", String.format(Locale.US, "%.3f", clampedMs / 1000.0), "absolute"});
            event("seeked", String.valueOf(id));
        });
    }

    double duration() {
        return durationMs;
    }

    double position() {
        return positionMs;
    }

    void rect(double x, double y, double w, double h) {
        lastRect = new double[]{x, y, w, h};
        ui.post(this::placeView);
    }

    private void placeView() {
        if (surfaceView == null || web == null) return;
        float k = web.getWidth() > 0 ? web.getWidth() / 1920f : act.getResources().getDisplayMetrics().widthPixels / 1920f;
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(
                Math.round((float) lastRect[2] * k), Math.round((float) lastRect[3] * k));
        p.leftMargin = Math.round((float) lastRect[0] * k);
        p.topMargin = Math.round((float) lastRect[1] * k);
        surfaceView.setLayoutParams(p);
    }

    void method(String m) {
        lastMethod = m;
        final double panscan = (m != null && m.contains("FULL_SCREEN")) ? 1.0 : 0.0;
        postMpv(() -> {
            if (initialized) MPVLib.setPropertyDouble("panscan", panscan);
        });
    }

    void property(String key, String value) {
        if ("USER_AGENT".equals(key)) {
            final String ua = (value == null || value.isEmpty()) ? UA : value;
            userAgent = ua;
            postMpv(() -> {
                if (initialized) MPVLib.setPropertyString("user-agent", ua);
            });
        }
    }

    String tracksJson() {
        return tracksJson;
    }

    String currentJson() {
        return currentJson;
    }

    String videoJson() {
        return videoJson;
    }

    String stats() {
        long now = System.currentTimeMillis();
        if (now - statsWanted > 4000) {
            postMpv(this::readStats);
        }
        statsWanted = now;
        return statsJson;
    }

    void select(String type, int index) {
        postMpv(() -> {
            if (!initialized) return;
            if ("AUDIO".equals(type)) {
                if (index < 0 || index >= audioIds.size()) return;
                MPVLib.setPropertyInt("aid", audioIds.get(index));
                readTracks();
            } else if ("TEXT".equals(type)) {
                if (index < 0 || index >= textIds.size()) return;
                MPVLib.setPropertyInt("sid", textIds.get(index));
                readTracks();
            }
        });
    }

    void selectVideo(int index) {
        postMpv(() -> {
            if (!initialized) return;
            if (index < 0 || index >= videoIds.size()) {
                videoOverride = -1;
                MPVLib.setPropertyString("vid", "auto");
            } else {
                videoOverride = index;
                MPVLib.setPropertyInt("vid", videoIds.get(index));
            }
            readTracks();
        });
    }

    void subtitles(boolean on) {
        subtitlesEnabled = on;
        if (!on) {
            event("subtitle", JSONObject.quote(""));
        } else if (lastSubText != null && !lastSubText.isEmpty()) {
            event("subtitle", JSONObject.quote(lastSubText));
        }
    }

    void setAudioDelayMs(int ms) {
        int clamped = Math.max(-2000, Math.min(2000, ms));
        audioDelaySec = clamped / 1000.0;
        postMpv(() -> {
            if (initialized) MPVLib.setPropertyDouble("audio-delay", audioDelaySec);
        });
    }

    void suspend() {
        postMpv(() -> {
            if (!initialized || suspended) return;
            suspended = true;
            Boolean p = MPVLib.getPropertyBoolean("pause");
            wasPlaying = (p != null && !p) || wantPlay;
            MPVLib.setPropertyBoolean("pause", true);
        });
    }

    void restore() {
        postMpv(() -> {
            if (!initialized || !suspended) return;
            suspended = false;
            if (wasPlaying) MPVLib.setPropertyBoolean("pause", false);
        });
    }

    void destroy() {
        if (!available) return;
        AudioRouter.unregisterListener(act, audioListenerHandle);
        audioListenerHandle = null;
        postMpv(() -> {
            if (mpv != null) mpv.removeCallbacks(ticker);
            if (initialized) {
                MPVLib.removeObserver(observer);
                try { MPVLib.setPropertyString("vo", "null"); } catch (Throwable ignored) {}
                try { MPVLib.detachSurface(); } catch (Throwable ignored) {}
                try { MPVLib.destroy(); } catch (Throwable ignored) {}
                initialized = false;
            }
            if (mpvThread != null) mpvThread.quitSafely();
        });
    }

    /* ---------- Track & stats helpers (mpv thread only) ---------- */

    private void readTracks() {
        if (!initialized) return;
        audioIds.clear();
        textIds.clear();
        videoIds.clear();
        JSONArray all = new JSONArray();
        JSONArray cur = new JSONArray();
        JSONArray vids = new JSONArray();
        StringBuilder sum = new StringBuilder();
        try {
            String raw = MPVLib.getPropertyString("track-list");
            if (raw != null && !raw.isEmpty()) {
                JSONArray list = new JSONArray(raw);
                for (int i = 0; i < list.length(); i++) {
                    JSONObject tr = list.optJSONObject(i);
                    if (tr == null) continue;
                    int mpvId = tr.optInt("id", -1);
                    String type = tr.optString("type", "");
                    boolean selected = tr.optBoolean("selected", false);
                    String lang = tr.optString("lang", "");
                    String title = tr.optString("title", "");
                    String codec = tr.optString("codec", "");
                    boolean forced = tr.optBoolean("forced", false);

                    if ("video".equals(type)) {
                        int w = tr.optInt("demux-w", 0);
                        int h = tr.optInt("demux-h", 0);
                        double fps = tr.optDouble("demux-fps", 0.0);
                        long bitrate = tr.optLong("demux-bitrate", 0L);

                        if (sum.length() > 0) sum.append(", ");
                        sum.append("video ").append(codec.isEmpty() ? "?" : codec);
                        if (w > 0 && h > 0) sum.append(" ").append(w).append("x").append(h);
                        if (!lang.isEmpty()) sum.append(" ").append(lang);

                        int vIdx = videoIds.size();
                        videoIds.add(mpvId);
                        JSONObject q = new JSONObject();
                        q.put("index", vIdx);
                        q.put("w", w);
                        q.put("h", h);
                        q.put("bitrate", bitrate > 0 ? bitrate : 0);
                        vids.put(q);

                        if (selected) {
                            JSONObject extra = new JSONObject();
                            extra.put("language", lang);
                            extra.put("fourCC", codec);
                            extra.put("Width", w);
                            extra.put("Height", h);
                            extra.put("FrameRate", fps > 0 && !Double.isNaN(fps) ? String.valueOf(Math.round(fps)) : "");
                            extra.put("Bit_rate", bitrate > 0 ? String.valueOf(bitrate) : "");
                            if (!title.isEmpty()) extra.put("label", title);
                            JSONObject t = new JSONObject();
                            t.put("index", 0);
                            t.put("type", "VIDEO");
                            t.put("extra_info", extra.toString());
                            cur.put(t);
                        }
                    } else if ("audio".equals(type)) {
                        int ch = tr.optInt("demux-channel-count", tr.optInt("audio-channels", 0));
                        if (sum.length() > 0) sum.append(", ");
                        sum.append("audio ").append(codec.isEmpty() ? "?" : codec);
                        if (ch > 0) sum.append(" ").append(ch).append("ch");
                        if (!lang.isEmpty()) sum.append(" ").append(lang);

                        int aIdx = audioIds.size();
                        audioIds.add(mpvId);
                        JSONObject extra = new JSONObject();
                        extra.put("language", lang);
                        extra.put("fourCC", mapAudioMime(codec));
                        extra.put("channels", ch > 0 ? String.valueOf(ch) : "");
                        if (!title.isEmpty()) extra.put("label", title);

                        JSONObject t = new JSONObject();
                        t.put("index", aIdx);
                        t.put("type", "AUDIO");
                        t.put("extra_info", extra.toString());
                        all.put(t);
                        if (selected) cur.put(t);
                    } else if ("sub".equals(type)) {
                        if (sum.length() > 0) sum.append(", ");
                        sum.append("text ").append(codec.isEmpty() ? "?" : codec);
                        if (!lang.isEmpty()) sum.append(" ").append(lang);

                        int sIdx = textIds.size();
                        textIds.add(mpvId);
                        JSONObject extra = new JSONObject();
                        extra.put("language", lang);
                        extra.put("fourCC", codec);
                        String label = title;
                        if (forced && !label.toLowerCase(Locale.US).contains("forc")) {
                            label = label.isEmpty() ? "Forced" : label + " (Forced)";
                        }
                        if (!label.isEmpty()) extra.put("label", label);

                        JSONObject t = new JSONObject();
                        t.put("index", sIdx);
                        t.put("type", "TEXT");
                        t.put("extra_info", extra.toString());
                        all.put(t);
                        if (selected) cur.put(t);
                    }
                }
            }
        } catch (Exception ignored) {}
        tracksJson = all.toString();
        currentJson = cur.toString();
        try {
            JSONObject v = new JSONObject();
            v.put("override", videoOverride);
            v.put("list", vids);
            videoJson = v.toString();
        } catch (Exception ignored) {}
        String s = sum.toString();
        if (!s.isEmpty() && !s.equals(lastSummary)) {
            lastSummary = s;
            try {
                JSONObject o = new JSONObject();
                o.put("tracks", s.length() > 600 ? s.substring(0, 600) + "…" : s);
                o.put("noAudio", "");
                event("info", o.toString());
            } catch (Exception ignored) {}
        }
    }

    private void readStats() {
        if (!initialized) return;
        try {
            JSONObject o = new JSONObject();
            o.put("engine", "libmpv");

            Integer w = MPVLib.getPropertyInt("video-params/w");
            if (w == null || w <= 0) w = MPVLib.getPropertyInt("dwidth");
            Integer h = MPVLib.getPropertyInt("video-params/h");
            if (h == null || h <= 0) h = MPVLib.getPropertyInt("dheight");
            if (w != null && h != null && w > 0 && h > 0) {
                o.put("w", w);
                o.put("h", h);
            }

            Double fps = MPVLib.getPropertyDouble("estimated-vf-fps");
            if (fps == null || fps <= 0 || Double.isNaN(fps)) fps = MPVLib.getPropertyDouble("container-fps");
            if (fps == null || fps <= 0 || Double.isNaN(fps)) fps = MPVLib.getPropertyDouble("video-params/fps");
            if (fps != null && fps > 0 && !Double.isNaN(fps) && !Double.isInfinite(fps)) {
                o.put("fps", fps);
            }

            String vcodec = MPVLib.getPropertyString("video-codec");
            if (vcodec == null || vcodec.isEmpty()) vcodec = MPVLib.getPropertyString("video-format");
            if (vcodec != null && !vcodec.isEmpty()) o.put("vcodec", vcodec);

            Double vbitrate = MPVLib.getPropertyDouble("video-bitrate");
            if (vbitrate != null && vbitrate > 0 && !Double.isNaN(vbitrate)) o.put("vbitrate", vbitrate.longValue());

            String gamma = MPVLib.getPropertyString("video-params/gamma");
            if ("pq".equalsIgnoreCase(gamma)) {
                boolean dv = vcodec != null && (vcodec.toLowerCase(Locale.US).contains("dv") || vcodec.toLowerCase(Locale.US).contains("dolby"));
                o.put("hdr", dv ? "Dolby Vision" : "HDR10");
            } else if ("hlg".equalsIgnoreCase(gamma)) {
                o.put("hdr", "HLG");
            }

            String acodec = MPVLib.getPropertyString("audio-codec-name");
            if (acodec == null || acodec.isEmpty()) acodec = MPVLib.getPropertyString("audio-codec");
            if (acodec != null && !acodec.isEmpty()) o.put("acodec", acodec);

            Integer channels = MPVLib.getPropertyInt("audio-params/channel-count");
            if (channels != null && channels > 0) o.put("channels", channels);

            Integer rate = MPVLib.getPropertyInt("audio-params/samplerate");
            if (rate != null && rate > 0) o.put("rate", rate);

            Double abitrate = MPVLib.getPropertyDouble("audio-bitrate");
            if (abitrate != null && abitrate > 0 && !Double.isNaN(abitrate)) o.put("abitrate", abitrate.longValue());

            Double cacheSpeed = MPVLib.getPropertyDouble("cache-speed");
            if (cacheSpeed != null && cacheSpeed > 0 && !Double.isNaN(cacheSpeed)) {
                o.put("bandwidth", Math.round(cacheSpeed * 8.0));
            }

            Double bufSec = MPVLib.getPropertyDouble("demuxer-cache-duration");
            if (bufSec != null && bufSec >= 0 && !Double.isNaN(bufSec)) {
                o.put("buffered", bufSec);
            }

            Integer dropped = MPVLib.getPropertyInt("frame-drop-count");
            if (dropped != null && dropped >= 0) {
                o.put("dropped", dropped);
            }

            statsJson = o.toString();
        } catch (Exception ignored) {}
    }

    private static String mapAudioMime(String codec) {
        if (codec == null) return "";
        String c = codec.toLowerCase(Locale.US);
        switch (c) {
            case "ac3": return "audio/ac3";
            case "eac3": return "audio/eac3";
            case "dts": return "audio/dts";
            case "aac": return "audio/aac";
            case "mp3": return "audio/mpeg";
            case "opus": return "audio/opus";
            case "truehd": return "audio/x-truehd";
            default: return codec;
        }
    }

    @TargetApi(30)
    private static final class Api30 {
        static void setFrameRate(Surface surface, float fps) {
            surface.setFrameRate(fps, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE);
        }
    }
}
