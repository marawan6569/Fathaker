package com.fathaker.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/** Events and the choice of the web page. Only registered in a build with analytics. */
@CapacitorPlugin(name = "FathakerAnalytics")
public class FathakerAnalytics extends Plugin {
    @PluginMethod public void consent(PluginCall call) {
        Analytics.consent(
            getContext(),
            Boolean.TRUE.equals(call.getBoolean("granted", false)),
            Boolean.TRUE.equals(call.getBoolean("chosen", false)),
            call.getInt("contract", 0),
            call.getString("route", "/other/"),
            (granted, saved) -> call.resolve(new JSObject().put("granted", granted).put("saved", saved))
        );
    }

    @PluginMethod public void log(PluginCall call) {
        Map<String, Object> params = new LinkedHashMap<>();
        JSObject given = call.getObject("params", new JSObject());
        for (Iterator<String> keys = given.keys(); keys.hasNext(); ) {
            String key = keys.next();
            params.put(key, given.opt(key));
        }
        Analytics.log(getContext(), call.getString("name", ""), params);
        call.resolve();
    }
}
