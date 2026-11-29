package com.aeroflyconnect.app;

/**
 * Global image shift between two small grey frames: block matching (sum of absolute differences) on the
 * rows from y0 downwards, sub-pixel refinement, then the median of the block shifts with an inlier check.
 * Pixels flagged "bad" (our own overlays) are ignored. Pure logic, no Android classes.
 * Result: content moved by (dx, dy) pixels from prev to cur (dx > 0 = content moved right).
 */
final class CamMotion {
    static final int BLK = 10, RANGE = 7;
    double dx, dy;
    int used;

    boolean estimate(byte[] prev, byte[] cur, boolean[] badPrev, boolean[] badCur, int w, int h, int y0) {
        used = 0; dx = 0; dy = 0;
        int cap = (w / BLK) * (((h - y0) / BLK) + 1);
        double[] bx = new double[cap], by = new double[cap];
        int n = 0;
        int side = 2 * RANGE + 1;
        double[] cost = new double[side * side];
        for (int y = y0; y + BLK <= h; y += BLK) {
            for (int x = 0; x + BLK <= w; x += BLK) {
                // texture check on the block of the previous frame
                int sum = 0, sum2 = 0, cnt = 0;
                for (int j = 0; j < BLK; j++) for (int i = 0; i < BLK; i++) {
                    int idx = (y + j) * w + x + i;
                    if (badPrev[idx]) continue;
                    int v = prev[idx] & 0xFF;
                    sum += v; sum2 += v * v; cnt++;
                }
                if (cnt < BLK * BLK * 6 / 10) continue;
                double mean = sum / (double) cnt, var = sum2 / (double) cnt - mean * mean;
                if (var < 25) continue;
                double best = 1e18, tot = 0; int bsx = 0, bsy = 0, nv = 0;
                for (int k = 0; k < cost.length; k++) cost[k] = -1;
                for (int sy = -RANGE; sy <= RANGE; sy++) {
                    if (y + sy < 0 || y + sy + BLK > h) continue;
                    for (int sx = -RANGE; sx <= RANGE; sx++) {
                        if (x + sx < 0 || x + sx + BLK > w) continue;
                        long sad = 0; int m = 0;
                        for (int j = 0; j < BLK; j++) {
                            int ip = (y + j) * w + x, ic = (y + sy + j) * w + x + sx;
                            for (int i = 0; i < BLK; i++) {
                                if (badPrev[ip + i] || badCur[ic + i]) continue;
                                int d = (prev[ip + i] & 0xFF) - (cur[ic + i] & 0xFF);
                                sad += d < 0 ? -d : d; m++;
                            }
                        }
                        if (m < BLK * BLK * 6 / 10) continue;
                        double c = sad / (double) m;
                        cost[(sy + RANGE) * side + sx + RANGE] = c;
                        tot += c; nv++;
                        if (c < best) { best = c; bsx = sx; bsy = sy; }
                    }
                }
                if (nv < 20) continue;
                if (best > 0.7 * (tot / nv)) continue;   // flat cost surface: no clear match
                double sub_x = bsx, sub_y = bsy;
                double c0 = best;
                if (bsx - 1 >= -RANGE && bsx + 1 <= RANGE) {
                    double cl = cost[(bsy + RANGE) * side + bsx - 1 + RANGE], cr = cost[(bsy + RANGE) * side + bsx + 1 + RANGE];
                    double den = cl - 2 * c0 + cr;
                    if (cl >= 0 && cr >= 0 && den > 1e-6) sub_x += Math.max(-0.5, Math.min(0.5, 0.5 * (cl - cr) / den));
                }
                if (bsy - 1 >= -RANGE && bsy + 1 <= RANGE) {
                    double cu = cost[(bsy - 1 + RANGE) * side + bsx + RANGE], cd = cost[(bsy + 1 + RANGE) * side + bsx + RANGE];
                    double den = cu - 2 * c0 + cd;
                    if (cu >= 0 && cd >= 0 && den > 1e-6) sub_y += Math.max(-0.5, Math.min(0.5, 0.5 * (cu - cd) / den));
                }
                bx[n] = sub_x; by[n] = sub_y; n++;
            }
        }
        if (n < 5) return false;
        double mx = median(bx, n), my = median(by, n);
        double sx = 0, sy = 0; int in = 0;
        for (int i = 0; i < n; i++) {
            if (Math.abs(bx[i] - mx) <= 1.5 && Math.abs(by[i] - my) <= 1.5) { sx += bx[i]; sy += by[i]; in++; }
        }
        if (in < 5 || in < n * 0.6) return false;
        dx = sx / in; dy = sy / in; used = in;
        return true;
    }

    private static double median(double[] a, int n) {
        double[] c = java.util.Arrays.copyOf(a, n);
        java.util.Arrays.sort(c);
        return (n & 1) == 1 ? c[n / 2] : 0.5 * (c[n / 2 - 1] + c[n / 2]);
    }
}
