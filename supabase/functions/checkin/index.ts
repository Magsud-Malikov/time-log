// Time Log check-ins.
//  - pg_cron calls this every minute (header x-cron-secret). In work hours it sends "Still on <latest log>?"
//    to every device that turned check-ins on, one hour after the last log or question.
//  - A count (Start count to End count) running 3 hours, or still open the next day, gets "Still working on <task>?".
//  - While a timer runs it stays quiet; when it ends it asks "What have you done in the past 30 minutes?".
//  - When something newer has been logged since an unanswered question, it sends a quiet refresh
//    so the old question is replaced.
//  - The service worker calls {id, got} when a question arrives, and shows it only if it is still current;
//    it calls {id, answer:'yes'} when Max taps Yes.
//  - The app calls {id, answer:'new', entry_id} after he logs something new from a check-in,
//    and {test:true} (signed in) to send a test notification.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPush, type Sub } from './webpush.ts';
import { askAbout, counting, decide, lastEnd, outdated, pastSpan, type Entry } from './decide.ts';

const TZ = 'Europe/London';
// Work hours (minutes after midnight, London): 09:00–21:00 minus lunch 12–13 and dinner 17–18.
const inWorkHours = (m: number) => m >= 9 * 60 && m < 21 * 60 && !(m >= 12 * 60 && m < 13 * 60) && !(m >= 17 * 60 && m < 18 * 60);

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-cron-secret', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

let secretsCache: Record<string, string> | null = null;
async function secrets(): Promise<Record<string, string>> {
  if (!secretsCache) {
    const { data, error } = await db.from('app_secrets').select('name,value');
    if (error) throw error;
    secretsCache = Object.fromEntries(data.map(r => [r.name, r.value]));
  }
  return secretsCache!;
}

function londonMinutes(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return +p.hour * 60 + +p.minute;
}

async function pushToUser(userId: string, data: Record<string, unknown>, ttl: number) {
  const s = await secrets();
  const vapid = { pub: s.vapid_public, priv: s.vapid_private, subject: s.vapid_subject };
  const { data: subs } = await db.from('push_subs').select('endpoint,p256dh,auth').eq('user_id', userId);
  const results = [];
  for (const sub of (subs || []) as Sub[]) {
    try {
      const r = await sendPush(sub, data, vapid, ttl);
      if (r.status === 404 || r.status === 410) await db.from('push_subs').delete().eq('endpoint', sub.endpoint);
      else if (r.ok) await db.from('push_subs').update({ last_ok: new Date().toISOString() }).eq('endpoint', sub.endpoint);
      results.push({ host: new URL(sub.endpoint).host, status: r.status, ...(r.ok ? {} : { err: (await r.text()).slice(0, 200) }) });
    } catch (e) { results.push({ host: new URL(sub.endpoint).host, error: String(e) }); }
  }
  return results;
}

const DAY = 24 * 3600000;
async function current(userId: string) {
  const mine = () => db.from('entries').select('id,ts,text,kind,timer,notes,counts,synced_at').eq('user_id', userId).eq('del', false)
    .lte('ts', Date.now() + 60000).order('ts', { ascending: false });   // a device clock can run a little ahead
  const [{ data: latest }, { data: counted }] = await Promise.all([mine().limit(1), mine().not('counts', 'is', null).limit(50)]);
  const list = (counted ?? []) as Entry[];
  return { newest: latest?.[0] as Entry | undefined, main: counting(list), endedAt: lastEnd(list) };
}

const hhmm = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

