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
import java.io.IOException;
import java.io.InputStream;

final class PlaybackArtwork {
    private PlaybackArtwork() {}

    static void apply(Context context, MediaMetadata.Builder metadata, String source) {
        // The private station catalog packages trusted, same-origin images inside the APK.
        if (source.matches("/local-media/[0-9]+-(thumb|artwork)\\.webp")) {
            String large = source.replace("-thumb.webp", "-artwork.webp");
            if (useAsset(context, metadata, large)) return;
            if (!source.equals(large) && useAsset(context, metadata, source)) return;
        }
        // Resolve the same day/night brand resources as launch, on an opaque square cover.
        Bitmap cover = Bitmap.createBitmap(384, 384, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(cover);
        canvas.drawColor(ContextCompat.getColor(context, R.color.launch_surface));
        Drawable mark = ContextCompat.getDrawable(context, R.drawable.launch_mark);
        mark.setBounds(0, 0, 384, 384);
        mark.draw(canvas);
        ByteArrayOutputStream encoded = new ByteArrayOutputStream();
        cover.compress(Bitmap.CompressFormat.PNG, 100, encoded);
        cover.recycle();
        metadata.setArtworkData(encoded.toByteArray(), MediaMetadata.PICTURE_TYPE_FRONT_COVER);
    }

    private static boolean useAsset(Context context, MediaMetadata.Builder metadata, String path) {
        String asset = "public" + path;
        try (InputStream input = context.getAssets().open(asset)) {
            BitmapFactory.Options check = new BitmapFactory.Options();
            check.inSampleSize = 8;
            Bitmap probe = BitmapFactory.decodeStream(input, null, check);
            if (probe == null) return false;
            probe.recycle();
            metadata.setArtworkUri(Uri.parse("asset:///" + asset));
            return true;
        } catch (IOException missing) {
            return false;
        }
    }
}
