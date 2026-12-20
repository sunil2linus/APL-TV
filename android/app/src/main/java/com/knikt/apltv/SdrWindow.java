package com.knikt.apltv;

import android.opengl.EGL14;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.os.SystemClock;
import android.view.Surface;
import androidx.media3.common.util.GlUtil;

/** Per-graph EGL output. A producer BufferQueue tag cannot certify the downstream HDMI signal. */
final class SdrWindow {
    static final int GAMUT_BT709 = 0;
    static final int GAMUT_DISPLAY_P3 = 1;
    static final int GAMUT_BT2020 = 2;

    static final int MODE_BT709_G22 = 0;
    static final int MODE_BT2020_SMPTE170M = 1;
    static final int MODE_BT2020_G22 = 2;
    static final int MODE_BT2020_LINEAR = 3;
    static final int MODE_DISPLAY_P3_SRGB = 4;
    static final int MODE_DISPLAY_P3_LINEAR = 5;

    // Verified against android.hardware.DataSpace (API 35 android.jar).
    static final int DS_UNKNOWN = 0;
    static final int DS_BT2020_LINEAR = 138805248;      // STANDARD_BT2020 | TRANSFER_LINEAR | RANGE_FULL
    static final int DS_BT2020_LINEAR_EXT = 407240704;  // STANDARD_BT2020 | TRANSFER_LINEAR | RANGE_EXTENDED
    static final int DS_DISPLAY_P3 = 143261696;         // STANDARD_DCI_P3 | TRANSFER_SRGB | RANGE_FULL
    static final int DS_BT2020_SMPTE170M = 147193856;   // DataSpace.DATASPACE_BT2020
    static final int DS_BT2020_G22 = 151388160;         // STANDARD_BT2020 | TRANSFER_GAMMA2_2 | RANGE_FULL
    static final int DS_BT2020_PQ = 163971072;          // STANDARD_BT2020 | TRANSFER_ST2084 | RANGE_FULL
    static final int DS_BT2020_LIM = 281411584;         // STANDARD_BT2020 | TRANSFER_SMPTE_170M | RANGE_LIMITED

    static final int EGL_GL_COLORSPACE_KHR = 0x309D;
    static final int EGL_GL_COLORSPACE_SRGB_KHR = 0x3089;
    static final int EGL_GL_COLORSPACE_LINEAR_KHR = 0x308A;
    static final int EGL_GL_COLORSPACE_DISPLAY_P3_EXT = 0x3363;
    static final int EGL_GL_COLORSPACE_DISPLAY_P3_PASSTHROUGH_EXT = 0x3490;
    static final int EGL_GL_COLORSPACE_BT2020_LINEAR_EXT = 0x333F;
    static final int EGL_COLOR_COMPONENT_TYPE_EXT = 0x3339;
    static final int EGL_COLOR_COMPONENT_TYPE_FIXED_EXT = 0x333A;
    static final int EGL_COLOR_COMPONENT_TYPE_FLOAT_EXT = 0x333B;

    private static native int access(Surface window, int setOrNegativeToRead);
    private static native int wideSpace();
    private static final int WIDE;
    static {
        int color = 0;
        try {
            System.loadLibrary("aurasdr");
            color = wideSpace();
        } catch (LinkageError | SecurityException e) {
            VodTrace.log("SDR", "window_bridge_unavailable " + e.getClass().getSimpleName());
        }
        WIDE = color;
    }

    static int parseGamut(String value) {
        if (value == null) return GAMUT_BT709;
        String v = value.trim().toLowerCase(java.util.Locale.US);
        if ("p3".equals(v) || "display_p3".equals(v) || "display-p3".equals(v)) return GAMUT_DISPLAY_P3;
        if ("bt2020".equals(v) || "1".equals(v) || "2020".equals(v)) return GAMUT_BT2020;
        return GAMUT_BT709;
    }

    static String gamutName(int gamut) {
        switch (gamut) {
            case GAMUT_DISPLAY_P3: return "P3";
            case GAMUT_BT2020: return "BT2020";
            default: return "BT709";
        }
    }

    static boolean isLinearDataspace(int ds) {
        return ds == DS_BT2020_LINEAR || ds == DS_BT2020_LINEAR_EXT;
    }

