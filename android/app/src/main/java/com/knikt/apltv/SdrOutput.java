package com.knikt.apltv;

import android.content.Context;
import androidx.media3.common.C;
import androidx.media3.common.ColorInfo;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.GlUtil;
import androidx.media3.effect.DefaultVideoFrameProcessor;
import androidx.media3.effect.PreviewingSingleInputVideoGraph;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.video.PlaybackVideoGraphWrapper;
import androidx.media3.exoplayer.video.VideoFrameReleaseControl;
import androidx.media3.exoplayer.video.VideoSink;

/** One GL graph per experimental player. Media3 creates GL resources only when selected. */
final class SdrOutput implements VideoFrameReleaseControl.FrameTimingEvaluator {
    private static final java.util.concurrent.atomic.AtomicInteger SESSION = new java.util.concurrent.atomic.AtomicInteger();
    final int session = SESSION.incrementAndGet();
    volatile ToneSettings controls;
    final SampleTiming timing;
    final VideoSink sink;
    VideoFrameReleaseControl.FrameTimingEvaluator renderer;
    volatile boolean configured;
    volatile String input = "";
    private volatile boolean rgb;
    final SdrFrameCheck check = new SdrFrameCheck();
    final SdrWindow window;
    private final androidx.media3.effect.GlEffect effect;
    boolean usesRgb() { return rgb; }

    SdrOutput(Context context, long joiningMs, boolean wide) {
        this(context, joiningMs, wide ? SdrWindow.GAMUT_BT2020 : SdrWindow.GAMUT_BT709);
    }

    SdrOutput(Context context, long joiningMs, int gamut) {
        this(context, joiningMs, gamut, ToneSettings.DEFAULT);
    }

    SdrOutput(Context context, long joiningMs, int gamut, ToneSettings tone) {
        controls = tone;
        timing = tone.telemetry ? new SampleTiming() : null;
        window = new SdrWindow(gamut);
        effect = (ctx, useHdr) -> new RgbToneMap(check, window, this);
        VideoFrameReleaseControl timing = new VideoFrameReleaseControl(context, this, joiningMs);
        sink = new PlaybackVideoGraphWrapper.Builder(context, timing)
            .setPreviewingVideoGraphFactory((ctx, original, debug, listener, executor, effects, offset) -> {
                DefaultVideoFrameProcessor.Factory.Builder processor = new DefaultVideoFrameProcessor.Factory.Builder();
                ColorInfo sdr = ColorInfo.SDR_BT709_LIMITED;
                processor.setGlObjectsProvider(new SdrGlObjects(window, rgb));
                if (rgb) {
                    // Preserve PQ code values until our own shader has converted them to SDR.
                    processor.setSdrWorkingColorSpace(DefaultVideoFrameProcessor.WORKING_COLOR_SPACE_ORIGINAL);
                } else {
                    sdr = sdr.buildUpon().setColorTransfer(C.COLOR_TRANSFER_GAMMA_2_2).build();
                }
                PreviewingSingleInputVideoGraph.Factory factory = new PreviewingSingleInputVideoGraph.Factory(processor.build());
                return factory.create(ctx, sdr, debug, listener, executor, effects, offset);
            }).build().getSink();
    }

    void selectPath() {
        if (sink.isInitialized()) return;
        boolean yuv = GlUtil.isYuvTargetExtensionSupported();
        boolean shield = "NVIDIA".equalsIgnoreCase(android.os.Build.MANUFACTURER)
            && android.os.Build.MODEL.toUpperCase(java.util.Locale.ROOT).contains("SHIELD");
        // Always use RgbToneMap so live SDR picture controls (gamma, midtones, shadows,
        // paper white, adaptive scene brightness) work on phones and non-Shield devices too.
        rgb = true;
        VodTrace.log("SDR", "path=" + path() + " yuvTarget=" + yuv + " shield=" + shield + " requestWide=" + window.requestWide);
    }

    String path() { return rgb ? "RGB" : "YUV"; }

    // This format is for the texture importer only. Never send it to MediaCodec.
    Format graphInput(Format base) {
        if (!rgb) return base;
        sink.setPendingVideoEffects(java.util.Collections.singletonList(effect));
        return base.buildUpon().setColorInfo(ColorInfo.SDR_BT709_LIMITED).build();
    }

    // Match cropped 4K UHD releases (e.g. 3832x1596 scope, 2880x2160 4:3) while excluding 2560x1440 / 1080p.
    static boolean isUhdInput(int width, int height) {
        return width >= 3600 || height >= 2000;
    }

    // P8 also covers HLG and SDR. Require explicit BT.2020 PQ for that profile.
    // Never reinterpret a proprietary P5 base layer, an encrypted stream or a missing HDR tag as HDR10.
    final HdrEvidence.Session evidence = new HdrEvidence.Session();
    boolean accepts(Format f) { return evidence.get(f).convert; }

    static boolean accepts(String mime, String codec, boolean encrypted, int space, int transfer) {
        if (encrypted) return false;
        boolean pq = space == C.COLOR_SPACE_BT2020 && transfer == C.COLOR_TRANSFER_ST2084;
        if (MimeTypes.VIDEO_DOLBY_VISION.equals(mime)) {
            if (codec == null) return false;
            if (codec.matches("(?i)^(dvhe|dvh1)\\.0?7(\\..*)?$")) {
                return (transfer == Format.NO_VALUE || transfer == C.COLOR_TRANSFER_ST2084)
                    && (space == Format.NO_VALUE || space == C.COLOR_SPACE_BT2020);
            }
            return pq && codec.matches("(?i)^(dvhe|dvh1|hev1|hvc1)\\.0?8(\\..*)?$");
        }
        return pq && MimeTypes.VIDEO_H265.equals(mime);
    }

    Format baseLayer(Format f) {
        if (!accepts(f)) return f;
        Format.Builder b = f.buildUpon();
        if (MimeTypes.VIDEO_DOLBY_VISION.equals(f.sampleMimeType)) {
            b.setSampleMimeType(MimeTypes.VIDEO_H265).setCodecs(null);
        }
        ColorInfo c = f.colorInfo;
        ColorInfo.Builder color = c == null ? new ColorInfo.Builder() : c.buildUpon();
        return b.setColorInfo(color.setColorSpace(C.COLOR_SPACE_BT2020)
            .setColorTransfer(C.COLOR_TRANSFER_ST2084)
            .setColorRange(evidence.get(f).range == Format.NO_VALUE ? C.COLOR_RANGE_LIMITED : evidence.get(f).range)
            .build()).build();
    }

    // Forward to the same codec renderer that owns the input buffers. It becomes available
    // only after the constructor that consumes this sink has returned.
    @Override public boolean shouldForceReleaseFrame(long early, long elapsed) {
        return renderer.shouldForceReleaseFrame(early, elapsed);
    }
    @Override public boolean shouldDropFrame(long early, long elapsed, boolean last) {
        return renderer.shouldDropFrame(early, elapsed, last);
    }
    @Override public boolean shouldIgnoreFrame(long early, long position, long elapsed, boolean last,
                                              boolean skipped) throws ExoPlaybackException {
        return renderer.shouldIgnoreFrame(early, position, elapsed, last, skipped);
    }
}
