package com.knikt.apltv;

import android.opengl.GLES20;
import android.opengl.GLES30;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;

/** Compatibility path for GPUs without EXT_YUV_target. Media3 copies the external texture
 * to an RGB texture first. The decoder must still receive the original BT.2020 PQ tags. */
final class RgbToneMap extends BaseGlShaderProgram {
    private static final int GL_RGBA16F = 0x881A;
    private static final int GL_HALF_FLOAT = 0x140B;

    private final SdrFrameCheck check;
    private final SdrWindow signal;
    private final boolean highPrecisionFbo;
    private final SdrOutput graph;
    private ToneSettings lastTone;
    private SceneMeter meter;
    private int w, h;
    private int lastMode = -1;
    private float lastDither = -1f;

    private static final String VERTEX = """
        attribute vec4 aPosition;
        varying highp vec2 uv;
        void main() {
            gl_Position = aPosition;
            uv = 0.5 * (aPosition.xy + 1.0);
        }
        """;
    private static final String FRAGMENT = """
        precision highp float;
        uniform highp sampler2D uPicture;
        uniform sampler2D uScene;
        uniform float uAdaptive;
        uniform float uWhite;
        uniform float uShadows;
        uniform float uMid;
        uniform float uGamma;
        uniform int uMode;
        uniform float uDitherSteps;
        varying highp vec2 uv;

        vec3 safePow(vec3 x, float e) {
            return mix(vec3(0.0), pow(max(x, vec3(1e-6)), vec3(e)), step(vec3(1e-6), x));
        }

        // ADATASPACE_BT2020 uses full-range RGB and the SDR SMPTE 170M transfer.
        vec3 sdr2020(vec3 linear) {
            vec3 high = 1.099 * safePow(linear, 0.45) - 0.099;
            return mix(4.5 * linear, high, step(vec3(0.018), linear));
        }

        // IEC 61966-2-1 sRGB OETF for Display-P3 SDR output when backbuffer encoding is GL_LINEAR.
        vec3 srgbOetf(vec3 linear) {
            vec3 high = 1.055 * safePow(linear, 1.0 / 2.4) - 0.055;
            return mix(12.92 * linear, high, step(vec3(0.0031308), linear));
        }

        // Inverse ST 2084, returning display light in cd/m^2.
        vec3 pqToNits(vec3 code) {
            vec3 p = safePow(clamp(code, 0.0, 1.0), 32.0 / 2523.0);
            vec3 v = max(p - 3424.0 / 4096.0, 0.0) / (2413.0 / 128.0 - (2392.0 / 128.0) * p);
            return 10000.0 * safePow(v, 16384.0 / 2610.0);
        }

        void main() {
            vec3 wide = pqToNits(texture2D(uPicture, uv).rgb);
            float y = dot(wide, vec3(0.2627, 0.6780, 0.0593));
            // Convert BT.2020 primaries to BT.709 or Display-P3 (D65) in linear light. GLSL uses column order.
            vec3 rgb = uMode == 0
                ? mat3( 1.660491, -0.124550, -0.018151,
                       -0.587641,  1.132900, -0.100579,
                       -0.072850, -0.008350,  1.118730) * wide
                : (uMode == 4 || uMode == 5)
                    ? mat3( 1.343578, -0.065297,  0.002822,
                           -0.282180,  1.075787, -0.019598,
                           -0.061398, -0.010490,  1.016776) * wide
                    : wide;
            // Set diffuse white at 203 nits and map 10,000 nits exactly to peak white.
            float scene = texture2D(uScene, vec2(0.5)).r - 0.5;
            float knee = 203.0 * (1.0 - uWhite) / (uWhite - 0.0203);
            knee *= 1.0 + 0.46 * uAdaptive * scene;
            float scale = (1.0 + knee * 0.0001) / (y + knee);
            float gray = clamp(y * scale, 0.0, 1.0);
            // All trims act on luminance before gamut compression and the output transfer.
            // Soft toe with a finite slope at black and little spill above dark gray.
            float toe = 1.0 + 36.0 * gray;
            float lift = 1.0 + uShadows * (1.0 - gray) / (toe * toe);
            gray *= lift;
            scale *= lift;
            // Smooth bell with zero slope at both endpoints. Leaves near-black detail intact.
            float mid = 1.0 + uMid * gray * (1.0 - gray) * (1.0 - gray);
            gray *= mid;
            scale *= mid;
            // A relative gamma trim, preserving the actual P3/sRGB or 709 output encoding.
            // The positive floor bounds near-black gain. Neutral skips the power function.
            float trim = uGamma == 1.0 ? 1.0 : pow(max(0.00001, gray), uGamma - 1.0);
            scale *= trim;
            gray = clamp(gray * trim, 0.0, 1.0);
            vec3 delta = (rgb - y) * scale;
            // Compress out-of-gamut colors toward equal-luminance gray without hard channel clipping.
            float hi = max(0.00001, max(delta.r, max(delta.g, delta.b)));
            float lo = max(0.00001, -min(delta.r, min(delta.g, delta.b)));
            // Preserve hue and luminance. Roll off the last 15% of available chroma smoothly.
            float utilization = max(hi / max(1e-6, 1.0 - gray), lo / max(1e-6, gray));
            float over = max(0.0, utilization - 0.85);
            float saturation = 1.0 - over * over / ((over + 0.15) * max(0.85, utilization));
            vec3 mapped = clamp(gray + delta * saturation, 0.0, 1.0);
            vec3 outColor;
            if (uMode == 1) {
                outColor = sdr2020(mapped);
            } else if (uMode == 3 || uMode == 5) {
                outColor = mapped;
            } else if (uMode == 4) {
                outColor = srgbOetf(mapped);
            } else {
                outColor = safePow(mapped, 1.0 / 2.2);
            }
            if (uDitherSteps > 0.5) {
                float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
                vec3 dithered = clamp(outColor + (n - 0.5) / uDitherSteps, 0.0, 1.0);
                outColor = mix(outColor, dithered, step(vec3(1.0 / 4096.0), outColor));
            }
            gl_FragColor = vec4(outColor, 1.0);
        }
        """;

