package com.fathaker.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class PlaybackService extends MediaSessionService {
    static volatile boolean running;
    private MediaSession session;

    private ConnectivityManager connectivity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override public void onLost(Network lost) {
            main.post(() -> {
                if (session == null || connectivity.getActiveNetwork() != null) return;
                Player player = session.getPlayer();
                MediaItem current = player.getCurrentMediaItem();
                if (current != null && current.mediaMetadata.extras != null &&
                    !"sample".equals(current.mediaMetadata.extras.getString("mode"))) {
                    player.pause();
                }
            });
        }
    };

    /**
     * Usage statistics, if the build has them and the user agreed. Measured here and not in the web page,
     * which Android may suspend or destroy while the radio plays on. It only listens to the player.
     */
    private ListeningMeter meter;
    private static final Pattern RADIO_KEY = Pattern.compile("radio-(\\d{1,10})");
    private static final long TICK_MS = 15_000;
    private boolean ticking;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            meter.tick(SystemClock.elapsedRealtime());
            ticking = session != null && session.getPlayer().isPlaying();
            if (ticking) main.postDelayed(this, TICK_MS);
        }
    };

    private void measure(ExoPlayer player) {
        meter = new ListeningMeter((name, params) -> Analytics.logPlayback(this, name, params));
        Analytics.onConsent = () -> meter.forget(SystemClock.elapsedRealtime());
        Analytics.onVisibility = () -> {
            if (Analytics.visible()) meter.show(SystemClock.elapsedRealtime());
            else meter.hide(SystemClock.elapsedRealtime());
        };
        Analytics.onVisibility.run();
        player.addListener(new Player.Listener() {
            @Override public void onEvents(Player p, Player.Events events) {
                MediaItem item = p.getCurrentMediaItem();
                Matcher radio = item == null ? null : RADIO_KEY.matcher(item.mediaId);
                boolean suppressed = p.getPlaybackSuppressionReason() != Player.PLAYBACK_SUPPRESSION_REASON_NONE;
                ListeningMeter.Phase phase =
                    p.getPlayerError() != null ? ListeningMeter.Phase.ERROR
                    : p.getPlaybackState() == Player.STATE_ENDED ? ListeningMeter.Phase.ENDED
                    : p.isPlaying() ? ListeningMeter.Phase.PLAYING
                    : p.getPlayWhenReady() && !suppressed ? ListeningMeter.Phase.LOADING
                    : ListeningMeter.Phase.PAUSED;
                boolean offline = connectivity != null && connectivity.getActiveNetwork() == null;
                long station = radio != null && radio.matches() ? Long.parseLong(radio.group(1)) : -1;
                meter.update(station >= 0 && station <= Integer.MAX_VALUE ? (Integer) (int) station : null, phase,
                    offline ? "offline" : "source", SystemClock.elapsedRealtime());
                // Not restarted by later events: a stream can send them more often than the timer needs.
                if (phase == ListeningMeter.Phase.PLAYING && !ticking) ticking = main.postDelayed(tick, TICK_MS);
            }
        });
    }

    @Override public void onCreate() {
        super.onCreate();
        ExoPlayer player = new ExoPlayer.Builder(this).build();
        player.setAudioAttributes(
            new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build(),
            true
        );
        player.setHandleAudioBecomingNoisy(true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);

        Intent launchIntent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent sessionActivity = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        session = new MediaSession.Builder(this, player)
            .setSessionActivity(sessionActivity)
            .build();

        connectivity = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (connectivity != null) {
            connectivity.registerNetworkCallback(
                new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build(),
                network
            );
        }
        if (Analytics.AVAILABLE) measure(player);
        running = true;
    }

    @Override public MediaSession onGetSession(MediaSession.ControllerInfo client) {
        return session;
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        Player player = session == null ? null : session.getPlayer();
        if (player == null
            || !player.getPlayWhenReady()
            || player.getMediaItemCount() == 0
            || player.getPlaybackState() == Player.STATE_ENDED) {
            stopSelf();
        }
    }

    @Override public void onDestroy() {
        running = false;
        if (connectivity != null) {
            try { connectivity.unregisterNetworkCallback(network); } catch (Exception ignored) {}
        }
        main.removeCallbacksAndMessages(null);
        if (meter != null) {
            Analytics.onConsent = Analytics.onVisibility = null;
            meter.close(SystemClock.elapsedRealtime());
        }
        if (session != null) {
            Player player = session.getPlayer();
            session.release();
            player.release();
            session = null;
        }
        super.onDestroy();
    }
}
