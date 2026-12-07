package com.fathaker.app;

import android.content.res.Configuration;
import android.os.Bundle;
import android.view.Window;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean darkBars;

    public void applySystemBars(boolean dark) {
        darkBars = dark;
        Window window = getWindow();
        if (window == null) return;
        int surface = dark ? 0xff16322d : 0xffffffff;
        window.setStatusBarColor(surface);
        window.setNavigationBarColor(surface);
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
        }
    }

    @Override public void onCreate(Bundle state) {
        androidx.core.splashscreen.SplashScreen.installSplashScreen(this);
        registerPlugin(FathakerDevice.class);
        registerPlugin(FathakerAudio.class);
        super.onCreate(state);
        if (bridge != null) bridge.getWebView().setBackgroundColor(getColor(R.color.launch_surface));
        int nightMask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        applySystemBars(nightMask == Configuration.UI_MODE_NIGHT_YES);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (bridge == null) { moveTaskToBack(true); return; }
                var web = bridge.getWebView();
                web.evaluateJavascript("(() => { const dialog = document.querySelector('dialog[open]');" +
                    "if (dialog) { dialog.close(); return true; }" +
                    "const menu = document.querySelector('details[open]');" +
                    "if (menu) {menu.open = false; return true;} return false; })()", handled -> {
                        if ("true".equals(handled)) return;
                        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
                    });
            }
        });
    }

    @Override public void onResume() {
        super.onResume();
        applySystemBars(darkBars);
    }
}
