package com.fathaker.app;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * How long a radio station was really heard. The same rules as `src/lib/analytics/listening.ts`; both have to
 * pass `tests/fixtures/listening.json`. Plain Java, so that this can be tested without a device.
 */
final class ListeningMeter {
    interface Emit { void event(String name, Map<String, Object> params); }
    enum Phase { LOADING, PLAYING, PAUSED, ERROR, ENDED }
    /**
     * IDLE: nothing is wanted from the station, so what follows is a new request. UNTOLD: requested before
     * consent was given, so neither the wait nor its outcome may be reported.
     */
    private enum Status { IDLE, REQUESTED, UNTOLD, STARTED, PAUSED }

    private static final long FIRST_INTERVAL_MS = 60_000;
    private static final long LONGEST_INTERVAL_MS = 10 * 60_000;

    private final Emit emit;
    private Integer station;
    private Status status = Status.IDLE;
    private long requestedAt;
    private long playingSince = -1;
    private long heardMs;
    private boolean hidden;
    private long hiddenMs;
    private long interval = FIRST_INTERVAL_MS;

    ListeningMeter(Emit emit) { this.emit = emit; }

    /** `selected` is null when nothing or something else than a radio station is selected. */
    void update(Integer selected, Phase phase, String error, long now) {
        settle(now);
        if (selected == null ? station != null : !selected.equals(station)) {
            report(selected == null ? "stopped" : "switched");
            station = selected;
            status = Status.IDLE;
            playingSince = -1;
            heardMs = hiddenMs = 0;
            interval = FIRST_INTERVAL_MS;
        }
        if (station == null) return;
        if (status == Status.IDLE && (phase == Phase.LOADING || phase == Phase.PLAYING)) {
            status = Status.REQUESTED;
            requestedAt = now;
            send("radio_request", null, null);
        }
        playingSince = phase == Phase.PLAYING ? now : -1;
        if (phase == Phase.PLAYING) {
            if (status == Status.REQUESTED) send("radio_play", "wait_time", waitBucket(now - requestedAt));
            if (status == Status.PAUSED) send("radio_resume", null, null);
            status = Status.STARTED;
        } else if (phase == Phase.PAUSED) {
            report("paused");
            // Whoever pauses before the first sound has given up. A later attempt waits anew.
            status = status == Status.STARTED || status == Status.PAUSED ? Status.PAUSED : Status.IDLE;
        } else if (phase != Phase.LOADING && status != Status.IDLE) {
            report(phase == Phase.ERROR ? "error" : "ended");
            if (phase == Phase.ERROR && status != Status.UNTOLD) send("radio_error", "error_type", error == null ? "source" : error);
            status = Status.IDLE;
        }
    }

    void tick(long now) {
        settle(now);
        if (heardMs < interval) return;
        report("interval");
        interval = Math.min(2 * interval, LONGEST_INTERVAL_MS);
    }

    /** The app is no longer on the screen: another app, or the screen is off. */
    void hide(long now) {
        settle(now);
        hidden = true;
    }

    void show(long now) {
        settle(now);
        hidden = false;
    }

    void close(long now) {
        settle(now);
        report("page_closed");
    }

    /** Consent was just given or withdrawn: nothing from before may be reported. */
    void forget(long now) {
        settle(now);
        heardMs = hiddenMs = 0;
        interval = FIRST_INTERVAL_MS;
        if (status == Status.REQUESTED) status = Status.UNTOLD;
    }

    private void settle(long now) {
        if (playingSince < 0) return;
        long ms = Math.max(0, now - playingSince);
        heardMs += ms;
        if (hidden) hiddenMs += ms;
        playingSince = now;
    }

    private void report(String end) {
        int seconds = (int) Math.min(3600, heardMs / 1000);
        if (station == null || seconds < 1) return;
        int background = (int) Math.min(seconds, hiddenMs / 1000);
        heardMs -= seconds * 1000L;
        hiddenMs -= background * 1000L;
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("station_id", station);
        params.put("listen_seconds", seconds);
        params.put("background_seconds", background);
        params.put("listen_end", end);
        emit.event("radio_listen", params);
    }

    private void send(String name, String key, String value) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("station_id", station);
        if (key != null) params.put(key, value);
        emit.event(name, params);
    }

    private static String waitBucket(long ms) {
        return ms < 1_000 ? "under_1s" : ms < 3_000 ? "1_3s" : ms < 10_000 ? "3_10s" : "over_10s";
    }
}
