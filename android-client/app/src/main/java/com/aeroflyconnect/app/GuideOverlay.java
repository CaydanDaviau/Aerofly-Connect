package com.aeroflyconnect.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Full-screen, untouchable layer that paints the taxi route over the sim as a ground ribbon.
 * Assumes the pilot looks straight ahead from the cockpit: flat ground, no pitch/bank, camera = plane position + true heading.
 * Calibration (Api.guide*): horizontal field of view, eye height, horizon line.
 */
final class GuideOverlay {
    static volatile boolean active, test;
    private static GuideOverlay inst;

    static boolean allowed(Context c) { return Api.guideOn(c) && Settings.canDrawOverlays(c); }
    static void poke() { GuideOverlay g = inst; if (g != null && g.view != null) g.view.postInvalidate(); }

    private final Context ctx;
    private final WindowManager wm;
    private final Handler h = new Handler(Looper.getMainLooper());
    private View view;
    // resampled route (about every 4 m)
    private double[] rLat = new double[0], rLon = new double[0];
    private double endLat, endLon;
    private String label = "";
    private long fetchAt;
    private boolean fetching;
    private int navIdx = -1;
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), txt = new Paint(Paint.ANTI_ALIAS_FLAG), pole = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();

    GuideOverlay(Context c) {
        ctx = c;
        wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (view == null) return;
            long now = System.currentTimeMillis();
            if (!fetching && now - fetchAt > 8000 && PilotService.hasPos && !Phase.air) fetch();
            view.invalidate();
            h.postDelayed(this, 100);
        }
    };

    void show() {
        h.post(new Runnable() {
            @Override public void run() {
                if (view != null) return;
                try {
                    fill.setStyle(Paint.Style.FILL);
                    txt.setColor(Color.WHITE); txt.setTypeface(Typeface.DEFAULT_BOLD); txt.setTextAlign(Paint.Align.CENTER);
                    txt.setShadowLayer(4f, 0, 0, Color.BLACK);
                    pole.setStyle(Paint.Style.STROKE); pole.setColor(0xFFFFC400);
                    view = new View(ctx) {
                        @Override protected void onDraw(Canvas c) { drawGuide(c, getWidth(), getHeight()); }
                    };
                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                                    | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                            PixelFormat.TRANSLUCENT);
                    lp.gravity = Gravity.TOP | Gravity.START;
                    wm.addView(view, lp);
                    inst = GuideOverlay.this;
                    active = true;
                    h.post(tick);
                } catch (Throwable t) { view = null; active = false; }
            }
        });
    }

    void hide() {
        h.post(new Runnable() {
            @Override public void run() {
                h.removeCallbacksAndMessages(null);
                if (view != null) { try { wm.removeView(view); } catch (Exception ignored) { } view = null; }
                if (inst == GuideOverlay.this) inst = null;
                active = false; test = false;
            }
        });
    }

    private void fetch() {
        fetching = true;
        fetchAt = System.currentTimeMillis();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Api.Resp r = Api.request("GET", "/api/taxi", null, Api.key(ctx));
                    if (r.code == 200) {
                        JSONObject j = new JSONObject(r.body);
                        JSONArray pts = j.optJSONArray("points");
                        JSONObject end = j.optJSONObject("end");
                        if (pts != null && pts.length() > 1) {
                            resample(pts);
                            if (end != null) { endLat = end.optDouble("lat"); endLon = end.optDouble("lon"); label = end.optString("label", ""); }
                            else { endLat = rLat[rLat.length - 1]; endLon = rLon[rLon.length - 1]; label = ""; }
                        }
                    } else if (r.code == 404) { rLat = new double[0]; rLon = new double[0]; navIdx = -1; label = ""; }
                } catch (Exception ignored) { }
                fetching = false;
            }
        }).start();
    }

    private void resample(JSONArray pts) throws Exception {
        java.util.ArrayList<double[]> out = new java.util.ArrayList<double[]>();
        double la0 = pts.getJSONArray(0).getDouble(0), lo0 = pts.getJSONArray(0).getDouble(1);
        out.add(new double[] { la0, lo0 });
        for (int i = 1; i < pts.length(); i++) {
            double la1 = pts.getJSONArray(i).getDouble(0), lo1 = pts.getJSONArray(i).getDouble(1);
            double mLat = 111320.0, mLon = 111320.0 * Math.cos(Math.toRadians(la1));
            double dy = (la1 - la0) * mLat, dx = (lo1 - lo0) * mLon, len = Math.hypot(dx, dy);
            int n = Math.max(1, (int) Math.ceil(len / 4.0));
            for (int k = 1; k <= n; k++) out.add(new double[] { la0 + (la1 - la0) * k / n, lo0 + (lo1 - lo0) * k / n });
            la0 = la1; lo0 = lo1;
        }
        double[] a = new double[out.size()], b = new double[out.size()];
        for (int i = 0; i < a.length; i++) { a[i] = out.get(i)[0]; b[i] = out.get(i)[1]; }
        rLat = a; rLon = b; navIdx = -1;
    }

    // ---- projection ----
    private double lat, lon, hdg, mLat, mLon, sinH, cosH, focal, eye, horY, cx;
    private static final double NEAR = 2.0;

    /** East/north metres relative to the aircraft -> forward / right (m). */
    private double fwd(double e, double n) { return n * cosH + e * sinH; }
    private double rgt(double e, double n) { return e * cosH - n * sinH; }

    private void drawGuide(Canvas c, int W, int H) {
        if (!PilotService.hasPos) return;
        // dead reckoning between the 3 s sim samples
        double dt = Math.max(0, Math.min(4.0, (System.currentTimeMillis() - PilotService.lastPosAt) / 1000.0));
        double gs = PilotService.lastGs * 0.514444;
        hdg = Math.toRadians(PilotService.lastHdg);
        mLat = 111320.0; mLon = 111320.0 * Math.cos(Math.toRadians(PilotService.lastLat));
        lat = PilotService.lastLat + gs * dt * Math.cos(hdg) / mLat;
        lon = PilotService.lastLon + gs * dt * Math.sin(hdg) / mLon;
        double ac = Math.cos(hdg), as = Math.sin(hdg);
        // view tracking (optional): the camera heading and the horizon follow the measured view rotation
        double cam = CamTrack.running ? CamTrack.yaw : 0;
        sinH = Math.sin(hdg + cam); cosH = Math.cos(hdg + cam);
        double fov = Math.toRadians(Api.guideFov(ctx));
        focal = (W / 2.0) / Math.tan(fov / 2.0);
        eye = Api.guideEye(ctx) / 10.0;
        horY = H * Api.guideHor(ctx) / 100.0 + (CamTrack.running ? CamTrack.shiftY : 0);
        cx = W / 2.0;

        double[] la = rLat, lo = rLon;
        if (test || la.length < 2) {
            if (!test) return;
            // calibration line: straight ahead from the aircraft
            int n = 80;
            la = new double[n]; lo = new double[n];
            for (int i = 0; i < n; i++) { double d = 4.0 * (i + 1); la[i] = lat + d * ac / mLat; lo[i] = lon + d * as / mLon; }
            drawRibbon(c, la, lo, 0, n - 1);
            if (CamTrack.running) {
                txt.setTextSize(30f);
                boolean ok = System.currentTimeMillis() - CamTrack.okAt < 1500;
                c.drawText("CAM " + Math.round(Math.toDegrees(CamTrack.yaw)) + "\u00B0 / " + Math.round(CamTrack.shiftY) + " px \u00B7 " + (ok ? CamTrack.blocks + " blk" : "LOST")
                        + " \u00B7 " + Math.round(CamTrack.fps) + " fps", W / 2f, 60f, txt);
            }
            return;
        }
        // nearest point (full scan the first time, then a window ahead)
        int from = 0, to = la.length - 1;
        if (navIdx >= 0) { from = Math.max(0, navIdx - 6); to = Math.min(la.length - 1, navIdx + 60); }
        int best = -1; double bd = 1e18;
        for (int i = from; i <= to; i++) {
            double e = (lo[i] - lon) * mLon, n = (la[i] - lat) * mLat, d = e * e + n * n;
            if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) return;
        if (navIdx < 0 || best >= navIdx - 6) navIdx = best;
        if (Math.sqrt(bd) > 80) { navIdx = -1; return; }   // off the route: draw nothing
        drawRibbon(c, la, lo, best, Math.min(la.length - 1, best + 90));
        // destination marker
        if (!label.isEmpty()) {
            double e = (endLon - lon) * mLon, n = (endLat - lat) * mLat, f = fwd(e, n);
            if (f > 6 && f < 400) {
                float sx = (float) (cx + focal * rgt(e, n) / f), sy = (float) (horY + focal * eye / f);
                pole.setStrokeWidth(Math.max(2f, (float) (focal * 0.15 / f)));
                float hgt = (float) (focal * 2.5 / f);
                c.drawLine(sx, sy, sx, sy - hgt, pole);
                txt.setTextSize(Math.max(22f, Math.min(64f, (float) (focal * 1.2 / f))));
                c.drawText(label, sx, sy - hgt - 6, txt);
            }
        }
    }

    /** Ribbon about 1.4 m wide along samples i0..i1, fading with distance. */
    private void drawRibbon(Canvas c, double[] la, double[] lo, int i0, int i1) {
        double hw = 0.7;
        double pfx = 0, pfy = 0, pf2x = 0, pf2y = 0, pfd = 0;
        boolean have = false;
        for (int i = i0; i <= i1; i++) {
            double e = (lo[i] - lon) * mLon, n = (la[i] - lat) * mLat;
            int j = Math.min(i + 1, la.length - 1), k = Math.max(i - 1, 0);
            double te = (lo[j] - lo[k]) * mLon, tn = (la[j] - la[k]) * mLat, tl = Math.hypot(te, tn);
            if (tl < 0.01) { have = false; continue; }
            double ne = -tn / tl * hw, nn = te / tl * hw;
            double f1 = fwd(e + ne, n + nn), f2 = fwd(e - ne, n - nn);
            if (f1 < NEAR || f2 < NEAR) { have = false; continue; }
            double x1 = cx + focal * rgt(e + ne, n + nn) / f1, y1 = horY + focal * eye / f1;
            double x2 = cx + focal * rgt(e - ne, n - nn) / f2, y2 = horY + focal * eye / f2;
            double fm = (f1 + f2) / 2;
            if (have) {
                path.reset();
                path.moveTo((float) pfx, (float) pfy); path.lineTo((float) x1, (float) y1);
                path.lineTo((float) x2, (float) y2); path.lineTo((float) pf2x, (float) pf2y);
                path.close();
                int a = (int) Math.max(50, Math.min(215, 215 * (1 - fm / 380.0)));
                fill.setColor(Color.argb(a, 255, 196, 0));
                c.drawPath(path, fill);
            }
            pfx = x1; pfy = y1; pf2x = x2; pf2y = y2; pfd = fm; have = true;
        }
    }
}
