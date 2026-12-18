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
    private volatile String lastInitError = "";
    private volatile boolean initialized = false;
    private MPVLib lib;

    private SurfaceView surfaceView;
    private volatile Surface currentSurface;
    private int surfaceW = 0, surfaceH = 0;
    private volatile WebView web;
    private Object audioListenerHandle;

    private volatile String url = null;
    private String userAgent = UA;
    private String lastMethod = "PLAYER_DISPLAY_MODE_LETTER_BOX";
    private double[] lastRect = {0, 0, 1920, 1080};

    private volatile boolean prepared = false;
    private volatile boolean wantPlay = false;
    private volatile boolean isPaused = true;
    private volatile boolean suspended = false;
    private boolean wasPlaying = false;
    private boolean eofReached = false;
    private volatile boolean stoppedByUser = false;
    private volatile boolean inFile = false;
    private int pendingStarts = 0;
    private boolean surfaceAttached = false;
    private boolean pendingLoad = false;
    private String pendingLoadUrl = null;
    private volatile String afrMode = "off";
    private volatile String targetGamut = "bt709";
    private boolean afrApplied = false;
    private volatile long initialStartMs = 0L;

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
            Class.forName("dev.jdtech.mpv.MPVLib", false, MpvPlayer.class.getClassLoader());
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
                    attachSurfaceOnMpvThread(s, surfaceW, surfaceH);
                    if (pendingLoad) startPendingLoadOnMpvThread();
                });
            }

            @Override
            public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
                surfaceW = width;
                surfaceH = height;
                final Surface s = holder.getSurface();
                currentSurface = s;
                postMpv(() -> {
                    if (!initialized || lib == null) return;
                    if (!surfaceAttached && s != null && s.isValid()) {
                        attachSurfaceOnMpvThread(s, width, height);
                    } else if (width > 0 && height > 0) {
                        lib.setPropertyString("android-surface-size", width + "x" + height);
                    }
                    if (pendingLoad) startPendingLoadOnMpvThread();
                });
            }

            @Override
            public void surfaceDestroyed(SurfaceHolder holder) {
                currentSurface = null;
                surfaceW = 0;
                surfaceH = 0;
                postMpv(() -> {
                    if (!initialized || lib == null) return;
                    surfaceAttached = false;
                    lib.setPropertyString("vo", "null");
                    lib.detachSurface();
                });
            }
        });
        // Do not attach SurfaceView to root until MpvPlayer.open() is called, avoiding dual-SurfaceView conflicts with ExoPlayer
    }

    void page(WebView web) {
        this.web = web;
    }

    private void ensure() {
        if (initialized || initFailed || !available) return;
        try {
            lib = MPVLib.create(act.getApplicationContext());
            if (lib == null) {
                Log.e(TAG, "MPVLib.create returned null");
                initFailed = true;
                return;
            }

            ActivityManager am = (ActivityManager) act.getSystemService(Context.ACTIVITY_SERVICE);
            long totalMb = 0;
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                totalMb = mi.totalMem >> 20;
            }
            if (totalMb > 0 && totalMb <= 2200) {
                lib.setOptionString("demuxer-max-bytes", "48MiB");
                lib.setOptionString("demuxer-max-back-bytes", "12MiB");
            } else if (totalMb >= 3000) {
                lib.setOptionString("demuxer-max-bytes", "256MiB");
                lib.setOptionString("demuxer-max-back-bytes", "64MiB");
            } else {
                lib.setOptionString("demuxer-max-bytes", "64MiB");
                lib.setOptionString("demuxer-max-back-bytes", "20MiB");
            }
            lib.setOptionString("cache", "yes");
            lib.setOptionString("demuxer-readahead-secs", "30");

            lib.setOptionString("vo", "null");
            lib.setOptionString("gpu-context", "android");
            lib.setOptionString("opengl-es", "yes");
            lib.setOptionString("hwdec", "mediacodec,mediacodec-copy");
            lib.setOptionString("hwdec-codecs", "h264,hevc,mpeg4,mpeg2video,vp8,vp9,av1");
            lib.setOptionString("vd-lavc-fast", "yes");
            // HDR10/Dolby Vision -> SDR tone-mapping safe for Android OpenGL ES (no compute shaders)
            setOptSafe("hdr-compute-peak", "no");
            setOptSafe("tone-mapping", "bt.2390");
            setOptSafe("target-peak", "100");
            setOptSafe("target-trc", "gamma2.2");
            setOptSafe("target-prim", "bt2020".equals(targetGamut) ? "bt.2020" : "bt.709");
            lib.setOptionString("force-window", "yes");
            lib.setOptionString("keep-open", "no");
            lib.setOptionString("ytdl", "no");
            lib.setOptionString("tls-verify", "no");
            lib.setOptionString("demuxer-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5");
            lib.setOptionString("sub-auto", "no");
            lib.setOptionString("sub-visibility", "no");

            applyAudioProfile();

            lib.init();
            initialized = true;

            lib.addObserver(observer);
            lib.observeProperty("duration", MPVLib.MpvFormat.MPV_FORMAT_INT64);
            lib.observeProperty("pause", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            lib.observeProperty("paused-for-cache", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            lib.observeProperty("eof-reached", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            lib.observeProperty("sub-text", MPVLib.MpvFormat.MPV_FORMAT_STRING);
            lib.observeProperty("video-params/fps", MPVLib.MpvFormat.MPV_FORMAT_STRING);
            lib.observeProperty("track-list/count", MPVLib.MpvFormat.MPV_FORMAT_INT64);

            Surface s = currentSurface;
            if (s != null && s.isValid()) {
                attachSurfaceOnMpvThread(s, surfaceW, surfaceH);
            }

            audioListenerHandle = AudioRouter.registerListener(act, () -> postMpv(this::applyAudioProfile));
            if (mpv != null) mpv.postDelayed(ticker, 500);
        } catch (Throwable t) {
            Log.e(TAG, "libmpv init failed", t);
            lastInitError = t.getClass().getSimpleName() + (t.getMessage() != null ? ": " + t.getMessage() : "");
            initFailed = true;
            initialized = false;
            if (lib != null) {
                try { lib.destroy(); } catch (Throwable ignored) {}
                lib = null;
            }
        }
    }

    private void setOptSafe(String name, String value) {
        if (lib == null) return;
        try {
            lib.setOptionString(name, value);
        } catch (Throwable t) {
            Log.w(TAG, "mpv option ignored: " + name + "=" + value, t);
        }
    }

    private void applyAudioProfile() {
        if (lib == null) return;
        try {
            AudioRouter.Profile p = AudioRouter.getCached(act);
            String channels = p.isHeadphones ? "stereo" : "auto-safe";
            String spdif = p.isHeadphones ? "" : p.mpvAudioSpdif;
            if (!initialized) {
                lib.setOptionString("ao", "audiotrack,opensles");
                lib.setOptionString("audio-channels", channels);
                lib.setOptionString("audio-spdif", spdif);
            } else {
                lib.setPropertyString("audio-channels", channels);
                lib.setPropertyString("audio-spdif", spdif);
            }
        } catch (Throwable t) {
            Log.w(TAG, "applyAudioProfile failed", t);
        }
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!initialized || lib == null) return;
            if (prepared && wantPlay && !isPaused) {
                Double pos = lib.getPropertyDouble("time-pos");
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

        @Override
        public void eventProperty(String property, double value) {
            postMpv(() -> handleDoubleProperty(property, value));
        }

        @Override
        public void event(int eventId) {
            postMpv(() -> handleEvent(eventId));
        }
    };

    private void handleLongProperty(String property, long value) {
        if (!initialized || lib == null) return;
        switch (property) {
            case "time-pos":
                Double pos = lib.getPropertyDouble("time-pos");
                positionMs = (pos != null && !Double.isNaN(pos) && pos >= 0) ? pos * 1000.0 : value * 1000.0;
                if (prepared && wantPlay && !isPaused) {
                    event("time", String.valueOf((long) positionMs));
                }
                break;
            case "duration":
                Double dur = lib.getPropertyDouble("duration");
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
                eofReached = value;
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
        if (!initialized || lib == null) return;
        if (eventId == MPVLib.MpvEvent.MPV_EVENT_START_FILE) {
            if (pendingStarts > 0) pendingStarts--;
            eofReached = false;
            inFile = true;
        } else if (eventId == MPVLib.MpvEvent.MPV_EVENT_FILE_LOADED) {
            Double dur = lib.getPropertyDouble("duration");
            durationMs = (dur != null && !Double.isNaN(dur) && !Double.isInfinite(dur) && dur > 0) ? dur * 1000.0 : 0.0;
            readTracks();
            readStats();
            lib.setPropertyBoolean("pause", !wantPlay);
            if (!prepared) {
                prepared = true;
                event("prepared", null);
            }
            event("buffering", "false");
        } else if (eventId == MPVLib.MpvEvent.MPV_EVENT_END_FILE) {
            handleEndFile();
        }
    }

    private void handleEndFile() {
        if (!initialized || lib == null) return;
        if (pendingStarts > 0) return;
        boolean userStop = stoppedByUser;
        inFile = false;
        if (userStop) return;
        if (eofReached || (prepared && durationMs > 0 && positionMs >= durationMs - 2500)) {
            event("ended", null);
        } else {
            event("error", JSONObject.quote(prepared ? "playback_error" : "load_failed"));
        }
    }

    void setAfrMode(String mode) {
        final String norm = "seamless".equals(mode) || "always".equals(mode) ? mode : "off";
        afrMode = norm;
        if ("off".equals(norm)) {
            ui.post(this::resetRefreshRateUi);
        } else if (lastFrameRate > 10.0) {
            final double fps = lastFrameRate;
            lastFrameRate = 0.0;
            applyRefreshRate(fps);
        }
    }

    private void applyRefreshRate(double fps) {
        if (Build.VERSION.SDK_INT < 30) return;
        if (fps <= 10.0 || fps >= 125.0) return;
        final String mode = afrMode;
        if ("off".equals(mode)) return;
        if ("seamless".equals(mode) && Build.VERSION.SDK_INT < 31) return;
        if (Math.abs(fps - lastFrameRate) <= 0.01) return;
        lastFrameRate = fps;
        final float targetFps = (float) fps;
        final boolean seamlessOnly = "seamless".equals(mode);
        ui.post(() -> {
            Surface s = surfaceView != null ? surfaceView.getHolder().getSurface() : null;
            if (s != null && s.isValid()) {
                if (Build.VERSION.SDK_INT >= 31) {
                    Api31.setFrameRate(s, targetFps, seamlessOnly);
                } else {
                    Api30.setFrameRate(s, targetFps);
                }
                afrApplied = true;
            }
        });
    }

    private void resetRefreshRateUi() {
        lastFrameRate = 0.0;
        if (!afrApplied || Build.VERSION.SDK_INT < 30) return;
        afrApplied = false;
        Surface s = surfaceView != null ? surfaceView.getHolder().getSurface() : null;
        if (s != null && s.isValid()) {
            if (Build.VERSION.SDK_INT >= 31) {
                Api31.setFrameRate(s, 0f, true);
            } else {
                Api30.setFrameRate(s, 0f);
            }
        }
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

    private void attachSurfaceOnMpvThread(Surface s, int w, int h) {
        if (!initialized || lib == null || s == null || !s.isValid()) return;
        try {
            lib.attachSurface(s);
            surfaceAttached = true;
            if (w > 0 && h > 0) {
                lib.setPropertyString("android-surface-size", w + "x" + h);
            }
            lib.setPropertyString("force-window", "yes");
            lib.setPropertyString("vo", "gpu");
        } catch (Throwable t) {
            Log.e(TAG, "attachSurface failed", t);
        }
    }

    private void startPendingLoadOnMpvThread() {
        if (!pendingLoad || pendingLoadUrl == null) return;
        String targetUrl = pendingLoadUrl;
        pendingLoad = false;
        pendingLoadUrl = null;
        ensure();
        if (!initialized || lib == null) {
            event("error", JSONObject.quote(lastInitError.isEmpty() ? "mpv_init_failed" : "mpv_init_failed: " + lastInitError));
            return;
        }
        Surface s = currentSurface;
        if (!surfaceAttached && s != null && s.isValid()) {
            attachSurfaceOnMpvThread(s, surfaceW, surfaceH);
        }
        applyAudioProfile();
        try { lib.setPropertyString("target-prim", "bt2020".equals(targetGamut) ? "bt.2020" : "bt.709"); } catch (Throwable ignored) {}
        lib.setPropertyString("user-agent", userAgent != null && !userAgent.isEmpty() ? userAgent : UA);
        lib.setPropertyDouble("panscan", lastMethod != null && lastMethod.contains("FULL_SCREEN") ? 1.0 : 0.0);
        if (audioDelaySec != 0.0) {
            lib.setPropertyDouble("audio-delay", audioDelaySec);
        }
        lib.setPropertyString("vid", "auto");
        long startAt = initialStartMs;
        if (startAt > 0L) {
            lib.setPropertyString("start", String.format(Locale.US, "%.3f", startAt / 1000.0));
        } else {
            lib.setPropertyString("start", "none");
        }
        lib.setPropertyBoolean("pause", !wantPlay);
        stoppedByUser = false;
        pendingStarts++;
        lib.command(new String[]{"loadfile", targetUrl, "replace"});
    }

    void open(String u) {
        url = u;
        prepared = false;
        wantPlay = true;
        initialStartMs = 0L;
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
            if (surfaceView != null) {
                if (surfaceView.getParent() == null) {
                    root.addView(surfaceView, 0, new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                }
                placeView();
                surfaceView.setVisibility(View.VISIBLE);
            }
        });
        postMpv(() -> {
            pendingLoad = false;
            pendingLoadUrl = null;
            AudioRouter.getCached(act);
            ensure();
            if (!initialized || lib == null) return;
            audioIds.clear();
            textIds.clear();
            videoIds.clear();
            stoppedByUser = true;
            lib.command(new String[]{"stop"});
        });
    }

    void prepare() {
        final String targetUrl = url;
        if (targetUrl == null) return;
        postMpv(() -> {
            ensure();
            if (!initialized || lib == null) {
                event("error", JSONObject.quote(lastInitError.isEmpty() ? "mpv_init_failed" : "mpv_init_failed: " + lastInitError));
                return;
            }
            pendingLoadUrl = targetUrl;
            pendingLoad = true;
            Surface s = currentSurface;
            if (s != null && s.isValid()) {
                if (!surfaceAttached) attachSurfaceOnMpvThread(s, surfaceW, surfaceH);
                startPendingLoadOnMpvThread();
            } else if (mpv != null) {
                // Wait briefly for SurfaceView to finish layout and fire surfaceCreated()
                mpv.postDelayed(() -> {
                    if (pendingLoad && targetUrl.equals(pendingLoadUrl)) startPendingLoadOnMpvThread();
                }, 1200);
            }
        });
    }

    void play() {
        wantPlay = true;
        postMpv(() -> {
            if (initialized && lib != null) lib.setPropertyBoolean("pause", false);
        });
    }

    void pause() {
        wantPlay = false;
        postMpv(() -> {
            if (initialized && lib != null) lib.setPropertyBoolean("pause", true);
        });
    }

    void stop() {
        wantPlay = false;
        postMpv(() -> {
            if (!initialized || lib == null) return;
            stoppedByUser = true;
            lib.command(new String[]{"stop"});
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
        lastRect = new double[]{0, 0, 1920, 1080};
        ui.post(() -> {
            resetRefreshRateUi();
            if (surfaceView != null) {
                surfaceView.setVisibility(View.GONE);
                if (surfaceView.getParent() == root) root.removeView(surfaceView);
            }
        });
        postMpv(() -> {
            pendingLoad = false;
            pendingLoadUrl = null;
            audioIds.clear();
            textIds.clear();
            videoIds.clear();
            if (!initialized || lib == null) return;
            stoppedByUser = true;
            lib.command(new String[]{"stop"});
        });
    }

    void seek(long ms, int id) {
        final long clampedMs = Math.max(0L, ms);
        positionMs = clampedMs;
        postMpv(() -> {
            if (!initialized || lib == null) return;
            lib.command(new String[]{"seek", String.format(Locale.US, "%.3f", clampedMs / 1000.0), "absolute"});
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
        if (surfaceView == null) return;
        boolean full = lastRect[0] <= 1 && lastRect[1] <= 1 && lastRect[2] >= 1919 && lastRect[3] >= 1079;
        if (full) {
            surfaceView.setLayoutParams(new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, android.view.Gravity.CENTER));
            return;
        }
        if (web == null) return;
        float sx = web.getWidth() > 0 ? web.getWidth() / 1920f : act.getResources().getDisplayMetrics().widthPixels / 1920f;
        float sy = web.getHeight() > 0 ? web.getHeight() / 1080f : act.getResources().getDisplayMetrics().heightPixels / 1080f;
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(
                Math.round((float) lastRect[2] * sx), Math.round((float) lastRect[3] * sy));
        p.leftMargin = web.getLeft() + Math.round((float) lastRect[0] * sx);
        p.topMargin = web.getTop() + Math.round((float) lastRect[1] * sy);
        surfaceView.setLayoutParams(p);
    }

    void method(String m) {
        lastMethod = m;
        final double panscan = (m != null && m.contains("FULL_SCREEN")) ? 1.0 : 0.0;
        postMpv(() -> {
            if (initialized && lib != null) lib.setPropertyDouble("panscan", panscan);
        });
    }

    void property(String key, String value) {
        if ("AURA_START_MS".equals(key)) {
            long ms = 0L;
            try { ms = Math.max(0L, Long.parseLong(value != null ? value.trim() : "0")); } catch (Throwable ignored) {}
            final long startMs = ms;
            postMpv(() -> initialStartMs = startMs);
            return;
        }
        if ("USER_AGENT".equals(key)) {
            final String ua = (value == null || value.isEmpty()) ? UA : value;
            userAgent = ua;
            postMpv(() -> {
                if (initialized && lib != null) lib.setPropertyString("user-agent", ua);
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
            if (!initialized || lib == null) return;
            if ("AUDIO".equals(type)) {
                if (index < 0 || index >= audioIds.size()) return;
                lib.setPropertyInt("aid", audioIds.get(index));
                readTracks();
            } else if ("TEXT".equals(type)) {
                if (index < 0 || index >= textIds.size()) return;
                lib.setPropertyInt("sid", textIds.get(index));
                readTracks();
            }
        });
    }

    void selectVideo(int index) {
        postMpv(() -> {
            if (!initialized || lib == null) return;
            if (index < 0 || index >= videoIds.size()) {
                videoOverride = -1;
                lib.setPropertyString("vid", "auto");
            } else {
                videoOverride = index;
                lib.setPropertyInt("vid", videoIds.get(index));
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
            if (initialized && lib != null) lib.setPropertyDouble("audio-delay", audioDelaySec);
        });
    }

    void setTargetGamut(String gamut) {
        final String norm = "bt2020".equalsIgnoreCase(gamut) ? "bt2020" : "bt709";
        targetGamut = norm;
        final String prim = "bt2020".equals(norm) ? "bt.2020" : "bt.709";
        postMpv(() -> {
            if (initialized && lib != null) {
                try { lib.setPropertyString("target-prim", prim); } catch (Throwable ignored) {}
            }
        });
    }

    void suspend() {
        postMpv(() -> {
            if (!initialized || lib == null || suspended) return;
            suspended = true;
            Boolean p = lib.getPropertyBoolean("pause");
            wasPlaying = (p != null && !p) || wantPlay;
            lib.setPropertyBoolean("pause", true);
        });
    }

    void restore() {
        postMpv(() -> {
            if (!initialized || lib == null || !suspended) return;
            suspended = false;
            if (wasPlaying) lib.setPropertyBoolean("pause", false);
        });
    }

    void releaseInactive() {
        if (!available) return;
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
            if (surfaceView != null) {
                surfaceView.setVisibility(View.GONE);
                if (surfaceView.getParent() == root) root.removeView(surfaceView);
            }
        });
        AudioRouter.unregisterListener(act, audioListenerHandle);
        audioListenerHandle = null;
        postMpv(() -> {
            pendingLoad = false;
            pendingLoadUrl = null;
            if (mpv != null) mpv.removeCallbacks(ticker);
            audioIds.clear();
            textIds.clear();
            videoIds.clear();
            inFile = false;
            stoppedByUser = true;
            surfaceAttached = false;
            if (initialized && lib != null) {
                try { lib.removeObserver(observer); } catch (Throwable ignored) {}
                try { lib.setPropertyString("vo", "null"); } catch (Throwable ignored) {}
                try { lib.detachSurface(); } catch (Throwable ignored) {}
                try { lib.destroy(); } catch (Throwable ignored) {}
                lib = null;
                initialized = false;
            }
        });
    }

    void destroy() {
        if (!available) return;
        AudioRouter.unregisterListener(act, audioListenerHandle);
        audioListenerHandle = null;
        postMpv(() -> {
            if (mpv != null) mpv.removeCallbacks(ticker);
            if (initialized && lib != null) {
                try { lib.removeObserver(observer); } catch (Throwable ignored) {}
                try { lib.setPropertyString("vo", "null"); } catch (Throwable ignored) {}
                try { lib.detachSurface(); } catch (Throwable ignored) {}
                try { lib.destroy(); } catch (Throwable ignored) {}
                lib = null;
                initialized = false;
            }
            if (mpvThread != null) mpvThread.quitSafely();
        });
    }

    /* ---------- Track & stats helpers (mpv thread only) ---------- */

    private void readTracks() {
        if (!initialized || lib == null) return;
        audioIds.clear();
        textIds.clear();
        videoIds.clear();
        JSONArray all = new JSONArray();
        JSONArray cur = new JSONArray();
        JSONArray vids = new JSONArray();
        StringBuilder sum = new StringBuilder();
        try {
            String raw = lib.getPropertyString("track-list");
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
        if (!initialized || lib == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("engine", "libmpv");

            Integer w = lib.getPropertyInt("video-params/w");
            if (w == null || w <= 0) w = lib.getPropertyInt("dwidth");
            Integer h = lib.getPropertyInt("video-params/h");
            if (h == null || h <= 0) h = lib.getPropertyInt("dheight");
            if (w != null && h != null && w > 0 && h > 0) {
                o.put("w", w);
                o.put("h", h);
            }

            Double fps = lib.getPropertyDouble("estimated-vf-fps");
            if (fps == null || fps <= 0 || Double.isNaN(fps)) fps = lib.getPropertyDouble("container-fps");
            if (fps == null || fps <= 0 || Double.isNaN(fps)) fps = lib.getPropertyDouble("video-params/fps");
            if (fps != null && fps > 0 && !Double.isNaN(fps) && !Double.isInfinite(fps)) {
                o.put("fps", fps);
            }

            String vcodec = lib.getPropertyString("video-codec");
            if (vcodec == null || vcodec.isEmpty()) vcodec = lib.getPropertyString("video-format");
            if (vcodec != null && !vcodec.isEmpty()) o.put("vcodec", vcodec);

            Double vbitrate = lib.getPropertyDouble("video-bitrate");
            if (vbitrate != null && vbitrate > 0 && !Double.isNaN(vbitrate)) o.put("vbitrate", vbitrate.longValue());

            String gamma = lib.getPropertyString("video-params/gamma");
            if ("pq".equalsIgnoreCase(gamma)) {
                boolean dv = vcodec != null && (vcodec.toLowerCase(Locale.US).contains("dv") || vcodec.toLowerCase(Locale.US).contains("dolby"));
                o.put("hdr", dv ? "Dolby Vision → SDR" : "HDR10 → SDR");
            } else if ("hlg".equalsIgnoreCase(gamma)) {
                o.put("hdr", "HLG → SDR");
            }
            String hwCur = lib.getPropertyString("hwdec-current");
            o.put("vdec", (hwCur != null && !hwCur.isEmpty() && !"no".equalsIgnoreCase(hwCur)) ? ("HW (" + hwCur + ")") : "SW (libmpv)");

            String acodec = lib.getPropertyString("audio-codec-name");
            if (acodec == null || acodec.isEmpty()) acodec = lib.getPropertyString("audio-codec");
            if (acodec != null && !acodec.isEmpty()) o.put("acodec", acodec);

            Integer channels = lib.getPropertyInt("audio-params/channel-count");
            if (channels != null && channels > 0) o.put("channels", channels);

            Integer rate = lib.getPropertyInt("audio-params/samplerate");
            if (rate != null && rate > 0) o.put("rate", rate);

            Double abitrate = lib.getPropertyDouble("audio-bitrate");
            if (abitrate != null && abitrate > 0 && !Double.isNaN(abitrate)) o.put("abitrate", abitrate.longValue());

            Double cacheSpeed = lib.getPropertyDouble("cache-speed");
            if (cacheSpeed != null && cacheSpeed > 0 && !Double.isNaN(cacheSpeed)) {
                o.put("bandwidth", Math.round(cacheSpeed * 8.0));
            }

            Double bufSec = lib.getPropertyDouble("demuxer-cache-duration");
            if (bufSec != null && bufSec >= 0 && !Double.isNaN(bufSec)) {
                o.put("buffered", bufSec);
            }

            Integer dropped = lib.getPropertyInt("frame-drop-count");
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

    @TargetApi(31)
    private static final class Api31 {
        static void setFrameRate(Surface surface, float fps, boolean seamlessOnly) {
            int strategy = seamlessOnly
                    ? Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS
                    : Surface.CHANGE_FRAME_RATE_ALWAYS;
            int compat = fps == 0f
                    ? Surface.FRAME_RATE_COMPATIBILITY_DEFAULT
                    : Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE;
            surface.setFrameRate(fps, compat, strategy);
        }
    }
}
