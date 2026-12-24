package com.fathaker.app;

import android.content.Context;
import java.lang.reflect.Field;
import java.util.Map;
import java.util.Scanner;

/**
 * Runs `Analytics.java` through the steps that v2-analytics-unit.mjs passes, a case on each line, and prints after
 * each what Firebase was told. `page:` is what the page says: granted, chosen or refused, or the contract it means.
 */
public final class ConsentCases {
    private static final Context CONTEXT = new Context();

    /** Android starts a process with fresh classes. */
    private static void newProcess() throws Exception {
        for (Field field : Analytics.class.getDeclaredFields()) {
            if (java.lang.reflect.Modifier.isFinal(field.getModifiers())) continue;
            field.setAccessible(true);
            field.set(null, field.getType() == boolean.class ? (Object) false : field.getName().equals("route") ? "/background/" : null);
        }
        Context.newProcess();
    }

    private static void page(boolean granted, boolean chosen, int contract) {
        Analytics.consent(CONTEXT, granted, chosen, contract, "/", (allowed, saved) ->
            FirebaseSink.said.add("(" + (allowed ? "allowed" : "not allowed") + (saved ? "" : ", not saved") + ")"));
    }

    private static void step(String step) throws Exception {
        switch (step) {
            case "start": newProcess(); break;
            case "disk fails": Context.diskFails = true; break;
            case "disk works": Context.diskFails = false; break;
            case "stored": Context.disk.put("granted", true); Context.disk.put("contract", Analytics.CONSENT_CONTRACT); break;
            case "stored earlier contract": Context.disk.put("granted", true); Context.disk.put("contract", Analytics.CONSENT_CONTRACT - 1); break;
            case "page granted": page(true, false, Analytics.CONSENT_CONTRACT); break;
            case "page chosen": page(true, true, Analytics.CONSENT_CONTRACT); break;
            case "page chosen other contract": page(true, true, Analytics.CONSENT_CONTRACT + 1); break;
            case "page refused": page(false, true, Analytics.CONSENT_CONTRACT); break;
            case "page unanswered": page(false, false, Analytics.CONSENT_CONTRACT); break;
            case "front": Analytics.setInFront(true); break;
            case "back": Analytics.setInFront(false); break;
            case "view": Analytics.log(CONTEXT, "page_view", Map.of("route", "/radio/", "app_mode", "android")); break;
            case "radio": Analytics.logPlayback(CONTEXT, "radio_request", Map.of("station_id", 1)); break;
            case "stored?": FirebaseSink.said.add(Context.disk.containsKey("granted") ? "grant" : Context.disk.isEmpty() ? "nothing" : String.join(" ", Context.disk.keySet())); break;
            default: throw new IllegalArgumentException(step);
        }
    }

    public static void main(String[] args) throws Exception {
        for (String line : new Scanner(System.in, "UTF-8").useDelimiter("\\A").next().split("\n")) {
            Context.disk.clear();
            Context.diskFails = false;
            newProcess();
            FirebaseSink.said.clear();
            for (String step : line.split("; ")) step(step);
            System.out.println(String.join("; ", FirebaseSink.said));
        }
    }
}
