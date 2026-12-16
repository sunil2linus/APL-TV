package com.knikt.apltv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * Phones only: "Updating catalog…" while the Home check (js/stremio.js pumpHas) has a big backlog of new titles, so the
 * scan finishes when you leave the app. Android 15+ blocks a backgrounded app's network a few seconds after onStop and
 * freezes it about a minute later unless a foreground service runs. Started by the page while the app is on screen
 * (Android refuses a start from the background), stopped by the page once the backlog is done, when Wi-Fi is lost, or
 * here after MAX_MS at the latest. A partial wake lock (same cap) keeps the scan going with the screen off.
 */
public final class CatalogService extends Service {
    private static final String CHANNEL = "catalog";
    private static final int NOTE_ID = 4711;
    private static final long MAX_MS = 30 * 60 * 1000L;
    static volatile boolean running = false;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable cap = () -> {
        VodTrace.log("CATALOG", "stop cap=" + (MAX_MS / 60000) + "m");
        stopSelf();
    };
    private PowerManager.WakeLock wake;

    static void start(Context ctx, int left, String title, String text) {
        Intent i = new Intent(ctx, CatalogService.class).putExtra("left", left).putExtra("title", title).putExtra("text", text);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable t) {
            // ForegroundServiceStartNotAllowedException (app already in the background): the scan waits for the next open
            VodTrace.log("CATALOG", "start refused " + t.getClass().getSimpleName());
        }
    }

    static void update(Context ctx, int left, String title, String text) {
        if (!running) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTE_ID, build(ctx, title, text));
        } catch (Throwable ignored) {
        }
    }

    static void stop(Context ctx) {
        if (!running) return;
        try {
            ctx.stopService(new Intent(ctx, CatalogService.class));
        } catch (Throwable ignored) {
        }
    }

    private static Notification build(Context ctx, String title, String text) {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            b = new Notification.Builder(ctx, CHANNEL);
        } else {
            b = new Notification.Builder(ctx);
        }
        Intent open = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        b.setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent != null ? intent.getStringExtra("title") : null;
        String text = intent != null ? intent.getStringExtra("text") : null;
        int left = intent != null ? intent.getIntExtra("left", 0) : 0;
        if (title == null || title.isEmpty()) title = "Aura TV";
        if (text == null) text = "";
        Notification n = build(this, title, text);
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTE_ID, n);
        } catch (Throwable t) {
            VodTrace.log("CATALOG", "startForeground refused " + t.getClass().getSimpleName());
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!running) {
            running = true;
            VodTrace.log("CATALOG", "start left=" + left);
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AuraTV:catalog");
                    wake.setReferenceCounted(false);
                    wake.acquire(MAX_MS);
                }
            } catch (Throwable ignored) {
            }
            handler.postDelayed(cap, MAX_MS);
        }
        return START_NOT_STICKY;
    }

    /* Android 15+: the daily dataSync allowance ran out */
    @Override
    public void onTimeout(int startId, int fgsType) {
        VodTrace.log("CATALOG", "stop timeout");
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacks(cap);
        try {
            if (wake != null && wake.isHeld()) wake.release();
        } catch (Throwable ignored) {
        }
        wake = null;
        VodTrace.log("CATALOG", "stop");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
