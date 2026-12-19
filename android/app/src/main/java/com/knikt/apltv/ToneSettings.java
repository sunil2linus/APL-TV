package com.knikt.apltv;

/** Immutable snapshots. Only a single volatile reference crosses into the GL draw loop. */
final class ToneSettings {
    static final ToneSettings DEFAULT = new ToneSettings(true, 75, 0, 22, 0, false);
    final boolean adaptive, telemetry;
    final int white, shadows, gamma, mid;
    private ToneSettings(boolean adaptive, int white, int shadows, int gamma, int mid, boolean telemetry) {
        this.adaptive = adaptive;
        this.white = Math.max(55, Math.min(90, white));
        this.shadows = Math.max(0, Math.min(3, shadows));
        this.gamma = Math.max(18, Math.min(25, gamma));
        this.mid = Math.max(-3, Math.min(3, mid));
        this.telemetry = telemetry;
    }
    static ToneSettings parse(String value) {
        try {
            String[] v = value.split(",");
            if (v.length == 3 || v.length == 6) return new ToneSettings(!"fixed".equals(v[0]),
                    Integer.parseInt(v[1]), Integer.parseInt(v[2]), v.length == 6 ? Integer.parseInt(v[3]) : 22,
                    v.length == 6 ? Integer.parseInt(v[4]) : 0, v.length == 6 && "1".equals(v[5]));
        } catch (RuntimeException ignored) {}
        return DEFAULT;
    }
    @Override public String toString() {
        return "adaptive=" + adaptive + " white=" + white + " shadows=" + shadows
                + " gamma=" + gamma / 10f + " mid=" + mid;
    }
}
