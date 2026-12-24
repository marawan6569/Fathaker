package com.fathaker.app;

import android.content.Context;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Writes down what the real one would have told Firebase. */
final class FirebaseSink implements Analytics.Sink {
    static final List<String> said = new ArrayList<>();

    static Analytics.Sink create(Context context) {
        said.add("created");
        return new FirebaseSink();
    }
    @Override public void setEnabled(boolean enabled) { said.add(enabled ? "on" : "off"); }
    @Override public void log(String name, Map<String, Object> params) { said.add(name + " " + params.get("route")); }
}
