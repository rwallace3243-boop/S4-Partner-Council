-- Synergies4 Partner Advisory Council: database setup.
-- Run this once in the Supabase SQL editor.

-- 1. People. One row per sign-in. Role decides what they can reach.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('member','partner','owner')),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

-- Anyone signing in with a synergies4.com address is a partner. Everyone else is a member.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, case when lower(new.email) like '%@synergies4.com' then 'partner' else 'member' end)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.profiles where id = auth.uid()), 'visitor')
$$;
create or replace function public.is_partner() returns boolean
language sql stable as $$ select public.my_role() in ('partner','owner') $$;

drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_partner());

-- 2. Records. Every stored thing is one row: a collection name, an id, and the data.
--    Collections: knowledge, votes, guests, requests, trending, pf, history, members, mq.
create table if not exists public.docs (
  col text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  uid uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (col, id)
);
create index if not exists docs_col_idx on public.docs (col, updated_at desc);
alter table public.docs enable row level security;

-- Who can read what.
drop policy if exists "docs read" on public.docs;
create policy "docs read" on public.docs for select to authenticated using (
  case
    when col in ('pf','history') then public.is_partner()                    -- Partners Only room and the event log
    when col in ('members','requests','mq') then uid = auth.uid() or public.is_partner()  -- a member sees only their own (others' questions reach members only through the sanitized archive)
    when col = 'me' then uid = auth.uid()                                     -- private profile and resume text: the owner only
    else true                                                                 -- twin knowledge, member questions, votes, guests, trending
  end
);

-- Who can add what.
drop policy if exists "docs insert" on public.docs;
create policy "docs insert" on public.docs for insert to authenticated with check (
  uid = auth.uid() and case
    when col in ('pf','knowledge','guests','trending') then public.is_partner()
    when col in ('members','me') then id = 'u_' || auth.uid()::text
    when col in ('history','mq','votes','requests','archive') then true
    else false
  end
);

-- Who can change what.
drop policy if exists "docs update" on public.docs;
create policy "docs update" on public.docs for update to authenticated using (
  case
    when col in ('pf','knowledge','guests','trending','mq','archive') then public.is_partner() or (col = 'mq' and uid = auth.uid())
    when col in ('members','votes','me') then uid = auth.uid()
    else false                                                                -- history is append-only
  end
);

drop policy if exists "docs delete" on public.docs;
create policy "docs delete" on public.docs for delete to authenticated using (
  (col in ('pf','knowledge','guests','archive') and public.is_partner()) or (col = 'me' and uid = auth.uid())
);

-- Live updates in the browser.
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- 3. Daily usage counter for the Claude calls (only the server can touch it).
create table if not exists public.usage (
  uid uuid not null,
  day date not null,
  n integer not null default 0,
  primary key (uid, day)
);
alter table public.usage enable row level security;

create or replace function public.bump_usage(p_uid uuid, p_day date) returns integer
language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  insert into public.usage (uid, day, n) values (p_uid, p_day, 1)
  on conflict (uid, day) do update set n = public.usage.n + 1
  returning n into v;
  return v;
end $$;
revoke all on function public.bump_usage(uuid, date) from public, anon, authenticated;

-- 4. After your own first sign-in, make yourself the owner (replace the address):
--    update public.profiles set role = 'owner' where email = 'you@synergies4.com';

-- 3. Private files. Each person's resume sits in a folder named after their own account id.
insert into storage.buckets (id, name, public) values ('resumes', 'resumes', false) on conflict (id) do nothing;
drop policy if exists "resumes read own" on storage.objects;
create policy "resumes read own" on storage.objects for select to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "resumes add own" on storage.objects;
create policy "resumes add own" on storage.objects for insert to authenticated
  with check (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "resumes change own" on storage.objects;
create policy "resumes change own" on storage.objects for update to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "resumes remove own" on storage.objects;
create policy "resumes remove own" on storage.objects for delete to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);
