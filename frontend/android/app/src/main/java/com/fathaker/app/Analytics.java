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
 * `BuildConfig.ANALYTICS` is off unless the build says otherwise. Whether the user agrees is for the page to
 * say, in every process again. The copy stored here can only prevent, never allow: a withdrawal may have failed
 * to reach it. Until the page has spoken nothing is created and no event is kept, also while only the playback
 * service runs. No failure in here may reach the caller. Everything runs on the main thread.
 */
final class Analytics {
    interface Sink {
        void setEnabled(boolean enabled);
        void log(String name, Map<String, Object> params);
    }
    interface Answer {
        /** `saved` is false if the copy stored here may be gone, or the old one back, after a restart. */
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
    /** What the page has said in this process, or null. After a refusal only a new choice of the user allows again. */
    private static Boolean answer;
    /**
     * Firebase takes a screen only from an activity that it has seen come to the front, and only while it is there.
     * It does not exist before the page has spoken, so it misses that at every start of the app, until the user
     * has left and come back.
     */
    private static boolean startSeen;
    private static boolean inFront;

    private Analytics() {}

    private static SharedPreferences store(Context context) {
        return context.getApplicationContext().getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    private static boolean stored(Context context) {
        SharedPreferences store = store(context);
        return store.getBoolean("granted", false) && store.getInt("contract", 0) == CONSENT_CONTRACT;
    }

    private static boolean granted(Context context) { return Boolean.TRUE.equals(answer) && stored(context); }

    /** `chosen` is false when the page only repeats at its start what it has stored. */
    static void consent(Context context, boolean wanted, boolean chosen, int contract, String page, Answer reply) {
        MAIN.post(() -> {
            boolean[] result = {false, false};
            if (AVAILABLE) safely(() -> {
                route = page;
                boolean before = granted(context);
                boolean known = !Boolean.FALSE.equals(answer) && stored(context);
                if (wanted && contract == CONSENT_CONTRACT && (chosen || known)) {
                    result[1] = known || grant(context);
                    answer = result[1];
                    if (answer) start(context, !known);
                } else {
                    answer = false;
                    result[1] = !store(context).getBoolean("granted", false) || forget(context, sink == null);
                    if (sink != null) safely(() -> sink.setEnabled(false));
                }
                result[0] = granted(context);
                if (before != result[0] && onConsent != null) onConsent.run();
            });
            reply.consent(result[0], result[1]);
        });
    }

    private static boolean grant(Context context) {
        if (store(context).edit().putBoolean("granted", true).putInt("contract", CONSENT_CONTRACT).commit()) return true;
        forget(context, false); // in memory it would look granted
        return false;
    }

    /** `unheard`: Firebase does not run and so cannot be told. It is, if the user agrees again. */
    private static boolean forget(Context context, boolean unheard) {
        SharedPreferences.Editor next = store(context).edit().clear();
        if (unheard) next.putBoolean("reset", true);
        return next.commit() || context.getApplicationContext().deleteSharedPreferences(STORE);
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
            if (sink == null || !granted(context)) return;
            Map<String, Object> checked = AnalyticsCatalog.check(name, params);
            if (checked == null) {
                if (BuildConfig.DEBUG) Log.w(TAG, "not in the catalog: " + name);
                return;
            }
            boolean page = "page_view".equals(name);
            if (page) route = (String) checked.get("route");
            // One event for each page either way. `route_view` has the same parameters, but GA4 counts no "view".
            sink.log(!page ? name : startSeen && inFront ? "screen_view" : "route_view", checked);
        }));
    }

    /** An event of the playback service, on the page that is open or was open last. */
    static void logPlayback(Context context, String name, Map<String, Object> params) {
        Map<String, Object> all = new LinkedHashMap<>(params);
        all.put("route", route);
        all.put("app_mode", "android");
        log(context, name, all);
    }

    /**
     * Only called with consent. A withdrawal has reset Firebase already. It is not done again here without need:
     * Google Play services, if just started, carry out a reset after the events that follow it, and delete them.
     */
    private static void start(Context context, boolean chosen) {
        boolean created = sink == null;
        if (created) sink = create(context);
        if (created && store(context).getBoolean("reset", false)) {
            sink.setEnabled(false);
            store(context).edit().remove("reset").apply();
        }
        if (created || chosen) sink.setEnabled(true);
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
