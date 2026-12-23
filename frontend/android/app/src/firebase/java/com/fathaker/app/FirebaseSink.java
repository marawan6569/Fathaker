package com.fathaker.app;

import android.content.Context;
import android.os.Bundle;
import com.google.firebase.FirebaseApp;
import com.google.firebase.analytics.FirebaseAnalytics;
import com.google.firebase.analytics.FirebaseAnalytics.ConsentStatus;
import com.google.firebase.analytics.FirebaseAnalytics.ConsentType;
import java.util.EnumMap;
import java.util.Map;

/**
 * Google Analytics for Firebase. Compiled only into a staging or production build (`app/build.gradle`), and
 * created only after the user has agreed: the manifest of this source set removes Firebase's own start.
 */
final class FirebaseSink implements Analytics.Sink {
    private final FirebaseAnalytics firebase;

    private FirebaseSink(FirebaseAnalytics firebase) { this.firebase = firebase; }

    static Analytics.Sink create(Context context) {
        if (FirebaseApp.initializeApp(context) == null) throw new IllegalStateException("No Firebase configuration");
        return new FirebaseSink(FirebaseAnalytics.getInstance(context));
    }

    @Override public void setEnabled(boolean enabled) {
        Map<ConsentType, ConsentStatus> consent = new EnumMap<>(ConsentType.class);
        consent.put(ConsentType.ANALYTICS_STORAGE, enabled ? ConsentStatus.GRANTED : ConsentStatus.DENIED);
        consent.put(ConsentType.AD_STORAGE, ConsentStatus.DENIED);
        consent.put(ConsentType.AD_USER_DATA, ConsentStatus.DENIED);
        consent.put(ConsentType.AD_PERSONALIZATION, ConsentStatus.DENIED);
        firebase.setConsent(consent);
        firebase.setAnalyticsCollectionEnabled(enabled);
        if (!enabled) firebase.resetAnalyticsData(); // with the events that were not sent yet, and the identifier
    }

    @Override public void log(String name, Map<String, Object> params) {
        Bundle bundle = new Bundle();
        for (Map.Entry<String, Object> entry : params.entrySet()) {
            if (entry.getValue() instanceof Long) bundle.putLong(entry.getKey(), (Long) entry.getValue());
            else bundle.putString(entry.getKey(), String.valueOf(entry.getValue()));
        }
        if ("page_view".equals(name)) {
            // What a page is on the website, a screen is in an app.
            Bundle screen = new Bundle();
            screen.putString(FirebaseAnalytics.Param.SCREEN_NAME, bundle.getString("route"));
            screen.putString(FirebaseAnalytics.Param.SCREEN_CLASS, "MainActivity");
            firebase.logEvent(FirebaseAnalytics.Event.SCREEN_VIEW, screen);
        } else {
            firebase.logEvent(name, bundle);
        }
    }
}
