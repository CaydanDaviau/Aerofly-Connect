package com.aeroflyconnect.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.animation.ValueAnimator;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.view.ViewGroup;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Floating ATC window drawn over the sim (needs "display over other apps"). Two states:
 * a small draggable "ATC" bubble, and the expanded panel with the pending ATC message
 * (Wilco / Unable) and the request buttons (Taxi / Take off / Land) that fit the flight phase.
 * A new ATC message expands the bubble by itself. Everything here runs on the main thread.
 */
final class Overlay {
    static volatile boolean active;
    private static final int PW = 220;   // panel width in dp
    private static volatile Overlay inst;

    /** Switch on in Settings and permission granted. */
    static boolean allowed(Context c) {
        return Api.overlayOn(c) && Settings.canDrawOverlays(c);
    }

    /** Traffic advisory: shows a red line at the top of the panel for 10 s and opens the panel (any thread). */
    static void alert(final String text) {
        final Overlay o = inst;
        if (o == null) return;
        o.h.post(new Runnable() {
            @Override public void run() {
                o.alertText = text;
                o.h.removeCallbacks(o.alertExpire);
                o.h.postDelayed(o.alertExpire, 10000);
                if (o.root != null && !o.expanded) { o.autoExpanded = true; o.setExpanded(true); }
                o.refresh();
            }
        });
    }

    /** Redraw after the phase or the message queue changed (any thread). */
    static void poke() {
        Overlay o = inst;
        if (o != null) o.h.post(o.refreshRun);
    }