    static boolean isLinearMode(int m) {
        return m == MODE_BT2020_LINEAR || m == MODE_DISPLAY_P3_LINEAR;
    }

    private static boolean isWideTag(int ds) {
        return isLinearDataspace(ds) || ds == DS_DISPLAY_P3 || ds == DS_BT2020_SMPTE170M || ds == DS_BT2020_G22;
    }

    private boolean matchesRequestedTag(int ds) {
        if (requestedGamut == GAMUT_DISPLAY_P3) return ds == DS_DISPLAY_P3;
        if (requestedGamut == GAMUT_BT2020) return ds == DS_BT2020_SMPTE170M || ds == DS_BT2020_G22;
        return false;
    }

    static int modeForDataspace(int ds) {
        return modeForDataspace(ds, false);
    }

    static int modeForDataspace(int ds, boolean backBufferSrgb) {
        if (ds == DS_DISPLAY_P3) return backBufferSrgb ? MODE_DISPLAY_P3_LINEAR : MODE_DISPLAY_P3_SRGB;
        if (ds == DS_BT2020_SMPTE170M) return MODE_BT2020_SMPTE170M;
        if (ds == DS_BT2020_G22) return MODE_BT2020_G22;
        if (isLinearDataspace(ds)) return MODE_BT2020_LINEAR;
        return MODE_BT709_G22;
    }

    static String modeName(int m) {
        switch (m) {
            case MODE_BT2020_SMPTE170M: return "BT2020_SMPTE170M";
            case MODE_BT2020_G22: return "BT2020_G22";
            case MODE_BT2020_LINEAR: return "BT2020_LINEAR";
            case MODE_DISPLAY_P3_SRGB: return "DISPLAY_P3_SRGB";
            case MODE_DISPLAY_P3_LINEAR: return "DISPLAY_P3_LINEAR";
            default: return "BT709_G22";
        }
    }

    static String modeLabel(int m) {
        switch (m) {
            case MODE_BT2020_SMPTE170M: return "BT.2020 SMPTE 170M";
            case MODE_BT2020_G22: return "BT.2020 G2.2";
            case MODE_BT2020_LINEAR: return "BT.2020 Linear";
            case MODE_DISPLAY_P3_SRGB: return "Display-P3";
            case MODE_DISPLAY_P3_LINEAR: return "Display-P3 (GL sRGB)";
            default: return "BT.709";
        }
    }

    static String dsName(int ds) {
        switch (ds) {
            case DS_UNKNOWN: return "0";
            case DS_BT2020_LINEAR: return "2020_lin";
            case DS_BT2020_LINEAR_EXT: return "2020_lin_ext";
            case DS_DISPLAY_P3: return "p3";
            case DS_BT2020_SMPTE170M: return "2020_170m";
            case DS_BT2020_G22: return "2020_g22";
            case DS_BT2020_PQ: return "2020_pq";
            case DS_BT2020_LIM: return "2020_lim";
            default: return String.valueOf(ds);
        }
    }

    static int readDataspace(Surface s) {
        if (WIDE == 0 || s == null || !s.isValid()) return -10002;
        return access(s, -1);
    }

    final int requestedGamut;
    final boolean requestWide;
    volatile boolean wide;
    volatile int mode = MODE_BT709_G22;
    volatile int expectedTag = 0;
    volatile String reason;
    volatile String pathKind = "none";
    volatile String eglConfigLabel = "";
    volatile String backBufferEncoding = "linear";
    volatile boolean backBufferSrgb = false;
    volatile int width, height, inputW, inputH;
    volatile int tag = -1;
    volatile int redBits = 8, greenBits = 8, blueBits = 8, alphaBits = 0;
    volatile int cfgRedBits = 0;
    volatile boolean surfaceFloat = false;
    volatile int fboPrecisionBits = 8;

    private Surface producer;
    private int previous;
    private boolean hasPrevious;
    private int preBindTarget;
    private boolean preProbed;
    private EGLDisplay display;
    private EGLSurface window;
    private long nextCheck;
    private int checks;
    private boolean postSwapLogged;

    SdrWindow(boolean requestWide) {
        this(requestWide ? GAMUT_BT2020 : GAMUT_BT709);
    }

