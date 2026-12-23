package com.fathaker.app;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Every event that may leave the app, and every value it can carry. `scripts/android-catalog.mjs` writes the list
 * from `events.ts`, where the events are explained. Plain Java, so that it can be tested without a device.
 */
final class AnalyticsCatalog {
    /**
     * An event with its parameters. `a|b` is a choice, `#9` a number up to 9, `x_#1-9/3` one of x_001 to x_009,
     * `?` the text of a search. The parameters of `*` belong to every event.
     */
    static final String[] EVENTS = {
        "* route=/|/radio/|/radio/station/|/verses/mushaf/|/verses/search/|/verses/mutashabihat/|/library/|/sources/|/privacy/|/other/|/background/ app_mode=browser|installed|android",
        "page_view",
        "app_ready startup_time=under_1s|1_3s|3_10s|over_10s network=online|offline",
        "library_status library=ready|not_ready|unknown",
        "pwa_install",
        "connection_restored offline_time=under_1m|1_10m|10_60m|over_60m",
        "radio_open station_id=station_#0-2147483647/1",
        "radio_favorite station_id=station_#0-2147483647/1 change=added|removed",
        "radio_request station_id=station_#0-2147483647/1",
        "radio_play station_id=station_#0-2147483647/1 wait_time=under_1s|1_3s|3_10s|over_10s",
        "radio_resume station_id=station_#0-2147483647/1",
        "radio_error station_id=station_#0-2147483647/1 error_type=offline|missing|source|interrupted",
        "radio_listen station_id=station_#0-2147483647/1 listen_seconds=#3600 background_seconds=#3600 listen_end=paused|switched|stopped|ended|error|interval|page_closed",
        "mushaf_open reading_mode=printed|flexible",
        "surah_open surah_id=surah_#1-114/3",
        "mushaf_mode reading_mode=printed|flexible",
        "mushaf_immersive immersive=entered|exited",
        "mushaf_reading reading_seconds=#14400 page_turns=0|1|2_5|6_20|over_20 reading_mode=printed|flexible",
        "search search_term=? term_status=sent|withheld|too_long|no_text results=0|1|2_10|11_50|51_200|over_200 match_mode=contains|prefix|suffix|exact match_style=default|imlaei|strict_no_tashkeel|broad_hamza search_scope=text|filters|text_and_filters search_step=first|new_text|new_options|repeated",
        "search_result_open surah_id=surah_#1-114/3 ayah_number=ayah_#1-286/3 selection=first|further|uncounted",
        "mutashabihat_open open_source=search|mushaf surah_id=surah_#1-114/3",
        "bookmark change=added|removed",
        "ayah_favorite change=added|removed",
        "library_install install_kind=first|update install_result=started|completed|network|storage|verification|incompatible",
        "library_action library_action=pause|resume|check_update|verify|rollback|apply_update action_result=done|failed",
    };

    private static final Map<String, Map<String, String>> SPECS = new HashMap<>();
    static {
        for (String line : EVENTS) {
            String[] parts = line.split(" ");
            Map<String, String> specs = new LinkedHashMap<>();
            for (int i = 1; i < parts.length; i++) {
                int at = parts[i].indexOf('=');
                specs.put(parts[i].substring(0, at), parts[i].substring(at + 1));
            }
            SPECS.put(parts[0], specs);
        }
    }

    private static final Pattern LABEL = Pattern.compile("([a-z]+_)#(\\d+)-(\\d+)/(\\d+)");
    private static final Pattern PLAIN = Pattern.compile("[\\p{L}\\p{Nd} .,:;!?'\"()\u060C\u061B\u061F\u00AB\u00BB\u2026-]{1,100}");
    private static final Pattern ADDRESS_OR_NUMBER = Pattern.compile("\\p{L}\\.\\p{L}|\\p{Nd}{4}|(?:\\p{Nd}\\P{Nd}*){5}");

    private AnalyticsCatalog() {}

    /** What is sent for an event, or null unless it is exactly as the list says. */
    static Map<String, Object> check(String name, Map<String, ?> given) {
        Map<String, String> own = "*".equals(name) ? null : SPECS.get(name);
        if (own == null) return null;
        Map<String, String> specs = new LinkedHashMap<>(own);
        specs.putAll(SPECS.get("*"));
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, String> entry : specs.entrySet()) {
            String key = entry.getKey();
            boolean term = "?".equals(entry.getValue());
            if (term && "sent".equals(given.get("term_status")) != given.containsKey(key)) return null;
            if (term && !given.containsKey(key)) continue;
            Object value = value(entry.getValue(), given.get(key));
            if (value == null) return null;
            out.put(key, value);
        }
        return specs.keySet().containsAll(given.keySet()) ? out : null;
    }

    private static Object value(String spec, Object given) {
        if ("?".equals(spec)) {
            String text = given instanceof String ? (String) given : "";
            return PLAIN.matcher(text).matches() && !ADDRESS_OR_NUMBER.matcher(text).find() ? text : null;
        }
        if (spec.startsWith("#")) return number(given, 0, Long.parseLong(spec.substring(1)));
        Matcher label = LABEL.matcher(spec);
        if (!label.matches()) return given instanceof String && ("|" + spec + "|").contains("|" + given + "|") ? given : null;
        // The page sends the finished label, the playback service the number.
        String prefix = label.group(1);
        Object bare = given;
        if (given instanceof String && ((String) given).matches(prefix + "\\d{1,10}")) {
            bare = Long.valueOf(((String) given).substring(prefix.length()));
        }
        Long number = number(bare, Long.parseLong(label.group(2)), Long.parseLong(label.group(3)));
        if (number == null) return null;
        StringBuilder digits = new StringBuilder(String.valueOf(number));
        while (digits.length() < Integer.parseInt(label.group(4))) digits.insert(0, '0');
        String out = prefix + digits;
        return given instanceof String && !out.equals(given) ? null : out;
    }

    private static Long number(Object given, long min, long max) {
        if (!(given instanceof Integer) && !(given instanceof Long)) return null;
        long value = ((Number) given).longValue();
        return value < min || value > max ? null : value;
    }
}
