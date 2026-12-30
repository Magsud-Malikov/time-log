-- Time Log sync table. Paste into Supabase > SQL Editor and press Run (once).
create table if not exists public.entries (
  id        text primary key,
  user_id   uuid not null default auth.uid() references auth.users on delete cascade,
  ts        bigint not null,              -- when the activity started (ms)
  text      text not null default '',
  u         bigint not null,              -- when this entry was last changed (ms)
  del       boolean not null default false,
  synced_at timestamptz not null default now()
);
-- Timers (added 2026-12-24): timer = {s: started ms, m: minutes}; notes = [{s, e, m, t: what got done}]
alter table public.entries add column if not exists timer jsonb, add column if not exists notes jsonb;
-- counts = [{s, e}]: Start count to End count on this task (ms); no e = still counting
alter table public.entries add column if not exists counts jsonb;
-- kind = what an entry logged during a count was: note, done, distracted, unexpected or break
alter table public.entries add column if not exists kind text;
alter table public.entries enable row level security;
drop policy if exists "own rows" on public.entries;
create policy "own rows" on public.entries for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.entries to authenticated;
create index if not exists entries_user_synced on public.entries (user_id, synced_at);

-- Keep the newest change if two devices edit the same entry, and stamp sync time.
create or replace function public.entries_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.u < old.u then return null; end if;
  new.synced_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists entries_guard on public.entries;
create trigger entries_guard before insert or update on public.entries
  for each row execute function public.entries_guard();
