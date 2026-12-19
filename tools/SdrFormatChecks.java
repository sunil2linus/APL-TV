package com.knikt.apltv;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;

/** Host JVM smoke test. Classpath includes compiled app classes, Media3 and android.jar. */
public final class SdrFormatChecks {
    static void check(boolean expect, String mime, String codec, boolean protectedVideo, int space, int transfer) {
        if (SdrOutput.accepts(mime, codec, protectedVideo, space, transfer) != expect) {
            throw new AssertionError(codec + " " + space + "/" + transfer);
        }
    }
    static void assertEq(int actual, int expect, String label) {
        if (actual != expect) throw new AssertionError(label + ": got " + actual + " expected " + expect);
    }
    static void assertTrue(boolean cond, String label) {
        if (!cond) throw new AssertionError(label);
    }
    public static void main(String[] args) {
        String dv = MimeTypes.VIDEO_DOLBY_VISION, hevc = MimeTypes.VIDEO_H265;
        int wide = C.COLOR_SPACE_BT2020, pq = C.COLOR_TRANSFER_ST2084, unknown = Format.NO_VALUE;
        check(true, hevc, "hvc1.2.4.L150.90", false, wide, pq);
        check(true, dv, "dvhe.07.06", false, unknown, unknown);
        check(true, dv, "dvh1.07.06", false, wide, pq);
        check(true, dv, "hev1.08.05", false, wide, pq);
        check(true, dv, "dvhe.08.06", false, wide, pq);
        check(false, dv, "hev1.08.06", false, unknown, unknown);
        check(false, dv, "dvhe.08.06", false, wide, C.COLOR_TRANSFER_HLG);
        check(false, dv, "dvhe.05.06", false, wide, pq);
        check(false, dv, null, false, wide, pq);
        check(false, dv, "dvhe.07.06", false, wide, C.COLOR_TRANSFER_SDR);
        check(false, hevc, "hvc1.2.4.H150.B0", false, C.COLOR_SPACE_BT709, C.COLOR_TRANSFER_SDR);
        check(false, hevc, null, true, wide, pq);
        check(false, hevc, null, false, unknown, pq);
        check(false, MimeTypes.VIDEO_AV1, "av01", false, wide, pq);

        // Verify Android DataSpace constants and SdrWindow mode mappings.
        assertTrue(SdrWindow.isLinearDataspace(SdrWindow.DS_BT2020_LINEAR), "linear full");
        assertTrue(SdrWindow.isLinearDataspace(SdrWindow.DS_BT2020_LINEAR_EXT), "linear ext");
        assertTrue(!SdrWindow.isLinearDataspace(SdrWindow.DS_BT2020_SMPTE170M), "smpte170m not linear");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_BT2020_SMPTE170M), SdrWindow.MODE_BT2020_SMPTE170M, "mode 170m");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_BT2020_G22), SdrWindow.MODE_BT2020_G22, "mode g22");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_BT2020_LINEAR), SdrWindow.MODE_BT2020_LINEAR, "mode lin");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_BT2020_LINEAR_EXT), SdrWindow.MODE_BT2020_LINEAR, "mode lin ext");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_UNKNOWN), SdrWindow.MODE_BT709_G22, "mode fallback");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_DISPLAY_P3), SdrWindow.MODE_DISPLAY_P3_SRGB, "mode p3 srgb default");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_DISPLAY_P3, false), SdrWindow.MODE_DISPLAY_P3_SRGB, "mode p3 srgb");
        assertEq(SdrWindow.modeForDataspace(SdrWindow.DS_DISPLAY_P3, true), SdrWindow.MODE_DISPLAY_P3_LINEAR, "mode p3 hw srgb");
        assertTrue(SdrWindow.isLinearMode(SdrWindow.MODE_BT2020_LINEAR), "isLinear bt2020");
        assertTrue(SdrWindow.isLinearMode(SdrWindow.MODE_DISPLAY_P3_LINEAR), "isLinear p3");
        assertTrue(!SdrWindow.isLinearMode(SdrWindow.MODE_DISPLAY_P3_SRGB), "p3 srgb not linear");
        assertTrue(!SdrWindow.isLinearMode(SdrWindow.MODE_BT2020_SMPTE170M), "2020 170m not linear");
        assertTrue(!SdrWindow.isLinearMode(SdrWindow.MODE_BT2020_G22), "2020 g22 not linear");
        assertTrue(!SdrWindow.isLinearMode(SdrWindow.MODE_BT709_G22), "709 not linear");
        assertEq(SdrWindow.parseGamut(null), SdrWindow.GAMUT_BT709, "gamut null");
        assertEq(SdrWindow.parseGamut("bt709"), SdrWindow.GAMUT_BT709, "gamut bt709");
        assertEq(SdrWindow.parseGamut("p3"), SdrWindow.GAMUT_DISPLAY_P3, "gamut p3");
        assertEq(SdrWindow.parseGamut("Display-P3"), SdrWindow.GAMUT_DISPLAY_P3, "gamut display-p3");
        assertEq(SdrWindow.parseGamut("bt2020"), SdrWindow.GAMUT_BT2020, "gamut bt2020");
        assertEq(SdrWindow.parseGamut("1"), SdrWindow.GAMUT_BT2020, "gamut legacy 1");
        assertTrue("P3".equals(SdrWindow.gamutName(SdrWindow.GAMUT_DISPLAY_P3)), "gamutName p3");
        assertTrue("BT2020".equals(SdrWindow.gamutName(SdrWindow.GAMUT_BT2020)), "gamutName 2020");
        assertTrue("BT709".equals(SdrWindow.gamutName(SdrWindow.GAMUT_BT709)), "gamutName 709");
        assertTrue("p3".equals(SdrWindow.dsName(SdrWindow.DS_DISPLAY_P3)), "dsName p3");
        assertTrue(!SdrWindow.hasEglExt("EGL_EXT_gl_colorspace_display_p3_passthrough,EGL_EXT_gl_colorspace_bt2020_linear", "EGL_EXT_gl_colorspace_display_p3"), "exact egl token no false positive");
        assertTrue(SdrWindow.hasEglExt("EGL_EXT_gl_colorspace_display_p3_passthrough,EGL_EXT_gl_colorspace_display_p3", "EGL_EXT_gl_colorspace_display_p3"), "exact egl token match");
        assertTrue("BT2020_LINEAR".equals(SdrWindow.modeName(SdrWindow.MODE_BT2020_LINEAR)), "modeName");
        assertTrue("DISPLAY_P3_SRGB".equals(SdrWindow.modeName(SdrWindow.MODE_DISPLAY_P3_SRGB)), "modeName p3 srgb");
        assertTrue("BT.2020 Linear".equals(SdrWindow.modeLabel(SdrWindow.MODE_BT2020_LINEAR)), "modeLabel");

        // Verify cropped-4K UHD input detection (e.g. 3832x1596 scope, 2880x2160 4:3) vs 1440p/1080p.
        assertTrue(SdrOutput.isUhdInput(3840, 2160), "4k full");
        assertTrue(SdrOutput.isUhdInput(3832, 1596), "4k scope cropped");
        assertTrue(SdrOutput.isUhdInput(3680, 1536), "4k ultrawide");
        assertTrue(SdrOutput.isUhdInput(2880, 2160), "4k 4:3 pillarboxed");
        assertTrue(!SdrOutput.isUhdInput(2560, 1440), "1440p not 4k");
        assertTrue(!SdrOutput.isUhdInput(2048, 1080), "2k dci not 4k");
        assertTrue(!SdrOutput.isUhdInput(1920, 1080), "1080p not 4k");
        assertTrue(!SdrOutput.isUhdInput(0, 0), "0x0 not 4k");
        assertTrue(!SdrOutput.isUhdInput(-1, -1), "unset not 4k");

        // Verify FP16 linear surface disables 8-bit linear dithering even if GL_RED_BITS reports 8.
        SdrWindow fp16Win = new SdrWindow(true);
        fp16Win.eglConfigLabel = "fp16";
        fp16Win.setColorFormat(8, 8, 8, 8, 16, true);
        assertTrue(fp16Win.isFloatSurface(), "fp16 float flag");
        assertEq(fp16Win.effectiveBits(), 16, "fp16 effective bits");
        assertTrue(fp16Win.linearDitherSteps() == 0f, "fp16 no linear dither");
        assertTrue(fp16Win.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_SRGB, true) == 0f, "fp16 no output dither");
        assertTrue("16F".equals(fp16Win.bitDepthLabel()), "fp16 label");
        assertTrue("16F".equals(fp16Win.shortBitTag()), "fp16 tag");

        SdrWindow tenBitWin = new SdrWindow(true);
        tenBitWin.eglConfigLabel = "1010102";
        tenBitWin.setColorFormat(10, 10, 10, 2, 10, false);
        assertTrue(!tenBitWin.isFloatSurface(), "10-bit fixed");
        assertEq(tenBitWin.effectiveBits(), 10, "10-bit effective");
        assertTrue(tenBitWin.linearDitherSteps() == 1023f, "10-bit dither steps");
        assertTrue(tenBitWin.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_SRGB, true) == 1023f, "10-bit p3 dither steps");
        assertTrue(tenBitWin.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_LINEAR, true) == 0f, "10-bit hw srgb no shader dither");
        assertTrue("10-bit".equals(tenBitWin.bitDepthLabel()), "10-bit label");

        SdrWindow eightBitWin = new SdrWindow(true);
        eightBitWin.eglConfigLabel = "8888";
        eightBitWin.setColorFormat(8, 8, 8, 8, 8, false);
        assertTrue(!eightBitWin.isFloatSurface(), "8-bit fixed");
        assertEq(eightBitWin.effectiveBits(), 8, "8-bit effective");
        assertTrue(eightBitWin.linearDitherSteps() == 255f, "8-bit dither steps");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_SRGB, true) == 255f, "8-bit p3 srgb dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_SRGB, false) == 0f, "8-bit no hpFbo no dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_DISPLAY_P3_LINEAR, true) == 0f, "8-bit p3 hw srgb no dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_BT2020_SMPTE170M, true) == 255f, "8-bit 2020 170m dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_BT2020_G22, true) == 255f, "8-bit 2020 g22 dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_BT2020_LINEAR, true) == 0f, "8-bit 2020 linear no dither");
        assertTrue(eightBitWin.outputDitherSteps(SdrWindow.MODE_BT709_G22, true) == 0f, "8-bit bt709 no dither");
        assertTrue("8-bit".equals(eightBitWin.bitDepthLabel()), "8-bit label");

        System.out.println("68 SDR format, gamut, resolution, FP16, dither & dataspace checks passed");
    }
}