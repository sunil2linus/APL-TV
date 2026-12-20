package com.knikt.apltv;

import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.opengl.GLES30;
import android.view.Surface;
import androidx.media3.common.GlObjectsProvider;
import androidx.media3.common.GlTextureInfo;
import androidx.media3.common.util.GlUtil;
import androidx.media3.effect.DefaultGlObjectsProvider;

/** Adapt androidx/media#3051 and non-HDR wide-gamut SDR EGL config selection on Media3 1.5.1. */
final class SdrGlObjects implements GlObjectsProvider {
    private static final int EGL_CONTEXT_CLIENT_VERSION = 0x3098;
    private final SdrWindow signal;
    private final boolean rgb;
    SdrGlObjects(SdrWindow signal, boolean rgb) { this.signal = signal; this.rgb = rgb; }

    private final DefaultGlObjectsProvider base = new DefaultGlObjectsProvider();
    private EGLContext wideContext;
    private EGLConfig wideConfig;
    private String wideConfigLabel = "";
    private int wideEglCsAttr = 0;

    private static int attrib(EGLDisplay d, EGLConfig cfg, int name, int fallback) {
        int[] v = new int[1];
        if (EGL14.eglGetConfigAttrib(d, cfg, name, v, 0)) return v[0];
        EGL14.eglGetError();
        return fallback;
    }

    private static void drainEglErrors() {
        while (EGL14.eglGetError() != EGL14.EGL_SUCCESS) {
            // Drain pending probe errors so Media3 never attributes them to later GL calls.
        }
    }

    private static void drainGlErrors() {
        while (GLES20.glGetError() != GLES20.GL_NO_ERROR) {
            // Drain GL errors around optional queries.
        }
    }

    private static String queryBackEncodingLabel() {
        drainGlErrors();
        int[] enc = new int[1];
        GLES30.glGetFramebufferAttachmentParameteriv(
                GLES30.GL_FRAMEBUFFER,
                GLES30.GL_BACK,
                GLES30.GL_FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING,
                enc, 0);
        int glErr = GLES20.glGetError();
        if (glErr != GLES20.GL_NO_ERROR) return "err:" + glErr;
        if (enc[0] == GLES30.GL_SRGB) return "sRGB";
        if (enc[0] == GLES20.GL_LINEAR) return "linear";
        return "0x" + Integer.toHexString(enc[0]);
    }

