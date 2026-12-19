package com.knikt.apltv;

import android.graphics.Bitmap;
import android.opengl.GLES20;
import android.os.Handler;
import android.os.SystemClock;
import android.view.PixelCopy;
import android.view.SurfaceView;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.function.BooleanSupplier;

/** Short RGB startup probe. Only scalar brightness peaks enter diagnostics. */
final class SdrFrameCheck {
    private static final int GL_FLOAT = 0x1406;
    private volatile boolean highPrecision;
    private volatile boolean linearMode;
    private volatile boolean readShader;
    private volatile int shaderPeak = -1;
    private boolean pending, done;
    private long next, lastPosition = -1;
    private int attempts, black, lit, errors;

    void setHighPrecision(boolean hp) {
        highPrecision = hp;
    }

    void setLinearMode(boolean linear) {
        if (linearMode != linear) {
            linearMode = linear;
            shaderPeak = -1;
        }
    }

    // GL thread. Request one narrow sample only after an apparently black surface copy.
    void sampleShader(int width, int height) {
        if (!readShader || width < 1 || height < 1) return;
        readShader = false;
        int count = Math.min(width, 256);
        int peak;
        if (highPrecision) {
            ByteBuffer raw = ByteBuffer.allocateDirect(16 * count).order(ByteOrder.nativeOrder());
            FloatBuffer row = raw.asFloatBuffer();
            GLES20.glReadPixels((width - count) / 2, height / 2, count, 1,
                    GLES20.GL_RGBA, GL_FLOAT, row);
            int error = GLES20.glGetError();
            if (error != GLES20.GL_NO_ERROR) {
                VodTrace.log("SDR", "shader_sample_unavailable hp=true gl=" + error);
                shaderPeak = -2;
                return;
            }
            float maxF = 0f;
            for (int i = 0; i < count * 4; i++) {
                if ((i & 3) != 3) {
                    float v = row.get(i);
                    if (!Float.isNaN(v)) {
                        if (v > 1f) v = 1f;
                        if (v > maxF) maxF = v;
                    }
                }
            }
            double normalized = linearMode ? Math.pow(maxF, 1.0 / 2.2) : maxF;
            peak = (int) Math.min(255L, Math.round(normalized * 255.0));
        } else {
            ByteBuffer row = ByteBuffer.allocateDirect(4 * count);
            GLES20.glReadPixels((width - count) / 2, height / 2, count, 1,
                    GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, row);
            int error = GLES20.glGetError();
            if (error != GLES20.GL_NO_ERROR) {
                VodTrace.log("SDR", "shader_sample_unavailable gl=" + error);
                shaderPeak = -2;
                return;
            }
            int rawPeak = 0;
            for (int i = 0; i < count * 4; i++) {
                if ((i & 3) != 3) rawPeak = Math.max(rawPeak, row.get(i) & 255);
            }
            peak = linearMode ? (int) Math.min(255L, Math.round(Math.pow(rawPeak / 255.0, 1.0 / 2.2) * 255.0)) : rawPeak;
        }
        shaderPeak = peak;
    }

    private void resetEvidence() {
        black = lit = 0;
        shaderPeak = -1;
        readShader = false;
    }

    private void copyFailed(int status) {
        resetEvidence();
        VodTrace.log("SDR", "surface_copy_unavailable status=" + status);
        if (++errors >= 3) done = true;
    }

    // UI thread. Stop on visible content, unsupported capture, or a bounded inconclusive test.
    void poll(SurfaceView surface, Handler ui, long position, BooleanSupplier active, Runnable fallback) {
        long now = SystemClock.elapsedRealtime();
        if (done || pending || now < next || position == lastPosition || !active.getAsBoolean()) return;
        if (lastPosition >= 0 && (position < lastPosition || position - lastPosition > 3000
                || now - next > 2000)) resetEvidence();
        if (attempts++ >= 12) {
            done = true;
            VodTrace.log("SDR", "surface_check inconclusive");
            return;
        }
        next = now + 1000;
        lastPosition = position;
        Bitmap sample = Bitmap.createBitmap(48, 27, Bitmap.Config.ARGB_8888);
        pending = true;
        try {
            PixelCopy.request(surface, sample, status -> {
                pending = false;
                try {
                    if (!active.getAsBoolean()) { resetEvidence(); return; }
                    if (status != PixelCopy.SUCCESS) { copyFailed(status); return; }
                    int[] pixels = new int[48 * 27];
                    sample.getPixels(pixels, 0, 48, 0, 0, 48, 27);
                    int peak = 0;
                    for (int c : pixels) peak = Math.max(peak,
                            Math.max(c & 255, Math.max((c >> 8) & 255, (c >> 16) & 255)));
                    int source = shaderPeak;
                    boolean lin = linearMode;
                    VodTrace.log("SDR", "surface_peak=" + peak + " shader_peak=" + source
                            + " lin=" + lin + " posMs=" + position);
                    int donePeak = lin ? 4 : 12;
                    int blackCeiling = lin ? 0 : 3;
                    int litFloor = lin ? 60 : 24;
                    if (peak > donePeak || source == -2) { done = true; return; }
                    if (peak > blackCeiling) { resetEvidence(); return; }
                    if (source >= 0) {
                        lit = source > litFloor ? lit + 1 : 0;
                        shaderPeak = -1;
                    }
                    if (++black >= 4 && lit >= 2) {
                        done = true;
                        VodTrace.log("SDR", "blank_output black=" + black + " lit=" + lit + " lin=" + lin);
                        fallback.run();
                    } else {
                        readShader = true;
                    }
                } finally {
                    sample.recycle();
                }
            }, ui);
        } catch (RuntimeException unavailable) {
            pending = false;
            sample.recycle();
            copyFailed(-1);
        }
    }
}