    SdrWindow(int requestedGamut) {
        this.requestedGamut = (requestedGamut == GAMUT_DISPLAY_P3 || requestedGamut == GAMUT_BT2020)
                ? requestedGamut : GAMUT_BT709;
        this.requestWide = this.requestedGamut != GAMUT_BT709;
        reason = this.requestWide ? "pending" : "BT709_selected";
    }

    void setColorBits(int r, int g, int b, int a) {
        setColorFormat(r, g, b, a, 0, false);
    }

    void setColorFormat(int r, int g, int b, int a, int cfgR, boolean isFloat) {
        redBits = r;
        greenBits = g;
        blueBits = b;
        alphaBits = a;
        cfgRedBits = cfgR;
        surfaceFloat = isFloat;
    }

    boolean isFloatSurface() {
        return surfaceFloat || "fp16".equals(eglConfigLabel);
    }

    int effectiveBits() {
        if (isFloatSurface()) return Math.max(16, cfgRedBits);
        return Math.max(redBits, cfgRedBits);
    }

    float linearDitherSteps() {
        if (isFloatSurface() || effectiveBits() >= 16) return 0f;
        return effectiveBits() >= 10 ? 1023f : 255f;
    }

    float outputDitherSteps(int curMode, boolean hpFbo) {
        if (!hpFbo || isFloatSurface() || effectiveBits() >= 16) return 0f;
        if (isLinearMode(curMode) || curMode == MODE_BT709_G22) return 0f;
        return effectiveBits() >= 10 ? 1023f : 255f;
    }

    String bitDepthLabel() {
        if (isFloatSurface()) return "16F";
        int b = effectiveBits();
        return b > 0 ? (b + "-bit") : "";
    }

    String shortBitTag() {
        if (isFloatSurface()) return "16F";
        int b = effectiveBits();
        return b > 0 ? (b + "b") : "";
    }

    private int query(int key) {
        if (display == null || window == null) return -1;
        int[] v = new int[1];
        return EGL14.eglQuerySurface(display, window, key, v, 0) ? v[0] : -1;
    }

    // GL thread only.
    private void refreshSize() {
        int w = query(EGL14.EGL_WIDTH), h = query(EGL14.EGL_HEIGHT);
        if (w > 0 && h > 0 && (width != w || height != h)) {
            width = w;
            height = h;
            VodTrace.log("SDR", "egl_window=" + w + "x" + h + " color=" + reason + " mode=" + modeName(mode) + " wide=" + wide);
        }
    }

    static String eglColorExts(EGLDisplay d) {
        try {
            String exts = EGL14.eglQueryString(d, EGL14.EGL_EXTENSIONS);
            if (exts == null || exts.isEmpty()) return "none";
            StringBuilder sb = new StringBuilder();
            for (String tok : exts.trim().split("\\s+")) {
                if (tok.isEmpty()) continue;
                String low = tok.toLowerCase(java.util.Locale.US);
                if (low.contains("colorspace") || low.contains("pixel_format_float")) {
                    if (sb.length() > 0) sb.append(",");
                    sb.append(tok);
                }
            }
            return sb.length() > 0 ? sb.toString() : "none";
        } catch (Throwable t) {
            return "err";
        }
    }

    static boolean hasEglExt(String extList, String exactName) {
        if (extList == null || extList.isEmpty() || exactName == null) return false;
        for (String tok : extList.split("[,\\s]+")) {
            if (exactName.equals(tok)) return true;
        }
        return false;
    }

    // GL thread only. Run before EGL attaches to the ANativeWindow.
    void prepareSurface(Object surface) {
        if (window != null || (producer != null && producer != surface)) {
            restore();
        }
        window = null;
        hasPrevious = false;
        preBindTarget = 0;
        preProbed = false;
        if (!requestWide || WIDE == 0 || !(surface instanceof Surface)) return;
        Surface s = (Surface) surface;
        if (!s.isValid()) return;
        int cur = access(s, -1);
        if (cur >= 0) {
            previous = isWideTag(cur) ? 0 : cur;
            hasPrevious = true;
            producer = s;
        }
    }

