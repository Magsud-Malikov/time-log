package app.timelog.lite;

import java.util.TimeZone;

/** When to ask. The same rules as the server's supabase/functions/checkin/decide.ts; apps/test/decide-parity.mjs compares the two. */
final class Decide {
    static final long MIN = 60000, HOUR = 60 * MIN;
    private static final long TIMER_LATE = 15 * MIN, LONG = 3 * HOUR;
    private static final int MORNING = 8 * 60, NEW_DAY = 4 * 60;
    private static final TimeZone LONDON = TimeZone.getTimeZone("Europe/London");

    // Latest log. arrived = when the server got it (0 = unknown); timerEnd, lastNote: 0 = none.
    long newestTs, newestArrived, newestTimerEnd, newestLastNote;
    // The task being counted, if any.
    boolean hasMain;
    long countStart, countOk, mainTimerEnd, mainLastNote;
    long endedAt, askedAt, askedLong, yesAt;

    static int clock(long ms) { return (int) Math.floorMod((ms + LONDON.getOffset(ms)) / MIN, 1440L); }
    static boolean work(int m) { return m >= 540 && m < 1260 && !(m >= 720 && m < 780) && !(m >= 1020 && m < 1080); }

    String at(long now) { int c = clock(now); return at(now, work(c), c); }

    String at(long now, boolean work, int clock) {
        long end = hasMain ? mainTimerEnd : newestTimerEnd, note = hasMain ? mainLastNote : newestLastNote;
        if (end > now) return null;
        if (end != 0 && askedAt < end && now - end < TIMER_LATE) return "timer";
        if (hasMain && clock >= MORNING) {
            long sure = Math.max(Math.max(countStart, countOk), Math.max(mainLastNote, yesAt));
            long midnight = Math.floorDiv(now, MIN) * MIN - clock * MIN;
            long due = Math.max(sure + LONG, end != 0 ? end + 30 * MIN : 0);
            if (now >= due && askedLong < due) return "long";
            long morning = midnight + MORNING * MIN;
            if (sure < midnight + NEW_DAY * MIN && now >= morning && askedLong < morning) return "long";
        }
        if (!work) return null;
        long from = Math.max(Math.max(newestTs, newestArrived), Math.max(hasMain ? countStart : 0, endedAt));
        from = Math.max(from, Math.max(Math.floorDiv(askedAt, MIN) * MIN, Math.max(end, note)));
        return now - from >= HOUR ? "checkin" : null;
    }

    /** The next moment a question is due, or 0 if none within 26 hours. */
    long next(long now) {
        for (long t = now; t < now + 26 * HOUR; t += 15000) if (at(t) != null) return t;
        return 0;
    }
}
