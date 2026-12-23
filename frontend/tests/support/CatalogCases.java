package com.fathaker.app;

import java.io.PrintStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Scanner;
import java.util.TreeMap;

/** Checks the events that v2-analytics-unit.mjs passes as lines: name, then keys and values. `#1` is a number. */
public final class CatalogCases {
    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        for (String event : new Scanner(System.in, "UTF-8").useDelimiter("\\A").next().split("\n")) {
            String[] part = event.split("\t", -1);
            Map<String, Object> params = new LinkedHashMap<>();
            for (int i = 1; i < part.length; i += 2) {
                params.put(part[i], part[i + 1].startsWith("#") ? (Object) Long.valueOf(part[i + 1].substring(1)) : part[i + 1]);
            }
            Map<String, Object> sent = AnalyticsCatalog.check(part[0], params);
            StringBuilder line = new StringBuilder(sent == null ? "null" : "sent");
            if (sent != null) new TreeMap<>(sent).forEach((key, value) -> line.append(' ').append(key).append('=').append(value));
            out.print(line + "\n");
        }
    }
}
