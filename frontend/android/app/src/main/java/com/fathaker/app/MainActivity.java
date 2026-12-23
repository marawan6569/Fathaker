package com.fathaker.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** An activity that is closed may stop after its successor has started. Only the newest speaks for the app. */
    private static int newest;
    private final int instance = ++newest;
    private static final int REQ_POST_NOTIFICATIONS = 4101;
    private boolean darkBars;
    private boolean immersiveMode;
    private boolean lastImeVisible;
    private boolean notificationPermissionRequested;

    @SuppressWarnings("deprecation")
    public void applySystemBars(boolean dark) {
        darkBars = dark;
        Window window = getWindow();
        if (window == null) return;
        int surface = immersiveMode
            ? (dark ? 0xff16322d : 0xfffffcf3)
            : (dark ? 0xff16322d : 0xffffffff);
        // Edge-to-edge surface behind transparent status/navigation bars across API 24-36.
        window.getDecorView().setBackgroundColor(surface);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            if (immersiveMode) {
                controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
                controller.hide(WindowInsetsCompat.Type.systemBars());
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars());
            }
        }
    }

    public void setImmersiveMode(boolean enabled, Boolean darkOverride) {
        immersiveMode = enabled;
        if (darkOverride != null) darkBars = darkOverride;
        applySystemBars(darkBars);
        View content = findViewById(android.R.id.content);
        if (content != null) ViewCompat.requestApplyInsets(content);
    }

    public boolean isImmersiveMode() {
        return immersiveMode;
    }

    public boolean isImeVisible() {
        Window window = getWindow();
        if (window == null) return false;
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(window.getDecorView());
        return insets != null && insets.isVisible(WindowInsetsCompat.Type.ime());
    }

    public void ensureNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (notificationPermissionRequested) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        notificationPermissionRequested = true;
        runOnUiThread(() -> ActivityCompat.requestPermissions(
            this,
            new String[] { Manifest.permission.POST_NOTIFICATIONS },
            REQ_POST_NOTIFICATIONS
        ));
    }

    @Override public void onCreate(Bundle state) {
        androidx.core.splashscreen.SplashScreen.installSplashScreen(this);
        registerPlugin(FathakerDevice.class);
        registerPlugin(FathakerAudio.class);
        if (Analytics.AVAILABLE) registerPlugin(FathakerAnalytics.class);
        Analytics.start(this);
        super.onCreate(state);
        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
        }
        if (bridge != null) bridge.getWebView().setBackgroundColor(getColor(R.color.launch_surface));
        int nightMask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        applySystemBars(nightMask == Configuration.UI_MODE_NIGHT_YES);

        // Unified edge-to-edge system bar, display cutout, immersive reading, and IME inset handling (API 24-36).
        View content = findViewById(android.R.id.content);
        if (content != null) {
            ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
                Insets cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                Insets sys = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
                if (immersiveMode) {
                    // Preserve cutout safety so Quran text never collides with punch-hole/notch
                    // while maximizing vertical reading height when system bars are hidden.
                    int bottom = imeVisible ? Math.max(cutout.bottom, ime.bottom) : cutout.bottom;
                    view.setPadding(cutout.left, cutout.top, cutout.right, bottom);
                } else {
                    int bottom = imeVisible ? Math.max(sys.bottom, ime.bottom) : sys.bottom;
                    view.setPadding(sys.left, sys.top, sys.right, bottom);
                }
                if (imeVisible != lastImeVisible) {
                    lastImeVisible = imeVisible;
                    FathakerDevice.notifyKeyboard(imeVisible);
                }
                return insets;
            });
            ViewCompat.requestApplyInsets(content);
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (bridge == null) { moveTaskToBack(true); return; }
                var web = bridge.getWebView();
                boolean canGoBack = web.canGoBack();
                int nonMushafBackSteps = 0;
                try {
                    WebBackForwardList history = web.copyBackForwardList();
                    int curIdx = history != null ? history.getCurrentIndex() : -1;
                    for (int i = curIdx - 1; i >= 0; i--) {
                        WebHistoryItem item = history.getItemAtIndex(i);
                        if (item == null || item.getUrl() == null) continue;
                        String itemPath = Uri.parse(item.getUrl()).getPath();
                        if (itemPath != null && !itemPath.contains("/verses/mushaf/")) {
                            nonMushafBackSteps = i - curIdx; // negative delta (e.g. -1)
                            break;
                        }
                    }
                } catch (Exception ignored) {
                    nonMushafBackSteps = 0;
                }
                String script =
                    "(() => {" +
                    "  if (typeof window.__FATHAKER_HANDLE_BACK__ === 'function') {" +
                    "    return window.__FATHAKER_HANDLE_BACK__(" + (canGoBack ? "true" : "false") + ", " + nonMushafBackSteps + ");" +
                    "  }" +
                    "  const dialogs = document.querySelectorAll('dialog[open]');" +
                    "  if (dialogs.length) { dialogs[dialogs.length - 1].close(); return 'handled'; }" +
                    "  const menus = document.querySelectorAll('details[open]');" +
                    "  if (menus.length) { menus[menus.length - 1].open = false; return 'handled'; }" +
                    "  return " + (canGoBack ? "'web_back'" : "'exit'") + ";" +
                    "})()";
                web.evaluateJavascript(script, rawResult -> {
                    String outcome = rawResult == null ? "" : rawResult.replace("\"", "");
                    if ("handled".equals(outcome)) return;
                    if ("web_back".equals(outcome) && web.canGoBack()) {
                        web.goBack();
                    } else {
                        moveTaskToBack(true);
                    }
                });
            }
        });
    }

    @Override public void onStart() {
        super.onStart();
        Analytics.setVisible(true);
    }

    @Override public void onStop() {
        if (instance == newest) Analytics.setVisible(false);
        super.onStop();
    }

    @Override public void onDestroy() {
        if (instance == newest) Analytics.pageClosed();
        super.onDestroy();
    }

    @Override public void onPause() {
        if (instance == newest) Analytics.setInFront(false);
        super.onPause();
    }

    @Override public void onResume() {
        super.onResume();
        Analytics.setInFront(true);
        applySystemBars(darkBars);
        boolean imeVisible = isImeVisible();
        if (imeVisible != lastImeVisible) {
            lastImeVisible = imeVisible;
            FathakerDevice.notifyKeyboard(imeVisible);
        }
    }
}
