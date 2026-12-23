package com.fathaker.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Optional usage statistics of the app, for the web page and for the playback service, which outlives it.
 *
 * `BuildConfig.ANALYTICS` is off unless the build says otherwise. Nothing is created and no event is kept
 * before the user has agreed. No failure in here may reach the caller. Everything runs on the main thread.
 */
final class Analytics {
    interface Sink {
        void setEnabled(boolean enabled);
        void log(String name, Map<String, Object> params);
    }

    static final boolean AVAILABLE = !"off".equals(BuildConfig.ANALYTICS);
    private static final String TAG = "FathakerAnalytics";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Sink sink;
    /** The playback service, while it runs. */
    static Runnable onGranted;
    static Runnable onVisibility;
    /** Whether the activity is on the screen. The playback service can run without it. */
    private static boolean visible;

    private Analytics() {}

    private static SharedPreferences store(Context context) {
        return context.getApplicationContext().getSharedPreferences("fathaker_analytics", Context.MODE_PRIVATE);
    }

    static void consent(Context context, boolean granted) {
        if (AVAILABLE) MAIN.post(() -> safely(() -> {
            boolean before = store(context).getBoolean("granted", false);
            store(context).edit().putBoolean("granted", granted).apply();
            // A refusal must not start the SDK, unless it ran in an earlier start and may have kept something.
            if (granted || before || sink != null) sink(context).setEnabled(granted);
            if (granted && !before && onGranted != null) onGranted.run();
        }));
    }

    static boolean visible() { return visible; }

    static void setVisible(boolean now) {
        visible = now;
        if (onVisibility != null) safely(onVisibility);
    }

    static void log(Context context, String name, Map<String, ?> params) {
        if (AVAILABLE) MAIN.post(() -> safely(() -> {
            if (!store(context).getBoolean("granted", false)) return;
            Map<String, Object> checked = checked(name, params);
            if (checked == null) return;
            if (sink == null) sink(context).setEnabled(true);
            sink.log(name, checked);
        }));
    }

    /** The catalog is applied in `events.ts`. This is a second line: only short names and numbers pass. */
    private static Map<String, Object> checked(String name, Map<String, ?> params) {
        if (!name.matches("[a-z][a-z0-9_]{0,39}") || params.size() > 5) return null;
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, ?> entry : params.entrySet()) {
            String key = entry.getKey();
            Object value = entry.getValue();
            if (!key.matches("[a-z][a-z0-9_]{0,39}")) return null;
            if (value instanceof Integer) out.put(key, "station_id".equals(key) ? "station_" + value : (Object) ((Integer) value).longValue());
            else if (value instanceof String && ((String) value).matches("[a-z0-9_/]{1,40}")) out.put(key, value);
            else return null;
        }
        return out;
    }

    private static Sink sink(Context context) {
        if (sink == null) {
            sink = "debug".equals(BuildConfig.ANALYTICS) ? new DebugSink() : FirebaseSink.create(context.getApplicationContext());
        }
        return sink;
    }

    private static void safely(Runnable work) {
        try {
            work.run();
        } catch (RuntimeException | LinkageError error) {
            if (BuildConfig.DEBUG) Log.w(TAG, "failed", error);
        }
    }

    /** Written to the device log and sent nowhere. */
    private static final class DebugSink implements Sink {
        @Override public void setEnabled(boolean enabled) { Log.d(TAG, "enabled=" + enabled); }
        @Override public void log(String name, Map<String, Object> params) { Log.d(TAG, name + " " + params); }
    }
}
