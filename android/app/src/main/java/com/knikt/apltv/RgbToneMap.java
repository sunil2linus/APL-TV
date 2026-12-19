package com.knikt.apltv;

import android.opengl.GLES20;
import androidx.media3.common.VideoFrameProcessingException;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.Size;
import androidx.media3.effect.BaseGlShaderProgram;

/** Compatibility path for GPUs without EXT_YUV_target. Media3 copies the external texture
 * to an RGB texture first. The decoder must still receive the original BT.2020 PQ tags. */
final class RgbToneMap extends BaseGlShaderProgram {
    private final SdrFrameCheck check;
    private int w, h;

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
        uniform sampler2D uPicture;
        varying highp vec2 uv;

        // Inverse ST 2084, returning display light in cd/m^2.
        vec3 pqToNits(vec3 code) {
            vec3 p = pow(clamp(code, 0.0, 1.0), vec3(32.0 / 2523.0));
            vec3 v = max(p - 3424.0 / 4096.0, 0.0) / (2413.0 / 128.0 - (2392.0 / 128.0) * p);
            return 10000.0 * pow(v, vec3(16384.0 / 2610.0));
        }

        void main() {
            vec3 wide = pqToNits(texture2D(uPicture, uv).rgb);
            float y = dot(wide, vec3(0.2627, 0.6780, 0.0593));
            // Convert BT.2020 primaries to BT.709 in linear light. GLSL uses column order.
            vec3 rgb = mat3( 1.660491, -0.124550, -0.018151,
                            -0.587641,  1.132900, -0.100579,
                            -0.072850, -0.008350,  1.118730) * wide;
            // Luminance shoulder with 203-nit diffuse white at ~75% linear SDR.
            float scale = 1.0068 / (y + 68.0);
            float gray = clamp(y * scale, 0.0, 1.0);
            vec3 delta = (rgb - y) * scale;
            // Compress out-of-gamut colors toward equal-luminance gray without hard channel clipping.
            float hi = max(0.00001, max(delta.r, max(delta.g, delta.b)));
            float lo = max(0.00001, -min(delta.r, min(delta.g, delta.b)));
            float saturation = min(1.0, min((1.0 - gray) / hi, gray / lo));
            vec3 linear709 = clamp(gray + delta * saturation, 0.0, 1.0);
            gl_FragColor = vec4(pow(linear709, vec3(1.0 / 2.2)), 1.0);
        }
        """;

    private final GlProgram program;
    private boolean drew;

    RgbToneMap(SdrFrameCheck check) throws VideoFrameProcessingException {
        super(false, 1);
        this.check = check;
        try {
            program = new GlProgram(VERTEX, FRAGMENT);
            program.setBufferAttribute("aPosition", GlUtil.getNormalizedCoordinateBounds(), 4);
            VodTrace.log("SDR", "rgb_shader_ready gpu=" + GLES20.glGetString(GLES20.GL_RENDERER));
        } catch (GlUtil.GlException e) {
            throw new VideoFrameProcessingException(e);
        }
    }

    @Override public Size configure(int width, int height) {
        w = width; h = height;
        return new Size(width, height);
    }

    @Override public void drawFrame(int texture, long timeUs) throws VideoFrameProcessingException {
        try {
            program.use();
            program.setSamplerTexIdUniform("uPicture", texture, 0);
            program.bindAttributesAndUniforms();
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            GlUtil.checkGlError();
            check.sampleShader(w, h);
            if (!drew) {
                drew = true;
                VodTrace.log("SDR", "rgb_first_draw ptsUs=" + timeUs);
            }
        } catch (GlUtil.GlException e) {
            throw VideoFrameProcessingException.from(e, timeUs);
        }
    }

    @Override public void release() throws VideoFrameProcessingException {
        try {
            program.delete();
        } catch (GlUtil.GlException e) {
            throw new VideoFrameProcessingException(e);
        } finally {
            super.release();
        }
    }
}
