package com.aeroflyconnect.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/**
 * SimBrief import: fetches the pilot's latest OFP from the public fetcher (no API key) and fills the Flight card.
 * The route (fix list) is kept in the preferences and uploaded once after Start, only if dep/arr still match.
 */
final class SimBrief {
    private SimBrief() {}

    static final int MAX_POINTS = 150;

    /** Parsed plan. error != null means nothing usable (see ERR_* codes). */
    static final class Plan {
        String error;
        String callsign = "", dep = "", arr = "", depRwy = "", arrRwy = "", model = "", reg = "", cruise = "", route = "", sid = "", star = "";
        JSONObject load;   // fuel and weights (display only)
        JSONArray points = new JSONArray();   // [[lat, lon, alt_ft, ident, flag], ...]  flag "S" = SID fix, "A" = STAR fix, "" = other
    }

    static final String ERR_NET = "net", ERR_USER = "user", ERR_NOPLAN = "noplan", ERR_BAD = "bad";

    interface Cb { void done(Plan p); }

    /** Fetches on a background thread; cb runs on that thread (post to the UI yourself). */
    static void fetch(final String userOrId, final Cb cb) {
        new Thread(new Runnable() {
            @Override public void run() {
                Plan p;
                try { p = parse(download(userOrId)); }
                catch (Exception e) { p = new Plan(); p.error = ERR_NET; }
                cb.done(p);
            }
        }).start();
    }

