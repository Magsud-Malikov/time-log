// The Android app's Decide.java must give the same answers as the server's decide.ts. Random cases, both sides.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, counting, lastEnd } from '../../supabase/functions/checkin/decide.ts';
const root = join(dirname(fileURLToPath(import.meta.url)), '../..'), MIN = 60000, H = 60 * MIN;
const london = ms => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map(x => [x.type, x.value])); return +p.hour * 60 + +p.minute; };
const inWork = m => m >= 540 && m < 1260 && !(m >= 720 && m < 780) && !(m >= 1020 && m < 1080);
const rnd = n => Math.floor(Math.random() * n), some = p => Math.random() < p, lines = [], want = [];
for (let i = 0; i < 60000; i++) {
  const now = Date.UTC(2026, rnd(24), 1 + rnd(28)) + rnd(24 * H), ago = h => now - rnd(h * H);
  const timer = p => some(p) ? { s: ago(3), m: [15, 30, 45, 60][rnd(4)] } : null, notes = p => some(p) ? [{ e: ago(5) }] : null;
  const newest = { id: 'a', ts: ago(6), text: 'a', synced_at: some(.4) ? new Date(ago(2)).toISOString() : null, timer: timer(.3), notes: notes(.2) };
  const main = some(.5) ? { id: 'b', ts: 0, text: 'b', counts: [{ s: ago(20), ...(some(.3) ? { ok: ago(6) } : {}) }], timer: timer(.3), notes: notes(.3) } : undefined;
  const s = { newest, main: counting([main].filter(Boolean)), endedAt: some(.3) ? ago(4) : 0, askedAt: some(.6) ? ago(4) : 0, askedLong: some(.4) ? ago(8) : 0, yesAt: some(.3) ? ago(6) : 0 };
  const end = e => e?.timer ? e.timer.s + e.timer.m * MIN : 0, note = e => e?.notes ? e.notes[0].e : 0, c = main?.counts[0];
  want.push(String(decide(s, now, inWork(london(now)), london(now))));
  lines.push([now, newest.ts, newest.synced_at ? Date.parse(newest.synced_at) : 0, end(newest), note(newest), main ? 1 : 0, c?.s ?? 0, c?.ok ?? 0, end(main), note(main), s.endedAt, s.askedAt, s.askedLong, s.yesAt].join(' '));
}
const dir = mkdtempSync(join(tmpdir(), 'parity-'));
writeFileSync(join(dir, 'P.java'), `package app.timelog.lite; public class P { public static void main(String[] a) throws Exception { var in = new java.io.BufferedReader(new java.io.InputStreamReader(System.in)); var out = new StringBuilder(); String l;
while ((l = in.readLine()) != null && !l.isEmpty()) { long[] v = java.util.Arrays.stream(l.split(" ")).mapToLong(Long::parseLong).toArray(); Decide d = new Decide(); d.newestTs = v[1]; d.newestArrived = v[2]; d.newestTimerEnd = v[3]; d.newestLastNote = v[4]; d.hasMain = v[5] == 1; d.countStart = v[6]; d.countOk = v[7]; d.mainTimerEnd = v[8]; d.mainLastNote = v[9]; d.endedAt = v[10]; d.askedAt = v[11]; d.askedLong = v[12]; d.yesAt = v[13]; out.append(d.at(v[0])).append('\\n'); } System.out.print(out); } }`);
execFileSync('javac', ['-d', dir, join(root, 'apps/android/app/src/main/java/app/timelog/lite/Decide.java'), join(dir, 'P.java')], { stdio: ['ignore', 'ignore', 'pipe'] });
const got = execFileSync('java', ['-cp', dir, 'app.timelog.lite.P'], { input: lines.join('\n') + '\n', maxBuffer: 1e8, stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim().split('\n');
const bad = want.map((w, i) => w === got[i] ? -1 : i).filter(i => i >= 0), n = {}; want.forEach(w => n[w] = (n[w] || 0) + 1);
if (bad.length || got.length !== want.length) { console.log(`${bad.length} differ; first: ${lines[bad[0]]} server=${want[bad[0]]} android=${got[bad[0]]}`); process.exit(1); }
console.log('Reminder rules match in', want.length, 'cases', n);
