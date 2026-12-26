package com.knikt.apltv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.SparseIntArray;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

/* APL TV on Android: the same web app as on Samsung and LG, in a WebView, over the video.
   - The page (assets/app) is drawn transparent over the video plane (Player.java, ExoPlayer), as on
     Samsung where AVPlay is under the page.
   - The remote: the arrows, OK, Back, the media, channel, colour and number keys are sent to the page
     with Samsung's key codes, so the app's code is the same everywhere (while text is typed, the
     keys go to the keyboard instead).
   - window.APLAndroid: what the page asks of Android (the player, quitting, the helper service). */
public class MainActivity extends Activity {
    private WebView web;
    private Player player;
    private volatile String pendingUrl = null;
    private volatile boolean pendingSdr, pendingUhd, pendingWide, pendingWcgWin;
    private volatile ToneSettings pendingTone = ToneSettings.DEFAULT;
    private volatile int pendingGamut = SdrWindow.GAMUT_BT709;
    private final java.util.List<String[]> pendingProps = new java.util.concurrent.CopyOnWriteArrayList<>();
    private Helper helper;
    private volatile boolean editing = false;
    private volatile String displayMode = "auto";
    private float leftEdgeAt = 0.6f;       // the height of the last swipe from the left edge, 0 to 1 (leftEdge)
    // Serialize permission, download and installer transitions on the activity thread.
    private boolean apkUpdating, resumed, launchWhenFocused, installerOpen;
    private String pendingApkUrl;
    private volatile java.io.File downloadedApk;
    private volatile String downloadedVersion = "";
    private final Runnable installerTimeout = () -> {
        if (installerOpen && resumed && hasWindowFocus()) installerReturned();
    };
    // What APL TV was opened for (APL Launcher's Top Shelf: resume=<title>, channel=<channel>…), read once by the page
    private volatile String request = "";

