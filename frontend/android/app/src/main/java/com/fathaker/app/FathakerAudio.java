package com.fathaker.app;

import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import androidx.media3.common.*;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import java.util.ArrayList;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

@CapacitorPlugin(name = "FathakerAudio")
public class FathakerAudio extends Plugin {
    private static final String SAFE_LOCAL_SAMPLE_REGEX = "^/[a-zA-Z0-9._-]+\\.(wav|mp3|ogg|m4a)$";
    private ListenableFuture<MediaController> connection;
    private MediaController player;
    private boolean destroyed;
    private final AtomicLong selectSequence = new AtomicLong();
    private final Player.Listener events = new Player.Listener() {
        @Override public void onEvents(Player p, Player.Events events) {
            notifyListeners("state", snapshot(p));
        }
    };

    private JSObject snapshot(Player p) {
        JSObject result = new JSObject();
        MediaItem item = p == null ? null : p.getCurrentMediaItem();
        if (item == null) return result;
        MediaMetadata meta = item.mediaMetadata;
        result.put("key", item.mediaId);
        result.put("title", meta.title == null ? "" : String.valueOf(meta.title));
        if (meta.extras != null) {
            result.put("mode", meta.extras.getString("mode"));
            result.put("artwork", meta.extras.getString("artwork"));
        }
        result.put("position", Math.max(0, p.getCurrentPosition()) / 1000.0);
        if (p.getDuration() >= 0) result.put("duration", p.getDuration() / 1000.0);
        result.put("volume", p.getVolume());
        result.put("queueIndex", p.getCurrentMediaItemIndex());
        result.put("queueLength", p.getMediaItemCount());
        result.put("hasNext", p.hasNextMediaItem());
        result.put("hasPrevious", p.hasPreviousMediaItem());
        String phase = "paused";
        if (p.getPlayerError() != null) phase = "failed";
        else if (p.getPlaybackState() == Player.STATE_ENDED) phase = "ended";
        else if (p.isPlaying()) phase = "playing";
        else if (p.getPlayWhenReady()) {
            phase = p.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE
                ? "buffering" : "interrupted";
        }
        result.put("phase", phase);
        return result;
    }

    private ArrayList<MediaItem> buildMediaItems(JSArray tracks, long expectedSeq) throws Exception {
        if (tracks == null || tracks.length() == 0) {
            throw new IllegalArgumentException("Missing tracks");
        }
        ArrayList<MediaItem> items = new ArrayList<>(tracks.length());
        for (int i = 0; i < tracks.length(); i++) {
            if (expectedSeq != selectSequence.get()) return null;
            JSONObject track = tracks.getJSONObject(i);
            String rawUrl = track.getString("url");
            Uri uri = Uri.parse(rawUrl);
            String mode = track.getString("mode");
            boolean allowedLocalSample = "sample".equals(mode) && rawUrl.matches(SAFE_LOCAL_SAMPLE_REGEX);
            boolean allowedLoopbackDebug = BuildConfig.DEBUG
                && "http".equals(uri.getScheme())
                && "127.0.0.1".equals(uri.getHost());
            if (allowedLocalSample) {
                uri = Uri.parse("asset:///public" + rawUrl);
            } else if (!allowedLoopbackDebug && (!"https".equals(uri.getScheme()) || uri.getHost() == null)) {
                throw new IllegalArgumentException("Unsupported media URL");
            }
            Bundle extras = new Bundle();
            extras.putString("mode", mode);
            extras.putString("artwork", track.optString("artwork"));
            String title = track.getString("title");
            String artist = track.optString("artist", "فذكر");
            MediaMetadata.Builder builder = new MediaMetadata.Builder()
                .setTitle(title)
                .setDisplayTitle(title)
                .setArtist(artist.isEmpty() ? "فذكر" : artist)
                .setAlbumTitle("فذكر")
                .setIsPlayable(true)
                .setExtras(extras);
            PlaybackArtwork.apply(getContext(), builder, track.optString("artwork"));
            MediaMetadata meta = builder.build();
            items.add(new MediaItem.Builder()
                .setMediaId(track.getString("key"))
                .setUri(uri)
                .setMediaMetadata(meta)
                .build());
        }
        return items;
    }

