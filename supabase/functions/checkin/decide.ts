// Which notification (if any) is due for the latest entry.
export type Entry = {
  id: string; ts: number; text: string;
  timer?: { s: number; m: number } | null;
  notes?: { s: number; e: number; m: number; t: string }[] | null;
  counts?: { s: number; e?: number }[] | null;
};

const MIN = 60000;
const ASK_AFTER = 30 * MIN;
const TIMER_LATE = 15 * MIN;   // a timer that synced later than this after ending is old news

// The task being counted (Start count without End count yet), else the latest entry.
export function focus(latest: Entry | undefined, counted: Entry[]): Entry | undefined {
  const start = (e: Entry) => (e.counts ?? []).find(c => !c.e)?.s ?? 0;
  const open = counted.filter(start).sort((a, b) => start(b) - start(a));
  return open[0] ?? latest;
}

// lastLog = when anything was last logged: quick logs during a count also show Max is on it.
export function decide(last: Entry, lastLog: number, askedAt: number, now: number, work: boolean): 'timer' | 'checkin' | null {
  const end = last.timer ? last.timer.s + last.timer.m * MIN : 0;
  if (end > now) return null;
  if (end && askedAt < end && now - end < TIMER_LATE) return 'timer';
  if (!work) return null;
  const noted = Math.max(0, ...(last.notes ?? []).map(n => n.e));
  return now - Math.max(lastLog, ...(last.counts ?? []).map(c => c.s), askedAt, end, noted) >= ASK_AFTER ? 'checkin' : null;
}

export const pastSpan = (m: number) => m === 60 ? 'hour' : m === 1 ? 'minute' : m % 60 === 0 ? m / 60 + ' hours' : m + ' minutes';
