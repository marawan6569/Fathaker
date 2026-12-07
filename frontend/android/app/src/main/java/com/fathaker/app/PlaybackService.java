package com.fathaker.app;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.Looper;
import androidx.media3.common.MediaItem;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

public class PlaybackService extends MediaSessionService {
    static boolean running;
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
                    !"sample".equals(current.mediaMetadata.extras.getString("mode"))) player.pause();
            });
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        ExoPlayer player = new ExoPlayer.Builder(this).build();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        player.setHandleAudioBecomingNoisy(true);
        session = new MediaSession.Builder(this, player).build();
        connectivity = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        connectivity.registerNetworkCallback(new NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), network);
        running = true;
    }
    @Override public MediaSession onGetSession(MediaSession.ControllerInfo client) { return session; }
    @Override public void onDestroy() {
        running = false;
        connectivity.unregisterNetworkCallback(network);
        main.removeCallbacksAndMessages(null);
        if (session != null) {
            Player player = session.getPlayer();
            session.release();
            player.release();
        }
        super.onDestroy();
    }
}
