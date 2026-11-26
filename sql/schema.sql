-- fbb-rankings: the database behind the hosted app. Paste all of this into
-- Supabase > SQL Editor and press Run. Safe to run again.
--
-- profiles: one username per login (the part of its email before the @).
-- ranks:    one saved list per login per pool (the same ordered ids the app
--           already saves: player ids and tier breaks).
-- Anyone logged in can read every list (that is what Compare shows); only the
-- owner can add or change theirs. Logged-out visitors can read nothing.

create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  username   text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.ranks (
  user_id    uuid not null references auth.users (id) on delete cascade,
  pool       text not null,
  order_ids  jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, pool)
);

alter table public.profiles enable row level security;
alter table public.ranks    enable row level security;

revoke all on public.profiles, public.ranks from anon;
grant select                 on public.profiles to authenticated;
grant select, insert, update on public.ranks    to authenticated;

drop policy if exists "logged-in users see every username" on public.profiles;
create policy "logged-in users see every username" on public.profiles
  for select to authenticated using (true);

drop policy if exists "logged-in users see every list" on public.ranks;
create policy "logged-in users see every list" on public.ranks
  for select to authenticated using (true);

drop policy if exists "you add only your own lists" on public.ranks;
create policy "you add only your own lists" on public.ranks
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "you change only your own lists" on public.ranks;
create policy "you change only your own lists" on public.ranks
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Every new login gets its username automatically.
create or replace function public.tr_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, username)
  values (new.id, lower(split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists tr_on_auth_user_created on auth.users;
create trigger tr_on_auth_user_created
  after insert on auth.users
  for each row execute function public.tr_new_user();

-- Logins made before this ran.
insert into public.profiles (id, username)
select id, lower(split_part(email, '@', 1)) from auth.users
on conflict (id) do nothing;

-- Live updates: Compare refreshes the moment the other person saves.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ranks') then
    alter publication supabase_realtime add table public.ranks;
  end if;
end $$;