async function runCheckins(force = false) {
  const clock = londonMinutes(), work = inWorkHours(clock);
  const { data: subs } = await db.from('push_subs').select('user_id');
  const users = [...new Set((subs || []).map(s => s.user_id))];
  const out: Record<string, unknown> = {};
  for (const userId of users) {
    const { newest, main, endedAt } = await current(userId);
    if (!newest) continue;
    const now = { newest, main, endedAt };
    // 1. Unanswered questions that are out of date: mark them and refresh the devices.
    const { data: open } = await db.from('checkins').select('id,entry_id,kind,sent_at').eq('user_id', userId)
      .is('answer', null).is('superseded_at', null).gt('sent_at', new Date(Date.now() - DAY).toISOString());
    const stale = (open ?? []).filter(q => outdated({ entry_id: q.entry_id, kind: q.kind, sent: Date.parse(q.sent_at) }, now)).map(q => q.id);
    if (stale.length) {
      await db.from('checkins').update({ superseded_at: new Date().toISOString() }).in('id', stale);
      out[userId + ':refresh'] = await pushToUser(userId, { type: 'refresh', text: newest.text, since: hhmm(newest.ts) }, 60);
    }
    // 2. Ask what is due.
    const last = async (col: string, filter: (q: any) => any) => {
      const { data } = await filter(db.from('checkins').select(col).eq('user_id', userId)).order(col, { ascending: false }).limit(1);
      return data?.[0] ? Date.parse((data[0] as any)[col]) : 0;
    };
    const [askedAt, askedLong, yesAt] = await Promise.all([
      last('sent_at', q => q), last('sent_at', q => q.eq('kind', 'long').eq('entry_id', main?.id ?? '')), last('answered_at', q => q.eq('answer', 'yes'))]);
    const ask = force ? 'checkin' : decide({ ...now, askedAt, askedLong, yesAt }, Date.now(), work, clock);
    if (!ask) continue;
    const about = ask === 'checkin' ? newest : main ?? newest;
    const { data: ci, error } = await db.from('checkins').insert({ user_id: userId, entry_id: about.id, entry_text: about.text, kind: ask }).select('id').single();
    if (error) { out[userId] = error.message; continue; }
    const base = { type: ask, id: ci.id, eid: newest.id, ts: newest.ts };   // eid, ts: the latest log known here
    if (ask === 'timer') {
      out[userId] = await pushToUser(userId, { ...base, text: about.text, minutes: about.timer!.m, span: pastSpan(about.timer!.m) }, 900);
    } else if (ask === 'long') {
      const s = main!.counts!.find(c => !c.e)!.s;
      out[userId] = await pushToUser(userId, { ...base, text: about.text, since: hhmm(s), hours: Math.floor((Date.now() - s) / 3600000) }, 3 * 3600);
    } else {
      const text = askAbout(now);
      out[userId] = await pushToUser(userId, { ...base, text, since: text ? hhmm(newest.ts) : null }, 300);   // late is worse than never: the next one is an hour away
    }
  }
  return out;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const cron = req.headers.get('x-cron-secret');
    if (cron) {
      if (cron !== (await secrets()).cron_secret) return json({ error: 'forbidden' }, 403);
      return json(await runCheckins(!!body.force));
    }
    if (body.test) {   // signed-in user asks for a test notification on their devices
      const token = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
      const { data: u } = await db.auth.getUser(token);
      if (!u?.user) return json({ error: 'sign in first' }, 401);
      const { newest } = await current(u.user.id);
      return json(await pushToUser(u.user.id, { type: 'test', id: null, text: newest?.text ?? null, since: newest ? hhmm(newest.ts) : null }, 300));
    }
    if (typeof body.id === 'string' && (body.got === 'phone' || body.got === 'laptop')) {   // a question arrived: is it still current?
      const { data: q, error } = await db.from('checkins').update({ ['got_' + body.got]: new Date().toISOString() })
        .eq('id', body.id).select('user_id,entry_id,kind,sent_at,answer,superseded_at').single();
      if (error) return json({ error: 'not found' }, 404);
      const { newest, main, endedAt } = await current(q.user_id);
      return json({ current: !q.answer && !q.superseded_at && !!newest && !outdated({ entry_id: q.entry_id, kind: q.kind, sent: Date.parse(q.sent_at) }, { newest, main, endedAt }) });
    }
    if (typeof body.id === 'string' && (body.answer === 'yes' || body.answer === 'new')) {
      let q = db.from('checkins')
        .update({ answer: body.answer, answered_at: new Date().toISOString(), new_entry_id: typeof body.entry_id === 'string' ? body.entry_id : null })
        .eq('id', body.id).is('answer', null).gt('sent_at', new Date(Date.now() - DAY).toISOString());
      if (body.answer === 'yes') q = q.is('superseded_at', null);   // a 'Yes' to an out-of-date question means nothing
      const { data, error } = await q.select('id');
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, updated: data.length });
    }
    return json({ error: 'bad request' }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