    private static String probeConfig(EGLDisplay d, EGLConfig cfg, int version, boolean surfaceless,
                                      int csAttr, int expectDs) {
        EGLContext ctx = null;
        EGLSurface pbuf = null;
        EGLSurface win = null;
        SurfaceTexture st = null;
        Surface s = null;
        try {
            ctx = EGL14.eglCreateContext(d, cfg, EGL14.EGL_NO_CONTEXT,
                    new int[] { EGL_CONTEXT_CLIENT_VERSION, version, EGL14.EGL_NONE }, 0);
            if (ctx == null || ctx.equals(EGL14.EGL_NO_CONTEXT)) {
                int err = EGL14.eglGetError();
                return "ctx:0x" + Integer.toHexString(err);
            }
            if (!surfaceless) {
                pbuf = EGL14.eglCreatePbufferSurface(d, cfg,
                        new int[] { EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE }, 0);
                if (pbuf == null || pbuf.equals(EGL14.EGL_NO_SURFACE)) {
                    int err = EGL14.eglGetError();
                    return "pbuf:0x" + Integer.toHexString(err);
                }
                if (!EGL14.eglMakeCurrent(d, pbuf, pbuf, ctx)) {
                    int err = EGL14.eglGetError();
                    return "pcur:0x" + Integer.toHexString(err);
                }
            }
            st = new SurfaceTexture(false);
            st.setDefaultBufferSize(16, 16);
            s = new Surface(st);
            int[] winAttrs = csAttr != 0
                    ? new int[] { SdrWindow.EGL_GL_COLORSPACE_KHR, csAttr, EGL14.EGL_NONE }
                    : new int[] { EGL14.EGL_NONE };
            win = EGL14.eglCreateWindowSurface(d, cfg, s, winAttrs, 0);
            if (win == null || win.equals(EGL14.EGL_NO_SURFACE)) {
                int err = EGL14.eglGetError();
                return "win:0x" + Integer.toHexString(err);
            }
            if (!EGL14.eglMakeCurrent(d, win, win, ctx)) {
                int err = EGL14.eglGetError();
                return "cur:0x" + Integer.toHexString(err);
            }
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
            GLES30.glDrawBuffers(1, new int[]{GLES30.GL_BACK}, 0);
            GLES30.glReadBuffer(GLES30.GL_BACK);
            String encLabel = queryBackEncodingLabel();
            int rBits = state(GLES30.GL_RED_BITS);
            int[] qcs = new int[1];
            int eglCs = EGL14.eglQuerySurface(d, win, SdrWindow.EGL_GL_COLORSPACE_KHR, qcs, 0) ? qcs[0] : -1;
            int ds = SdrWindow.readDataspace(s);
            if (csAttr == 0 || ds != expectDs) {
                GLES20.glViewport(0, 0, 16, 16);
                GLES20.glClearColor(0f, 0f, 0f, 1f);
                GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
                EGL14.eglSwapBuffers(d, win);
                int postDs = SdrWindow.readDataspace(s);
                if (csAttr == 0 || postDs == expectDs) ds = postDs;
            }
            if (csAttr == 0) {
                boolean safeSdr = ds >= 0 && ds != SdrWindow.DS_BT2020_PQ
                        && !SdrWindow.isLinearDataspace(ds) && !"sRGB".equals(encLabel) && rBits >= 10;
                if (safeSdr) {
                    return "ok(" + SdrWindow.dsName(ds) + ",bits=" + rBits + ",enc=" + encLabel + ")";
                }
                return "reject(" + SdrWindow.dsName(ds) + ",bits=" + rBits + ",enc=" + encLabel + ")";
            }
            if (ds == expectDs) {
                return "ok(" + SdrWindow.dsName(ds) + ",cs=0x" + Integer.toHexString(eglCs) + ",enc=" + encLabel + ")";
            }
            return "ds=" + SdrWindow.dsName(ds) + "(cs=0x" + Integer.toHexString(eglCs) + ",enc=" + encLabel + ")";
        } catch (Throwable t) {
            return "err:" + t.getClass().getSimpleName();
        } finally {
            EGL14.eglMakeCurrent(d, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (win != null && !win.equals(EGL14.EGL_NO_SURFACE)) EGL14.eglDestroySurface(d, win);
            if (pbuf != null && !pbuf.equals(EGL14.EGL_NO_SURFACE)) EGL14.eglDestroySurface(d, pbuf);
            if (ctx != null && !ctx.equals(EGL14.EGL_NO_CONTEXT)) EGL14.eglDestroyContext(d, ctx);
            if (s != null) s.release();
            if (st != null) st.release();
            drainEglErrors();
        }
    }

    @Override public EGLContext createEglContext(EGLDisplay d, int version, int[] attrs) throws GlUtil.GlException {
        if (wideContext != null && !wideContext.equals(EGL14.EGL_NO_CONTEXT)) {
            EGL14.eglDestroyContext(d, wideContext);
            wideContext = null;
            wideConfig = null;
            wideConfigLabel = "";
            wideEglCsAttr = 0;
            drainEglErrors();
        }
        if (version >= 3 && signal.requestWide) {
            String exts = SdrWindow.eglColorExts(d);
            if (signal.requestedGamut == SdrWindow.GAMUT_BT2020) {
                // Never use EGL_EXT_gl_colorspace_bt2020_linear / FP16: Shield switches HDMI to HDR10.
                // Probe a fixed-point 10-bit (1010102) SDR EGLConfig with EGL_NONE so non-linear
                // BT.2020 Gamma 2.2 output gets 10-bit precision without triggering HDR10.
                try {
                    boolean surfaceless = GlUtil.isSurfacelessContextExtensionSupported();
                    int surfType = surfaceless
                            ? EGL14.EGL_WINDOW_BIT
                            : (EGL14.EGL_WINDOW_BIT | EGL14.EGL_PBUFFER_BIT);
                    int[] attr1010102 = new int[] {
                        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                        EGL14.EGL_SURFACE_TYPE, surfType,
                        EGL14.EGL_RED_SIZE, 10, EGL14.EGL_GREEN_SIZE, 10, EGL14.EGL_BLUE_SIZE, 10, EGL14.EGL_ALPHA_SIZE, 2,
                        EGL14.EGL_DEPTH_SIZE, 0, EGL14.EGL_STENCIL_SIZE, 0, EGL14.EGL_NONE
                    };
                    EGLConfig[] matches = new EGLConfig[8];
                    int[] num = new int[1];
                    StringBuilder log = new StringBuilder();
                    EGLConfig chosenCfg = null;
                    String chosenLabel = "";
                    if (EGL14.eglChooseConfig(d, attr1010102, 0, matches, 0, matches.length, num, 0) && num[0] > 0) {
                        int count = Math.min(num[0], matches.length);
                        boolean tested = false;
                        for (int m = 0; m < count; m++) {
                            EGLConfig cfg = matches[m];
                            if (cfg == null) continue;
                            int r = attrib(d, cfg, EGL14.EGL_RED_SIZE, -1);
                            int g = attrib(d, cfg, EGL14.EGL_GREEN_SIZE, -1);
                            int b = attrib(d, cfg, EGL14.EGL_BLUE_SIZE, -1);
                            int compType = attrib(d, cfg, SdrWindow.EGL_COLOR_COMPONENT_TYPE_EXT,
                                    SdrWindow.EGL_COLOR_COMPONENT_TYPE_FIXED_EXT);
                            boolean isF = compType == SdrWindow.EGL_COLOR_COMPONENT_TYPE_FLOAT_EXT;
                            if (r != 10 || g != 10 || b != 10 || isF) continue;
                            tested = true;
                            String res = probeConfig(d, cfg, version, surfaceless, 0, SdrWindow.DS_UNKNOWN);
                            if (log.length() > 0) log.append(",");
                            log.append("sdr/1010102#").append(m).append(":").append(res);
                            if (res.startsWith("ok(")) {
                                chosenCfg = cfg;
                                chosenLabel = "1010102_sdr";
                                break;
                            }
                        }
                        if (!tested) log.append("sdr/1010102:exact_none");
                    } else {
                        drainEglErrors();
                        log.append("sdr/1010102:none");
                    }
                    if (chosenCfg != null) {
                        EGLContext created = EGL14.eglCreateContext(d, chosenCfg, EGL14.EGL_NO_CONTEXT,
                                new int[] { EGL_CONTEXT_CLIENT_VERSION, version, EGL14.EGL_NONE }, 0);
                        if (created != null && !created.equals(EGL14.EGL_NO_CONTEXT)) {
                            wideContext = created;
                            wideConfig = chosenCfg;
                            wideConfigLabel = chosenLabel;
                            wideEglCsAttr = 0;
                        } else {
                            int err = EGL14.eglGetError();
                            log.append(",finalCtx:0x").append(Integer.toHexString(err));
                            chosenLabel = "";
                        }
                    }
                    drainEglErrors();
                    VodTrace.log("SDR", "egl_gamut_probe mode=bt2020_nonlinear skipping_hdr_egl=true surfaceless="
                            + surfaceless + " results=[" + log + "] chosen=" + (chosenLabel.isEmpty() ? "default8888" : chosenLabel)
                            + " exts=" + exts);
                } catch (Throwable t) {
                    drainEglErrors();
                    VodTrace.log("SDR", "egl_gamut_probe_err " + t.getClass().getSimpleName());
                }
            } else if (signal.requestedGamut == SdrWindow.GAMUT_DISPLAY_P3) {
                try {
                    boolean hasPass = SdrWindow.hasEglExt(exts, "EGL_EXT_gl_colorspace_display_p3_passthrough");
                    boolean hasSrgb = SdrWindow.hasEglExt(exts, "EGL_EXT_gl_colorspace_display_p3");
                    boolean surfaceless = GlUtil.isSurfacelessContextExtensionSupported();
                    if (!hasPass && !hasSrgb) {
                        VodTrace.log("SDR", "egl_p3_probe ext=false surfaceless=" + surfaceless + " exts=" + exts + " chosen=none");
                    } else {
                        int[] csAttrs = (hasPass && hasSrgb)
                                ? new int[] { SdrWindow.EGL_GL_COLORSPACE_DISPLAY_P3_PASSTHROUGH_EXT, SdrWindow.EGL_GL_COLORSPACE_DISPLAY_P3_EXT }
                                : new int[] { hasPass ? SdrWindow.EGL_GL_COLORSPACE_DISPLAY_P3_PASSTHROUGH_EXT : SdrWindow.EGL_GL_COLORSPACE_DISPLAY_P3_EXT };
                        String[] csLabels = (hasPass && hasSrgb)
                                ? new String[] { "p3_pass", "p3_srgb" }
                                : new String[] { hasPass ? "p3_pass" : "p3_srgb" };
                        int surfType = surfaceless
                                ? EGL14.EGL_WINDOW_BIT
                                : (EGL14.EGL_WINDOW_BIT | EGL14.EGL_PBUFFER_BIT);
                        String[] names = { "1010102", "8888" };
                        int[] expectBits = { 10, 8 };
                        int[][] candidates = new int[][] {
                            new int[] {
                                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                                EGL14.EGL_SURFACE_TYPE, surfType,
                                EGL14.EGL_RED_SIZE, 10, EGL14.EGL_GREEN_SIZE, 10, EGL14.EGL_BLUE_SIZE, 10, EGL14.EGL_ALPHA_SIZE, 2,
                                EGL14.EGL_DEPTH_SIZE, 0, EGL14.EGL_STENCIL_SIZE, 0, EGL14.EGL_NONE
                            },
                            new int[] {
                                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                                EGL14.EGL_SURFACE_TYPE, surfType,
                                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
                                EGL14.EGL_DEPTH_SIZE, 0, EGL14.EGL_STENCIL_SIZE, 0, EGL14.EGL_NONE
                            }
                        };
                        StringBuilder log = new StringBuilder();
                        EGLConfig chosenCfg = null;
                        String chosenLabel = "";
                        int chosenCsAttr = 0;
                        for (int aIdx = 0; aIdx < csAttrs.length && chosenCfg == null; aIdx++) {
                            int csAttr = csAttrs[aIdx];
                            String csName = csLabels[aIdx];
                            for (int cIdx = 0; cIdx < candidates.length && chosenCfg == null; cIdx++) {
                                EGLConfig[] matches = new EGLConfig[8];
                                int[] num = new int[1];
                                if (!EGL14.eglChooseConfig(d, candidates[cIdx], 0, matches, 0, matches.length, num, 0) || num[0] <= 0) {
                                    drainEglErrors();
                                    if (log.length() > 0) log.append(",");
                                    log.append(csName).append("/").append(names[cIdx]).append(":none");
                                    continue;
                                }
                                int count = Math.min(num[0], matches.length);
                                boolean tested = false;
                                for (int m = 0; m < count; m++) {
                                    EGLConfig cfg = matches[m];
                                    if (cfg == null) continue;
                                    int r = attrib(d, cfg, EGL14.EGL_RED_SIZE, -1);
                                    int g = attrib(d, cfg, EGL14.EGL_GREEN_SIZE, -1);
                                    int b = attrib(d, cfg, EGL14.EGL_BLUE_SIZE, -1);
                                    int compType = attrib(d, cfg, SdrWindow.EGL_COLOR_COMPONENT_TYPE_EXT,
                                            SdrWindow.EGL_COLOR_COMPONENT_TYPE_FIXED_EXT);
                                    boolean isF = compType == SdrWindow.EGL_COLOR_COMPONENT_TYPE_FLOAT_EXT;
                                    if (r != expectBits[cIdx] || g != expectBits[cIdx] || b != expectBits[cIdx] || isF) {
                                        continue;
                                    }
                                    tested = true;
                                    String res = probeConfig(d, cfg, version, surfaceless, csAttr, SdrWindow.DS_DISPLAY_P3);
                                    if (log.length() > 0) log.append(",");
                                    log.append(csName).append("/").append(names[cIdx]).append("#").append(m).append(":").append(res);
                                    if (res.startsWith("ok(")) {
                                        chosenCfg = cfg;
                                        chosenLabel = names[cIdx] + "_" + csName;
                                        chosenCsAttr = csAttr;
                                        break;
                                    }
                                }
                                if (!tested) {
                                    if (log.length() > 0) log.append(",");
                                    log.append(csName).append("/").append(names[cIdx]).append(":exact_none");
                                }
                            }
                        }
                        if (chosenCfg != null) {
                            EGLContext created = EGL14.eglCreateContext(d, chosenCfg, EGL14.EGL_NO_CONTEXT,
                                    new int[] { EGL_CONTEXT_CLIENT_VERSION, version, EGL14.EGL_NONE }, 0);
                            if (created != null && !created.equals(EGL14.EGL_NO_CONTEXT)) {
                                wideContext = created;
                                wideConfig = chosenCfg;
                                wideConfigLabel = chosenLabel;
                                wideEglCsAttr = chosenCsAttr;
                            } else {
                                int err = EGL14.eglGetError();
                                log.append(",finalCtx:0x").append(Integer.toHexString(err));
                                chosenLabel = "";
                            }
                        }
                        drainEglErrors();
                        VodTrace.log("SDR", "egl_p3_probe ext=true surfaceless=" + surfaceless
                                + " exts=" + exts + " results=[" + log + "] chosen=" + (chosenLabel.isEmpty() ? "none" : chosenLabel));
                    }
                } catch (Throwable t) {
                    drainEglErrors();
                    VodTrace.log("SDR", "egl_p3_probe_err " + t.getClass().getSimpleName());
                }
            }
        }
        return wideContext != null ? wideContext : base.createEglContext(d, version, attrs);
    }

    @Override public EGLSurface createFocusedPlaceholderEglSurface(EGLContext c, EGLDisplay d) throws GlUtil.GlException {
        if (wideConfig != null && !GlUtil.isSurfacelessContextExtensionSupported()) {
            EGLSurface pbuf = EGL14.eglCreatePbufferSurface(d, wideConfig,
                    new int[] { EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE }, 0);
            if (pbuf == null || pbuf.equals(EGL14.EGL_NO_SURFACE)) {
                drainEglErrors();
                throw new GlUtil.GlException("SDR_WIDE_PBUF_FAILED");
            }
            if (!EGL14.eglMakeCurrent(d, pbuf, pbuf, c)) {
                drainEglErrors();
                EGL14.eglDestroySurface(d, pbuf);
                throw new GlUtil.GlException("SDR_WIDE_PBUF_FOCUS_FAILED");
            }
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0);
            GLES20.glViewport(0, 0, 1, 1);
            GlUtil.checkGlError();
            return pbuf;
        }
        return base.createFocusedPlaceholderEglSurface(c, d);
    }

