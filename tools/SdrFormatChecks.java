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
        System.out.println("14 SDR input routing checks passed");
    }
}
