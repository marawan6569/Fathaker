package com.fathaker.app;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.Scanner;

@CapacitorPlugin(name = "FathakerDevice")
public class FathakerDevice extends Plugin {
    private static volatile WeakReference<FathakerDevice> active = new WeakReference<>(null);

    @Override public void load() {
        active = new WeakReference<>(this);
    }

    @Override protected void handleOnDestroy() {
        if (active.get() == this) active = new WeakReference<>(null);
        super.handleOnDestroy();
    }

    public static void notifyKeyboard(boolean visible) {
        FathakerDevice plugin = active.get();
        if (plugin == null) return;
        JSObject payload = new JSObject();
        payload.put("visible", visible);
        plugin.notifyListeners("keyboard", payload);
    }

    // Android verifies the installed APK. Web initialization separately verifies every
    // signed channel, manifest, pack, and font asset before atomic IndexedDB activation.
    @PluginMethod public void library(PluginCall call) {
        String[] v2Channels = {
            "public/content-v2/channels/private-dev.json",
            "public/content-v2/channels/public.json"
        };
        for (String channelAsset : v2Channels) {
            try (InputStream stream = getContext().getAssets().open(channelAsset);
                 Scanner scan = new Scanner(stream, "UTF-8").useDelimiter("\\A")) {
                JSObject ch = new JSObject(scan.next());
                JSObject result = new JSObject();
                result.put("schema", "v2");
                result.put("bundled", true);
                result.put("revision", ch.optString("releaseId", ""));
                result.put("channelSequence", ch.optInt("channelSequence", 0));
                call.resolve(result);
                return;
            } catch (Exception ignored) {
                // Try next channel or legacy schema-v1 manifest.
            }
        }
        try (InputStream stream = getContext().getAssets().open("public/content/manifest.json");
             Scanner scan = new Scanner(stream, "UTF-8").useDelimiter("\\A")) {
            JSObject result = new JSObject();
            result.put("schema", "v1");
            result.put("bundled", true);
            result.put("revision", new JSObject(scan.next()).getString("sha256"));
            call.resolve(result);
        } catch (Exception error) {
            JSObject result = new JSObject();
            result.put("schema", "v2");
            result.put("bundled", false);
            result.put("revision", "");
            call.resolve(result);
        }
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

    @PluginMethod public void immersive(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Boolean dark = call.hasOption("dark") ? Boolean.TRUE.equals(call.getBoolean("dark", false)) : null;
        if (!(getActivity() instanceof MainActivity)) {
            JSObject result = new JSObject();
            result.put("enabled", false);
            call.resolve(result);
            return;
        }
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            activity.setImmersiveMode(enabled, dark);
            JSObject result = new JSObject();
            result.put("enabled", activity.isImmersiveMode());
            call.resolve(result);
        });
    }

    @PluginMethod public void keyboard(PluginCall call) {
        boolean visible = (getActivity() instanceof MainActivity)
            && ((MainActivity) getActivity()).isImeVisible();
        JSObject result = new JSObject();
        result.put("visible", visible);
        call.resolve(result);
    }
}
