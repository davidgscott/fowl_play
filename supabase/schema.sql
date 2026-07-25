-- Fowl Play — leaderboard schema (run once in the Supabase SQL editor, or via
-- `supabase db push` / the MCP apply_migration tool).
--
-- Identity model: every player is an anonymous auth user. A `profiles` row (with
-- a display name) makes them a "guest" on the board; linking an email upgrades the
-- SAME auth user, so their user_id — and every score already posted under it —
-- carries over. No email/phone is ever stored here; that lives in auth.users.

-- ---------- tables ----------
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  verified     boolean not null default false,   -- true once an email/phone is confirmed
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.scores (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  score      int  not null check (score >= 0 and score < 1000000000),
  wave       int,
  allies     int,
  duration_s int,
  created_at timestamptz not null default now()
);
create index if not exists scores_score_desc on public.scores (score desc);
create index if not exists scores_user on public.scores (user_id);

-- ---------- leaderboard view (best row per named identity) ----------
create or replace view public.leaderboard
with (security_invoker = on) as
select distinct on (s.user_id)
       s.user_id, p.display_name, p.verified, s.score, s.wave, s.created_at
from public.scores s
join public.profiles p on p.id = s.user_id
where p.display_name is not null and p.display_name <> ''
order by s.user_id, s.score desc;
-- client queries: select * from leaderboard order by score desc limit 100;

-- ---------- row-level security ----------
alter table public.profiles enable row level security;
alter table public.scores   enable row level security;

drop policy if exists profiles_read   on public.profiles;
drop policy if exists profiles_insert  on public.profiles;
drop policy if exists profiles_update on public.profiles;
create policy profiles_read   on public.profiles for select using (true);
create policy profiles_insert on public.profiles for insert with check (auth.uid() = id);
create policy profiles_update on public.profiles for update using (auth.uid() = id);

drop policy if exists scores_read   on public.scores;
drop policy if exists scores_insert on public.scores;
create policy scores_read   on public.scores for select using (true);
create policy scores_insert on public.scores for insert with check (auth.uid() = user_id);
-- (no user UPDATE/DELETE on scores)

grant select on public.leaderboard to anon, authenticated;

-- NOTE (anti-cheat, v1): RLS guarantees a player can only insert rows for their
-- own user_id, but the score VALUE is client-submitted and therefore trusted.
-- Forward path: replace the direct insert with a `submit_score` security-definer
-- RPC / Edge Function that bounds-checks score against wave & duration.
