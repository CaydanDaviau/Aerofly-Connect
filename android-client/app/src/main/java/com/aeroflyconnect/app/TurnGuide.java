package com.aeroflyconnect.app;

import java.util.ArrayList;

/**
 * Turn-by-turn taxi guidance from the stored taxi route (points + taxiway names per point).
 * Pure logic: position in, next instruction(s) out. Names: "" = unnamed taxiway, "R:10L" = runway edge.
 */
final class TurnGuide {
    static final class Ev {
        String kind;   // left, right, cross, enter, hold, gate, stop
        String name = "";
        double dist;   // metres along the route
    }

    private int navIdx = -1;
    double offRoute;   // metres to the route line at the last compute

    void reset() { navIdx = -1; }

    /** Next events (up to 2) ahead of the aircraft, or null when it is more than 70 m from the route. */
    ArrayList<Ev> compute(double[] la, double[] lo, String[] nm, String end, double lat, double lon) {
        int n = la.length;
        if (n < 2) return null;
        double mLat = 111320.0, mLon = 111320.0 * Math.cos(Math.toRadians(lat));
        double[] x = new double[n], y = new double[n];
        for (int i = 0; i < n; i++) { x[i] = (lo[i] - lon) * mLon; y[i] = (la[i] - lat) * mLat; }
        int best = -1; double bd = 1e18, bt = 0;
        for (int pass = 0; pass < 2 && best < 0; pass++) {
            int a = pass == 0 && navIdx >= 0 ? Math.max(0, navIdx - 2) : 0, b = pass == 0 && navIdx >= 0 ? Math.min(n - 2, navIdx + 8) : n - 2;
            bd = 1e18;
            for (int i = a; i <= b; i++) {
                double dx = x[i + 1] - x[i], dy = y[i + 1] - y[i], l2 = dx * dx + dy * dy;
                double t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, -(x[i] * dx + y[i] * dy) / l2));
                double px = x[i] + dx * t, py = y[i] + dy * t, d = Math.hypot(px, py);
                if (d < bd) { bd = d; best = i; bt = t; }
            }
            if (pass == 0 && navIdx >= 0 && bd > 70) best = -1;   // lost in the window: scan everything
        }
        offRoute = bd;
        if (best < 0 || bd > 70) { navIdx = -1; return null; }
        navIdx = best;
        double d = Math.hypot(x[best + 1] - x[best], y[best + 1] - y[best]) * (1 - bt);
        ArrayList<Ev> out = new ArrayList<Ev>();
        for (int v = best + 1; v < n && out.size() < 2; v++) {
            if (v == n - 1) {
                Ev e = new Ev();
                String el = end == null ? "" : end;
                if (el.startsWith("HOLD")) { e.kind = "hold"; e.name = el.length() > 5 ? el.substring(5).trim() : ""; }
                else if (el.startsWith("GATE")) { e.kind = "gate"; e.name = el.length() > 5 ? el.substring(5).trim() : ""; }
                else e.kind = "stop";
                e.dist = d;
                out.add(e);
                break;
            }
            String on = nm == null || v + 1 >= nm.length || nm[v + 1] == null ? "" : nm[v + 1];
            String pn = nm == null || v >= nm.length || nm[v] == null ? "" : nm[v];
            // runway entry
            if (on.startsWith("R:") && !pn.startsWith("R:")) {
                boolean leaves = false;
                for (int k = v + 2; k < n; k++) { String q = nm != null && k < nm.length && nm[k] != null ? nm[k] : ""; if (!q.startsWith("R:")) { leaves = true; break; } }
                Ev e = new Ev();
                e.kind = leaves ? "cross" : "enter";
                e.name = on.substring(2);
                e.dist = d;
                out.add(e);
            } else if (!on.startsWith("R:")) {
                double hin = heading(x, y, v, -1), hout = heading(x, y, v, 1);
                double turn = ((hout - hin + 540) % 360) - 180;
                if (Math.abs(turn) >= 30) {
                    Ev e = new Ev();
                    e.kind = turn > 0 ? "right" : "left";
                    e.name = on;
                    if (e.name.isEmpty()) for (int k = v + 2; k < Math.min(n, v + 5); k++) { String q = nm != null && k < nm.length && nm[k] != null ? nm[k] : ""; if (!q.isEmpty() && !q.startsWith("R:")) { e.name = q; break; } }
                    e.dist = d;
                    out.add(e);
                }
            }
            d += Math.hypot(x[v + 1] - x[v], y[v + 1] - y[v]);
        }
        return out;
    }

    /** Heading (deg) of the route around vertex v: dir -1 = arriving, +1 = leaving; uses at least 8 m of line. */
    private static double heading(double[] x, double[] y, int v, int dir) {
        int n = x.length, w = v;
        for (;;) {
            int nx = w + dir;
            if (nx < 0 || nx >= n) break;
            w = nx;
            if (Math.hypot(x[w] - x[v], y[w] - y[v]) >= 8) break;
        }
        double dx = dir > 0 ? x[w] - x[v] : x[v] - x[w], dy = dir > 0 ? y[w] - y[v] : y[v] - y[w];
        return (Math.toDegrees(Math.atan2(dx, dy)) + 360) % 360;
    }
}
