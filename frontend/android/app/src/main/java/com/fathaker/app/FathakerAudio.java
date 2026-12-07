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
import org.json.JSONObject;

@CapacitorPlugin(name = "FathakerAudio")
public class FathakerAudio extends Plugin {
    private ListenableFuture<MediaController> connection;
    private MediaController player;
    private boolean destroyed;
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
        result.put("key",item.mediaId);
        result.put("title",String.valueOf(meta.title));
        result.put("mode",meta.extras.getString("mode"));
        result.put("artwork",meta.extras.getString("artwork"));
        result.put("position",Math.max(0,p.getCurrentPosition()) / 1000.0);
        if (p.getDuration() >= 0) result.put("duration",p.getDuration() / 1000.0);
        result.put("volume",p.getVolume());
        String phase = "paused";
        if (p.getPlayerError() != null) phase = "failed";
        else if (p.getPlaybackState() == Player.STATE_ENDED) phase = "ended";
        else if (p.isPlaying()) phase = "playing";
        else if (p.getPlayWhenReady()) phase = p.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE ? "buffering" : "interrupted";
        result.put("phase",phase);
        return result;
    }

    @PluginMethod public void command(PluginCall call) {
        Executor main = ContextCompat.getMainExecutor(getContext());
        main.execute(() -> {
            String action = call.getString("action", "snapshot");
            if (destroyed) { call.reject("Activity closed"); return; }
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
                    apply(action, call);
                } catch (Exception error) {
                    if (player == null) disconnect();
                    call.reject("Native playback unavailable", error);
                }
            }, main);
        });
    }

    private void apply(String action, PluginCall call) throws Exception {
        switch (action) {
            case "select":
                JSArray tracks = call.getArray("tracks");
                ArrayList<MediaItem> items = new ArrayList<>();
                for (int i = 0; i < tracks.length(); i++) {
                    JSONObject track = tracks.getJSONObject(i);
                    Uri uri = Uri.parse(track.getString("url"));
                    String mode = track.getString("mode");
                    if (mode.equals("sample") && "/tone.wav".equals(uri.toString()))
                        uri = Uri.parse("asset:///public/tone.wav");
                    else if (!"https".equals(uri.getScheme()) || uri.getHost() == null)
                        throw new IllegalArgumentException("Unsupported media URL");
                    Bundle extras = new Bundle();
                    extras.putString("mode",mode);
                    extras.putString("artwork",track.optString("artwork"));
                    MediaMetadata.Builder builder = new MediaMetadata.Builder().setTitle(track.getString("title")).setExtras(extras);
                    PlaybackArtwork.apply(getContext(), builder, track.optString("artwork"));
                    MediaMetadata meta = builder.build();
                    items.add(new MediaItem.Builder().setMediaId(track.getString("key")).setUri(uri).setMediaMetadata(meta).build());
                }
                player.setMediaItems(items);
                player.setRepeatMode("sample".equals(tracks.getJSONObject(0).getString("mode")) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
                player.prepare(); player.play(); break;
            case "play":
                if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekToDefaultPosition();
                player.play(); break;
            case "pause": player.pause(); break;
            case "volume": player.setVolume(call.getFloat("value",1f)); break;
            case "stop":
                player.stop(); player.clearMediaItems(); disconnect();
                getContext().stopService(new Intent(getContext(),PlaybackService.class));
                break;
            case "snapshot": break;
            default: throw new IllegalArgumentException("Unknown action");
        }
        call.resolve(snapshot(player));
    }
    private void disconnect() {
        if (player != null) player.removeListener(events);
        if (connection != null) MediaController.releaseFuture(connection);
        connection = null; player = null;
    }
    @Override protected void handleOnDestroy() {
        destroyed = true;
        getActivity().runOnUiThread(this::disconnect);
    }
}
