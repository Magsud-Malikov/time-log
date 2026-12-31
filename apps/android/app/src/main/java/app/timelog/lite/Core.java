package app.timelog.lite;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What the widget, the quick box and the reminders share while the web page is not running.
 * Logging here writes a row to two lists: "inbox" (for the page to pick up) and "outbox" (to send online).
 * This class owns the sign-in tokens, so the page and the widget never refresh them against each other.
 */
final class Core {
    static final ExecutorService BG = Executors.newSingleThreadExecutor();
    static final String CHANNEL = "checkins", DEFAULT_QUICK = "[\"Work\",\"Distracted/phone\",\"Break\",\"Food\",\"Call\",\"Talk\"]";
    static final long SERVER_FIRST = 90000;   // where the server also asks browsers, let its question arrive first and reuse it
    private static final Object NET = new Object();

    static SharedPreferences prefs(Context c) { return c.getApplicationContext().getSharedPreferences("core", Context.MODE_PRIVATE); }
    static JSONArray array(Context c, String key) { try { return new JSONArray(prefs(c).getString(key, key.equals("quick") ? DEFAULT_QUICK : "[]")); } catch (JSONException e) { return new JSONArray(); } }
    static JSONObject cfg(Context c) { try { return new JSONObject(prefs(c).getString("cfg", "")); } catch (JSONException e) { return null; } }
    static String hhmm(long ms) { return new SimpleDateFormat("HH:mm", Locale.UK).format(new Date(ms)); }

    /* ---------- Rows ---------- */
    private static void upsert(JSONArray list, JSONObject row) throws JSONException {
        for (int i = 0; i < list.length(); i++) if (list.getJSONObject(i).getString("id").equals(row.getString("id"))) {
            JSONObject old = list.getJSONObject(i);
            if (row.optLong("u") > old.optLong("u")) list.put(i, row);
            else if (row.optLong("u") == old.optLong("u") && row.has("synced_at")) old.put("synced_at", row.get("synced_at"));
            return;
        }
        list.put(row);
    }

    /** Remember rows from the page or the server: the latest logs and those with a count. */
    static synchronized void learn(Context c, JSONArray rows) throws JSONException {
        JSONArray known = array(c, "known");
        for (int i = 0; i < rows.length(); i++) upsert(known, rows.getJSONObject(i));
        List<JSONObject> list = new ArrayList<>();
        for (int i = 0; i < known.length(); i++) list.add(known.getJSONObject(i));
        list.sort((a, b) -> Long.compare(b.optLong("ts"), a.optLong("ts")));
        prefs(c).edit().putString("known", new JSONArray(list.subList(0, Math.min(100, list.size()))).toString()).commit();
    }

    /** Store a new or changed row for the page and for sending. */
    static synchronized void put(Context c, JSONObject row) throws JSONException {
        JSONArray in = array(c, "inbox"), out = array(c, "outbox");
        upsert(in, row); upsert(out, row);
        prefs(c).edit().putString("inbox", in.toString()).putString("outbox", out.toString()).commit();
        learn(c, new JSONArray().put(row));
    }

    /** Drop the rows that were handled, unless they changed since. */
    static synchronized void remove(Context c, String key, JSONArray handled) throws JSONException {
        JSONArray now = array(c, key), left = new JSONArray();
        outer:
        for (int i = 0; i < now.length(); i++) {
            JSONObject r = now.getJSONObject(i);
            for (int j = 0; j < handled.length(); j++) {
                JSONObject h = handled.getJSONObject(j);
                if (h.getString("id").equals(r.getString("id")) && h.optLong("u") == r.optLong("u")) continue outer;
            }
            left.put(r);
        }
        prefs(c).edit().putString(key, left.toString()).commit();
    }

    static JSONObject known(Context c, String id) {
        JSONArray k = array(c, "known");
        for (int i = 0; i < k.length(); i++) if (k.optJSONObject(i).optString("id").equals(id)) return k.optJSONObject(i);
        return null;
    }

    /** Log now. Safe to call on the main thread: it only writes to the phone; sending follows in the background. */
    static void log(Context c, String text, String questionId) {
        long now = System.currentTimeMillis();
        JSONObject last = state(c).newest;   // a double tap, or Android delivering one tap twice, is one log
        if (last != null && text.equals(last.optString("text")) && Math.abs(now - last.optLong("ts")) < 3000) return;
        try {
            String id = Long.toString(now, 36) + Integer.toString(46656 + (int) (Math.random() * 1600000), 36);
            put(c, new JSONObject().put("id", id).put("ts", now).put("text", text).put("u", now).put("del", false)
                    .put("timer", JSONObject.NULL).put("notes", JSONObject.NULL).put("counts", JSONObject.NULL).put("kind", JSONObject.NULL));
            cancelQuestion(c);
            changed(c);
            BG.execute(() -> { sendOrRetry(c); if (questionId != null) answer(c, questionId, "new", id); });
        } catch (JSONException e) { throw new RuntimeException(e); }
    }