    private final GlProgram program;
    private boolean drew;

    private static boolean canRenderFloatFbo() {
        try {
            if (GlUtil.getContextMajorVersion() < 3) return false;
        } catch (Throwable ignored) {
            return false;
        }
        String ver = GLES20.glGetString(GLES20.GL_VERSION);
        String exts = GLES20.glGetString(GLES20.GL_EXTENSIONS);
        boolean advertised = (ver != null && ver.contains("OpenGL ES 3.2"))
                || (exts != null && (exts.contains("GL_EXT_color_buffer_float") || exts.contains("GL_EXT_color_buffer_half_float")));
        int[] prevFbo = new int[1];
        int[] prevTex = new int[1];
        GLES20.glGetIntegerv(GLES30.GL_FRAMEBUFFER_BINDING, prevFbo, 0);
        GLES20.glGetIntegerv(GLES20.GL_TEXTURE_BINDING_2D, prevTex, 0);
        int[] tex = new int[1];
        int[] fbo = new int[1];
        boolean complete = false;
        try {
            while (GLES20.glGetError() != GLES20.GL_NO_ERROR) {}
            GLES20.glGenTextures(1, tex, 0);
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex[0]);
            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GL_RGBA16F, 4, 4, 0,
                    GLES20.GL_RGBA, GL_HALF_FLOAT, null);
            GLES20.glGenFramebuffers(1, fbo, 0);
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
            GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0,
                    GLES20.GL_TEXTURE_2D, tex[0], 0);
            int status = GLES20.glCheckFramebufferStatus(GLES20.GL_FRAMEBUFFER);
            int err = GLES20.glGetError();
            complete = (status == GLES20.GL_FRAMEBUFFER_COMPLETE && err == GLES20.GL_NO_ERROR);
            VodTrace.log("SDR", "fbo_16f_probe advertised=" + advertised + " status=0x"
                    + Integer.toHexString(status) + " gl=" + err + " ok=" + complete);
        } catch (Throwable t) {
            VodTrace.log("SDR", "fbo_16f_probe_err " + t.getClass().getSimpleName());
        } finally {
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, prevFbo[0]);
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, prevTex[0]);
            if (fbo[0] != 0) GLES20.glDeleteFramebuffers(1, fbo, 0);
            if (tex[0] != 0) GLES20.glDeleteTextures(1, tex, 0);
            while (GLES20.glGetError() != GLES20.GL_NO_ERROR) {}
        }
        return complete;
    }

    private static boolean selectPrecision(SdrWindow signal, SdrFrameCheck check) {
        boolean hp = signal.requestWide && canRenderFloatFbo();
        signal.fboPrecisionBits = hp ? 16 : 8;
        check.setHighPrecision(hp);
        return hp;
    }

    RgbToneMap(SdrFrameCheck check, SdrWindow signal, SdrOutput graph) throws VideoFrameProcessingException {
        super(selectPrecision(signal, check), 1);
        this.check = check;
        this.signal = signal;
        this.graph = graph;
        this.highPrecisionFbo = signal.fboPrecisionBits >= 16;
        try {
            program = new GlProgram(VERTEX, FRAGMENT);
            program.setBufferAttribute("aPosition", GlUtil.getNormalizedCoordinateBounds(), 4);
            // Allocate the tiny history buffers once so a live Fixed -> Adaptive switch never recompiles.
            meter = new SceneMeter();
            try { meter.init(VERTEX); }
            catch (GlUtil.GlException fail) { disableMeter(); }
            VodTrace.log("SDR", "rgb_shader_ready gpu=" + GLES20.glGetString(GLES20.GL_RENDERER)
                    + " hpFbo=" + highPrecisionFbo);
        } catch (GlUtil.GlException e) {
            throw new VideoFrameProcessingException(e);
        }
    }

    private void disableMeter() {
        VodTrace.log("SDR", "scene_meter_failed using fixed curve");
        try { meter.release(); } catch (GlUtil.GlException ignored) {}
        meter = null;
    }

    @Override public Size configure(int width, int height) {
        w = signal.inputW = width;
        h = signal.inputH = height;
        VodTrace.log("SDR", "shader_input=" + width + "x" + height + " hpFbo=" + highPrecisionFbo);
        return new Size(width, height);
    }

    @Override public void drawFrame(int texture, long timeUs) throws VideoFrameProcessingException {
        try {
            ToneSettings tone = graph.controls;
            if (graph.timing != null) graph.timing.frame(timeUs);
            if (lastTone != tone) {
                if (meter != null && tone.adaptive && (lastTone == null || !lastTone.adaptive)) meter.reset();
                VodTrace.log("SDR", "tone_applied ptsUs=" + timeUs + " " + tone);
                lastTone = tone;
            }
            int curMode = signal.currentMode();
            boolean linear = SdrWindow.isLinearMode(curMode);
            float ditherSteps = curMode == SdrWindow.MODE_BT709_G22 ? 255f
                    : signal.outputDitherSteps(curMode, highPrecisionFbo);
            if (curMode != lastMode || Float.compare(ditherSteps, lastDither) != 0) {
                lastMode = curMode;
                lastDither = ditherSteps;
                check.setLinearMode(linear);
                VodTrace.log("SDR", "shader_gamut=" + SdrWindow.modeName(curMode)
                        + " reason=" + signal.reason
                        + " hpFbo=" + highPrecisionFbo
                        + " backEnc=" + signal.backBufferEncoding
                        + " winBits=" + signal.redBits + "/" + signal.greenBits + "/" + signal.blueBits
                        + " cfgR=" + signal.cfgRedBits
                        + " float=" + signal.isFloatSurface()
                        + " ditherSteps=" + (int) ditherSteps);
            }
            int scene = texture;
            if (meter != null && tone.adaptive) {
                try { scene = meter.update(texture, timeUs, w, h); }
                catch (GlUtil.GlException fail) { disableMeter(); }
            }
            program.use();
            program.setSamplerTexIdUniform("uScene", scene, 1);
            program.setFloatUniform("uAdaptive", meter != null && tone.adaptive ? 1f : 0f);
            program.setFloatUniform("uWhite", tone.white * 0.01f);
            program.setFloatUniform("uShadows", tone.shadows * 0.85f);
            program.setFloatUniform("uMid", tone.mid * 0.4f);
            program.setFloatUniform("uGamma", tone.gamma / 22f);
            program.setIntUniform("uMode", curMode);
            program.setFloatUniform("uDitherSteps", ditherSteps);
            program.setSamplerTexIdUniform("uPicture", texture, 0);
            program.bindAttributesAndUniforms();
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            GlUtil.checkGlError();
            check.sampleShader(w, h);
            if (!drew) {
                drew = true;
                VodTrace.log("SDR", "rgb_first_draw ptsUs=" + timeUs + " meter=" + (meter != null && tone.adaptive)
                        + " wide=" + (curMode != SdrWindow.MODE_BT709_G22)
                        + " mode=" + SdrWindow.modeName(curMode)
                        + " hpFbo=" + highPrecisionFbo);
            }
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e, timeUs);
        }
    }

    @Override public void release() throws VideoFrameProcessingException {
        try {
            try { if (meter != null) meter.release(); } finally { program.delete(); }
        } catch (GlUtil.GlException e) {
            throw new VideoFrameProcessingException(e);
        } finally {
            super.release();
        }
    }
}