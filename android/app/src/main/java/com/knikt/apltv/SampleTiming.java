package com.knikt.apltv;

import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicLongArray;

/**
 * Optional viewer diagnostics only. A type-62 Annex B header near the tail of a clear
 * access unit is a candidate, not proof of a valid RPU or of a particular compatibility ID.
 * Never retain video payloads, call a parser or use these measurements to adjust pixels.
 */
final class SampleTiming {
    private static final int CAPACITY = 128;
    private final AtomicLongArray stamps = new AtomicLongArray(CAPACITY);
    private final byte[] scratch = new byte[4096];
    private volatile int samples, candidates, cuts, frames, matched;
    private volatile boolean eligible;
    private volatile long worstUs;

    void format(boolean allowed) {
        eligible = allowed;
        flush();
    }
    void flush() {
        for (int i = 0; i < CAPACITY; i++) stamps.set(i, Long.MIN_VALUE);
    }
    void observe(ByteBuffer source, long pts) {
        if (!eligible) return;
        long start = System.nanoTime();
        int count = Math.min(source.remaining(), scratch.length);
        if (count < source.remaining()) cuts++;
        ByteBuffer view = source.duplicate();
        view.position(view.limit() - count);
        view.get(scratch, 0, count);
        boolean found = false;
        for (int i = count - 2; i >= 3; i--) {
            if (scratch[i] == 0x7c && scratch[i+1] == 1 && scratch[i-1] == 1
                    && scratch[i-2] == 0 && scratch[i-3] == 0) {
                found = true;
                break;
            }
        }
        stamps.set(samples % CAPACITY, found ? pts : Long.MIN_VALUE);
        samples++;
        if (found) candidates++;
        worstUs = Math.max(worstUs, (System.nanoTime()-start)/1000);
    }
    void frame(long pts) {
        if (!eligible) return;
        frames++;
        for (int i = 0; i < CAPACITY; i++) {
            if (stamps.get(i) == pts && stamps.compareAndSet(i, pts, Long.MIN_VALUE)) {
                matched++;
                return;
            }
        }
    }
    String summary() {
        return "p8Probe samples=" + samples + " tailOnly=" + cuts + " nal62Candidates=" + candidates
                + " glFrames=" + frames + " matchedPts=" + matched + " worstScanUs=" + worstUs;
    }
}
