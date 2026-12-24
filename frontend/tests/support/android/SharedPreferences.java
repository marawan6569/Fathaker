package android.content;

import java.util.HashMap;
import java.util.Map;

public class SharedPreferences {
    private Map<String, Object> memory = new HashMap<>(Context.disk);

    public boolean getBoolean(String key, boolean otherwise) { return (boolean) memory.getOrDefault(key, otherwise); }
    public int getInt(String key, int otherwise) { return (int) memory.getOrDefault(key, otherwise); }
    public Editor edit() { return new Editor(); }

    public class Editor {
        private final Map<String, Object> next = new HashMap<>(memory);
        public Editor putBoolean(String key, boolean value) { next.put(key, value); return this; }
        public Editor putInt(String key, int value) { next.put(key, value); return this; }
        public Editor remove(String key) { next.remove(key); return this; }
        public Editor clear() { next.clear(); return this; }
        public void apply() { commit(); }
        /** The memory changes even if the disk fails. */
        public boolean commit() {
            memory = next;
            if (!Context.diskFails) Context.disk = new HashMap<>(next);
            return !Context.diskFails;
        }
    }
}
