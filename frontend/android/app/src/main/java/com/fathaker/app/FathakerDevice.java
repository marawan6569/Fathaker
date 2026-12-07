package com.fathaker.app;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.util.Scanner;

@CapacitorPlugin(name = "FathakerDevice")
public class FathakerDevice extends Plugin {
    // Android verifies the installed APK. Web initialization separately verifies the
    // core object's digest, schema and references before the IndexedDB transaction.
    @PluginMethod public void library(PluginCall call) {
        try (InputStream stream = getContext().getAssets().open("public/content/manifest.json");
             Scanner scan = new Scanner(stream, "UTF-8").useDelimiter("\\A")) {
            JSObject result = new JSObject();
            result.put("revision", new JSObject(scan.next()).getString("sha256"));
            call.resolve(result);
        } catch (Exception error) { call.reject("Packaged manifest unavailable", error); }
    }

    @PluginMethod public void share(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme()) || !"fathaker.com".equals(url.getHost())) {
            call.reject("Unsupported link"); return;
        }
        Intent text = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, url.toString());
        getActivity().runOnUiThread(() -> {
            try { getActivity().startActivity(Intent.createChooser(text, null)); call.resolve(); }
            catch (Exception error) { call.reject("Share unavailable", error); }
        });
    }

    @PluginMethod public void systemBars(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        if (!(getActivity() instanceof MainActivity)) { call.resolve(); return; }
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            activity.applySystemBars(dark);
            call.resolve();
        });
    }
}
