-- Time Log check-ins (run once, after supabase.sql). Secrets are inserted separately, never committed.
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Devices that turned check-ins on (one row per browser push subscription).
create table if not exists public.push_subs (
  endpoint   text primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  p256dh     text not null,
  auth       text not null,
  device     text,
  created_at timestamptz not null default now(),
  last_ok    timestamptz
);
alter table public.push_subs enable row level security;
drop policy if exists "own rows" on public.push_subs;
create policy "own rows" on public.push_subs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.push_subs to authenticated;

-- Every check-in sent, and how it was answered: 'yes' (still on it), 'new' (logged something else), null (no answer).
create table if not exists public.checkins (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users on delete cascade,
  sent_at      timestamptz not null default now(),
  entry_id     text,
  entry_text   text,
  answer       text check (answer in ('yes', 'new')),
  answered_at  timestamptz,
  new_entry_id text,
  superseded_at timestamptz,  -- a newer entry was logged before this was answered
  kind         text,          -- checkin (hourly), long (a count at 3 hours or on the next day) or timer (a timer ended)
  got_phone    timestamptz,   -- when the question reached each device
  got_laptop   timestamptz
);
alter table public.checkins add column if not exists superseded_at timestamptz;
alter table public.checkins add column if not exists kind text;
alter table public.checkins add column if not exists got_phone timestamptz;
alter table public.checkins add column if not exists got_laptop timestamptz;
alter table public.checkins enable row level security;
drop policy if exists "own rows read" on public.checkins;
create policy "own rows read" on public.checkins for select to authenticated using (user_id = (select auth.uid()));
grant select on public.checkins to authenticated;
create index if not exists checkins_user_sent on public.checkins (user_id, sent_at);

-- Server-only settings (VAPID keys, cron secret). RLS on with no policies: only the service role can read.
create table if not exists public.app_secrets (name text primary key, value text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

-- Every minute; the function decides (work hours in London, an hour since the latest entry or last question).
select cron.unschedule('timelog-checkin') where exists (select 1 from cron.job where jobname = 'timelog-checkin');
select cron.schedule('timelog-checkin', '* * * * *', $$
  select net.http_post(
    url := 'https://bvdzmqsfqmoatmgdhwfy.supabase.co/functions/v1/checkin',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_secrets where name = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 20000);
$$);