    @Override public GlTextureInfo createBuffersForTexture(int id, int w, int h) throws GlUtil.GlException {
        // Media3 1.5.1 creates mutable RGBA8 textures for WORKING_COLOR_SPACE_ORIGINAL.
        // Promote only those, before attachment. RGB10_A2 costs the same 4 bytes/pixel.
        if (rgb && GlUtil.getContextMajorVersion() >= 3) {
            int[] tmp = new int[1];
            GLES20.glGetIntegerv(GLES20.GL_TEXTURE_BINDING_2D, tmp, 0);
            int previous = tmp[0];
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, id);
            try {
                String version = GLES20.glGetString(GLES20.GL_VERSION);
                if (version != null && (version.contains("ES 3.1") || version.contains("ES 3.2"))) {
                    android.opengl.GLES31.glGetTexLevelParameteriv(GLES20.GL_TEXTURE_2D, 0,
                            android.opengl.GLES31.GL_TEXTURE_RED_SIZE, tmp, 0);
                    GlUtil.checkGlError();
                    if (tmp[0] == 8) {
                        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES30.GL_RGB10_A2,
                            w, h, 0, GLES20.GL_RGBA, GLES30.GL_UNSIGNED_INT_2_10_10_10_REV, null);
                        int err = GLES20.glGetError();
                        if (err != GLES20.GL_NO_ERROR) {
                            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA,
                                w, h, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
                            GlUtil.checkGlError();
                        }
                        android.opengl.GLES31.glGetTexLevelParameteriv(GLES20.GL_TEXTURE_2D, 0,
                            android.opengl.GLES31.GL_TEXTURE_RED_SIZE, tmp, 0);
                        VodTrace.log("SDR", "rgb_pool bits=" + tmp[0] + " upgradeError=" + err);
                    }
                }
            } finally { GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, previous); }
        }
        return base.createBuffersForTexture(id, w, h);
    }

    @Override public void release(EGLDisplay d) throws GlUtil.GlException {
        try {
            signal.release();
        } finally {
            try {
                if (wideContext != null) {
                    EGLContext c = wideContext;
                    wideContext = null;
                    wideConfig = null;
                    wideConfigLabel = "";
                    wideEglCsAttr = 0;
                    GlUtil.destroyEglContext(d, c);
                }
            } finally {
                base.release(d);
            }
        }
    }

    private static int state(int name) {
        int[] value = new int[1];
        GLES30.glGetIntegerv(name, value, 0);
        return value[0];
    }

    @Override public EGLSurface createEglSurface(EGLDisplay d, Object window, int transfer,
            boolean encoder) throws GlUtil.GlException {
        boolean fix = !encoder && GlUtil.getContextMajorVersion() >= 3;
        if (encoder) {
            if (wideConfig != null) {
                EGLSurface enc = EGL14.eglCreateWindowSurface(d, wideConfig, window,
                        new int[] { EGL14.EGL_NONE }, 0);
                if (enc == null || enc.equals(EGL14.EGL_NO_SURFACE)) {
                    drainEglErrors();
                    throw new GlUtil.GlException("SDR_ENC_SURFACE_FAILED");
                }
                return enc;
            }
            return base.createEglSurface(d, window, transfer, true);
        }

        if (signal.requestWide) {
            signal.prepareSurface(window);
        }

        EGLSurface target = null;
        int triedCs = 0;
        String cfgLabel = wideConfig != null ? wideConfigLabel : "default8888";

        if (wideConfig != null && wideEglCsAttr != 0 && fix) {
            target = EGL14.eglCreateWindowSurface(d, wideConfig, window,
                    new int[] { SdrWindow.EGL_GL_COLORSPACE_KHR, wideEglCsAttr, EGL14.EGL_NONE },
                    0);
            int createErr = target == null || target.equals(EGL14.EGL_NO_SURFACE)
                    ? EGL14.eglGetError() : EGL14.EGL_SUCCESS;
            if (createErr == EGL14.EGL_SUCCESS && EGL14.eglMakeCurrent(d, target, target, EGL14.eglGetCurrentContext())) {
                triedCs = wideEglCsAttr;
            } else {
                int err = createErr != EGL14.EGL_SUCCESS ? createErr : EGL14.eglGetError();
                drainEglErrors();
                if (target != null && !target.equals(EGL14.EGL_NO_SURFACE)) {
                    EGL14.eglMakeCurrent(d, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.eglGetCurrentContext());
                    EGL14.eglDestroySurface(d, target);
                    target = null;
                }
                VodTrace.log("SDR", "egl_p3_window_fallback cfg=" + wideConfigLabel
                        + " cs=0x" + Integer.toHexString(wideEglCsAttr)
                        + " err=0x" + Integer.toHexString(err));
                if (signal.requestWide) {
                    signal.preBindProbe(window);
                }
                target = EGL14.eglCreateWindowSurface(d, wideConfig, window,
                        new int[] { EGL14.EGL_NONE }, 0);
                if (target == null || target.equals(EGL14.EGL_NO_SURFACE)
                        || !EGL14.eglMakeCurrent(d, target, target, EGL14.eglGetCurrentContext())) {
                    drainEglErrors();
                    if (target != null && !target.equals(EGL14.EGL_NO_SURFACE)) {
                        EGL14.eglDestroySurface(d, target);
                    }
                    throw new GlUtil.GlException("SDR_WINDOW_BIND_FAILED");
                }
            }
        } else if (wideConfig != null) {
            if (signal.requestWide) {
                signal.preBindProbe(window);
            }
            target = EGL14.eglCreateWindowSurface(d, wideConfig, window,
                    new int[] { EGL14.EGL_NONE }, 0);
            if (target == null || target.equals(EGL14.EGL_NO_SURFACE)
                    || (fix && !EGL14.eglMakeCurrent(d, target, target, EGL14.eglGetCurrentContext()))) {
                drainEglErrors();
                if (target != null && !target.equals(EGL14.EGL_NO_SURFACE)) {
                    EGL14.eglDestroySurface(d, target);
                }
                throw new GlUtil.GlException("SDR_WINDOW_BIND_FAILED");
            }
        } else {
            if (signal.requestWide) {
                signal.preBindProbe(window);
            }
            target = base.createEglSurface(d, window, transfer, false);
            if (fix && !EGL14.eglMakeCurrent(d, target, target, EGL14.eglGetCurrentContext())) {
                drainEglErrors();
                EGL14.eglDestroySurface(d, target);
                throw new GlUtil.GlException("SDR_WINDOW_BIND_FAILED");
            }
        }

        String encLabel = "linear";
        boolean backSrgb = false;
        if (fix) {
            // A surfaceless start can leave framebuffer zero drawing to GL_NONE on Tegra.
            // Ensure GL_BACK is attached before reading backbuffer bit depths and color encoding.
            int prevDraw = state(GLES30.GL_DRAW_FRAMEBUFFER_BINDING);
            int prevRead = state(GLES30.GL_READ_FRAMEBUFFER_BINDING);
            int r = 0, g = 0, b = 0, a = 0;
            try {
                GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
                int oldDraw = state(GLES30.GL_DRAW_BUFFER0);
                int oldRead = state(GLES30.GL_READ_BUFFER);
                GLES30.glDrawBuffers(1, new int[]{GLES30.GL_BACK}, 0);
                GLES30.glReadBuffer(GLES30.GL_BACK);
                int newDraw = state(GLES30.GL_DRAW_BUFFER0);
                int newRead = state(GLES30.GL_READ_BUFFER);
                GlUtil.checkGlError();
                if (newDraw != GLES30.GL_BACK) throw new GlUtil.GlException("SDR_NO_BACK_BUFFER");
                r = state(GLES30.GL_RED_BITS);
                g = state(GLES30.GL_GREEN_BITS);
                b = state(GLES30.GL_BLUE_BITS);
                a = state(GLES30.GL_ALPHA_BITS);
                encLabel = queryBackEncodingLabel();
                backSrgb = "sRGB".equals(encLabel);
                VodTrace.log("SDR", "window_back_buffer draw=" + oldDraw + "->" + newDraw
                        + " read=" + oldRead + "->" + newRead + " enc=" + encLabel);
            } catch (GlUtil.GlException failure) {
                EGL14.eglDestroySurface(d, target);
                throw failure;
            } finally {
                GLES30.glBindFramebuffer(GLES30.GL_DRAW_FRAMEBUFFER, prevDraw);
                GLES30.glBindFramebuffer(GLES30.GL_READ_FRAMEBUFFER, prevRead);
            }
            int cfgR = 0;
            boolean cfgFloat = false;
            if (wideConfig != null) {
                cfgR = attrib(d, wideConfig, EGL14.EGL_RED_SIZE, 0);
                int compType = attrib(d, wideConfig, SdrWindow.EGL_COLOR_COMPONENT_TYPE_EXT,
                        SdrWindow.EGL_COLOR_COMPONENT_TYPE_FIXED_EXT);
                cfgFloat = compType == SdrWindow.EGL_COLOR_COMPONENT_TYPE_FLOAT_EXT;
            }
            signal.setColorFormat(r, g, b, a, cfgR, cfgFloat);
            VodTrace.log("SDR", "window_rgb_bits=" + signal.redBits + "/"
                    + signal.greenBits + "/" + signal.blueBits + "/" + signal.alphaBits
                    + " cfgR=" + signal.cfgRedBits + " float=" + signal.isFloatSurface()
                    + " cfg=" + cfgLabel + " backEnc=" + encLabel
                    + " max_texture=" + state(GLES30.GL_MAX_TEXTURE_SIZE));
        } else {
            VodTrace.log("SDR", "window_back_buffer skipped ES2 or encoder");
        }

        try {
            signal.bind(d, target, window, triedCs, cfgLabel, encLabel, backSrgb);
        } catch (GlUtil.GlException ex) {
            EGL14.eglDestroySurface(d, target);
            throw ex;
        }
        return target;
    }
}