    // GL thread only. Tests non-HDR SDR dataspaces BEFORE eglCreateWindowSurface locks the producer.
    int preBindProbe(Object surface) {
        if (preProbed) return preBindTarget;
        preProbed = true;
        preBindTarget = 0;
        if (!requestWide || WIDE == 0 || !(surface instanceof Surface)) return 0;
        Surface s = (Surface) surface;
        if (!s.isValid()) return 0;
        if (!hasPrevious) prepareSurface(s);
        int[] candidates = requestedGamut == GAMUT_DISPLAY_P3
                ? new int[] { DS_DISPLAY_P3, DS_BT2020_SMPTE170M, DS_BT2020_G22 }
                : new int[] { DS_BT2020_SMPTE170M, DS_BT2020_G22, DS_BT2020_LIM, DS_DISPLAY_P3 };
        int chosen = 0;
        StringBuilder sb = new StringBuilder();
        for (int cand : candidates) {
            int rc = access(s, cand);
            int rd = access(s, -1);
            if (sb.length() > 0) sb.append(" ");
            sb.append(dsName(cand)).append("=").append(rc).append("/").append(dsName(rd));
            if (chosen == 0 && rc == 0 && rd == cand && matchesRequestedTag(cand)) {
                chosen = cand;
            }
        }
        access(s, chosen != 0 ? chosen : previous);
        preBindTarget = chosen;
        tag = access(s, -1);
        VodTrace.log("SDR", "pre_egl_probe gamut=" + gamutName(requestedGamut)
                + " old=" + previous + " " + sb
                + " chosen=" + dsName(chosen) + " read=" + dsName(tag));
        return chosen;
    }

    void bind(EGLDisplay d, EGLSurface target, Object surface, boolean triedLinear, String cfgLabel) throws GlUtil.GlException {
        bind(d, target, surface, triedLinear ? EGL_GL_COLORSPACE_BT2020_LINEAR_EXT : 0, cfgLabel, "linear", false);
    }

