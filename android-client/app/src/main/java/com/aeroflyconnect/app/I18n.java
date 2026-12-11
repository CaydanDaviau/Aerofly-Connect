package com.aeroflyconnect.app;

import android.content.Context;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/** Spanish / German UI text: lookup by the English string (assets/i18n_<lang>.json). A missing entry falls back to English. */
final class I18n {
    private static final Map<String, Map<String, String>> CACHE = new HashMap<>();

    private I18n() { }

    static synchronized String tr(Context c, String lang, String en) {
        Map<String, String> m = CACHE.get(lang);
        if (m == null) { m = load(c, lang); CACHE.put(lang, m); }
        String v = m.get(en);
        return v != null ? v : en;
    }

    private static Map<String, String> load(Context c, String lang) {
        Map<String, String> m = new HashMap<>();
        try (InputStream in = c.getApplicationContext().getAssets().open("i18n_" + lang + ".json")) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] b = new byte[8192]; int n;
            while ((n = in.read(b)) > 0) bo.write(b, 0, n);
            JSONObject o = new JSONObject(bo.toString("UTF-8"));
            for (Iterator<String> it = o.keys(); it.hasNext(); ) { String k = it.next(); m.put(k, o.getString(k)); }
        } catch (Exception e) { /* no table: English */ }
        return m;
    }
}
