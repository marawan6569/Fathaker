package android.util;

public class Log {
    public static int d(String tag, String text) { return 0; }
    public static int w(String tag, String text) { return 0; }
    public static int w(String tag, String text, Throwable error) { throw new AssertionError(error); }
}
