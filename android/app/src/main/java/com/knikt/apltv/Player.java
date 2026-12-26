package com.knikt.apltv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Tracks;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.text.Cue;
import androidx.media3.common.text.CueGroup;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/* The video, under the page: ExoPlayer (HLS, DASH, MPEG-TS, MP4, MKV…), driven by the page with the
   same calls as Samsung's AVPlay (js/android.js turns them into these). Events go back to the page as
   __aplEvent(name, …): prepared, buffering, time, ended, error, subtitle, seeked. */
@UnstableApi
final class Player {
    private final Activity act;
    private final FrameLayout root;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private PlayerView view;
    private ExoPlayer exo;
    private static final class VideoSelector extends DefaultTrackSelector {
        VideoSelector(android.content.Context ctx) { super(ctx); }
        void recheck() { invalidate(); }
    }
    private volatile VideoSelector selector;
    private volatile String bypassReason = "";
    private WebView web;
    private String url = null;
    private boolean prepared = false, wantPlay = false, suspended = false;
    private volatile double durationMs = 0, positionMs = 0;
    private volatile String tracksJson = "[]", currentJson = "[]", statsJson = "{}", videoJson = "{}";
    private volatile long statsWanted = 0;
    private volatile int videoOverride = -1;
    private DefaultBandwidthMeter meter;
    private final List<int[]> audio = new ArrayList<>(), text = new ArrayList<>(), video = new ArrayList<>();
    private double[] lastRect = {0, 0, 1920, 1080};
    private Object audioListener = null;
    private boolean lastIsHeadphones = false;
    private volatile java.lang.ref.WeakReference<android.media.AudioTrack> audioTrack =
            new java.lang.ref.WeakReference<>(null);

    private static String routeType(android.media.AudioDeviceInfo device) {
        if (device == null) return "unrouted";
        switch (device.getType()) {
            case android.media.AudioDeviceInfo.TYPE_HDMI: return "HDMI";
            case android.media.AudioDeviceInfo.TYPE_HDMI_ARC: return "HDMI_ARC";
            case android.media.AudioDeviceInfo.TYPE_HDMI_EARC: return "HDMI_eARC";
            case android.media.AudioDeviceInfo.TYPE_USB_DEVICE:
            case android.media.AudioDeviceInfo.TYPE_USB_ACCESSORY:
            case android.media.AudioDeviceInfo.TYPE_USB_HEADSET: return "USB";
            case android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP: return "Bluetooth";
            case android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: return "speaker";
            default: return "type_" + device.getType();
        }
    }

    // Query the live sink, since the diagnostic export's standalone route probe can differ.
    private void traceAudio(String when) {
        try {
            android.media.AudioTrack track = audioTrack.get();
            android.media.AudioManager manager = act.getSystemService(android.media.AudioManager.class);
            int music = android.media.AudioManager.STREAM_MUSIC;
            VodTrace.log("AUDIO", when + (track == null ? " no_track" :
                    " route=" + routeType(track.getRoutedDevice()) + " playState=" + track.getPlayState()
                    + " head=" + Integer.toUnsignedLong(track.getPlaybackHeadPosition())
                    + " ch=" + track.getChannelCount() + " hz=" + track.getSampleRate()
                    + " encoding=" + track.getAudioFormat())
                    + " playerVolume=" + (exo == null ? -1 : exo.getVolume())
                    + " musicMute=" + manager.isStreamMute(music) + " musicVolume="
                    + manager.getStreamVolume(music) + "/" + manager.getStreamMaxVolume(music));
        } catch (RuntimeException e) {
            VodTrace.log("AUDIO", when + " route unavailable " + e.getClass().getSimpleName());
        }
    }
    private volatile String afrMode = "off";
    private boolean afrApplied = false;
    private volatile long initialStartMs = 0L;
    private volatile long openMonoMs = 0L;
    private volatile long readyMonoMs = 0L;
    private volatile boolean loggedPostReadyStats = false;
    private volatile String lastLoggedDecoderKey = "";
    private volatile boolean forcePcmDecode = false;
    private volatile boolean dvP7Fallback = false;
    // This title's native Profile 7 decoder would not start: its HDR10 base layer is used instead
    private volatile boolean dvP7Failed = false;
    private volatile Boolean dvDecoderPresent = null;
    private boolean sdrRequested, requestUhd, requestWide, requestWcgWin, fixedUhd, wcgWinApplied;
    private ToneSettings tone = ToneSettings.DEFAULT;
    private int requestGamut = SdrWindow.GAMUT_BT709;
    private int savedWinColorMode = android.content.pm.ActivityInfo.COLOR_MODE_DEFAULT;
    private long nextOutputTrace = Long.MAX_VALUE;
    private int traceFrames, traceDrops;
    private volatile SdrOutput sdrOutput;
    private boolean sdrFirstFrame;
    private volatile String activeVideoDecoder = "";
    private static final String UA = "APL TV (Android)";
    /* AV Sync (Settings > Playback): the picture follows the sound's clock; that clock is shifted by this much.
       + = the sound later than the picture, - = earlier. Changed while playing, the picture catches up at once. */
    static volatile long audioOffsetUs = 0;
    /* Speech-energy ring buffer (100 ms buckets, 120 s history = ~9.6 KB) for on-demand subtitle Auto Sync. */
    private static final int VAD_STEP_MS = 100;
    private static final int VAD_CAP = 1200;
    private final Object vadLock = new Object();
    private final long[] vadTime = new long[VAD_CAP];
    private final int[] vadVal = new int[VAD_CAP];
    private int vadHead = 0, vadCount = 0;
    private volatile boolean vadPassthrough = false;
    private long vadLastPtsUs = Long.MIN_VALUE;
    private float vadPrevSample = 0f;

    private void vadReset() {
        synchronized (vadLock) {
            vadHead = 0;
            vadCount = 0;
            vadPassthrough = false;
            vadLastPtsUs = Long.MIN_VALUE;
            vadPrevSample = 0f;
        }
    }

    private void vadRecord(long bucketMs, int energy) {
        synchronized (vadLock) {
            if (vadCount > 0) {
                int lastIdx = (vadHead + VAD_CAP - 1) % VAD_CAP;
                if (vadTime[lastIdx] == bucketMs) {
                    if (energy > vadVal[lastIdx]) vadVal[lastIdx] = energy;
                    return;
                }
            }
            vadTime[vadHead] = bucketMs;
            vadVal[vadHead] = energy;
            vadHead = (vadHead + 1) % VAD_CAP;
            if (vadCount < VAD_CAP) vadCount++;
        }
    }

    private void vadTapPcm(java.nio.ByteBuffer buf, long ptsUs, int pcmEnc, int ch) {
        if (buf == null || ptsUs < 0) return;
        float prev;
        synchronized (vadLock) {
            if (ptsUs == vadLastPtsUs) return;
            vadLastPtsUs = ptsUs;
            prev = vadPrevSample;
        }
        int pos = buf.position(), lim = buf.limit();
        if (lim <= pos) return;
        int channels = Math.max(1, ch);
        double sumSq = 0.0;
        int n = 0;
        if (pcmEnc == C.ENCODING_PCM_16BIT) {
            int frameBytes = channels * 2;
            int step = frameBytes * 4;
            for (int off = pos; off + 1 < lim; off += step) {
                float s = buf.getShort(off) / 32768.0f;
                float hp = s - prev;
                prev = s;
                sumSq += hp * hp;
                n++;
            }
        } else if (pcmEnc == C.ENCODING_PCM_FLOAT) {
            int frameBytes = channels * 4;
            int step = frameBytes * 4;
            for (int off = pos; off + 3 < lim; off += step) {
                float s = buf.getFloat(off);
                float hp = s - prev;
                prev = s;
                sumSq += hp * hp;
                n++;
            }
        } else {
            return;
        }
        synchronized (vadLock) {
            vadPrevSample = prev;
        }
        if (n <= 0) return;
        double rms = Math.sqrt(sumSq / n);
        int energy = (int) Math.min(255, Math.round(rms * 900.0));
        long bucketMs = (ptsUs / (VAD_STEP_MS * 1000L)) * VAD_STEP_MS;
        vadRecord(bucketMs, energy);
    }

