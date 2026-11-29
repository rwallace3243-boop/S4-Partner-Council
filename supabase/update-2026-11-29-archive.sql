-- One-time update for the Question archive (Build 47). Safe to run more than once.
-- 1. Adds the 'archive' store: any signed-in member can add a sanitized entry, everyone signed in can read it, partners can hide or remove entries.
-- 2. Members no longer read each other's original questions ('mq'). They see only their own; partners still see all.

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

select 'Question archive is ready' as result;