    private static final SparseIntArray KEYS = new SparseIntArray();
    static {
        KEYS.put(KeyEvent.KEYCODE_DPAD_UP, 38);
        KEYS.put(KeyEvent.KEYCODE_DPAD_DOWN, 40);
        KEYS.put(KeyEvent.KEYCODE_DPAD_LEFT, 37);
        KEYS.put(KeyEvent.KEYCODE_DPAD_RIGHT, 39);
        KEYS.put(KeyEvent.KEYCODE_DPAD_CENTER, 13);
        KEYS.put(KeyEvent.KEYCODE_ENTER, 13);
        KEYS.put(KeyEvent.KEYCODE_NUMPAD_ENTER, 13);
        KEYS.put(KeyEvent.KEYCODE_BUTTON_A, 13);
        KEYS.put(KeyEvent.KEYCODE_BACK, 10009);
        KEYS.put(KeyEvent.KEYCODE_BUTTON_B, 10009);
        KEYS.put(KeyEvent.KEYCODE_ESCAPE, 10009);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 10252);
        KEYS.put(KeyEvent.KEYCODE_HEADSETHOOK, 10252);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_PLAY, 415);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_PAUSE, 19);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_STOP, 413);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, 417);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_REWIND, 412);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_NEXT, 10233);
        KEYS.put(KeyEvent.KEYCODE_MEDIA_PREVIOUS, 10232);
        KEYS.put(KeyEvent.KEYCODE_CHANNEL_UP, 427);
        KEYS.put(KeyEvent.KEYCODE_CHANNEL_DOWN, 428);
        KEYS.put(KeyEvent.KEYCODE_PAGE_UP, 427);
        KEYS.put(KeyEvent.KEYCODE_PAGE_DOWN, 428);
        KEYS.put(KeyEvent.KEYCODE_LAST_CHANNEL, 10190);
        KEYS.put(KeyEvent.KEYCODE_INFO, 457);
        KEYS.put(KeyEvent.KEYCODE_GUIDE, 458);
        KEYS.put(KeyEvent.KEYCODE_TV_INPUT, 10073);
        KEYS.put(KeyEvent.KEYCODE_PROG_RED, 403);
        KEYS.put(KeyEvent.KEYCODE_PROG_GREEN, 404);
        KEYS.put(KeyEvent.KEYCODE_PROG_YELLOW, 405);
        KEYS.put(KeyEvent.KEYCODE_PROG_BLUE, 406);
        for (int i = 0; i <= 9; i++) KEYS.put(KeyEvent.KEYCODE_0 + i, 48 + i);
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        VodTrace.init(this);
        VodTrace.log("LIFECYCLE", "onCreate mobile=" + isMobileMode() + " sdk=" + Build.VERSION.SDK_INT);
        Crash.install(this);              // an error no code catches: written down for the next start (js/crash.js)
        Crash.traceExits(this);           // why the last run ended, in the diagnostic log
        restoreDownloadedApk();
        if (state != null) pendingApkUrl = state.getString("pendingApkUrl");
        displayMode = getSharedPreferences("aura_ui", Context.MODE_PRIVATE).getString("display_mode", "auto");
        leftEdgeAt = getSharedPreferences("aura_ui", Context.MODE_PRIVATE).getFloat("left_edge_at", leftEdgeAt);
        if (!isMobileMode()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        }
        takeRequest(getIntent());
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        // Aura TV: stage fills the entire display edge-to-edge (including across phone front camera cutouts)
        // so video plays full-screen; the 1920x1080 WebView UI fits cleanly centered inside stage.
        final FrameLayout stage = new FrameLayout(this);
        root.addView(stage, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));

        this.stage = stage;
        player = new Player(this, stage, this::updateAutoPip);
        videoDimmer = new View(this);
        videoDimmer.setBackgroundColor(Color.BLACK);
        videoDimmer.setClickable(false);
        videoDimmer.setFocusable(false);
        videoDimmer.setAlpha(0f);
        videoDimmer.setVisibility(View.GONE);
        stage.addView(videoDimmer, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        web = makePage();
        stage.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        stage.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> fitWebView());
        setContentView(root);
        applyFullscreen();

        player.attach(web);

        helper = new Helper(this);
        helper.start();
        Crash.use(helper);

        web.loadUrl(PAGE);
        web.requestFocus();
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                        () -> { if (web != null) { sendKey("keydown", 10009, false); sendKey("keyup", 10009, false); } });
            } catch (Throwable ignored) {}
        }
    }

    private boolean isTvDevice() {
        try {
            UiModeManager umm = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
            if (umm != null && umm.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        } catch (Throwable ignored) {}
        try {
            PackageManager pm = getPackageManager();
            if (pm != null && (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                    || pm.hasSystemFeature(PackageManager.FEATURE_TELEVISION))) return true;
        } catch (Throwable ignored) {}
        return false;
    }

    private boolean isMobileMode() {
        if ("mobile".equals(displayMode)) return true;
        if ("tv".equals(displayMode)) return false;
        return !isTvDevice();
    }

    private int logicalWidthDp(int sw) {
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        return Math.max(1, Math.round(sw / density));
    }

    private void notifyViewport(int sw, int sh) {
        if (web == null || sw <= 0 || sh <= 0) return;
        final boolean mob = isMobileMode();
        final int lw = logicalWidthDp(sw);
        final String js = "window.__aplViewport&&__aplViewport(" + sw + "," + sh + "," + mob + ",null," + lw + ")";
        web.evaluateJavascript(js, null);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyFullscreen();
        if (stage != null) stage.post(this::fitWebView);
    }

    /* The side menu's swipe (js/touch.js): a band at the left edge where Android leaves the touch to the page and draws
       no Back arrow. Android allows 200 dp of an edge, so the band sits where the menu was last swiped open; elsewhere
       the page turns Android's Back into the menu. Upright phones only, and not over full-screen video. */
    private void fitLeftEdge() {
        if (stage == null || Build.VERSION.SDK_INT < 29) return;
        int w = stage.getWidth(), h = stage.getHeight();
        if (!isMobileMode() || videoFullscreen || w <= 0 || h <= w) {
            stage.setSystemGestureExclusionRects(java.util.Collections.emptyList());
            return;
        }
        float dp = getResources().getDisplayMetrics().density;
        int band = Math.min(h, (int) (200 * dp));
        int top = Math.max(0, Math.min(h - band, Math.round(leftEdgeAt * h) - band / 2));
        stage.setSystemGestureExclusionRects(java.util.Collections.singletonList(
                new android.graphics.Rect(0, top, (int) (64 * dp), top + band)));
    }

    private void fitWebView() {
        if (stage == null || web == null) return;
        fitLeftEdge();
        int sw = stage.getWidth(), sh = stage.getHeight();
        if (sw <= 0 || sh <= 0) return;
        if (isMobileMode()) {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
            if (lp == null || lp.width != FrameLayout.LayoutParams.MATCH_PARENT || lp.height != FrameLayout.LayoutParams.MATCH_PARENT) {
                web.setLayoutParams(new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));
            }
            notifyViewport(sw, sh);
            return;
        }
        int tw = sw, th = sh;
        if (sw * 9 > sh * 16 + 16) {
            tw = Math.round(sh * 16f / 9f);
        } else if (sh * 16 > sw * 9 + 16) {
            th = Math.round(sw * 9f / 16f);
        }
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
        if (lp == null || lp.width != tw || lp.height != th || lp.gravity != Gravity.CENTER) {
            web.setLayoutParams(new FrameLayout.LayoutParams(tw, th, Gravity.CENTER));
        }
        notifyViewport(1920, 1080);
    }

    private float effectiveWindowBrightness() {
        return (!inPip && resumed && windowBrightness >= 0f && windowBrightness <= 1f)
            ? windowBrightness
            : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
    }

    private float desiredHdrHeadroom(float brightness, boolean nativeHdr) {
        if (!nativeHdr || brightness < 0f || brightness >= 0.99f) return 0f;
        if (brightness <= 0.5f) return 1f;
        float maxRatio = 4f;
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                android.view.Display d = getWindowManager() != null ? getWindowManager().getDefaultDisplay() : null;
                if (d != null && d.isHdrSdrRatioAvailable()) {
                    maxRatio = Math.max(1f, d.getHighestHdrSdrRatio());
                }
            } catch (Throwable ignored) {}
        }
        float t = (brightness - 0.5f) / 0.49f;
        return 1f + (maxRatio - 1f) * t * t;
    }

    private float hdrDimAlpha(float brightness, boolean nativeHdr) {
        if (!nativeHdr || brightness < 0f || brightness >= 0.99f) return 0f;
        return Math.max(0f, Math.min(0.85f, (float) Math.pow(1f - brightness, 1.15) * 0.84f));
    }

    private void applyVideoDimmer(float brightness, boolean nativeHdr) {
        if (videoDimmer == null) return;
        float dim = hdrDimAlpha(brightness, nativeHdr);
        if (dim > 0.005f) {
            if (videoDimmer.getVisibility() != View.VISIBLE) videoDimmer.setVisibility(View.VISIBLE);
            if (videoDimmer.getAlpha() != dim) videoDimmer.setAlpha(dim);
        } else {
            if (videoDimmer.getAlpha() != 0f) videoDimmer.setAlpha(0f);
            if (videoDimmer.getVisibility() != View.GONE) videoDimmer.setVisibility(View.GONE);
        }
    }

    private void applyWindowBrightness() {
        try {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            float want = effectiveWindowBrightness();
            boolean nativeHdr = want >= 0f && player != null && player.isNativeHdr();
            boolean changed = lp.screenBrightness != want;
            if (changed) lp.screenBrightness = want;
            if (Build.VERSION.SDK_INT >= 35) {
                float headroom = desiredHdrHeadroom(want, nativeHdr);
                if (lp.getDesiredHdrHeadroom() != headroom) {
                    lp.setDesiredHdrHeadroom(headroom);
                    changed = true;
                }
            }
            if (changed) getWindow().setAttributes(lp);
            applyVideoDimmer(want, nativeHdr);
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private void applyFullscreen() {
        try {
            boolean wantFs = !isMobileMode() || videoFullscreen;
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = effectiveWindowBrightness();
            boolean nativeHdr = lp.screenBrightness >= 0f && player != null && player.isNativeHdr();
            if (Build.VERSION.SDK_INT >= 35) {
                lp.setDesiredHdrHeadroom(desiredHdrHeadroom(lp.screenBrightness, nativeHdr));
            }
            applyVideoDimmer(lp.screenBrightness, nativeHdr);
            if (wantFs) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (Build.VERSION.SDK_INT >= 30) {
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
                    getWindow().setAttributes(lp);
                    getWindow().setDecorFitsSystemWindows(false);
                    WindowInsetsController ic = getWindow().getInsetsController();
                    if (ic != null) {
                        ic.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                        ic.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    }
                } else {
                    if (Build.VERSION.SDK_INT >= 28) {
                        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    }
                    getWindow().setAttributes(lp);
                    getWindow().getDecorView().setSystemUiVisibility(
                            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
                }
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                getWindow().setStatusBarColor(Color.parseColor("#06070b"));
                getWindow().setNavigationBarColor(Color.parseColor("#0e1018"));
                if (Build.VERSION.SDK_INT >= 30) {
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                    getWindow().setAttributes(lp);
                    getWindow().setDecorFitsSystemWindows(true);
                    WindowInsetsController ic = getWindow().getInsetsController();
                    if (ic != null) {
                        ic.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                        ic.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                    }
                } else {
                    if (Build.VERSION.SDK_INT >= 28) {
                        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                    }
                    getWindow().setAttributes(lp);
                    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyFullscreen();
            launchInstallerIfReady();
        }
    }

    private static final String PAGE = "file:///android_asset/app/index.html";
    private FrameLayout stage;
    private View videoDimmer;
    private volatile float windowBrightness = -1f;
    private volatile boolean videoFullscreen = false;
    private volatile boolean lastWifi = true;
    /* The page: the WebView and its settings (made again when Android stopped the old one, pageGone) */
    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private WebView makePage() {
        /* The page takes a keyboard only while an older page types into it (editing, without typeText). Otherwise a
           keyboard stayed linked to the page (a WebView always says it takes text) and, with no field there, kept
           sending Left to put its cursor back, without end, a stream the page took for the remote (#40, seen with
           Gboard on the Android TV emulator: 23 Lefts a second) */
        WebView web = new WebView(this) {
            @Override public android.view.inputmethod.InputConnection onCreateInputConnection(android.view.inputmethod.EditorInfo o) {
                return editing ? super.onCreateInputConnection(o) : null;
            }
            @Override public boolean onCheckIsTextEditor() { return editing && super.onCheckIsTextEditor(); }
        };
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setLayerType(View.LAYER_TYPE_NONE, null);
        web.setOnTouchListener((v, ev) -> {
            if (typing && ev != null && ev.getAction() == android.view.MotionEvent.ACTION_DOWN) {
                endTyping(true, true);
            }
            return false;
        });
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        // The page comes from the app (file://) and talks to IPTV providers that send no CORS headers,
        // as Samsung and LG apps may.
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);          // the page is 1920 x 1080 (its viewport): scaled to the screen
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " APLTV-Android");
        s.setTextZoom(100);
        web.setInitialScale(0);
        web.setWebViewClient(new WebViewClient() {
            /* The page runs in a process of its own, which Android stops when memory is short (a Fire TV Stick), or
               which can crash. Without this, Android then closed the whole app: the page is made again instead. */
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail d) {
                pageGone(view, d != null && d.didCrash());
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (stage != null) stage.post(MainActivity.this::fitWebView);
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        if (BuildConfigDebug.on(this)) WebView.setWebContentsDebuggingEnabled(true);
        web.addJavascriptInterface(new Bridge(), "APLAndroid");
        return web;
    }

    /* ---------- the page stopped by Android ----------
       The old WebView can't be used again: it goes, the video stops (the new page starts from Home), and a new one
       opens; at once when the app is on screen, otherwise when it comes back. A fourth time with less than two minutes
       between each: closed, as before, rather than starting again without end. */
    private boolean visible = false, pageWanted = false;
    private int pageRestarts = 0;
    private long pageRestartAt = 0;
    private void pageGone(WebView dead, boolean crashed) {
        String why = crashed ? "crashed" : "was stopped by Android (memory)";
        android.util.Log.w("APLTV", "the page " + why);
        VodTrace.log("EXIT", "the page " + why + " visible=" + visible);
        if (stage != null) stage.removeView(dead);
        if (dead != web) { dead.destroy(); return; }
        web = null;
        editing = false;
        endTyping(false, false);
        if (player != null) { player.page(null); player.close(); }
        dead.destroy();
        if (helper != null) helper.pageGone(why);
        if (visible) Crash.pageStopped(crashed);           // the new page offers to send a report (js/crash.js)
        long now = android.os.SystemClock.elapsedRealtime();
        pageRestarts = now - pageRestartAt < 120000 ? pageRestarts + 1 : 1;
        pageRestartAt = now;
        if (pageRestarts > 3) { android.util.Log.w("APLTV", "the page keeps stopping: APL TV closes"); finishAndRemoveTask(); return; }
        if (visible) newPage(); else pageWanted = true;
    }
    private void newPage() {
        pageWanted = false;
        if (isFinishing() || isDestroyed()) return;
        web = makePage();
        int idx = field != null ? stage.indexOfChild(field) : stage.getChildCount();
        stage.addView(web, idx >= 0 ? idx : stage.getChildCount(), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));   // over the video
        fitWebView();
        player.page(web);
        web.loadUrl(PAGE);
        web.requestFocus();
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                        () -> { if (web != null) { sendKey("keydown", 10009, false); sendKey("keyup", 10009, false); } });
            } catch (Throwable ignored) {}
        }
    }

    /* ---------- what APL TV is opened for ----------
       Samsung's app control data and LG's launch parameters are Intent extras here: APL Launcher's Top Shelf
       opens APL TV with resume=<title> or channel=<channel> (js/app.js readRequest). Opened again while
       running: the page hears "appcontrol", as on Samsung. */
    private static final String[] REQUEST_KEYS = { "resume", "title", "channel", "tab", "search", "play" };
    private boolean takeRequest(Intent i) {
        if (i == null || i.getExtras() == null) return false;
        JSONObject o = new JSONObject();
        try {
            for (String k : REQUEST_KEYS) {
                String v = i.getStringExtra(k);
                if (v != null && v.length() > 0 && v.length() <= 120) o.put(k, v);
            }
        } catch (Exception e) { return false; }
        if (o.length() == 0) return false;
        request = o.toString();
        return true;
    }
    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        if (takeRequest(i) && web != null)
            web.evaluateJavascript("(function(){var e=document.createEvent('Event');e.initEvent('appcontrol',false,false);window.dispatchEvent(e);})()", null);
    }

    /* ---------- the remote ---------- */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = KEYS.get(e.getKeyCode(), 0);
        if (web == null) return super.dispatchKeyEvent(e);
        /* A key the screen's keyboard sends itself (an arrow to move its cursor, Enter, Delete) is never the remote:
           it goes to the field being typed in, or nowhere. Taken for the remote, a keyboard's own arrow ended the
           typing (#17), and a keyboard left linked to the page sent Left without end (#40). */
        if ((e.getFlags() & KeyEvent.FLAG_SOFT_KEYBOARD) != 0 && code != 10009) return typing || editing ? super.dispatchKeyEvent(e) : true;
        // Back's own key up after it ended the typing: the page never saw its key down
        if (swallowBackUp && e.getKeyCode() == KeyEvent.KEYCODE_BACK) { if (e.getAction() == KeyEvent.ACTION_UP) swallowBackUp = false; return true; }
        // Typing in Android's own field (#40): an open keyboard takes the keys before the app does. Back or an arrow
        // that reaches the app means no keyboard is on screen any more: the typing ends there, the text kept.
        if (typing) {
            int k = e.getKeyCode();
            boolean arrow = k == KeyEvent.KEYCODE_DPAD_UP || k == KeyEvent.KEYCODE_DPAD_DOWN || k == KeyEvent.KEYCODE_DPAD_LEFT || k == KeyEvent.KEYCODE_DPAD_RIGHT;
            if (code == 10009 || arrow) {
                if (e.getAction() == KeyEvent.ACTION_DOWN) { if (code == 10009) swallowBackUp = true; endTyping(true, true); }
                return true;
            }
            return super.dispatchKeyEvent(e);
        }
        if (code == 0) return super.dispatchKeyEvent(e);
        // Typing (an older page, without typeText): the keyboard and the page's text field have the keys
        if (editing && code != 10009) {
            /* An open keyboard takes the arrows before the app does (Android hands keys to the keyboard first). An
               arrow that reaches the app means no keyboard is on screen any more (Back closed it, or it never opened,
               as on some Fire TV): the typing ends there, like Done, instead of the remote doing nothing (#17) */
            int k = e.getKeyCode();
            if (e.getAction() == KeyEvent.ACTION_DOWN && (k == KeyEvent.KEYCODE_DPAD_UP || k == KeyEvent.KEYCODE_DPAD_DOWN || k == KeyEvent.KEYCODE_DPAD_LEFT || k == KeyEvent.KEYCODE_DPAD_RIGHT)) {
                editing = false; sendKey("keydown", 10009, false); sendKey("keyup", 10009, false);
                return true;
            }
            return super.dispatchKeyEvent(e);
        }
        if (e.getAction() == KeyEvent.ACTION_DOWN) sendKey("keydown", code, e.getRepeatCount() > 0);
        else if (e.getAction() == KeyEvent.ACTION_UP) sendKey("keyup", code, false);
        return true;
    }
    private void sendKey(String type, int code, boolean repeat) {
        web.evaluateJavascript("window.__aplKey&&__aplKey('" + type + "'," + code + "," + repeat + ")", null);
    }

    /* ---------- typing (#17, #40) ----------
       The screen's keyboard types into a field of Android's own, not into the page. A keyboard asks the field it
       types in about its text at every letter and waits for the answer; in the page, that answer waited for
       the page, which can be busy for seconds (a list of 174,000 titles, the guides loading), and Fire TV's
       keyboard froze until a force quit. Here the field answers at once, and what is typed reaches the page
       a letter at a time, without anyone waiting for it. The field itself is invisible: the page shows the text. */
    private android.widget.EditText field;
    private volatile boolean typing = false;
    private boolean swallowBackUp = false, quiet = false;
    private void startTyping(String value, String kind) {
        if (field == null) {
            field = new android.widget.EditText(this);
            field.setSingleLine(true);
            field.setAlpha(0f);
            field.setBackground(null);
            field.setFocusableInTouchMode(true);
            field.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void afterTextChanged(android.text.Editable s) {
                    if (!typing || quiet || web == null) return;
                    web.evaluateJavascript("window.__aplTyped&&__aplTyped(" + JSONObject.quote(s.toString()) + ")", null);
                }
            });
            // Done, Search, Go, Enter: the typing ends with the text
            field.setOnEditorActionListener((v, id, ev) -> {
                if (ev != null && ev.getAction() != KeyEvent.ACTION_DOWN) return true;
                if (typing) endTyping(true, true);
                return true;
            });
            stage.addView(field, new FrameLayout.LayoutParams(1, 1, Gravity.TOP | Gravity.START));
        }
        field.setVisibility(View.VISIBLE);
        int type = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        if ("secret".equals(kind)) type = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD;
        else if ("url".equals(kind)) type = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI;
        field.setInputType(type);
        field.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        quiet = true;
        field.setText(value == null ? "" : value);
        field.setSelection(field.getText().length());
        quiet = false;
        typing = true;
        field.setFocusable(true);
        field.setFocusableInTouchMode(true);
        field.requestFocus();
        InputMethodManager im = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (im != null) {
            im.restartInput(field);
            im.showSoftInput(field, InputMethodManager.SHOW_IMPLICIT);
            // a keyboard asked before the field had the window's focus doesn't open: asked again once it has
            field.postDelayed(() -> { if (typing && field.hasFocus()) im.showSoftInput(field, InputMethodManager.SHOW_IMPLICIT); }, 250);
        }
    }
    // tell: the page hears that the typing ended (it ended here: Done, Back, an arrow), with the text
    private void endTyping(boolean keep, boolean tell) {
        if (!typing) return;
        typing = false;
        String text = field == null ? "" : field.getText().toString();
        InputMethodManager im = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (im != null && field != null) im.hideSoftInputFromWindow(field.getWindowToken(), 0);
        if (field != null) { field.clearFocus(); field.setFocusable(false); field.setVisibility(View.GONE); }   // nothing gives it the focus back or steals touches
        if (web != null) {
            web.requestFocus();
            /* The keyboard follows the focus to the page (a WebView always says it takes text): closed there too, and
               once more after the switch, which Android finishes a moment later */
            if (im != null) {
                final WebView w = web;
                im.hideSoftInputFromWindow(w.getWindowToken(), 0);
                w.postDelayed(() -> { if (!typing && !editing) im.hideSoftInputFromWindow(w.getWindowToken(), 0); }, 200);
            }
            if (tell) web.evaluateJavascript("window.__aplTypeEnd&&__aplTypeEnd(" + keep + "," + JSONObject.quote(text) + ")", null);
        }
    }

    /* ---------- the page's link to Android ---------- */
    public class Bridge {
        @JavascriptInterface public String platform() { return "android"; }
        /* "Sony BRAVIA XR A80L": for js/saver.js, which recognises OLED TV sets by their name */
        @JavascriptInterface public String model() { return android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL; }
        /* Whether 4K versions of a channel go first (js/player.js) */
        @JavascriptInterface public boolean canUhd() { return Player.canUhd(MainActivity.this); }
        /* The version of the package itself (.apk): the app's pages update themselves, the package doesn't */
        @JavascriptInterface public String version() { try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; } }
        @JavascriptInterface public void exit() { runOnUiThread(() -> { player.close(); finishAndRemoveTask(); }); }
        /* Phones only (js/stremio.js syncCatalog): keep a big Home check running when you leave the app. on: start (only
           works while the app is on screen) or update the notification; off: stop. TVs: nothing. */
        @JavascriptInterface public void catalogScan(boolean on, int left, String title, String text) {
            if (isTvDevice()) return;
            Context app = getApplicationContext();
            if (!on) { CatalogService.stop(app); return; }
            if (CatalogService.running) { CatalogService.update(app, left, title, text); return; }
            if (!visible) return;
            CatalogService.start(app, left, title, text);
            // Android 13+: ask once to show the notification (the scan runs either way)
            if (Build.VERSION.SDK_INT >= 33) {
                android.content.SharedPreferences sp = getSharedPreferences("aura_ui", Context.MODE_PRIVATE);
                if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
                        && !sp.getBoolean("asked_notify", false)) {
                    sp.edit().putBoolean("asked_notify", true).apply();
                    runOnUiThread(() -> requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 4711));
                }
            }
        }
        @JavascriptInterface public boolean isCatalogScanRunning() { return CatalogService.running; }
        @JavascriptInterface public void background() { runOnUiThread(() -> moveTaskToBack(true)); }
        @JavascriptInterface public void startHelper() { helper.start(); }
        /* Sports (js/sports.js): a match's video summary, opened in the YouTube app (or SmartTube, whichever the
           screen chooses). Aura TV also opens its own release page (Settings › Updates, js/updater.js) and the sign-up
           pages of its first-time setup (js/firstrun.js) in the browser: these addresses only. Before 1.5.0.20 only
           YouTube's were allowed, so the phone's "Open the Download Page" did nothing (1.5.0.18 audit U1). false: not
           opened (not allowed, or nothing to open it with), the page shows the link instead. */
        private final String[] LINKS = {
            "https://www.youtube.com/watch?v=",
            "https://github.com/sunil2linus/APL-TV/releases/",
            "https://real-debrid.com", "https://torbox.app", "https://www.themoviedb.org/signup"
        };
        private boolean linkAllowed(String url) {
            if (url == null || url.indexOf('\\') >= 0 || url.indexOf('@') >= 0) return false;
            for (String p : LINKS) {
                if (!url.startsWith(p)) continue;
                if (p.endsWith("/") || p.endsWith("=")) return true;
                // a site's own root: nothing after it but a path (not "https://torbox.app.example.com")
                String rest = url.substring(p.length());
                if (rest.isEmpty() || rest.startsWith("/")) return true;
            }
            return false;
        }
        @JavascriptInterface public boolean openLink(String url) {
            if (!linkAllowed(url)) return false;
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
        // What APL TV was opened for, once ("" when nothing)
        @JavascriptInterface public String request() { String r = request; request = ""; return r; }
        // APL Launcher's Top Shelf (ShelfProvider.java)
        @JavascriptInterface public void shelf(String json) { ShelfProvider.write(MainActivity.this, json); }
        @JavascriptInterface public void editing(boolean on) {
            editing = on;
            runOnUiThread(() -> {
                InputMethodManager im = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                WebView w = web;
                if (im == null || w == null) return;
                // the page takes a keyboard only while editing (makePage): its link is made again each way
                if (on) { w.requestFocus(); im.restartInput(w); im.showSoftInput(w, InputMethodManager.SHOW_IMPLICIT); }
                else { im.hideSoftInputFromWindow(w.getWindowToken(), 0); im.restartInput(w); }
            });
        }
        /* Typing in Android's own field (#40): kind "text", "secret" or "url"; typeEnd when the page ended it (Back) */
        @JavascriptInterface public void typeText(String value, String kind) { runOnUiThread(() -> startTyping(value, kind)); }
        @JavascriptInterface public void typeEnd() { runOnUiThread(() -> endTyping(false, false)); }
        // Live TV and both VOD modes use the same Media3 bridge.
        @JavascriptInterface public int toneSession() { return player == null ? 0 : player.toneSession(); }
        @JavascriptInterface public boolean adjustTone(int session, String values) {
            return player != null && player.adjustTone(session, values);
        }
        @JavascriptInterface public boolean supportsExoSdr() { return android.os.Build.VERSION.SDK_INT >= 29; }
        @JavascriptInterface public boolean supportsPiP() {
            return canUsePip();
        }
        @JavascriptInterface public boolean isInPiP() { return inPip; }
        @JavascriptInterface public void setAutoPiPEnabled(boolean enabled) {
            runOnUiThread(() -> {
                if (autoPipEnabled == enabled) return;
                autoPipEnabled = enabled;
                updateAutoPip();
            });
        }
        @JavascriptInterface public boolean supportsNativeMultiview() {
            if (android.os.Build.VERSION.SDK_INT < 26) return false;
            android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            return am == null || !am.isLowRamDevice();
        }
        @JavascriptInterface public boolean mvPlay(int slot, String url, int x, int y, int w, int h) {
            if (slot < 1 || slot > 3 || url == null || url.isEmpty() || !supportsNativeMultiview()) return false;
            runOnUiThread(() -> mvPlayNow(slot, url, x, y, w, h));
            return true;
        }
        @JavascriptInterface public void mvStop(int slot) {
            if (slot < 1 || slot > 3) return;
            runOnUiThread(() -> mvStopNow(slot));
        }
        @JavascriptInterface public void mvStopAll() {
            runOnUiThread(MainActivity.this::mvStopAllNow);
        }
        @JavascriptInterface public void open(String url) {
            pendingTone = ToneSettings.DEFAULT;
            pendingSdr = pendingUhd = pendingWide = pendingWcgWin = false;
            pendingGamut = SdrWindow.GAMUT_BT709;
            pendingUrl = url;
            pendingProps.clear();
        }
        @JavascriptInterface public void prepare() {
            String url = pendingUrl;
            pendingUrl = null;
            if (url == null) return;
            player.open(url, pendingSdr, pendingUhd, pendingGamut, pendingWcgWin, pendingTone);
            for (String[] kv : pendingProps) player.property(kv[0], kv[1]);
            pendingProps.clear();
            player.prepare();
        }
        @JavascriptInterface public void play() { if (player != null) player.play(); }
        @JavascriptInterface public void pause() { if (player != null) player.pause(); }
        @JavascriptInterface public void stop() { if (player != null) player.stop(); }
        @JavascriptInterface public void close() {
            pendingTone = ToneSettings.DEFAULT;
            pendingSdr = pendingUhd = pendingWide = pendingWcgWin = false;
            pendingGamut = SdrWindow.GAMUT_BT709;
            pendingUrl = null;
            pendingProps.clear();
            if (player != null) player.close();
        }
        @JavascriptInterface public void seek(double ms, int id) { if (player != null) player.seek((long) ms, id); }
        @JavascriptInterface public double duration() { return player != null ? player.duration() : 0; }
        @JavascriptInterface public double position() { return player != null ? player.position() : 0; }
        @JavascriptInterface public void rect(double x, double y, double w, double h) { if (player != null) player.rect(x, y, w, h); }
        @JavascriptInterface public void method(String m) { if (player != null) player.method(m); }
        @JavascriptInterface public String tracks() { return player != null ? player.tracksJson() : "[]"; }
        @JavascriptInterface public String current() { return player != null ? player.currentJson() : "[]"; }
        @JavascriptInterface public void select(String type, int index) { if (player != null) player.select(type, index); }
        @JavascriptInterface public void subtitles(boolean on) { if (player != null) player.subtitles(on); }
        @JavascriptInterface public void property(String key, String value) {
            if ("AURA_EXO_SDR".equals(key)) {
                pendingSdr = pendingUrl != null && supportsExoSdr() && "1".equals(value);
                if (!pendingSdr) {
                    pendingUhd = pendingWide = pendingWcgWin = false;
                    pendingGamut = SdrWindow.GAMUT_BT709;
                }
                return;
            }
            if ("AURA_SDR_4K".equals(key)) {
                pendingUhd = pendingSdr && "1".equals(value);
                return;
            }
            if ("AURA_SDR_TONE".equals(key)) {
                pendingTone = pendingSdr ? ToneSettings.parse(value) : ToneSettings.DEFAULT;
                return;
            }
            if ("AURA_SDR_GAMUT".equals(key)) {
                pendingGamut = pendingSdr ? SdrWindow.parseGamut(value) : SdrWindow.GAMUT_BT709;
                pendingWide = pendingSdr && pendingGamut != SdrWindow.GAMUT_BT709;
                return;
            }
            if ("AURA_SDR_WIDE".equals(key)) {
                boolean w = pendingSdr && "1".equals(value);
                pendingWide = w;
                if (!w) pendingGamut = SdrWindow.GAMUT_BT709;
                else if (pendingGamut == SdrWindow.GAMUT_BT709) pendingGamut = SdrWindow.GAMUT_BT2020;
                return;
            }
            if ("AURA_SDR_WCG_WIN".equals(key)) {
                pendingWcgWin = pendingSdr && "1".equals(value);
                return;
            }
            if ("AURA_LIVE".equals(key)) {
                return;
            }
            if ("AURA_AFR".equals(key)) {
                if (player != null) player.setAfrMode(value);
                return;
            }
            if ("AURA_DV_P7".equals(key)) {
                if (player != null) player.setDvP7Mode(value);
                return;
            }
            if (pendingUrl != null) pendingProps.add(new String[]{key, value});
            else if (player != null) player.property(key, value);
        }
        /* 1.0.11: Stream Info and the Quality button */
        @JavascriptInterface public String stats() { return player != null ? player.stats() : "{}"; }
        @JavascriptInterface public String audioVad() { return player != null ? player.audioVadJson() : "{}"; }
        @JavascriptInterface public String videoTracks() { return player != null ? player.videoJson() : "{}"; }
        @JavascriptInterface public void selectVideo(int index) { if (player != null) player.selectVideo(index); }
        /* AV Sync, in milliseconds: + the sound later, - earlier (Settings > Playback) */
        @JavascriptInterface public void audioDelay(int ms) {
            Player.audioOffsetUs = Math.max(-2000, Math.min(2000, ms)) * 1000L;
        }
        @JavascriptInterface public void suspend() { runOnUiThread(() -> { if (player != null) player.suspend(); }); }
        /* js/crash.js: what Android knows about the last stop without warning, then "answered" */
        /* js/core.js TV.SMALL: { total, free (MB), small, heap } */
        @JavascriptInterface public String memory() { return Crash.memoryJson(MainActivity.this); }
        /* Light Mode as the page decided it (Automatic, On or Off in Settings) */
        @JavascriptInterface public void light(boolean on) { Crash.forced = on; }
        @JavascriptInterface public String crashReport() { return Crash.report(MainActivity.this); }
        @JavascriptInterface public void crashDone() { Crash.done(MainActivity.this); }
        /* Development builds only: an error on purpose, to try the "Oops" box ("java": in a thread, "page": the page's process) */
        @JavascriptInterface public void crashTest(String kind) {
            if (!BuildConfigDebug.on(MainActivity.this)) return;
            if ("page".equals(kind)) runOnUiThread(() -> { WebView w = web; if (w != null) w.loadUrl("chrome://crash"); });
            else new Thread(() -> { throw new IllegalStateException("APL TV crash test (development build)"); }, "crash-test").start();
        }
        @JavascriptInterface public void restore() { runOnUiThread(() -> { if (visible && player != null) player.restore(); }); }
        /* fork: hand off a video ExoPlayer cannot decode to an external Android player (VLC, Nova, MX, Just Player, Kodi…) with optional OpenSubtitles URL */
        @JavascriptInterface public boolean openExternal(String url, String title) { return openExternal(url, title, ""); }
        @JavascriptInterface public boolean openExternal(String url, String title, String subUrl) {
            if (url == null || url.isEmpty()) return false;
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(android.net.Uri.parse(url), "video/*");
                    if (title != null && !title.isEmpty()) {
                        i.putExtra("title", title);
                        i.putExtra(Intent.EXTRA_TITLE, title);
                    }
                    if (subUrl != null && !subUrl.isEmpty()) {
                        android.net.Uri su = android.net.Uri.parse(subUrl);
                        i.putExtra("subtitles_location", su);                         // VLC
                        i.putExtra("subs", new android.net.Uri[] { su });             // MX / Nova / Just Player
                        i.putExtra("subs.enable", new android.net.Uri[] { su });
                    }
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(Intent.createChooser(i, title != null && !title.isEmpty() ? title : "Open with"));
                } catch (Throwable t) {
                    android.util.Log.e("APLTV", "openExternal failed", t);
                }
            });
            return true;
        }
        private void auraCb(int reqId, String payload) {
            final String js = "window.__auraCb&&__auraCb(" + reqId + "," + org.json.JSONObject.quote(payload != null ? payload : "") + ")";
            runOnUiThread(() -> { WebView w = web; if (w != null) w.evaluateJavascript(js, null); });
        }
        /* Aura TV: direct on-device Real-Debrid / TorBox & torrent scrapers */
        @JavascriptInterface public boolean isTv() { return isTvDevice(); }
        @JavascriptInterface public boolean isMobile() { return isMobileMode(); }
        @JavascriptInterface public String viewportInfo() {
            int sw = stage != null ? stage.getWidth() : getResources().getDisplayMetrics().widthPixels;
            int sh = stage != null ? stage.getHeight() : getResources().getDisplayMetrics().heightPixels;
            int lw = logicalWidthDp(sw);
            return "{\"w\":" + sw + ",\"h\":" + sh + ",\"logicalWidth\":" + lw + ",\"mobile\":" + isMobileMode() + ",\"tv\":" + isTvDevice() + "}";
        }
        @JavascriptInterface public void setDisplayMode(String mode) {
            String norm = "tv".equals(mode) || "mobile".equals(mode) ? mode : "auto";
            displayMode = norm;
            getSharedPreferences("aura_ui", Context.MODE_PRIVATE).edit().putString("display_mode", norm).apply();
            runOnUiThread(() -> {
                if (!isMobileMode()) {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
                } else {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
                applyFullscreen();
                fitWebView();
            });
        }
        @JavascriptInterface public void setFullscreen(boolean on) {
            videoFullscreen = on;
            runOnUiThread(() -> {
                applyFullscreen();
                if (stage != null) stage.post(MainActivity.this::fitWebView);
            });
        }
        @JavascriptInterface public void leftEdge(double at) {
            if (!(at >= 0 && at <= 1)) return;
            runOnUiThread(() -> {
                leftEdgeAt = (float) at;
                getSharedPreferences("aura_ui", Context.MODE_PRIVATE).edit().putFloat("left_edge_at", leftEdgeAt).apply();
                fitLeftEdge();
            });
        }
        @JavascriptInterface public void setOrientation(String mode) {
            if (!isMobileMode()) return;
            runOnUiThread(() -> {
                if ("landscape".equals(mode)) {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                } else {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
            });
        }
        @JavascriptInterface public boolean isWifi() {
            try {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm == null) return true;
                android.net.Network net = cm.getActiveNetwork();
                // null also when Android blocks this app's network in the background (Android 15+, a few seconds
                // after onStop without a foreground service): background VOD checks then wait, as they must
                if (net == null) return false;
                android.net.NetworkCapabilities nc = cm.getNetworkCapabilities(net);
                if (nc == null) return true;
                boolean w = nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                    || nc.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)
                    || nc.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
                lastWifi = w;
                return w;
            } catch (Throwable ignored) { return lastWifi; }
        }
        @JavascriptInterface public float getBrightness() {
            try {
                float b = windowBrightness;
                if (b >= 0f && b <= 1f) return b;
                b = getWindow().getAttributes().screenBrightness;
                if (b >= 0f && b <= 1f) {
                    windowBrightness = b;
                    return b;
                }
                int sys = android.provider.Settings.System.getInt(getContentResolver(), android.provider.Settings.System.SCREEN_BRIGHTNESS, 128);
                float maxSys = 255f;
                try {
                    int resId = getResources().getIdentifier("config_screenBrightnessSettingMaximum", "integer", "android");
                    if (resId != 0) {
                        int m = getResources().getInteger(resId);
                        if (m > 0) maxSys = (float) m;
                    }
                } catch (Throwable ignored) {}
                if (sys > maxSys) {
                    if (sys <= 1023) maxSys = 1023f;
                    else if (sys <= 2047) maxSys = 2047f;
                    else maxSys = 4095f;
                }
                return Math.max(0.01f, Math.min(1f, sys / maxSys));
            } catch (Throwable ignored) { return 0.7f; }
        }
        @JavascriptInterface public void setBrightness(float level) {
            if (level < 0f) { resetBrightness(); return; }
            final float clamped = Math.max(0.01f, Math.min(1f, level));
            windowBrightness = clamped;
            runOnUiThread(MainActivity.this::applyWindowBrightness);
        }
        @JavascriptInterface public void resetBrightness() {
            windowBrightness = -1f;
            runOnUiThread(MainActivity.this::applyWindowBrightness);
        }
        @JavascriptInterface public float getVolume() {
            try {
                android.media.AudioManager am = (android.media.AudioManager) getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return 0.5f;
                int min = Build.VERSION.SDK_INT >= 28 ? am.getStreamMinVolume(android.media.AudioManager.STREAM_MUSIC) : 0;
                int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                int cur = am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC);
                int span = max - min;
                return span > 0 ? Math.max(0f, Math.min(1f, (float) (cur - min) / (float) span)) : 0.5f;
            } catch (Throwable ignored) { return 0.5f; }
        }
        @JavascriptInterface public void setVolume(float level) {
            final float clamped = Math.max(0f, Math.min(1f, level));
            try {
                android.media.AudioManager am = (android.media.AudioManager) getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return;
                int min = Build.VERSION.SDK_INT >= 28 ? am.getStreamMinVolume(android.media.AudioManager.STREAM_MUSIC) : 0;
                int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                int span = max - min;
                int idx = min + Math.round(clamped * span);
                am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, Math.max(min, Math.min(max, idx)), 0);
            } catch (Throwable ignored) {}
        }
        @JavascriptInterface public String debridStatus() { return Debrid.statusJson(MainActivity.this); }
        @JavascriptInterface public void setDebridKeys(String rdKey, String tbKey) { Debrid.setKeys(MainActivity.this, rdKey, tbKey); }
        @JavascriptInterface public void setScrapersEnabled(boolean on) { Debrid.setScrapersEnabled(MainActivity.this, on); }
        /* Torrentio-style indexes the on-device scraper asks (js/stremio.js NATIVE_INDEXES), JSON [{name,url}] */
        @JavascriptInterface public void setScraperIndexes(String json) { Scraper.setIndexes(MainActivity.this, json); }
        @JavascriptInterface public void testDebridAsync(int reqId, String service, String key) {
            new Thread(() -> {
                boolean ok = "rd".equalsIgnoreCase(service) ? Debrid.testRd(key) : "tb".equalsIgnoreCase(service) && Debrid.testTb(key);
                auraCb(reqId, "{\"ok\":" + ok + "}");
            }, "aura-debrid-test").start();
        }
        @JavascriptInterface public void scrapeAsync(int reqId, String type, String imdb, String title, int year, int season, int ep) {
            runScrape(reqId, type, imdb, title, year, season, ep, false, false);
        }
        @JavascriptInterface public void scrapeWithStatusAsync(int reqId, String type, String imdb, String title, int year, int season, int ep) {
            runScrape(reqId, type, imdb, title, year, season, ep, true, false);
        }
        /* background = true: the Home check; returns at the first confirmed cached 1080p+ hit (Scraper.scrape) */
        @JavascriptInterface public void scrapeWithStatusAsync(int reqId, String type, String imdb, String title, int year, int season, int ep, boolean background) {
            runScrape(reqId, type, imdb, title, year, season, ep, true, background);
        }
        private void runScrape(int reqId, String type, String imdb, String title, int year, int season, int ep, boolean includeStatus, boolean background) {
            new Thread(() -> {
                Scraper.ScrapeResult result = Scraper.scrape(MainActivity.this, type, imdb, title, year, season, ep, background);
                auraCb(reqId, includeStatus ? result.statusJson() : result.streams.toString());
            }, "aura-scrape").start();
        }
        @JavascriptInterface public void resolveDebridAsync(int reqId, String debridUri) {
            new Thread(() -> {
                try {
                    String url = Debrid.resolve(MainActivity.this, debridUri);
                    org.json.JSONObject o = new org.json.JSONObject();
                    o.put("url", url);
                    o.put("error", "");
                    auraCb(reqId, o.toString());
                } catch (Throwable t) {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject();
                        o.put("url", "");
                        o.put("error", t.getMessage() != null ? t.getMessage() : "Debrid resolution failed");
                        if (t instanceof ProviderTraffic.Blocked) o.put("retryAt", ((ProviderTraffic.Blocked)t).until);
                        auraCb(reqId, o.toString());
                    } catch (Throwable ignored) { auraCb(reqId, "{\"url\":\"\",\"error\":\"Debrid resolution failed\"}"); }
                }
            }, "aura-debrid-resolve").start();
        }
        @JavascriptInterface public void vodLog(String tag, String msg) {
            VodTrace.init(MainActivity.this);
            VodTrace.log(tag, msg);
        }
        @JavascriptInterface public String exportVodLog(boolean share) {
            return VodTrace.export(MainActivity.this, share);
        }
        @JavascriptInterface public String exportDiagLog(String metaJson) {
            try {
                boolean share = false;
                boolean viewOnly = false;
                if (metaJson != null && !metaJson.isEmpty()) {
                    try {
                        org.json.JSONObject meta = new org.json.JSONObject(metaJson);
                        share = meta.optBoolean("share", false);
                        viewOnly = meta.optBoolean("viewOnly", false);
                    } catch (Throwable ignored) {}
                }
                VodTrace.init(MainActivity.this);
                byte[] report = VodTrace.buildDiagReport(MainActivity.this, metaJson);
                String full = new String(report, java.nio.charset.StandardCharsets.UTF_8);
                int maxTail = 4500;
                String tail = full.length() > maxTail ? ("...(earlier lines omitted)...\n" + full.substring(full.length() - maxTail)) : full;
                if (viewOnly) {
                    org.json.JSONObject out = new org.json.JSONObject();
                    out.put("ok", true);
                    out.put("saved", false);
                    out.put("shared", false);
                    out.put("path", "");
                    out.put("filename", "");
                    out.put("bytes", report.length);
                    out.put("token", "");
                    out.put("urls", new org.json.JSONArray());
                    out.put("tail", tail);
                    return out.toString();
                }
                org.json.JSONObject saved = VodTrace.saveReportToDownloads(MainActivity.this, report, "AuraTV-diag");
                String fname = saved.optString("filename", "AuraTV-diag.txt");
                boolean pending = share && VodTrace.shareFileUri(MainActivity.this, saved.optString("uri", ""), fname, () -> {
                    if (web != null) web.evaluateJavascript("window.__auraShareFailed && window.__auraShareFailed()", null);
                });
                org.json.JSONObject pub = new org.json.JSONObject();
                if (!share && helper != null) {
                    helper.start();
                    pub = helper.publishDiagLog(report, fname);
                }
                org.json.JSONObject out = new org.json.JSONObject();
                out.put("ok", true);
                out.put("saved", saved.optBoolean("ok", false));
                out.put("shared", false);
                out.put("sharePending", pending);
                out.put("path", saved.optString("path", ""));
                out.put("filename", fname);
                out.put("bytes", report.length);
                out.put("token", pub.optString("token", ""));
                out.put("urls", pub.optJSONArray("urls") != null ? pub.optJSONArray("urls") : new org.json.JSONArray());
                out.put("tail", tail);
                return out.toString();
            } catch (Throwable t) {
                return "{\"ok\":false,\"error\":" + org.json.JSONObject.quote(VodTrace.sanitize(t.getMessage())) + "}";
            }
        }
        @JavascriptInterface public void clearVodLog() {
            VodTrace.clear(MainActivity.this);
        }
        @JavascriptInterface public boolean canInstallApks() {
            return canRequestInstalls();
        }
        @JavascriptInterface public void openUnknownSources() {
            openUnknownSourcesSettings();
        }
        @JavascriptInterface public void installApkUpdate(String urlStr) {
            runOnUiThread(() -> downloadAndInstallApk(urlStr));
        }
        /* The version of an update already downloaded and not installed yet, or "" (js/updater.js: Open installer) */
        @JavascriptInterface public String readyApkVersion() {
            java.io.File f = downloadedApk;
            return f != null && f.isFile() ? downloadedVersion : "";
        }
        @JavascriptInterface public void reopenApkInstaller() {
            runOnUiThread(() -> {
                if (apkUpdating || installerOpen) return;
                launchWhenFocused = true;
                launchInstallerIfReady();
            });
        }
    }

    private boolean canRequestInstalls() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls();
    }

    /* An update downloaded before the app closed is kept while it is newer than the app; anything else goes */
    private void restoreDownloadedApk() {
        try {
            java.io.File dir = new java.io.File(getCacheDir(), "updates");
            if (!dir.isDirectory()) return;
            java.io.File[] files = dir.listFiles();
            if (files == null) return;
            for (java.io.File f : files) {
                if (f.isFile() && f.getName().startsWith("aura-tv-update.apk")) {
                    if (f.getName().equals("aura-tv-update.apk")) {
                        android.content.pm.PackageInfo pkg = getPackageManager().getPackageArchiveInfo(f.getPath(), 0);
                        if (pkg != null && getPackageName().equals(pkg.packageName) && pkg.versionName != null
                                && pkg.versionCode > getPackageManager().getPackageInfo(getPackageName(), 0).versionCode) {
                            downloadedVersion = pkg.versionName;
                            downloadedApk = f;
                            VodTrace.log("UPDATE", "Kept the downloaded APK " + pkg.versionName);
                            continue;
                        }
                    }
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Throwable ignored) {}
    }

    private void emitUpdateState(String state, int pct, long loaded, long total, String error) {
        if (web == null) return;
        runOnUiThread(() -> {
            if (web == null) return;
            try {
                JSONObject o = new JSONObject();
                o.put("state", state);
                o.put("pct", pct);
                o.put("loaded", loaded);
                o.put("total", total);
                o.put("error", error != null ? error : "");
                web.evaluateJavascript("window.__aplUpdateState&&__aplUpdateState(" + o.toString() + ")", null);
            } catch (Throwable ignored) {}
        });
    }

    private void openUnknownSourcesSettings() {
        runOnUiThread(() -> {
            try {
                Intent permIntent = new Intent(
                        android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        android.net.Uri.parse("package:" + getPackageName()));
                startActivity(permIntent);
            } catch (Throwable t) {
                try {
                    Intent fallback = new Intent(
                            android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            android.net.Uri.parse("package:" + getPackageName()));
                    startActivity(fallback);
                } catch (Throwable ignored) {
                    pendingApkUrl = null;
                    emitUpdateState("error", 0, 0, 0, "Cannot open installation permission settings");
                }
            }
        });
    }

    private boolean isAllowedApkUrl(String urlStr) {
        try {
            android.net.Uri u = android.net.Uri.parse(urlStr);
            if (u == null || !"https".equalsIgnoreCase(u.getScheme())) return false;
            String host = u.getHost();
            if (host == null) return false;
            String h = host.toLowerCase(java.util.Locale.US);
            return "github.com".equals(h) || h.endsWith(".github.com") || h.endsWith(".githubusercontent.com");
        } catch (Throwable ignored) { return false; }
    }

    private void downloadAndInstallApk(final String urlStr) {
        if (apkUpdating || launchWhenFocused || installerOpen || isDestroyed() || isFinishing()) return;
        if (!isAllowedApkUrl(urlStr)) {
            emitUpdateState("error", 0, 0, 0, "Invalid update URL");
            return;
        }
        if (!canRequestInstalls()) {
            pendingApkUrl = urlStr;
            emitUpdateState("permission", 0, 0, 0, "");
            openUnknownSourcesSettings();
            return;
        }
        pendingApkUrl = null;
        downloadedApk = null;
        downloadedVersion = "";
        apkUpdating = true;
        VodTrace.log("UPDATE", "APK download started");
        emitUpdateState("downloading", 0, 0, 0, "");
        new Thread(() -> {
            java.io.File partFile = null;
            java.net.HttpURLConnection conn = null;
            try {
                java.io.File dir = new java.io.File(getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new java.io.IOException("Cannot create update cache directory");
                partFile = new java.io.File(dir, "aura-tv-update.apk.part");
                java.io.File apkFile = new java.io.File(dir, "aura-tv-update.apk");
                if (partFile.exists()) //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                if (apkFile.exists()) //noinspection ResultOfMethodCallIgnored
                    apkFile.delete();

                String curUrl = urlStr;
                for (int hop = 0; hop < 6; hop++) {
                    if (!isAllowedApkUrl(curUrl)) throw new java.io.IOException("Untrusted redirect URL");
                    conn = (java.net.HttpURLConnection) new java.net.URL(curUrl).openConnection();
                    conn.setUseCaches(false);
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "AuraTV-Updater");
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (loc == null || loc.isEmpty()) throw new java.io.IOException("Empty redirect");
                        curUrl = new java.net.URL(new java.net.URL(curUrl), loc).toString();
                        continue;
                    }
                    if (code != 200) throw new java.io.IOException("HTTP " + code);
                    break;
                }
                if (conn == null) throw new java.io.IOException("Too many redirects");

                long total = conn.getContentLengthLong();
                long loaded = 0;
                int lastPct = -1;
                long lastEmit = 0;
                byte[] buf = new byte[32768];
                byte[] head = new byte[2];
                int headRead = 0;
                try (java.io.InputStream in = conn.getInputStream();
                     java.io.FileOutputStream out = new java.io.FileOutputStream(partFile)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (headRead < 2) {
                            int take = Math.min(2 - headRead, n);
                            System.arraycopy(buf, 0, head, headRead, take);
                            headRead += take;
                        }
                        out.write(buf, 0, n);
                        loaded += n;
                        int pct = total > 0 ? (int) Math.min(99, (loaded * 100L) / total) : 0;
                        long now = android.os.SystemClock.uptimeMillis();
                        if (pct != lastPct && (now - lastEmit >= 160 || pct - lastPct >= 3)) {
                            lastPct = pct;
                            lastEmit = now;
                            emitUpdateState("downloading", pct, loaded, total, "");
                        }
                    }
                    out.getFD().sync();
                }
                if (total > 0 && total != loaded) throw new java.io.IOException("Incomplete APK download");
                if (loaded < 100000 || headRead < 2 || head[0] != 'P' || head[1] != 'K') {
                    throw new java.io.IOException("Downloaded file is not a valid APK");
                }
                if (!partFile.renameTo(apkFile)) {
                    throw new java.io.IOException("Could not finalize update file");
                }
                partFile = null;
                android.content.pm.PackageInfo pkg = getPackageManager().getPackageArchiveInfo(apkFile.getPath(), 0);
                if (pkg == null || !getPackageName().equals(pkg.packageName)) {
                    throw new java.io.IOException("Downloaded package is not Aura TV");
                }
                if (pkg.versionCode <= getPackageManager().getPackageInfo(getPackageName(), 0).versionCode) {
                    throw new java.io.IOException("The newer APK is not available yet. Check again shortly.");
                }
                VodTrace.log("UPDATE", "APK downloaded " + pkg.versionName + " bytes=" + loaded);
                runOnUiThread(() -> {
                    apkUpdating = false;
                    if (isDestroyed() || isFinishing()) return;
                    downloadedVersion = pkg.versionName != null ? pkg.versionName : "";
                    downloadedApk = apkFile;
                    launchWhenFocused = true;
                    emitUpdateState("installing", 100, apkFile.length(), apkFile.length(), "");
                    launchInstallerIfReady();
                });
            } catch (Throwable t) {
                if (partFile != null && partFile.exists()) //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                runOnUiThread(() -> {
                    apkUpdating = false;
                    if (!isDestroyed()) emitUpdateState("error", 0, 0, 0,
                            t.getMessage() != null ? t.getMessage() : "Download failed");
                });
            } finally {
                if (conn != null) try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }, "aura-apk-update").start();
    }

    private void launchInstallerIfReady() {
        // Downloads can finish while Settings, another app or the lock screen has focus.
        if (!launchWhenFocused || !resumed || !hasWindowFocus() || isFinishing() || isDestroyed()) return;
        launchWhenFocused = false;
        if (downloadedApk == null || !downloadedApk.isFile()) {
            emitUpdateState("error", 0, 0, 0, "Update file missing. Download again.");
            return;
        }
        try {
            android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(
                    this, getPackageName() + ".fileprovider", downloadedApk);
            Intent install = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    // Its own task: the installer stays on screen if Android closes this app behind it
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            installerOpen = true;
            VodTrace.log("UPDATE", "Opening Android installer, " + Crash.memory(this));
            startActivity(install);
            // Some Android versions can decline a launch without throwing an exception.
            getWindow().getDecorView().postDelayed(installerTimeout, 3000);
        } catch (Exception e) {
            installerOpen = false;
            emitUpdateState("error", 0, 0, 0, "Could not open Android installer");
        }
    }

    private void installerReturned() {
        installerOpen = false;
        getWindow().getDecorView().removeCallbacks(installerTimeout);
        // Cancellation or a blocked launch leaves the APK available for a local retry.
        emitUpdateState("ready", 100, 0, 0, "");
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (pendingApkUrl != null) state.putString("pendingApkUrl", pendingApkUrl);
    }

    @Override protected void onPause() {
        resumed = false;
        applyWindowBrightness();
        super.onPause();
        VodTrace.log("LIFECYCLE", "onPause");
        if (web == null) return;
        // APL Launcher's Top Shelf gets what you were just watching (js/app.js pushShelf)
        web.evaluateJavascript("window.TV&&TV.shelfNow&&TV.shelfNow()", null);
        // Keep WebView alive onPause so system settings overlays (e.g. projector/TV picture settings) never pause playback
    }
    @Override protected void onResume() {
        super.onResume();
        VodTrace.log("LIFECYCLE", "onResume");
        resumed = true;
        applyWindowBrightness();
        updateAutoPip();
        if (installerOpen) installerReturned();
        String retryUrl = pendingApkUrl;
        pendingApkUrl = null;
        if (retryUrl != null) {
            if (canRequestInstalls()) downloadAndInstallApk(retryUrl);
            else emitUpdateState("permission", 0, 0, 0, "");
        }
        launchInstallerIfReady();
    }
    private volatile boolean inPip = false;
    private static final String ACTION_PIP_TOGGLE = "com.knikt.apltv.PIP_TOGGLE";
    private android.content.BroadcastReceiver pipReceiver = null;

    private boolean canUsePip() {
        return Build.VERSION.SDK_INT >= 26 && !isTvDevice()
            && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    // On Android 12+ the launcher reads this flag before onPause during a
    // swipe Home. Update it when playback actually changes, not when leaving.
    // The page supplies the saved setting before opening a stream. Wait for
    // that value so a disabled preference never briefly arms PiP on startup.
    private boolean autoPipEnabled, autoPipArmed;

    private androidx.media3.common.VideoSize autoPipVideo() {
        if (!autoPipEnabled || player == null || isFinishing() || isDestroyed()) return null;
        androidx.media3.common.VideoSize video = player.playingVideo();
        return video != null && canUsePip() ? video : null;
    }

    private void updateAutoPip() {
        if (isFinishing() || isDestroyed()) return;
        applyWindowBrightness();
        if (Build.VERSION.SDK_INT < 31) return;
        androidx.media3.common.VideoSize video = autoPipVideo();
        if (video == null && !autoPipArmed) return;
        try {
            android.app.PictureInPictureParams.Builder b = video == null
                ? new android.app.PictureInPictureParams.Builder() : pipParams(video.width, video.height);
            setPictureInPictureParams(b.setAutoEnterEnabled(video != null).build());
            autoPipArmed = video != null;
            VodTrace.log("PIP", "automatic=" + autoPipArmed);
        } catch (RuntimeException e) {
            VodTrace.log("PIP", "automatic update failed: " + e.getMessage());
        }
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT >= 31 || inPip) return;
        androidx.media3.common.VideoSize video = autoPipVideo();
        if (video != null) enterPiPNow(video.width, video.height);
    }

    private android.app.PictureInPictureParams.Builder pipParams(int width, int height) {
        if (pipReceiver == null) {
            pipReceiver = new android.content.BroadcastReceiver() {
                @Override public void onReceive(Context c, android.content.Intent i) {
                    if (inPip && ACTION_PIP_TOGGLE.equals(i.getAction()) && web != null) {
                        web.evaluateJavascript("window.TV&&TV.player&&TV.player.toggle&&TV.player.toggle()", null);
                    }
                }
            };
            android.content.IntentFilter flt = new android.content.IntentFilter(ACTION_PIP_TOGGLE);
            if (android.os.Build.VERSION.SDK_INT >= 33) registerReceiver(pipReceiver, flt, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(pipReceiver, flt);
        }
        int w = width > 0 ? width : 16, h = height > 0 ? height : 9;
        float r = (float) w / (float) h;
        if (r < 0.42f) { w = 42; h = 100; }
        else if (r > 2.39f) { w = 239; h = 100; }
        android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder()
            .setAspectRatio(new android.util.Rational(w, h));
        android.app.PendingIntent pi = android.app.PendingIntent.getBroadcast(
            this, 101, new android.content.Intent(ACTION_PIP_TOGGLE).setPackage(getPackageName()),
            android.os.Build.VERSION.SDK_INT >= 23
                ? android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
                : android.app.PendingIntent.FLAG_UPDATE_CURRENT);
        android.graphics.drawable.Icon ic = android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_play);
        b.setActions(java.util.Collections.singletonList(new android.app.RemoteAction(ic, "Play/Pause", "Play or Pause", pi)));
        return b;
    }

    private void enterPiPNow(int width, int height) {
        if (android.os.Build.VERSION.SDK_INT < 26 || isFinishing() || isDestroyed()) return;
        try {
            android.app.PictureInPictureParams.Builder b = pipParams(width, height);
            boolean entered = enterPictureInPictureMode(b.build());
            if (!entered) {
                inPip = false;
                VodTrace.log("PIP", "enterPiP denied");
                if (web != null) {
                    web.evaluateJavascript("window.TV&&TV.pip&&TV.pip._onChange&&TV.pip._onChange(false)", null);
                }
            }
        } catch (Throwable t) {
            inPip = false;
            VodTrace.log("PIP", "enterPiP failed: " + t.getMessage());
            if (web != null) {
                web.evaluateJavascript("window.TV&&TV.pip&&TV.pip._onChange&&TV.pip._onChange(false)", null);
            }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, android.content.res.Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        inPip = isInPictureInPictureMode;
        applyWindowBrightness();
        // A live channel can be playing in a small preview behind the channel
        // browser. Only show the video surface while that preview is pinned.
        if (player != null) player.setPipMode(inPip);
        if (web != null) web.setAlpha(inPip && !videoFullscreen ? 0f : 1f);
        VodTrace.log("PIP", "mode=" + isInPictureInPictureMode);
        if (web != null) {
            web.evaluateJavascript("window.TV&&TV.pip&&TV.pip._onChange&&TV.pip._onChange(" + (isInPictureInPictureMode ? "true" : "false") + ")", null);
        }
    }

    private final androidx.media3.exoplayer.ExoPlayer[] mvPlayers = new androidx.media3.exoplayer.ExoPlayer[4];
    private final android.view.SurfaceView[] mvViews = new android.view.SurfaceView[4];

    private void mvPlayNow(int slot, String url, int x, int y, int w, int h) {
        mvStopNow(slot);
        if (stage == null || isFinishing() || isDestroyed()) return;
        try {
            int sw = stage.getWidth() > 0 ? stage.getWidth() : 1920;
            int sh = stage.getHeight() > 0 ? stage.getHeight() : 1080;
            int px = Math.round(x * sw / 1920f), py = Math.round(y * sh / 1080f);
            int pw = Math.max(1, Math.round(w * sw / 1920f)), ph = Math.max(1, Math.round(h * sh / 1080f));
            android.view.SurfaceView sv = new android.view.SurfaceView(this);
            sv.setZOrderMediaOverlay(false);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(pw, ph);
            lp.leftMargin = px; lp.topMargin = py;
            int webIdx = web != null ? stage.indexOfChild(web) : stage.getChildCount();
            stage.addView(sv, Math.max(0, webIdx), lp);
            androidx.media3.exoplayer.ExoPlayer ep = new androidx.media3.exoplayer.ExoPlayer.Builder(this).build();
            ep.setVolume(0f); // Only slot 0 (main Player) is audible at a time
            ep.setVideoSurfaceView(sv);
            ep.addListener(new androidx.media3.common.Player.Listener() {
                @Override public void onPlayerError(androidx.media3.common.PlaybackException error) {
                    String msg = error != null && error.getMessage() != null ? error.getMessage() : "decoder";
                    VodTrace.log("MV", "slot " + slot + " error: " + msg);
                    mvStopNow(slot);
                    if (web != null) {
                        web.evaluateJavascript("window.TV&&TV.multiview&&TV.multiview._onTileError&&TV.multiview._onTileError(" + slot + "," + org.json.JSONObject.quote(msg) + ")", null);
                    }
                }
            });
            ep.setMediaItem(androidx.media3.common.MediaItem.fromUri(url));
            ep.prepare();
            ep.setPlayWhenReady(true);
            mvViews[slot] = sv;
            mvPlayers[slot] = ep;
        } catch (Throwable t) {
            VodTrace.log("MV", "slot " + slot + " init failed: " + t.getMessage());
            mvStopNow(slot);
            if (web != null) {
                web.evaluateJavascript("window.TV&&TV.multiview&&TV.multiview._onTileError&&TV.multiview._onTileError(" + slot + "," + org.json.JSONObject.quote(String.valueOf(t.getMessage())) + ")", null);
            }
        }
    }
    private void mvStopNow(int slot) {
        if (slot < 1 || slot > 3) return;
        if (mvPlayers[slot] != null) { try { mvPlayers[slot].release(); } catch (Throwable ignored) {} mvPlayers[slot] = null; }
        if (mvViews[slot] != null) {
            try { if (mvViews[slot].getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) mvViews[slot].getParent()).removeView(mvViews[slot]); } catch (Throwable ignored) {}
            mvViews[slot] = null;
        }
    }
    private void mvStopAllNow() { for (int i = 1; i <= 3; i++) mvStopNow(i); }

    @Override protected void onStop() {
        super.onStop();
        visible = false;
        VodTrace.log("LIFECYCLE", "onStop pip=" + inPip);
        // A visible PiP window is STARTED. On dismissal Android can deliver
        // onStop before the PiP exit callback, while the pinned flag is still true.
        mvStopAllNow();
        if (player != null) player.suspend();
    }
    @Override protected void onStart() { super.onStart(); visible = true; VodTrace.log("LIFECYCLE", "onStart"); if (pageWanted) newPage(); if (player != null) player.restore(); }
    /* Android says memory is short: the guides the helper keeps go first (the page already has what it asked) */
    @Override public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        VodTrace.log("LIFECYCLE", "onTrimMemory level=" + level);
        if (helper != null && (level == TRIM_MEMORY_RUNNING_LOW || level == TRIM_MEMORY_RUNNING_CRITICAL || level >= TRIM_MEMORY_MODERATE))
            helper.trim("Android asked to free memory (" + level + ")");
    }
    @Override
    protected void onDestroy() {
        mvStopAllNow();
        if (pipReceiver != null) { try { unregisterReceiver(pipReceiver); } catch (Throwable ignored) {} pipReceiver = null; }
        CatalogService.stop(getApplicationContext());
        if (helper != null) helper.stop();
        if (player != null) player.release();
        getWindow().getDecorView().removeCallbacks(installerTimeout);
        if (web != null) { web.removeJavascriptInterface("APLAndroid"); web.destroy(); }
        super.onDestroy();
    }

    /* Inspecting the page from a PC (chrome://inspect) only in debuggable builds */
    static final class BuildConfigDebug {
        static boolean on(Context c) { return (c.getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0; }
    }
}