    private static String download(String u) throws Exception {
        u = u.trim();
        String q = u.matches("\\d+") ? "userid=" + u : "username=" + URLEncoder.encode(u, "UTF-8");
        HttpURLConnection c = (HttpURLConnection) new URL("https://www.simbrief.com/api/xml.fetcher.php?" + q + "&json=1").openConnection();
        try {
            c.setConnectTimeout(8000);
            c.setReadTimeout(15000);
            int code = c.getResponseCode();
            InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] b = new byte[8192];
                int n;
                while ((n = in.read(b)) > 0 && out.size() < 4_000_000) out.write(b, 0, n);
                in.close();
            }
            return out.toString("UTF-8");
        } finally {
            c.disconnect();
        }
    }

    static Plan parse(String json) {
        Plan p = new Plan();
        try {
            JSONObject o = new JSONObject(json);
            JSONObject fetch = o.optJSONObject("fetch");
            String st = fetch == null ? "" : fetch.optString("status", "");
            if (!st.isEmpty() && !st.toLowerCase().startsWith("success")) {
                String l = st.toLowerCase();
                p.error = l.contains("user") || l.contains("pilot") || l.contains("id") ? ERR_USER : ERR_NOPLAN;
                if (l.contains("no flight") || l.contains("no plan")) p.error = ERR_NOPLAN;
                return p;
            }
            JSONObject origin = o.optJSONObject("origin"), dest = o.optJSONObject("destination");
            JSONObject gen = o.optJSONObject("general"), atc = o.optJSONObject("atc"), ac = o.optJSONObject("aircraft");
            if (origin == null || dest == null) { p.error = ERR_NOPLAN; return p; }
            p.dep = origin.optString("icao_code", "").toUpperCase();
            p.arr = dest.optString("icao_code", "").toUpperCase();
            p.depRwy = origin.optString("plan_rwy", "").toUpperCase();
            p.arrRwy = dest.optString("plan_rwy", "").toUpperCase();
            if (atc != null) p.callsign = atc.optString("callsign", "").toUpperCase();
            if (gen != null) {
                if (p.callsign.isEmpty()) p.callsign = (gen.optString("icao_airline", "") + gen.optString("flight_number", "")).toUpperCase();
                p.cruise = gen.optString("initial_altitude", "");
                p.route = gen.optString("route", "");
                p.sid = cleanProc(gen.optString("sid_ident", ""));
                p.star = cleanProc(gen.optString("star_ident", ""));
            }
            p.load = loadOf(o);
            if (ac != null) { p.model = ac.optString("icaocode", "").toUpperCase(); p.reg = ac.optString("reg", "").toUpperCase(); }
            if (p.dep.isEmpty() || p.arr.isEmpty()) { p.error = ERR_NOPLAN; return p; }

            JSONObject nav = o.optJSONObject("navlog");
            Object fx = nav == null ? null : nav.opt("fix");
            JSONArray fixes = fx instanceof JSONArray ? (JSONArray) fx : new JSONArray();
            if (fx instanceof JSONObject) fixes.put(fx);
            JSONArray all = new JSONArray();
            // fixes flagged is_sid_star: before the first enroute fix = SID, after the last one = STAR
            int first = -1, last = -1, n = fixes.length();
            for (int i = 0; i < n; i++) {
                JSONObject f = fixes.optJSONObject(i);
                if (f == null || "apt".equals(f.optString("type", "")) || "1".equals(f.optString("is_sid_star", "0"))) continue;
                if (first < 0) first = i;
                last = i;
            }
            for (int i = 0; i < n; i++) {
                JSONObject f = fixes.optJSONObject(i);
                if (f == null) continue;
                double la = f.optDouble("pos_lat", Double.NaN), lo = f.optDouble("pos_long", Double.NaN);
                if (Double.isNaN(la) || Double.isNaN(lo)) continue;
                JSONArray pt = new JSONArray();
                pt.put(la); pt.put(lo); pt.put(f.optInt("altitude_feet", 0)); pt.put(f.optString("ident", ""));
                String flag = "";
                if ("1".equals(f.optString("is_sid_star", "0")) && !"apt".equals(f.optString("type", "")))
                    flag = first < 0 ? (i < n / 2 ? "S" : "A") : i < first ? "S" : i > last ? "A" : "";
                pt.put(flag);
                all.put(pt);
            }
            p.points = thin(all, MAX_POINTS);
        } catch (Exception e) {
            p.error = ERR_BAD;
        }
        return p;
    }

    static String cleanProc(String v) {
        String s = v == null ? "" : v.toUpperCase().replaceAll("[^A-Z0-9]", "");
        return s.length() > 8 ? s.substring(0, 8) : s;
    }

    /** Keeps at most max points, spread evenly, always including the first and the last. */
    static JSONArray thin(JSONArray all, int max) {
        int n = all.length();
        if (n <= max) return all;
        JSONArray out = new JSONArray();
        for (int i = 0; i < max; i++) out.put(all.opt((int) Math.round(i * (n - 1) / (double) (max - 1))));
        return out;
    }

    private static String n(JSONObject o, String k) {
        if (o == null) return "";
        String v = o.optString(k, "").trim();
        return v.equals("0") ? "" : v;
    }

    /** Fuel and weights from the OFP (field names from the SimBrief API: fuel.*, weights.*, params.units). */
    static JSONObject loadOf(JSONObject o) {
        JSONObject out = new JSONObject();
        try {
            JSONObject fu = o.optJSONObject("fuel"), w = o.optJSONObject("weights"), pa = o.optJSONObject("params");
            String u = pa == null ? "" : pa.optString("units", "");
            out.put("units", u.isEmpty() ? "kg" : u.toLowerCase().startsWith("lb") ? "lb" : "kg");
            put(out, "ramp", n(fu, "plan_ramp")); put(out, "taxi", n(fu, "taxi")); put(out, "trip", n(fu, "enroute_burn"));
            put(out, "cont", n(fu, "contingency")); put(out, "alt", n(fu, "alternate_burn")); put(out, "reserve", n(fu, "reserve"));
            put(out, "pax", n(w, "pax_count")); put(out, "bags", n(w, "bag_count")); put(out, "cargo", n(w, "cargo"));
            put(out, "payload", n(w, "payload")); put(out, "zfw", n(w, "est_zfw")); put(out, "tow", n(w, "est_tow")); put(out, "ldw", n(w, "est_ldw"));
        } catch (Exception ignored) { }
        return out.length() > 1 ? out : null;
    }
    private static void put(JSONObject o, String k, String v) throws Exception { if (!v.isEmpty()) o.put(k, v); }

    /** Fuel & payload of the last import, or null. */
    static JSONObject load(Context c) {
        try { String s = Api.prefs(c).getString("sb_load", ""); return s.isEmpty() ? null : new JSONObject(s); } catch (Exception e) { return null; }
    }

    static String errText(Context c, String e) {
        return ERR_USER.equals(e) ? Api.t(c, "SimBrief user not found (or profile is private).", "Usuário do SimBrief não encontrado (ou perfil privado).")
                : ERR_NOPLAN.equals(e) ? Api.t(c, "No flight plan found on SimBrief. Generate one first.", "Nenhum plano encontrado no SimBrief. Gere um primeiro.")
                : ERR_BAD.equals(e) ? Api.t(c, "Could not read the SimBrief plan.", "Não foi possível ler o plano do SimBrief.")
                : Api.t(c, "Could not reach SimBrief. Check your connection.", "Não foi possível acessar o SimBrief. Verifique a conexão.");
    }

    /** Writes an imported plan into the saved flight fields (used by the overlay). */
    static void apply(Context c, Plan p) {
        if (!p.callsign.isEmpty()) Api.setCallsign(c, p.callsign);
        String[] k = {"dep", "arr", "deprwy", "arrrwy", "model", "livery", "cruise", "route"};
        String[] v = {p.dep, p.arr, p.depRwy, p.arrRwy, p.model, p.reg, p.cruise, p.route};
        for (int i = 0; i < k.length; i++) if (v[i] != null && !v[i].isEmpty()) Api.setField(c, k[i], v[i]);
        Api.setField(c, "sid", p.sid); Api.setField(c, "star", p.star);
        store(c, p);
    }

    // ---- stored route (uploaded after Start) ----

    static void store(Context c, Plan p) {
        Api.prefs(c).edit().putString("sb_route", p.points.toString()).putString("sb_dep", p.dep).putString("sb_arr", p.arr)
                .putString("sb_text", p.route).putString("sb_load", p.load == null ? "" : p.load.toString()).apply();
    }

    /** JSON body for PUT /api/flightplan/route, or null if there is no stored route or it is for another dep/arr. */
    static String pendingBody(Context c) {
        try {
            String pts = Api.prefs(c).getString("sb_route", "");
            if (pts.isEmpty()) return null;
            if (!Api.prefs(c).getString("sb_dep", "").equalsIgnoreCase(Api.field(c, "dep").trim())
                    || !Api.prefs(c).getString("sb_arr", "").equalsIgnoreCase(Api.field(c, "arr").trim())) return null;
            JSONArray a = new JSONArray(pts);
            if (a.length() < 2) return null;
            JSONObject o = new JSONObject();
            o.put("points", a);
            o.put("route", Api.prefs(c).getString("sb_text", ""));
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }
}
