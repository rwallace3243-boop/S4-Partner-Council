-- Run once in the Supabase SQL editor. Safe to run again.
-- Adds each person's private profile and resume storage.

-- Who can read what.
drop policy if exists "docs read" on public.docs;
create policy "docs read" on public.docs for select to authenticated using (
  case
    when col in ('pf','history') then public.is_partner()                    -- Partners Only room and the event log
    when col in ('members','requests') then uid = auth.uid() or public.is_partner()  -- a member sees only their own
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
    when col in ('history','mq','votes','requests') then true
    else false
  end
);

-- Who can change what.
drop policy if exists "docs update" on public.docs;
create policy "docs update" on public.docs for update to authenticated using (
  case
    when col in ('pf','knowledge','guests','trending','mq') then public.is_partner() or (col = 'mq' and uid = auth.uid())
    when col in ('members','votes','me') then uid = auth.uid()
    else false                                                                -- history is append-only
  end
);

drop policy if exists "docs delete" on public.docs;
create policy "docs delete" on public.docs for delete to authenticated using (
  (col in ('pf','knowledge','guests') and public.is_partner()) or (col = 'me' and uid = auth.uid())
);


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