    String audioVadJson() {
        long[] ts;
        int[] vs;
        int cnt;
        boolean pt;
        synchronized (vadLock) {
            cnt = vadCount;
            pt = vadPassthrough;
            ts = new long[cnt];
            vs = new int[cnt];
            int start = (vadHead + VAD_CAP - cnt) % VAD_CAP;
            for (int i = 0; i < cnt; i++) {
                int idx = (start + i) % VAD_CAP;
                ts[i] = vadTime[idx];
                vs[i] = vadVal[idx];
            }
        }
        try {
            JSONObject o = new JSONObject();
            o.put("step", VAD_STEP_MS);
            o.put("passthrough", pt);
            o.put("posMs", (long) positionMs);
            JSONArray bins = new JSONArray();
            for (int i = 0; i < cnt; i++) {
                JSONArray pair = new JSONArray();
                pair.put(ts[i]);
                pair.put(vs[i]);
                bins.put(pair);
            }
            o.put("bins", bins);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }
    /* fork: downmix 3/4/5/6(5.1)/7(6.1)/8(7.1) decoded PCM to 2ch Stereo when headphones are the active output —
       pass 1ch/2ch (mono/stereo) and any unsupported PCM format straight through instead of throwing ConfigurationException */
    private static final class SafeStereoDownmixer implements androidx.media3.common.audio.AudioProcessor {
        private final android.content.Context ctx;
        private final androidx.media3.common.audio.ChannelMixingAudioProcessor inner = new androidx.media3.common.audio.ChannelMixingAudioProcessor();
        private boolean active = false;
        SafeStereoDownmixer(android.content.Context ctx) {
            this.ctx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(3, 2, new float[] {
                0.6f, 0f,  0f, 0.6f,  0.42f, 0.42f
            }));
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(4, 2, new float[] {
                0.5f, 0f,  0f, 0.5f,  0.5f, 0f,  0f, 0.5f
            }));
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(5, 2, new float[] {
                0.5f, 0f,  0f, 0.5f,  0.354f, 0.354f,  0.354f, 0f,  0f, 0.354f
            }));
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(6, 2, new float[] {
                0.5f, 0f,  0f, 0.5f,  0.354f, 0.354f,  0f, 0f,  0.354f, 0f,  0f, 0.354f
            }));
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(7, 2, new float[] {
                0.45f, 0f,  0f, 0.45f,  0.32f, 0.32f,  0f, 0f,  0.32f, 0.32f,  0.32f, 0f,  0f, 0.32f
            }));
            inner.putChannelMixingMatrix(new androidx.media3.common.audio.ChannelMixingMatrix(8, 2, new float[] {
                0.45f, 0f,  0f, 0.45f,  0.32f, 0.32f,  0f, 0f,  0.32f, 0f,  0f, 0.32f,  0.32f, 0f,  0f, 0.32f
            }));
        }
        @Override public AudioFormat configure(AudioFormat inputAudioFormat) {
            if (!AudioRouter.getCached(ctx).isHeadphones || inputAudioFormat.channelCount <= 2) {
                active = false;
                return AudioFormat.NOT_SET;
            }
            try {
                AudioFormat out = inner.configure(inputAudioFormat);
                active = !AudioFormat.NOT_SET.equals(out);
                return out;
            } catch (UnhandledAudioFormatException e) {
                active = false;
                return AudioFormat.NOT_SET;
            }
        }
        @Override public boolean isActive() { return active && inner.isActive(); }
        @Override public void queueInput(java.nio.ByteBuffer inputBuffer) { if (active) inner.queueInput(inputBuffer); }
        @Override public void queueEndOfStream() { if (active) inner.queueEndOfStream(); }
        @Override public java.nio.ByteBuffer getOutput() { return active ? inner.getOutput() : EMPTY_BUFFER; }
        @Override public boolean isEnded() { return !active || inner.isEnded(); }
        @Override public void flush() { if (active) inner.flush(); }
        @Override public void reset() { active = false; inner.reset(); }
    }
    private static boolean isDvProfile7(Format f) {
        if (f == null || !MimeTypes.VIDEO_DOLBY_VISION.equals(f.sampleMimeType)) return false;
        if (f.codecs == null || !f.codecs.matches("(?i)^dv[ha][e1v]\\.0?7(\\b|\\.).*")) return false;
        return f.colorInfo == null || f.colorInfo.colorTransfer != C.COLOR_TRANSFER_SDR;
    }

    /* Media3 finds an HEVC decoder by itself for Profile 4 and 8, never for Profile 7: without a Dolby Vision
       decoder (most phones) the picture was left out and only the sound played. Any Dolby Vision decoder keeps
       the native path, whatever profiles it lists: the list is not proof that Profile 7 fails, and onPlayerError covers one
       that will not start. */
    private boolean hasDolbyVisionDecoder() {
        Boolean known = dvDecoderPresent;
        if (known != null) return known;
        try {
            known = !androidx.media3.exoplayer.mediacodec.MediaCodecUtil
                .getDecoderInfos(MimeTypes.VIDEO_DOLBY_VISION, false, false).isEmpty();
        } catch (androidx.media3.exoplayer.mediacodec.MediaCodecUtil.DecoderQueryException e) {
            return true;   // unknown: as before, asked again next time
        }
        dvDecoderPresent = known;
        VodTrace.log("EXO", "dolbyVisionDecoder=" + known);
        return known;
    }

    private boolean usesP7BaseLayer(Format f) {
        return isDvProfile7(f) && (dvP7Fallback || dvP7Failed || !hasDolbyVisionDecoder());
    }

    private Format effectiveVideoFormat(Format f) {
        if (usesP7BaseLayer(f)) {
            return f.buildUpon()
                .setSampleMimeType(MimeTypes.VIDEO_H265)
                .setCodecs(null)
                .build();
        }
        return f;
    }

    int toneSession() {
        SdrOutput g = sdrOutput;
        return g != null && g.configured && g.usesRgb() ? g.session : 0;
    }

    boolean isNativeHdr() {
        if (exo == null) return false;
        if (sdrOutput != null && sdrOutput.configured) return false;
        Format v = exo.getVideoFormat();
        if (v == null) return false;
        boolean isDv = MimeTypes.VIDEO_DOLBY_VISION.equals(v.sampleMimeType)
            || (v.codecs != null && v.codecs.matches("(?i)^dv(h|a)[e1v].*"));
        if (isDv) return true;
        return v.colorInfo != null
            && (v.colorInfo.colorTransfer == C.COLOR_TRANSFER_ST2084
                || v.colorInfo.colorTransfer == C.COLOR_TRANSFER_HLG);
    }

    boolean adjustTone(int session, String values) {
        SdrOutput g = sdrOutput;
        if (g == null || session != g.session || !g.configured || !g.usesRgb()) return false;
        g.controls = ToneSettings.parse(values);
        return true;
    }

    private String sdrStatus() {
        if (sdrOutput == null || !sdrOutput.configured) return "Native (SDR skipped: " + (bypassReason.isEmpty() ? "pending" : bypassReason) + ")";
        if (!sdrFirstFrame) return "Starting SDR conversion";
        SdrWindow w = sdrOutput.window;
        String bitTag = w.shortBitTag();
        String passTag = "passthrough".equals(w.pathKind) ? " passthrough" : "";
        String color = w.wide
            ? SdrWindow.modeLabel(w.mode) + (bitTag.isEmpty() ? "" : " " + bitTag) + passTag
            : "BT.709 " + (bitTag.isEmpty() ? "8b" : bitTag);
        return "SDR " + color + " (" + sdrOutput.path() + ", " + sdrOutput.input + ")";
    }

    private android.view.SurfaceView surfaceView() {
        View v = view == null ? null : view.getVideoSurfaceView();
        return v instanceof android.view.SurfaceView ? (android.view.SurfaceView) v : null;
    }

    private void resetBufferSize() {
        if (!fixedUhd) return;
        fixedUhd = false;
        android.view.SurfaceView v = surfaceView();
        if (v != null) v.getHolder().setSizeFromLayout();
        VodTrace.log("SDR", "surface_reset layout");
    }

    private void resetWindowColorMode() {
        if (!wcgWinApplied) return;
        wcgWinApplied = false;
        try {
            if (act.getWindow() != null) {
                act.getWindow().setColorMode(savedWinColorMode);
                VodTrace.log("SDR", "win_color_reset mode=" + savedWinColorMode);
            }
        } catch (RuntimeException e) {
            VodTrace.log("SDR", "win_color_reset_err " + e.getClass().getSimpleName());
        }
    }

    private void applyWindowColorMode(boolean eligible) {
        // Only apply COLOR_MODE_WIDE_COLOR_GAMUT for Display-P3 Wide SDR.
        // Untagged BT.2020 SDR passthrough must keep Window ColorMode at Default so SurfaceFlinger
        // passes raw BT.2020 pixels 1:1 untouched instead of treating tag=0 as sRGB and clamping.
        boolean wcgAllowed = requestGamut == SdrWindow.GAMUT_DISPLAY_P3;
        if (!sdrRequested || !requestWide || !requestWcgWin || !eligible || !wcgAllowed) {
            if (sdrRequested && requestWide && requestWcgWin && eligible && !wcgAllowed) {
                VodTrace.log("SDR", "win_color_skip bt2020_keeps_default_window");
            }
            resetWindowColorMode();
            return;
        }
        android.view.Display d = act.getWindowManager().getDefaultDisplay();
        boolean isWideDisplay = d != null && d.isWideColorGamut();
        if (!isWideDisplay) {
            resetWindowColorMode();
            VodTrace.log("SDR", "win_color_skip display_not_wide_gamut");
            return;
        }
        if (wcgWinApplied) return;
        try {
            android.view.Window win = act.getWindow();
            if (win == null) return;
            savedWinColorMode = win.getColorMode();
            win.setColorMode(android.content.pm.ActivityInfo.COLOR_MODE_WIDE_COLOR_GAMUT);
            wcgWinApplied = true;
            VodTrace.log("SDR", "win_color_set old=" + savedWinColorMode + " now=" + win.getColorMode()
                    + " isWideDisplay=true hdmi=unverified");
        } catch (RuntimeException e) {
            VodTrace.log("SDR", "win_color_err " + e.getClass().getSimpleName());
        }
    }

    private void selectBufferSize(Format f) {
        if (!sdrRequested || sdrOutput == null || f == null) return;
        boolean accepts = sdrOutput.accepts(f);
        applyWindowColorMode(accepts);
        if (!requestUhd) return;
        android.view.SurfaceView v = surfaceView();
        android.view.Display d = v != null && v.getDisplay() != null ? v.getDisplay() : act.getWindowManager().getDefaultDisplay();
        android.view.Display.Mode mode = d == null ? null : d.getMode();
        boolean is4kInput = SdrOutput.isUhdInput(f.width, f.height);
        boolean is4kMode = mode != null && Math.max(mode.getPhysicalWidth(), mode.getPhysicalHeight()) >= 3840
                && Math.min(mode.getPhysicalWidth(), mode.getPhysicalHeight()) >= 2160;
        if (!accepts || !is4kInput || !is4kMode || v == null) {
            resetBufferSize();
            VodTrace.log("SDR", "surface_layout input=" + f.width + "x" + f.height
                    + " accepts=" + accepts + " is4kIn=" + is4kInput + " is4kMode=" + is4kMode
                    + " display=" + displayBrief());
            return;
        }
        if (fixedUhd) return;
        try {
            // Change only the backing buffer. UI and overlay layout coordinates remain 1920x1080.
            v.getHolder().setFixedSize(3840, 2160);
            fixedUhd = true;
            VodTrace.log("SDR", "surface_request=3840x2160 input=" + f.width + "x" + f.height
                    + " layout=" + v.getWidth() + "x" + v.getHeight()
                    + " display=" + displayBrief());
        } catch (RuntimeException e) {
            VodTrace.log("SDR", "surface_request_failed " + e.getClass().getSimpleName());
        }
    }

    private String bufferSize() {
        android.view.SurfaceView v = surfaceView();
        if (v == null) return "unknown";
        android.graphics.Rect r = v.getHolder().getSurfaceFrame();
        return r.width() + "x" + r.height();
    }

    private static int processPssMiB() {
        try {
            android.os.Debug.MemoryInfo mi = new android.os.Debug.MemoryInfo();
            android.os.Debug.getMemoryInfo(mi);
            return mi.getTotalPss() >> 10;
        } catch (Throwable ignored) {
            return -1;
        }
    }

    private void traceOutput(String phase) {
        if (exo == null || !sdrRequested || sdrOutput == null || url == null) return;
        try {
            DecoderCounters dc = exo.getVideoDecoderCounters();
            if (dc != null) dc.ensureUpdated();
            int rendered = dc == null ? 0 : dc.renderedOutputBufferCount;
            int dropped = dc == null ? 0 : dc.droppedBufferCount;
            Runtime rt = Runtime.getRuntime();
            android.view.SurfaceView v = surfaceView();
            VodTrace.log("SDR", phase + " posMs=" + exo.getCurrentPosition()
                    + " output=" + sdrStatus()
                    + " " + sdrOutput.controls
                    + (sdrOutput.timing == null ? "" : " " + sdrOutput.timing.summary())
                    + " req4k=" + requestUhd + " reqWide=" + requestWide + " reqWcgWin=" + requestWcgWin
                    + " fixed=" + fixedUhd + " wcgApplied=" + wcgWinApplied
                    + " holder=" + bufferSize()
                    + (v == null ? "" : " view=" + v.getWidth() + "x" + v.getHeight())
                    + (sdrOutput.configured ? " " + sdrOutput.window.description() : " path=native")
                    + " display=" + displayBrief()
                    + " rendered=" + rendered + " drops=" + dropped
                    + " interval=" + (rendered - traceFrames) + "/" + (dropped - traceDrops)
                    + " bufferedMs=" + exo.getTotalBufferedDuration()
                    + " javaMiB=" + ((rt.totalMemory() - rt.freeMemory()) >> 20)
                    + " nativeMiB=" + (android.os.Debug.getNativeHeapAllocatedSize() >> 20)
                    + " pssMiB=" + processPssMiB()
                    + " hdmi=unverified");
            traceFrames = rendered;
            traceDrops = dropped;
        } catch (RuntimeException e) {
            VodTrace.log("SDR", "output_trace_error " + e.getClass().getSimpleName());
        }
    }

    private long elapsedMs() {
        long t0 = openMonoMs;
        return t0 > 0L ? (android.os.SystemClock.elapsedRealtime() - t0) : 0L;
    }

    private static String colorSummary(androidx.media3.common.ColorInfo ci) {
        if (ci == null) return "null";
        String sp = ci.colorSpace == C.COLOR_SPACE_BT2020 ? "BT2020"
            : ci.colorSpace == C.COLOR_SPACE_BT709 ? "BT709"
            : ci.colorSpace == C.COLOR_SPACE_BT601 ? "BT601"
            : String.valueOf(ci.colorSpace);
        String rg = ci.colorRange == C.COLOR_RANGE_LIMITED ? "LIM"
            : ci.colorRange == C.COLOR_RANGE_FULL ? "FULL"
            : String.valueOf(ci.colorRange);
        String tr = ci.colorTransfer == C.COLOR_TRANSFER_ST2084 ? "PQ(ST2084)"
            : ci.colorTransfer == C.COLOR_TRANSFER_HLG ? "HLG"
            : ci.colorTransfer == C.COLOR_TRANSFER_SDR ? "SDR"
            : ci.colorTransfer == C.COLOR_TRANSFER_GAMMA_2_2 ? "G2.2"
            : ci.colorTransfer == C.COLOR_TRANSFER_SRGB ? "SRGB"
            : ci.colorTransfer == C.COLOR_TRANSFER_LINEAR ? "LIN"
            : String.valueOf(ci.colorTransfer);
        return sp + "/" + rg + "/" + tr
            + "/bit=" + ci.lumaBitdepth + "," + ci.chromaBitdepth
            + "/hdrStatic=" + (ci.hdrStaticInfo != null ? (ci.hdrStaticInfo.length + "B") : "no");
    }

    private static String formatSummary(Format f) {
        if (f == null) return "null";
        return "mime=" + f.sampleMimeType
            + " codecs=" + f.codecs
            + " " + f.width + "x" + f.height
            + " fps=" + String.format(java.util.Locale.US, "%.2f", f.frameRate)
            + " color={" + colorSummary(f.colorInfo) + "}";
    }

    private static int colorKey(android.media.MediaFormat mf, String key) {
        try { return mf.getInteger(key, Format.NO_VALUE); }
        catch (RuntimeException ignored) { return Format.NO_VALUE; }
    }

    private static String mediaFormatSummary(android.media.MediaFormat mf) {
        if (mf == null) return "null";
        StringBuilder sb = new StringBuilder();
        try { if (mf.containsKey(android.media.MediaFormat.KEY_MIME)) sb.append("mime=").append(mf.getString(android.media.MediaFormat.KEY_MIME)); } catch (Throwable ignored) {}
        try { if (mf.containsKey(android.media.MediaFormat.KEY_COLOR_STANDARD)) sb.append(" cs=").append(mf.getInteger(android.media.MediaFormat.KEY_COLOR_STANDARD)); } catch (Throwable ignored) {}
        try { if (mf.containsKey(android.media.MediaFormat.KEY_COLOR_TRANSFER)) sb.append(" ct=").append(mf.getInteger(android.media.MediaFormat.KEY_COLOR_TRANSFER)); } catch (Throwable ignored) {}
        try { if (mf.containsKey(android.media.MediaFormat.KEY_COLOR_RANGE)) sb.append(" cr=").append(mf.getInteger(android.media.MediaFormat.KEY_COLOR_RANGE)); } catch (Throwable ignored) {}
        try { if (mf.containsKey(android.media.MediaFormat.KEY_PROFILE)) sb.append(" prof=").append(mf.getInteger(android.media.MediaFormat.KEY_PROFILE)); } catch (Throwable ignored) {}
        try { if (mf.containsKey(android.media.MediaFormat.KEY_LEVEL)) sb.append(" lvl=").append(mf.getInteger(android.media.MediaFormat.KEY_LEVEL)); } catch (Throwable ignored) {}
        try { sb.append(" hdrStatic=").append(mf.containsKey(android.media.MediaFormat.KEY_HDR_STATIC_INFO)); } catch (Throwable ignored) {}
        try { if (mf.containsKey("hdr10-plus-info")) sb.append(" hdr10Plus=true"); } catch (Throwable ignored) {}
        return sb.toString().trim();
    }

    private String displayBrief() {
        try {
            android.view.Display d = act.getWindowManager().getDefaultDisplay();
            android.view.Display.Mode m = d != null ? d.getMode() : null;
            String modeStr = m != null
                ? (m.getPhysicalWidth() + "x" + m.getPhysicalHeight() + "@" + String.format(java.util.Locale.US, "%.2f", m.getRefreshRate()) + "Hz")
                : "?";
            boolean hdr = d != null && d.isHdr();
            int cm = act.getWindow() != null ? act.getWindow().getColorMode() : -1;
            String cmStr = cm == android.content.pm.ActivityInfo.COLOR_MODE_HDR ? "HDR"
                : cm == android.content.pm.ActivityInfo.COLOR_MODE_WIDE_COLOR_GAMUT ? "WIDE_GAMUT"
                : cm == android.content.pm.ActivityInfo.COLOR_MODE_DEFAULT ? "DEFAULT"
                : String.valueOf(cm);
            return modeStr + " isHdr=" + hdr + " winColor=" + cmStr;
        } catch (Throwable t) {
            return "err";
        }
    }

    private final class DvFallbackVideoRenderer extends androidx.media3.exoplayer.video.MediaCodecVideoRenderer {
        private final SdrOutput output;
        private final VideoSelector owner = selector;
        DvFallbackVideoRenderer(
            android.content.Context context,
            androidx.media3.exoplayer.mediacodec.MediaCodecAdapter.Factory codecAdapterFactory,
            androidx.media3.exoplayer.mediacodec.MediaCodecSelector mediaCodecSelector,
            long allowedJoiningTimeMs,
            boolean enableDecoderFallback,
            Handler eventHandler,
            androidx.media3.exoplayer.video.VideoRendererEventListener eventListener,
            int maxDroppedFramesToNotify, SdrOutput output) {
            super(context, codecAdapterFactory, mediaCodecSelector, allowedJoiningTimeMs,
                  enableDecoderFallback, eventHandler, eventListener, maxDroppedFramesToNotify,
                  30f, output == null ? null : output.sink);
            this.output = output;
            if (output != null) output.renderer = this;
        }
        private Format routed(Format format) {
            return output == null ? effectiveVideoFormat(format) : output.baseLayer(format);
        }
        @Override protected void onReadyToInitializeCodec(Format format) throws androidx.media3.exoplayer.ExoPlaybackException {
            if (output != null && !output.accepts(format)) {
                throw createRendererException(new IllegalArgumentException("SDR input changed"), format,
                    PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED);
            }
            if (output != null) output.selectPath();
            super.onReadyToInitializeCodec(output == null ? routed(format) : output.graphInput(routed(format)));
            if (output != null) {
                output.input = MimeTypes.VIDEO_DOLBY_VISION.equals(format.sampleMimeType) ? "DV base layer" : "HDR10";
                output.configured = true;
                VodTrace.log("SDR", "graph_ready path=" + output.path() + " input=" + formatSummary(format)
                    + " req4k=" + requestUhd + " reqGamut=" + SdrWindow.gamutName(requestGamut)
                    + " reqWide=" + requestWide + " reqWcgWin=" + requestWcgWin);
            }
        }
        private Format probe;
        private int probeSamples;
        @Override protected androidx.media3.exoplayer.DecoderReuseEvaluation onInputFormatChanged(
                androidx.media3.exoplayer.FormatHolder holder) throws androidx.media3.exoplayer.ExoPlaybackException {
            if (output != null && output.timing != null) {
                Format f = holder.format;
                output.timing.format(f != null && f.drmInitData == null && f.cryptoType == C.CRYPTO_TYPE_NONE
                        && MimeTypes.VIDEO_DOLBY_VISION.equals(f.sampleMimeType) && f.codecs != null
                        && f.codecs.matches("(?i)^(dvhe|dvh1|hev1|hvc1)[.]0?8([.].*)?$") && output.accepts(f));
            }
            probe = null;
            SdrOutput graph = sdrOutput;
            if (output == null && owner == selector && graph != null && holder.format != null
                    && graph.evidence.needsSample(holder.format)) {
                probe = holder.format;
                probeSamples = 2;
            }
            return super.onInputFormatChanged(holder);
        }

        @Override protected void onPositionReset(long positionUs, boolean joining)
                throws androidx.media3.exoplayer.ExoPlaybackException {
            if (output != null && output.timing != null) output.timing.flush();
            super.onPositionReset(positionUs, joining);
        }

        @Override protected void onQueueInputBuffer(androidx.media3.decoder.DecoderInputBuffer buffer)
                throws androidx.media3.exoplayer.ExoPlaybackException {
            super.onQueueInputBuffer(buffer);
            if (output != null && output.timing != null && buffer.data != null && !buffer.isEncrypted()
                    && getCodecInfo() != null && !getCodecInfo().secure) {
                output.timing.observe(buffer.data, buffer.timeUs + getBufferTimestampAdjustmentUs());
            }
            SdrOutput graph = sdrOutput;
            if (probe == null || owner != selector || graph == null || buffer.isEncrypted()
                    || buffer.data == null || !buffer.isKeyFrame()) return;
            if (graph.evidence.sample(probe, buffer.data)) {
                reselect(graph, "in-band SPS");
                probe = null;
            } else if (--probeSamples <= 0 || !graph.evidence.needsSample(probe)) {
                VodTrace.log("SDR", "in-band result=" + graph.evidence.get(probe).reason);
                probe = null;
            }
        }

        private void reselect(SdrOutput graph, String source) {
            ui.post(() -> {
                if (owner != selector || graph != sdrOutput || exo == null || url == null) return;
                VodTrace.log("SDR", source + " PQ confirmed; reselect once");
                owner.recheck();
            });
        }

        @Override protected void onOutputFormatChanged(Format format, android.media.MediaFormat mediaFormat) {
            SdrOutput graph = sdrOutput;
            if (sdrRequested && owner == selector && graph != null) {
                VodTrace.log("SDR", "decoder_output graph=" + (output != null)
                    + " " + mediaFormatSummary(mediaFormat));
                if (output == null && mediaFormat != null && graph.evidence.get(format).canProbe) {
                    int space = colorKey(mediaFormat, android.media.MediaFormat.KEY_COLOR_STANDARD);
                    int transfer = colorKey(mediaFormat, android.media.MediaFormat.KEY_COLOR_TRANSFER);
                    int range = colorKey(mediaFormat, android.media.MediaFormat.KEY_COLOR_RANGE);
                    if (graph.evidence.confirm(format, space, transfer, range)) {
                        reselect(graph, "decoder");
                    }
                }
            }
            // The graph registers its input separately from decoder configuration.
            super.onOutputFormatChanged(output == null ? format : output.graphInput(routed(format)), mediaFormat);
        }
        @Override protected void onRelease() {
            try { super.onRelease(); }
            finally { if (output != null) output.sink.release(); }
        }
        @Override protected int supportsFormat(
            androidx.media3.exoplayer.mediacodec.MediaCodecSelector mediaCodecSelector,
            Format format) throws androidx.media3.exoplayer.mediacodec.MediaCodecUtil.DecoderQueryException {
            if (output != null && !output.accepts(format)) {
                return androidx.media3.exoplayer.RendererCapabilities.create(C.FORMAT_UNSUPPORTED_TYPE);
            }
            return super.supportsFormat(mediaCodecSelector, routed(format));
        }
        @Override protected List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> getDecoderInfos(
            androidx.media3.exoplayer.mediacodec.MediaCodecSelector mediaCodecSelector,
            Format format,
            boolean requiresSecureDecoder) throws androidx.media3.exoplayer.mediacodec.MediaCodecUtil.DecoderQueryException {
            Format eff = routed(format);
            List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> list = super.getDecoderInfos(mediaCodecSelector, eff, requiresSecureDecoder);
            String key = (format != null ? (format.sampleMimeType + "|" + format.codecs) : "null") + "|" + eff.sampleMimeType + "|" + dvP7Fallback + "|" + requiresSecureDecoder;
            if (!key.equals(lastLoggedDecoderKey)) {
                lastLoggedDecoderKey = key;
                StringBuilder names = new StringBuilder("[");
                if (list != null) {
                    for (int i = 0; i < Math.min(list.size(), 6); i++) {
                        if (i > 0) names.append(",");
                        names.append(list.get(i).name);
                    }
                }
                names.append("]");
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms getDecoderInfos isDvP7=" + isDvProfile7(format)
                    + " dvP7Fallback=" + dvP7Fallback
                    + " orig=[" + formatSummary(format) + "]"
                    + " eff=[" + formatSummary(eff) + "]"
                    + " decoders=" + names);
            }
            return list;
        }
        @Override protected androidx.media3.exoplayer.mediacodec.MediaCodecAdapter.Configuration getMediaCodecConfiguration(
            androidx.media3.exoplayer.mediacodec.MediaCodecInfo codecInfo,
            Format format,
            android.media.MediaCrypto crypto,
            float codecOperatingRate) {
            Format eff = routed(format);
            androidx.media3.exoplayer.mediacodec.MediaCodecAdapter.Configuration cfg =
                super.getMediaCodecConfiguration(codecInfo, eff, crypto, codecOperatingRate);
            VodTrace.log("EXO", "t+" + elapsedMs() + "ms codecCfg codec=" + (codecInfo != null ? codecInfo.name : "null")
                + " codecMime=" + (codecInfo != null ? codecInfo.mimeType : "null")
                + " dvP7Fallback=" + dvP7Fallback
                + " eff=[" + formatSummary(eff) + "]"
                + " mf=[" + mediaFormatSummary(cfg != null ? cfg.mediaFormat : null) + "]");
            return cfg;
        }
        @Override protected androidx.media3.exoplayer.DecoderReuseEvaluation canReuseCodec(
            androidx.media3.exoplayer.mediacodec.MediaCodecInfo codecInfo,
            Format oldFormat,
            Format newFormat) {
            if (output != null && !output.accepts(newFormat)) {
                return new androidx.media3.exoplayer.DecoderReuseEvaluation(codecInfo.name, oldFormat, newFormat,
                    androidx.media3.exoplayer.DecoderReuseEvaluation.REUSE_RESULT_NO,
                    androidx.media3.exoplayer.DecoderReuseEvaluation.DISCARD_REASON_VIDEO_COLOR_INFO_CHANGED);
            }
            return super.canReuseCodec(codecInfo, routed(oldFormat), routed(newFormat));
        }
    }

    private final class SyncedRenderers extends DefaultRenderersFactory {
        SyncedRenderers(android.content.Context c) { super(c); }
        @Override protected void buildVideoRenderers(
            android.content.Context context,
            int extensionRendererMode,
            androidx.media3.exoplayer.mediacodec.MediaCodecSelector mediaCodecSelector,
            boolean enableDecoderFallback,
            Handler eventHandler,
            androidx.media3.exoplayer.video.VideoRendererEventListener eventListener,
            long allowedVideoJoiningTimeMs,
            ArrayList<androidx.media3.exoplayer.Renderer> out) {
            int startIndex = out.size();
            super.buildVideoRenderers(
                context, extensionRendererMode, mediaCodecSelector, enableDecoderFallback,
                eventHandler, eventListener, allowedVideoJoiningTimeMs, out);
            for (int i = startIndex; i < out.size(); i++) {
                if (out.get(i).getClass() == androidx.media3.exoplayer.video.MediaCodecVideoRenderer.class) {
                    out.set(i, new DvFallbackVideoRenderer(
                        context, getCodecAdapterFactory(), mediaCodecSelector,
                        allowedVideoJoiningTimeMs, enableDecoderFallback,
                        eventHandler, eventListener, MAX_DROPPED_VIDEO_FRAME_COUNT_TO_NOTIFY, null));
                    if (sdrRequested) {
                        // Media3 maps tracks to the first renderer with full support. All other
                        // tracks (including SDR and DV P5) go straight to the original renderer.
                        sdrOutput = new SdrOutput(context, allowedVideoJoiningTimeMs, requestGamut, tone);
                        out.add(i, new DvFallbackVideoRenderer(
                            context, getCodecAdapterFactory(), mediaCodecSelector,
                            allowedVideoJoiningTimeMs, enableDecoderFallback,
                            eventHandler, eventListener, MAX_DROPPED_VIDEO_FRAME_COUNT_TO_NOTIFY, sdrOutput));
                    }
                    break;
                }
            }
        }
        @Override protected androidx.media3.exoplayer.audio.AudioSink buildAudioSink(android.content.Context c, boolean floatOut, boolean params) {
            final android.content.Context ctx = c.getApplicationContext();
            // fork: zero-arg Builder() avoids registering AudioCapabilitiesReceiver(c), which otherwise overwrites DEFAULT_AUDIO_CAPABILITIES with HDMI surround
            androidx.media3.exoplayer.audio.DefaultAudioSink.Builder builder = AudioRouter.getCached(ctx).isHeadphones
                ? new androidx.media3.exoplayer.audio.DefaultAudioSink.Builder()
                    .setAudioCapabilities(androidx.media3.exoplayer.audio.AudioCapabilities.DEFAULT_AUDIO_CAPABILITIES)
                    .setAudioProcessors(new androidx.media3.common.audio.AudioProcessor[] { new SafeStereoDownmixer(ctx) })
                : new androidx.media3.exoplayer.audio.DefaultAudioSink.Builder(c);
            androidx.media3.exoplayer.audio.AudioSink sink = builder
                .setEnableFloatOutput(floatOut)
                .setEnableAudioTrackPlaybackParams(params)
                .setAudioTrackProvider((config, attrs, sessionId) -> {
                    android.media.AudioTrack track = androidx.media3.exoplayer.audio.DefaultAudioSink
                            .AudioTrackProvider.DEFAULT.getAudioTrack(config, attrs, sessionId);
                    audioTrack = new java.lang.ref.WeakReference<>(track);
                    return track;
                }).build();
            return new androidx.media3.exoplayer.audio.ForwardingAudioSink(sink) {
                private int curPcmEnc = C.ENCODING_INVALID;
                private int curChannels = 2;
                private boolean curIsRaw = false;
                @Override public void configure(Format inputFormat, int specifiedBufferSize, int[] outputChannels) throws ConfigurationException {
                    if (inputFormat != null) {
                        curIsRaw = MimeTypes.AUDIO_RAW.equals(inputFormat.sampleMimeType);
                        curPcmEnc = inputFormat.pcmEncoding;
                        curChannels = Math.max(1, inputFormat.channelCount);
                        vadPassthrough = !curIsRaw;
                    }
                    super.configure(inputFormat, specifiedBufferSize, outputChannels);
                }
                @Override public boolean handleBuffer(java.nio.ByteBuffer buffer, long presentationTimeUs, int encodedAccessUnitCount) throws InitializationException, WriteException {
                    if (curIsRaw) vadTapPcm(buffer, presentationTimeUs, curPcmEnc, curChannels);
                    return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount);
                }
                @Override public boolean supportsFormat(Format format) {
                    if (format != null && !MimeTypes.AUDIO_RAW.equals(format.sampleMimeType) && (AudioRouter.getCached(ctx).isHeadphones || forcePcmDecode)) return false;
                    return super.supportsFormat(format);
                }
                @Override public int getFormatSupport(Format format) {
                    if (format != null && !MimeTypes.AUDIO_RAW.equals(format.sampleMimeType) && (AudioRouter.getCached(ctx).isHeadphones || forcePcmDecode)) return androidx.media3.exoplayer.audio.AudioSink.SINK_FORMAT_UNSUPPORTED;
                    return super.getFormatSupport(format);
                }
                @Override public androidx.media3.exoplayer.audio.AudioOffloadSupport getFormatOffloadSupport(Format format) {
                    if (AudioRouter.getCached(ctx).isHeadphones || forcePcmDecode) return androidx.media3.exoplayer.audio.AudioOffloadSupport.DEFAULT_UNSUPPORTED;
                    return super.getFormatOffloadSupport(format);
                }
                @Override public long getCurrentPositionUs(boolean sourceEnded) {
                    long p = super.getCurrentPositionUs(sourceEnded);
                    return p == androidx.media3.exoplayer.audio.AudioSink.CURRENT_POSITION_NOT_SET ? p : Math.max(0, p + audioOffsetUs);
                }
            };
        }
    }

    private final Runnable pipChanged;

    Player(Activity act, FrameLayout root, Runnable pipChanged) {
        this.act = act;
        this.root = root;
        this.pipChanged = pipChanged;
    }

    // Called on the activity thread. Audio-only streams and paused or ended
    // playback must not leave an automatic video window behind on Home.
    androidx.media3.common.VideoSize playingVideo() {
        if (exo == null || !exo.isPlaying() || suspended) return null;
        androidx.media3.common.VideoSize size = exo.getVideoSize();
        return size.width > 0 && size.height > 0 ? size : null;
    }

    /* 4K first only where it can be shown and decoded: a 4K mode on the screen and a decoder for HEVC 2160p at 50
       frames a second (a Fire TV Stick on an HD TV, or an older box, gets the FHD version of a channel first) */
    static boolean canUhd(Activity a) {
        try {
            if (android.os.Build.VERSION.SDK_INT < 23) return false;
            boolean panel = false;
            android.view.Display d = a.getWindowManager().getDefaultDisplay();
            for (android.view.Display.Mode m : d.getSupportedModes()) if (Math.max(m.getPhysicalWidth(), m.getPhysicalHeight()) >= 3840) panel = true;
            if (!panel) return false;
            for (android.media.MediaCodecInfo i : new android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
                if (i.isEncoder()) continue;
                for (String t : i.getSupportedTypes()) {
                    if (!"video/hevc".equalsIgnoreCase(t)) continue;
                    android.media.MediaCodecInfo.VideoCapabilities v = i.getCapabilitiesForType(t).getVideoCapabilities();
                    if (v != null && v.areSizeAndRateSupported(3840, 2160, 50)) return true;
                }
            }
        } catch (Exception e) { /* unknown: FHD first */ }
        return false;
    }

    void attach(WebView web) {
        this.web = web;
        view = new PlayerView(act);
        view.setUseController(false);
        view.setShutterBackgroundColor(Color.BLACK);
        view.setKeepContentOnPlayerReset(false);
        view.setFocusable(false);
        if (view.getSubtitleView() != null) view.getSubtitleView().setVisibility(View.GONE);   // the app draws them
        view.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        view.setVisibility(View.GONE);
        root.addView(view, 0, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    private void ensure() {
        if (exo != null) return;
        AudioRouter.Profile prof = AudioRouter.refresh(act);
        lastIsHeadphones = prof.isHeadphones;
        audioTrack.clear();
        if (audioListener == null) {
            audioListener = AudioRouter.registerListener(act, () -> ui.post(this::onAudioRouteChanged));
        }
        selector = new VideoSelector(act);
        // IPTV MPEG-TS streams: keyframes not always marked, access units to be found
        DefaultExtractorsFactory ex = new DefaultExtractorsFactory()
            .setTsExtractorFlags(DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES | DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS);
        http = new DefaultHttpDataSource.Factory()
            .setUserAgent(UA).setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(15000).setReadTimeoutMs(20000);
        /* The video kept ahead: ExoPlayer's own limit is about 140 MB, taken from what the app may use. On a device with
           little memory (a Fire TV Stick lets an app use 256 MB or less) that alone, with a guide or a playlist, was
           enough to close the app: a quarter of what the app may use instead, 16 to 128 MB (about 20 s of 4K at 256 MB). */
        android.app.ActivityManager am = (android.app.ActivityManager) act.getSystemService(android.content.Context.ACTIVITY_SERVICE);
        long heapMb = am != null ? am.getLargeMemoryClass() : 256;
        long totalMb = 0;
        if (am != null) {
            android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            totalMb = mi.totalMem >> 20;
        }
        boolean highRam = !Crash.small(act) && totalMb >= 3000;
        long maxBuf = Crash.small(act) ? (32L << 20) : (highRam ? (200L << 20) : (128L << 20));
        long heapShare = highRam ? ((heapMb << 20) / 3) : ((heapMb << 20) / 4);
        int bufferBytes = (int) Math.max(16L << 20, Math.min(maxBuf, heapShare));
        DefaultLoadControl load = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(15000, 50000, 1000, 2500)
            .setTargetBufferBytes(bufferBytes).build();
        meter = new DefaultBandwidthMeter.Builder(act).build();
        exo = new ExoPlayer.Builder(act, new SyncedRenderers(act).setEnableDecoderFallback(true).setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON))
            // Only the main player owns audio focus. Multiview tiles are silent.
            .setAudioAttributes(AudioAttributes.DEFAULT, !suspended)
            .setTrackSelector(selector)
            .setBandwidthMeter(meter)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(http, ex))
            .setLoadControl(load)
            .build();
        applyExoAfrStrategy();
        exo.addAnalyticsListener(new androidx.media3.exoplayer.analytics.AnalyticsListener() {
            @Override public void onAudioPositionAdvancing(EventTime time, long startMs) {
                traceAudio("advancing");
            }
            @Override public void onAudioDecoderInitialized(EventTime time, String name, long startMs, long durationMs) {
                VodTrace.log("AUDIO", "decoder=" + name);
            }
            @Override public void onAudioSinkError(EventTime time, Exception error) {
                VodTrace.log("AUDIO", "sink_error=" + error.getClass().getSimpleName());
                traceAudio("sink_error");
            }
            @Override public void onVideoDecoderInitialized(EventTime eventTime, String decoderName, long initializedTimestampMs, long initializationDurationMs) {
                activeVideoDecoder = decoderName != null ? decoderName : "";
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms vdec=" + activeVideoDecoder + " initMs=" + initializationDurationMs + " dvP7Fallback=" + dvP7Fallback);
            }
            @Override public void onVideoInputFormatChanged(EventTime eventTime, Format format, androidx.media3.exoplayer.DecoderReuseEvaluation decoderReuseEvaluation) {
                if (sdrRequested && sdrOutput != null) {
                    HdrEvidence e = sdrOutput.evidence.get(format);
                    bypassReason = e.convert ? "renderer unavailable" : e.reason;
                    VodTrace.log("SDR", "decision=" + (e.convert ? "convert" : "native")
                        + " reason=" + e.reason + " csdCount=" + format.initializationData.size());
                }
                selectBufferSize(format);
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms videoInputFmt " + formatSummary(format));
            }
            @Override public void onVideoSizeChanged(EventTime eventTime, androidx.media3.common.VideoSize videoSize) {
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms videoSize " + videoSize.width + "x" + videoSize.height + " ratio=" + String.format(java.util.Locale.US, "%.3f", videoSize.pixelWidthHeightRatio));
            }
            @Override public void onRenderedFirstFrame(EventTime eventTime, Object output, long renderTimeMs) {
                sdrFirstFrame = true;
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms first_frame vdec=" + activeVideoDecoder + (sdrRequested ? " output=" + sdrStatus() : "") + " display=" + displayBrief());
            }
            @Override public void onVideoCodecError(EventTime eventTime, Exception videoCodecError) {
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms videoCodecError "
                    + (videoCodecError != null ? (videoCodecError.getClass().getSimpleName() + ": " + VodTrace.sanitize(videoCodecError.getMessage())) : "null"));
            }
            @Override public void onVideoDisabled(EventTime eventTime, DecoderCounters decoderCounters) {
                activeVideoDecoder = "";
            }
        });
        view.setPlayer(exo);
        exo.addListener(new androidx.media3.common.Player.Listener() {
            @Override public void onEvents(androidx.media3.common.Player source, androidx.media3.common.Player.Events events) {
                if (source == exo && events.containsAny(androidx.media3.common.Player.EVENT_IS_PLAYING_CHANGED,
                        androidx.media3.common.Player.EVENT_VIDEO_SIZE_CHANGED)) pipChanged.run();
            }
            @Override public void onPlayWhenReadyChanged(boolean play, int reason) {
                if (!play && reason == androidx.media3.common.Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS) {
                    wantPlay = false;
                    event("focuslost", null);
                }
            }
            @Override public void onPlaybackSuppressionReasonChanged(int reason) {
                event("focussuppressed", reason == androidx.media3.common.Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS ? "true" : "false");
            }
            @Override public void onPlaybackStateChanged(int s) {
                if (s == androidx.media3.common.Player.STATE_BUFFERING) event("buffering", "true");
                else if (s == androidx.media3.common.Player.STATE_READY) {
                    durationMs = exo.isCurrentMediaItemLive() || exo.getDuration() == C.TIME_UNSET ? 0 : exo.getDuration();
                    readTracks();
                    applySurfaceAfr();
                    if (!prepared) {
                        prepared = true;
                        readyMonoMs = android.os.SystemClock.elapsedRealtime();
                        VodTrace.log("EXO", "t+" + elapsedMs() + "ms ready vdec=" + activeVideoDecoder + " display=" + displayBrief());
                        applyPlayback();
                        event("prepared", null);
                    }
                    event("buffering", "false");
                } else if (s == androidx.media3.common.Player.STATE_ENDED) event("ended", null);
            }
            @Override public void onPlayerError(PlaybackException e) {
                // Automatic passthrough -> in-app PCM decode fallback (e.g. Atmos/DTS-HD over eARC failing to init AudioTrack)
                String codeName = e != null ? e.getErrorCodeName() : "";
                String causeStr = e != null && e.getCause() != null
                    ? (e.getCause().getClass().getSimpleName() + ": " + VodTrace.sanitize(e.getCause().getMessage()))
                    : "none";
                VodTrace.log("EXO", "t+" + elapsedMs() + "ms playerError code=" + codeName + " cause=" + causeStr + " forcePcm=" + forcePcmDecode);
                if (sdrRequested && codeName.contains("VIDEO_FRAME_PROCESS")) {
                    Throwable cause = e;
                    for (int i = 0; cause != null && i < 8; i++, cause = cause.getCause()) {
                        String detail = cause.getMessage();
                        if (detail != null && detail.contains("EXT_YUV_target")) {
                            VodTrace.log("SDR", "missing GL_EXT_YUV_target");
                            event("error", JSONObject.quote("SDR_NO_YUV_TARGET"));
                            return;
                        }
                        if (detail != null) VodTrace.log("SDR", cause.getClass().getSimpleName() + " " + VodTrace.sanitize(detail));
                    }
                }
                if (!forcePcmDecode && url != null && exo != null && codeName.contains("AUDIO_TRACK")) {
                    forcePcmDecode = true;
                    long resumePos = Math.max(0, exo.getCurrentPosition());
                    MediaItem.Builder b = new MediaItem.Builder().setUri(Uri.parse(url));
                    String l = url.toLowerCase();
                    if (l.contains(".m3u8") || l.contains("/hls/") || l.contains("format=m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8);
                    else if (l.contains(".mpd")) b.setMimeType(MimeTypes.APPLICATION_MPD);
                    if (resumePos > 0) exo.setMediaItem(b.build(), resumePos);
                    else exo.setMediaItem(b.build());
                    applyPlayback();
                    exo.prepare();
                    return;
                }
                // A Dolby Vision decoder that will not start on Profile 7: once more with the HDR10 base layer
                if (!sdrFirstFrame && url != null && exo != null && e instanceof androidx.media3.exoplayer.ExoPlaybackException
                        && (e.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
                            || e.errorCode == PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED
                            || e.errorCode == PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES)) {
                    Format failed = ((androidx.media3.exoplayer.ExoPlaybackException) e).rendererFormat;
                    if (isDvProfile7(failed) && !usesP7BaseLayer(failed)) {
                        dvP7Failed = true;
                        VodTrace.log("EXO", "t+" + elapsedMs() + "ms native P7 failed; retry with HDR10 base layer");
                        applyPlayback();
                        exo.prepare();   // the same item, where it was
                        return;
                    }
                }
                event("error", JSONObject.quote(codeName + (e != null && e.getCause() != null ? " " + e.getCause().getClass().getSimpleName() : "")));
            }
            @Override public void onSurfaceSizeChanged(int width, int height) {
                if (sdrRequested) {
                    VodTrace.log("SDR", "surface_changed=" + width + "x" + height
                        + " fixed=" + fixedUhd + " holder=" + bufferSize()
                        + " wcgApplied=" + wcgWinApplied);
                }
            }
            @Override public void onTracksChanged(Tracks t) {
                readTracks();
                if (sdrRequested) {
                    for (Tracks.Group group : t.getGroups()) {
                        if (group.getType() != C.TRACK_TYPE_VIDEO) continue;
                        for (int k = 0; k < group.length; k++) {
                            if (group.isTrackSelected(k)) {
                                selectBufferSize(group.getTrackFormat(k));
                                return;
                            }
                        }
                    }
                }
            }
            @Override public void onCues(CueGroup g) {
                StringBuilder b = new StringBuilder();
                for (Cue c : g.cues) if (c.text != null) { if (b.length() > 0) b.append("\n"); b.append(c.text); }
                event("subtitle", JSONObject.quote(b.toString()));
            }
            @Override public void onPositionDiscontinuity(androidx.media3.common.Player.PositionInfo a, androidx.media3.common.Player.PositionInfo b, int reason) {
                if (reason == androidx.media3.common.Player.DISCONTINUITY_REASON_SEEK && pendingSeek != 0) { event("seeked", String.valueOf(pendingSeek)); pendingSeek = 0; }
            }
        });
        ui.post(ticker);
    }

    /* The page hears the time twice a second while it plays.
       A picture that stays still while the sound goes on (a 4K stream a Fire TV Stick cannot keep up with: every
       frame comes too late and is dropped) is told to the page once, after 5 s: it takes a lower quality. */
    private int lastRendered = -1;
    private long lastFrameAt = 0;
    private boolean stallSaid = false;
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (exo != null) {
                positionMs = exo.getCurrentPosition();
                if (exo.isPlaying() && sdrOutput != null && sdrOutput.configured && !sdrFirstFrame) {
                    // Do not let audio timestamps mark a black GL output as successful video.
                    if (lastFrameAt == 0) lastFrameAt = android.os.SystemClock.elapsedRealtime();
                    else if (!stallSaid && android.os.SystemClock.elapsedRealtime() - lastFrameAt > 6000) {
                        stallSaid = true;
                        event("error", JSONObject.quote("SDR_NO_FRAME"));
                    }
                } else if (exo.isPlaying()) {
                    SdrOutput graph = sdrOutput;
                    if (graph != null && graph.configured && graph.usesRgb() && sdrFirstFrame
                            && view != null && view.getVideoSurfaceView() instanceof android.view.SurfaceView) {
                        android.view.SurfaceView surface = (android.view.SurfaceView) view.getVideoSurfaceView();
                        long sampleAt = (long) positionMs;
                        graph.check.poll(surface, ui, sampleAt,
                            () -> graph == sdrOutput && exo != null && prepared && wantPlay && url != null
                                && exo.isPlaying() && Math.abs(exo.getCurrentPosition() - sampleAt) < 2000
                                && surface.isShown() && surface.getHolder().getSurface().isValid(),
                            () -> event("error", JSONObject.quote("SDR_BLANK_OUTPUT")));
                    }
                    event("time", String.valueOf((long) positionMs));
                    DecoderCounters dc = exo.getVideoFormat() != null ? exo.getVideoDecoderCounters() : null;
                    if (dc != null) {
                        dc.ensureUpdated();
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (dc.renderedOutputBufferCount != lastRendered || lastFrameAt == 0) { lastRendered = dc.renderedOutputBufferCount; lastFrameAt = now; }
                        else if (!stallSaid && now - lastFrameAt > 5000) { stallSaid = true; event("videostall", String.valueOf(dc.droppedBufferCount)); }
                    }
                }
                if (prepared && !loggedPostReadyStats && readyMonoMs > 0L
                        && android.os.SystemClock.elapsedRealtime() - readyMonoMs >= 3000L) {
                    loggedPostReadyStats = true;
                    traceAudio("stats_3s");
                    traceOutput("stats_3s");
                    nextOutputTrace = android.os.SystemClock.elapsedRealtime() + 12000L;
                    readStats();
                    VodTrace.log("EXO", "t+" + elapsedMs() + "ms stats_3s " + statsJson + " display=" + displayBrief());
                }
                if (sdrRequested && prepared && loggedPostReadyStats && exo.isPlaying()
                        && android.os.SystemClock.elapsedRealtime() >= nextOutputTrace) {
                    traceOutput("playing");
                    nextOutputTrace = android.os.SystemClock.elapsedRealtime() + 30000L;
                }
                if (System.currentTimeMillis() - statsWanted < 4000) readStats();
            }
            ui.postDelayed(this, 500);
        }
    };
    private int pendingSeek = 0;

    private void event(String name, String arg) {
        if (web == null) return;
        final String js = "window.__aplEvent&&__aplEvent('" + name + "'" + (arg != null ? "," + arg : "") + ")";
        // the page of that moment: it may have been replaced in between (MainActivity.pageGone)
        ui.post(() -> { WebView w = web; if (w != null) w.evaluateJavascript(js, null); });
    }
    /* A new page after Android stopped the old one (MainActivity.pageGone); null while there is none */
    void page(WebView w) { web = w; }

    /* ---------- AVPlay's calls ---------- */
    // Call only on the UI thread. The experimental renderer owns a GL graph until release.
    private void discardPlaybackEngine() {
        ui.removeCallbacks(ticker);
        sdrOutput = null;
        sdrFirstFrame = false;
        lastRendered = -1;
        lastFrameAt = 0;
        stallSaid = false;
        if (view != null) view.setPlayer(null);
        if (exo != null) { exo.release(); exo = null; pipChanged.run(); }
        audioTrack.clear();
        resetBufferSize();
        resetWindowColorMode();
    }

    private void onAudioRouteChanged() {
        AudioRouter.Profile prof = AudioRouter.getCached(act);
        if (prof.isHeadphones == lastIsHeadphones) return;
        lastIsHeadphones = prof.isHeadphones;
        if (exo == null) return;
        String resumeUrl = url;
        long resumePos = Math.max(0, exo.getCurrentPosition());
        boolean resumePlay = wantPlay;
        boolean wasPrepared = prepared;
        discardPlaybackEngine();
        if (resumeUrl == null) return;
        ensure();
        url = resumeUrl;
        prepared = wasPrepared;
        wantPlay = resumePlay;
        MediaItem.Builder b = new MediaItem.Builder().setUri(Uri.parse(resumeUrl));
        String l = resumeUrl.toLowerCase();
        if (l.contains(".m3u8") || l.contains("/hls/") || l.contains("format=m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8);
        else if (l.contains(".mpd")) b.setMimeType(MimeTypes.APPLICATION_MPD);
        exo.setMediaItem(b.build());
        if (resumePos > 0) exo.seekTo(resumePos);
        applyPlayback();
        exo.prepare();
    }

    void setAfrMode(String mode) {
        String norm = "seamless".equals(mode) || "always".equals(mode) ? mode : "off";
        afrMode = norm;
        ui.post(() -> {
            applyExoAfrStrategy();
            if ("off".equals(norm)) resetSurfaceAfr();
            else applySurfaceAfr();
        });
    }

    void setDvP7Mode(String mode) {
        dvP7Fallback = "hdr10".equalsIgnoreCase(mode);
        VodTrace.log("EXO", "setDvP7Mode mode=" + mode + " dvP7Fallback=" + dvP7Fallback);
    }

    private void applyExoAfrStrategy() {
        if (exo == null) return;
        try {
            int strategy = "off".equals(afrMode)
                ? C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF
                : C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_ONLY_IF_SEAMLESS;
            exo.setVideoChangeFrameRateStrategy(strategy);
        } catch (Throwable ignored) {}
    }

    private void applySurfaceAfr() {
        if (exo == null || view == null || !"always".equals(afrMode)) return;
        if (android.os.Build.VERSION.SDK_INT < 30) return;
        Format v = exo.getVideoFormat();
        if (v == null || v.frameRate <= 1f) return;
        View sv = view.getVideoSurfaceView();
        if (!(sv instanceof android.view.SurfaceView)) return;
        android.view.Surface s = ((android.view.SurfaceView) sv).getHolder().getSurface();
        if (s == null || !s.isValid()) return;
        try {
            if (android.os.Build.VERSION.SDK_INT >= 31) {
                s.setFrameRate(v.frameRate, android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE,
                    android.view.Surface.CHANGE_FRAME_RATE_ALWAYS);
            } else {
                s.setFrameRate(v.frameRate, android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE);
            }
            afrApplied = true;
        } catch (Throwable ignored) {}
    }

    private void resetSurfaceAfr() {
        if (!afrApplied || view == null || android.os.Build.VERSION.SDK_INT < 30) return;
        afrApplied = false;
        View sv = view.getVideoSurfaceView();
        if (!(sv instanceof android.view.SurfaceView)) return;
        android.view.Surface s = ((android.view.SurfaceView) sv).getHolder().getSurface();
        if (s == null || !s.isValid()) return;
        try {
            if (android.os.Build.VERSION.SDK_INT >= 31) {
                s.setFrameRate(0f, android.view.Surface.FRAME_RATE_COMPATIBILITY_DEFAULT,
                    android.view.Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS);
            } else {
                s.setFrameRate(0f, android.view.Surface.FRAME_RATE_COMPATIBILITY_DEFAULT);
            }
        } catch (Throwable ignored) {}
    }

    void open(String u, boolean requestSdr, boolean uhd, boolean wide, boolean wcgWin) {
        open(u, requestSdr, uhd, wide ? SdrWindow.GAMUT_BT2020 : SdrWindow.GAMUT_BT709, wcgWin);
    }

    void open(String u, boolean requestSdr, boolean uhd, int gamut, boolean wcgWin) {
        open(u, requestSdr, uhd, gamut, wcgWin, ToneSettings.DEFAULT);
    }

    void open(String u, boolean requestSdr, boolean uhd, int gamut, boolean wcgWin, ToneSettings settings) {
        final int normGamut = requestSdr && (gamut == SdrWindow.GAMUT_DISPLAY_P3 || gamut == SdrWindow.GAMUT_BT2020)
                ? gamut : SdrWindow.GAMUT_BT709;
        final boolean wide = normGamut != SdrWindow.GAMUT_BT709;
        openMonoMs = android.os.SystemClock.elapsedRealtime();
        readyMonoMs = 0L;
        loggedPostReadyStats = false;
        lastLoggedDecoderKey = "";
        VodTrace.log("EXO", "t+0ms open sdrRequested=" + requestSdr
                + " req4k=" + uhd + " reqGamut=" + SdrWindow.gamutName(normGamut)
                + " reqWide=" + wide + " reqWcgWin=" + wcgWin
                + " dvP7Fallback=" + dvP7Fallback + " display=" + displayBrief());
        ui.post(() -> {
            AudioRouter.Profile prof = AudioRouter.getCached(act);
            // A graph retains output and stream state. Never reuse it for another title or Live TV.
            if (exo != null && (sdrRequested || requestSdr || prof.isHeadphones != lastIsHeadphones)) {
                discardPlaybackEngine();
            }
            bypassReason = "";
            tone = requestSdr ? settings : ToneSettings.DEFAULT;
            if (requestSdr) VodTrace.log("SDR", "tone " + tone);
            sdrRequested = requestSdr;
            requestUhd = requestSdr && uhd;
            requestGamut = normGamut;
            requestWide = wide;
            requestWcgWin = wide && wcgWin;
            traceFrames = traceDrops = 0;
            nextOutputTrace = Long.MAX_VALUE;
            sdrFirstFrame = false;
            sdrOutput = null;
            ensure();
            vadReset();
            forcePcmDecode = false;
            dvP7Failed = false;
            url = u; prepared = false; wantPlay = true; durationMs = 0; positionMs = 0; lastSummary = "";
            initialStartMs = 0L;
            lastRendered = -1; lastFrameAt = 0; stallSaid = false;
            videoOverride = -1; video.clear(); videoJson = "{}"; statsJson = "{}";
            selector.setParameters(selector.buildUponParameters().setForceHighestSupportedBitrate(false).clearOverrides().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false));
            exo.stop();
            exo.clearMediaItems();
            view.setVisibility(View.VISIBLE);
        });
    }
    void prepare() {
        ui.post(() -> {
            if (exo == null || url == null) return;
            MediaItem.Builder b = new MediaItem.Builder().setUri(Uri.parse(url));
            String l = url.toLowerCase();
            if (l.contains(".m3u8") || l.contains("/hls/") || l.contains("format=m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8);
            else if (l.contains(".mpd")) b.setMimeType(MimeTypes.APPLICATION_MPD);
            long startAt = initialStartMs;
            if (startAt > 0L) exo.setMediaItem(b.build(), startAt);
            else exo.setMediaItem(b.build());
            applyPlayback();
            exo.prepare();
        });
    }
    // Keep the requested state separate from visibility. A late prepare,
    // decoder retry or web callback must never restart a hidden player.
    private void applyPlayback() {
        if (exo != null) exo.setPlayWhenReady(wantPlay && !suspended);
    }
    void play() { ui.post(() -> { wantPlay = true; applyPlayback(); }); }
    void pause() { ui.post(() -> { wantPlay = false; applyPlayback(); }); }
    void stop() { ui.post(() -> { traceOutput("stop"); wantPlay = false; if (exo != null) exo.stop(); }); }
    void close() {
        ui.post(() -> {
            if (wantPlay || prepared) traceOutput("close");
            wantPlay = false; url = null; prepared = false;
            vadReset();
            resetSurfaceAfr();
            resetBufferSize();
            resetWindowColorMode();
            if (sdrRequested) {
                discardPlaybackEngine();
                sdrRequested = false;
                requestUhd = false;
                requestGamut = SdrWindow.GAMUT_BT709;
                requestWide = false;
                requestWcgWin = false;
            } else if (exo != null) {
                exo.stop();
                exo.clearMediaItems();
            }
            if (view != null) view.setVisibility(View.GONE);
            tracksJson = "[]"; currentJson = "[]"; audio.clear(); text.clear(); video.clear(); videoJson = "{}"; statsJson = "{}";
        });
    }
    void seek(long ms, int id) { ui.post(() -> { if (exo == null) return; pendingSeek = id; exo.seekTo(Math.max(0, ms)); positionMs = ms; }); }
    double duration() { return durationMs; }
    double position() { return positionMs; }

    /* Where the picture goes, in the page's 1920 x 1080 coordinates */
    void rect(double x, double y, double w, double h) {
        lastRect = new double[]{x, y, w, h};
        ui.post(this::placeView);
    }
    private boolean pipMode;
    void setPipMode(boolean on) {
        pipMode = on;
        placeView();
        // Rotation can settle after the PiP callback. Keep lastRect intact.
        if (!on) root.post(this::placeView);
    }
    private void placeView() {
        if (view == null) return;
        boolean full = lastRect[0] <= 1 && lastRect[1] <= 1 && lastRect[2] >= 1919 && lastRect[3] >= 1079;
        if (pipMode || full) {
            view.setLayoutParams(new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, android.view.Gravity.CENTER));
            return;
        }
        if (web == null) return;
        float sx = web.getWidth() > 0 ? web.getWidth() / 1920f : act.getResources().getDisplayMetrics().widthPixels / 1920f;
        float sy = web.getHeight() > 0 ? web.getHeight() / 1080f : act.getResources().getDisplayMetrics().heightPixels / 1080f;
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(Math.round((float) lastRect[2] * sx), Math.round((float) lastRect[3] * sy));
        p.leftMargin = web.getLeft() + Math.round((float) lastRect[0] * sx);
        p.topMargin = web.getTop() + Math.round((float) lastRect[1] * sy);
        view.setLayoutParams(p);
    }
    void method(String m) {
        // RESIZE_MODE_ZOOM keeps the SurfaceView at the video's aspect ratio scaled to cover
        // the display, so Media3's FinalShaderProgramWrapper (which applies LAYOUT_SCALE_TO_FIT
        // to the output surface in experimental SDR mode) fills the screen with no black bars.
        ui.post(() -> {
            if (view != null) {
                view.setResizeMode(m != null && m.contains("FULL_SCREEN")
                    ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                    : AspectRatioFrameLayout.RESIZE_MODE_FIT);
            }
        });
    }
    private DefaultHttpDataSource.Factory http;
    void property(String key, String value) {
        if ("AURA_START_MS".equals(key)) {
            long ms = 0L;
            try { ms = Math.max(0L, Long.parseLong(value != null ? value.trim() : "0")); } catch (Throwable ignored) {}
            final long startMs = ms;
            ui.post(() -> initialStartMs = startMs);
            return;
        }
        // a server that only lets some players in (the app remembered which): its streams under the same name
        if ("USER_AGENT".equals(key)) { String ua = value == null || value.isEmpty() ? UA : value; ui.post(() -> { if (http != null) http.setUserAgent(ua); }); return; }
        // "the best quality from the start" (Samsung's ADAPTIVE_INFO STARTBITRATE=HIGHEST)
        if ("ADAPTIVE_INFO".equals(key) && value != null && value.contains("HIGHEST"))
            ui.post(() -> { if (selector != null) selector.setParameters(selector.buildUponParameters().setForceHighestSupportedBitrate(true)); });
    }

    /* ---------- tracks, in AVPlay's shape ---------- */
    private void readTracks() {
        if (exo == null) return;
        audio.clear(); text.clear(); video.clear();
        JSONArray all = new JSONArray(), cur = new JSONArray(), vids = new JSONArray();
        StringBuilder sum = new StringBuilder();
        boolean anyAudio = false, audioOk = false;
        String badAudio = "";
        boolean anyVideo = false, videoOk = false;
        String badVideo = "";
        try {
            List<Tracks.Group> groups = exo.getCurrentTracks().getGroups();
            for (int g = 0; g < groups.size(); g++) {
                Tracks.Group grp = groups.get(g);
                int type = grp.getType();
                if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT && type != C.TRACK_TYPE_VIDEO) continue;
                // the log line: every track, with what this device can play
                for (int i = 0; i < grp.length; i++) {
                    Format f = grp.getTrackFormat(i);
                    boolean ok = grp.isTrackSupported(i, true);
                    if (sum.length() > 0) sum.append(", ");
                    sum.append(type == C.TRACK_TYPE_VIDEO ? "video " : type == C.TRACK_TYPE_AUDIO ? "audio " : "text ").append(describe(f));
                    if (!ok && type != C.TRACK_TYPE_TEXT) sum.append(" (not supported here)");
                    if (type == C.TRACK_TYPE_AUDIO) { anyAudio = true; if (ok) audioOk = true; else if (badAudio.isEmpty()) badAudio = shortName(f.sampleMimeType); }
                    if (type == C.TRACK_TYPE_VIDEO) {
                        anyVideo = true;
                        if (ok || grp.isTrackSelected(i)) videoOk = true;
                        else if (badVideo.isEmpty()) badVideo = shortName(f.sampleMimeType) + dvProfileTag(f);
                    }
                }
                // the qualities of the picture (a stream with several): for the Quality button
                if (type == C.TRACK_TYPE_VIDEO) for (int i = 0; i < grp.length; i++) {
                    if (!grp.isTrackSupported(i, true)) continue;
                    Format f = grp.getTrackFormat(i);
                    JSONObject q = new JSONObject();
                    q.put("index", video.size()); q.put("w", f.width); q.put("h", f.height); q.put("bitrate", f.bitrate > 0 ? f.bitrate : 0);
                    video.add(new int[]{g, i});
                    vids.put(q);
                }
                for (int i = 0; i < grp.length; i++) {
                    // A track beyond what the decoder announces (4K HEVC on a small device) can still be the
                    // one that plays: keep it when it is selected
                    if (!grp.isTrackSupported(i, true) && !grp.isTrackSelected(i) && type != C.TRACK_TYPE_TEXT) continue;
                    Format f = grp.getTrackFormat(i);
                    JSONObject extra = new JSONObject();
                    String kind; int index;
                    if (type == C.TRACK_TYPE_AUDIO) { kind = "AUDIO"; index = audio.size(); audio.add(new int[]{g, i}); }
                    else if (type == C.TRACK_TYPE_TEXT) { kind = "TEXT"; index = text.size(); text.add(new int[]{g, i}); }
                    else { kind = "VIDEO"; index = 0; }
                    extra.put("language", f.language != null ? f.language : "");
                    extra.put("fourCC", f.codecs != null ? f.codecs : (f.sampleMimeType != null ? f.sampleMimeType : ""));
                    if (type == C.TRACK_TYPE_AUDIO) extra.put("channels", f.channelCount > 0 ? String.valueOf(f.channelCount) : "");
                    if (type == C.TRACK_TYPE_VIDEO) {
                        extra.put("Width", f.width); extra.put("Height", f.height);
                        extra.put("FrameRate", f.frameRate > 0 ? String.valueOf(Math.round(f.frameRate)) : "");
                        extra.put("Bit_rate", f.bitrate > 0 ? String.valueOf(f.bitrate) : "");
                    }
                    if (f.label != null) extra.put("label", f.label);
                    JSONObject t = new JSONObject();
                    t.put("index", index); t.put("type", kind); t.put("extra_info", extra.toString());
                    if (type != C.TRACK_TYPE_VIDEO) all.put(t);
                    if (grp.isTrackSelected(i)) cur.put(t);
                }
            }
        } catch (Exception ignored) {}
        tracksJson = all.toString();
        currentJson = cur.toString();
        try { JSONObject v = new JSONObject(); v.put("override", videoOverride); v.put("list", vids); videoJson = v.toString(); } catch (Exception ignored) {}
        String s = sum.toString();
        if (s.length() > 0 && !s.equals(lastSummary)) {
            lastSummary = s;
            try {
                JSONObject o = new JSONObject();
                o.put("tracks", s.length() > 600 ? s.substring(0, 600) + "…" : s);
                o.put("noAudio", anyAudio && !audioOk ? badAudio : "");
                o.put("noVideo", anyVideo && !videoOk ? badVideo : "");
                event("info", o.toString());
            } catch (Exception ignored) {}
        }
    }
    private String lastSummary = "";
    /* " P7" for a Dolby Vision track that names its profile, else "" */
    private static String dvProfileTag(Format f) {
        if (f.codecs == null) return "";
        boolean dv = MimeTypes.VIDEO_DOLBY_VISION.equals(f.sampleMimeType) || f.codecs.matches("(?i)^dv(h|a)[e1v].*");
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?i)^(?:dv[ha][e1v]|dav1|hev1|hvc1)\\.0?(\\d{1,2})").matcher(f.codecs);
        return dv && m.find() ? " P" + m.group(1) : "";
    }
    private static String describe(Format f) {
        StringBuilder b = new StringBuilder(shortName(f.sampleMimeType));
        if (f.codecs != null) b.append(" ").append(f.codecs);
        if (f.width > 0) b.append(" ").append(f.width).append("x").append(f.height);
        if (f.channelCount > 0) b.append(" ").append(f.channelCount).append("ch");
        if (f.language != null) b.append(" ").append(f.language);
        return b.toString();
    }
    /* "audio/vnd.dts.hd" → "DTS-HD": the name people know */
    private static String shortName(String mime) {
        if (mime == null) return "?";
        switch (mime) {
            case MimeTypes.AUDIO_AC3: return "AC3";
            case MimeTypes.AUDIO_E_AC3: case MimeTypes.AUDIO_E_AC3_JOC: return "E-AC3";
            case MimeTypes.AUDIO_AC4: return "AC4";
            case MimeTypes.AUDIO_DTS: return "DTS";
            case MimeTypes.AUDIO_DTS_HD: return "DTS-HD";
            case MimeTypes.AUDIO_DTS_EXPRESS: return "DTS Express";
            case MimeTypes.AUDIO_TRUEHD: return "TrueHD";
            case MimeTypes.AUDIO_AAC: return "AAC";
            case MimeTypes.AUDIO_MPEG: return "MP3";
            case MimeTypes.AUDIO_OPUS: return "Opus";
            case MimeTypes.AUDIO_FLAC: return "FLAC";
            case MimeTypes.VIDEO_DOLBY_VISION: return "Dolby Vision";
            case MimeTypes.VIDEO_H265: return "HEVC";
            case MimeTypes.VIDEO_H264: return "H.264";
            case MimeTypes.VIDEO_AV1: return "AV1";
            case MimeTypes.VIDEO_VP9: return "VP9";
            case MimeTypes.VIDEO_MPEG2: return "MPEG-2";
            default: return mime.replaceFirst("^[a-z]+/", "");
        }
    }
    /* Stream Info (the page asks once a second while it shows it): the picture, the sound, the connection */
    private void readStats() {
        if (exo == null) return;
        try {
            JSONObject o = new JSONObject();
            Format v = exo.getVideoFormat(), a = exo.getAudioFormat();
            if (v != null) {
                o.put("w", v.width); o.put("h", v.height);
                if (v.frameRate > 0) o.put("fps", v.frameRate);
                o.put("vcodec", v.codecs != null ? v.codecs : (v.sampleMimeType != null ? v.sampleMimeType : ""));
                if (v.bitrate > 0) o.put("vbitrate", v.bitrate);
                boolean isDv = MimeTypes.VIDEO_DOLBY_VISION.equals(v.sampleMimeType) || (v.codecs != null && v.codecs.matches("(?i)^dv(h|a)[e1v].*"));
                boolean usedP7Fallback = !(sdrOutput != null && sdrOutput.configured) && isDv && usesP7BaseLayer(v)
                    && activeVideoDecoder != null && !activeVideoDecoder.isEmpty()
                    && !activeVideoDecoder.toLowerCase(java.util.Locale.US).contains("dovi");
                if (usedP7Fallback) {
                    o.put("vcodec", MimeTypes.VIDEO_H265);
                    o.put("hdr", "HDR10 (DV P7 fallback)");
                } else if (isDv) {
                    o.put("hdr", "Dolby Vision" + dvProfileTag(v));
                } else if (sdrRequested && sdrOutput != null && sdrOutput.evidence.get(v).convert) {
                    o.put("hdr", "HDR10");
                } else if (v.colorInfo != null) {
                    if (v.colorInfo.colorTransfer == C.COLOR_TRANSFER_ST2084) o.put("hdr", "HDR10");
                    else if (v.colorInfo.colorTransfer == C.COLOR_TRANSFER_HLG) o.put("hdr", "HLG");
                }
                if (sdrRequested) {
                    o.put("sdrOutput", sdrStatus());
                    if (sdrOutput != null) o.put("sdrDetection", sdrOutput.evidence.get(v).reason);
                    if (sdrOutput != null && sdrOutput.configured) {
                        SdrWindow w = sdrOutput.window;
                        o.put("sdrBuffer", bufferSize() + " / " + (w.width > 0 ? w.width + "x" + w.height : "pending"));
                        String winTag = wcgWinApplied ? " · WCG win" : "";
                        String winFmt = w.bitDepthLabel();
                        boolean addFbo = !w.isFloatSurface() && w.fboPrecisionBits >= 16;
                        String bitsTag = winFmt.isEmpty() ? "" : " · " + winFmt + (addFbo ? "/16F FBO" : "");
                        if (requestWide) {
                            o.put("sdrColor", w.wide
                                ? SdrWindow.modeLabel(w.mode) + " verified (producer only)" + bitsTag + winTag
                                : "BT.709 (" + w.reason + ")" + bitsTag + winTag);
                        } else {
                            o.put("sdrColor", "BT.709 (Rec.709 selected)" + bitsTag + winTag);
                        }
                    }
                }
                if (activeVideoDecoder != null && !activeVideoDecoder.isEmpty()) o.put("vdec", activeVideoDecoder);
            }
            if (a != null) {
                o.put("acodec", a.sampleMimeType != null ? a.sampleMimeType : (a.codecs != null ? a.codecs : ""));
                if (a.channelCount > 0) o.put("channels", a.channelCount);
                if (a.sampleRate > 0) o.put("rate", a.sampleRate);
                if (a.bitrate > 0) o.put("abitrate", a.bitrate);
            }
            if (meter != null) o.put("bandwidth", meter.getBitrateEstimate());
            o.put("buffered", exo.getTotalBufferedDuration() / 1000.0);
            DecoderCounters dc = exo.getVideoDecoderCounters();
            if (dc != null) { dc.ensureUpdated(); o.put("dropped", dc.droppedBufferCount); o.put("frames", dc.renderedOutputBufferCount); }
            statsJson = o.toString();
        } catch (Exception ignored) {}
    }
    String stats() {
        if (System.currentTimeMillis() - statsWanted > 4000) ui.post(this::readStats);
        statsWanted = System.currentTimeMillis();
        return statsJson;
    }
    String videoJson() { return videoJson; }
    /* One quality of the picture (index in the list), or -1: automatic again */
    void selectVideo(int index) {
        ui.post(() -> {
            if (exo == null) return;
            if (index < 0 || index >= video.size()) {
                videoOverride = -1;
                exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon().clearOverridesOfType(C.TRACK_TYPE_VIDEO).build());
            } else {
                int[] gi = video.get(index);
                Tracks.Group grp = exo.getCurrentTracks().getGroups().get(gi[0]);
                videoOverride = index;
                exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon()
                    .setOverrideForType(new TrackSelectionOverride(grp.getMediaTrackGroup(), gi[1])).build());
            }
        });
    }
    String tracksJson() { return tracksJson; }
    String currentJson() { return currentJson; }
    void select(String type, int index) {
        ui.post(() -> {
            if (exo == null) return;
            List<int[]> list = "AUDIO".equals(type) ? audio : text;
            if (index < 0 || index >= list.size()) return;
            int[] gi = list.get(index);
            Tracks.Group grp = exo.getCurrentTracks().getGroups().get(gi[0]);
            exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(grp.getType(), false)
                .setOverrideForType(new TrackSelectionOverride(grp.getMediaTrackGroup(), gi[1])).build());
        });
    }
    void subtitles(boolean on) {
        ui.post(() -> { if (exo != null) exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !on).build()); });
    }

    /* The app in the background: the picture waits (a channel starts again live when it comes back) */
    // Called on the main thread. ExoPlayer can retain focus on a short pause.
    // Give it up when the activity actually leaves the screen.
    void suspend() {
        if (suspended) return;
        suspended = true;
        applyPlayback();
        if (exo != null) exo.setAudioAttributes(AudioAttributes.DEFAULT, false);
    }
    void restore() {
        if (!suspended) return;
        suspended = false;
        if (exo != null) exo.setAudioAttributes(AudioAttributes.DEFAULT, true);
        applyPlayback();
    }
    void release() {
        ui.removeCallbacks(ticker);
        resetSurfaceAfr();
        if (audioListener != null) {
            AudioRouter.unregisterListener(act, audioListener);
            audioListener = null;
        }
        discardPlaybackEngine();
    }
}
