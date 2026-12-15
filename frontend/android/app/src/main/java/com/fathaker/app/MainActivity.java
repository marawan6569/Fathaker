package com.fathaker.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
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
                web.evaluateJavascript(
                    "(() => {" +
                    "  const dialog = document.querySelector('dialog[open]');" +
                    "  if (dialog) { dialog.close(); return true; }" +
                    "  const menu = document.querySelector('details[open]');" +
                    "  if (menu) { menu.open = false; return true; }" +
                    "  const dismiss = document.querySelector('[data-mushaf-dismiss-selection], .mushaf-v2-ayah-close, .mushaf-actionbar-close, .mushaf-inspector-close');" +
                    "  if (dismiss instanceof HTMLElement && dismiss.offsetParent !== null) { dismiss.click(); return true; }" +
                    "  return false;" +
                    "})()",
                    handled -> {
                        if ("true".equals(handled)) return;
                        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
                    }
                );
            }
        });
    }

    @Override public void onResume() {
        super.onResume();
        applySystemBars(darkBars);
        boolean imeVisible = isImeVisible();
        if (imeVisible != lastImeVisible) {
            lastImeVisible = imeVisible;
            FathakerDevice.notifyKeyboard(imeVisible);
        }
    }
}