    @PluginMethod public void command(PluginCall call) {
        String action = call.getString("action", "snapshot");
        final long expectedSeq;
        final ArrayList<MediaItem> preparedItems;
        final int repeatMode;
        if ("select".equals(action)) {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).ensureNotificationPermissionIfNeeded();
            }
            expectedSeq = selectSequence.incrementAndGet();
            try {
                JSArray tracks = call.getArray("tracks");
                if (tracks == null || tracks.length() == 0)
                    throw new IllegalArgumentException("Missing tracks");
                boolean singleSample = tracks.length() == 1
                    && "sample".equals(tracks.getJSONObject(0).getString("mode"));
                repeatMode = singleSample ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF;
                preparedItems = buildMediaItems(tracks, expectedSeq);
            } catch (Exception error) {
                call.reject("Native playback unavailable", error);
                return;
            }
        } else if ("append".equals(action)) {
            expectedSeq = selectSequence.get();
            repeatMode = Player.REPEAT_MODE_OFF;
            try {
                preparedItems = buildMediaItems(call.getArray("tracks"), expectedSeq);
            } catch (Exception error) {
                call.reject("Native playback unavailable", error);
                return;
            }
        } else {
            if ("stop".equals(action)) selectSequence.incrementAndGet();
            expectedSeq = -1L;
            preparedItems = null;
            repeatMode = Player.REPEAT_MODE_OFF;
        }
        Executor main = ContextCompat.getMainExecutor(getContext());
        main.execute(() -> {
            if (destroyed) { call.reject("Activity closed"); return; }
            if (("select".equals(action) || "append".equals(action)) &&
                (preparedItems == null || expectedSeq != selectSequence.get())) {
                call.resolve(snapshot(player));
                return;
            }
            if (player != null && !player.isConnected()) disconnect();
            if (connection == null) {
                if (!PlaybackService.running && !action.equals("select")) { call.resolve(new JSObject()); return; }
                SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
                connection = new MediaController.Builder(getContext(), token).buildAsync();
            }
            ListenableFuture<MediaController> pending = connection;
            pending.addListener(() -> {
                try {
                    if (destroyed || pending != connection) { call.reject("Controller closed"); return; }
                    if (player == null) {
                        player = pending.get();
                        player.addListener(events);
                    }
                    apply(action, call, preparedItems, repeatMode, expectedSeq);
                } catch (Exception error) {
                    if (player == null) disconnect();
                    call.reject("Native playback unavailable", error);
                }
            }, main);
        });
    }

    private void apply(String action, PluginCall call, ArrayList<MediaItem> items, int repeatMode, long expectedSeq) {
        switch (action) {
            case "select":
                if (items != null && expectedSeq == selectSequence.get()) {
                    player.setMediaItems(items);
                    player.setRepeatMode(repeatMode);
                    player.prepare();
                    player.play();
                }
                break;
            case "append":
                if (items != null && expectedSeq == selectSequence.get() && player.getMediaItemCount() > 0) {
                    player.addMediaItems(items);
                }
                break;
            case "play":
                if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekToDefaultPosition();
                player.play();
                break;
            case "pause":
                player.pause();
                break;
            case "seek": {
                double seconds = call.getDouble("value", 0.0);
                if (Double.isFinite(seconds)) {
                    long posMs = Math.max(0L, Math.round(seconds * 1000.0));
                    long durMs = player.getDuration();
                    if (durMs > 0 && posMs > durMs) posMs = durMs;
                    player.seekTo(posMs);
                }
                break;
            }
            case "next":
                if (player.hasNextMediaItem()) {
                    player.seekToNextMediaItem();
                    if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
                }
                break;
            case "previous":
                if (player.hasPreviousMediaItem()) {
                    player.seekToPreviousMediaItem();
                    if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
                } else {
                    player.seekTo(0L);
                }
                break;
            case "volume":
                player.setVolume(call.getFloat("value", 1f));
                break;
            case "stop":
                player.stop();
                player.clearMediaItems();
                disconnect();
                getContext().stopService(new Intent(getContext(), PlaybackService.class));
                break;
            case "snapshot":
                break;
            default:
                throw new IllegalArgumentException("Unknown action");
        }
        call.resolve(snapshot(player));
    }

    private void disconnect() {
        if (player != null) player.removeListener(events);
        if (connection != null) MediaController.releaseFuture(connection);
        connection = null;
        player = null;
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        if (getActivity() != null) {
            getActivity().runOnUiThread(this::disconnect);
        }
    }
}
