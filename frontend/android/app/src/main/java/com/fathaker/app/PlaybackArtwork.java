package com.fathaker.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import androidx.core.content.ContextCompat;
import androidx.media3.common.MediaMetadata;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;

final class PlaybackArtwork {
    private static final Object FALLBACK_LOCK = new Object();
    private static final ConcurrentHashMap<String, Boolean> VALID_ASSETS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Uri> FALLBACK_URIS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, byte[]> FALLBACK_BYTES = new ConcurrentHashMap<>();

    private PlaybackArtwork() {}

    static void apply(Context context, MediaMetadata.Builder metadata, String source) {
        // The private station catalog packages trusted, same-origin images inside the APK.
        if (source != null && source.matches("/local-media/[0-9]+-(thumb|artwork)\\.webp")) {
            String large = source.replace("-thumb.webp", "-artwork.webp");
            if (useAsset(context, metadata, large)) return;
            if (!source.equals(large) && useAsset(context, metadata, source)) return;
        }
        applyFallback(context, metadata);
    }

    private static void applyFallback(Context context, MediaMetadata.Builder metadata) {
        int surface = ContextCompat.getColor(context, R.color.launch_surface);
        int ink = ContextCompat.getColor(context, R.color.brand_ink);
        int accent = ContextCompat.getColor(context, R.color.brand_accent);
        String key = String.format(Locale.US, "%08x-%08x-%08x", surface, ink, accent);

        Uri cachedUri = FALLBACK_URIS.get(key);
        if (cachedUri != null && cachedUri.getPath() != null && new File(cachedUri.getPath()).isFile()) {
            metadata.setArtworkUri(cachedUri);
            return;
        }

        synchronized (FALLBACK_LOCK) {
            cachedUri = FALLBACK_URIS.get(key);
            if (cachedUri != null && cachedUri.getPath() != null && new File(cachedUri.getPath()).isFile()) {
                metadata.setArtworkUri(cachedUri);
                return;
            }
            File target = new File(context.getCacheDir(), "fallback-artwork-" + key + ".png");
            if (target.isFile() && target.length() > 0) {
                Uri uri = Uri.fromFile(target);
                FALLBACK_URIS.put(key, uri);
                metadata.setArtworkUri(uri);
                return;
            }
            byte[] png = FALLBACK_BYTES.get(key);
            if (png == null) png = renderFallbackPng(context, surface);
            File temp = null;
            try {
                temp = File.createTempFile("fallback-artwork-", ".tmp", context.getCacheDir());
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    out.write(png);
                }
                if (temp.renameTo(target) || (target.isFile() && target.length() > 0)) {
                    Uri uri = Uri.fromFile(target);
                    FALLBACK_URIS.put(key, uri);
                    FALLBACK_BYTES.remove(key);
                    metadata.setArtworkUri(uri);
                    return;
                }
            } catch (IOException ignored) {
                // Fall back to in-memory cached PNG bytes if cacheDir is unavailable.
            } finally {
                if (temp != null && temp.exists()) temp.delete();
            }
            FALLBACK_BYTES.put(key, png);
            metadata.setArtworkData(png, MediaMetadata.PICTURE_TYPE_FRONT_COVER);
        }
    }

    private static byte[] renderFallbackPng(Context context, int surface) {
        // Resolve the same day/night brand resources as launch, on an opaque square cover.
        Bitmap cover = Bitmap.createBitmap(384, 384, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(cover);
        canvas.drawColor(surface);
        Drawable mark = ContextCompat.getDrawable(context, R.drawable.launch_mark);
        if (mark != null) {
            mark.setBounds(0, 0, 384, 384);
            mark.draw(canvas);
        }
        ByteArrayOutputStream encoded = new ByteArrayOutputStream();
        cover.compress(Bitmap.CompressFormat.PNG, 100, encoded);
        cover.recycle();
        return encoded.toByteArray();
    }

    private static boolean useAsset(Context context, MediaMetadata.Builder metadata, String path) {
        String asset = "public" + path;
        Boolean cached = VALID_ASSETS.get(asset);
        if (cached != null) {
            if (!cached) return false;
            metadata.setArtworkUri(Uri.parse("asset:///" + asset));
            return true;
        }
        try (InputStream input = context.getAssets().open(asset)) {
            BitmapFactory.Options check = new BitmapFactory.Options();
            check.inSampleSize = 8;
            Bitmap probe = BitmapFactory.decodeStream(input, null, check);
            if (probe == null) {
                VALID_ASSETS.put(asset, Boolean.FALSE);
                return false;
            }
            probe.recycle();
            VALID_ASSETS.put(asset, Boolean.TRUE);
            metadata.setArtworkUri(Uri.parse("asset:///" + asset));
            return true;
        } catch (IOException missing) {
            VALID_ASSETS.put(asset, Boolean.FALSE);
            return false;
        }
    }
}
