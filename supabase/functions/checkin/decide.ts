// Which notification (if any) is due for the latest entry.
export type Entry = {
  id: string; ts: number; text: string;
  timer?: { s: number; m: number } | null;
  notes?: { s: number; e: number; m: number; t: string }[] | null;
};

const MIN = 60000;
const ASK_AFTER = 30 * MIN;
const TIMER_LATE = 15 * MIN;   // a timer that synced later than this after ending is old news

export function decide(last: Entry, askedAt: number, now: number, work: boolean): 'timer' | 'checkin' | null {
  const end = last.timer ? last.timer.s + last.timer.m * MIN : 0;
  if (end > now) return null;
  if (end && askedAt < end && now - end < TIMER_LATE) return 'timer';
  if (!work) return null;
  const noted = Math.max(0, ...(last.notes ?? []).map(n => n.e));
  return now - Math.max(last.ts, askedAt, end, noted) >= ASK_AFTER ? 'checkin' : null;
}

export const pastSpan = (m: number) => m === 60 ? 'hour' : m === 1 ? 'minute' : m % 60 === 0 ? m / 60 + ' hours' : m + ' minutes';