    /** After any change: widget, open page, next reminder. */
    static void changed(Context c) {
        LogWidget.updateAll(c);
        MainActivity.drain();
        BG.execute(() -> schedule(c));
    }

    /* ---------- State for the rules ---------- */
    static final class State { JSONObject newest, main; long endedAt; }

    private static JSONObject openCount(JSONObject row) {
        JSONArray a = row == null ? null : row.optJSONArray("counts");
        for (int i = 0; a != null && i < a.length(); i++) if (a.optJSONObject(i).optLong("e") == 0) return a.optJSONObject(i);
        return null;
    }
    private static long lastNote(JSONObject row) {
        JSONArray a = row == null ? null : row.optJSONArray("notes"); long m = 0;
        for (int i = 0; a != null && i < a.length(); i++) m = Math.max(m, a.optJSONObject(i).optLong("e"));
        return m;
    }
    private static long timerEnd(JSONObject row) {
        JSONObject t = row == null ? null : row.optJSONObject("timer");
        return t == null ? 0 : t.optLong("s") + t.optLong("m") * Decide.MIN;
    }

    static State state(Context c) {
        State s = new State(); JSONArray k = array(c, "known"); long now = System.currentTimeMillis();
        for (int i = 0; i < k.length(); i++) {
            JSONObject r = k.optJSONObject(i);
            if (r.optBoolean("del")) continue;
            if (r.optLong("ts") <= now + 60000 && (s.newest == null || r.optLong("ts") > s.newest.optLong("ts"))) s.newest = r;
            JSONObject o = openCount(r);
            if (o != null && (s.main == null || o.optLong("s") > openCount(s.main).optLong("s"))) s.main = r;
            JSONArray a = r.optJSONArray("counts");
            for (int j = 0; a != null && j < a.length(); j++) s.endedAt = Math.max(s.endedAt, a.optJSONObject(j).optLong("e"));
        }
        return s;
    }

    static Decide rules(Context c, State s) {
        Decide d = new Decide(); SharedPreferences p = prefs(c);
        d.newestTs = s.newest.optLong("ts"); d.newestArrived = time(s.newest.optString("synced_at"));
        d.newestTimerEnd = timerEnd(s.newest); d.newestLastNote = lastNote(s.newest);
        JSONObject o = openCount(s.main);
        if (o != null) { d.hasMain = true; d.countStart = o.optLong("s"); d.countOk = o.optLong("ok"); d.mainTimerEnd = timerEnd(s.main); d.mainLastNote = lastNote(s.main); }
        d.endedAt = s.endedAt;
        d.askedAt = Math.max(p.getLong("askedAt", 0), p.getLong("serverAskedAt", 0));
        d.yesAt = Math.max(p.getLong("yesAt", 0), p.getLong("serverYesAt", 0));
        // A time in the future comes from a clock that was wrong for a while: it must not silence the reminders.
        long soon = System.currentTimeMillis() + Decide.MIN;
        if (d.askedAt > soon) d.askedAt = 0;
        if (d.yesAt > soon) d.yesAt = 0;
        d.askedLong = s.main != null && s.main.optString("id").equals(p.getString("askedLongId", "")) ? p.getLong("askedLong", 0) : 0;
        return d;
    }

    static long time(String iso) { try { return OffsetDateTime.parse(iso.replace(' ', 'T')).toInstant().toEpochMilli(); } catch (Exception e) { return 0; } }

    private static boolean outdated(JSONObject q, State s) {
        JSONObject about = q.optString("kind").equals("long") || q.optString("kind").equals("timer") ? s.main : s.newest;
        return s.endedAt > q.optLong("sent") || about == null || !q.optString("entry_id").equals(about.optString("id"));
    }

    /* ---------- Online ---------- */
    static final class Http extends IOException { final int status; Http(int s, String m) { super(m); status = s; } }

