package com.knikt.apltv;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import java.nio.ByteBuffer;
import java.util.Arrays;

/** Run on Android. These SPS fixtures are from synthetic 960x540 Main10 x265 clips. */
public final class HdrEvidenceChecks {
    private static byte[] sps(String color) {
        String hex = "0000000142010102200000030090000003000003005aa0078200887db6595952930bc05a"
                + color + "820000030002000003003010";
        byte[] b = new byte[hex.length()/2];
        for (int i=0; i<b.length; i++) b[i] = (byte)Integer.parseInt(hex.substring(i*2, i*2+2), 16);
        return b;
    }
    private static Format track(String dv, byte[]... csd) {
        return new Format.Builder().setSampleMimeType(dv == null ? MimeTypes.VIDEO_H265 : MimeTypes.VIDEO_DOLBY_VISION)
                .setCodecs(dv).setInitializationData(Arrays.asList(csd)).build();
    }
    private static void expect(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }
    public static void run() {
        byte[] pq = sps("848804"), hlg = sps("848904"), sdr = sps("808080");
        String dv = "hev1.08.06";
        expect(HdrEvidence.inspect(track(null,pq)).convert, "HEVC missing color");
        expect(HdrEvidence.inspect(track(dv,pq)).convert, "P8 missing color");
        expect(!HdrEvidence.inspect(track(dv,hlg)).convert, "P8 HLG");
        expect(!HdrEvidence.inspect(track(dv,sdr)).convert, "P8 SDR");
        expect(!HdrEvidence.inspect(track(dv,pq,hlg)).convert, "conflict");
        expect(!HdrEvidence.inspect(track("dvhe.05.06",pq)).convert, "P5");
        expect(!HdrEvidence.inspect(track(dv,new byte[]{0,0,1,66,1})).convert, "truncated");
        expect(!HdrEvidence.inspect(track(null,new byte[262145])).convert, "oversize");
        Format missing = track(dv);
        HdrEvidence.Session session = new HdrEvidence.Session();
        expect(!session.confirm(missing,C.COLOR_SPACE_BT2020,C.COLOR_TRANSFER_ST2084,2), "DV decoder cannot prove base");
        ByteBuffer input = ByteBuffer.wrap(pq);
        expect(session.sample(missing,input) && input.position()==0, "in-band, preserving buffer");
        expect(!session.sample(missing,input) && session.get(missing).convert, "reselect once");
        expect(!session.get(track(null)).convert, "track isolation");
        session = new HdrEvidence.Session();
        expect(!session.get(missing).convert, "new playback isolation");
        expect(!session.confirm(track(null),C.COLOR_SPACE_BT2020,C.COLOR_TRANSFER_HLG,2), "decoder HLG");
        expect(session.confirm(track(null),C.COLOR_SPACE_BT2020,C.COLOR_TRANSFER_ST2084,2), "decoder PQ");
        expect(!session.confirm(track(null),C.COLOR_SPACE_BT2020,C.COLOR_TRANSFER_ST2084,2), "decoder once");
        expect(ToneSettings.parse("fixed,95,-3").white==90 && ToneSettings.parse("fixed,95,-3").shadows==0, "clamp");
        expect(ToneSettings.parse("oops")==ToneSettings.DEFAULT, "default");
    }
}
