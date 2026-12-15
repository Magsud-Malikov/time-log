// Time Log check-ins.
//  - pg_cron calls this every 30 min (header x-cron-secret). During work hours it sends
//    "Still on <last entry>?" to every device that turned check-ins on.
//  - The service worker calls {id, answer:'yes'} when Max taps Yes.
//  - The app calls {id, answer:'new', entry_id} after he logs something new from a check-in,
//    and {test:true} (signed in) to send a test notification.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPush, type Sub } from './webpush.ts';

const TZ = 'Europe/London';
// Check-in slots (minutes after midnight, London): 09:00–20:30 every 30 min, minus lunch 12–13 and dinner 17–18.
const inWorkHours = (m: number) => m >= 9 * 60 && m < 21 * 60 && !(m >= 12 * 60 && m < 13 * 60) && !(m >= 17 * 60 && m < 18 * 60);
const SKIP_IF_LOGGED_WITHIN = 10 * 60000;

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

async function lastEntry(userId: string) {
  const { data } = await db.from('entries').select('id,ts,text').eq('user_id', userId).eq('del', false)
    .lte('ts', Date.now()).order('ts', { ascending: false }).limit(1);
  return data?.[0] as { id: string; ts: number; text: string } | undefined;
}

async function runCheckins(force = false) {
  const m = Math.round(londonMinutes() / 30) * 30;   // the cron may fire a little late
  if (!force && !inWorkHours(m)) return { skipped: 'outside work hours' };
  const { data: subs } = await db.from('push_subs').select('user_id');
  const users = [...new Set((subs || []).map(s => s.user_id))];
  const out: Record<string, unknown> = {};
  for (const userId of users) {
    const { data: recent } = await db.from('checkins').select('id').eq('user_id', userId).gt('sent_at', new Date(Date.now() - 20 * 60000).toISOString()).limit(1);
    if (!force && recent?.length) { out[userId] = 'already sent'; continue; }
    const last = await lastEntry(userId);
    if (!force && last && Date.now() - last.ts < SKIP_IF_LOGGED_WITHIN) { out[userId] = 'logged recently'; continue; }
    const { data: ci, error } = await db.from('checkins').insert({ user_id: userId, entry_id: last?.id ?? null, entry_text: last?.text ?? null }).select('id').single();
    if (error) { out[userId] = error.message; continue; }
    out[userId] = await pushToUser(userId, { type: 'checkin', id: ci.id, text: last?.text ?? null, since: last?.ts ?? null });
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
      const last = await lastEntry(u.user.id);
      return json(await pushToUser(u.user.id, { type: 'test', id: null, text: last?.text ?? null }));
    }
    if (typeof body.id === 'string' && (body.answer === 'yes' || body.answer === 'new')) {
      const { data, error } = await db.from('checkins')
        .update({ answer: body.answer, answered_at: new Date().toISOString(), new_entry_id: typeof body.entry_id === 'string' ? body.entry_id : null })
        .eq('id', body.id).is('answer', null).gt('sent_at', new Date(Date.now() - 3 * 3600000).toISOString()).select('id');
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, updated: data.length });
    }
    return json({ error: 'bad request' }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
