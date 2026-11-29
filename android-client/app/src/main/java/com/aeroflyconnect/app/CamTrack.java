package com.aeroflyconnect.app;

import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import java.nio.ByteBuffer;

/**
 * Experimental view tracking: captures the screen at a tiny size (160 px wide), measures how the cockpit
 * panel (lower part of the picture, fixed to the aircraft) moves between frames and accumulates it as the
 * camera yaw / pitch offset relative to "looking straight ahead". The taxi guide uses it so the painted
 * route follows view rotations. The Recenter button zeroes the offsets. Our own overlays are masked out.
 */
final class CamTrack {
    static volatile boolean running;
    static volatile double yaw;        // rad, camera turned right of the aircraft heading = positive
    static volatile double shiftY;     // px (screen), horizon moved down = positive
    static volatile int blocks;        // blocks used in the last good estimate
    static volatile double fps;
    static volatile long okAt;         // last good estimate
    static int pendingCode;
    static Intent pendingData;

    private static MediaProjection mp;
    private static VirtualDisplay vd;
    private static ImageReader ir;
    private static HandlerThread ht;
    private static final int CW = 160;

    static boolean wanted(Context c) { return Api.guideOn(c) && Api.guideTrackOn(c) && Settings.canDrawOverlays(c); }

    static Intent consentIntent(Context c) {
        MediaProjectionManager m = (MediaProjectionManager) c.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        return m.createScreenCaptureIntent();
    }

    static void reset() { yaw = 0; shiftY = 0; }

    static synchronized void start(final Context ctx) {
        if (running || pendingData == null) return;
        final Context app = ctx.getApplicationContext();
        try {
            MediaProjectionManager m = (MediaProjectionManager) app.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            mp = m.getMediaProjection(pendingCode, pendingData);
            pendingData = null;   // the consent can be used once
            if (mp == null) return;
            ht = new HandlerThread("afc-cam");
            ht.start();
            Handler h = new Handler(ht.getLooper());
            mp.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { stop(); }
            }, h);
            final DisplayMetrics dm = new DisplayMetrics();
            ((WindowManager) app.getSystemService(Context.WINDOW_SERVICE)).getDefaultDisplay().getRealMetrics(dm);
            final int sw = Math.max(dm.widthPixels, dm.heightPixels), sh = Math.min(dm.widthPixels, dm.heightPixels);
            final int ch = Math.max(24, Math.round(sh * (float) CW / sw));
            ir = ImageReader.newInstance(CW, ch, PixelFormat.RGBA_8888, 2);
            reset();
            final Grabber g = new Grabber(app, dm.widthPixels, dm.heightPixels, ch);
            ir.setOnImageAvailableListener(g, h);
            vd = mp.createVirtualDisplay("afc-cam", CW, ch, dm.densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, ir.getSurface(), null, h);
            running = true;
        } catch (Throwable t) {
            stop();
        }
    }

    static synchronized void stop() {
        running = false;
        pendingData = null;
        try { if (vd != null) vd.release(); } catch (Throwable ignored) { }
        try { if (ir != null) ir.close(); } catch (Throwable ignored) { }
        try { if (mp != null) mp.stop(); } catch (Throwable ignored) { }
        try { if (ht != null) ht.quitSafely(); } catch (Throwable ignored) { }
        vd = null; ir = null; mp = null; ht = null;
        yaw = 0; shiftY = 0; blocks = 0; fps = 0;
    }

    private static final class Grabber implements ImageReader.OnImageAvailableListener {
        final Context ctx;
        final int sw, sh, ch;   // screen size (px) and capture height
        final CamMotion mot = new CamMotion();
        byte[] prev, cur;
        boolean[] badPrev, badCur;
        long lastT;

        Grabber(Context c, int w, int h, int chh) { ctx = c; sw = w; sh = h; ch = chh; }

        @Override public void onImageAvailable(ImageReader r) {
            Image img = null;
            try {
                img = r.acquireLatestImage();
                if (img == null) return;
                long now = System.currentTimeMillis();
                if (now - lastT < 60) return;
                double dt = lastT == 0 ? 0 : (now - lastT) / 1000.0;
                lastT = now;
                if (dt > 0) fps = fps * 0.8 + (1.0 / dt) * 0.2;
                Image.Plane pl = img.getPlanes()[0];
                ByteBuffer b = pl.getBuffer();
                int rs = pl.getRowStride(), ps = pl.getPixelStride();
                int w = CW, h = ch;
                if (cur == null) { cur = new byte[w * h]; badCur = new boolean[w * h]; prev = new byte[w * h]; badPrev = new boolean[w * h]; }
                // our own ATC window, scaled to capture pixels
                int[] ob = Overlay.bounds();
                double sc = w / (double) Math.max(sw, sh);
                int ox0 = -1, oy0 = -1, ox1 = -1, oy1 = -1;
                if (ob != null) {
                    ox0 = (int) Math.floor(ob[0] * sc) - 2; oy0 = (int) Math.floor(ob[1] * sc) - 2;
                    ox1 = (int) Math.ceil((ob[0] + ob[2]) * sc) + 2; oy1 = (int) Math.ceil((ob[1] + ob[3]) * sc) + 2;
                }
                for (int y = 0; y < h; y++) {
                    for (int x = 0; x < w; x++) {
                        int o = y * rs + x * ps;
                        int rr = b.get(o) & 0xFF, gg = b.get(o + 1) & 0xFF, bb = b.get(o + 2) & 0xFF;
                        cur[y * w + x] = (byte) ((rr * 77 + gg * 150 + bb * 29) >> 8);
                        // yellow ribbon / yellow paint: ignore
                        boolean bad = rr > 150 && gg > 100 && bb < 0.6 * gg && rr - bb > 70;
                        if (!bad && ob != null && x >= ox0 && x <= ox1 && y >= oy0 && y <= oy1) bad = true;
                        badCur[y * w + x] = bad;
                    }
                }
                if (dt > 0 && dt < 0.5) {
                    int y0 = (int) (h * 0.55);
                    if (mot.estimate(prev, cur, badPrev, badCur, w, h, y0)) {
                        double scale = Math.max(sw, sh) / (double) w;
                        double fov = Math.toRadians(Api.guideFov(ctx));
                        double focal = (Math.max(sw, sh) / 2.0) / Math.tan(fov / 2.0);
                        double ny = yaw - Math.atan(mot.dx * scale / focal);
                        while (ny > Math.PI) ny -= 2 * Math.PI;
                        while (ny < -Math.PI) ny += 2 * Math.PI;
                        yaw = ny;
                        shiftY = Math.max(-0.6 * Math.min(sw, sh), Math.min(0.6 * Math.min(sw, sh), shiftY + mot.dy * scale));
                        blocks = mot.used;
                        okAt = now;
                    } else blocks = 0;
                }
                byte[] t = prev; prev = cur; cur = t;
                boolean[] tb = badPrev; badPrev = badCur; badCur = tb;
            } catch (Throwable ignored) {
            } finally {
                if (img != null) img.close();
            }
        }
    }
}
