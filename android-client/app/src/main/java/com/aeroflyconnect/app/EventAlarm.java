package com.aeroflyconnect.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Event reminders: 10 min before the start and at the start, for events the user turned "Be notified" on. Skipped while the app is open. */
public class EventAlarm extends BroadcastReceiver {
    /** Number of app screens currently in front; the reminder is not shown while > 0. */
    static volatile int visible = 0;

    static void set(Context c, String id, String title, long start, boolean on) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        long now = System.currentTimeMillis();
        for (int k = 0; k < 2; k++) {
            long at = start - (k == 0 ? 600000L : 0L);
            PendingIntent pi = pi(c, id, title, k, at);
            if (!on || at <= now) { am.cancel(pi); continue; }
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private static PendingIntent pi(Context c, String id, String title, int k, long at) {
        Intent i = new Intent(c, EventAlarm.class).putExtra("id", id).putExtra("title", title).putExtra("k", k).putExtra("at", at);
        i.setAction("ev:" + id + ":" + k);
        return PendingIntent.getBroadcast(c, (id + k).hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override public void onReceive(Context c, Intent in) {
        if (visible > 0) return;   // the app is already open
        String title = in.getStringExtra("title");
        boolean starting = in.getIntExtra("k", 0) == 1;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel("events", Api.t(c, "Events", "Eventos"), NotificationManager.IMPORTANCE_HIGH));
        PendingIntent open = PendingIntent.getActivity(c, 21, new Intent(c, ControllerActivity.class).putExtra("page", "events"), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, "events")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title == null ? "Event" : title)
                .setContentText(starting ? Api.t(c, "The event is starting now", "O evento está começando agora") : Api.t(c, "The event starts in 10 minutes", "O evento começa em 10 minutos"))
                .setContentIntent(open).setAutoCancel(true).build();
        nm.notify((in.getStringExtra("id") + in.getIntExtra("k", 0)).hashCode(), n);
    }
}