    private static String request(String method, String url, JSONObject cfg, String token, String body, String prefer) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        try {
            h.setRequestMethod(method); h.setConnectTimeout(4000); h.setReadTimeout(5000);
            h.setRequestProperty("apikey", cfg.optString("key")); h.setRequestProperty("Content-Type", "application/json");
            if (token != null) h.setRequestProperty("Authorization", "Bearer " + token);
            if (prefer != null) h.setRequestProperty("Prefer", prefer);
            if (body != null) { h.setDoOutput(true); h.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8)); }
            int status = h.getResponseCode();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = status < 400 ? h.getInputStream() : h.getErrorStream()) {
                byte[] b = new byte[8192]; int n; while (in != null && (n = in.read(b)) > 0) out.write(b, 0, n);
            }
            String text = new String(out.toByteArray(), StandardCharsets.UTF_8);
            if (status >= 400) throw new Http(status, text);
            return text;
        } finally { h.disconnect(); }
    }

    /** A valid sign-in, refreshed if it ran out or if it is the one the caller found to be refused. */
    static JSONObject session(Context c, String refused) throws IOException, JSONException {
        synchronized (NET) {
            JSONObject cfg = cfg(c);
            if (cfg == null) throw new IOException("signed out");
            if (System.currentTimeMillis() < cfg.optLong("exp") - 60000 && !cfg.optString("access").equals(refused)) return cfg;
            JSONObject r = new JSONObject(request("POST", cfg.getString("url") + "/auth/v1/token?grant_type=refresh_token", cfg, null,
                    new JSONObject().put("refresh_token", cfg.getString("refresh")).toString(), null));
            cfg.put("access", r.getString("access_token")).put("refresh", r.getString("refresh_token"))
                    .put("exp", System.currentTimeMillis() + r.optLong("expires_in", 3600) * 1000);
            prefs(c).edit().putString("cfg", cfg.toString()).commit();
            return cfg;
        }
    }

    private static String api(Context c, String method, String path, String body, String prefer) throws IOException, JSONException {
        JSONObject cfg = session(c, null);
        try { return request(method, cfg.getString("url") + "/rest/v1/" + path, cfg, cfg.getString("access"), body, prefer); }
        catch (Http e) {
            if (e.status != 401) throw e;
            cfg = session(c, cfg.getString("access"));
            return request(method, cfg.getString("url") + "/rest/v1/" + path, cfg, cfg.getString("access"), body, prefer);
        }
    }

    /** Send what was logged here. False = try again later. */
    static boolean send(Context c) {
        synchronized (NET) {
            JSONArray rows = array(c, "outbox");
            if (rows.length() == 0 || cfg(c) == null) return true;   // not signed in: the page keeps the rows and sends them after sign-in
            try {
                JSONArray clean = new JSONArray(rows.toString());
                for (int i = 0; i < clean.length(); i++) clean.getJSONObject(i).remove("synced_at");
                api(c, "POST", "entries?on_conflict=id", clean.toString(), "resolution=merge-duplicates,return=minimal");
                remove(c, "outbox", rows);
                return true;
            } catch (IOException | JSONException e) { Log.w("TimeLog", "send: " + e); return e instanceof Http && ((Http) e).status == 400; }   // signed out for good: the page says so
        }
    }

    static void sendOrRetry(Context c) {
        if (send(c)) return;
        c.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(1, new ComponentName(c, SendJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setBackoffCriteria(30000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).setPersisted(true).build());
    }

    /** Fetch the latest logs (the laptop's too) and the questions already asked. Null when offline or signed out. */
    static JSONArray pull(Context c) {
        try {
            String cols = "entries?select=id,ts,text,u,del,timer,notes,counts,kind,synced_at&";
            learn(c, new JSONArray(api(c, "GET", cols + "ts=lte." + (System.currentTimeMillis() + Decide.MIN) + "&order=ts.desc&limit=10", null, null)));
            learn(c, new JSONArray(api(c, "GET", cols + "counts=not.is.null&order=ts.desc&limit=50", null, null)));
            JSONArray asked = new JSONArray(api(c, "GET", "checkins?select=id,entry_id,kind,sent_at,answer,answered_at,superseded_at&order=sent_at.desc&limit=20", null, null));
            boolean push = new JSONArray(api(c, "GET", "push_subs?select=endpoint&limit=1", null, null)).length() > 0;
            long at = 0, yes = 0; SharedPreferences.Editor ed = prefs(c).edit().putBoolean("serverAsks", push);
            for (int i = 0; i < asked.length(); i++) {
                JSONObject q = asked.getJSONObject(i); q.put("sent", time(q.optString("sent_at")));
                at = Math.max(at, q.optLong("sent"));
                if (q.optString("answer").equals("yes")) yes = Math.max(yes, time(q.optString("answered_at")));
            }
            ed.putLong("serverAskedAt", at).putLong("serverYesAt", yes).commit();
            return asked;
        } catch (IOException | JSONException e) { Log.w("TimeLog", "pull: " + e); return null; }
    }

    /** Tell the server a question was answered. */
    static void answer(Context c, String id, String answer, String entryId) {
        JSONObject cfg = cfg(c); if (cfg == null || id == null) return;
        try {
            request("POST", cfg.getString("url") + "/functions/v1/checkin", cfg, null, new JSONObject().put("id", id).put("answer", answer).putOpt("entry_id", entryId).toString(), null);
        } catch (IOException | JSONException ignored) { }
    }
    /** The open question about this task, if the server asked one too. */
    static String openQuestion(Context c, String entryId) {
        try {
            JSONArray a = new JSONArray(api(c, "GET", "checkins?select=id&entry_id=eq." + URLEncoder.encode(entryId, "UTF-8") + "&answer=is.null&order=sent_at.desc&limit=1", null, null));
            return a.length() > 0 ? a.getJSONObject(0).getString("id") : null;
        } catch (IOException | JSONException e) { return null; }
    }

    /* ---------- Reminders ---------- */
    static boolean on(Context c) { return prefs(c).getBoolean("on", false); }

    private static PendingIntent alarm(Context c) {
        return PendingIntent.getBroadcast(c, 1, new Intent(c, Events.class).setAction("ask"), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void schedule(Context c) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        State s = state(c);
        String shown = prefs(c).getString("question", null);
        if (shown != null) try { if (outdated(new JSONObject(shown), s)) cancelQuestion(c); } catch (JSONException ignored) { }
        if (!on(c) || s.newest == null) { am.cancel(alarm(c)); return; }
        long due = rules(c, s).next(System.currentTimeMillis() + 1000);
        if (due == 0) due = System.currentTimeMillis() + 12 * Decide.HOUR;   // look again later
        else if (prefs(c).getBoolean("serverAsks", false) && !"timer".equals(rules(c, s).at(due))) due += SERVER_FIRST;
        prefs(c).edit().putLong("alarm", due).apply();
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due, alarm(c));
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due, alarm(c));
    }

    /** The alarm went off: catch up with the laptop, then ask if a question is still due. Runs in the background. */
    static void ask(Context c) {
        send(c);
        JSONArray asked = pull(c);
        LogWidget.updateAll(c);
        State s = state(c); long now = System.currentTimeMillis();
        Log.i("TimeLog", "ask: online=" + (asked != null) + " questions=" + (asked == null ? 0 : asked.length()) + " latest=" + (s.newest == null ? null : s.newest.optString("id")));
        try {
            if (on(c) && s.newest != null) {
                String seen = prefs(c).getString("seen", "");
                JSONObject server = null;
                for (int i = 0; asked != null && i < asked.length() && server == null; i++) {
                    JSONObject q = asked.getJSONObject(i);
                    if (q.isNull("answer") && q.isNull("superseded_at") && !seen.contains(q.getString("id")) && now - q.optLong("sent") < 10 * Decide.MIN && !outdated(q, s)) server = q;
                }
                if (server != null && !(server.optString("kind").equals("timer") && timerEnd(s.main) == 0)) {
                    String all = server.getString("id") + "," + seen;
                    prefs(c).edit().putString("seen", all.substring(0, Math.min(400, all.length()))).commit();
                    // Its timer question arrives after ours: same question, already asked here.
                    boolean same = server.optString("entry_id").equals(prefs(c).getString("lastEntry", "")) && server.optString("kind").equals(prefs(c).getString("lastKind", ""))
                            && Math.abs(server.optLong("sent") - prefs(c).getLong("askedAt", 0)) < 3 * Decide.MIN;
                    if (!same) question(c, server.isNull("kind") ? "checkin" : server.getString("kind"), s, server.getString("id"));
                } else {
                    Decide d = rules(c, s); String kind = d.at(now);
                    if (!"timer".equals(kind)) kind = d.at(now - (asked != null && prefs(c).getBoolean("serverAsks", false) ? SERVER_FIRST : 0));
                    if (kind != null) question(c, kind, s, null);
                }
            }
        } catch (JSONException ignored) { }
        schedule(c);
    }

    private static String span(long m) { return m == 60 ? "hour" : m == 1 ? "minute" : m % 60 == 0 ? m / 60 + " hours" : m + " minutes"; }

    static void question(Context c, String kind, State s, String id) throws JSONException {
        long now = System.currentTimeMillis();
        JSONObject about = kind.equals("checkin") || s.main == null ? s.newest : s.main;
        SharedPreferences.Editor ed = prefs(c).edit().putLong("askedAt", now).putString("lastEntry", about.getString("id")).putString("lastKind", kind);
        if (kind.equals("long")) ed.putLong("askedLong", now).putString("askedLongId", about.getString("id"));
        ed.putString("question", new JSONObject().put("kind", kind).put("entry_id", about.getString("id")).put("sent", now).toString()).commit();
        if (MainActivity.visible && !kind.equals("checkin")) return;   // the app is on screen and shows this question itself
        notify(c, kind, s, about, id);
    }

    static void notify(Context c, String kind, State s, JSONObject about, String id) {
        String text = about.optString("text"), entry = about.optString("id"), title, body, reply;
        boolean yes = true;
        if (kind.equals("timer")) {
            long m = about.optJSONObject("timer").optLong("m");
            title = "What have you done in the past " + span(m) + "?"; body = m + " min on " + text; reply = "Answer"; yes = false;
        } else if (kind.equals("long")) {
            long st = openCount(about).optLong("s");
            title = "Still working on " + text + "?"; body = (System.currentTimeMillis() - st) / Decide.HOUR + "h so far, since " + hhmm(st); reply = null;
        } else if (about.optString("kind").equals("done") || s.endedAt >= about.optLong("ts")) {
            title = "What are you doing now?"; body = null; reply = "Log"; yes = false;
        } else { title = "Still on " + text + "?"; body = "since " + hhmm(about.optLong("ts")); reply = "Something else"; }

        Intent open = kind.equals("checkin") ? new Intent(c, QuickActivity.class).putExtra("question", id) : new Intent(c, MainActivity.class).putExtra("ask", kind.equals("long"));
        PendingIntent tap = PendingIntent.getActivity(c, 2, open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder n = builder(c).setContentTitle(title).setContentText(body).setContentIntent(tap).setCategory(Notification.CATEGORY_REMINDER);
        if (yes) n.addAction(new Notification.Action.Builder(null, "Yes", action(c, 3, "yes", kind, entry, id, false)).build());
        if (kind.equals("long")) n.addAction(new Notification.Action.Builder(null, "It ended", tap).build());
        if (reply != null) n.addAction(new Notification.Action.Builder(null, reply, action(c, 4, "reply", kind, entry, id, true))
                .addRemoteInput(new RemoteInput.Builder("text").setLabel(kind.equals("timer") ? "What got done?" : "What are you doing now?").build()).build());
        c.getSystemService(NotificationManager.class).notify(1, n.build());
    }

    private static PendingIntent action(Context c, int code, String action, String kind, String entry, String id, boolean typed) {
        Intent i = new Intent(c, Events.class).setAction(action).putExtra("kind", kind).putExtra("entry", entry).putExtra("question", id);
        return PendingIntent.getBroadcast(c, code, i, PendingIntent.FLAG_UPDATE_CURRENT | (typed && Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : typed ? 0 : PendingIntent.FLAG_IMMUTABLE));
    }

    static Notification.Builder builder(Context c) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Check-ins", NotificationManager.IMPORTANCE_HIGH);
        ch.enableVibration(true);
        c.getSystemService(NotificationManager.class).createNotificationChannel(ch);
        return new Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_note).setColor(0xff60a5fa).setAutoCancel(true).setShowWhen(true);
    }

    static void cancelQuestion(Context c) {
        prefs(c).edit().remove("question").commit();
        c.getSystemService(NotificationManager.class).cancel(1);
    }

    /** Yes, still on it. */
    static void yes(Context c, String kind, String entry, String id) throws JSONException {
        long now = System.currentTimeMillis();
        prefs(c).edit().putLong("yesAt", now).commit();
        JSONObject row = known(c, entry), o = openCount(row);
        if (kind.equals("long") && o != null) { o.put("ok", now); row.put("timer", JSONObject.NULL).put("u", now); put(c, row); }
        cancelQuestion(c); changed(c);
        sendOrRetry(c);
        answer(c, id != null ? id : kind.equals("long") ? openQuestion(c, entry) : null, "yes", null);
    }

    /** What got done during a timer: stored as a note on its task, as the page does. */
    static void timerNote(Context c, String entry, String text, String id) throws JSONException {
        long now = System.currentTimeMillis();
        JSONObject row = known(c, entry), t = row == null ? null : row.optJSONObject("timer");
        if (t == null) { log(c, text, id); return; }   // answered elsewhere meanwhile: keep the words as a log
        JSONArray notes = row.optJSONArray("notes"); if (notes == null) notes = new JSONArray();
        notes.put(new JSONObject().put("s", t.optLong("s")).put("e", now).put("m", t.optLong("m")).put("t", text));
        row.put("notes", notes).put("timer", JSONObject.NULL).put("u", now);
        put(c, row); changed(c);
        sendOrRetry(c);
        answer(c, id != null ? id : openQuestion(c, entry), "yes", null);
    }
}
