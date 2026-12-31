// Which notification (if any) is due now. All times are ms.
export type Entry = {
  id: string; ts: number; text: string; kind?: string | null; synced_at?: string | null;
  timer?: { s: number; m: number } | null;
  notes?: { s: number; e: number; m: number; t: string }[] | null;
  counts?: { s: number; e?: number; ok?: number }[] | null;   // ok = last time Max said in the app that it is still going
};
export type State = {
  newest: Entry;          // the latest log
  main?: Entry;           // the task being counted (Start count without End count yet)
  endedAt: number;        // when a count last ended
  askedAt: number;        // the last question of any kind
  askedLong: number;      // the last "Still working on it?" about the count
  yesAt: number;          // the last Yes tapped on a notification
};

const MIN = 60000, HOUR = 60 * MIN;
const TIMER_LATE = 15 * MIN;   // a timer that synced later than this after ending is old news
const LONG = 3 * HOUR;
const MORNING = 8 * 60, NEW_DAY = 4 * 60;   // minutes after midnight

const openCount = (e?: Entry) => (e?.counts ?? []).find(c => !c.e);
const lastNote = (e?: Entry) => Math.max(0, ...(e?.notes ?? []).map(n => n.e));
const timerEnd = (e?: Entry) => e?.timer ? e.timer.s + e.timer.m * MIN : 0;

export function counting(counted: Entry[]): Entry | undefined {
  return counted.filter(openCount).sort((a, b) => openCount(b)!.s - openCount(a)!.s)[0];
}
export const lastEnd = (counted: Entry[]) => Math.max(0, ...counted.flatMap(e => (e.counts ?? []).map(c => c.e ?? 0)));

// work = inside work hours; clock = minutes after midnight in London.
export function decide(s: State, now: number, work: boolean, clock: number): 'timer' | 'long' | 'checkin' | null {
  const end = timerEnd(s.main ?? s.newest);
  if (end > now) return null;   // quiet while a timer runs
  if (end && s.askedAt < end && now - end < TIMER_LATE) return 'timer';
  const count = openCount(s.main);
  // A count running 3 hours since it started or since Max last confirmed it, or still open on the next day.
  // Between midnight and 08:00 it waits for 08:00.
  if (count && clock >= MORNING) {
    const sure = Math.max(count.s, count.ok ?? 0, lastNote(s.main), s.yesAt);
    const at = (minutes: number) => Math.floor(now / MIN) * MIN - (clock - minutes) * MIN;
    const due = [Math.max(sure + LONG, end && end + 30 * MIN)];
    if (sure < at(NEW_DAY)) due.push(at(MORNING));
    if (due.some(d => now >= d && s.askedLong < d)) return 'long';
  }
  // Every hour since the last log or question, on the minute (so repeats do not slip).
  // A log that arrived late (phone offline) counts from its arrival: Max has only just been here.
  if (!work) return null;
  const arrived = s.newest.synced_at ? Date.parse(s.newest.synced_at) : 0;
  const from = Math.max(s.newest.ts, arrived, count?.s ?? 0, s.endedAt, Math.floor(s.askedAt / MIN) * MIN, end, lastNote(s.main ?? s.newest));
  return now - from >= HOUR ? 'checkin' : null;
}

// What the hourly question names: the latest log, or nothing when that is already finished.
export const askAbout = (s: { newest: Entry; endedAt: number }) =>
  s.newest.kind === 'done' || s.endedAt >= s.newest.ts ? null : s.newest.text;

// A question sent earlier is out of date once something newer was logged or the count ended.
export function outdated(q: { entry_id: string | null; kind: string | null; sent: number }, s: { newest: Entry; main?: Entry; endedAt: number }) {
  return s.endedAt > q.sent || q.entry_id !== (q.kind === 'long' || q.kind === 'timer' ? s.main?.id : s.newest.id);
}

export const pastSpan = (m: number) => m === 60 ? 'hour' : m === 1 ? 'minute' : m % 60 === 0 ? m / 60 + ' hours' : m + ' minutes';
