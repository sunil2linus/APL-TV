package com.knikt.apltv;

import android.opengl.GLES20;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;

/** GPU-only meter. Two 1x1 history buffers, no CPU readback or full-size scene copies. */
final class SceneMeter {
    private static final String FRAGMENT = """
        precision highp float;
        uniform highp sampler2D uFrame;
        uniform sampler2D uHistory;
        uniform float uBlend;
        void main() {
            float sum = 0.0, weight = 0.0, bright = 0.0;
            for (int j = 0; j < 8; ++j) {
                for (int i = 0; i < 16; ++i) {
                    vec2 p = (vec2(float(i), float(j)) + 0.5) / vec2(16.0, 8.0);
                    // Approximate scene brightness in perceptual PQ code space. Ignore letterboxing.
                    float v = dot(texture2D(uFrame, p).rgb, vec3(0.2627, 0.6780, 0.0593));
                    float w = smoothstep(0.012, 0.055, v);
                    weight += w;
                    sum += w * min(v, 0.76);
                    bright += smoothstep(0.52, 0.76, v);
                }
            }
            float mean = sum / max(1.0, weight);
            float target = clamp(0.5 + (mean - 0.32) * 1.75 + 0.4 * bright / max(1.0, weight), 0.0, 1.0);
            float prev = texture2D(uHistory, vec2(0.5)).r;
            if (weight < 5.0) target = uBlend >= 1.0 ? 0.5 : prev;
            float blend = mix(uBlend, 0.58, smoothstep(0.38, 0.68, abs(prev - target)));
            gl_FragColor = vec4(mix(prev, target, max(uBlend, blend)), 0.0, 0.0, 1.0);
        }
        """;
    private final int[] tex = new int[2], fb = new int[2], saved = new int[1];
    private GlProgram program;
    private long last = Long.MIN_VALUE;
    private int current;

    void init(String vertex) throws GlUtil.GlException {
        program = new GlProgram(vertex, FRAGMENT);
        program.setBufferAttribute("aPosition", GlUtil.getNormalizedCoordinateBounds(), 4);
        GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, saved, 0);
        try {
            GLES20.glGenFramebuffers(2, fb, 0);
            for (int i = 0; i < 2; i++) {
                tex[i] = GlUtil.createTexture(1, 1, false);
                GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fb[i]);
                GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0,
                        GLES20.GL_TEXTURE_2D, tex[i], 0);
                GLES20.glClearColor(0.5f, 0f, 0f, 1f);
                GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
            }
            GlUtil.checkGlError();
        } finally {
            GLES20.glClearColor(0f, 0f, 0f, 0f);
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, saved[0]);
        }
    }

    void reset() { last = Long.MIN_VALUE; }
    int update(int frame, long pts, int w, int h) throws GlUtil.GlException {
        boolean reset = last == Long.MIN_VALUE || pts < last || pts - last > 600000;
        if (!reset && pts - last < 125000) return tex[current];
        float blend = reset ? 1f : (float) (1 - Math.exp(-(pts - last) / 780000.0));
        GLES20.glGetIntegerv(GLES20.GL_FRAMEBUFFER_BINDING, saved, 0);
        try {
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fb[1-current]);
            GLES20.glViewport(0, 0, 1, 1);
            program.use();
            program.setSamplerTexIdUniform("uFrame", frame, 0);
            program.setSamplerTexIdUniform("uHistory", tex[current], 1);
            program.setFloatUniform("uBlend", blend);
            program.bindAttributesAndUniforms();
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            GlUtil.checkGlError();
            current = 1-current;
            last = pts;
            return tex[current];
        } finally {
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, saved[0]);
            GLES20.glViewport(0, 0, w, h);
        }
    }
    void release() throws GlUtil.GlException {
        GLES20.glDeleteFramebuffers(2, fb, 0);
        GLES20.glDeleteTextures(2, tex, 0);
        if (program != null) program.delete();
    }
}
