package com.knikt.apltv;

import androidx.media3.common.C;
import androidx.media3.common.ColorInfo;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.container.NalUnitUtil;

/** Per-player evidence. Never infer HDR from bit depth, filename, display or DV level. */
final class HdrEvidence {
    private static final int UNSET = Format.NO_VALUE;
    private static final int WIDE = C.COLOR_SPACE_BT2020, PQ = C.COLOR_TRANSFER_ST2084;
    final boolean convert, canProbe;
    private static final String MISSING = "missing color info";
    final String reason;
    final int range;
    private HdrEvidence(boolean map, boolean probe, String why, int range) {
        convert = map; canProbe = probe; reason = why; this.range = range;
    }
    private static HdrEvidence skip(String why) {
        return new HdrEvidence(false, false, why, UNSET);
    }
    static HdrEvidence inspect(Format f) {
        boolean dv = MimeTypes.VIDEO_DOLBY_VISION.equals(f.sampleMimeType);
        if (f.drmInitData != null || f.cryptoType != C.CRYPTO_TYPE_NONE) return skip("protected video");
        if (!dv && !MimeTypes.VIDEO_H265.equals(f.sampleMimeType)) return skip("other video format");
        ColorInfo c = f.colorInfo;
        int space = c == null ? UNSET : c.colorSpace, transfer = c == null ? UNSET : c.colorTransfer;
        int range = c == null ? UNSET : c.colorRange;
        if (!SdrOutput.accepts(f.sampleMimeType, f.codecs, false, WIDE, PQ)) return skip("incompatible DV profile");
        if ((space != UNSET && space != WIDE) || (transfer != UNSET && transfer != PQ))
            return skip("non-PQ or non-BT.2020");
        if (SdrOutput.accepts(f.sampleMimeType, f.codecs, false, space, transfer))
            return new HdrEvidence(true, false, space == WIDE && transfer == PQ ? "format PQ" : "DV P7 base", range);

        // Media3 supplies HEVC initialization NALs as start-code prefixed arrays, often concatenated.
        // Parse layer zero only. A conflicting declaration takes precedence over a positive match.
        return scan(f.initializationData, range, !dv);
    }

    private static HdrEvidence scan(java.util.List<byte[]> headers, int range, boolean decoderAllowed) {
        int budget = 262144;
        boolean pq = false;
        for (byte[] data : headers) {
            if ((budget -= data.length) < 0) return skip("oversize HEVC headers");
            boolean[] prefix = new boolean[3];
            int start = NalUnitUtil.findNalUnit(data, 0, data.length, prefix);
            while (start + 5 <= data.length) {
                int pos = start + 3;
                int next = NalUnitUtil.findNalUnit(data, pos + 2, data.length, prefix);
                start = next;
                if ((data[pos] & 255) != 66 || (data[pos+1] & 248) != 0) continue;
                try {
                    NalUnitUtil.H265SpsData s = NalUnitUtil.parseH265SpsNalUnit(data, pos, next, null);
                    if ((s.colorSpace != UNSET && s.colorSpace != WIDE)
                            || (s.colorTransfer != UNSET && s.colorTransfer != PQ))
                        return skip("non-PQ or conflicting SPS");
                    if (s.colorSpace == WIDE && s.colorTransfer == PQ) {
                        pq = true;
                        if (range == UNSET) range = s.colorRange;
                    }
                } catch (RuntimeException malformed) {
                    return skip("invalid HEVC header");
                }
            }
        }
        if (pq) return new HdrEvidence(true, false, "HEVC SPS PQ", range);
        // A native Dolby decoder's output does not prove its base layer is PQ.
        return new HdrEvidence(false, decoderAllowed, MISSING, range);
    }

    static final class Session {
        // Bounded, playback-local. A collected key must not discard contradictory SPS evidence.
        private final java.util.Map<Format, HdrEvidence> results = new java.util.LinkedHashMap<Format, HdrEvidence>(16, .75f, true) {
            @Override protected boolean removeEldestEntry(java.util.Map.Entry<Format, HdrEvidence> e) {
                return size() > 32;
            }
        };
        private Format promoted;
        private HdrEvidence promotedEvidence;
        synchronized boolean needsSample(Format f) {
            return promoted == null && MISSING.equals(get(f).reason);
        }
        synchronized boolean sample(Format f, java.nio.ByteBuffer buffer) {
            if (!needsSample(f)) return false;
            java.nio.ByteBuffer view = buffer.duplicate();
            byte[] prefix = new byte[Math.min(view.remaining(), 65536)];
            view.get(prefix);
            HdrEvidence found = scan(java.util.Collections.singletonList(prefix), get(f).range, false);
            if (!found.convert) {
                if (!MISSING.equals(found.reason)) results.put(f, found);
                return false;
            }
            promoted = f;
            promotedEvidence = new HdrEvidence(true, false, "in-band SPS PQ", found.range);
            return true;
        }
        synchronized HdrEvidence get(Format f) {
            if (promoted != null && promoted.equals(f)) return promotedEvidence;
            HdrEvidence e = results.get(f);
            if (e == null) { e = inspect(f); results.put(f, e); }
            return e;
        }
        synchronized boolean confirm(Format f, int space, int transfer, int range) {
            if (promoted != null || !get(f).canProbe || space != WIDE || transfer != PQ) return false;
            int validRange = range == C.COLOR_RANGE_FULL || range == C.COLOR_RANGE_LIMITED
                    ? range : get(f).range;
            promoted = f;
            promotedEvidence = new HdrEvidence(true, false, "decoder PQ", validRange);
            return true;
        }
    }
}