    // GL thread only.
    void bind(EGLDisplay d, EGLSurface target, Object surface, int triedEglCsAttr,
              String cfgLabel, String backEncLabel, boolean backSrgb) throws GlUtil.GlException {
        display = d;
        window = target;
        eglConfigLabel = cfgLabel != null ? cfgLabel : "";
        backBufferEncoding = backEncLabel != null ? backEncLabel : "linear";
        backBufferSrgb = backSrgb;
        checks = 0;
        nextCheck = 0;
        postSwapLogged = false;
        wide = false;
        mode = MODE_BT709_G22;
        expectedTag = 0;
        pathKind = "none";
        refreshSize();
        int eglCs = query(EGL_GL_COLORSPACE_KHR);
        VodTrace.log("SDR", "egl_colorspace_exts=" + eglColorExts(d)
                + " bridge_wide=" + WIDE + " reqGamut=" + gamutName(requestedGamut)
                + " triedCs=0x" + Integer.toHexString(triedEglCsAttr)
                + " eglCs=0x" + Integer.toHexString(eglCs)
                + " backEnc=" + backBufferEncoding
                + (eglConfigLabel.isEmpty() ? "" : " cfg=" + eglConfigLabel));
        if (!requestWide) {
            reason = "BT709_selected";
            return;
        }
        if (WIDE == 0 || !(surface instanceof Surface)) {
            reason = WIDE == 0 ? "no_bridge" : "no_window";
            VodTrace.log("SDR", "using_709 " + reason);
            return;
        }
        Surface s = (Surface) surface;
        if (!s.isValid()) {
            reason = "surface_invalid";
            VodTrace.log("SDR", "using_709 " + reason);
            return;
        }
        producer = s;
        if (!hasPrevious) {
            int cur = access(s, -1);
            if (cur < 0) {
                reason = "read_failed";
                VodTrace.log("SDR", "using_709 read=" + cur);
                producer = null;
                return;
            }
            previous = isWideTag(cur) ? 0 : cur;
            hasPrevious = true;
        }
        tag = access(s, -1);
        if (requestedGamut == GAMUT_DISPLAY_P3
                && (triedEglCsAttr == EGL_GL_COLORSPACE_DISPLAY_P3_PASSTHROUGH_EXT
                    || triedEglCsAttr == EGL_GL_COLORSPACE_DISPLAY_P3_EXT)) {
            if (tag == DS_DISPLAY_P3) {
                wide = true;
                expectedTag = DS_DISPLAY_P3;
                mode = modeForDataspace(tag, backSrgb);
                pathKind = "egl_p3";
                reason = "egl_p3_verified";
                VodTrace.log("SDR", "dataspace_egl cfg=" + eglConfigLabel
                        + " eglCs=0x" + Integer.toHexString(eglCs)
                        + " backEnc=" + backBufferEncoding
                        + " read=" + tag + "(" + dsName(tag) + ") mode=" + modeName(mode)
                        + " status=" + reason + " producer_only=true hdmi=unverified");
                return;
            }
            if (eglCs == triedEglCsAttr) {
                wide = false;
                expectedTag = DS_DISPLAY_P3;
                mode = MODE_BT709_G22;
                pathKind = "egl_p3";
                reason = "egl_p3_unverified";
                VodTrace.log("SDR", "dataspace_egl_pending cfg=" + eglConfigLabel
                        + " eglCs=0x" + Integer.toHexString(eglCs)
                        + " backEnc=" + backBufferEncoding
                        + " read=" + tag + " waiting_first_swap=true");
                return;
            }
            VodTrace.log("SDR", "egl_p3_no_effect cfg=" + eglConfigLabel
                    + " eglCs=0x" + Integer.toHexString(eglCs) + " read=" + tag);
        }

        if (preBindTarget != 0 && tag == preBindTarget && matchesRequestedTag(tag)) {
            wide = true;
            expectedTag = tag;
            mode = modeForDataspace(tag, backSrgb);
            pathKind = "pre_egl";
            reason = "pre_egl_verified";
            VodTrace.log("SDR", "dataspace old=" + previous + " want=" + preBindTarget
                    + " set=pre_egl read=" + tag + "(" + dsName(tag) + ") mode=" + modeName(mode)
                    + " backEnc=" + backBufferEncoding
                    + " status=" + reason + " producer_only=true hdmi=unverified");
            return;
        }

        int want = (preBindTarget != 0 && matchesRequestedTag(preBindTarget))
                ? preBindTarget
                : (requestedGamut == GAMUT_DISPLAY_P3 ? DS_DISPLAY_P3 : WIDE);
        int rc = access(producer, want);
        tag = access(producer, -1);
        if (rc == 0 && tag == want && matchesRequestedTag(want)) {
            wide = true;
            expectedTag = want;
            mode = modeForDataspace(want, backSrgb);
            pathKind = preBindTarget != 0 ? "pre_egl" : "tag";
            reason = "tag_verified";
        } else if (requestedGamut == GAMUT_BT2020) {
            // Android 11 (e.g. Shield TV) rejects all non-linear BT.2020 BufferQueue dataspaces (-EINVAL),
            // while FP16 BT.2020 linear triggers HDR10 over HDMI. Fall back to untagged BT.2020 Gamma 2.2
            // passthrough (with Activity Window ColorMode kept at Default so SurfaceFlinger does not clamp
            // tag=0 as sRGB), for projectors/displays set to Rec.2020 SDR mode.
            if (hasPrevious && tag != previous) {
                access(producer, previous);
                tag = access(producer, -1);
            }
            if (tag >= 0 && tag != DS_BT2020_PQ && !isLinearDataspace(tag)) {
                wide = true;
                expectedTag = tag;
                mode = MODE_BT2020_G22;
                pathKind = "passthrough";
                reason = "bt2020_passthrough";
            } else {
                wide = false;
                expectedTag = 0;
                mode = MODE_BT709_G22;
                pathKind = "none";
                reason = "tag_rejected";
            }
        } else {
            wide = false;
            expectedTag = 0;
            mode = MODE_BT709_G22;
            pathKind = "none";
            reason = triedEglCsAttr != 0 ? "egl_p3_rejected" : "tag_rejected";
        }
        VodTrace.log("SDR", "dataspace old=" + previous + " want=" + want + " set=" + rc
                + " read=" + tag + "(" + dsName(tag) + ") mode=" + modeName(mode)
                + " backEnc=" + backBufferEncoding
                + " status=" + reason + " producer_only=true hdmi=unverified");
        if (!wide && !restore()) {
            VodTrace.log("SDR", "dataspace_reset_warn read=" + tag + " expected=" + previous);
        }
    }

    // Called on the GL thread. Recheck after the first buffer swaps and on a low duty cycle.
    int currentMode() {
        return useWide() ? mode : MODE_BT709_G22;
    }

