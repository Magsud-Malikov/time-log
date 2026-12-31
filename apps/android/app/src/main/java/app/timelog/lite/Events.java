package app.timelog.lite;

import android.app.NotificationManager;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONException;

/** Alarms, notification buttons, widget buttons and restarts. */
public class Events extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent in) {
        String action = String.valueOf(in.getAction()), kind = in.getStringExtra("kind"), entry = in.getStringExtra("entry"), id = in.getStringExtra("question");
        if (action.equals("log")) {   // widget button
            Core.log(c, in.getStringExtra("text"), null);
            c.getSystemService(Vibrator.class).vibrate(VibrationEffect.createOneShot(30, VibrationEffect.DEFAULT_AMPLITUDE));
        }
        Bundle typed = RemoteInput.getResultsFromIntent(in);
        CharSequence said = typed == null ? null : typed.getCharSequence("text");
        PendingResult r = goAsync();
        Core.BG.execute(() -> {
            try {
                if (action.equals("ask")) Core.ask(c);
                else if (action.equals("yes")) Core.yes(c, kind, entry, id);
                else if (action.equals("reply") && said != null && said.toString().trim().length() > 0) {
                    String text = said.toString().trim();
                    if (kind.equals("timer")) Core.timerNote(c, entry, text, id); else Core.log(c, text, id);
                    // Replacing the notification ends the spinner that Android shows after a reply.
                    c.getSystemService(NotificationManager.class).notify(1, Core.builder(c).setContentTitle(kind.equals("timer") ? "Saved" : "Logged").setContentText(text)
                            .setOnlyAlertOnce(true).setTimeoutAfter(2500).build());
                } else if (!action.equals("log")) Core.schedule(c);   // restart, app update, clock change
            } catch (JSONException e) { throw new RuntimeException(e); }
            finally { r.finish(); }
        });
    }
}
