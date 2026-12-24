// Time Log check-ins.
//  - pg_cron calls this every minute (header x-cron-secret). In work hours, when the latest entry
//    has run 30 min since it started (or since the last check-in about it), it sends
//    "Still on <latest entry>?" to every device that turned check-ins on.
//  - While a timer runs on the latest entry it stays quiet; when the timer ends it asks
//    "What have you done in the past 30 minutes?" instead (at any hour, since Max set it).
//  - During a count (Start count to End count) all of this is about the counted task, not quick logs.
//  - When a newer entry has been logged since an unanswered check-in, it sends a quiet refresh
//    so the old question is replaced by the current task.
//  - The service worker calls {id, answer:'yes'} when Max taps Yes.
//  - The app calls {id, answer:'new', entry_id} after he logs something new from a check-in,
//    and {test:true} (signed in) to send a test notification.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPush, type Sub } from './webpush.ts';
import { decide, focus, pastSpan, type Entry } from './decide.ts';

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

async function pushToUser(userId: string, data: Record<string, unknown>) {
  const s = await secrets();
  const vapid = { pub: s.vapid_public, priv: s.vapid_private, subject: s.vapid_subject };
  const { data: subs } = await db.from('push_subs').select('endpoint,p256dh,auth').eq('user_id', userId);
  const results = [];
  for (const sub of (subs || []) as Sub[]) {
    try {
      const r = await sendPush(sub, data, vapid);
      if (r.status === 404 || r.status === 410) await db.from('push_subs').delete().eq('endpoint', sub.endpoint);
      else if (r.ok) await db.from('push_subs').update({ last_ok: new Date().toISOString() }).eq('endpoint', sub.endpoint);
      results.push({ host: new URL(sub.endpoint).host, status: r.status, ...(r.ok ? {} : { err: (await r.text()).slice(0, 200) }) });
    } catch (e) { results.push({ host: new URL(sub.endpoint).host, error: String(e) }); }
  }
  return results;
}

async function current(userId: string) {
  const mine = () => db.from('entries').select('id,ts,text,timer,notes,counts').eq('user_id', userId).eq('del', false)
    .lte('ts', Date.now()).order('ts', { ascending: false });
  const [{ data: latest }, { data: counted }] = await Promise.all([mine().limit(1), mine().not('counts', 'is', null).limit(50)]);
  const newest = latest?.[0] as Entry | undefined;
  return { last: focus(newest, (counted ?? []) as Entry[]), lastLog: newest?.ts ?? 0 };
}

const hhmm = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

async function runCheckins(force = false) {
  const work = inWorkHours(londonMinutes());
  const { data: subs } = await db.from('push_subs').select('user_id');
  const users = [...new Set((subs || []).map(s => s.user_id))];
  const out: Record<string, unknown> = {};
  for (const userId of users) {
    const { last, lastLog } = await current(userId);
    // 1. Unanswered check-ins about an older entry: mark them stale and refresh the devices.
    const { data: stale } = await db.from('checkins').update({ superseded_at: new Date().toISOString() })
      .eq('user_id', userId).is('answer', null).is('superseded_at', null)
      .gt('sent_at', new Date(Date.now() - 3 * 3600000).toISOString())
      .neq('entry_id', last?.id ?? '').select('id');
    if (stale?.length && last) out[userId + ':refresh'] = await pushToUser(userId, { type: 'refresh', text: last.text, since: hhmm(last.ts) });
    // 2. Ask when the latest entry has run 30 min since it started or since the last check-in about it.
    //    A timer on that entry replaces this with one question when it ends.
    if (!last) continue;
    const { data: asked } = await db.from('checkins').select('sent_at').eq('user_id', userId).eq('entry_id', last.id)
      .order('sent_at', { ascending: false }).limit(1);
    const ask = force ? 'checkin' : decide(last, lastLog, asked?.[0] ? Date.parse(asked[0].sent_at) : 0, Date.now(), work);
    if (!ask) continue;
    const { data: ci, error } = await db.from('checkins').insert({ user_id: userId, entry_id: last.id, entry_text: last.text }).select('id').single();
    if (error) { out[userId] = error.message; continue; }
    out[userId] = await pushToUser(userId, ask === 'timer'
      ? { type: 'timer', text: last.text, minutes: last.timer!.m, span: pastSpan(last.timer!.m) }
      : { type: 'checkin', id: ci.id, text: last.text, since: hhmm(last.ts) });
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
      const { last } = await current(u.user.id);
      return json(await pushToUser(u.user.id, { type: 'test', id: null, text: last?.text ?? null, since: last ? hhmm(last.ts) : null }));
    }
    if (typeof body.id === 'string' && (body.answer === 'yes' || body.answer === 'new')) {
      let q = db.from('checkins')
        .update({ answer: body.answer, answered_at: new Date().toISOString(), new_entry_id: typeof body.entry_id === 'string' ? body.entry_id : null })
        .eq('id', body.id).is('answer', null).gt('sent_at', new Date(Date.now() - 3 * 3600000).toISOString());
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