    boolean useWide() {
        if (window == null) return false;
        long now = SystemClock.elapsedRealtime();
        if (now >= nextCheck) {
            nextCheck = now + (++checks < 4 ? 150 : 5000);
            refreshSize();
            Surface s = producer;
            if (wide) {
                if (s == null || !s.isValid() || WIDE == 0) {
                    VodTrace.log("SDR", "dataspace_surface_invalid reverting_to=709");
                    reason = "surface_invalid";
                    wide = false;
                    mode = MODE_BT709_G22;
                    producer = null;
                    return false;
                }
                tag = access(s, -1);
                boolean tagOk = "passthrough".equals(pathKind)
                        ? (tag >= 0 && tag != DS_BT2020_PQ && !isLinearDataspace(tag))
                        : (tag == expectedTag);
                if (!tagOk) {
                    VodTrace.log("SDR", "dataspace_lost read=" + tag + " want=" + expectedTag + " path=" + pathKind + " reverting_to=709");
                    reason = "tag_lost";
                    restore();
                } else if (!postSwapLogged && checks >= 3) {
                    postSwapLogged = true;
                    VodTrace.log("SDR", "post_swap path=" + pathKind + " mode=" + modeName(mode)
                            + (eglConfigLabel.isEmpty() ? "" : " cfg=" + eglConfigLabel)
                            + " backEnc=" + backBufferEncoding
                            + " rgb=" + redBits + "/" + greenBits + "/" + blueBits + "/" + alphaBits
                            + " cfgR=" + cfgRedBits + " float=" + isFloatSurface()
                            + " fbo=" + fboPrecisionBits
                            + " dataspace=" + tag + "(" + dsName(tag) + ") egl=" + width + "x" + height
                            + " producer_only=true hdmi=unverified");
                }
            } else if ("egl_p3_unverified".equals(reason) && s != null && s.isValid() && WIDE != 0) {
                tag = access(s, -1);
                if (tag == DS_DISPLAY_P3) {
                    wide = true;
                    expectedTag = tag;
                    mode = modeForDataspace(tag, backBufferSrgb);
                    reason = "egl_p3_verified";
                    VodTrace.log("SDR", "dataspace_egl_post_swap read=" + tag + "(" + dsName(tag)
                            + ") backEnc=" + backBufferEncoding
                            + " mode=" + modeName(mode)
                            + " producer_only=true hdmi=unverified");
                } else if (checks >= 3) {
                    reason = "egl_p3_no_ds";
                    VodTrace.log("SDR", "dataspace_egl_no_ds read=" + tag + " staying=709");
                }
            }
        }
        return wide;
    }

    private boolean restore() {
        wide = false;
        mode = MODE_BT709_G22;
        expectedTag = 0;
        pathKind = "none";
        Surface s = producer;
        producer = null;
        if (s == null || !s.isValid() || WIDE == 0 || !hasPrevious) return true;
        int current = access(s, -1);
        if (current < 0) return false;
        if (current == previous) {
            tag = current;
            return true;
        }
        int rc = access(s, previous);
        tag = access(s, -1);
        VodTrace.log("SDR", "dataspace_reset rc=" + rc + " read=" + tag + " expected=" + previous);
        return rc == 0 && tag == previous;
    }

    void release() {
        restore();
        window = null;
        display = null;
        hasPrevious = false;
        preBindTarget = 0;
        preProbed = false;
    }

    // Thread-safe snapshot using volatile fields only (never touches EGL/native from UI thread).
    String description() {
        return "shader=" + inputW + "x" + inputH + " egl=" + width + "x" + height
                + " requested=" + gamutName(requestedGamut)
                + " mode=" + modeName(mode) + " path=" + pathKind
                + (eglConfigLabel.isEmpty() ? "" : " cfg=" + eglConfigLabel)
                + (requestWide ? " backEnc=" + backBufferEncoding : "")
                + " bits=" + redBits + "/" + greenBits + "/" + blueBits + "/" + alphaBits
                + (cfgRedBits > 0 || isFloatSurface() ? (" cfgR=" + cfgRedBits + " float=" + isFloatSurface()) : "")
                + " fbo=" + fboPrecisionBits
                + " tag=" + tag + " status=" + reason + " wide=" + wide;
    }
}