    private final Context ctx;
    private final WindowManager wm;
    private final Handler h = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WindowManager.LayoutParams lp;
    private TextView bubble, msgText, statusView, alertView;
    private String alertText = "";
    private ScrollView msgScroll;
    private LinearLayout panel, msgRow, reqGrid;
    private LinearLayout radioPane, flightPane, logList, msgCard;
    private ScrollView logScroll;
    private Button tabRadio, tabFlight, bRepeat;
    private MiniMap mini;
    private boolean flightTab;
    private static boolean miniView = true, hideTabs = false, big = false;
    private TextView bBig;
    private LinearLayout emRow, freqRow, chatRow, colL, colR;
    private int arranged = -1;
    private LinearLayout tabsRow, segRow;
    private TextView bMin, bHide, bHome, pageTitle, homeInfo;
    private LinearLayout homePane;
    private ScrollView scrollL, scrollR;
    private static int page = 0;   // tablet page: 0 home, 1 radio, 2 flight plan, 3 map
    private int miniFixedH;
    private boolean fitBig;
    private LinearLayout keyRow;
    private final TextView[] keys = new TextView[5];
    private LinearLayout checkPane, checkList, checkPhases, flightCol, loadCard, planEdit;
    private TextView loadHint, sbStatus;
    private final java.util.LinkedHashMap<String, EditText> planFields = new java.util.LinkedHashMap<String, EditText>();
    private TextView checkHead;
    private TextView clockView;
    private final java.util.IdentityHashMap<View, Drawable> orig = new java.util.IdentityHashMap<>();
    private final java.util.IdentityHashMap<View, Drawable> cur = new java.util.IdentityHashMap<>();
    private boolean tinted;
    private LinearLayout telemCard;
    private ScrollView planScroll;
    private Button bPlanTab, bMiniTab;
    private int logVer = -1;
    private LinearLayout logCard, menuCard, freqBox, pRow;
    private TextView menuTitle, logChip;
    private boolean menuBuilt, logEmpty = true;
    private TextView evView, ctxView, noProc, msgHead, tAlt, tHdg, tGs, tVs, tPos, tPlan, tLink, hDep, hArr, hDepRwy, hArrRwy, hMid, hChips, wptHead;
    private LinearLayout wptBox;
    private Prog prog;
    private boolean wptOpen;
    private float progMax;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!expanded) return;
            if (flightTab || big) updateFlight();
            if (big && clockView != null) updateClock();
            h.postDelayed(this, 1000);
        }
    };
    private Button bProc;
    private boolean procOpen;
    private GradientDrawable bubbleBg;
    private Button bWilco, bUnable, bClr, bPush, bTaxi, bRwy, bClimb, bDescent, bEmerg;
    private EditText altIn;
    private EditText chatIn;
    // frequency row
    private EditText freqIn, typingField;
    private Button bFqDn, bFqUp, bFqAll;
    private LinearLayout quickRow;
    private String quickSig = "";
    private View micBtn;
    private Button bAtis, bAtisSwap;
    private LinearLayout atisBox;
    private ScrollView atisScroll;
    private TextView atisText;
    private boolean atisOpen, atisBusy, atisArr, atisPicked;
    private String atisShownLetter = "", atisShownIcao = "";
    private boolean micRec, micLive;
    private View sendBtn;
    private boolean typing, chatBusy;
    private int savedY;
    private boolean emergArmed;
    private final Runnable disarm = new Runnable() { @Override public void run() { emergArmed = false; refresh(); } };
    private boolean expanded, autoExpanded, reqBusy, replyBusy;
    private String shownId = "", statusMsg = "";

    private final Runnable refreshRun = new Runnable() { @Override public void run() { refresh(); } };
    private final Runnable autoCollapse = new Runnable() {
        @Override public void run() {
            if (autoExpanded && PipReply.current() == null) setExpanded(false);
            autoExpanded = false;
        }
    };
    private final Runnable alertExpire = new Runnable() {
        @Override public void run() { alertText = ""; refresh(); }
    };
    private final Runnable clearStatus = new Runnable() {
        @Override public void run() { statusMsg = ""; refresh(); }
    };
    private final Runnable unlockReq = new Runnable() {
        @Override public void run() { reqBusy = false; refresh(); }
    };

    Overlay(Context c) {
        ctx = c;
        wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
    }

    private int dp(float v) { return Ui.dp(ctx, v); }

    void show() {
        big = Api.overlayFull(ctx);
        h.post(new Runnable() { @Override public void run() { build(); } });
    }

    void hide() {
        h.post(new Runnable() {
            @Override public void run() {
                h.removeCallbacksAndMessages(null);
                typing = false;
                atisOpen = false;
                if (swayAnim != null) { swayAnim.cancel(); swayAnim = null; }
                if (mini != null) { mini.destroy(); mini = null; }
                if (micRec) { micRec = false; if (micLive) LiveVoice.stopTx(); else Mic.stop(); }
                try { ctx.unregisterComponentCallbacks(cfgCb); } catch (Exception ignored) { }
                if (root != null) { try { wm.removeView(root); } catch (Exception ignored) { } root = null; }
                if (inst == Overlay.this) { inst = null; PipReply.overlayHook = null; }
                active = false;
                PilotService.refreshNotif(ctx);
            }
        });
    }

    // ---------- build ----------
    private Button small(String text, int kind) {
        Button b = Ui.button(ctx, text, kind);
        b.setTextSize(11);
        b.setMinHeight(dp(30));
        b.setMinimumHeight(dp(30));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(2), 0, dp(2), 0);
        b.setLayoutParams(new LinearLayout.LayoutParams(0, dp(30), 1f));
        b.setSingleLine(true);
        return b;
    }

    private LinearLayout.LayoutParams weight() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(30), 1f);
        p.leftMargin = dp(1); p.rightMargin = dp(1);
        return p;
    }

    private void build() {
        if (root != null) return;
        try {
            root = new FrameLayout(ctx) {
                @Override public boolean dispatchKeyEvent(KeyEvent e) {
                    // Back closes the keyboard and hands the focus back to the sim
                    if (typing && e.getKeyCode() == KeyEvent.KEYCODE_BACK) {
                        if (e.getAction() == KeyEvent.ACTION_UP) endTyping();
                        return true;
                    }
                    return super.dispatchKeyEvent(e);
                }
            };

            bubble = new TextView(ctx) {
                private final Paint pt = new Paint(Paint.ANTI_ALIAS_FLAG);
                private final RectF rf = new RectF();
                @Override protected void onDraw(Canvas c) {
                    super.onDraw(c);
                    float w = getWidth(), hh = getHeight(), cx = w / 2f, cy = hh / 2f;
                    pt.setColor(0xCCFFFFFF);
                    pt.setStyle(Paint.Style.FILL);
                    c.drawCircle(cx, cy, w * 0.07f, pt);
                    pt.setStyle(Paint.Style.STROKE);
                    pt.setStrokeWidth(w * 0.04f);
                    pt.setStrokeCap(Paint.Cap.ROUND);
                    for (int i = 1; i <= 2; i++) {
                        float r = w * (0.12f + 0.12f * i);
                        rf.set(cx - r, cy - r, cx + r, cy + r);
                        c.drawArc(rf, -50, 100, false, pt);
                        c.drawArc(rf, 130, 100, false, pt);
                    }
                }
            };
            bubble.setContentDescription("ATC");
            bubbleBg = new GradientDrawable();
            bubbleBg.setShape(GradientDrawable.RECTANGLE);
            bubbleBg.setColor(0x33000000);
            bubbleBg.setStroke(dp(1), 0x99FFFFFF);
            bubble.setBackground(bubbleBg);
            bubble.setOnTouchListener(dragger);
            root.addView(bubble, new FrameLayout.LayoutParams(dp(34), dp(34)));

            panel = new LinearLayout(ctx);
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setPadding(dp(6), dp(2), dp(6), dp(6));
            panel.setBackground(Ui.shape(ctx, 0xEB012C33, Ui.STROKE, 12));

            LinearLayout head = new LinearLayout(ctx);
            head.setOrientation(LinearLayout.HORIZONTAL);
            head.setGravity(Gravity.CENTER_VERTICAL);
            TextView title = new TextView(ctx);
            pageTitle = title;
            title.setText("ATC");
            title.setPadding(dp(2), 0, dp(6), 0);
            title.setTextSize(11);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            title.setTextColor(Ui.CYAN);
            title.setGravity(Gravity.CENTER_VERTICAL);
            title.setOnTouchListener(dragger);
            head.addView(title, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(24)));
            statusView = new TextView(ctx);
            statusView.setTextSize(10);
            statusView.setTextColor(Ui.DIM);
            statusView.setSingleLine(true);
            statusView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            statusView.setGravity(Gravity.CENTER_VERTICAL);
            statusView.setOnTouchListener(dragger);
            head.addView(statusView, new LinearLayout.LayoutParams(0, dp(24), 1f));
            TextView min = new TextView(ctx);
            bMin = min;
            min.setText("–");
            min.setTextSize(16);
            min.setTextColor(Ui.TXT);
            min.setGravity(Gravity.CENTER);
            min.setBackground(Ui.ripple(ctx, Ui.FIELD, Ui.STROKE, 10));
            min.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { autoExpanded = false; setExpanded(false); }
            });
            bHide = new TextView(ctx);
            bHide.setTextSize(13);
            bHide.setTextColor(Ui.TXT);
            bHide.setGravity(Gravity.CENTER);
            bHide.setBackground(Ui.ripple(ctx, Ui.FIELD, Ui.STROKE, 10));
            bHide.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { hideTabs = !hideTabs; refresh(); }
            });
            bBig = new TextView(ctx);
            bBig.setTextSize(13);
            bBig.setTextColor(Ui.TXT);
            bBig.setGravity(Gravity.CENTER);
            bBig.setBackground(Ui.ripple(ctx, Ui.FIELD, Ui.STROKE, 10));
            bBig.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { toggleBig(); }
            });
            LinearLayout.LayoutParams hbp = new LinearLayout.LayoutParams(dp(28), dp(22));
            hbp.rightMargin = dp(4);
            head.addView(bBig, hbp);
            LinearLayout.LayoutParams hbp2 = new LinearLayout.LayoutParams(dp(28), dp(22));
            hbp2.rightMargin = dp(4);
            head.addView(bHide, hbp2);
            head.addView(min, new LinearLayout.LayoutParams(dp(28), dp(22)));
            bHome = new TextView(ctx);
            bHome.setText("\u2302");
            bHome.setTextSize(15);
            bHome.setTextColor(Ui.TXT);
            bHome.setGravity(Gravity.CENTER);
            bHome.setBackground(Ui.ripple(ctx, Ui.FIELD, Ui.STROKE, 10));
            bHome.setVisibility(View.GONE);
            bHome.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { page = 0; refresh(); } });
            LinearLayout.LayoutParams hhp = new LinearLayout.LayoutParams(dp(28), dp(22));
            hhp.rightMargin = dp(4);
            head.addView(bHome, 0, hhp);
            clockView = new TextView(ctx);
            clockView.setTextSize(10);
            clockView.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            clockView.setTextColor(Ui.TXT);
            clockView.setGravity(Gravity.CENTER);
            clockView.setPadding(dp(4), 0, dp(6), 0);
            clockView.setVisibility(View.GONE);
            head.addView(clockView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(22)));
            keyRow = new LinearLayout(ctx);
            keyRow.setOrientation(LinearLayout.HORIZONTAL);
            keyRow.setGravity(Gravity.CENTER_VERTICAL);
            keyRow.setVisibility(View.GONE);
            String[] kn = { "HOME", "ATC", Api.t(ctx, "FLIGHT", "VOO"), Api.t(ctx, "MAP", "MAPA"), Api.t(ctx, "LIST", "LISTA") };
            for (int i = 0; i < 5; i++) {
                final int target = i;
                TextView kv = new TextView(ctx);
                kv.setText(kn[i]); kv.setTextSize(8); kv.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                kv.setGravity(Gravity.CENTER);
                kv.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { openPage(target); } });
                keys[i] = kv;
                LinearLayout.LayoutParams kp = new LinearLayout.LayoutParams(0, dp(20), 1f);
                kp.leftMargin = dp(3); kp.rightMargin = dp(3);
                keyRow.addView(kv, kp);
            }
            TextView pwr = new TextView(ctx);
            pwr.setText("PWR"); pwr.setTextSize(8); pwr.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); pwr.setGravity(Gravity.CENTER);
            pwr.setTextColor(0xFFD8D4C8);
            pwr.setBackground(Ui.ripple(ctx, 0xFF2A2D31, 0x44FFFFFF, 4));
            pwr.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { powerOff(); } });
            LinearLayout.LayoutParams pp0 = new LinearLayout.LayoutParams(dp(40), dp(20));
            pp0.leftMargin = dp(10);
            keyRow.addView(pwr, pp0);
            panel.addView(keyRow, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(22)));
            panel.addView(head);

            LinearLayout tabs = new LinearLayout(ctx);
            tabsRow = tabs;
            tabs.setOrientation(LinearLayout.HORIZONTAL);
            tabs.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 8));
            tabs.setPadding(dp(2), dp(2), dp(2), dp(2));
            tabRadio = new Button(ctx); tabFlight = new Button(ctx);
            View.OnClickListener tl = new View.OnClickListener() {
                @Override public void onClick(View v) { flightTab = v == tabFlight; refresh(); if (flightTab) updateFlight(); }
            };
            for (Button tb : new Button[] { tabRadio, tabFlight }) {
                tb.setAllCaps(false); tb.setTextSize(11); tb.setTypeface(Typeface.DEFAULT_BOLD);
                tb.setMinHeight(0); tb.setMinimumHeight(0); tb.setMinWidth(0); tb.setMinimumWidth(0);
                tb.setPadding(0, 0, 0, 0); tb.setStateListAnimator(null);
                tb.setOnClickListener(tl);
                tabs.addView(tb, new LinearLayout.LayoutParams(0, dp(26), 1f));
            }
            tabRadio.setText("ATC");
            tabFlight.setText(Api.t(ctx, "Flight", "Voo"));
            LinearLayout.LayoutParams tbp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            tbp.topMargin = dp(2); tbp.bottomMargin = dp(3);
            panel.addView(tabs, tbp);

            alertView = new TextView(ctx);
            alertView.setTextSize(12);
            alertView.setTypeface(Typeface.DEFAULT_BOLD);
            alertView.setTextColor(0xFFFFFFFF);
            alertView.setPadding(dp(6), dp(3), dp(6), dp(3));
            alertView.setBackground(Ui.shape(ctx, 0xFFB3261E, 0xFFFF6B5E, 8));
            alertView.setVisibility(View.GONE);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            alp.bottomMargin = dp(2);
            panel.addView(alertView, alp);

            final LinearLayout mainPanel = panel;
            radioPane = new LinearLayout(ctx);
            radioPane.setOrientation(LinearLayout.VERTICAL);
            panel = radioPane;   // everything below is the Radio tab

            logList = new LinearLayout(ctx);
            logList.setOrientation(LinearLayout.VERTICAL);
            logScroll = new ScrollView(ctx) {
                @Override protected void onMeasure(int w, int hs) {
                    super.onMeasure(w, MeasureSpec.makeMeasureSpec(maxLogHeight(), MeasureSpec.AT_MOST));
                }
            };
            logScroll.setVerticalScrollBarEnabled(false);
            logScroll.addView(logList);
            logScroll.setVisibility(View.GONE);
            panel.addView(logScroll);

            msgText = new TextView(ctx);
            msgText.setTextSize(12);
            msgText.setTextColor(Ui.TXT);
            msgText.setPadding(0, dp(2), 0, dp(4));
            msgScroll = new ScrollView(ctx) {
                @Override protected void onMeasure(int w, int hs) {
                    // long messages scroll inside a capped height so Wilco / Unable never leave the screen
                    super.onMeasure(w, MeasureSpec.makeMeasureSpec(maxMsgHeight(), MeasureSpec.AT_MOST));
                }
            };
            msgScroll.setVerticalScrollBarEnabled(true);
            msgScroll.setVisibility(View.GONE);
            msgScroll.addView(msgText);
            msgCard = new LinearLayout(ctx);
            msgCard.setOrientation(LinearLayout.VERTICAL);
            msgCard.setPadding(dp(6), dp(4), dp(6), dp(5));
            msgCard.setBackground(Ui.shape(ctx, Ui.FIELD, 0xFFFFB020, 10));
            msgCard.setVisibility(View.GONE);
            msgHead = new TextView(ctx);
            msgHead.setTextSize(9);
            msgHead.setTypeface(Typeface.DEFAULT_BOLD);
            msgHead.setTextColor(0xFFFFB020);
            msgCard.addView(msgHead);
            msgCard.addView(msgScroll);

            msgRow = new LinearLayout(ctx);
            msgRow.setOrientation(LinearLayout.HORIZONTAL);
            bWilco = small(Api.t(ctx, "Read back", "Colacionar"), Ui.PRIMARY);
            bWilco.setMinHeight(dp(34)); bWilco.setMinimumHeight(dp(34));
            bUnable = small(Api.t(ctx, "Unable", "Impossível"), Ui.DANGER);
            bWilco.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { PipReply.Item cur = PipReply.current(); reply(cur != null && !instruction(cur.text) ? "roger" : "wilco"); } });
            bUnable.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { reply("unable"); } });
            LinearLayout.LayoutParams wl = new LinearLayout.LayoutParams(0, dp(34), 1.7f); wl.leftMargin = dp(1); wl.rightMargin = dp(1);
            msgRow.addView(bWilco, wl);
            msgRow.addView(bUnable, weight());
            msgRow.setVisibility(View.GONE);
            msgCard.addView(msgRow);
            LinearLayout.LayoutParams mcp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            mcp.topMargin = dp(3);
            panel.addView(msgCard, mcp);

            // 2x2 grid, always visible: buttons that do not fit the flight phase are dimmed and inactive.
            reqGrid = new LinearLayout(ctx);
            reqGrid.setOrientation(LinearLayout.VERTICAL);
            bClr = small(Api.t(ctx, "Request clearance", "Pedir autorização"), Ui.SECONDARY);
            bPush = small(Api.t(ctx, "Request pushback", "Pedir pushback"), Ui.SECONDARY);
            bTaxi = small(Api.t(ctx, "Request taxi", "Pedir táxi"), Ui.SECONDARY);
            bRwy = small(Api.t(ctx, "Take off", "Decolar"), Ui.SECONDARY);   // Take off on the ground, Landing in the air
            bClimb = small(Api.t(ctx, "Climb", "Subir"), Ui.SECONDARY);
            bDescent = small(Api.t(ctx, "Desc.", "Desc."), Ui.SECONDARY);
            altIn = new EditText(ctx);
            altIn.setHint("ALT");
            altIn.setHintTextColor(Ui.DIM);
            altIn.setTextColor(Ui.TXT);
            altIn.setTextSize(12);
            altIn.setGravity(Gravity.CENTER);
            altIn.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            altIn.setSingleLine(true);
            altIn.setInputType(InputType.TYPE_CLASS_NUMBER);
            altIn.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
            altIn.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(5) });
            altIn.setPadding(dp(4), 0, dp(4), 0);
            altIn.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
            altIn.setOnTouchListener(new View.OnTouchListener() {
                @Override public boolean onTouch(View v, MotionEvent e) {
                    if (e.getActionMasked() == MotionEvent.ACTION_DOWN && !typing) beginTyping(altIn);
                    return false;
                }
            });
            altIn.setOnEditorActionListener(new android.widget.TextView.OnEditorActionListener() {
                @Override public boolean onEditorAction(TextView v, int actionId, KeyEvent ev) {
                    if (actionId == EditorInfo.IME_ACTION_DONE) { endTyping(); return true; }
                    return false;
                }
            });
            bClr.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { request("clearance"); } });
            bPush.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { request("pushback"); } });
            bTaxi.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { request("taxi"); } });
            bRwy.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { request(Phase.air ? "land" : "takeoff"); } });
            bClimb.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { requestAlt("climb"); } });
            bDescent.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { requestAlt("descent"); } });
            bRepeat = small(Api.t(ctx, "Repeat last instruction", "Repetir última instrução"), Ui.SECONDARY);
            bRepeat.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    String t = RadioLog.lastAtc();
                    if (t.isEmpty()) return;
                    PilotService.speakAgain(t);
                    setStatus(Api.t(ctx, "Repeating...", "Repetindo..."), 3000);
                }
            });
            bAtis = small("ATIS", Ui.SECONDARY);
            bAtis.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { toggleAtis(); } });
            for (Button rb : new Button[] { bClr, bPush, bTaxi, bRwy, bRepeat, bAtis }) {
                rb.setAllCaps(false);
                rb.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
                rb.setPadding(dp(8), dp(3), dp(8), dp(3));
                rb.setTextSize(12);
                rb.setSingleLine(false);
                rb.setMaxLines(3);
                rb.setMinHeight(dp(40)); rb.setMinimumHeight(dp(40));
                rb.setStateListAnimator(null);
                rb.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
                LinearLayout.LayoutParams lpr = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lpr.topMargin = dp(3);
                if (rb != bAtis) reqGrid.addView(rb, lpr); else rb.setLayoutParams(lpr);
            }
            noProc = new TextView(ctx);
            noProc.setTextSize(10);
            noProc.setTextColor(Ui.DIM);
            noProc.setText(Api.t(ctx, "Nothing to request right now", "Nada a solicitar agora"));
            noProc.setPadding(dp(4), dp(4), dp(4), dp(2));
            reqGrid.addView(noProc);
            LinearLayout altRow = new LinearLayout(ctx);
            altRow.setOrientation(LinearLayout.HORIZONTAL);
            altRow.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams ap2 = weight(); ap2.weight = 0.9f;
            altRow.addView(altIn, ap2);
            altRow.addView(bClimb, weight()); altRow.addView(bDescent, weight());
            LinearLayout.LayoutParams arp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            arp.topMargin = dp(2);
            reqGrid.addView(altRow, arp);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            rp.topMargin = dp(3);
            reqGrid.setVisibility(View.GONE);

            // ATIS view: replaces the request grid while open (keeps the panel the same height)
            atisBox = new LinearLayout(ctx);
            atisBox.setOrientation(LinearLayout.VERTICAL);
            LinearLayout atHead = new LinearLayout(ctx);
            atHead.setOrientation(LinearLayout.HORIZONTAL);
            atHead.setGravity(Gravity.CENTER_VERTICAL);
            TextView atTitle = new TextView(ctx);
            atTitle.setText("ATIS");
            atTitle.setTextSize(11);
            atTitle.setTypeface(Typeface.DEFAULT_BOLD);
            atTitle.setTextColor(Ui.CYAN);
            atHead.addView(atTitle, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            bAtisSwap = small("", Ui.SECONDARY);
            bAtisSwap.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { atisArr = !atisArr; atisPicked = true; loadAtis(); }
            });
            atHead.addView(bAtisSwap, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(28)));
            atisBox.addView(atHead);
            atisText = new TextView(ctx);
            atisText.setTextSize(11);
            atisText.setTextColor(Ui.TXT);
            atisText.setPadding(0, dp(4), 0, dp(2));
            atisScroll = new ScrollView(ctx) {
                @Override protected void onMeasure(int w, int hs) {
                    DisplayMetrics dm = new DisplayMetrics();
                    wm.getDefaultDisplay().getRealMetrics(dm);
                    int cap = big ? Math.max(dp(110), dm.heightPixels - dp(260)) : Math.max(dp(60), Math.min(dp(110), dm.heightPixels - dp(260)));
                    super.onMeasure(w, MeasureSpec.makeMeasureSpec(cap, MeasureSpec.AT_MOST));
                }
            };
            atisScroll.setVerticalScrollBarEnabled(true);
            atisScroll.addView(atisText);
            atisBox.addView(atisScroll);
            atisBox.setVisibility(View.GONE);
            LinearLayout.LayoutParams abp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            abp.topMargin = dp(3);

            // Emergency (Mayday): two taps, the second within 4 s; once declared the same button cancels it.
            bEmerg = small("Mayday", Ui.DANGER);
            bProc = small("", Ui.SECONDARY);
            bProc.setAllCaps(false); bProc.setTextSize(12); bProc.setTypeface(Typeface.DEFAULT_BOLD);
            bProc.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
            bProc.setPadding(dp(8), dp(3), dp(8), dp(3));
            bProc.setMinHeight(dp(40)); bProc.setMinimumHeight(dp(40));
            bProc.setStateListAnimator(null);
            bProc.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
            bProc.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    procOpen = !procOpen;
                    if (procOpen && atisOpen) toggleAtis();
                    refresh();
                }
            });
            bEmerg.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (PilotService.emergency) { request("mayday_cancel"); return; }
                    if (!emergArmed) {
                        emergArmed = true;
                        h.removeCallbacks(disarm); h.postDelayed(disarm, 4000);
                        refresh();
                    } else {
                        emergArmed = false; h.removeCallbacks(disarm);
                        request("mayday");
                    }
                }
            });
            emRow = new LinearLayout(ctx);
            emRow.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams emw = new LinearLayout.LayoutParams(0, dp(30), 1.1f);
            emw.leftMargin = dp(1);
            LinearLayout.LayoutParams atw = new LinearLayout.LayoutParams(0, dp(30), 1f);
            atw.leftMargin = dp(1);
            LinearLayout.LayoutParams pw = new LinearLayout.LayoutParams(0, dp(30), 1.6f);
            pw.rightMargin = dp(1);
            // Mayday lives in the radio-menu card header; emRow stays unused

            LinearLayout.LayoutParams ep = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            ep.topMargin = dp(3);
            evView = new TextView(ctx);
            evView.setTextSize(10);
            evView.setTextColor(0xFFFFB020);
            evView.setSingleLine(true);
            evView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            evView.setPadding(dp(2), dp(4), dp(2), 0);
            evView.setVisibility(View.GONE);
            panel.addView(evView);
            ctxView = new TextView(ctx);
            ctxView.setTextSize(10);
            ctxView.setTextColor(Ui.CYAN);
            ctxView.setSingleLine(true);
            ctxView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            ctxView.setPadding(dp(2), dp(4), dp(2), 0);
            panel.addView(ctxView);
            panel.addView(emRow, ep);
            panel.addView(reqGrid, rp);
            panel.addView(atisBox, abp);

            buildFreqRows();



            // Pilot -> ATC text: the window only takes focus while the field is being used, so the sim keeps its input otherwise.
            chatRow = new LinearLayout(ctx);
            chatRow.setOrientation(LinearLayout.HORIZONTAL);
            chatRow.setGravity(Gravity.CENTER_VERTICAL);
            chatIn = new EditText(ctx);
            chatIn.setHint(Api.t(ctx, "Message to ATC", "Mensagem ao ATC"));
            chatIn.setHintTextColor(Ui.DIM);
            chatIn.setTextColor(Ui.TXT);
            chatIn.setTextSize(12);
            chatIn.setSingleLine(true);
            chatIn.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            chatIn.setImeOptions(EditorInfo.IME_ACTION_SEND | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
            chatIn.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(200) });
            chatIn.setPadding(dp(6), 0, dp(6), 0);
            chatIn.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
            chatIn.setOnTouchListener(new View.OnTouchListener() {
                @Override public boolean onTouch(View v, MotionEvent e) {
                    if (e.getActionMasked() == MotionEvent.ACTION_DOWN && !typing) beginTyping();
                    return false;
                }
            });
            chatIn.setOnEditorActionListener(new android.widget.TextView.OnEditorActionListener() {
                @Override public boolean onEditorAction(TextView v, int actionId, KeyEvent ev) {
                    if (actionId == EditorInfo.IME_ACTION_SEND) { sendChat(); return true; }
                    return false;
                }
            });
            chatRow.addView(chatIn, new LinearLayout.LayoutParams(0, dp(30), 1f));
            // push-to-talk: hold to record (max 20 s), release to send; only with Voice on in Settings and the mic permission
            micBtn = new View(ctx) {
                private final Paint pt = new Paint(Paint.ANTI_ALIAS_FLAG);
                private final RectF rf = new RectF();
                @Override protected void onDraw(Canvas c) {
                    super.onDraw(c);
                    float w = getWidth(), hh = getHeight();
                    pt.setColor(0xFF00414B);
                    pt.setStyle(Paint.Style.FILL);
                    rf.set(w * 0.39f, hh * 0.18f, w * 0.61f, hh * 0.56f);
                    c.drawRoundRect(rf, w * 0.11f, w * 0.11f, pt);
                    pt.setStyle(Paint.Style.STROKE);
                    pt.setStrokeWidth(w * 0.06f);
                    pt.setStrokeCap(Paint.Cap.ROUND);
                    rf.set(w * 0.29f, hh * 0.30f, w * 0.71f, hh * 0.70f);
                    c.drawArc(rf, 10, 160, false, pt);
                    c.drawLine(w * 0.5f, hh * 0.70f, w * 0.5f, hh * 0.82f, pt);
                    c.drawLine(w * 0.38f, hh * 0.82f, w * 0.62f, hh * 0.82f, pt);
                }
            };
            micBtn.setBackground(Ui.ripple(ctx, Ui.CYAN, Ui.CYAN, 10));
            micBtn.setContentDescription(Api.t(ctx, "Hold to talk", "Segure para falar"));
            micBtn.setOnTouchListener(new View.OnTouchListener() {
                @Override public boolean onTouch(View v, MotionEvent e) {
                    int a = e.getActionMasked();
                    if (a == MotionEvent.ACTION_DOWN) micDown();
                    else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) micUp();
                    return true;
                }
            });
            if (Mic.available(ctx)) {
                LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(dp(30), dp(30));
                mp.leftMargin = dp(3);
                chatRow.addView(micBtn, mp);
            }
            android.widget.Button replayBtn = new android.widget.Button(ctx);
            replayBtn.setText("↻");
            replayBtn.setTextSize(14);
            replayBtn.setContentDescription(Api.t(ctx, "Replay last voice transmission", "Repetir última transmissão de voz"));
            replayBtn.setMinWidth(0);
            replayBtn.setMinimumWidth(0);
            replayBtn.setMinHeight(0); replayBtn.setMinimumHeight(0);
            replayBtn.setPadding(0, 0, 0, 0);
            replayBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { PilotService.replayLastVoice(ctx); }
            });
            LinearLayout.LayoutParams rbp = new LinearLayout.LayoutParams(dp(30), dp(30));
            rbp.leftMargin = dp(3);
            chatRow.addView(replayBtn, rbp);
            // send symbol: a paper plane drawn on a canvas (no text, no emoji font dependency)
            sendBtn = new View(ctx) {
                private final Paint pt = new Paint(Paint.ANTI_ALIAS_FLAG);
                private final Path path = new Path();
                @Override protected void onDraw(Canvas c) {
                    super.onDraw(c);
                    float w = getWidth(), hh = getHeight();
                    pt.setColor(isEnabled() ? 0xFF00414B : 0x8000414B);
                    pt.setStyle(Paint.Style.FILL);
                    path.reset();
                    path.moveTo(w * 0.24f, hh * 0.24f);          // nose-left of the plane
                    path.lineTo(w * 0.80f, hh * 0.50f);          // tip
                    path.lineTo(w * 0.24f, hh * 0.76f);
                    path.lineTo(w * 0.34f, hh * 0.54f);          // tail notch
                    path.lineTo(w * 0.56f, hh * 0.50f);
                    path.lineTo(w * 0.34f, hh * 0.46f);
                    path.close();
                    c.drawPath(path, pt);
                }
            };
            sendBtn.setBackground(Ui.ripple(ctx, Ui.CYAN, Ui.CYAN, 10));
            sendBtn.setContentDescription(Api.t(ctx, "Send", "Enviar"));
            sendBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { sendChat(); } });
            LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(dp(30), dp(30));
            sp.leftMargin = dp(3);
            chatRow.addView(sendBtn, sp);
            LinearLayout.LayoutParams crp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            crp.topMargin = dp(4);
            panel.addView(chatRow, crp);
            colL = new LinearLayout(ctx); colL.setOrientation(LinearLayout.VERTICAL);
            colR = new LinearLayout(ctx); colR.setOrientation(LinearLayout.VERTICAL);
            panel = mainPanel;
            panel.addView(radioPane);
            buildFlightPane();
            panel.addView(flightPane);

            panel.setVisibility(View.GONE);
            root.addView(panel, new FrameLayout.LayoutParams(dp(PW), FrameLayout.LayoutParams.WRAP_CONTENT));

            lp = new WindowManager.LayoutParams(
                    dp(34), dp(34),   // explicit sizes per state: a wrap-content window stayed bubble-sized and clipped the panel
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            lp.x = Api.prefs(ctx).getInt("ov_x", dp(12));
            lp.y = Api.prefs(ctx).getInt("ov_y", dp(120));
            wm.addView(root, lp);
            inst = this;
            active = true;
            PipReply.overlayHook = refreshRun;
            ctx.registerComponentCallbacks(cfgCb);
            PilotService.refreshNotif(ctx);
            root.post(new Runnable() { @Override public void run() { clamp(); } });
            refresh();
        } catch (Throwable t) {
            // permission revoked, or the window could not be added: the PiP / notification fallback stays in use
            root = null;
            active = false;
            PipReply.overlayHook = null;
        }
    }

    // ---------- drag ----------
    private final View.OnTouchListener dragger = new View.OnTouchListener() {
        private float sx, sy; private int ox, oy; private boolean moved;
        @Override public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    sx = e.getRawX(); sy = e.getRawY(); ox = lp.x; oy = lp.y; moved = false;
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float mx = e.getRawX() - sx, my = e.getRawY() - sy;
                    if (!moved && Math.hypot(mx, my) > dp(8)) moved = true;
                    if (moved) { lp.x = Math.round(ox + mx); lp.y = Math.round(oy + my); clamp(); }
                    return true;
                }
                case MotionEvent.ACTION_UP:
                    if (moved) {
                        savePos();
                    } else if (v == bubble) {
                        autoExpanded = false;
                        setExpanded(true);
                    }
                    return true;
                default:
                    return true;
            }
        }
    };

    /** Screen rotated: fit the window into the new screen size once the system has settled. */
    private final android.content.ComponentCallbacks cfgCb = new android.content.ComponentCallbacks() {
        @Override public void onConfigurationChanged(android.content.res.Configuration c) {
            h.postDelayed(new Runnable() { @Override public void run() { clamp(); } }, 300);
            h.postDelayed(new Runnable() { @Override public void run() { clamp(); } }, 1000);
        }
        @Override public void onLowMemory() { }
    };

    /** Keeps the window on the screen and applies the new position. */
    private void clamp() {
        if (root == null) return;
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);   // current rotation
        int w = dp(34), hh = dp(34);
        if (expanded && big) {
            w = tabletW(dm); hh = tabletH(dm);
            panel.getLayoutParams().width = w;
            panel.getLayoutParams().height = hh;
            panel.setScaleX(1f); panel.setScaleY(1f);
            lp.width = w; lp.height = hh;
        } else if (expanded) {
            // measure the panel ourselves: a wrap-content window gets cut at the screen edge and then reports the cut size
            w = panelW(dm);
            panel.getLayoutParams().width = w;
            panel.getLayoutParams().height = FrameLayout.LayoutParams.WRAP_CONTENT;
            panel.setScaleX(1f); panel.setScaleY(1f);
            panel.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(8000, View.MeasureSpec.AT_MOST));
            int full = panel.getMeasuredHeight();
            // taller than the screen: shrink the whole panel proportionally instead of cutting it
            float f = Math.max(0.5f, Math.min(big ? 0.85f : 1f, (dm.heightPixels - dp(6)) / (float) Math.max(1, full)));
            if (f < 1f) {
                panel.getLayoutParams().height = full;
                panel.setPivotX(0); panel.setPivotY(0);
                panel.setScaleX(f); panel.setScaleY(f);
            }
            w = Math.round(w * f);
            hh = Math.min(Math.round(full * f), dm.heightPixels);
            lp.width = w;
            lp.height = hh;
        } else {
            panel.setScaleX(1f); panel.setScaleY(1f);
        }
        if (big && expanded && bigCenter) { lp.x = (dm.widthPixels - w) / 2; lp.y = Math.max(0, (dm.heightPixels - hh) / 2); bigCenter = false; }
        lp.x = Math.max(0, Math.min(lp.x, dm.widthPixels - w));
        lp.y = Math.max(0, Math.min(lp.y, dm.heightPixels - hh));
        if (reattachNext) {
            reattachNext = false;
            try { wm.removeViewImmediate(root); wm.addView(root, lp); }   // a new window: no slide animation between bubble and panel
            catch (Throwable t) { try { wm.updateViewLayout(root, lp); } catch (Exception ignored) { } }
            return;
        }
        try { wm.updateViewLayout(root, lp); } catch (Exception ignored) { }
    }

    private boolean reattachNext;

    /** Max height of the message area: leaves room for header, buttons and status on this screen. */
    private boolean bigCenter;

    /** Compact: one column in the usual order. Enlarged: controls on the left, message / radio log / ATIS on the right. */
    private void arrangeRadio() {
        if (radioPane == null || colL == null) return;
        if (!menuBuilt) {
            menuBuilt = true;
            // Radio log card: title + phase chip, log inside
            logCard = new LinearLayout(ctx);
            logCard.setOrientation(LinearLayout.VERTICAL);
            logCard.setPadding(dp(8), dp(6), dp(8), dp(6));
            logCard.setBackground(Ui.shape(ctx, 0x66012C33, Ui.STROKE, 12));
            LinearLayout lh = new LinearLayout(ctx);
            lh.setOrientation(LinearLayout.HORIZONTAL);
            lh.setGravity(Gravity.CENTER_VERTICAL);
            TextView lt = new TextView(ctx);
            lt.setText(Api.t(ctx, "RADIO LOG", "LOG DE RÁDIO"));
            lt.setTextSize(9); lt.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); lt.setTextColor(Ui.DIM);
            lh.addView(lt, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            logChip = new TextView(ctx);
            logChip.setTextSize(8); logChip.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); logChip.setTextColor(Ui.CYAN);
            logChip.setPadding(dp(6), dp(1), dp(6), dp(1));
            logChip.setBackground(Ui.shape(ctx, 0x33000000, Ui.STROKE, 8));
            lh.addView(logChip);
            logCard.addView(lh);
            if (logScroll.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) logScroll.getParent()).removeView(logScroll);
            logScroll.setVisibility(View.VISIBLE);
            LinearLayout.LayoutParams lsp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lsp.topMargin = dp(2);
            logCard.addView(logScroll, lsp);

            // Radio menu card: header (title + Mayday), context line, readback card, rows, ATIS
            menuCard = new LinearLayout(ctx);
            menuCard.setOrientation(LinearLayout.VERTICAL);
            menuCard.setPadding(dp(8), dp(6), dp(8), dp(6));
            menuCard.setBackground(Ui.shape(ctx, 0x66012C33, Ui.STROKE, 12));
            LinearLayout mh = new LinearLayout(ctx);
            mh.setOrientation(LinearLayout.HORIZONTAL);
            mh.setGravity(Gravity.CENTER_VERTICAL);
            menuTitle = new TextView(ctx);
            menuTitle.setTextSize(9); menuTitle.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); menuTitle.setTextColor(Ui.DIM);
            menuTitle.setSingleLine(true);
            menuTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
            mh.addView(menuTitle, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            bEmerg.setMinWidth(dp(64));
            mh.addView(bEmerg, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(26)));
            menuCard.addView(mh);
            pRow = new LinearLayout(ctx);
            pRow.setOrientation(LinearLayout.HORIZONTAL);
            for (View v : new View[] { bProc, bAtis }) if (v.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) v.getParent()).removeView(v);
            LinearLayout.LayoutParams p1 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.5f); p1.rightMargin = dp(2);
            LinearLayout.LayoutParams p2 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f); p2.leftMargin = dp(2);
            pRow.addView(bProc, p1); pRow.addView(bAtis, p2);
            freqBox = new LinearLayout(ctx);
            freqBox.setOrientation(LinearLayout.VERTICAL);
            for (View v : new View[] { freqRow, quickRow }) {
                if (v.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) v.getParent()).removeView(v);
                freqBox.addView(v);
            }
            View[] inner = { ctxView, msgCard, pRow, reqGrid, atisBox };
            for (View v : inner) {
                if (v.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) v.getParent()).removeView(v);
                if (v == msgCard || v == atisBox) { LinearLayout.LayoutParams q = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT); q.topMargin = dp(3); menuCard.addView(v, q); }
                else if (v == pRow) { LinearLayout.LayoutParams q = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT); q.topMargin = dp(3); menuCard.addView(v, q); }
                else menuCard.addView(v);
            }
            ctxView.setPadding(0, dp(3), 0, 0);
        }
        if (arranged == (big ? 1 : 0)) return;
        arranged = big ? 1 : 0;
        View[] all = { logCard, menuCard, evView, freqBox, chatRow, flightPane, homePane, checkPane, colL, colR };
        for (View v : all) if (v != null && v.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) v.getParent()).removeView(v);
        radioPane.removeAllViews(); colL.removeAllViews(); colR.removeAllViews();
        logScroll.setMinimumHeight(big ? dp(150) : 0);
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        gap.topMargin = dp(4);
        if (!big) {
            if (homePane != null) homePane.setVisibility(View.GONE);
            if (checkPane != null) checkPane.setVisibility(View.GONE);
            radioPane.setOrientation(LinearLayout.VERTICAL);
            radioPane.addView(logCard);
            radioPane.addView(evView);
            radioPane.addView(menuCard, gap);
            radioPane.addView(freqBox); radioPane.addView(chatRow);
            panel.addView(flightPane);
        } else {
            radioPane.setOrientation(LinearLayout.HORIZONTAL);
            panel.addView(flightPane);
            if (homePane == null) buildHome();
            if (homePane.getParent() == null) panel.addView(homePane);
            if (checkPane == null) buildCheck();
            if (checkPane.getParent() == null) panel.addView(checkPane);
            colL.addView(evView);
            colL.addView(menuCard, gap);
            colR.addView(logCard);
            colR.addView(freqBox, gap);
            colR.addView(chatRow, gap);
            LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            l.rightMargin = dp(5);
            LinearLayout.LayoutParams r = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.35f);
            r.leftMargin = dp(5);
            if (scrollL == null) { scrollL = new ScrollView(ctx); scrollR = new ScrollView(ctx); scrollL.setVerticalScrollBarEnabled(false); scrollR.setVerticalScrollBarEnabled(false); }
            for (ScrollView sv : new ScrollView[] { scrollL, scrollR }) sv.removeAllViews();
            scrollL.addView(colL, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            scrollR.addView(colR, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            radioPane.addView(scrollL, l);
            radioPane.addView(scrollR, r);
        }
    }

    private String phaseLabel() {
        if (!PilotService.hasPos) return Api.t(ctx, "PREFLIGHT", "PRÉ-VOO");
        if (Phase.air) return Api.t(ctx, "AIRBORNE", "EM VOO");
        if (!Phase.onRwy.isEmpty()) return Api.t(ctx, "ON RUNWAY", "NA PISTA");
        return Api.t(ctx, "GROUND", "SOLO");
    }

    private void rowText(Button b, String title, String sub) {
        android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder(title);
        sb.setSpan(new android.text.style.StyleSpan(Typeface.BOLD), 0, title.length(), 0);
        sb.setSpan(new android.text.style.ForegroundColorSpan(Ui.TXT), 0, title.length(), 0);
        if (sub != null && !sub.isEmpty()) {
            int st = sb.length() + 1;
            sb.append("\n").append(sub);
            sb.setSpan(new android.text.style.RelativeSizeSpan(0.78f), st, sb.length(), 0);
            sb.setSpan(new android.text.style.ForegroundColorSpan(Ui.DIM), st, sb.length(), 0);
        }
        b.setText(sb);
    }

    private String call(String type) {
        return RadioLog.callFor("pt".equals(Api.uiLang(ctx)), type, "", Api.callsign(ctx).trim().toUpperCase(), Phase.air, PilotService.contact);
    }

    /** Panel width: normal 220 dp, or ~90% of the screen when enlarged. */
    private DisplayMetrics dm0b() { DisplayMetrics d = new DisplayMetrics(); wm.getDefaultDisplay().getRealMetrics(d); return d; }

    private int panelW(DisplayMetrics dm) {
        return big ? tabletW(dm) : dp(PW);
    }


    private ValueAnimator swayAnim;
    private boolean tabletOn;

    /** "Tablet" look for the enlarged panel: bezel, 8 deg tilt, rise animation, constant tiny sway (fixed animation, no sensors). */
    private void applyTablet(boolean on, boolean animate) {
        if (panel == null) return;
        if (swayAnim != null) { swayAnim.cancel(); swayAnim = null; }
        h.removeCallbacks(swayRun);
        if (!on) {
            tabletOn = false;
            retint(panel, false); tinted = false;
            panel.setPadding(dp(6), dp(2), dp(6), dp(6));
            panel.setBackground(Ui.shape(ctx, 0xEB012C33, Ui.STROKE, 12));
            panel.setRotationX(0); panel.setRotationY(0); panel.setTranslationY(0); panel.setAlpha(1f);
            panel.setElevation(0); panel.setScaleX(1f); panel.setScaleY(1f);
            return;
        }
        final boolean first = !tabletOn;
        tabletOn = true;
        panel.setPadding(dp(21), dp(5), dp(21), dp(14));
        panel.setBackground(new Bezel());
        panel.setCameraDistance(9000f * ctx.getResources().getDisplayMetrics().density);
        final int w = panel.getLayoutParams().width > 0 ? panel.getLayoutParams().width : panel.getWidth(), hh = panel.getLayoutParams().height > 0 ? panel.getLayoutParams().height : panel.getHeight();
        panel.setPivotX(w > 0 ? w / 2f : dp(200)); panel.setPivotY(hh > 0 ? hh : dp(300));
        final boolean rise = animate && first;
        swayT0 = System.currentTimeMillis();
        h.removeCallbacks(swayRun);
        if (rise) {
            // short power-on rise at full frame rate, then only a slow low-rate sway (cheap on the GPU)
            swayAnim = ValueAnimator.ofFloat(0f, 1f);
            swayAnim.setDuration(350);
            swayAnim.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
                @Override public void onAnimationUpdate(ValueAnimator a) {
                    if (panel == null) return;
                    float k = (Float) a.getAnimatedValue();
                    float e = 1f - (1f - k) * (1f - k);
                    panel.setRotationX(TILT * e + 62f * (1f - e));
                    panel.setTranslationY(dp(40) * (1f - e));
                    panel.setAlpha(0.2f + 0.8f * e);
                }
            });
            swayAnim.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator an) { if (tabletOn && !powering) { swayT0 = System.currentTimeMillis(); h.post(swayRun); } }
            });
            swayAnim.start();
        } else {
            panel.setAlpha(1f);
            h.post(swayRun);
        }
    }

    private static final float TILT = 8f;
    private long swayT0;
    private boolean powering;
    private final Runnable swayRun = new Runnable() {
        @Override public void run() {
            if (!tabletOn || panel == null || powering || !expanded) return;
            double t = (System.currentTimeMillis() - swayT0) / 1000.0;
            panel.setRotationX(TILT + (float) (0.6 * Math.sin(t * 0.9)));
            panel.setRotationY((float) (1.0 * Math.sin(t * 0.6 + 1.3)));
            panel.setTranslationY((float) (dp(2) * Math.sin(t * 0.8)));
            h.postDelayed(this, 120);   // ~8 updates per second: the motion is tiny, a full 60 fps animation cost sim frame rate
        }
    };

    /** PWR key: the reverse of the power-on rise - the tablet drops down, tilts flat and fades, then the window closes. */
    private void powerOff() {
        if (!tabletOn || panel == null || powering) { autoExpanded = false; setExpanded(false); return; }
        powering = true;
        h.removeCallbacks(swayRun);
        if (swayAnim != null) { swayAnim.cancel(); swayAnim = null; }
        panel.setPivotY(panel.getHeight());
        final float r0 = panel.getRotationX(), t0 = panel.getTranslationY();
        ValueAnimator va = ValueAnimator.ofFloat(0f, 1f);
        va.setDuration(350);
        va.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator a) {
                if (panel == null) return;
                float k = (Float) a.getAnimatedValue();
                float e = k * k;   // ease-in: starts slow, then falls
                panel.setRotationX(r0 + (62f - r0) * e);
                panel.setTranslationY(t0 + (dp(90) - t0) * e);
                panel.setAlpha(1f - 0.8f * e);
            }
        });
        va.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator an) {
                powering = false;
                if (panel != null) { panel.setRotationX(TILT); panel.setTranslationY(0); panel.setAlpha(1f); }
                autoExpanded = false;
                setExpanded(false);
            }
        });
        va.start();
    }


    /** Bubble, compact panel and tablet each keep their own position. */
    private String posKey() { return !expanded ? "ov" : big ? "tb" : "pc"; }
    private void savePos() { String k = posKey(); Api.prefs(ctx).edit().putInt(k + "_x", lp.x).putInt(k + "_y", lp.y).apply(); }
    private void loadPos() {
        String k = posKey();
        android.content.SharedPreferences p = Api.prefs(ctx);
        if (k.equals("ov")) { lp.x = p.getInt("ov_x", dp(12)); lp.y = p.getInt("ov_y", dp(120)); }
        else if (k.equals("pc")) { lp.x = p.getInt("pc_x", p.getInt("ov_x", dp(12))); lp.y = p.getInt("pc_y", p.getInt("ov_y", dp(120))); }
        else if (p.contains("tb_x")) { lp.x = p.getInt("tb_x", 0); lp.y = p.getInt("tb_y", 0); }
        else bigCenter = true;
    }
    private int tabletH(DisplayMetrics dm) { return Math.min(dp(360), dm.heightPixels - dp(16)); }
    private int tabletW(DisplayMetrics dm) { return Math.min(Math.min(dp(620), dm.widthPixels - dp(16)), Math.round(tabletH(dm) * 1.75f)); }


    /** Graphite bezel with a dark screen and decorative side keys (EFB look). */
    private final class Bezel extends Drawable {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF r = new RectF();
        @Override public void draw(Canvas c) {
            float W = getBounds().width(), H = getBounds().height();
            p.setStyle(Paint.Style.FILL); p.setColor(0xFF17191C);
            r.set(0, 0, W, H); c.drawRoundRect(r, dp(18), dp(18), p);
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(2)); p.setColor(0x88C8D0D4);
            r.set(dp(1), dp(1), W - dp(1), H - dp(1)); c.drawRoundRect(r, dp(17), dp(17), p);
            float top = dp(32), left = dp(18), bot = H - dp(10), right = W - dp(18);
            p.setStyle(Paint.Style.FILL); p.setColor(0xFF2A2D32);
            r.set(left, top, right, bot); c.drawRoundRect(r, dp(10), dp(10), p);
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(1)); p.setColor(0x55000000);
            c.drawRoundRect(r, dp(10), dp(10), p);
            float kh = dp(20), gap = (bot - top - 5 * kh) / 6f;
            for (int i = 0; i < 5; i++) {
                float y = top + gap + i * (kh + gap);
                for (int side = 0; side < 2; side++) {
                    float x0 = side == 0 ? dp(3) : W - dp(14);
                    p.setStyle(Paint.Style.FILL); p.setColor(0xFF24272B);
                    r.set(x0, y, x0 + dp(11), y + kh); c.drawRoundRect(r, dp(2), dp(2), p);
                    p.setColor(0xFFC9C4B6); r.set(x0 + dp(2), y + kh / 2f - dp(1), x0 + dp(9), y + kh / 2f + dp(1)); c.drawRect(r, p);
                }
            }
        }
        @Override public void setAlpha(int a) { }
        @Override public void setColorFilter(android.graphics.ColorFilter cf) { }
        @Override public int getOpacity() { return android.graphics.PixelFormat.TRANSLUCENT; }
    }

    private static int neutral(int c) {
        int a = c >>> 24, r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (Math.max(r, Math.max(g, b)) > 0x70) return c;   // accents stay as they are
        int gr = Math.round(0.30f * r + 0.59f * g + 0.11f * b);
        int n = 0x30 + Math.round(gr * 0.9f);
        return (a << 24) | (n << 16) | (n << 8) | n;
    }

    private Drawable neutralCopy(Drawable d) {
        try {
            Drawable.ConstantState cs = d.getConstantState();
            if (cs == null) return null;
            Drawable cp = cs.newDrawable().mutate();
            GradientDrawable g = null;
            if (cp instanceof RippleDrawable) { Drawable in = ((RippleDrawable) cp).getDrawable(0); if (in instanceof GradientDrawable) g = (GradientDrawable) in; }
            else if (cp instanceof GradientDrawable) g = (GradientDrawable) cp;
            if (g == null || g.getColor() == null) return null;
            int c0 = g.getColor().getDefaultColor();
            if (neutral(c0) == c0) return null;
            g.setColor(neutral(c0));
            g.setStroke(dp(1), 0x44FFFFFF);
            return cp;
        } catch (Throwable t) { return null; }
    }

    /** Tablet palette: dark backgrounds turn neutral grey (accents keep their colour); undone for the compact panel. */
    private void retint(View v, boolean on) {
        Drawable bg = v.getBackground();
        if (on) {
            if (bg != null && !(bg instanceof Bezel) && cur.get(v) != bg) {
                Drawable n = neutralCopy(bg);
                if (n != null) { orig.put(v, bg); cur.put(v, n); v.setBackground(n); }
            }
        } else if (orig.containsKey(v)) {
            if (bg == cur.get(v)) v.setBackground(orig.get(v));
            orig.remove(v); cur.remove(v);
        }
        if (v instanceof ViewGroup) { ViewGroup vg = (ViewGroup) v; for (int i = 0; i < vg.getChildCount(); i++) retint(vg.getChildAt(i), on); }
    }

    private void updateClock() {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("EEE d MMM  HH:mm'Z'", java.util.Locale.US);
        f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        clockView.setText(f.format(new java.util.Date()));
    }

    private void styleKeys() {
        for (int i = 0; i < 5; i++) {
            boolean act = page == i;
            keys[i].setTextColor(act ? 0xFF1E2227 : 0xFFD8D4C8);
            keys[i].setBackground(Ui.ripple(ctx, act ? 0xFFE8EAED : 0xFF2A2D31, 0x44FFFFFF, 4));
        }
    }

    /** Tablet pages. */
    private void openPage(int n) {
        { page = n; if (n == 2) miniView = false; if (n == 3) miniView = true; }
        if (n == 4) Checklist.sel = -1;
        refresh(); updateFlight();
    }

    private final class Ic extends View {
        private final int kind; int col = Ui.CYAN; private final Paint pt = new Paint(Paint.ANTI_ALIAS_FLAG); private final RectF rf = new RectF();
        Ic(int k) { super(ctx); kind = k; }
        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), cx = w / 2f, cy = getHeight() / 2f;
            pt.setColor(col); pt.setStyle(Paint.Style.STROKE); pt.setStrokeWidth(w * 0.06f); pt.setStrokeCap(Paint.Cap.ROUND); pt.setStrokeJoin(Paint.Join.ROUND);
            if (kind == 0) {
                pt.setStyle(Paint.Style.FILL); c.drawCircle(cx, cy, w * 0.07f, pt); pt.setStyle(Paint.Style.STROKE);
                for (int i = 1; i <= 3; i++) { float r = w * (0.10f + 0.11f * i); rf.set(cx - r, cy - r, cx + r, cy + r); c.drawArc(rf, -45, 90, false, pt); c.drawArc(rf, 135, 90, false, pt); }
            } else if (kind == 1) {
                rf.set(w * 0.22f, w * 0.12f, w * 0.78f, w * 0.88f); c.drawRoundRect(rf, w * 0.06f, w * 0.06f, pt);
                for (int i = 0; i < 4; i++) { float y = w * (0.30f + 0.15f * i); c.drawLine(w * 0.32f, y, w * (i == 3 ? 0.5f : 0.68f), y, pt); }
            } else if (kind == 2) {
                android.graphics.Path p = new android.graphics.Path();
                p.moveTo(w * 0.12f, w * 0.25f); p.lineTo(w * 0.38f, w * 0.15f); p.lineTo(w * 0.62f, w * 0.25f); p.lineTo(w * 0.88f, w * 0.15f);
                p.lineTo(w * 0.88f, w * 0.75f); p.lineTo(w * 0.62f, w * 0.85f); p.lineTo(w * 0.38f, w * 0.75f); p.lineTo(w * 0.12f, w * 0.85f); p.close();
                c.drawPath(p, pt); c.drawLine(w * 0.38f, w * 0.15f, w * 0.38f, w * 0.75f, pt); c.drawLine(w * 0.62f, w * 0.25f, w * 0.62f, w * 0.85f, pt);
            } else if (kind == 4) {
                rf.set(w * 0.22f, w * 0.14f, w * 0.78f, w * 0.88f); c.drawRoundRect(rf, w * 0.06f, w * 0.06f, pt);
                for (int q = 0; q < 3; q++) { float y = w * (0.34f + 0.19f * q); c.drawLine(w * 0.31f, y, w * 0.37f, y + w * 0.04f, pt); c.drawLine(w * 0.37f, y + w * 0.04f, w * 0.45f, y - w * 0.05f, pt); c.drawLine(w * 0.54f, y, w * 0.70f, y, pt); }
            } else {
                c.drawCircle(cx, cy, w * 0.38f, pt); pt.setStyle(Paint.Style.FILL); c.drawCircle(cx, w * 0.32f, w * 0.045f, pt);
                pt.setStyle(Paint.Style.STROKE); c.drawLine(cx, w * 0.45f, cx, w * 0.70f, pt);
            }
        }
    }

    private View tile(int icon, String label, final int target) {
        LinearLayout t = new LinearLayout(ctx);
        t.setOrientation(LinearLayout.VERTICAL);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(4), dp(8), dp(4), dp(8));
        t.setBackground(Ui.ripple(ctx, 0xFFE8EAED, 0xFFFFFFFF, 14));
        Ic ic = new Ic(icon); ic.col = 0xFF20262B;
        t.addView(ic, new LinearLayout.LayoutParams(dp(40), dp(40)));
        TextView tv = new TextView(ctx);
        tv.setText(label); tv.setTextSize(11); tv.setTypeface(Typeface.DEFAULT_BOLD); tv.setTextColor(0xFF20262B); tv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpt = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lpt.topMargin = dp(5);
        t.addView(tv, lpt);
        t.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { openPage(target); } });
        return t;
    }

    private static final String[][] PF = {
        {"callsign", "CALLSIGN", "INDICATIVO"}, {"model", "MODEL", "MODELO"}, {"dep", "FROM", "ORIGEM"}, {"arr", "TO", "DESTINO"},
        {"deprwy", "DEP RWY", "PISTA SAÍDA"}, {"arrrwy", "ARR RWY", "PISTA CHEG."}, {"livery", "REGISTRATION", "MATRÍCULA"}, {"cruise", "CRUISE ALT", "ALT CRUZEIRO"},
        {"sid", "SID", "SID"}, {"star", "STAR", "STAR"}, {"route", "ROUTE", "ROTA"}
    };

    private String pfGet(String k) { return k.equals("callsign") ? Api.callsign(ctx) : Api.field(ctx, k); }

    /** Fuel & payload card (from the last SimBrief import) and the editable flight plan, both below the telemetry. */
    private void buildLoadCard() {
        loadCard = new LinearLayout(ctx);
        loadCard.setOrientation(LinearLayout.VERTICAL);
        loadCard.setPadding(dp(8), dp(6), dp(8), dp(6));
        loadCard.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        LinearLayout.LayoutParams lm = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lm.topMargin = dp(4);
        flightCol.addView(loadCard, lm);
    }

    private void buildPlanEdit() {
        planEdit = new LinearLayout(ctx);
        planEdit.setOrientation(LinearLayout.VERTICAL);
        planEdit.setPadding(dp(8), dp(6), dp(8), dp(6));
        planEdit.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        TextView t = new TextView(ctx);
        t.setText(Api.t(ctx, "EDIT FLIGHT PLAN", "EDITAR PLANO DE VOO")); t.setTextSize(8); t.setTextColor(Ui.DIM); t.setTypeface(Typeface.DEFAULT_BOLD);
        planEdit.addView(t);
        LinearLayout bar = new LinearLayout(ctx);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView imp = chip(Api.t(ctx, "Import from SimBrief", "Importar do SimBrief"), true, new View.OnClickListener() { @Override public void onClick(View v) { importSb(); } });
        bar.addView(imp, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(26)));
        sbStatus = new TextView(ctx);
        sbStatus.setTextSize(9); sbStatus.setTextColor(Ui.DIM); sbStatus.setPadding(dp(8), 0, 0, 0);
        bar.addView(sbStatus, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        bp.topMargin = dp(4); bp.bottomMargin = dp(2);
        planEdit.addView(bar, bp);
        boolean pt = "pt".equals(Api.uiLang(ctx));
        LinearLayout row = null;
        for (int i = 0; i < PF.length; i++) {
            final String key = PF[i][0];
            boolean full = key.equals("route");
            if (full || row == null || i % 2 == 0) {
                row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                planEdit.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            }
            LinearLayout col = new LinearLayout(ctx);
            col.setOrientation(LinearLayout.VERTICAL);
            TextView l = new TextView(ctx);
            l.setText(PF[i][pt ? 2 : 1]); l.setTextSize(7); l.setTextColor(Ui.DIM); l.setTypeface(Typeface.DEFAULT_BOLD);
            col.addView(l);
            final EditText e = new EditText(ctx);
            e.setSingleLine(true);
            e.setInputType(android.text.InputType.TYPE_CLASS_TEXT | (key.equals("route") ? 0 : android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS) | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            e.setTextSize(11); e.setTextColor(Ui.TXT); e.setHintTextColor(Ui.DIM);
            e.setBackground(Ui.shape(ctx, 0xFF22262A, Ui.STROKE, 6));
            e.setPadding(dp(6), dp(3), dp(6), dp(3));
            e.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
            e.setTag("pf:" + key);
            e.setOnTouchListener(new View.OnTouchListener() {
                @Override public boolean onTouch(View v, MotionEvent ev) {
                    if (ev.getActionMasked() == MotionEvent.ACTION_DOWN && !typing) beginTyping(e);
                    return false;
                }
            });
            e.setOnEditorActionListener(new TextView.OnEditorActionListener() {
                @Override public boolean onEditorAction(TextView v, int a, KeyEvent ev) { endTyping(); return true; }
            });
            planFields.put(key, e);
            col.addView(e, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(28)));
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            cp.topMargin = dp(3);
            if (!full && i % 2 == 1) cp.leftMargin = dp(6);
            row.addView(col, cp);
        }
        LinearLayout.LayoutParams pm = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        pm.topMargin = dp(4);
        wptBox.addView(planEdit, pm);
        syncPlanFields();
    }

    private void syncPlanFields() {
        for (java.util.Map.Entry<String, EditText> en : planFields.entrySet()) {
            String v = pfGet(en.getKey());
            if (!en.getValue().getText().toString().equals(v) && !en.getValue().hasFocus()) en.getValue().setText(v);
        }
    }

    /** Saves the edited fields; while flying, the server gets the new plan with the next upload. */
    private void commitPlanFields() {
        boolean changed = false;
        for (java.util.Map.Entry<String, EditText> en : planFields.entrySet()) {
            String k = en.getKey(), v = en.getValue().getText().toString().trim();
            if (!k.equals("route")) v = v.toUpperCase();
            if (k.equals("cruise")) v = v.replaceAll("[^0-9A-Za-z]", "");
            if (!v.equals(pfGet(k))) { changed = true; if (k.equals("callsign")) Api.setCallsign(ctx, v); else Api.setField(ctx, k, v); }
        }
        if (changed) { PilotService.replan = true; sbStatus.setText(Api.t(ctx, "Plan saved", "Plano salvo")); refresh(); updateFlight(); }
    }

    private void importSb() {
        final String user = Api.field(ctx, "sbuser").trim();
        if (user.isEmpty()) { sbStatus.setText(Api.t(ctx, "Set your SimBrief username in Settings.", "Informe o usuário do SimBrief em Configurações.")); return; }
        sbStatus.setText(Api.t(ctx, "Importing...", "Importando..."));
        SimBrief.fetch(user, new SimBrief.Cb() {
            @Override public void done(final SimBrief.Plan p) {
                h.post(new Runnable() { @Override public void run() {
                    if (root == null) return;
                    if (p.error != null) { sbStatus.setText(SimBrief.errText(ctx, p.error)); return; }
                    SimBrief.apply(ctx, p);
                    PilotService.replan = true;
                    sbStatus.setText(Api.t(ctx, "Imported ", "Importado ") + p.dep + " \u2192 " + p.arr);
                    syncPlanFields(); refresh(); updateFlight();
                } });
            }
        });
    }

    private static final String[][] LOAD = {
        {"ramp", "Block fuel", "Combustível total"}, {"taxi", "Taxi", "Táxi"}, {"trip", "Trip", "Trecho"}, {"cont", "Contingency", "Contingência"},
        {"alt", "Alternate", "Alternativa"}, {"reserve", "Reserve", "Reserva"}, {"pax", "Passengers", "Passageiros"}, {"bags", "Bags", "Bagagens"},
        {"cargo", "Cargo", "Carga"}, {"payload", "Payload", "Carga paga"}, {"zfw", "ZFW", "ZFW"}, {"tow", "TOW", "TOW"}, {"ldw", "Landing weight", "Peso no pouso"}
    };
    private String loadSig = "";

    private void updateLoadCard() {
        if (loadCard == null) return;
        org.json.JSONObject o = SimBrief.load(ctx);
        String sig = o == null ? "none" : o.toString();
        sig += Api.uiLang(ctx);
        if (sig.equals(loadSig)) return;
        loadSig = sig;
        loadCard.removeAllViews();
        boolean pt = "pt".equals(Api.uiLang(ctx));
        TextView t = new TextView(ctx);
        String unit = o == null ? "" : o.optString("units", "kg");
        t.setText(Api.t(ctx, "FUEL & PAYLOAD", "COMBUSTÍVEL E CARGA") + (unit.isEmpty() ? "" : "  \u00B7  " + unit.toUpperCase())); t.setTextSize(8); t.setTextColor(Ui.DIM); t.setTypeface(Typeface.DEFAULT_BOLD);
        loadCard.addView(t);
        if (o == null) {
            TextView hnt = new TextView(ctx);
            hnt.setText(Api.t(ctx, "Import a SimBrief plan to see fuel and payload.", "Importe um plano do SimBrief para ver combustível e carga."));
            hnt.setTextSize(9); hnt.setTextColor(Ui.DIM); hnt.setPadding(0, dp(3), 0, 0);
            loadCard.addView(hnt);
            return;
        }
        LinearLayout row = null; int n = 0;
        for (String[] r : LOAD) {
            String v = o.optString(r[0], "");
            if (v.isEmpty()) continue;
            if (n % 2 == 0) { row = new LinearLayout(ctx); row.setOrientation(LinearLayout.HORIZONTAL); LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT); rp.topMargin = dp(3); loadCard.addView(row, rp); }
            LinearLayout c = new LinearLayout(ctx);
            c.setOrientation(LinearLayout.VERTICAL);
            TextView l = new TextView(ctx); l.setText(r[pt ? 2 : 1].toUpperCase()); l.setTextSize(7); l.setTextColor(Ui.DIM); l.setTypeface(Typeface.DEFAULT_BOLD);
            TextView val = new TextView(ctx); val.setText(v); val.setTextSize(11); val.setTextColor(Ui.TXT); val.setTypeface(Typeface.DEFAULT_BOLD);
            c.addView(l); c.addView(val);
            row.addView(c, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            n++;
        }
        if (n % 2 == 1) row.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
    }

    private void buildCheck() {
        checkPane = new LinearLayout(ctx);
        checkPane.setOrientation(LinearLayout.VERTICAL);
        checkPane.setVisibility(View.GONE);
        checkHead = new TextView(ctx);
        checkHead.setTextSize(10); checkHead.setTextColor(Ui.DIM); checkHead.setTypeface(Typeface.MONOSPACE);
        checkHead.setPadding(dp(4), 0, dp(4), dp(3));
        checkPane.addView(checkHead);
        android.widget.HorizontalScrollView hs = new android.widget.HorizontalScrollView(ctx);
        hs.setHorizontalScrollBarEnabled(false);
        checkPhases = new LinearLayout(ctx);
        checkPhases.setOrientation(LinearLayout.HORIZONTAL);
        hs.addView(checkPhases);
        checkPane.addView(hs, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        ScrollView sv = new ScrollView(ctx);
        sv.setVerticalScrollBarEnabled(false);
        checkList = new LinearLayout(ctx);
        checkList.setOrientation(LinearLayout.VERTICAL);
        sv.addView(checkList, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f);
        sp.topMargin = dp(4);
        checkPane.addView(sv, sp);
    }

    private TextView chip(String text, boolean on, View.OnClickListener l) {
        TextView t = new TextView(ctx);
        t.setText(text); t.setTextSize(10); t.setTypeface(Typeface.DEFAULT_BOLD); t.setGravity(Gravity.CENTER);
        t.setTextColor(on ? 0xFF1E2227 : 0xFFD8D4C8);
        t.setBackground(Ui.ripple(ctx, on ? 0xFFE8EAED : 0xFF2A2D31, 0x44FFFFFF, 8));
        t.setPadding(dp(9), 0, dp(9), 0);
        t.setOnClickListener(l);
        return t;
    }

    /** Checklist page: aircraft family from the model field, phase follows the flight unless picked by hand. */
    private void renderCheck() {
        if (checkPane == null) return;
        final boolean pt = Api.uiLang(ctx).equals("pt");
        final String fam = Checklist.family(Api.field(ctx, "model"));
        final boolean follow = Checklist.sel < 0;
        final int ph = follow ? Checklist.auto(PilotService.hasPos, Phase.air, !Phase.onRwy.isEmpty(), PilotService.lastGs, Phase.etaMin) : Checklist.sel;
        final java.util.List<String[]> items = Checklist.items(fam, ph);
        String mdl = Api.field(ctx, "model").trim().toUpperCase();
        checkHead.setText((mdl.isEmpty() ? Checklist.familyName(fam, pt) : mdl + " \u00B7 " + Checklist.familyName(fam, pt)) + "   " + Checklist.doneCount(fam, ph) + "/" + items.size());
        String sig = fam + ph + follow + ":" + Checklist.doneCount(fam, ph) + pt;
        if (sig.equals(checkSig)) return;   // nothing changed: keep the list (and its scroll position)
        checkSig = sig;
        checkPhases.removeAllViews();
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(26));
        cp.rightMargin = dp(4);
        checkPhases.addView(chip("AUTO", follow, new View.OnClickListener() { @Override public void onClick(View v) { Checklist.sel = -1; checkSig = ""; renderCheck(); } }), cp);
        for (int p = 0; p < Checklist.PHASES.length; p++) {
            final int pp = p;
            checkPhases.addView(chip(Checklist.PHASES[p][pt ? 1 : 0], !follow && p == ph, new View.OnClickListener() { @Override public void onClick(View v) { Checklist.sel = pp; checkSig = ""; renderCheck(); } }), cp);
        }
        if (follow) { for (int k = 0; k < checkPhases.getChildCount(); k++) if (k == ph + 1) ((TextView) checkPhases.getChildAt(k)).setTextColor(0xFFFFFFFF); }
        checkList.removeAllViews();
        for (int k = 0; k < items.size(); k++) {
            final int idx = k;
            final boolean d = Checklist.isDone(fam, ph, k);
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(8), dp(5), dp(8), dp(5));
            row.setBackground(Ui.ripple(ctx, d ? 0xFF22262A : 0xFF2A2D31, 0x44FFFFFF, 8));
            TextView box = new TextView(ctx);
            box.setText(d ? "\u2611" : "\u2610"); box.setTextSize(15); box.setTextColor(d ? Ui.GREEN : 0xFFD8D4C8);
            row.addView(box, new LinearLayout.LayoutParams(dp(24), LinearLayout.LayoutParams.WRAP_CONTENT));
            TextView it = new TextView(ctx);
            it.setText(items.get(k)[pt ? 1 : 0]); it.setTextSize(11); it.setTextColor(d ? Ui.DIM : Ui.TXT);
            row.addView(it, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            TextView rs = new TextView(ctx);
            rs.setText(items.get(k)[2]); rs.setTextSize(9); rs.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); rs.setTextColor(d ? Ui.GREEN : Ui.CYAN);
            row.addView(rs);
            row.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { Checklist.toggle(fam, ph, idx); checkSig = ""; renderCheck(); } });
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            rp.bottomMargin = dp(3);
            checkList.addView(row, rp);
        }
        TextView clr = chip(Api.t(ctx, "Clear this list", "Limpar esta lista"), false, new View.OnClickListener() { @Override public void onClick(View v) { Checklist.clearPhase(fam, ph); checkSig = ""; renderCheck(); } });
        LinearLayout.LayoutParams cl = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(26));
        cl.topMargin = dp(4);
        checkList.addView(clr, cl);
    }
    private String checkSig = "";

    private void buildHome() {
        homePane = new LinearLayout(ctx);
        homePane.setOrientation(LinearLayout.VERTICAL);
        homePane.setGravity(Gravity.CENTER);
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        String[] names = { "ATC", Api.t(ctx, "Flight", "Voo"), Api.t(ctx, "Map", "Mapa"), Api.t(ctx, "Checklist", "Checklist") };
        int[] icons = { 0, 1, 2, 4 }, targets = { 1, 2, 3, 4 };
        for (int i = 0; i < 4; i++) {
            LinearLayout.LayoutParams q = new LinearLayout.LayoutParams(0, dp(96), 1f);
            q.leftMargin = dp(5); q.rightMargin = dp(5);
            row.addView(tile(icons[i], names[i], targets[i]), q);
        }
        homePane.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        homeInfo = new TextView(ctx);
        homeInfo.setTextSize(10); homeInfo.setTextColor(Ui.DIM); homeInfo.setGravity(Gravity.CENTER); homeInfo.setTypeface(Typeface.MONOSPACE);
        LinearLayout.LayoutParams hi = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        hi.topMargin = dp(14);
        homePane.addView(homeInfo, hi);
        homePane.setVisibility(View.GONE);
    }

    /** Pages fill the fixed tablet; in the compact panel they wrap their content. */
    private void fitPages() {
        if (fitBig == big && miniFixedH != 0) return;
        fitBig = big;
        LinearLayout.LayoutParams fill = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f);
        LinearLayout.LayoutParams wrap = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        LinearLayout.LayoutParams psp = big ? new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f) : new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        psp.topMargin = dp(4);
        planScroll.setLayoutParams(psp);
        radioPane.setLayoutParams(big ? new LinearLayout.LayoutParams(fill) : new LinearLayout.LayoutParams(wrap));
        flightPane.setLayoutParams(big ? new LinearLayout.LayoutParams(fill) : new LinearLayout.LayoutParams(wrap));
        if (homePane != null) homePane.setLayoutParams(new LinearLayout.LayoutParams(fill));
        if (checkPane != null) checkPane.setLayoutParams(new LinearLayout.LayoutParams(fill));
        LinearLayout.LayoutParams mm = (LinearLayout.LayoutParams) mini.view().getLayoutParams();
        if (miniFixedH == 0) miniFixedH = mm.height;
        mm.height = big ? 0 : miniFixedH;
        mm.weight = big ? 1f : 0f;
        mini.view().setLayoutParams(mm);
    }

    /** Switch between the compact panel and the large one (radio log, later checklists). */
    private void toggleBig() {
        big = !big;
        loadPos();
        endTyping();
        refresh();
        clamp();
        applyTablet(big && expanded, true);
        root.post(new Runnable() { @Override public void run() { clamp(); if (tabletOn && panel != null) { panel.setPivotX(panel.getWidth() / 2f); panel.setPivotY(panel.getHeight()); } } });
        h.postDelayed(new Runnable() { @Override public void run() { clamp(); } }, 150);
    }

    private int maxMsgHeight() {
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        if (big) return Math.max(dp(80), dm.heightPixels / 4);
        return Math.max(dp(48), Math.min(dp(110), dm.heightPixels - dp(300)));
    }

    private int maxLogHeight() {
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        if (big) return Math.max(dp(110), dm.heightPixels - dp(260));
        return Math.max(dp(48), Math.min(dp(110), dm.heightPixels - dp(330)));
    }

    private TextView cell(LinearLayout row, String label) {
        LinearLayout c = new LinearLayout(ctx);
        c.setOrientation(LinearLayout.VERTICAL);
        TextView l = new TextView(ctx);
        l.setText(label); l.setTextSize(7); l.setTextColor(Ui.DIM); l.setTypeface(Typeface.DEFAULT_BOLD);
        TextView v = new TextView(ctx);
        v.setTextSize(16); v.setTextColor(Ui.TXT); v.setTypeface(Typeface.DEFAULT_BOLD); v.setSingleLine(true);
        c.addView(l); c.addView(v);
        row.addView(c, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        return v;
    }

    private void buildFlightPane() {
        flightPane = new LinearLayout(ctx);
        flightPane.setOrientation(LinearLayout.VERTICAL);
        flightPane.setVisibility(View.GONE);
        LinearLayout card = new LinearLayout(ctx);
        telemCard = card;
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(8), dp(4), dp(8), dp(4));
        card.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        LinearLayout r1 = new LinearLayout(ctx), r2 = new LinearLayout(ctx);
        r1.setOrientation(LinearLayout.HORIZONTAL); r2.setOrientation(LinearLayout.HORIZONTAL);
        tAlt = cell(r1, Api.t(ctx, "ALTITUDE", "ALTITUDE"));
        tHdg = cell(r1, Api.t(ctx, "HDG TRUE", "PROA VERD."));
        tGs = cell(r2, Api.t(ctx, "GROUND SPEED", "VEL. SOLO"));
        tVs = cell(r2, Api.t(ctx, "V/S", "V/S"));
        card.addView(r1);
        LinearLayout.LayoutParams p2 = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p2.topMargin = dp(2);
        card.addView(r2, p2);
        tPos = new TextView(ctx);
        tPos.setTextSize(8); tPos.setTextColor(Ui.DIM); tPos.setTypeface(Typeface.MONOSPACE); tPos.setSingleLine(true);
        tPos.setPadding(0, dp(3), 0, 0);
        card.addView(tPos);

        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        int mh = Math.max(dp(80), Math.min(dp(140), dm.heightPixels - dp(300)));
        mini = new MiniMap(ctx, mh, dp(10));
        LinearLayout.LayoutParams mmp = (LinearLayout.LayoutParams) mini.view().getLayoutParams();
        mmp.topMargin = dp(4);
        flightPane.addView(mini.view(), mmp);

        tPlan = new TextView(ctx);
        tPlan.setTextSize(11); tPlan.setTextColor(Ui.TXT);
        tPlan.setTextIsSelectable(false);
        tPlan.setPadding(dp(8), dp(6), dp(8), dp(6));
        tPlan.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        pp.topMargin = dp(4);
        planScroll = new ScrollView(ctx) {
            @Override protected void onMeasure(int w, int hs) {
                if (big) { super.onMeasure(w, hs); return; }
                DisplayMetrics d2 = new DisplayMetrics();
                wm.getDefaultDisplay().getRealMetrics(d2);
                super.onMeasure(w, MeasureSpec.makeMeasureSpec(Math.max(dp(80), Math.min(dp(220), d2.heightPixels - dp(300))), MeasureSpec.AT_MOST));
            }
        };
        planScroll.setVerticalScrollBarEnabled(false);
        flightCol = new LinearLayout(ctx);
        flightCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams cm = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        flightCol.addView(buildHero(), cm);
        LinearLayout.LayoutParams cm2 = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        cm2.topMargin = dp(4);
        flightCol.addView(card, cm2);
        buildLoadCard();
        wptHead = new TextView(ctx);
        wptHead.setTextSize(11); wptHead.setTypeface(Typeface.DEFAULT_BOLD); wptHead.setTextColor(Ui.TXT);
        wptHead.setPadding(dp(10), 0, dp(10), 0); wptHead.setGravity(Gravity.CENTER_VERTICAL);
        wptHead.setBackground(Ui.ripple(ctx, Ui.FIELD, 0x44FFFFFF, 10));
        wptHead.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { wptOpen = !wptOpen; endTyping(); updateFlight(); } });
        LinearLayout.LayoutParams wh = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(32));
        wh.topMargin = dp(4);
        flightCol.addView(wptHead, wh);
        wptBox = new LinearLayout(ctx);
        wptBox.setOrientation(LinearLayout.VERTICAL);
        wptBox.setVisibility(View.GONE);
        LinearLayout.LayoutParams tm = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tm.topMargin = dp(4);
        wptBox.addView(tPlan, tm);
        buildPlanEdit();
        flightCol.addView(wptBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        planScroll.addView(flightCol, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        flightPane.addView(planScroll, pp);

        tLink = new TextView(ctx);
        tLink.setTextSize(9); tLink.setTextColor(Ui.DIM); tLink.setSingleLine(true);
        tLink.setEllipsize(android.text.TextUtils.TruncateAt.END);
        tLink.setPadding(dp(2), dp(4), dp(2), 0);
        flightPane.addView(tLink);

        LinearLayout seg = new LinearLayout(ctx);
        segRow = seg;
        seg.setOrientation(LinearLayout.HORIZONTAL);
        seg.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 8));
        bPlanTab = small(Api.t(ctx, "Flight", "Voo"), Ui.SECONDARY);
        bMiniTab = small(Api.t(ctx, "Minimap", "Minimapa"), Ui.SECONDARY);
        bPlanTab.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { miniView = false; refresh(); updateFlight(); } });
        bMiniTab.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { miniView = true; refresh(); updateFlight(); } });
        seg.addView(bPlanTab); seg.addView(bMiniTab);
        LinearLayout.LayoutParams mp2 = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(30));
        mp2.topMargin = dp(4);
        flightPane.addView(seg, 0, mp2);
    }

    /** Route progress line: departure dot, arrival dot, plane at the flown fraction. */
    private final class Prog extends View {
        float frac;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path pl = new Path();
        Prog(android.content.Context c) { super(c); }
        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), cy = getHeight() / 2f, m = dp(6);
            float x0 = m, x1 = w - m, xp = x0 + (x1 - x0) * Math.max(0f, Math.min(1f, frac));
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(2));
            p.setColor(0xFF555A60); c.drawLine(xp, cy, x1, cy, p);
            p.setColor(Ui.CYAN); c.drawLine(x0, cy, xp, cy, p);
            p.setStyle(Paint.Style.FILL);
            p.setColor(Ui.CYAN); c.drawCircle(x0, cy, dp(3), p);
            p.setColor(0xFF8A9096); c.drawCircle(x1, cy, dp(3), p);
            p.setColor(0xFFFFFFFF);
            float s = dp(7);
            pl.reset();
            pl.moveTo(xp + s, cy); pl.lineTo(xp - s * 0.7f, cy - s * 0.8f); pl.lineTo(xp - s * 0.3f, cy); pl.lineTo(xp - s * 0.7f, cy + s * 0.8f); pl.close();
            c.drawPath(pl, p);
        }
    }

    private TextView ht(String txt, int sp, int color, boolean bold, int grav) {
        TextView t = new TextView(ctx);
        t.setText(txt); t.setTextSize(sp); t.setTextColor(color); t.setGravity(grav); t.setSingleLine(true);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    /** Clean flight summary: DEP -> ARR with progress, runways, cruise/ETE/ETA/distance. */
    private LinearLayout buildHero() {
        LinearLayout hero = new LinearLayout(ctx);
        hero.setOrientation(LinearLayout.VERTICAL);
        hero.setPadding(dp(10), dp(8), dp(10), dp(8));
        hero.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        LinearLayout r = new LinearLayout(ctx);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        hDep = ht("----", 22, Ui.TXT, true, Gravity.LEFT);
        hArr = ht("----", 22, Ui.TXT, true, Gravity.RIGHT);
        prog = new Prog(ctx);
        r.addView(hDep, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams pg = new LinearLayout.LayoutParams(0, dp(26), 1f);
        pg.leftMargin = dp(8); pg.rightMargin = dp(8);
        r.addView(prog, pg);
        r.addView(hArr, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        hero.addView(r);
        LinearLayout r2 = new LinearLayout(ctx);
        r2.setOrientation(LinearLayout.HORIZONTAL);
        hDepRwy = ht("", 9, Ui.DIM, false, Gravity.LEFT);
        hMid = ht("", 9, Ui.CYAN, true, Gravity.CENTER);
        hArrRwy = ht("", 9, Ui.DIM, false, Gravity.RIGHT);
        r2.addView(hDepRwy, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        r2.addView(hMid, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.4f));
        r2.addView(hArrRwy, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        hero.addView(r2);
        hChips = ht("", 10, Ui.TXT, true, Gravity.CENTER);
        hChips.setPadding(0, dp(6), 0, 0);
        hero.addView(hChips);
        return hero;
    }

    private void updateHero(String dep, String arr, String dr, String ar, String cr) {
        hDep.setText(dep.isEmpty() ? "----" : dep);
        hArr.setText(arr.isEmpty() ? "----" : arr);
        hDepRwy.setText(dr.isEmpty() ? "" : "RWY " + dr);
        hArrRwy.setText(ar.isEmpty() ? "" : "RWY " + ar);
        if (!Phase.air || Phase.arrNm < 0) progMax = 0;
        else if (Phase.arrNm > progMax) progMax = (float) Phase.arrNm;
        prog.frac = progMax > 5 ? (float) (1.0 - Phase.arrNm / progMax) : (Phase.air ? 0f : 0f);
        prog.invalidate();
        StringBuilder m = new StringBuilder();
        if (Phase.air && Phase.etaMin >= 0) {
            int e = Phase.etaMin;
            m.append(e >= 60 ? (e / 60) + "h" + String.format(java.util.Locale.US, "%02d", e % 60) : e + " min");
        } else if (!PilotService.hasPos) m.append("--");
        else m.append(Phase.air ? "--" : Api.t(ctx, "ON GROUND", "NO SOLO"));
        hMid.setText(m.toString());
        StringBuilder c = new StringBuilder();
        if (!cr.isEmpty()) c.append(Api.t(ctx, "CRZ ", "CRZ ")).append(cr);
        if (Phase.air && Phase.etaMin >= 0) {
            java.util.Calendar cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"));
            cal.add(java.util.Calendar.MINUTE, Phase.etaMin);
            if (c.length() > 0) c.append("   \u00B7   ");
            c.append("ETA ").append(String.format(java.util.Locale.US, "%02d:%02dZ", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE)));
        }
        if (Phase.air && Phase.arrNm >= 0) {
            if (c.length() > 0) c.append("   \u00B7   ");
            c.append(Math.round(Phase.arrNm)).append(" nm");
        }
        hChips.setText(c.toString());
        hChips.setVisibility(c.length() == 0 ? View.GONE : View.VISIBLE);
        wptHead.setText(Api.t(ctx, "Waypoints", "Waypoints") + (wptOpen ? "  \u2304" : "  \u203A"));
        wptBox.setVisibility(wptOpen ? View.VISIBLE : View.GONE);
    }

    private void updateFlight() {
        if (tAlt == null) return;
        boolean pt = "pt".equals(Api.uiLang(ctx));
        if (PilotService.hasPos) {
            tAlt.setText(Math.round(PilotService.lastAlt) + " ft");
            tHdg.setText(String.format(java.util.Locale.US, "%03d\u00B0", Math.round(PilotService.lastHdg) % 360));
            tGs.setText(Math.round(PilotService.lastGs) + " kt");
            tVs.setText(Math.round(PilotService.lastVs) + " fpm");
            tPos.setText(String.format(java.util.Locale.US, "%+.4f  %+.4f", PilotService.lastLat, PilotService.lastLon));
        } else {
            tAlt.setText("-"); tHdg.setText("-"); tGs.setText("-"); tVs.setText("-"); tPos.setText(Api.t(ctx, "Waiting for the sim...", "Aguardando o simulador..."));
        }
        String dep = Api.field(ctx, "dep").trim().toUpperCase(), arr = Api.field(ctx, "arr").trim().toUpperCase();
        String dr = Api.field(ctx, "deprwy").trim().toUpperCase(), ar = Api.field(ctx, "arrrwy").trim().toUpperCase();
        String cr = Api.field(ctx, "cruise").trim(), rt = Api.field(ctx, "route").trim();
        updateHero(dep, arr, dr, ar, cr);
        tPlan.setText(rt.isEmpty() ? Api.t(ctx, "No route text yet. Import from SimBrief or type it below.", "Sem rota ainda. Importe do SimBrief ou digite abaixo.") : rt);
        if (!typing) syncPlanFields();
        updateLoadCard();
        tLink.setText("Sim: " + PilotService.simState + "  \u00B7  " + Api.t(ctx, "Server: ", "Servidor: ") + PilotService.serverState);
    }

    private String contextLine() {
        boolean pt = "pt".equals(Api.uiLang(ctx));
        if (!PilotService.hasPos) return "";
        if (Phase.air) {
            StringBuilder b = new StringBuilder(Api.t(ctx, "Airborne", "Em voo"));
            if (Phase.arrNm >= 0) b.append("  \u00B7  ").append(Math.round(Phase.arrNm)).append(" nm");
            if (Phase.etaMin >= 0) b.append("  \u00B7  ETA ").append(Phase.etaMin).append(" min");
            return b.toString();
        }
        if (!Phase.onRwy.isEmpty()) return Api.t(ctx, "On runway ", "Na pista ") + Phase.onRwy;
        if (!Phase.nearRwy.isEmpty() && Phase.nearM >= 0)
            return Api.t(ctx, "Near runway ", "Perto da pista ") + Phase.nearRwy + "  \u00B7  " + Phase.nearM + " m";
        return Api.t(ctx, "On the ground", "No solo");
    }

    private void renderLog() {
        int v = RadioLog.version();
        if (v == logVer) return;
        logVer = v;
        logList.removeAllViews();
        java.util.List<RadioLog.Entry> es = RadioLog.snapshot();
        for (RadioLog.Entry e : es) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            View bar = new View(ctx);
            bar.setBackgroundColor(e.pilot ? 0xFFFFB020 : Ui.CYAN);
            row.addView(bar, new LinearLayout.LayoutParams(dp(2), LinearLayout.LayoutParams.MATCH_PARENT));
            LinearLayout col = new LinearLayout(ctx);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setPadding(dp(5), 0, 0, 0);
            TextView hd = new TextView(ctx);
            hd.setText((e.pilot ? Api.t(ctx, "PILOT", "PILOTO") : e.who.toUpperCase()) + "  " + e.time);
            hd.setTextSize(8); hd.setTypeface(Typeface.DEFAULT_BOLD);
            hd.setTextColor(e.pilot ? 0xFFFFB020 : Ui.CYAN);
            TextView tx = new TextView(ctx);
            tx.setText(e.text); tx.setTextSize(11); tx.setTextColor(Ui.TXT);
            col.addView(hd); col.addView(tx);
            row.addView(col, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            rl.topMargin = dp(3);
            logList.addView(row, rl);
        }
        logEmpty = es.isEmpty();
        logScroll.post(new Runnable() { @Override public void run() { logScroll.fullScroll(View.FOCUS_DOWN); } });
    }

    private void tabStyle(Button b, boolean on) {
        b.setBackground(on ? Ui.shape(ctx, 0xFF1E7480, 0xFF1E7480, 6) : null);
        b.setTextColor(on ? Ui.TXT : Ui.DIM);
    }

    private void setExpanded(boolean e) {
        if (root == null) return;
        if (!e) endTyping();
        expanded = e;
        if (!e && mini != null) mini.stop();
        h.removeCallbacks(tick);
        if (e) h.postDelayed(tick, 1000);
        bubble.setVisibility(e ? View.GONE : View.VISIBLE);
        panel.setVisibility(e ? View.VISIBLE : View.GONE);
        loadPos();
        if (e) { DisplayMetrics dm0 = new DisplayMetrics(); wm.getDefaultDisplay().getRealMetrics(dm0); lp.width = panelW(dm0); panel.getLayoutParams().width = lp.width; if (big) panel.getLayoutParams().height = tabletH(dm0); }
        else { lp.width = dp(34); }
        lp.height = e ? (big ? tabletH(dm0b()) : WindowManager.LayoutParams.WRAP_CONTENT) : dp(34);
        reattachNext = true;
        clamp();
        root.post(new Runnable() { @Override public void run() { clamp(); } });
        applyTablet(big && e, true);
        h.postDelayed(new Runnable() { @Override public void run() { clamp(); if (tabletOn && panel != null) { panel.setPivotX(panel.getWidth() / 2f); panel.setPivotY(panel.getHeight()); } } }, 150);   // after the panel has been measured
    }

    // ---------- content ----------
    private void setStatus(String s, long clearAfterMs) {
        statusMsg = s == null ? "" : s;
        h.removeCallbacks(clearStatus);
        if (!statusMsg.isEmpty() && clearAfterMs > 0) h.postDelayed(clearStatus, clearAfterMs);
        refresh();
    }

    private void refresh() {
        if (root == null) return;
        PipReply.Item it = PipReply.current();
        if (it != null) {
            msgText.setText(it.text);
            msgText.setVisibility(View.VISIBLE);
            msgScroll.setVisibility(View.VISIBLE);
            if (!it.id.equals(shownId)) msgScroll.scrollTo(0, 0);
            msgRow.setVisibility(View.VISIBLE);
            h.removeCallbacks(autoCollapse);
            if (!it.id.equals(shownId)) {
                shownId = it.id;
                if (!expanded) { autoExpanded = true; setExpanded(true); }   // a new message must not be missed
            }
        } else {
            msgText.setVisibility(View.GONE);
            msgScroll.setVisibility(View.GONE);
            msgRow.setVisibility(View.GONE);
            if (expanded && autoExpanded && alertText.isEmpty()) { h.removeCallbacks(autoCollapse); h.postDelayed(autoCollapse, 6000); }
        }
        msgCard.setVisibility(it != null ? View.VISIBLE : View.GONE);
        if (it != null) msgHead.setText(instruction(it.text) ? Api.t(ctx, "READBACK REQUIRED", "COLACIONE") : Api.t(ctx, "INFORMATION", "INFORMAÇÃO"));
        if (big) {
            radioPane.setVisibility(page == 1 ? View.VISIBLE : View.GONE);
            flightPane.setVisibility(page == 2 || page == 3 ? View.VISIBLE : View.GONE);
            if (homePane != null) homePane.setVisibility(page == 0 ? View.VISIBLE : View.GONE);
            if (checkPane != null) { checkPane.setVisibility(page == 4 ? View.VISIBLE : View.GONE); if (page == 4) renderCheck(); }
        } else {
            radioPane.setVisibility(flightTab ? View.GONE : View.VISIBLE);
            flightPane.setVisibility(flightTab ? View.VISIBLE : View.GONE);
        }
        tabStyle(tabRadio, !flightTab); tabStyle(tabFlight, flightTab);
        arrangeRadio();
        fitPages();
        bHome.setVisibility(View.GONE);
        keyRow.setVisibility(big ? View.VISIBLE : View.GONE);
        clockView.setVisibility(big ? View.VISIBLE : View.GONE);
        if (big) { styleKeys(); updateClock(); if (expanded) retint(panel, true); }
        bHide.setVisibility(big ? View.GONE : View.VISIBLE);
        bBig.setVisibility(View.GONE);
        bMin.setVisibility(big ? View.GONE : View.VISIBLE);
        String[] pn = { "ATC", "ATC", Api.t(ctx, "Flight", "Voo"), Api.t(ctx, "Map", "Mapa"), "Checklist" };
        pageTitle.setText(big ? pn[Math.max(0, Math.min(4, page))] : "ATC");
        if (homeInfo != null) homeInfo.setText(Api.callsign(ctx).trim().toUpperCase() + "  \u00B7  " + phaseLabel() + (PilotService.contact == null || PilotService.contact.isEmpty() ? "" : "  \u00B7  " + PilotService.contact));
        bBig.setText(big ? "\u2921" : "\u2922");
        bHide.setText(hideTabs ? "\u2304" : "\u2303");
        tabsRow.setVisibility(hideTabs || big ? View.GONE : View.VISIBLE);
        segRow.setVisibility(hideTabs || big ? View.GONE : View.VISIBLE);
        boolean showMini = big ? page == 3 : (flightTab && miniView);
        telemCard.setVisibility(miniView ? View.GONE : View.VISIBLE);
        mini.view().setVisibility(miniView ? View.VISIBLE : View.GONE);
        mini.setControls(!hideTabs);
        planScroll.setVisibility(miniView ? View.GONE : View.VISIBLE);
        tLink.setVisibility(miniView ? View.GONE : View.VISIBLE);
        tabStyle(bPlanTab, !miniView); tabStyle(bMiniTab, miniView);
        if (expanded && showMini) mini.start(); else mini.stop();
        if (!flightTab || big) { renderLog(); ctxView.setText(contextLine()); }
        if (big && expanded) updateFlight();
        logCard.setVisibility(logEmpty && !big ? View.GONE : View.VISIBLE);
        String ph = phaseLabel();
        logChip.setText(ph);
        menuTitle.setText(Api.t(ctx, "RADIO MENU \u00B7 ", "MENU DE RÁDIO \u00B7 ") + ph);
        ctxView.setVisibility(ctxView.getText().length() == 0 ? View.GONE : View.VISIBLE);
        String evl = PilotService.evLine;
        evView.setText(evl.isEmpty() ? "" : "★ " + evl);
        evView.setVisibility(evl.isEmpty() || (flightTab && !big) ? View.GONE : View.VISIBLE);
        alertView.setText(alertText);
        alertView.setVisibility(alertText.isEmpty() ? View.GONE : View.VISIBLE);
        reqGrid.setVisibility((procOpen || big) && !atisOpen ? View.VISIBLE : View.GONE);
        bProc.setVisibility(big ? View.GONE : View.VISIBLE);
        freqBox.setVisibility(View.VISIBLE);
        menuCard.setVisibility(View.VISIBLE);
        bProc.setText(procOpen ? Api.t(ctx, "Procedures \u2304", "Procedimentos \u2304") : Api.t(ctx, "Procedures \u203A", "Procedimentos \u203A"));
        bubbleBg.setStroke(dp(it != null ? 2 : 1), it != null ? 0xFFFFB020 : 0x99FFFFFF);
        atisBox.setVisibility(atisOpen ? View.VISIBLE : View.GONE);
        String aIcao = atisIcao();
        rowText(bAtis, atisOpen ? Api.t(ctx, "Back", "Voltar") : (atisShownLetter.isEmpty() ? "ATIS" : "ATIS " + atisShownLetter), "");
        String arrU = Api.field(ctx, "arr").trim().toUpperCase(), depU = Api.field(ctx, "dep").trim().toUpperCase();
        rowText(bClr, Api.t(ctx, "Request clearance", "Pedir autorização"), call("clearance"));
        rowText(bPush, Api.t(ctx, "Request pushback", "Pedir pushback"), call("pushback"));
        rowText(bTaxi, Api.t(ctx, "Request taxi", "Pedir táxi"), call("taxi"));
        rowText(bRwy, Phase.air ? Api.t(ctx, "Request landing", "Pedir pouso") : Api.t(ctx, "Ready for departure", "Pronto para decolagem"), call(Phase.air ? "land" : "takeoff"));
        rowText(bRepeat, Api.t(ctx, "Repeat last instruction", "Repetir última instrução"), RadioLog.lastAtc());
        show(bClr, Phase.clearance); show(bPush, Phase.pushback); show(bTaxi, Phase.taxi);
        show(bRwy, Phase.air ? Phase.land : Phase.takeoff);
        show(bRepeat, !RadioLog.lastAtc().isEmpty());
        noProc.setVisibility(!Phase.clearance && !Phase.pushback && !Phase.taxi && !(Phase.air ? Phase.land : Phase.takeoff) && !Phase.air ? View.VISIBLE : View.GONE);
        altIn.setVisibility(Phase.air ? View.VISIBLE : View.GONE); bClimb.setVisibility(Phase.air ? View.VISIBLE : View.GONE); bDescent.setVisibility(Phase.air ? View.VISIBLE : View.GONE);
        dim(bClimb, Phase.air); dim(bDescent, Phase.air);
        if (it != null) bWilco.setText(instruction(it.text) ? Api.t(ctx, "Read back", "Colacionar") : Api.t(ctx, "Roger", "Ciente"));
        bWilco.setEnabled(!replyBusy); bUnable.setEnabled(!replyBusy);
        bEmerg.setEnabled(!reqBusy);
        bEmerg.setText(PilotService.emergency ? Api.t(ctx, "Cancel", "Cancelar")
                : emergArmed ? Api.t(ctx, "Confirm?", "Confirmar?") : "Mayday");
        updateFreqUi();
        String st = statusMsg;
        if (st.isEmpty() && !PilotService.contact.isEmpty()) st = Api.t(ctx, "Controller: ", "Controlador: ") + PilotService.contact;
        statusView.setText(st);
        
        if (expanded) root.post(new Runnable() { @Override public void run() { clamp(); } });
    }

    /** Fits the phase: normal and tappable (unless a request is in flight); otherwise dimmed and inactive. */
    private void show(Button b, boolean fits) {
        b.setVisibility(fits ? View.VISIBLE : View.GONE);
        b.setEnabled(!reqBusy);
    }

    private void dim(Button b, boolean fits) {
        b.setEnabled(fits && !reqBusy);
        b.setAlpha(fits ? 1f : 0.35f);
    }

    private void reply(final String r) {
        final PipReply.Item it = PipReply.current();
        if (it == null || replyBusy) return;
        replyBusy = true;
        refresh();
        new Thread(new Runnable() {
            @Override public void run() {
                final boolean ok = ReplyReceiver.sendReply(ctx, it.id, r, it.nid);
                h.post(new Runnable() {
                    @Override public void run() {
                        replyBusy = false;
                        if (ok) {
                            boolean pt = "pt".equals(Api.uiLang(ctx));
                            String cs = Api.callsign(ctx).trim().toUpperCase();
                            RadioLog.add(true, "PILOT", r.equals("unable") ? (pt ? "Impossível" : "Unable") + (cs.isEmpty() ? "." : ", " + cs + ".")
                                    : RadioLog.readback(pt, instruction(it.text), it.text, cs));
                        }
                        setStatus(ok ? "" : Api.t(ctx, "Not sent, try again", "Não enviado, tente de novo"), 5000);
                    }
                });
            }
        }).start();
    }

    // ---------- ATIS ----------
    private String atisIcao() {
        return (atisArr ? Api.field(ctx, "arr") : Api.field(ctx, "dep")).trim().toUpperCase();
    }

    private void toggleAtis() {
        atisOpen = !atisOpen;
        if (atisOpen) {
            procOpen = false;
            if (!atisPicked) {   // default: arrival airport once airborne, otherwise departure
                String dep = Api.field(ctx, "dep").trim(), arr = Api.field(ctx, "arr").trim();
                atisArr = (!arr.isEmpty() && "air".equals(Phase.phaseName)) || dep.isEmpty();
            }
            loadAtis();
            h.removeCallbacks(atisTick); h.postDelayed(atisTick, 60000);
        } else {
            h.removeCallbacks(atisTick);
        }
        refresh();
    }

    private final Runnable atisTick = new Runnable() {
        @Override public void run() {
            if (!atisOpen || root == null) return;
            loadAtis();
            h.postDelayed(this, 60000);
        }
    };

    private void loadAtis() {
        if (atisBusy) return;
        final String icao = atisIcao();
        String other = (atisArr ? Api.field(ctx, "dep") : Api.field(ctx, "arr")).trim().toUpperCase();
        bAtisSwap.setText((atisArr ? "ARR " : "DEP ") + (icao.isEmpty() ? "-" : icao) + "  >");
        bAtisSwap.setVisibility(other.isEmpty() ? View.GONE : View.VISIBLE);
        atisBusy = true;
        if (!icao.equals(atisShownIcao)) atisText.setText(Api.t(ctx, "Loading...", "Carregando..."));
        new Thread(new Runnable() {
            @Override public void run() {
                final Atis.Result r = Atis.fetch(ctx, icao);
                h.post(new Runnable() {
                    @Override public void run() {
                        atisBusy = false;
                        if (root == null) return;
                        String t = r.text;
                        if (!r.letter.isEmpty() && icao.equals(atisShownIcao) && !atisShownLetter.isEmpty() && !r.letter.equals(atisShownLetter))
                            t = Api.t(ctx, "NEW INFORMATION ", "NOVA INFORMAÇÃO ") + r.letter + "\n" + t;
                        atisShownIcao = icao;
                        atisShownLetter = r.letter;
                        atisText.setText(t);
                        refresh();
                        if (atisOpen && !icao.equals(atisIcao())) loadAtis();   // swapped while this one was loading
                    }
                });
            }
        }, "atis").start();
    }

    // ---------- typing ----------
    /** Gives the overlay window keyboard focus (and parks it at the top so the keyboard does not cover it). */
    private void beginTyping() { beginTyping(chatIn); }

    private void beginTyping(EditText field) {
        if (root == null || typing) return;
        typing = true;
        typingField = field;
        autoExpanded = false;
        savedY = lp.y;
        lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
        lp.y = 0;
        try { wm.updateViewLayout(root, lp); } catch (Exception ignored) { }
        h.post(new Runnable() {
            @Override public void run() {
                if (!typing || typingField == null) return;
                typingField.requestFocus();
                InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(typingField, InputMethodManager.SHOW_IMPLICIT);
            }
        });
    }

    /** Hides the keyboard, makes the window non-focusable again so the sim gets its input back, restores the position. */
    private void endTyping() {
        if (!typing) return;
        typing = false;
        EditText f = typingField != null ? typingField : chatIn;
        typingField = null;
        if (f == freqIn) commitFreqText();
        if (f != null && f.getTag() instanceof String && ((String) f.getTag()).startsWith("pf:")) commitPlanFields();
        try {
            InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null && f != null) imm.hideSoftInputFromWindow(f.getWindowToken(), 0);
            if (f != null) f.clearFocus();
        } catch (Exception ignored) { }
        if (root == null) return;
        lp.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        lp.y = savedY;
        clamp();
    }

    private final Runnable micAuto = new Runnable() { @Override public void run() { micUp(); } };

    private void micDown() {
        if (micRec) return;
        if (PilotService.freq.isEmpty()) { setStatus(Api.t(ctx, "Tune a frequency to talk", "Sintonize uma frequência para falar"), 4000); return; }
        // live over the socket when it is up; otherwise the old record-then-send clip
        micLive = false;   // pilot -> ATC goes as a clip (autoplays + history on /atc); ATC -> pilot stays live
        String err = micLive ? LiveVoice.startTx(ctx) : Mic.start(ctx);
        if (err != null) { setStatus(err, 5000); return; }
        micRec = true;
        micBtn.setBackground(Ui.ripple(ctx, Ui.RED, Ui.RED, 10));
        setStatus(micLive ? Api.t(ctx, "LIVE... release to stop", "AO VIVO... solte para parar") : Api.t(ctx, "Recording... release to send", "Gravando... solte para enviar"), 0);
        h.postDelayed(micAuto, micLive ? LiveVoice.MAX_MS : Mic.MAX_MS);
    }

    private void micUp() {
        if (!micRec) return;
        micRec = false;
        h.removeCallbacks(micAuto);
        micBtn.setBackground(Ui.ripple(ctx, Ui.CYAN, Ui.CYAN, 10));
        if (micLive) {
            final long lms = LiveVoice.stopTx();
            setStatus(lms < 300 ? Api.t(ctx, "Too short", "Muito curto") : Api.t(ctx, "Sent live", "Enviado ao vivo"), 3000);
            return;
        }
        final long ms = Mic.elapsed();
        final byte[] data = Mic.stop();
        if (data == null || ms < 500) { setStatus(Api.t(ctx, "Too short", "Muito curto"), 3000); return; }
        setStatus(Api.t(ctx, "Sending...", "Enviando..."), 0);
        PilotService.voiceSend(ctx, data, Math.min(ms, Mic.MAX_MS), new PilotService.ReqCb() {
            @Override public void done(final String feedback) {
                h.post(new Runnable() { @Override public void run() { setStatus(feedback, 6000); } });
            }
        });
    }

    private void sendChat() {
        if (chatBusy || chatIn == null) return;
        final String text = chatIn.getText().toString().trim();
        if (text.isEmpty()) return;
        chatBusy = true;
        sendBtn.setEnabled(false); sendBtn.invalidate();
        chatIn.setText("");
        endTyping();
        setStatus(Api.t(ctx, "Sending...", "Enviando..."), 0);
        PilotService.chat(ctx, text, new PilotService.ReqCb() {
            @Override public void done(final String feedback) {
                h.post(new Runnable() {
                    @Override public void run() {
                        chatBusy = false;
                        if (feedback != null && (feedback.startsWith("Sent") || feedback.startsWith("Enviado"))) RadioLog.add(true, "PILOT", text);
                        if (sendBtn != null) { sendBtn.setEnabled(true); sendBtn.invalidate(); }
                        setStatus(feedback, 6000);
                    }
                });
            }
        });
    }

    // ---------- radio frequency (VHF airband 118.000-136.975, 25 kHz channels) ----------
    private static int parseKhz(String s) {
        if (s == null) return -1;
        String t = s.trim().replace(',', '.');
        if (t.matches("\\d{4,6}")) t = t.substring(0, 3) + "." + t.substring(3);
        if (!t.matches("\\d{3}\\.\\d{1,3}")) return -1;
        int dot = t.indexOf('.');
        String dec = (t.substring(dot + 1) + "00").substring(0, 3);
        int k = Integer.parseInt(t.substring(0, dot)) * 1000 + Integer.parseInt(dec);
        return k >= 118000 && k <= 136975 ? k : -1;
    }

    private static String fmtKhz(int k) { return String.format(java.util.Locale.US, "%d.%03d", k / 1000, k % 1000); }

    private void setFreq(String f) {
        PilotService.freq = f == null ? "" : f;
        try { Api.prefs(ctx).edit().putString("freq", PilotService.freq).apply(); } catch (Exception ignored) { }
        updateFreqUi();
    }

    /** Tap = next 25 kHz channel; hold = 1 MHz jumps. */
    private void stepFreq(int dir, boolean big) {
        int k = parseKhz(PilotService.freq);
        if (k < 0) k = 118000;
        else if (big) k += dir * 1000;
        else if (dir > 0) k = (k / 25 + 1) * 25;
        else k = (k % 25 == 0) ? k - 25 : (k / 25) * 25;
        k = Math.max(118000, Math.min(136975, k));
        setFreq(fmtKhz(k));
    }

    private void commitFreqText() {
        if (freqIn == null) return;
        String t = freqIn.getText().toString().trim();
        if (t.isEmpty()) { setFreq(""); return; }
        int k = parseKhz(t);
        if (k < 0) { setStatus(Api.t(ctx, "Frequency must be 118.000-136.975", "Frequência deve ser 118.000-136.975"), 4000); updateFreqUi(); return; }
        setFreq(fmtKhz(k));
    }

    private int fqDir;
    private boolean fqHeldBig;
    private final Runnable fqHold = new Runnable() {
        @Override public void run() {
            fqHeldBig = true;
            stepFreq(fqDir, true);
            h.postDelayed(this, 220);
        }
    };

    private View.OnTouchListener stepTouch(final int dir) {
        return new View.OnTouchListener() {
            @Override public boolean onTouch(View v, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        fqDir = dir; fqHeldBig = false;
                        v.setPressed(true);
                        h.removeCallbacks(fqHold);
                        h.postDelayed(fqHold, 450);
                        return true;
                    case MotionEvent.ACTION_UP:
                        v.setPressed(false);
                        h.removeCallbacks(fqHold);
                        if (!fqHeldBig) stepFreq(dir, false);
                        fqHeldBig = false;
                        return true;
                    case MotionEvent.ACTION_CANCEL:
                        v.setPressed(false);
                        h.removeCallbacks(fqHold);
                        fqHeldBig = false;
                        return true;
                }
                return true;
            }
        };
    }

    private void buildFreqRows() {
        LinearLayout row = new LinearLayout(ctx);
        freqRow = row;
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        bFqAll = small(Api.t(ctx, "ALL", "TODOS"), Ui.SECONDARY);
        bFqAll.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { setFreq(""); } });
        bFqDn = small("\u2039", Ui.SECONDARY);
        bFqDn.setOnTouchListener(stepTouch(-1));
        bFqUp = small("\u203A", Ui.SECONDARY);
        bFqUp.setOnTouchListener(stepTouch(1));
        freqIn = new EditText(ctx);
        freqIn.setHint(Api.t(ctx, "FREQ (all)", "FREQ (todas)"));
        freqIn.setHintTextColor(Ui.DIM);
        freqIn.setTextColor(Ui.TXT);
        freqIn.setTextSize(12);
        freqIn.setGravity(Gravity.CENTER);
        freqIn.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        freqIn.setSingleLine(true);
        freqIn.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        freqIn.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        freqIn.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(7) });
        freqIn.setPadding(dp(4), 0, dp(4), 0);
        freqIn.setBackground(Ui.shape(ctx, Ui.FIELD, Ui.STROKE, 10));
        freqIn.setOnTouchListener(new View.OnTouchListener() {
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN && !typing) beginTyping(freqIn);
                return false;
            }
        });
        freqIn.setOnEditorActionListener(new android.widget.TextView.OnEditorActionListener() {
            @Override public boolean onEditorAction(TextView v, int actionId, KeyEvent ev) {
                if (actionId == EditorInfo.IME_ACTION_DONE) { endTyping(); return true; }
                return false;
            }
        });
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(dp(30), dp(30));
        bp.rightMargin = dp(2);
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(dp(40), dp(30));
        ap.rightMargin = dp(2);
        row.addView(bFqAll, ap);
        row.addView(bFqDn, bp);
        LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(0, dp(30), 1f);
        fp.rightMargin = dp(2);
        row.addView(freqIn, fp);
        row.addView(bFqUp, new LinearLayout.LayoutParams(dp(30), dp(30)));
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rp.topMargin = dp(3);
        panel.addView(row, rp);

        quickRow = new LinearLayout(ctx);
        quickRow.setOrientation(LinearLayout.HORIZONTAL);
        quickRow.setVisibility(View.GONE);
        LinearLayout.LayoutParams qp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        qp.topMargin = dp(3);
        panel.addView(quickRow, qp);
        PilotService.freq = Api.prefs(ctx).getString("freq", "");
    }

    /** Quick buttons: frequencies typed by staffed positions first, then OurAirports data for the airport we are at / heading to. */
    private java.util.List<String[]> quickList() {
        java.util.LinkedHashMap<String, String> m = new java.util.LinkedHashMap<String, String>();
        String[] order = { "DEL", "GND", "TWR", "APP", "CTR" };
        String ours = "air".equals(Phase.phaseName) && !PilotService.fqArr.isEmpty() ? PilotService.fqArr : PilotService.fqDep;
        for (String src : new String[] { PilotService.stations, ours }) {
            for (String kv : src.split(";")) {
                String[] p = kv.split("=");
                if (p.length != 2) continue;
                String role = p[0].trim().toUpperCase();
                int k = parseKhz(p[1]);
                if (k < 0 || m.containsKey(role)) continue;
                m.put(role, fmtKhz(k));
            }
        }
        java.util.List<String[]> out = new java.util.ArrayList<String[]>();
        for (String r : order) if (m.containsKey(r)) out.add(new String[] { r, m.get(r) });
        for (String r : m.keySet()) { boolean known = false; for (String o2 : order) if (o2.equals(r)) known = true; if (!known && out.size() < 5) out.add(new String[] { r, m.get(r) }); }
        return out;
    }

    private void updateFreqUi() {
        if (freqIn == null) return;
        if (!typing || typingField != freqIn) {
            String f = PilotService.freq;
            if (!freqIn.getText().toString().equals(f)) freqIn.setText(f);
        }
        java.util.List<String[]> q = quickList();
        StringBuilder sb = new StringBuilder();
        for (String[] e : q) sb.append(e[0]).append('=').append(e[1]).append(';');
        String sig = sb.toString();
        if (!sig.equals(quickSig)) {
            quickSig = sig;
            quickRow.removeAllViews();
            for (final String[] e : q) {
                Button b = small(e[0] + "\n" + e[1], Ui.SECONDARY);
                b.setTextSize(9);
                b.setSingleLine(false);
                b.setMaxLines(2);
                b.setLineSpacing(0, 0.9f);
                b.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { setFreq(e[1]); } });
                quickRow.addView(b, weight());
            }
        }
        quickRow.setVisibility(q.isEmpty() ? View.GONE : View.VISIBLE);
        for (int i = 0; i < quickRow.getChildCount(); i++) {
            quickRow.getChildAt(i).setAlpha(((Button) quickRow.getChildAt(i)).getText().toString().endsWith(PilotService.freq) && !PilotService.freq.isEmpty() ? 1f : 0.75f);
        }
    }

    /** Instruction (needs a readback) versus plain information (just "Roger"). */
    private static boolean instruction(String t) {
        String l = t == null ? "" : t.toLowerCase(java.util.Locale.ROOT);
        if (l.matches(".*\\d.*")) return true;
        String[] k = {"cleared", "taxi", "hold", "line up", "climb", "descend", "suba", "desça", "squawk", "contact", "proceed",
                "turn", "vire", "autoriz", "mantenha", "reduce", "increase", "pushback", "approved", "aprovad", "go around", "cross"};
        for (String w : k) if (l.contains(w)) return true;
        return false;
    }

    private void requestAlt(String type) {
        if (reqBusy) return;
        String a = altIn.getText().toString().trim();
        if (a.isEmpty()) { setStatus(Api.t(ctx, "Type an altitude (100 = FL100, 5000 = ft)", "Digite uma altitude (100 = FL100, 5000 = ft)"), 4000); return; }
        request(type, a);
    }

    private void request(String type) { request(type, null); }

    private void request(String type, String altitude) {
        if (reqBusy) return;
        reqBusy = true;
        procOpen = false;
        autoExpanded = false;
        setStatus(Api.t(ctx, "Sending...", "Enviando..."), 0);
        PilotService.request(ctx, type, altitude, new PilotService.ReqCb() {
            @Override public void done(final String feedback) {
                h.post(new Runnable() {
                    @Override public void run() {
                        if (feedback != null && (feedback.startsWith("Request sent") || feedback.startsWith("Pedido enviado")))
                            RadioLog.add(true, "PILOT", RadioLog.callFor("pt".equals(Api.uiLang(ctx)), type, altitude,
                                    Api.callsign(ctx).trim().toUpperCase(), Phase.air, PilotService.contact));
                        setStatus(feedback, 5000);
                        h.postDelayed(unlockReq, 2500);   // the server allows one request every 2 s
                    }
                });
            }
        });
    }
}
