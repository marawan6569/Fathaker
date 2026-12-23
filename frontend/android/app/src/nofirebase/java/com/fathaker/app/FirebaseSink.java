package com.fathaker.app;

import android.content.Context;

/** Builds without Firebase. The other class of this name is in `src/firebase`. */
final class FirebaseSink {
    private FirebaseSink() {}

    static Analytics.Sink create(Context context) {
        throw new IllegalStateException("This build has no Firebase");
    }
}
