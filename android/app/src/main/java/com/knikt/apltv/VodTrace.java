package com.knikt.apltv;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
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

    static void log(String tag, String msg) {
        final Context c = appCtx;
        if (c == null) return;
        final String ts = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
        final String cleanTag = tag == null ? "LOG" : tag.replace('\n', ' ').trim();
        final String cleanMsg = msg == null ? "" : msg.replace('\n', ' ').replace('\r', ' ').trim();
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
