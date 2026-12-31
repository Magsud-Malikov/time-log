package app.timelog.lite;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;

/** Home screen widget: the box (opens the keyboard), the quick buttons (log at once) and what was logged last. */
public class LogWidget extends AppWidgetProvider {
    private static final int[] BUTTONS = { R.id.b0, R.id.b1, R.id.b2, R.id.b3, R.id.b4, R.id.b5 };

    static void updateAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (int id : m.getAppWidgetIds(new ComponentName(c, LogWidget.class))) update(c, m, id);
    }

    private static void update(Context c, AppWidgetManager m, int id) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        int height = m.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 200), flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        v.setOnClickPendingIntent(R.id.box, PendingIntent.getActivity(c, 5, new Intent(c, QuickActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags));
        JSONArray quick = Core.array(c, "quick");
        for (int i = 0; i < BUTTONS.length; i++) {
            String text = quick.optString(i);
            v.setViewVisibility(BUTTONS[i], text.isEmpty() ? View.INVISIBLE : View.VISIBLE);
            v.setTextViewText(BUTTONS[i], text);
            v.setOnClickPendingIntent(BUTTONS[i], PendingIntent.getBroadcast(c, 10 + i, new Intent(c, Events.class).setAction("log").setData(Uri.parse("log:" + i)).putExtra("text", text), flags));
        }
        v.setViewVisibility(R.id.row1, quick.length() > 0 && height >= 100 ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.row2, quick.length() > 3 && height >= 140 ? View.VISIBLE : View.GONE);
        Core.State s = Core.state(c);
        v.setViewVisibility(R.id.now, s.newest != null && height >= 100 ? View.VISIBLE : View.GONE);
        if (s.newest != null) v.setTextViewText(R.id.now, Core.hhmm(s.newest.optLong("ts")) + "  " + s.newest.optString("text"));
        v.setOnClickPendingIntent(R.id.now, PendingIntent.getActivity(c, 6, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags));
        m.updateAppWidget(id, v);
    }

    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        for (int id : ids) update(c, m, id);
        PendingResult r = goAsync();   // every 30 minutes: also show what the laptop logged
        Core.BG.execute(() -> { try { if (Core.pull(c) != null) { updateAll(c); Core.schedule(c); } } finally { r.finish(); } });
    }
    @Override public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) { update(c, m, id); }
}
