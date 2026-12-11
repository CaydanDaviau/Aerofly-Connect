package com.aeroflyconnect.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CompoundButton;
import android.widget.SeekBar;
import android.widget.Spinner;
import android.widget.Toast;
import android.widget.Switch;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Set;

/** Start screen (Pilot / Controller) and the Pilot screen. */
public class MainActivity extends Activity {

    private final Handler ui = new Handler();
    private Runnable ticker;
    private TextView status;
    private Button startStop;
    private EditText callsignBox;
    private int pad;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        pad = (int) (24 * getResources().getDisplayMetrics().density);
        showStart();
    }

    @Override
    protected void onDestroy() {
        stopTicker();
        leaveSettings();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (status != null || inSettings) { inSettings = false; showStart(); } else super.onBackPressed();
    }

    private LinearLayout column() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(Ui.dp(this, 20), Ui.dp(this, 28), Ui.dp(this, 20), Ui.dp(this, 24));
        return root;
    }

    private TextView text(String s, int size, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(Ui.TXT);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private TextView dim(String s, int size) {
        TextView t = text(s, size, false);
        t.setTextColor(Ui.DIM);
        return t;
    }

    /** Small dim caption above a field or control. */
    private TextView fieldLabel(String s) {
        TextView t = dim(s, 12);
        t.setPadding(0, pad / 2, 0, pad / 8);
        return t;
    }

    /** A rounded card with a cyan caps title, added to root. */
    private LinearLayout section(LinearLayout root, String title) {
        LinearLayout c = Ui.card(this);
        c.addView(Ui.heading(this, title));
        root.addView(c, Ui.lp(this, 14));
        return c;
    }

    private Switch sw(String label, boolean on, CompoundButton.OnCheckedChangeListener l) {
        Switch s = new Switch(this);
        s.setText(label);
        s.setTextSize(15);
        s.setPadding(0, pad / 2, 0, pad / 6);
        s.setChecked(on);
        Ui.toggle(s);
        s.setOnCheckedChangeListener(l);
        return s;
    }

    private View menuCard(String title, String sub, View.OnClickListener click) {
        LinearLayout c = Ui.card(this);
        c.setBackground(Ui.ripple(this, Ui.CARD, Ui.STROKE, 16));
        c.setOnClickListener(click);
        TextView t = text(title, 20, true);
        t.setTextColor(Ui.CYAN);
        c.addView(t);
        TextView d = dim(sub, 13);
        d.setPadding(0, pad / 6, 0, 0);
        c.addView(d);
        return c;
    }

    /** Small round icon button in a top corner of the start screen. */
    private View cornerIcon(String glyph, String desc, int gravity, View.OnClickListener click) {
        TextView t = new TextView(this);
        t.setText(glyph);
        t.setTextSize(20);
        t.setTextColor(Ui.TXT);
        t.setGravity(Gravity.CENTER);
        t.setContentDescription(desc);
        t.setBackground(Ui.ripple(this, 0xCC012C33, Ui.STROKE, 20));
        t.setOnClickListener(click);
        android.widget.FrameLayout.LayoutParams lp = new android.widget.FrameLayout.LayoutParams(Ui.dp(this, 40), Ui.dp(this, 40), gravity);
        lp.setMargins(Ui.dp(this, 12), Ui.dp(this, 36), Ui.dp(this, 12), 0);
        t.setLayoutParams(lp);
        return t;
    }

    /** Wraps a screen in the bottom navigation bar. */
    private View nav(View content, int tab) {
        String[] labels = {Api.t(this, "Home", "Início"), Api.t(this, "Pilot", "Piloto"), Api.t(this, "Events", "Eventos"),
                Api.t(this, "Profile", "Perfil"), Api.t(this, "Settings", "Ajustes")};
        View.OnClickListener[] cl = {
            new View.OnClickListener() { @Override public void onClick(View v) { showStart(); } },
            new View.OnClickListener() { @Override public void onClick(View v) { showPilot(); } },
            new View.OnClickListener() { @Override public void onClick(View v) {
                startActivity(new Intent(MainActivity.this, ControllerActivity.class).putExtra("page", "events")); } },
            new View.OnClickListener() { @Override public void onClick(View v) { showProfile(); } },
            new View.OnClickListener() { @Override public void onClick(View v) { showSettings(); } }};
        return Ui.withNav(this, content, tab, labels, cl);
    }

    /** Screen header: big title, dim subtitle. */
    private LinearLayout header(String title, String sub, View right) {
        LinearLayout h = new LinearLayout(this);
        h.setOrientation(LinearLayout.HORIZONTAL);
        h.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.addView(text(title, 26, true));
        l.addView(dim(sub, 13));
        h.addView(l, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        if (right != null) h.addView(right);
        return h;
    }

    /** Home grid card: tinted icon tile, chevron, title, description. */
    private LinearLayout gridCard(int icon, int tint, String title, String sub, View.OnClickListener click) {
        LinearLayout c = Ui.card(this);
        c.setBackground(Ui.ripple(this, Ui.CARD, Ui.STROKE, 20));
        c.setOnClickListener(click);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(Ui.iconTile(this, icon, tint, 44));
        View sp = new View(this);
        top.addView(sp, new LinearLayout.LayoutParams(0, 1, 1f));
        top.addView(Ui.icon(this, Ui.ICON_CHEVRON, Ui.DIM, 16));
        c.addView(top);
        TextView t = text(title, 18, true);
        t.setPadding(0, pad / 2, 0, 0);
        c.addView(t);
        TextView d = dim(sub, 12);
        d.setPadding(0, pad / 8, 0, 0);
        c.addView(d);
        return c;
    }

    /** Two cards side by side. */
    private void gridRow(LinearLayout root, View a, View b) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams pa = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
        pa.rightMargin = Ui.dp(this, 7);
        LinearLayout.LayoutParams pb = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
        pb.leftMargin = Ui.dp(this, 7);
        r.addView(a, pa);
        r.addView(b, pb);
        root.addView(r, Ui.lp(this, 14));
    }

    // ---------- Start screen ----------
    private void showStart() {
        stopTicker();
        leaveSettings();
        status = null;
        inSettings = false;
        LinearLayout root = column();
        root.setGravity(Gravity.CENTER_HORIZONTAL);

        TextView info = text("v" + BuildConfig.VERSION_NAME, 12, true);
        info.setTextColor(Ui.CYAN);
        info.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        Ui.pill(this, info);
        root.addView(info, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        TextView title = text("", 28, true);
        android.text.SpannableString ts = new android.text.SpannableString("AEROFLY CONNECT");
        ts.setSpan(new android.text.style.ForegroundColorSpan(Ui.CYAN), 8, 15, 0);
        title.setText(ts);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, pad / 2, 0, 0);
        root.addView(title);
        TextView subt = dim(Api.t(this, "Live Multiplayer & Virtual ATC Network", "Multiplayer ao vivo e rede ATC virtual"), 14);
        subt.setGravity(Gravity.CENTER);
        root.addView(subt);

        menuOnline = dim("", 13);
        menuOnline.setTypeface(Typeface.MONOSPACE);
        Ui.pill(this, menuOnline);
        menuOnline.setVisibility(View.GONE);
        root.addView(menuOnline, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        ((LinearLayout.LayoutParams) menuOnline.getLayoutParams()).topMargin = Ui.dp(this, 16);
        menuUpd = text("", 14, true);
        menuUpd.setGravity(Gravity.CENTER);
        menuUpd.setTextColor(0xFFFFC107);
        menuUpd.setVisibility(View.GONE);
        menuUpd.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/CaydanDaviau/Aerofly-Connect/releases/tag/android-latest")));
        } });
        root.addView(menuUpd, Ui.lp(this, 10));
        menuCrash = text("", 15, true);
        menuCrash.setGravity(Gravity.CENTER);
        menuCrash.setTextColor(Ui.RED);
        menuCrash.setPadding(pad / 2, pad / 2, pad / 2, pad / 2);
        menuCrash.setBackground(Ui.shape(this, 0xE6012C33, Ui.RED, 14));
        menuCrash.setVisibility(View.GONE);
        root.addView(menuCrash, Ui.lp(this, 12));

        View cPilot = gridCard(Ui.ICON_PLANE, Ui.CYAN, Api.t(this, "Pilot", "Piloto"),
                Api.t(this, "Share position & receive ATC clearances", "Compartilhe posição e receba autorizações do ATC"),
                new View.OnClickListener() { @Override public void onClick(View v) { showPilot(); } });
        View cCtl = gridCard(Ui.ICON_RADAR, 0xFF4FB4FF, Api.t(this, "Controller", "Controlador"),
                Api.t(this, "Monitor live radar & vector traffic", "Veja o radar ao vivo e vetore o tráfego"),
                new View.OnClickListener() { @Override public void onClick(View v) {
                    startActivity(new Intent(MainActivity.this, ControllerActivity.class)); } });
        View cTrain = gridCard(Ui.ICON_HEADSET, Ui.AMBER, Api.t(this, "Training", "Treino"),
                Api.t(this, "Practice Tower & Approach with AI traffic", "Pratique Torre e Aproximação com tráfego IA"),
                new View.OnClickListener() { @Override public void onClick(View v) {
                    startActivity(new Intent(MainActivity.this, ControllerActivity.class).putExtra("page", "train")); } });
        View cEv = gridCard(Ui.ICON_CAL, 0xFFB48CFF, Api.t(this, "Events", "Eventos"),
                Api.t(this, "Scheduled flights & ATC slots: sign up", "Voos e posições ATC agendados: inscreva-se"),
                new View.OnClickListener() { @Override public void onClick(View v) {
                    startActivity(new Intent(MainActivity.this, ControllerActivity.class).putExtra("page", "events")); } });
        menuEvTitle = (TextView) ((LinearLayout) cEv).getChildAt(1);
        menuEvBase = menuEvTitle.getText().toString();
        gridRow(root, cPilot, cCtl);
        gridRow(root, cTrain, cEv);

        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        sv.addView(root);
        setContentView(nav(Ui.withBackground(this, sv, R.drawable.bg_start), 0));
        startMenuTick();
    }

    // ---------- Start screen: online count + crash timeout ----------
    private TextView menuOnline, menuCrash, menuUpd, menuEvTitle;
    private String menuEvBase = "";
    private Runnable menuTick;
    private int menuTicks;
    private String menuGroup = "";

    private void startMenuTick() {
        stopMenuTick();
        menuTicks = 0;
        menuTick = new Runnable() {
            @Override public void run() {
                if (menuOnline == null || menuTick != this) return;
                long left = Api.crashLeftMs(MainActivity.this);
                if (left > 0) {
                    menuCrash.setText(Api.t(MainActivity.this, "Timeout - you can fly again in ", "Tempo de espera - você poderá voar em ") + Api.mmss(left));
                    menuCrash.setVisibility(View.VISIBLE);
                } else menuCrash.setVisibility(View.GONE);
                // the online count goes through the WebSocket (one connection instead of a request every 15 s); during a flight the service owns the socket
                if (!PilotService.running) {
                    if (!menuGroup.equals(Api.group)) { menuGroup = Api.group; WsLink.close(); }
                    WsLink.ensure(Api.key(MainActivity.this), false, 0, 0, System.currentTimeMillis());
                }
                if (menuTicks++ % 15 == 0) fetchOnline();   // right away, then every 15 s
                ui.postDelayed(this, 1000);
            }
        };
        menuTick.run();
    }

    private void stopMenuTick() {
        if (menuTick != null) ui.removeCallbacks(menuTick);
        menuTick = null;
        if (!PilotService.running) WsLink.close();
    }

    /** True when version a ("1.1.3") is newer than b. */
    private static boolean newer(String a, String b) {
        if (a == null || a.isEmpty()) return false;
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p, q;
            try { p = i < x.length ? Integer.parseInt(x[i].replaceAll("\\D", "")) : 0; q = i < y.length ? Integer.parseInt(y[i].replaceAll("\\D", "")) : 0; } catch (Exception e) { return false; }
            if (p != q) return p > q;
        }
        return false;
    }

    private void fetchOnline() {
        final String key = Api.key(this);
        new Thread(new Runnable() {
            @Override public void run() {
                int n = -1, tw = 0; String latest = "", evs = "";
                try {
                    Api.Resp r = Api.request("GET", "/api/health", null, key);
                    if (r.code < 400) {
                        org.json.JSONObject j = new org.json.JSONObject(r.body);
                        n = j.has("pilots") ? j.optInt("pilots", -1) : j.optInt("active_clients", -1);
                        latest = j.optString("latest_android", ""); evs = j.optString("ev", ""); tw = j.optInt("towers", 0);
                    }
                } catch (Exception ignored) { }
                final int fn = n, ftw = tw; final String fl = latest, fev = evs;
                ui.post(new Runnable() {
                    @Override public void run() {
                        TextView u = menuUpd;
                        if (u != null) {
                            boolean old = newer(fl, BuildConfig.VERSION_NAME);
                            u.setVisibility(old ? View.VISIBLE : View.GONE);
                            if (old) u.setText(Api.t(MainActivity.this, "Update available: v" + fl + " (tap to download)", "Atualização disponível: v" + fl + " (toque para baixar)"));
                        }
                        if (menuEvTitle != null) {   // dot: green = live now, amber = upcoming
                            if (fev.isEmpty()) menuEvTitle.setText(menuEvBase);
                            else {
                                android.text.SpannableString sp = new android.text.SpannableString("\u25CF " + menuEvBase);
                                sp.setSpan(new android.text.style.ForegroundColorSpan("live".equals(fev) ? 0xFF3DFF7A : 0xFFFFB000), 0, 1, 0);
                                menuEvTitle.setText(sp);
                            }
                        }
                        TextView v = menuOnline;
                        if (v == null) return;
                        if (fn < 0) { v.setVisibility(View.GONE); return; }
                        v.setText("\u25CF " + fn + Api.t(MainActivity.this, fn == 1 ? " Pilot Online" : " Pilots Online", fn == 1 ? " Piloto Online" : " Pilotos Online")
                                + "  \u2022  " + ftw + Api.t(MainActivity.this, " ATC Active", " ATC Ativo"));
                        v.setTextColor(Ui.CYAN);
                        v.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                        v.setVisibility(View.VISIBLE);
                    }
                });
            }
        }, "online-count").start();
    }

    // ---------- Settings ----------
    private boolean inSettings;
    private boolean awaitingOverlay;

    @Override protected void onStart() { super.onStart(); EventAlarm.visible++; }
    @Override protected void onStop() { super.onStop(); EventAlarm.visible = Math.max(0, EventAlarm.visible - 1); }

    @Override
    protected void onResume() {
        super.onResume();
        // Back from the system permission screen: redraw Settings with the new state.
        if (awaitingOverlay) { awaitingOverlay = false; if (inSettings) showSettings(); }
    }

    // ---------- Profile: nickname (server) + flight time + ATC time ----------
    private LinearLayout statCard(int icon, int tint, String label, TextView value, String sub) {
        LinearLayout c = Ui.card(this);
        c.setBackground(Ui.shape(this, Ui.CARD, Ui.STROKE, 18));
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView l = dim(label, 13);
        top.addView(l, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        top.addView(Ui.icon(this, icon, tint, 20));
        c.addView(top);
        value.setTextSize(24);
        value.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        value.setPadding(0, pad / 3, 0, 0);
        c.addView(value);
        c.addView(dim(sub, 12));
        return c;
    }

    private void showProfile() {
        stopTicker();
        leaveSettings();
        status = null;
        inSettings = true;   // Back returns to the start screen
        LinearLayout root = column();
        final TextView rep = text("-- ", 16, true);
        rep.setTextColor(Ui.CYAN);
        rep.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        Ui.pill(this, rep);
        root.addView(header(Api.t(this, "Pilot & ATC Logbook", "Diário de piloto e ATC"), Api.t(this, "Career hours, ratings & conduct", "Horas, níveis e conduta"), rep));

        // nickname card with initials avatar and save-check button
        LinearLayout nc = Ui.card(this);
        nc.setOrientation(LinearLayout.HORIZONTAL);
        nc.setGravity(Gravity.CENTER_VERTICAL);
        final TextView avatar = text("--", 22, true);
        avatar.setGravity(Gravity.CENTER);
        avatar.setTextColor(Ui.CYAN);
        avatar.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        avatar.setBackground(Ui.shape(this, 0x66004854, Ui.STROKE, 18));
        nc.addView(avatar, new LinearLayout.LayoutParams(Ui.dp(this, 64), Ui.dp(this, 64)));
        LinearLayout nl = new LinearLayout(this);
        nl.setOrientation(LinearLayout.VERTICAL);
        nl.setPadding(Ui.dp(this, 14), 0, 0, 0);
        TextView cap = dim(Api.t(this, "CALLSIGN / NICKNAME", "INDICATIVO / APELIDO"), 11);
        cap.setTypeface(Typeface.DEFAULT_BOLD);
        cap.setLetterSpacing(0.08f);
        nl.addView(cap);
        LinearLayout nrow = new LinearLayout(this);
        nrow.setGravity(Gravity.CENTER_VERTICAL);
        final EditText nick = new EditText(this);
        nick.setSingleLine(true);
        nick.setTypeface(Typeface.MONOSPACE);
        nick.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(20)});
        Ui.field(this, nick);
        nrow.addView(nick, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        final FrameLayout save = new FrameLayout(this);
        save.setBackground(Ui.ripple(this, Ui.CYAN, 0, 10));
        save.addView(Ui.icon(this, Ui.ICON_CHECK, Ui.ON_ACCENT, 22), new FrameLayout.LayoutParams(Ui.dp(this, 22), Ui.dp(this, 22), Gravity.CENTER));
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(Ui.dp(this, 42), Ui.dp(this, 42));
        sp.leftMargin = Ui.dp(this, 8);
        nrow.addView(save, sp);
        nl.addView(nrow);
        nc.addView(nl, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(nc, Ui.lp(this, 16));

        // stat cards
        final TextView flight = text("--", 24, true), atc = text("--", 24, true), flights = text("--", 24, true), lands = text("--", 24, true);
        LinearLayout r1 = new LinearLayout(this);
        r1.addView(statCard(Ui.ICON_PLANE, Ui.CYAN, Api.t(this, "Flight Time", "Tempo de voo"), flight, Api.t(this, "In the air", "No ar")), pw(true));
        r1.addView(statCard(Ui.ICON_CHECK, 0xFF4FB4FF, Api.t(this, "Completed", "Concluídos"), flights, Api.t(this, "Logged flights", "Voos registrados")), pw(false));
        root.addView(r1, Ui.lp(this, 14));
        LinearLayout r2 = new LinearLayout(this);
        r2.addView(statCard(Ui.ICON_HEADSET, Ui.AMBER, Api.t(this, "ATC Time", "Tempo de ATC"), atc, Api.t(this, "Holding division", "Com uma divisão")), pw(true));
        r2.addView(statCard(Ui.ICON_PLANE, 0xFFB48CFF, Api.t(this, "Landings", "Pousos"), lands, Api.t(this, "Touchdowns", "Toques")), pw(false));
        root.addView(r2, Ui.lp(this, 14));

        // flight logbook (web page: every completed flight of the signed-in account)
        LinearLayout lgc = Ui.card(this);
        lgc.setOrientation(LinearLayout.HORIZONTAL);
        lgc.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout lgt = new LinearLayout(this);
        lgt.setOrientation(LinearLayout.VERTICAL);
        lgt.addView(text(Api.t(this, "Flight logbook", "Diário de voo"), 16, true));
        lgt.addView(dim(Api.t(this, "Every flight saved after you land (account needed)", "Todo voo salvo após o pouso (precisa de conta)"), 12));
        lgc.addView(lgt, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        lgc.addView(Ui.icon(this, Ui.ICON_CHEVRON, Ui.CYAN, 22), new LinearLayout.LayoutParams(Ui.dp(this, 22), Ui.dp(this, 22)));
        lgc.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            startActivity(new Intent(MainActivity.this, ControllerActivity.class).putExtra("page", "logbook")); } });
        root.addView(lgc, Ui.lp(this, 14));

        // friends (web page: requests, who is online, map follow)
        LinearLayout frc = Ui.card(this);
        frc.setOrientation(LinearLayout.HORIZONTAL);
        frc.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout frt = new LinearLayout(this);
        frt.setOrientation(LinearLayout.VERTICAL);
        frt.addView(text(Api.t(this, "Friends", "Amigos"), 16, true));
        frt.addView(dim(Api.t(this, "Add pilots by account name, see who is flying", "Adicione pilotos pelo nome da conta e veja quem está voando"), 12));
        frc.addView(frt, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        frc.addView(Ui.icon(this, Ui.ICON_CHEVRON, Ui.CYAN, 22), new LinearLayout.LayoutParams(Ui.dp(this, 22), Ui.dp(this, 22)));
        frc.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) {
            startActivity(new Intent(MainActivity.this, ControllerActivity.class).putExtra("page", "friends")); } });
        root.addView(frc, Ui.lp(this, 14));

        // rank progression
        LinearLayout rk = Ui.card(this);
        rk.addView(Ui.heading(this, Api.t(this, "Rank progression", "Progressão de nível")));
        LinearLayout pr = new LinearLayout(this);
        pr.setGravity(Gravity.CENTER_VERTICAL);
        pr.setPadding(0, pad / 2, 0, 0);
        pr.addView(text(Api.t(this, "Pilot Grade", "Nível de piloto"), 16, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        final TextView pBadge = text("--", 13, true);
        pBadge.setTextColor(Ui.CYAN);
        pBadge.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        pBadge.setBackground(Ui.shape(this, 0x55004854, Ui.CYAN, 14));
        pBadge.setPadding(Ui.dp(this, 12), Ui.dp(this, 4), Ui.dp(this, 12), Ui.dp(this, 4));
        pr.addView(pBadge);
        rk.addView(pr);
        final LinearLayout pBarBox = new LinearLayout(this);
        pBarBox.setOrientation(LinearLayout.VERTICAL);
        pBarBox.addView(Ui.bar(this, 0.03f, Ui.CYAN), Ui.lp(this, 8));
        rk.addView(pBarBox);
        LinearLayout pl = new LinearLayout(this);
        final TextView pLeft = dim("", 12), pRight = dim("", 12);
        pLeft.setTypeface(Typeface.MONOSPACE); pRight.setTypeface(Typeface.MONOSPACE); pRight.setGravity(Gravity.END);
        pl.addView(pLeft, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        pl.addView(pRight, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.4f));
        rk.addView(pl, Ui.lp(this, 6));
        View div = new View(this);
        div.setBackgroundColor(0x221E7480);
        rk.addView(div, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 1));
        ((LinearLayout.LayoutParams) div.getLayoutParams()).topMargin = Ui.dp(this, 14);
        LinearLayout cr = new LinearLayout(this);
        cr.setGravity(Gravity.CENTER_VERTICAL);
        cr.setPadding(0, pad / 2, 0, 0);
        cr.addView(text(Api.t(this, "Controller Grade", "Nível de controlador"), 16, true), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        final TextView cBadge = text("--", 13, true);
        cBadge.setTextColor(0xFF4FB4FF);
        cBadge.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        cBadge.setBackground(Ui.shape(this, 0x55123C5A, 0xFF4FB4FF, 14));
        cBadge.setPadding(Ui.dp(this, 12), Ui.dp(this, 4), Ui.dp(this, 12), Ui.dp(this, 4));
        cr.addView(cBadge);
        rk.addView(cr);
        final LinearLayout cBarBox = new LinearLayout(this);
        cBarBox.setOrientation(LinearLayout.VERTICAL);
        cBarBox.addView(Ui.bar(this, 0.03f, 0xFF4FB4FF), Ui.lp(this, 8));
        rk.addView(cBarBox);
        LinearLayout cl = new LinearLayout(this);
        final TextView cLeft = dim("", 12), cRight = dim("", 12);
        cLeft.setTypeface(Typeface.MONOSPACE); cRight.setTypeface(Typeface.MONOSPACE); cRight.setGravity(Gravity.END);
        cl.addView(cLeft, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        cl.addView(cRight, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        rk.addView(cl, Ui.lp(this, 6));
        root.addView(rk, Ui.lp(this, 14));

        final String key = Api.key(this);
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    Api.Resp r = Api.request("GET", "/api/profile", null, key);
                    if (r.code < 400) {
                        final org.json.JSONObject j = new org.json.JSONObject(r.body);
                        ui.post(new Runnable() {
                            @Override public void run() {
                                if (!inSettings) return;
                                String nk = j.optString("nick", "");
                                nick.setText(nk);
                                avatar.setText(nk.isEmpty() ? "--" : nk.substring(0, Math.min(2, nk.length())).toUpperCase());
                                long fs = j.optLong("flight_s", 0);
                                flight.setText(hmShort(fs));
                                atc.setText(hmShort(j.optLong("atc_s", 0)));
                                flights.setText(String.valueOf(j.optLong("flights", 0)));
                                lands.setText(String.valueOf(j.optLong("landings", 0)));
                                int st = (int) j.optLong("stars", 0); StringBuilder sr = new StringBuilder(); for (int q = 0; q < 5; q++) sr.append(q < st ? "\u2605" : "\u2606");
                                rep.setText(j.optLong("rep", 500) + " " + sr);
                                // pilot grade: thresholds in hours
                                String pg = j.optString("pilot_grade", "--");
                                pBadge.setText(pg);
                                String[] gn = {"Student", "Private Pilot", "Commercial", "Captain"};
                                int[] gh = {0, 5, 25, 100};
                                double hrs = fs / 3600.0;
                                int cur = 0; for (int q = 0; q < 4; q++) if (hrs >= gh[q]) cur = q;
                                pLeft.setText(hmShort(fs) + " " + Api.t(MainActivity.this, "flown", "voadas"));
                                pBarBox.removeAllViews();
                                if (cur >= 3) {
                                    pBarBox.addView(Ui.bar(MainActivity.this, 1f, Ui.CYAN), Ui.lp(MainActivity.this, 8));
                                    pRight.setText(Api.t(MainActivity.this, "Top grade", "Nível máximo"));
                                } else {
                                    float f = (float) ((hrs - gh[cur]) / (gh[cur + 1] - gh[cur]));
                                    pBarBox.addView(Ui.bar(MainActivity.this, f, Ui.CYAN), Ui.lp(MainActivity.this, 8));
                                    pRight.setText(Api.t(MainActivity.this, "Next: ", "Próximo: ") + gn[cur + 1] + " (" + gh[cur + 1] + "h)");
                                }
                                // controller grade
                                boolean allRoles = j.optBoolean("all_roles", false);
                                cBadge.setText(allRoles ? Api.t(MainActivity.this, "All roles", "Todas as funções") : j.optString("atc_grade_name", "--"));
                                String ng = j.optString("next_grade", "");
                                org.json.JSONArray rq = j.optJSONArray("next_req");
                                cBarBox.removeAllViews();
                                if (allRoles || ng.isEmpty() || rq == null || rq.length() == 0) {
                                    cBarBox.addView(Ui.bar(MainActivity.this, allRoles ? 1f : 0.03f, 0xFF4FB4FF), Ui.lp(MainActivity.this, 8));
                                    cLeft.setText(allRoles ? Api.t(MainActivity.this, "ATC Network member", "Membro da rede ATC") : "");
                                    cRight.setText(ng.isEmpty() ? Api.t(MainActivity.this, "Top grade", "Nível máximo") : Api.t(MainActivity.this, "Next: ", "Próximo: ") + ng);
                                } else {
                                    double sum = 0; StringBuilder sb = new StringBuilder();
                                    for (int i = 0; i < rq.length(); i++) {
                                        org.json.JSONObject q = rq.optJSONObject(i); if (q == null) continue;
                                        String k = q.optString("k"); long have = q.optLong("have"), need = q.optLong("need");
                                        sum += need > 0 ? Math.min(1.0, (double) have / need) : 1;
                                        String nm = k.equals("atc_s") ? "ATC" : k.equals("gw") ? Api.t(MainActivity.this, "Ground", "Solo") : k.equals("ops") ? "OPS" : "APP";
                                        boolean isTime = k.endsWith("_s");
                                        sb.append(i > 0 ? "  " : "").append(nm).append(' ').append(isTime ? (have / 360) / 10.0 + "/" + (need / 3600) : have + "/" + need);
                                    }
                                    cBarBox.addView(Ui.bar(MainActivity.this, (float) (sum / rq.length()), 0xFF4FB4FF), Ui.lp(MainActivity.this, 8));
                                    cLeft.setText(sb.toString());
                                    cRight.setText(Api.t(MainActivity.this, "Next: ", "Próximo: ") + ng);
                                }
                            }
                        });
                    }
                } catch (Exception ignored) { }
            }
        }).start();
        save.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                final String n = nick.getText().toString().trim();
                new Thread(new Runnable() {
                    @Override public void run() {
                        int code = -1; String why = "";
                        try {
                            Api.Resp r = Api.request("PUT", "/api/profile", new org.json.JSONObject().put("nick", n).toString(), key);
                            code = r.code; why = r.body;
                        } catch (Exception e) { why = String.valueOf(e); }
                        final boolean fok = code >= 200 && code < 400;
                        final String fmsg = code < 0 ? Api.t(MainActivity.this, "No connection", "Sem conexão") : "HTTP " + code + " " + (why.length() > 80 ? why.substring(0, 80) : why);
                        ui.post(new Runnable() {
                            @Override public void run() {
                                Toast.makeText(MainActivity.this, fok ? Api.t(MainActivity.this, "Saved", "Salvo") : fmsg, Toast.LENGTH_LONG).show();
                            }
                        });
                    }
                }).start();
            }
        });
        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(nav(Ui.withBackground(this, sv, R.drawable.bg_settings), 3));
    }

    private LinearLayout.LayoutParams pw(boolean left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
        if (left) p.rightMargin = Ui.dp(this, 7); else p.leftMargin = Ui.dp(this, 7);
        return p;
    }

    private static String hmShort(long s) {
        long m = s / 60;
        return (m / 60) + "h " + String.format(java.util.Locale.US, "%02d", m % 60) + "m";
    }

    private static String hm(long s) {
        long m = s / 60;
        return (m / 60) + " h " + String.format(java.util.Locale.US, "%02d", m % 60) + " min";
    }

    private void showSettings() {
        stopTicker();
        status = null;
        inSettings = true;
        LinearLayout root = column();
        root.addView(header(Api.t(this, "Settings", "Configurações"), Api.t(this, "Account, private network & simulator link", "Conta, rede privada e conexão com o simulador"), null));

        // ----- Account -----
        LinearLayout acc = section(root, Api.t(this, "Account", "Conta"));
        final String accName = Api.accountName(this);
        if (!accName.isEmpty()) {
            acc.addView(text(Api.t(this, "Signed in as ", "Conectado como ") + accName, 18, true));
            TextView ah = dim(Api.t(this, "Your hours and profile follow you on every device you sign in on.",
                    "Suas horas e perfil acompanham você em qualquer aparelho em que entrar."), 13);
            ah.setPadding(0, pad / 4, 0, pad / 2);
            acc.addView(ah);
            final EditText po = addField(acc, Api.t(this, "Current password", "Senha atual"), "", false, false);
            po.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
            final EditText pn = addField(acc, Api.t(this, "New password (6+ characters)", "Nova senha (6+ caracteres)"), "", false, false);
            pn.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
            Button chg = Ui.button(this, Api.t(this, "Change password", "Alterar senha"), Ui.SECONDARY);
            acc.addView(chg, Ui.lp(this, 8));
            chg.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    final String o0 = po.getText().toString(), n0 = pn.getText().toString();
                    final String tk0 = Api.token(MainActivity.this);
                    new Thread(new Runnable() { @Override public void run() {
                        String msg;
                        try {
                            Api.Resp r = Api.request("POST", "/api/account/password", new org.json.JSONObject().put("old", o0).put("new", n0).toString(), tk0);
                            String er = ""; try { er = new org.json.JSONObject(r.body).optString("error", ""); } catch (Exception ignored) { }
                            msg = r.code < 400 ? Api.t(MainActivity.this, "Password changed. Other devices were signed out.", "Senha alterada. Outros aparelhos foram desconectados.")
                                    : er.equals("bad_password") ? Api.t(MainActivity.this, "Password must have 6+ characters", "A senha deve ter 6+ caracteres")
                                    : er.equals("bad_login") ? Api.t(MainActivity.this, "Wrong current password", "Senha atual incorreta")
                                    : er.equals("too_many_attempts") ? Api.t(MainActivity.this, "Too many attempts, wait 10 min", "Muitas tentativas, espere 10 min")
                                    : "HTTP " + r.code;
                        } catch (Exception e) { msg = Api.t(MainActivity.this, "No connection", "Sem conexão"); }
                        final String m2 = msg;
                        ui.post(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, m2, Toast.LENGTH_LONG).show(); po.setText(""); pn.setText(""); } });
                    } }).start();
                }
            });
            Button out = Ui.button(this, Api.t(this, "Sign out", "Sair"), Ui.SECONDARY);
            acc.addView(out, Ui.lp(this, 8));
            out.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (PilotService.running) { Toast.makeText(MainActivity.this, Api.t(MainActivity.this, "Stop the flight first.", "Pare o voo primeiro."), Toast.LENGTH_SHORT).show(); return; }
                    final String tk = Api.token(MainActivity.this);
                    Api.setAccount(MainActivity.this, "", "");
                    new Thread(new Runnable() { @Override public void run() { try { Api.request("POST", "/api/account/logout", "{}", tk); } catch (Exception ignored) { } } }).start();
                    showSettings();
                }
            });
        } else {
            final EditText an = addField(acc, Api.t(this, "Account name", "Nome da conta"), "", false, false);
            an.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
            final EditText ap = addField(acc, Api.t(this, "Password (6+ characters)", "Senha (6+ caracteres)"), "", false, false);
            ap.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            TextView ah = dim(Api.t(this, "Optional. Signing in or creating an account adds this device's hours to it. No email: a forgotten password cannot be recovered.",
                    "Opcional. Entrar ou criar conta soma as horas deste aparelho. Sem e-mail: senha esquecida não pode ser recuperada."), 13);
            ah.setPadding(0, pad / 4, 0, pad / 2);
            acc.addView(ah);
            final Button login = Ui.button(this, Api.t(this, "Log in", "Entrar"), Ui.PRIMARY);
            Button reg = Ui.button(this, Api.t(this, "Create account", "Criar conta"), Ui.SECONDARY);
            acc.addView(login, Ui.lp(this, 8));
            acc.addView(reg, Ui.lp(this, 8));
            View.OnClickListener go = new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (PilotService.running) { Toast.makeText(MainActivity.this, Api.t(MainActivity.this, "Stop the flight first.", "Pare o voo primeiro."), Toast.LENGTH_SHORT).show(); return; }
                    final boolean isReg = v != login;
                    final String n = an.getText().toString().trim(), pw = ap.getText().toString();
                    if (n.isEmpty() || pw.isEmpty()) return;
                    final String dk = Api.deviceKey(MainActivity.this);
                    new Thread(new Runnable() {
                        @Override public void run() {
                            String msg; boolean okk = false; String tk = "", nm = "";
                            try {
                                org.json.JSONObject o = new org.json.JSONObject();
                                o.put("name", n); o.put("password", pw);
                                Api.Resp r = Api.request("POST", isReg ? "/api/account/register" : "/api/account/login", o.toString(), dk);
                                String err = "";
                                try { org.json.JSONObject j = new org.json.JSONObject(r.body); err = j.optString("error", ""); tk = j.optString("token", ""); nm = j.optString("name", n); } catch (Exception ignored) { }
                                if (r.code < 300 && !tk.isEmpty()) { okk = true; msg = Api.t(MainActivity.this, "Signed in as ", "Conectado como ") + nm; }
                                else if (err.equals("name_taken")) msg = Api.t(MainActivity.this, "That name is taken.", "Esse nome já existe.");
                                else if (err.equals("bad_name")) msg = Api.t(MainActivity.this, "Name: 3-20 letters, digits, _ . -", "Nome: 3-20 letras, números, _ . -");
                                else if (err.equals("bad_password")) msg = Api.t(MainActivity.this, "Password must have 6+ characters.", "A senha precisa ter 6+ caracteres.");
                                else if (err.equals("bad_login")) msg = Api.t(MainActivity.this, "Wrong name or password.", "Nome ou senha incorretos.");
                                else if (err.equals("too_many_attempts")) msg = Api.t(MainActivity.this, "Too many attempts. Try again in 10 minutes.", "Muitas tentativas. Tente em 10 minutos.");
                                else msg = Api.t(MainActivity.this, "Failed (HTTP ", "Falhou (HTTP ") + r.code + ")";
                            } catch (Exception e) { msg = Api.t(MainActivity.this, "No connection", "Sem conexão"); }
                            final boolean fok = okk; final String fm = msg, ftk = tk, fnm = nm;
                            ui.post(new Runnable() {
                                @Override public void run() {
                                    Toast.makeText(MainActivity.this, fm, Toast.LENGTH_LONG).show();
                                    if (fok) { Api.setAccount(MainActivity.this, ftk, fnm); if (inSettings) showSettings(); }
                                }
                            });
                        }
                    }).start();
                }
            };
            login.setOnClickListener(go);
            reg.setOnClickListener(go);
        }

        // ----- Group code -----
        LinearLayout grp = section(root, Api.t(this, "Aerofly Connect ATC Network", "Aerofly Connect ATC Network"));
        Api.key(this);   // loads Api.group
        final EditText grpIn = addField(grp, Api.t(this, "Network code from Discord (optional)", "Código da rede do Discord (opcional)"), Api.group, false, false);
        grpIn.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);   // no autocorrect/auto-capital
        grpIn.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void afterTextChanged(android.text.Editable e) { Api.setGroup(MainActivity.this, e.toString()); }
        });
        TextView grpHint = dim(Api.t(this, "Network members only see each other (separate from the public section). Takes effect at the next Start.",
                "Membros da rede só veem uns aos outros (separado da seção pública). Vale a partir do próximo Iniciar."), 13);
        grpHint.setPadding(0, pad / 4, 0, 0);
        grp.addView(grpHint);

        // ----- Sim on another device (first card) -----
        LinearLayout simc = section(root, Api.t(this, "Sim on a different device", "Sim em outro aparelho"));
        final LinearLayout simBox = new LinearLayout(this);
        simBox.setOrientation(LinearLayout.VERTICAL);
        simc.addView(sw(Api.t(this, "Aerofly runs on another device", "O Aerofly roda em outro aparelho"), Api.simRemote(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) {
                        Api.setSimRemote(MainActivity.this, on);
                        simBox.setVisibility(on ? View.VISIBLE : View.GONE);
                    }
                }));
        final EditText simip = addField(simBox, Api.t(this, "IP address of the device running the sim", "Endereço IP do aparelho que roda o sim"), Api.field(this, "simip"), false, false);
        simip.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void afterTextChanged(android.text.Editable e) { Api.setField(MainActivity.this, "simip", e.toString().trim()); }
        });
        TextView simHint = dim(Api.t(this, "Use its Wi-Fi IP on the same network or hotspot (not a 192.0.0.x mobile address). Takes effect at the next Start.",
                "Use o IP do Wi-Fi dele, na mesma rede ou ponto de acesso (não um endereço móvel 192.0.0.x). Vale a partir do próximo Iniciar."), 13);
        simHint.setPadding(0, pad / 4, 0, 0);
        simBox.addView(simHint);
        simBox.setVisibility(Api.simRemote(this) ? View.VISIBLE : View.GONE);
        simc.addView(simBox);

        // ----- Aerofly FS on a PC (UDP 49002) -----
        LinearLayout pcc = section(root, Api.t(this, "Aerofly FS on a PC", "Aerofly FS no PC"));
        pcc.addView(sw(Api.t(this, "Sim runs on a PC (UDP port 49002)", "O sim roda em um PC (porta UDP 49002)"), Api.pcMode(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) { Api.setPcMode(MainActivity.this, on); }
                }));
        String myIp = PcLink.localIp();
        TextView pcHint = dim(Api.t(this, "In Aerofly FS on the PC, turn on flight data output to this phone's IP address" + (myIp.isEmpty() ? " (connect to the same Wi-Fi or hotspot first)" : ": " + myIp) + ", port 49002. Phone and PC must be on the same network. Takes effect at the next Start; overrides the other-device option above.",
                "No Aerofly FS do PC, ative o envio de dados de voo para o IP deste celular" + (myIp.isEmpty() ? " (conecte antes à mesma rede Wi-Fi ou ponto de acesso)" : ": " + myIp) + ", porta 49002. Celular e PC precisam estar na mesma rede. Vale a partir do próximo Iniciar; substitui a opção de outro aparelho acima."), 13);
        pcHint.setPadding(0, pad / 4, 0, 0);
        pcc.addView(pcHint);

        LinearLayout lang = section(root, Api.t(this, "Language", "Idioma"));
        lang.addView(langRow(Api.t(this, "App language", "Idioma do app"), Api.uiLang(this), true));
        lang.addView(langRow(Api.t(this, "Voice language", "Idioma da voz"), Api.voiceLang(this), false));

        LinearLayout voice = section(root, Api.t(this, "ATC voice", "Voz do ATC"));
        voice.addView(sw(Api.t(this, "Speak ATC messages", "Falar mensagens do ATC"), Api.speakOn(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) { Api.setSpeakOn(MainActivity.this, on); }
                }));
        voice.addView(voiceRow());
        voice.addView(rateRow());

        // ----- Auto ATC on/off -----
        LinearLayout aa = section(root, Api.t(this, "Auto ATC", "ATC automático"));
        aa.addView(sw(Api.t(this, "Automatic ATC when no controller is online", "ATC automático quando não há controlador online"), Api.autoAtcOn(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) { Api.setAutoAtcOn(MainActivity.this, on); }
                }));
        TextView aaHint = dim(Api.t(this, "Off: no automatic clearances or messages, and requests get no automatic answer. A human controller still works normally. Takes effect within a few seconds.",
                "Desligado: sem autorizações ou mensagens automáticas, e os pedidos não recebem resposta automática. Um controlador humano continua normal. Vale em poucos segundos."), 13);
        aaHint.setPadding(0, pad / 4, 0, 0);
        aa.addView(aaHint);

        // ----- Voice chat (push-to-talk with the controller) -----
        LinearLayout vc = section(root, Api.t(this, "Voice chat", "Chat de voz"));
        vc.addView(sw(Api.t(this, "Push-to-talk voice with ATC (hear and send clips)", "Voz push-to-talk com o ATC (ouvir e enviar)"), Api.voiceOn(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) {
                        Api.setVoiceOn(MainActivity.this, on);
                        if (on && !Mic.permitted(MainActivity.this)) requestPermissions(new String[] { android.Manifest.permission.RECORD_AUDIO }, 4);
                    }
                }));
        TextView vcHint = dim(Api.t(this, "Needs the microphone permission (asked when you switch on). Takes effect at the next Start. with Voice off, controllers see that you cannot listen.",
                "Precisa da permissão do microfone (pedida ao ligar). Vale a partir do próximo Iniciar. com a voz desligada, os controladores veem que você não pode ouvir."), 13);
        vcHint.setPadding(0, pad / 4, 0, 0);
        vc.addView(vcHint);

        // ----- SimBrief (import a flight plan on the Pilot screen) -----
        LinearLayout sbc = section(root, "SimBrief");
        final EditText sbUser = addField(sbc, Api.t(this, "SimBrief username or Pilot ID", "Usuário ou Pilot ID do SimBrief"), Api.field(this, "sbuser"), false, false);
        sbUser.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void onTextChanged(CharSequence c, int a, int b, int d) { }
            @Override public void afterTextChanged(android.text.Editable e) { Api.setField(MainActivity.this, "sbuser", e.toString().trim()); }
        });
        TextView sbHint = dim(Api.t(this, "Then tap \"Import from SimBrief\" on the Pilot screen. Needs a generated plan and a public profile.",
                "Depois toque em \"Importar do SimBrief\" na tela do Piloto. Precisa de um plano gerado e perfil público."), 13);
        sbHint.setPadding(0, pad / 4, 0, 0);
        sbc.addView(sbHint);

        // ----- Floating ATC window (requests + Wilco / Unable over the sim) -----
        LinearLayout ov = section(root, Api.t(this, "ATC overlay", "Janela do ATC"));
        ov.addView(sw(Api.t(this, "Floating ATC window while flying", "Janela flutuante do ATC durante o voo"), Api.overlayOn(this),
                new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) { Api.setOverlayOn(MainActivity.this, on); }
                }));
        LinearLayout styleRow = new LinearLayout(this);
        styleRow.setOrientation(LinearLayout.HORIZONTAL);
        boolean full = Api.overlayFull(this);
        Button bFull = Ui.button(this, Api.t(this, "Full (tablet)", "Completo (tablet)"), full ? Ui.PRIMARY : Ui.SECONDARY);
        Button bComp = Ui.button(this, Api.t(this, "Compact (classic)", "Compacto (cl\u00E1ssico)"), full ? Ui.SECONDARY : Ui.PRIMARY);
        bFull.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { Api.setOverlayFull(MainActivity.this, true); showSettings(); } });
        bComp.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { Api.setOverlayFull(MainActivity.this, false); showSettings(); } });
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        sl.rightMargin = pad / 4;
        styleRow.addView(bFull, sl);
        styleRow.addView(bComp, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams srp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        srp.topMargin = pad / 4;
        ov.addView(styleRow, srp);
        ov.addView(dim(Api.t(this, "Full opens the tablet, Compact the classic window. Takes effect at the next Start.", "Completo abre o tablet, Compacto a janela cl\u00E1ssica. Vale a partir do pr\u00F3ximo Iniciar."), 13));
        boolean granted = Settings.canDrawOverlays(this);
        TextView ovState = dim(granted
                ? Api.t(this, "Permission granted. Takes effect at the next Start.", "Permissão concedida. Vale a partir do próximo Iniciar.")
                : Api.t(this, "Needs the \"Display over other apps\" permission.", "Precisa da permissão \"Exibir sobre outros apps\"."), 13);
        ovState.setPadding(0, pad / 4, 0, 0);
        ov.addView(ovState);
        if (!granted) {
            Button allow = Ui.button(this, Api.t(this, "Allow overlay permission", "Permitir janela flutuante"), Ui.SECONDARY);
            allow.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    awaitingOverlay = true;
                    startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
                }
            });
            ov.addView(allow, Ui.lp(this, 10));
        }

        // ----- Background radio (loops an audio file picked from the phone) -----
        LinearLayout radio = section(root, Api.t(this, "Background radio", "Rádio de fundo"));
        radio.addView(sw(Api.t(this, "Play background radio (Pilot and Controller)", "Tocar rádio de fundo (Piloto e Controlador)"),
                Api.radioOn(this), new CompoundButton.OnCheckedChangeListener() {
                    @Override public void onCheckedChanged(CompoundButton b, boolean on) {
                        Api.setRadioOn(MainActivity.this, on);
                        RadioPlayer.settingsChanged(MainActivity.this);
                    }
                }));

        radioFileLabel = dim("", 13);
        radioFileLabel.setPadding(0, pad / 4, 0, 0);
        showRadioName();
        radio.addView(radioFileLabel);
        Button pickBtn = Ui.button(this, Api.t(this, "Choose audio file", "Escolher arquivo de áudio"), Ui.SECONDARY);
        pickBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { pickRadioFile(); }
        });
        radio.addView(pickBtn, Ui.lp(this, 10));

        radio.addView(volRow(Api.t(this, "Volume - Pilot", "Volume - Piloto"), Api.volPilot(this), true));
        radio.addView(volRow(Api.t(this, "Volume - Controller", "Volume - Controlador"), Api.volCtl(this), false));

        testBtn = Ui.button(this, radioTesting ? Api.t(this, "Stop test", "Parar teste") : Api.t(this, "Test radio", "Testar rádio"), Ui.SECONDARY);
        testBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { toggleRadioTest(); }
        });
        radio.addView(testBtn, Ui.lp(this, 12));

        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(nav(Ui.withBackground(this, sv, R.drawable.bg_settings), 4));
    }

    // ---------- Settings helpers: voice picker, speed, radio file + test ----------
    private Spinner voiceSpinner;
    private TextToSpeech voiceTts;
    private final List<String> voiceNames = new ArrayList<String>();
    private Button testBtn;
    private boolean radioTesting;

    /** Releases everything the Settings screen holds (voice list engine, radio test). */
    private void leaveSettings() {
        closeVoiceTts();
        voiceSpinner = null;
        if (radioTesting) { radioTesting = false; RadioPlayer.stop("test"); }
        testBtn = null;
    }

    private void closeVoiceTts() {
        TextToSpeech t = voiceTts;
        voiceTts = null;
        if (t != null) { try { t.shutdown(); } catch (Throwable ignored) { } }
    }

    private View voiceRow() {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        TextView l = fieldLabel(Api.t(this, "Voice", "Voz"));
        row.addView(l);
        voiceSpinner = new Spinner(this);
        Ui.spinner(this, voiceSpinner);
        voiceSpinner.setAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item,
                new String[]{Api.t(this, "Loading...", "Carregando...")}));
        row.addView(voiceSpinner);
        Button test = Ui.button(this, Api.t(this, "Test voice", "Testar voz"), Ui.SECONDARY);
        test.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                String lang = Api.voiceLang(MainActivity.this);
                AtcVoice av = new AtcVoice(MainActivity.this, lang);
                av.speak(lang.equals("pt") ? "Código 4321, suba e mantenha nível de voo 100"
                        : "Squawk 4321, climb and maintain FL100", null);
                av.shutdown();   // finishes after the queued sentence
            }
        });
        row.addView(test, Ui.lp(this, 10));
        refreshVoices();
        return row;
    }

    /** Lists the installed offline voices of the voice language (asks the TTS engine once). */
    private void refreshVoices() {
        closeVoiceTts();
        final String lang = Api.voiceLang(this);
        final TextToSpeech[] holder = new TextToSpeech[1];
        holder[0] = new TextToSpeech(getApplicationContext(), new TextToSpeech.OnInitListener() {
            @Override public void onInit(final int st) {
                ui.post(new Runnable() {
                    @Override public void run() {
                        if (voiceTts != holder[0] || voiceSpinner == null) return;
                        fillVoices(st, lang);
                        closeVoiceTts();
                    }
                });
            }
        });
        voiceTts = holder[0];
    }

    private void fillVoices(int st, String lang) {
        voiceNames.clear();
        List<String> labels = new ArrayList<String>();
        labels.add(Api.t(this, "Automatic", "Automático"));
        if (st == TextToSpeech.SUCCESS) {
            List<Voice> list = new ArrayList<Voice>();
            try {
                Set<Voice> vs = voiceTts.getVoices();
                if (vs != null) for (Voice v : vs) {
                    if (!v.getLocale().getLanguage().equals(lang) || v.isNetworkConnectionRequired()) continue;
                    if (v.getFeatures() != null && v.getFeatures().contains("notInstalled")) continue;
                    list.add(v);
                }
            } catch (Throwable ignored) { }
            Collections.sort(list, new Comparator<Voice>() {
                @Override public int compare(Voice a, Voice b) { return a.getName().compareTo(b.getName()); }
            });
            for (Voice v : list) {
                voiceNames.add(v.getName());
                labels.add(v.getLocale().toLanguageTag() + "  " + v.getName());
            }
        }
        int sel = voiceNames.indexOf(Api.voiceName(this)) + 1;   // 0 = Automatic
        voiceSpinner.setOnItemSelectedListener(null);
        voiceSpinner.setAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item, labels));
        voiceSpinner.setSelection(sel);
        if (st != TextToSpeech.SUCCESS) return;   // engine not ready: keep the saved choice untouched
        voiceSpinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                Api.setVoiceName(MainActivity.this, pos == 0 || pos > voiceNames.size() ? "" : voiceNames.get(pos - 1));
            }
            @Override public void onNothingSelected(AdapterView<?> p) { }
        });
    }

    private View rateRow() {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        TextView l = fieldLabel(Api.t(this, "Speech speed", "Velocidade da fala"));
        row.addView(l);
        Spinner sp = new Spinner(this);
        Ui.spinner(this, sp);
        sp.setAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item,
                new String[]{Api.t(this, "Slow", "Lenta"), "Normal", Api.t(this, "Fast", "Rápida")}));
        sp.setSelection(Api.rateIdx(this));
        sp.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                Api.setRateIdx(MainActivity.this, pos);
            }
            @Override public void onNothingSelected(AdapterView<?> p) { }
        });
        row.addView(sp);
        return row;
    }

    private View volRow(final String label, int value, final boolean pilot) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        final TextView l = fieldLabel(label + ": " + value + "%");
        row.addView(l);
        SeekBar sb = new SeekBar(this);
        Ui.seek(sb);
        sb.setMax(100);
        sb.setProgress(value);
        sb.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean user) {
                l.setText(label + ": " + p + "%");
                if (pilot) Api.setVolPilot(MainActivity.this, p); else Api.setVolCtl(MainActivity.this, p);
                RadioPlayer.refreshVolume();
            }
            @Override public void onStartTrackingTouch(SeekBar s) { }
            @Override public void onStopTrackingTouch(SeekBar s) { }
        });
        row.addView(sb);
        return row;
    }

    private static final int REQ_RADIO = 77;
    private static final long MAX_RADIO_BYTES = 100L * 1024 * 1024;
    private TextView radioFileLabel;

    private void showRadioName() {
        if (radioFileLabel == null) return;
        String n = Api.radioName(this);
        boolean has = Api.radioFile(this).exists() && !n.isEmpty();
        radioFileLabel.setText(Api.t(this, "Audio file: ", "Arquivo de áudio: ")
                + (has ? n : Api.t(this, "(none chosen)", "(nenhum escolhido)")));
    }

    private void pickRadioFile() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("audio/*");
        startActivityForResult(i, REQ_RADIO);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_RADIO || res != RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        final android.content.Context app = getApplicationContext();
        Toast.makeText(this, Api.t(this, "Loading audio file...", "Carregando arquivo de áudio..."), Toast.LENGTH_SHORT).show();
        new Thread(new Runnable() {
            @Override public void run() {
                String name = "audio";
                try {
                    Cursor c = app.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
                    if (c != null) { try { if (c.moveToFirst() && !c.isNull(0)) name = c.getString(0); } finally { c.close(); } }
                } catch (Throwable ignored) { }
                File dst = Api.radioFile(app);
                File tmp = new File(dst.getPath() + ".tmp");
                boolean ok = false;
                String why = "";
                try {
                    InputStream in = app.getContentResolver().openInputStream(uri);
                    OutputStream out = new FileOutputStream(tmp);
                    try {
                        byte[] buf = new byte[65536];
                        long total = 0;
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            total += n;
                            if (total > MAX_RADIO_BYTES) throw new IOException("too big");
                            out.write(buf, 0, n);
                        }
                    } finally {
                        try { in.close(); } catch (Throwable ignored) { }
                        out.close();
                    }
                    dst.delete();
                    ok = tmp.renameTo(dst);
                } catch (Throwable e) {
                    why = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                }
                if (!ok) tmp.delete();
                final boolean fok = ok;
                final String fname = name, fwhy = why;
                ui.post(new Runnable() {
                    @Override public void run() {
                        if (fok) {
                            Api.setRadioName(app, fname);
                            RadioPlayer.settingsChanged(app);
                            showRadioName();
                            Toast.makeText(app, Api.t(app, "Audio file ready", "Arquivo de áudio pronto"), Toast.LENGTH_SHORT).show();
                        } else {
                            Toast.makeText(app, Api.t(app, "Could not load the file", "Não foi possível carregar o arquivo")
                                    + (fwhy.equals("too big") ? Api.t(app, " (over 100 MB)", " (mais de 100 MB)") : ""), Toast.LENGTH_LONG).show();
                        }
                    }
                });
            }
        }, "radio-copy").start();
    }

    /** Plays the radio right here so the chosen file can be checked without starting a flight. */
    private void toggleRadioTest() {
        radioTesting = !radioTesting;
        if (radioTesting) {
            RadioPlayer.start(this, "test");
            testBtn.setText(Api.t(this, "Stop test", "Parar teste"));
            ui.postDelayed(new Runnable() {
                @Override public void run() {
                    if (radioTesting) Toast.makeText(MainActivity.this, "Radio: " + RadioPlayer.state, Toast.LENGTH_SHORT).show();
                }
            }, 4000);
        } else {
            RadioPlayer.stop("test");
            testBtn.setText(Api.t(this, "Test radio", "Testar rádio"));
        }
    }

    // the voice (ATC phraseology) only exists in English and Portuguese; the app text also has Spanish and German
    private static final String[] LANG_CODES = {"en", "pt"};
    private static final String[] LANG_NAMES = {"English", "Português BR"};
    private static final String[] UI_LANG_CODES = {"en", "pt", "es", "de"};
    private static final String[] UI_LANG_NAMES = {"English", "Português BR", "Español", "Deutsch"};

    private View langRow(String label, String current, final boolean ui) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        TextView l = fieldLabel(label);
        row.addView(l);
        Spinner sp = new Spinner(this);
        Ui.spinner(this, sp);
        final String[] codes = ui ? UI_LANG_CODES : LANG_CODES;
        sp.setAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item, ui ? UI_LANG_NAMES : LANG_NAMES));
        int sel = 0;
        for (int i = 0; i < codes.length; i++) if (codes[i].equals(current)) sel = i;
        sp.setSelection(sel);
        sp.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                String code = codes[pos];
                if (ui) {
                    if (code.equals(Api.uiLang(MainActivity.this))) return;
                    Api.setUiLang(MainActivity.this, code);
                    PilotService.refreshNotif(MainActivity.this);
                    showSettings(); // redraw in the new language
                } else {
                    if (code.equals(Api.voiceLang(MainActivity.this))) return;
                    Api.setVoiceLang(MainActivity.this, code);
                    Api.setVoiceName(MainActivity.this, "");   // a voice belongs to one language
                    if (voiceSpinner != null) refreshVoices();
                }
            }
            @Override public void onNothingSelected(AdapterView<?> p) { }
        });
        row.addView(sp);
        return row;
    }

    // ---------- Pilot screen ----------
    private TextView statusHead;
    private Boolean lastOn;

    private void showPilot() {
        lastOn = null;
        leaveSettings();
        inSettings = false;
        LinearLayout root = column();
        TextView rules = text("IFR \u2022 VFR", 12, true);
        rules.setTextColor(Ui.CYAN);
        rules.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        Ui.pill(this, rules);
        root.addView(header(Api.t(this, "Pilot Setup", "Configurar voo"), Api.t(this, "Configure flight strip & transponder", "Configure a ficha de voo"), rules));

        // SimBrief card (Fetch button = importBtn)
        LinearLayout sb = Ui.card(this);
        sb.setOrientation(LinearLayout.HORIZONTAL);
        sb.setGravity(Gravity.CENTER_VERTICAL);
        sb.addView(Ui.iconTile(this, Ui.ICON_DOWNLOAD, Ui.CYAN, 40));
        LinearLayout sbt = new LinearLayout(this);
        sbt.setOrientation(LinearLayout.VERTICAL);
        sbt.setPadding(Ui.dp(this, 12), 0, Ui.dp(this, 8), 0);
        sbt.addView(text(Api.t(this, "Import from SimBrief", "Importar do SimBrief"), 15, true));
        sbt.addView(dim(Api.t(this, "Auto-fill callsign, route & cruise FL", "Preenche indicativo, rota e FL"), 12));
        sb.addView(sbt, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        importBtn = Ui.button(this, Api.t(this, "Fetch", "Buscar"), Ui.SECONDARY);
        importBtn.setMinHeight(Ui.dp(this, 36)); importBtn.setMinimumHeight(Ui.dp(this, 36));
        importBtn.setTextSize(14);
        importBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { importSimBrief(); }
        });
        sb.addView(importBtn);
        root.addView(sb, Ui.lp(this, 16));

        // flight strip (live preview of the form below)
        LinearLayout strip = Ui.card(this);
        LinearLayout sr = new LinearLayout(this);
        sr.setGravity(Gravity.CENTER_VERTICAL);
        stripDep = text("----", 26, true); stripDep.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        stripArr = text("----", 26, true); stripArr.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        stripArr.setGravity(Gravity.END);
        stripCs = dim("", 12); stripCs.setGravity(Gravity.CENTER); stripCs.setTypeface(Typeface.MONOSPACE);
        stripInfo = dim("", 12); stripInfo.setGravity(Gravity.CENTER); stripInfo.setTypeface(Typeface.MONOSPACE);
        LinearLayout mid = new LinearLayout(this);
        mid.setOrientation(LinearLayout.VERTICAL);
        mid.setGravity(Gravity.CENTER);
        mid.addView(stripCs);
        android.widget.FrameLayout rt = new android.widget.FrameLayout(this);
        rt.addView(new RouteLine(this), new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT, Ui.dp(this, 22)));
        View pl = Ui.icon(this, Ui.ICON_PLANE, Ui.CYAN, 18);
        pl.setRotation(90f);   // icon points up; route runs departure -> destination (left to right)
        rt.addView(pl, new android.widget.FrameLayout.LayoutParams(Ui.dp(this, 18), Ui.dp(this, 18), Gravity.CENTER));
        mid.addView(rt, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(this, 22)));
        mid.addView(stripInfo);
        sr.addView(stripDep, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        sr.addView(mid, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        sr.addView(stripArr, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        strip.addView(sr);
        LinearLayout sr2 = new LinearLayout(this);
        stripRd = text("", 12, true); stripRd.setTextColor(Ui.CYAN); stripRd.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        stripRa = text("", 12, true); stripRa.setTextColor(Ui.CYAN); stripRa.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        stripRa.setGravity(Gravity.END);
        sr2.addView(stripRd, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        sr2.addView(stripRa, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        strip.addView(sr2, Ui.lp(this, 4));
        root.addView(strip, Ui.lp(this, 14));

        LinearLayout card = section(root, Api.t(this, "Flight", "Voo"));
        callsignBox = addField(card, Api.t(this, "Callsign", "Indicativo"), Api.callsign(this), true, false);
        LinearLayout r1 = fieldRow(card);
        EditText dep = addField(r1, Api.t(this, "Departure (ICAO)", "Partida (ICAO)"), Api.field(this, "dep"), true, false);
        EditText arr = addField(r1, Api.t(this, "Arrival (ICAO)", "Chegada (ICAO)"), Api.field(this, "arr"), true, false);
        LinearLayout rw = fieldRow(card);
        EditText deprwy = addField(rw, Api.t(this, "Dep runway (e.g. 29L)", "Pista de partida (ex. 29L)"), Api.field(this, "deprwy"), true, false);
        EditText arrrwy = addField(rw, Api.t(this, "Arr runway (e.g. 11R)", "Pista de chegada (ex. 11R)"), Api.field(this, "arrrwy"), true, false);
        LinearLayout r2 = fieldRow(card);
        EditText model = addField(r2, Api.t(this, "Aircraft model", "Modelo da aeronave"), Api.field(this, "model"), true, false);
        EditText livery = addField(r2, Api.t(this, "Registration (e.g. N899SB)", "Matrícula (ex. PR-ABC)"), Api.field(this, "livery"), false, false);
        EditText cruise = addField(card, Api.t(this, "Cruise alt (ft)", "Altitude de cruzeiro (ft)"), Api.field(this, "cruise"), false, true);
        EditText route = addField(card, Api.t(this, "Route (optional)", "Rota (opcional)"), Api.field(this, "route"), true, false);
        LinearLayout r3 = fieldRow(card);
        EditText sid = addField(r3, Api.t(this, "SID (e.g. AMVU5A)", "SID (ex. AMVU5A)"), Api.field(this, "sid"), true, false);
        EditText star = addField(r3, Api.t(this, "STAR (e.g. DOTK1A)", "STAR (ex. DOTK1A)"), Api.field(this, "star"), true, false);
        extra = new EditText[]{dep, arr, deprwy, arrrwy, model, livery, cruise, route, sid, star};   // same order as EXTRA_KEYS

        android.text.TextWatcher tw = new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence a, int b, int c, int d) { }
            @Override public void onTextChanged(CharSequence a, int b, int c, int d) { }
            @Override public void afterTextChanged(android.text.Editable e) { updateStrip(); }
        };
        callsignBox.addTextChangedListener(tw);
        for (EditText x : extra) x.addTextChangedListener(tw);
        updateStrip();

        startStop = Ui.button(this, "", Ui.PRIMARY);
        startStop.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { toggle(); }
        });
        Button map = Ui.button(this, Api.t(this, "Map", "Mapa"), Ui.SECONDARY);
        map.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                startActivity(new Intent(MainActivity.this, MapActivity.class));
            }
        });
        LinearLayout act = new LinearLayout(this);
        act.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams pm = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        pm.rightMargin = Ui.dp(this, 10);
        LinearLayout.LayoutParams ps = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 2f);
        act.addView(map, pm);
        act.addView(startStop, ps);

        LinearLayout sc = section(root, "Status");
        statusHead = text("", 16, true);
        statusHead.setPadding(0, pad / 3, 0, 0);
        sc.addView(statusHead);
        status = text("", 13, false);
        status.setPadding(0, pad / 3, 0, 0);
        status.setTypeface(Typeface.MONOSPACE);
        status.setTextIsSelectable(true);
        sc.addView(status);

        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        // Map / Start Flight stay pinned above the bottom nav while the form scrolls
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.addView(sv, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        act.setPadding(pad, Ui.dp(this, 8), pad, Ui.dp(this, 10));
        page.addView(act, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        setContentView(nav(Ui.withBackground(this, page, R.drawable.bg_pilot), 1));
        startTicker();
    }

    /** Dashed departure -> arrival line with end dots. */
    private static class RouteLine extends View {
        private final android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        RouteLine(android.content.Context c) { super(c); }
        @Override protected void onDraw(android.graphics.Canvas cv) {
            float w = getWidth(), h = getHeight() / 2f, r = Ui.dp(getContext(), 4), st = Ui.dp(getContext(), 1.5f);
            p.setStyle(android.graphics.Paint.Style.STROKE); p.setStrokeWidth(st);
            p.setColor(Ui.CYAN); p.setAlpha(150);
            p.setPathEffect(new android.graphics.DashPathEffect(new float[]{Ui.dp(getContext(), 5), Ui.dp(getContext(), 4)}, 0));
            cv.drawLine(r * 2, h, w - r * 2, h, p);
            p.setPathEffect(null); p.setAlpha(255);
            cv.drawCircle(r, h, r - st / 2, p);
            p.setStyle(android.graphics.Paint.Style.FILL); p.setColor(Ui.GREEN);
            cv.drawCircle(w - r, h, r, p);
        }
    }

    private EditText[] extra;
    private Button importBtn;
    private TextView stripDep, stripArr, stripCs, stripInfo, stripRd, stripRa;

    /** Refreshes the flight strip card from the form fields. */
    private void updateStrip() {
        if (stripDep == null || extra == null || callsignBox == null) return;
        String d = extra[0].getText().toString().trim(), a = extra[1].getText().toString().trim();
        stripDep.setText(d.isEmpty() ? "----" : d.toUpperCase());
        stripArr.setText(a.isEmpty() ? "----" : a.toUpperCase());
        stripCs.setText(callsignBox.getText().toString().trim().toUpperCase());
        String cr = extra[6].getText().toString().trim(), m = extra[4].getText().toString().trim().toUpperCase();
        String fl = "";
        try { if (!cr.isEmpty()) fl = "FL" + String.format(java.util.Locale.US, "%03d", Integer.parseInt(cr) / 100); } catch (Exception ignored) { }
        stripInfo.setText(fl + (!fl.isEmpty() && !m.isEmpty() ? " \u2022 " : "") + m);
        String rd = extra[2].getText().toString().trim().toUpperCase(), ra = extra[3].getText().toString().trim().toUpperCase();
        stripRd.setText(rd.isEmpty() ? "" : "RWY  " + rd);
        stripRa.setText(ra.isEmpty() ? "" : "RWY  " + ra);
    }

    /** Fills the Flight card from the latest SimBrief plan; the route is stored and uploaded at the next Start. */
    private void importSimBrief() {
        if (PilotService.running) return;
        final String user = Api.field(this, "sbuser").trim();
        if (user.isEmpty()) {
            Toast.makeText(this, Api.t(this, "Enter your SimBrief username in Settings first.", "Informe seu usuário do SimBrief em Configurações primeiro."), Toast.LENGTH_LONG).show();
            return;
        }
        importBtn.setEnabled(false);
        Toast.makeText(this, Api.t(this, "Importing from SimBrief...", "Importando do SimBrief..."), Toast.LENGTH_SHORT).show();
        SimBrief.fetch(user, new SimBrief.Cb() {
            @Override public void done(final SimBrief.Plan p) {
                ui.post(new Runnable() {
                    @Override public void run() {
                        importBtn.setEnabled(true);
                        if (p.error != null) {
                            String m = SimBrief.ERR_USER.equals(p.error) ? Api.t(MainActivity.this, "SimBrief user not found (or profile is private).", "Usuário do SimBrief não encontrado (ou perfil privado).")
                                    : SimBrief.ERR_NOPLAN.equals(p.error) ? Api.t(MainActivity.this, "No flight plan found on SimBrief. Generate one first.", "Nenhum plano encontrado no SimBrief. Gere um primeiro.")
                                    : SimBrief.ERR_BAD.equals(p.error) ? Api.t(MainActivity.this, "Could not read the SimBrief plan.", "Não foi possível ler o plano do SimBrief.")
                                    : Api.t(MainActivity.this, "Could not reach SimBrief. Check your connection.", "Não foi possível acessar o SimBrief. Verifique a conexão.");
                            Toast.makeText(MainActivity.this, m, Toast.LENGTH_LONG).show();
                            return;
                        }
                        if (PilotService.running || callsignBox == null || extra == null) return;
                        if (!p.callsign.isEmpty()) callsignBox.setText(p.callsign);
                        String[] v = {p.dep, p.arr, p.depRwy, p.arrRwy, p.model, p.reg, p.cruise, p.route};   // same order as EXTRA_KEYS (livery field = registration)
                        for (int i = 0; i < v.length; i++) if (v[i] != null && !v[i].isEmpty()) extra[i].setText(v[i]);
                        extra[8].setText(p.sid);   // SID / STAR always follow the imported plan (empty = none), no stale procedure from the last flight
                        extra[9].setText(p.star);
                        SimBrief.store(MainActivity.this, p);
                        Toast.makeText(MainActivity.this, Api.t(MainActivity.this, "Imported ", "Importado ") + p.dep + " \u2192 " + p.arr
                                + (p.points.length() > 1 ? " (" + p.points.length() + Api.t(MainActivity.this, " route points)", " pontos de rota)") : ""), Toast.LENGTH_LONG).show();
                    }
                });
            }
        });
    }
    private static final String[] EXTRA_KEYS = {"dep", "arr", "deprwy", "arrrwy", "model", "livery", "cruise", "route", "sid", "star"};

    /** Horizontal row that holds two fields side by side. */
    private LinearLayout fieldRow(LinearLayout parent) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        parent.addView(r, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return r;
    }

    private EditText addField(LinearLayout parent, String label, String value, boolean caps, boolean digits) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.addView(fieldLabel(label));
        EditText e = new EditText(this);
        e.setSingleLine(true);
        e.setInputType(digits ? InputType.TYPE_CLASS_NUMBER
                : InputType.TYPE_CLASS_TEXT | (caps ? InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS : 0));
        e.setText(value);
        Ui.field(this, e);
        col.addView(e);
        if (parent.getOrientation() == LinearLayout.HORIZONTAL) {
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            if (parent.getChildCount() > 0) p.leftMargin = Ui.dp(this, 10);
            parent.addView(col, p);
        } else {
            parent.addView(col);
        }
        return e;
    }

    private void toggle() {
        if (PilotService.running) {
            Intent i = new Intent(this, PilotService.class);
            i.setAction(PilotService.ACTION_STOP);
            startService(i);
        } else {
            long crashLeft = Api.crashLeftMs(this);
            if (crashLeft > 0) {   // hard-landing timeout
                Toast.makeText(this, Api.t(this, "Timeout - you can fly again in ", "Tempo de espera - você poderá voar em ") + Api.mmss(crashLeft) + (Api.crashNote(this).isEmpty() ? "" : "\n" + Api.crashNote(this)), Toast.LENGTH_LONG).show();
                return;
            }
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            }
            String bad = Api.simRemote(this) && !Api.pcMode(this) ? SimHost.problem(Api.field(this, "simip")) : null;
            if (bad != null) {
                Toast.makeText(this, "mobile".equals(bad)
                        ? Api.t(this, "That is a mobile-network address. Use the Wi-Fi IP of the device running the sim.", "Esse é um endereço da rede móvel. Use o IP do Wi-Fi do aparelho que roda o sim.")
                        : Api.t(this, "Sim IP is not a valid address.", "O IP do sim não é um endereço válido."), Toast.LENGTH_LONG).show();
                return;
            }
            Api.setCallsign(this, callsignBox.getText().toString().trim());
            for (int i = 0; i < extra.length; i++)
                Api.setField(this, EXTRA_KEYS[i], extra[i].getText().toString().trim());
            startForegroundService(new Intent(this, PilotService.class));
        }
    }

    private void startTicker() {
        stopTicker();
        ticker = new Runnable() {
            @Override public void run() {
                refresh();
                ui.postDelayed(this, 1000);
            }
        };
        ticker.run();
    }

    private void stopTicker() {
        stopMenuTick();
        menuOnline = null; menuCrash = null;
        if (ticker != null) ui.removeCallbacks(ticker);
        ticker = null;
    }

    private void refresh() {
        if (status == null) return;
        boolean on = PilotService.running;
        startStop.setText(on ? Api.t(this, "Stop", "Parar") : Api.t(this, "Start", "Iniciar"));
        if (lastOn == null || lastOn != on) {   // restyle only on change, so a press ripple is not reset every second
            lastOn = on;
            Ui.kind(this, startStop, on ? Ui.DANGER : Ui.PRIMARY);
        }
        statusHead.setText("\u25CF " + (on ? Api.t(this, "FLYING", "VOANDO") : Api.t(this, "STOPPED", "PARADO")));
        statusHead.setTextColor(on ? Ui.GREEN : Ui.DIM);
        callsignBox.setEnabled(!on);
        importBtn.setEnabled(!on);
        for (EditText e : extra) e.setEnabled(!on);
        String raw = PilotService.lastRaw;
        if (raw.length() > 300) raw = raw.substring(0, 300) + "...";
        String shown = (Api.t(this, "Sim link: ", "Link do sim: ") + PilotService.simState
                + (SimHost.isLocal(Api.simHost(this)) ? "" : " @ " + Api.simHost(this))
                + Api.t(this, "\nServer: ", "\nServidor: ") + PilotService.serverState
                + Api.t(this, "\nUploads: ", "\nEnvios: ") + PilotService.okCount + " ok / " + PilotService.failCount + Api.t(this, " failed", " falhas")
                + (Api.radioOn(this) ? "\nRadio: " + RadioPlayer.state : "")
                + Api.t(this, "\nKey: ", "\nChave: ") + Api.key(this)
                + Api.t(this, "\n\nLast sim line:\n", "\n\nÚltima linha do sim:\n") + (raw.isEmpty() ? Api.t(this, "(none yet)", "(nenhuma ainda)") : raw));
        // Skip identical text so a text selection is not cleared by the 1 s refresh.
        if (!shown.equals(status.getText().toString())) status.setText(shown);
    }
}
