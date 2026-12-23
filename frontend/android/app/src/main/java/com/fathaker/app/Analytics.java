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
    interface Answer {
        /** `saved` is false if the choice may be gone, or the old one back, after a restart. */
        void consent(boolean granted, boolean saved);
    }

    static final boolean AVAILABLE = !"off".equals(BuildConfig.ANALYTICS);
    /** What the user was asked. The same number as in `consent.ts`; an answer to an earlier question is void. */
    static final int CONSENT_CONTRACT = 3;
    private static final String TAG = "FathakerAnalytics";
    private static final String STORE = "fathaker_analytics";
    /** The page is gone and the radio plays on. */
    private static final String NO_PAGE = "/background/";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Sink sink;
    /** Set by the playback service, while it runs. Consent was given or withdrawn. */
    static Runnable onConsent;
    static Runnable onVisibility;
    /** Whether the activity is on the screen. The playback service can run without it. */
    private static boolean visible;
    private static String route = NO_PAGE;
    /** A withdrawal counts at once, whether or not it could be stored. */
    private static boolean withdrawn;
    /**
     * Firebase takes a screen only from an activity whose start it has seen, and only while that is in front. It
     * does not see the visit in which the user agrees, because it did not exist when that began.
     */
    private static boolean startSeen;
    private static boolean inFront;

    private Analytics() {}

    private static SharedPreferences store(Context context) {
        return context.getApplicationContext().getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    private static boolean granted(Context context) {
        SharedPreferences store = store(context);
        return !withdrawn && store.getBoolean("granted", false) && store.getInt("contract", 0) == CONSENT_CONTRACT;
    }

    /** Before the activity is in front, so that Firebase sees it come. Also clears up after an earlier contract. */
    static void start(Context context) {
        if (AVAILABLE) safely(() -> {
            if (granted(context)) sink(context);
            else if (store(context).getBoolean("granted", false)) withdraw(context);
        });
    }

    /** `chosen` is false when the page only repeats at its start what it has stored. That never grants anything. */
    static void consent(Context context, boolean wanted, boolean chosen, int contract, String page, Answer answer) {
        MAIN.post(() -> {
            boolean[] result = {false, false};
            if (AVAILABLE) safely(() -> {
                route = page;
                boolean before = granted(context);
                boolean saved = true;
                if (wanted && contract == CONSENT_CONTRACT && (before || chosen)) {
                    saved = before || grant(context);
                    if (saved) sink(context);
                } else if (before || store(context).getBoolean("granted", false)) {
                    saved = withdraw(context);
                }
                result[0] = granted(context);
                result[1] = saved;
                if (before != result[0] && onConsent != null) onConsent.run();
            });
            answer.consent(result[0], result[1]);
        });
    }

    private static boolean grant(Context context) {
        if (!store(context).edit().putBoolean("granted", true).putInt("contract", CONSENT_CONTRACT).commit()) {
            forget(context); // in memory it would look granted
            return false;
        }
        withdrawn = false;
        if (sink != null) sink.setEnabled(true);
        return true;
    }

    /** Stops first. The SDK is started for it if it ran in an earlier start: it may have kept something. */
    private static boolean withdraw(Context context) {
        withdrawn = true;
        boolean saved = forget(context);
        safely(() -> {
            if (sink == null) sink = create(context);
            sink.setEnabled(false);
        });
        return saved;
    }

    private static boolean forget(Context context) {
        return store(context).edit().clear().commit() || context.getApplicationContext().deleteSharedPreferences(STORE);
    }

    static boolean visible() { return visible; }

    static void setVisible(boolean now) {
        visible = now;
        if (onVisibility != null) safely(onVisibility);
    }

    static void setInFront(boolean now) {
        inFront = now;
        if (now && sink != null) startSeen = true;
    }

    static void pageClosed() { route = NO_PAGE; }

    /** An event of the web page, complete. */
    static void log(Context context, String name, Map<String, ?> params) {
        if (AVAILABLE) MAIN.post(() -> safely(() -> {
            if (!granted(context)) return;
            Map<String, Object> checked = AnalyticsCatalog.check(name, params);
            if (checked == null) {
                if (BuildConfig.DEBUG) Log.w(TAG, "not in the catalog: " + name);
                return;
            }
            boolean page = "page_view".equals(name);
            if (page) route = (String) checked.get("route");
            // One event for each page either way. `route_view` has the same parameters, but GA4 counts no "view".
            sink(context).log(!page ? name : startSeen && inFront ? "screen_view" : "route_view", checked);
        }));
    }

    /** An event of the playback service, on the page that is open or was open last. */
    static void logPlayback(Context context, String name, Map<String, Object> params) {
        Map<String, Object> all = new LinkedHashMap<>(params);
        all.put("route", route);
        all.put("app_mode", "android");
        log(context, name, all);
    }

    /** Enabled when it is created: only asked for with consent. */
    private static Sink sink(Context context) {
        if (sink == null) {
            sink = create(context);
            sink.setEnabled(true);
        }
        return sink;
    }

    private static Sink create(Context context) {
        return "debug".equals(BuildConfig.ANALYTICS) ? new DebugSink() : FirebaseSink.create(context.getApplicationContext());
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
