package com.fathaker.app;

import java.util.Scanner;
import java.util.TreeMap;

/** Runs the scenarios of `tests/fixtures/listening.json`, which v2-analytics-unit.mjs passes as lines. */
public final class ListeningScenarios {
    public static void main(String[] args) {
        String input = new Scanner(System.in, "UTF-8").useDelimiter("\\A").next();
        for (String scenario : input.split("\n\n")) {
            ListeningMeter meter = new ListeningMeter((name, params) -> {
                StringBuilder line = new StringBuilder(name);
                new TreeMap<>(params).forEach((key, value) -> line.append(' ').append(key).append('=').append(value));
                System.out.print(line + "\n");
            });
            for (String step : scenario.split("\n")) {
                String[] part = step.split("\t");
                long at = Long.parseLong(part[0]);
                switch (part[1]) {
                    case "update":
                        meter.update(part[2].equals("-") ? null : Integer.valueOf(part[2]),
                            ListeningMeter.Phase.valueOf(part[3].toUpperCase()), part.length > 4 ? part[4] : null, at);
                        break;
                    case "tick": meter.tick(at); break;
                    case "close": meter.close(at); break;
                    case "hide": meter.hide(at); break;
                    case "show": meter.show(at); break;
                    case "forget": meter.forget(at); break;
                    default: throw new IllegalArgumentException(part[1]);
                }
            }
            System.out.print("=\n");
        }
    }
}
