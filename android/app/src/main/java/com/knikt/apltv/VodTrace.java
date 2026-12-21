package com.knikt.apltv;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Display;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lightweight persistent VOD discovery trace logger for diagnosing foreground/background
 * probing, rate limits, scraper responses, and Android lifecycle pauses.
 */
final class VodTrace {
    private static final String FILE_NAME = "vod-trace.log";
    private static final long MAX_BYTES = 512L * 1024L;
    private static final int KEEP_BYTES = 300 * 1024;
    private static volatile Context appCtx = null;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "aura-vod-trace");
        t.setDaemon(true);
        return t;
    });

    private VodTrace() {}

    static void init(Context ctx) {
        if (ctx != null && appCtx == null) {
            appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
        }
    }

    private static File logFile(Context ctx) {
        Context c = ctx != null ? ctx : appCtx;
        if (c == null) return null;
        return new File(c.getFilesDir(), FILE_NAME);
    }

    static String sanitize(String s) {
        if (s == null) return "";
        String out = s.replace('\n', ' ').replace('\r', ' ').trim();
        out = out.replaceAll("(?i)(https?|rtsp|rtmp|mms|magnet)://\\S+", "<url>");
        out = out.replaceAll("(?i)magnet:\\?\\S+", "<magnet>");
        out = out.replaceAll("(?i)(token|apikey|api_key|authkey|pass|password|auth|key|username|user)=[^&\\s\"']+", "$1=<redacted>");
        out = out.replaceAll("(?i)/(live|movie|series|timeshift)/[^/\\s\"']+/[^/\\s\"']+/", "/$1/<redacted>/<redacted>/");
        return out;
    }

    private static String sanitizeMultiline(String text) {
        if (text == null || text.isEmpty()) return "";
        String[] lines = text.split("\\r?\\n");
        StringBuilder sb = new StringBuilder(text.length());
        for (int i = 0; i < lines.length; i++) {
            sb.append(sanitize(lines[i])).append('\n');
        }
        return sb.toString();
    }

    static void log(String tag, String msg) {
        final Context c = appCtx;
        if (c == null) return;
        final String ts = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
        final String cleanTag = tag == null ? "LOG" : tag.replace('\n', ' ').trim();
        final String cleanMsg = sanitize(msg);
        final String line = ts + " | " + cleanTag + " | " + cleanMsg + "\n";
        IO.execute(() -> {
            try {
                File f = logFile(c);
                if (f == null) return;
                if (f.exists() && f.length() > MAX_BYTES) {
                    trimFile(f);
                }
                try (FileOutputStream fos = new FileOutputStream(f, true)) {
                    fos.write(line.getBytes(StandardCharsets.UTF_8));
                }
            } catch (Throwable ignored) {}
        });
    }

    static void clear(Context ctx) {
        init(ctx);
        final Context c = appCtx;
        if (c == null) return;
        IO.execute(() -> {
            try {
                File f = logFile(c);
                if (f != null && f.exists()) f.delete();
            } catch (Throwable ignored) {}
        });
    }

    private static void trimFile(File f) {
        try {
            byte[] all = readAllBytes(f);
            if (all.length <= KEEP_BYTES) return;
            int start = all.length - KEEP_BYTES;
            while (start < all.length && all[start] != '\n') start++;
            if (start < all.length) start++;
            try (FileOutputStream fos = new FileOutputStream(f, false)) {
                fos.write(all, start, all.length - start);
            }
        } catch (Throwable ignored) {}
    }

    private static byte[] readAllBytes(File f) {
        if (f == null || !f.exists()) return new byte[0];
        try (FileInputStream fis = new FileInputStream(f);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } catch (Throwable ignored) {
            return new byte[0];
        }
    }

    private static String hdrTypeName(int type) {
        switch (type) {
            case Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION: return "DOLBY_VISION";
            case Display.HdrCapabilities.HDR_TYPE_HDR10: return "HDR10";
            case Display.HdrCapabilities.HDR_TYPE_HLG: return "HLG";
            case Display.HdrCapabilities.HDR_TYPE_HDR10_PLUS: return "HDR10_PLUS";
            default: return "HDR_TYPE_" + type;
        }
    }

    static String buildSystemSnapshot(Activity act) {
        StringBuilder sb = new StringBuilder();
        try {
            PackageInfo pi = act.getPackageManager().getPackageInfo(act.getPackageName(), 0);
            long vCode = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            sb.append("App: ").append(pi.packageName).append(" v").append(pi.versionName).append(" (code ").append(vCode).append(")\n");
        } catch (Throwable ignored) {}
        sb.append("Device: ").append(Build.MANUFACTURER).append(" ").append(Build.MODEL)
          .append(" (device=").append(Build.DEVICE).append(" product=").append(Build.PRODUCT)
          .append(" hw=").append(Build.HARDWARE).append(")\n");
        sb.append("Android: ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT)
          .append(") ABIs=").append(Arrays.toString(Build.SUPPORTED_ABIS)).append("\n");
        sb.append(Debrid.trafficStats(act));
        sb.append("ExoPlayer SDR option: ").append(android.os.Build.VERSION.SDK_INT >= 29).append("\n");

        try {
            ActivityManager am = (ActivityManager) act.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                sb.append("Memory: total=").append(mi.totalMem >> 20).append(" MB, avail=").append(mi.availMem >> 20)
                  .append(" MB, lowMem=").append(mi.lowMemory)
                  .append(", largeHeap=").append(am.getLargeMemoryClass()).append(" MB")
                  .append(", isLowRam=").append(am.isLowRamDevice()).append("\n");
            }
        } catch (Throwable ignored) {}

        try {
            Display d = act.getWindowManager().getDefaultDisplay();
            if (d != null) {
                Display.Mode cur = d.getMode();
                if (cur != null) {
                    sb.append("Display Active Mode: ").append(cur.getPhysicalWidth()).append("x").append(cur.getPhysicalHeight())
                      .append(" @ ").append(String.format(Locale.US, "%.2f", cur.getRefreshRate())).append(" Hz\n");
                }
                Display.Mode[] modes = d.getSupportedModes();
                if (modes != null && modes.length > 0) {
                    Set<String> modeSet = new LinkedHashSet<>();
                    for (Display.Mode m : modes) {
                        modeSet.add(m.getPhysicalWidth() + "x" + m.getPhysicalHeight() + "@" + String.format(Locale.US, "%.2f", m.getRefreshRate()));
                    }
                    sb.append("Display Supported Modes (").append(modes.length).append("): ").append(modeSet).append("\n");
                }
                sb.append("Display isHdr=").append(d.isHdr()).append(" isWideColorGamut=").append(d.isWideColorGamut());
                if (Build.VERSION.SDK_INT >= 29) {
                    android.graphics.ColorSpace pcs = d.getPreferredWideGamutColorSpace();
                    sb.append(" prefWideCs=").append(pcs != null ? pcs.getName() : "none");
                }
                sb.append("\n");
                Display.HdrCapabilities hc = d.getHdrCapabilities();
                if (hc != null) {
                    int[] types = hc.getSupportedHdrTypes();
                    List<String> names = new ArrayList<>();
                    if (types != null) {
                        for (int t : types) names.add(hdrTypeName(t));
                    }
                    sb.append("Display HDR Capabilities: types=").append(names)
                      .append(" maxLum=").append(hc.getDesiredMaxLuminance())
                      .append(" avgLum=").append(hc.getDesiredMaxAverageLuminance())
                      .append(" minLum=").append(hc.getDesiredMinLuminance()).append("\n");
                } else {
                    sb.append("Display HDR Capabilities: null\n");
                }
            }
            if (act.getWindow() != null) {
                int cm = act.getWindow().getColorMode();
                String cmStr = cm == ActivityInfo.COLOR_MODE_HDR ? "HDR"
                    : cm == ActivityInfo.COLOR_MODE_WIDE_COLOR_GAMUT ? "WIDE_COLOR_GAMUT"
                    : cm == ActivityInfo.COLOR_MODE_DEFAULT ? "DEFAULT" : String.valueOf(cm);
                sb.append("Window ColorMode: ").append(cmStr)
                  .append(" isWideColorGamut=").append(act.getWindow().isWideColorGamut()).append("\n");
            }
        } catch (Throwable t) {
            sb.append("Display inspection error: ").append(sanitize(t.getMessage())).append("\n");
        }

        try {
            AudioRouter.Profile ap = AudioRouter.refresh(act);
            sb.append("Audio Route: device=").append(sanitize(ap.deviceName))
              .append(" headphones=").append(ap.isHeadphones)
              .append(" maxCh=").append(ap.maxChannels)
              .append(" spdif=").append(ap.audioSpdif.isEmpty() ? "(none)" : ap.audioSpdif).append("\n");
        } catch (Throwable ignored) {}

        try {
            String[] watchMimes = { "video/dolby-vision", "video/hevc", "video/av01", "video/x-vnd.on2.vp9" };
            MediaCodecInfo[] infos = new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos();
            sb.append("Video Decoders:\n");
            for (String wm : watchMimes) {
                List<String> found = new ArrayList<>();
                for (MediaCodecInfo info : infos) {
                    if (info.isEncoder()) continue;
                    for (String st : info.getSupportedTypes()) {
                        if (!wm.equalsIgnoreCase(st)) continue;
                        String hw = Build.VERSION.SDK_INT >= 29
                            ? (info.isHardwareAccelerated() ? "HW" : "SW") : "?";
                        boolean uhd = false;
                        String profStr = "";
                        try {
                            MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(st);
                            if (caps != null) {
                                MediaCodecInfo.VideoCapabilities vc = caps.getVideoCapabilities();
                                if (vc != null) uhd = vc.areSizeAndRateSupported(3840, 2160, 50);
                                if ("video/dolby-vision".equals(wm) && caps.profileLevels != null) {
                                    Set<Integer> profs = new LinkedHashSet<>();
                                    for (MediaCodecInfo.CodecProfileLevel pl : caps.profileLevels) profs.add(pl.profile);
                                    profStr = " profiles=" + profs;
                                }
                            }
                        } catch (Throwable ignored) {}
                        found.add(info.getName() + "(" + hw + (uhd ? ",4K50" : "") + profStr + ")");
                    }
                }
                sb.append("  ").append(wm).append(": ").append(found.isEmpty() ? "(none)" : found).append("\n");
            }
        } catch (Throwable t) {
            sb.append("Video Decoders error: ").append(sanitize(t.getMessage())).append("\n");
        }
        return sb.toString();
    }

    static byte[] buildDiagReport(Activity act, String metaJson) {
        init(act);
        try { IO.submit(() -> {}).get(2, java.util.concurrent.TimeUnit.SECONDS); } catch (Throwable ignored) {}
        StringBuilder sb = new StringBuilder(32768);
        SimpleDateFormat utcFmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        utcFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
        String localTs = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss Z", Locale.US).format(new Date());
        sb.append("Aura TV Playback Diagnostic Report\n");
        sb.append("Generated: ").append(localTs).append(" (UTC ").append(utcFmt.format(new Date())).append(")\n\n");

        sb.append("=== DEVICE, DISPLAY, HDR, AUDIO & DECODERS ===\n");
        sb.append(buildSystemSnapshot(act)).append("\n");

        JSONObject meta = null;
        try {
            if (metaJson != null && !metaJson.isEmpty()) meta = new JSONObject(metaJson);
        } catch (Throwable ignored) {}

        sb.append("=== AURA TV SETTINGS ===\n");
        if (meta != null && meta.optJSONObject("settings") != null) {
            JSONObject st = meta.optJSONObject("settings");
            List<String> keys = new ArrayList<>();
            for (Iterator<String> it = st.keys(); it.hasNext(); ) keys.add(it.next());
            Collections.sort(keys);
            for (String k : keys) {
                Object v = st.opt(k);
                sb.append("  ").append(k).append(" = ").append(sanitize(v != null ? String.valueOf(v) : "null")).append("\n");
            }
        } else {
            sb.append("  (none provided)\n");
        }
        sb.append("\n");

        sb.append("=== RECENT JS LOG ===\n");
        JSONArray jsLogs = meta != null ? meta.optJSONArray("jsLogs") : null;
        if (jsLogs != null && jsLogs.length() > 0) {
            for (int i = 0; i < jsLogs.length(); i++) {
                sb.append(sanitize(jsLogs.optString(i, ""))).append("\n");
            }
        } else {
            sb.append("  (empty)\n");
        }
        sb.append("\n");

        sb.append("=== NATIVE PLAYBACK & VOD TRACE ===\n");
        File f = logFile(act);
        byte[] raw = readAllBytes(f);
        if (raw.length == 0) {
            sb.append("  (empty - play a video first, then export)\n");
        } else {
            int maxTrace = 240 * 1024;
            int off = 0;
            if (raw.length > maxTrace) {
                off = raw.length - maxTrace;
                while (off < raw.length && raw[off] != '\n') off++;
                if (off < raw.length) off++;
                sb.append("  ...(older lines truncated)...\n");
            }
            String traceText = new String(raw, off, raw.length - off, StandardCharsets.UTF_8);
            sb.append(sanitizeMultiline(traceText));
        }
        return sb.toString().getBytes(StandardCharsets.UTF_8);
    }

    static JSONObject saveReportToDownloads(Activity act, byte[] data, String prefix) {
        JSONObject res = new JSONObject();
        try {
            String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
            String outName = (prefix != null && !prefix.isEmpty() ? prefix : "AuraTV-diag") + "-" + stamp + ".txt";
            Uri savedUri = null;
            String savedLabel = "Downloads/" + outName;

            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, outName);
                cv.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                ContentResolver cr = act.getContentResolver();
                cv.put(MediaStore.Downloads.IS_PENDING, 1);
                savedUri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (savedUri == null) throw new java.io.IOException("Could not create log");
                try {
                    try (OutputStream os = cr.openOutputStream(savedUri)) {
                        if (os == null) throw new java.io.IOException("Could not open log");
                        os.write(data);
                    }
                    cv.clear();
                    cv.put(MediaStore.Downloads.IS_PENDING, 0);
                    if (cr.update(savedUri, cv, null, null) != 1) throw new java.io.IOException("Could not save log");
                } catch (Exception e) {
                    cr.delete(savedUri, null, null);
                    throw e;
                }
            } else {
                File base = act.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (base == null) throw new java.io.IOException("Downloads unavailable");
                File dir = new File(base, "diagnostics");
                if (!dir.mkdirs() && !dir.isDirectory()) throw new java.io.IOException("Could not create log folder");
                File out = new File(dir, outName);
                try (FileOutputStream fos = new FileOutputStream(out, false)) {
                    fos.write(data);
                }
                savedUri = androidx.core.content.FileProvider.getUriForFile(act, act.getPackageName() + ".fileprovider", out);
                savedLabel = out.getAbsolutePath();
            }
            res.put("ok", true);
            res.put("filename", outName);
            res.put("path", savedLabel);
            res.put("bytes", data.length);
            if (savedUri != null) res.put("uri", savedUri.toString());
        } catch (Throwable t) {
            try {
                res.put("ok", false);
                res.put("error", sanitize(t.getMessage()));
            } catch (Throwable ignored) {}
        }
        return res;
    }

    static boolean shareFileUri(Activity act, String uriStr, String subject, Runnable failed) {
        if (act == null || uriStr == null || uriStr.isEmpty()) return false;
        try {
            final Uri shareUri = Uri.parse(uriStr);
            final String title = (subject != null && !subject.isEmpty()) ? subject : "AuraTV-diag.txt";
            act.runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_SUBJECT, title);
                    send.putExtra(Intent.EXTRA_STREAM, shareUri);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    act.startActivity(Intent.createChooser(send, "Share Aura TV Diagnostic Log"));
                } catch (Exception e) { failed.run(); }
            });
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static String export(Activity act, boolean share) {
        init(act);
        try {
            // Flush pending writes by running a no-op barrier on the single-threaded IO executor
            try { IO.submit(() -> {}).get(2, java.util.concurrent.TimeUnit.SECONDS); } catch (Throwable ignored) {}
            File f = logFile(act);
            byte[] data = readAllBytes(f);
            if (data.length == 0) {
                return "{\"ok\":false,\"error\":\"No discovery log entries yet\"}";
            }
            String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
            String outName = "AuraTV-vod-log-" + stamp + ".txt";
            Uri savedUri = null;
            String savedLabel = "Downloads/" + outName;

            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, outName);
                cv.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                ContentResolver cr = act.getContentResolver();
                savedUri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (savedUri != null) {
                    try (OutputStream os = cr.openOutputStream(savedUri)) {
                        if (os != null) os.write(data);
                    }
                }
            } else {
                File dir = act.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir != null) {
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, outName);
                    try (FileOutputStream fos = new FileOutputStream(out, false)) {
                        fos.write(data);
                    }
                    savedLabel = out.getAbsolutePath();
                }
            }

            if (share && savedUri != null) {
                final Uri shareUri = savedUri;
                act.runOnUiThread(() -> {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_SUBJECT, outName);
                        send.putExtra(Intent.EXTRA_STREAM, shareUri);
                        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        act.startActivity(Intent.createChooser(send, "Share Aura TV VOD Log"));
                    } catch (Throwable ignored) {}
                });
            }

            return "{\"ok\":true,\"path\":" + org.json.JSONObject.quote(savedLabel) + ",\"bytes\":" + data.length + "}";
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":" + org.json.JSONObject.quote(String.valueOf(t.getMessage())) + "}";
        }
    }
}
