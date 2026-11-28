package com.aeroflyconnect.app;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.widget.Button;
import android.view.View;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.Spinner;
import android.widget.Switch;
import android.widget.TextView;

/** "Cockpit dark" look: palette plus small factories for cards, buttons, fields and controls. */
final class Ui {
    private Ui() { }

    // Palette built around #00414B (the background image's base colour).
    static final int BG = 0xFF00414B, CARD = 0xDD012C33, FIELD = 0xFF01242A, STROKE = 0xFF1E7480;
    static final int CYAN = 0xFF4FE3D0, AMBER = 0xFFFFB020, RED = 0xFFE5584D, GREEN = 0xFF5CE0A0;
    static final int TXT = 0xFFE8F6F5, DIM = 0xFF8FBCC0, ON_ACCENT = 0xFF00262C;
    static final int PRIMARY = 0, SECONDARY = 1, DANGER = 2;

    static int dp(Context c, float v) {
        return Math.round(v * c.getResources().getDisplayMetrics().density);
    }

    static GradientDrawable shape(Context c, int fill, int stroke, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(c, radiusDp));
        if (stroke != 0) g.setStroke(dp(c, 1), stroke);
        return g;
    }

    static RippleDrawable ripple(Context c, int fill, int stroke, float radiusDp) {
        return new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF),
                shape(c, fill, stroke, radiusDp), shape(c, 0xFFFFFFFF, 0, radiusDp));
    }

    /** Full-width layout params with a top margin in dp. */
    static LinearLayout.LayoutParams lp(Context c, float topDp) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(c, topDp);
        return p;
    }

    /** Wraps a screen in the cockpit background image (cropped to fill) with a light dim for readability. */
    static View withBackground(Context c, View content, int imageRes) {
        FrameLayout f = new FrameLayout(c);
        ImageView iv = new ImageView(c);
        iv.setImageResource(imageRes);
        iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
        f.addView(iv, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        View dim = new View(c);
        dim.setBackgroundColor(0x55002B32);
        f.addView(dim, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        f.addView(content, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        return f;
    }

    static LinearLayout card(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        int p = dp(c, 16);
        l.setPadding(p, p, p, p);
        l.setBackground(shape(c, CARD, STROKE, 16));
        return l;
    }

    /** Small spaced caps title at the top of a card. */
    static TextView heading(Context c, String s) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setAllCaps(true);
        t.setLetterSpacing(0.12f);
        t.setTextSize(12);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setTextColor(CYAN);
        return t;
    }

    static void kind(Context c, Button b, int kind) {
        if (kind == PRIMARY) { b.setBackground(ripple(c, CYAN, 0, 12)); b.setTextColor(ON_ACCENT); }
        else if (kind == DANGER) { b.setBackground(ripple(c, RED, 0, 12)); b.setTextColor(0xFFFFFFFF); }
        else { b.setBackground(ripple(c, FIELD, STROKE, 12)); b.setTextColor(CYAN); }
    }

    static Button button(Context c, String text, int kind) {
        Button b = new Button(c);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setMinHeight(dp(c, 48));
        b.setMinimumHeight(dp(c, 48));
        b.setStateListAnimator(null);   // no raised-button shadow
        kind(c, b, kind);
        return b;
    }

    static void field(Context c, EditText e) {
        e.setBackground(shape(c, FIELD, STROKE, 10));
        e.setPadding(dp(c, 12), dp(c, 10), dp(c, 12), dp(c, 10));
        e.setTextSize(15);
        e.setTextColor(new ColorStateList(
                new int[][]{{-android.R.attr.state_enabled}, {}}, new int[]{DIM, TXT}));
        e.setHintTextColor(DIM);
    }

    static void spinner(Context c, Spinner s) {
        s.setPopupBackgroundDrawable(shape(c, CARD, STROKE, 12));
    }

    static void toggle(Switch s) {
        s.setTextColor(TXT);
        s.setThumbTintList(new ColorStateList(
                new int[][]{{android.R.attr.state_checked}, {}}, new int[]{CYAN, 0xFF9FB3CC}));
        s.setTrackTintList(new ColorStateList(
                new int[][]{{android.R.attr.state_checked}, {}}, new int[]{0x664FE3D0, 0x44FFFFFF}));
    }

    static void seek(SeekBar s) {
        s.setProgressTintList(ColorStateList.valueOf(CYAN));
        s.setThumbTintList(ColorStateList.valueOf(CYAN));
        s.setProgressBackgroundTintList(ColorStateList.valueOf(0x44FFFFFF));
    }

    // ---------- Redesign kit: line icons, bottom nav, pills, bars ----------
    static final int ICON_PLANE = 0, ICON_RADAR = 1, ICON_HEADSET = 2, ICON_CAL = 3, ICON_HOME = 4,
            ICON_PERSON = 5, ICON_GEAR = 6, ICON_DOWNLOAD = 7, ICON_CHECK = 8, ICON_MAP = 9, ICON_CHEVRON = 10;

    /** Line icon drawn on a 24-unit grid. */
    static final class IconView extends View {
        private final int type;
        private int color;
        private final android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        IconView(Context c, int type, int color) {
            super(c);
            this.type = type; this.color = color;
            p.setStyle(android.graphics.Paint.Style.STROKE);
            p.setStrokeCap(android.graphics.Paint.Cap.ROUND);
            p.setStrokeJoin(android.graphics.Paint.Join.ROUND);
        }
        void setColor(int c) { color = c; invalidate(); }
        @Override protected void onDraw(android.graphics.Canvas cv) {
            float u = Math.min(getWidth(), getHeight()) / 24f;
            cv.save();
            cv.translate((getWidth() - 24 * u) / 2f, (getHeight() - 24 * u) / 2f);
            cv.scale(u, u);
            p.setColor(color);
            p.setStrokeWidth(1.8f);
            android.graphics.Path q = new android.graphics.Path();
            switch (type) {
                case ICON_HOME:
                    q.moveTo(3, 11); q.lineTo(12, 3); q.lineTo(21, 11);
                    q.moveTo(5.5f, 9.5f); q.lineTo(5.5f, 21); q.lineTo(18.5f, 21); q.lineTo(18.5f, 9.5f);
                    q.moveTo(10, 21); q.lineTo(10, 15); q.lineTo(14, 15); q.lineTo(14, 21);
                    cv.drawPath(q, p); break;
                case ICON_PLANE:
                    q.moveTo(12, 2); q.lineTo(14, 9); q.lineTo(22, 13); q.lineTo(22, 15); q.lineTo(14, 13);
                    q.lineTo(13, 19); q.lineTo(16, 21); q.lineTo(16, 22); q.lineTo(12, 21); q.lineTo(8, 22);
                    q.lineTo(8, 21); q.lineTo(11, 19); q.lineTo(10, 13); q.lineTo(2, 15); q.lineTo(2, 13);
                    q.lineTo(10, 9); q.close();
                    cv.drawPath(q, p); break;
                case ICON_RADAR:
                    cv.drawCircle(12, 12, 9, p); cv.drawCircle(12, 12, 5, p);
                    cv.drawLine(12, 12, 18.4f, 5.6f, p);
                    p.setStyle(android.graphics.Paint.Style.FILL); cv.drawCircle(12, 12, 1.6f, p);
                    p.setStyle(android.graphics.Paint.Style.STROKE); break;
                case ICON_HEADSET:
                    q.addArc(new android.graphics.RectF(4, 3, 20, 19), 180, 180);
                    cv.drawPath(q, p);
                    cv.drawRoundRect(new android.graphics.RectF(3.5f, 11.5f, 8, 19), 2, 2, p);
                    cv.drawRoundRect(new android.graphics.RectF(16, 11.5f, 20.5f, 19), 2, 2, p); break;
                case ICON_CAL:
                    cv.drawRoundRect(new android.graphics.RectF(3, 5, 21, 21), 3, 3, p);
                    cv.drawLine(3, 10, 21, 10, p); cv.drawLine(8, 3, 8, 7, p); cv.drawLine(16, 3, 16, 7, p); break;
                case ICON_PERSON:
                    cv.drawCircle(12, 8, 4, p);
                    q.addArc(new android.graphics.RectF(4, 14, 20, 30), 180, 180);
                    cv.drawPath(q, p); break;
                case ICON_GEAR:
                    cv.drawCircle(12, 12, 3, p); cv.drawCircle(12, 12, 7, p);
                    for (int i = 0; i < 8; i++) {
                        double a = i * Math.PI / 4;
                        cv.drawLine(12 + (float) Math.cos(a) * 7, 12 + (float) Math.sin(a) * 7,
                                12 + (float) Math.cos(a) * 10, 12 + (float) Math.sin(a) * 10, p);
                    }
                    break;
                case ICON_DOWNLOAD:
                    cv.drawLine(12, 3, 12, 15, p); cv.drawLine(7, 10.5f, 12, 15.5f, p); cv.drawLine(17, 10.5f, 12, 15.5f, p);
                    q.moveTo(4, 15); q.lineTo(4, 20); q.lineTo(20, 20); q.lineTo(20, 15);
                    cv.drawPath(q, p); break;
                case ICON_CHECK:
                    p.setStrokeWidth(2.6f);
                    q.moveTo(5, 12.5f); q.lineTo(10, 17.5f); q.lineTo(19, 7);
                    cv.drawPath(q, p); break;
                case ICON_MAP:
                    q.moveTo(3, 6); q.lineTo(9, 4); q.lineTo(15, 6); q.lineTo(21, 4); q.lineTo(21, 18);
                    q.lineTo(15, 20); q.lineTo(9, 18); q.lineTo(3, 20); q.close();
                    q.moveTo(9, 4); q.lineTo(9, 18); q.moveTo(15, 6); q.lineTo(15, 20);
                    cv.drawPath(q, p); break;
                default: // chevron
                    p.setStrokeWidth(2.4f);
                    q.moveTo(9, 5); q.lineTo(16, 12); q.lineTo(9, 19);
                    cv.drawPath(q, p);
            }
            cv.restore();
        }
    }

    static View icon(Context c, int type, int color, int sizeDp) {
        IconView v = new IconView(c, type, color);
        v.setLayoutParams(new LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp)));
        return v;
    }

    /** Rounded tinted tile holding an icon. */
    static View iconTile(Context c, int type, int tint, int sizeDp) {
        FrameLayout f = new FrameLayout(c);
        f.setBackground(shape(c, (tint & 0x00FFFFFF) | 0x33000000, (tint & 0x00FFFFFF) | 0x66000000, 16));
        IconView v = new IconView(c, type, tint);
        int in = dp(c, sizeDp * 0.52f);
        f.addView(v, new FrameLayout.LayoutParams(in, in, android.view.Gravity.CENTER));
        f.setLayoutParams(new LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp)));
        return f;
    }

    /** Rounded pill with a stroke, used for status chips. */
    static void pill(Context c, TextView t) {
        t.setBackground(shape(c, 0x66012C33, STROKE, 24));
        t.setPadding(dp(c, 14), dp(c, 8), dp(c, 14), dp(c, 8));
        t.setGravity(android.view.Gravity.CENTER);
    }

    /** Horizontal progress bar: frac 0..1. */
    static View bar(Context c, float frac, int color) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setBackground(shape(c, 0x55000000, 0, 4));
        frac = Math.max(0.03f, Math.min(1f, frac));
        View fill = new View(c);
        fill.setBackground(shape(c, color, 0, 4));
        l.addView(fill, new LinearLayout.LayoutParams(0, dp(c, 8), frac));
        l.addView(new View(c), new LinearLayout.LayoutParams(0, dp(c, 8), 1f - frac));
        return l;
    }

    /** Screen content above a bottom navigation bar. tab: 0 Home, 1 Pilot, 2 Events, 3 Profile, 4 Settings. */
    static View withNav(Context c, View content, int tab, String[] labels, final View.OnClickListener[] clicks) {
        LinearLayout root = new LinearLayout(c);
        root.setOrientation(LinearLayout.VERTICAL);
        root.addView(content, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        LinearLayout bar = new LinearLayout(c);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackground(shape(c, 0xF2012026, 0, 0));
        bar.setPadding(dp(c, 6), dp(c, 6), dp(c, 6), dp(c, 8));
        int[] icons = {ICON_HOME, ICON_PLANE, ICON_CAL, ICON_PERSON, ICON_GEAR};
        for (int i = 0; i < 5; i++) {
            LinearLayout it = new LinearLayout(c);
            it.setOrientation(LinearLayout.VERTICAL);
            it.setGravity(android.view.Gravity.CENTER);
            it.setPadding(0, dp(c, 6), 0, dp(c, 6));
            boolean on = i == tab;
            if (on) it.setBackground(shape(c, 0x334FE3D0, 0, 18));
            else it.setBackground(ripple(c, 0x00000000, 0, 18));
            IconView ic = new IconView(c, icons[i], on ? CYAN : DIM);
            it.addView(ic, new LinearLayout.LayoutParams(dp(c, 24), dp(c, 24)));
            TextView t = new TextView(c);
            t.setText(labels[i]);
            t.setTextSize(11);
            t.setSingleLine(true);
            t.setGravity(android.view.Gravity.CENTER);
            t.setTextColor(on ? CYAN : DIM);
            if (on) t.setTypeface(Typeface.DEFAULT_BOLD);
            it.addView(t);
            it.setOnClickListener(clicks[i]);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            lp.leftMargin = dp(c, 3); lp.rightMargin = dp(c, 3);
            bar.addView(it, lp);
        }
        root.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return root;
    }
}
