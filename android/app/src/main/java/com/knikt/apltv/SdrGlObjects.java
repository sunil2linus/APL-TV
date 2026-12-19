package com.knikt.apltv;

import android.opengl.EGL14;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES30;
import androidx.media3.common.GlObjectsProvider;
import androidx.media3.common.GlTextureInfo;
import androidx.media3.common.util.GlUtil;
import androidx.media3.effect.DefaultGlObjectsProvider;

/** Adapt androidx/media#3051 for the experimental RGB graph on Media3 1.5.1. */
final class SdrGlObjects implements GlObjectsProvider {
    private final DefaultGlObjectsProvider base = new DefaultGlObjectsProvider();

    @Override public EGLContext createEglContext(EGLDisplay d, int version, int[] attrs) throws GlUtil.GlException {
        return base.createEglContext(d, version, attrs);
    }
    @Override public EGLSurface createFocusedPlaceholderEglSurface(EGLContext c, EGLDisplay d) throws GlUtil.GlException {
        return base.createFocusedPlaceholderEglSurface(c, d);
    }
    @Override public GlTextureInfo createBuffersForTexture(int id, int w, int h) throws GlUtil.GlException {
        return base.createBuffersForTexture(id, w, h);
    }
    @Override public void release(EGLDisplay d) throws GlUtil.GlException { base.release(d); }

    private static int state(int name) {
        int[] value = new int[1];
        GLES30.glGetIntegerv(name, value, 0);
        return value[0];
    }

    @Override public EGLSurface createEglSurface(EGLDisplay d, Object window, int transfer,
            boolean encoder) throws GlUtil.GlException {
        boolean fix = !encoder && GlUtil.getContextMajorVersion() >= 3;
        EGLSurface target = base.createEglSurface(d, window, transfer, encoder);
        if (!fix) {
            VodTrace.log("SDR", "window_back_buffer skipped ES2 or encoder");
            return target;
        }
        // A surfaceless start can leave framebuffer zero drawing to GL_NONE on Tegra.
        // Media3 will focus this same window immediately after the provider returns.
        if (!EGL14.eglMakeCurrent(d, target, target, EGL14.eglGetCurrentContext())) {
            EGL14.eglDestroySurface(d, target);
            throw new GlUtil.GlException("SDR_WINDOW_BIND_FAILED");
        }
        int draw = state(GLES30.GL_DRAW_FRAMEBUFFER_BINDING);
        int read = state(GLES30.GL_READ_FRAMEBUFFER_BINDING);
        try {
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
            int oldDraw = state(GLES30.GL_DRAW_BUFFER0);
            int oldRead = state(GLES30.GL_READ_BUFFER);
            GLES30.glDrawBuffers(1, new int[]{GLES30.GL_BACK}, 0);
            GLES30.glReadBuffer(GLES30.GL_BACK);
            int newDraw = state(GLES30.GL_DRAW_BUFFER0);
            int newRead = state(GLES30.GL_READ_BUFFER);
            GlUtil.checkGlError();
            VodTrace.log("SDR", "window_back_buffer draw=" + oldDraw + "->" + newDraw
                    + " read=" + oldRead + "->" + newRead);
            if (newDraw != GLES30.GL_BACK) throw new GlUtil.GlException("SDR_NO_BACK_BUFFER");
        } catch (GlUtil.GlException failure) {
            EGL14.eglDestroySurface(d, target);
            throw failure;
        } finally {
            GLES30.glBindFramebuffer(GLES30.GL_DRAW_FRAMEBUFFER, draw);
            GLES30.glBindFramebuffer(GLES30.GL_READ_FRAMEBUFFER, read);
        }
        return target;
    }
}
