package com.fathaker.app;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle state) {
        registerPlugin(FathakerDevice.class);
        registerPlugin(FathakerAudio.class);
        super.onCreate(state);
        getWindow().setStatusBarColor(0xff173f39);
        getWindow().setNavigationBarColor(0xff173f39);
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
}
