package android.content;

import java.util.HashMap;
import java.util.Map;

/** Just enough of Android for `Analytics.java`: a store with a memory and a disk, of which the disk can fail. */
public class Context {
    public static final int MODE_PRIVATE = 0;
    public static Map<String, Object> disk = new HashMap<>();
    public static boolean diskFails;
    private static SharedPreferences open;

    /** Android keeps one copy in memory for the life of the process. */
    public static void newProcess() { open = null; }
    public Context getApplicationContext() { return this; }
    public SharedPreferences getSharedPreferences(String name, int mode) { return open == null ? open = new SharedPreferences() : open; }
    public boolean deleteSharedPreferences(String name) {
        open = null;
        if (!diskFails) disk.clear();
        return !diskFails;
    }
}
