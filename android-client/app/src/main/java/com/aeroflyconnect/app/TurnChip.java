package com.aeroflyconnect.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;

/**
 * Small always-visible chip at the top of the screen with the next taxi instruction
 * ("Left onto B in 80 m", "Hold short runway 10L in 30 m"). Needs only position, heading and the stored taxi route,
 * so it works with any camera view. Untouchable, so it never blocks the sim.
 */
final class TurnChip {
    private final Context ctx;
    private final WindowManager wm;
    private final Handler h = new Handler(Looper.getMainLooper());
    private LinearLayout box;
    private TextView arrow, main, sub;
    private final TurnGuide guide = new TurnGuide();
    private double[] la = new double[0], lo = new double[0];
    private String[] nm = new String[0];
    private String end = "";
    private long fetchAt;
    private boolean fetching;

    static boolean allowed(Context c) { return Api.turnOn(c) && Settings.canDrawOverlays(c); }

    TurnChip(Context c) {
        ctx = c;
        wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
    }

    private int dp(float v) { return Math.round(v * ctx.getResources().getDisplayMetrics().density); }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (box == null) return;
            try { update(); } catch (Throwable ignored) { }
            h.postDelayed(this, 400);
        }
    };

    void show() {
        h.post(new Runnable() {
            @Override public void run() {
                if (box != null) return;
                try {
                    box = new LinearLayout(ctx);
                    box.setOrientation(LinearLayout.HORIZONTAL);
                    box.setGravity(Gravity.CENTER_VERTICAL);
                    box.setPadding(dp(12), dp(6), dp(14), dp(6));
                    GradientDrawable bg = new GradientDrawable();
                    bg.setColor(0xE6012C33); bg.setStroke(dp(1.5f), 0xFF4FE3D0); bg.setCornerRadius(dp(18));
                    box.setBackground(bg);
                    arrow = new TextView(ctx);
                    arrow.setTextSize(26); arrow.setTypeface(Typeface.DEFAULT_BOLD); arrow.setTextColor(0xFFFFC400);
                    arrow.setPadding(0, 0, dp(10), 0);
                    box.addView(arrow);
                    LinearLayout col = new LinearLayout(ctx);
                    col.setOrientation(LinearLayout.VERTICAL);
                    main = new TextView(ctx);
                    main.setTextSize(17); main.setTypeface(Typeface.DEFAULT_BOLD); main.setTextColor(0xFFE8F6F5);
                    sub = new TextView(ctx);
                    sub.setTextSize(11); sub.setTextColor(0xFF8FBCC0);
                    col.addView(main); col.addView(sub);
                    box.addView(col);
                    box.setVisibility(View.GONE);
                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                            PixelFormat.TRANSLUCENT);
                    lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                    lp.y = dp(10);
                    wm.addView(box, lp);
                    h.post(tick);
                } catch (Throwable t) { box = null; }
            }
        });
    }

    void hide() {
        h.post(new Runnable() {
            @Override public void run() {
                h.removeCallbacksAndMessages(null);
                if (box != null) { try { wm.removeView(box); } catch (Exception ignored) { } box = null; }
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
                        JSONArray pts = j.optJSONArray("points"), names = j.optJSONArray("names");
                        JSONObject e = j.optJSONObject("end");
                        if (pts != null && pts.length() > 1) {
                            int n = pts.length();
                            double[] a = new double[n], b = new double[n];
                            String[] s = new String[n];
                            for (int i = 0; i < n; i++) {
                                a[i] = pts.getJSONArray(i).getDouble(0); b[i] = pts.getJSONArray(i).getDouble(1);
                                s[i] = names != null && i < names.length() ? names.optString(i, "") : "";
                            }
                            end = e != null ? e.optString("label", "") : "";
                            la = a; lo = b; nm = s;
                            guide.reset();
                        }
                    } else if (r.code == 404) { la = new double[0]; lo = new double[0]; nm = new String[0]; guide.reset(); }
                } catch (Exception ignored) { }
                fetching = false;
            }
        }).start();
    }

    private void update() {
        long now = System.currentTimeMillis();
        if (!PilotService.running || !PilotService.hasPos || Phase.air) { box.setVisibility(View.GONE); return; }
        if (!fetching && now - fetchAt > 8000) fetch();
        double[] a = la, b = lo;
        if (a.length < 2) { box.setVisibility(View.GONE); return; }
        // dead reckoning between the 3 s sim samples
        double dt = Math.max(0, Math.min(4.0, (now - PilotService.lastPosAt) / 1000.0));
        double gs = PilotService.lastGs * 0.514444, hd = Math.toRadians(PilotService.lastHdg);
        double lat = PilotService.lastLat + gs * dt * Math.cos(hd) / 111320.0;
        double lon = PilotService.lastLon + gs * dt * Math.sin(hd) / (111320.0 * Math.cos(Math.toRadians(PilotService.lastLat)));
        ArrayList<TurnGuide.Ev> ev = guide.compute(a, b, nm, end, lat, lon);
        if (ev == null || ev.isEmpty()) { box.setVisibility(View.GONE); return; }
        TurnGuide.Ev e = ev.get(0);
        if (e.dist > 250) {
            arrow.setText("↑");
            main.setText(Api.t(ctx, "Straight ahead", "Siga em frente"));
            sub.setText(Api.t(ctx, "Next: ", "Próximo: ") + text(e));
        } else {
            arrow.setText("left".equals(e.kind) ? "←" : "right".equals(e.kind) ? "→" : "hold".equals(e.kind) || "stop".equals(e.kind) ? "■" : "↑");
            main.setText(text(e));
            sub.setText(ev.size() > 1 ? Api.t(ctx, "Then: ", "Depois: ") + text(ev.get(1)) : "");
        }
        sub.setVisibility(sub.getText().length() == 0 ? View.GONE : View.VISIBLE);
        box.setVisibility(View.VISIBLE);
    }

    private String dist(double d) {
        if (d < 20) return Api.t(ctx, "now", "agora");
        long m = d < 100 ? Math.round(d / 10.0) * 10 : Math.round(d / 50.0) * 50;
        return Api.t(ctx, "in ", "em ") + m + " m";
    }

    private String text(TurnGuide.Ev e) {
        String nmx = e.name == null ? "" : e.name;
        String d = dist(e.dist);
        switch (e.kind) {
            case "left": return Api.t(ctx, "Left", "Esquerda") + (nmx.isEmpty() ? "" : Api.t(ctx, " onto ", " na ") + nmx) + " " + d;
            case "right": return Api.t(ctx, "Right", "Direita") + (nmx.isEmpty() ? "" : Api.t(ctx, " onto ", " na ") + nmx) + " " + d;
            case "cross": return Api.t(ctx, "Cross runway ", "Cruze a pista ") + nmx + " " + d;
            case "enter": return Api.t(ctx, "Enter runway ", "Entre na pista ") + nmx + " " + d;
            case "hold": return Api.t(ctx, "Hold short runway ", "Pare antes da pista ") + nmx + " " + d;
            case "gate": return Api.t(ctx, "Gate ", "Posição ") + nmx + " " + d;
            default: return Api.t(ctx, "Stop ", "Pare ") + d;
        }
    }
}
