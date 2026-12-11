-- Redundancy: (1) every save keeps a version in public.history, (2) daily zip of everything in the private `backups` bucket.

-- 1. Version history -------------------------------------------------------
create table if not exists public.history (
  id bigserial primary key,
  table_name text not null,
  row_id text not null,
  project_id text,            -- script id the row belongs to (for filtering)
  op text not null,           -- INSERT | UPDATE | DELETE
  data jsonb not null,        -- full row as it was saved (or as it was before delete)
  created_at timestamptz not null default now()
);
create index if not exists history_row_idx on public.history (table_name, row_id, created_at desc);
create index if not exists history_project_idx on public.history (project_id, created_at desc);
alter table public.history enable row level security;
-- Read-only for the app (login is bypassed for now). Nobody but the trigger/service role can write or delete.
drop policy if exists "temp anon read history" on public.history;
create policy "temp anon read history" on public.history for select to anon, authenticated using (true);

create or replace function public.capture_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  rid text := coalesce(rec->>'id', rec->>'script_id');
  pid text := case when tg_table_name = 'scripts' then rec->>'id' else rec->>'script_id' end;
  last_id bigint;
begin
  -- Autosaves fire often: within 2 minutes, keep updating the latest version instead of adding a new one.
  if tg_op = 'UPDATE' then
    select id into last_id from public.history
     where table_name = tg_table_name and row_id = rid and op = 'UPDATE' and created_at > now() - interval '2 minutes'
       and id = (select max(id) from public.history where table_name = tg_table_name and row_id = rid)
     limit 1;
    if last_id is not null then
      update public.history set data = rec where id = last_id;
      return null;
    end if;
  end if;
  insert into public.history (table_name, row_id, project_id, op, data) values (tg_table_name, rid, pid, tg_op, rec);
  return null;
end $$;

do $$ declare t text; begin
  foreach t in array array['scripts','comments','timelines','reference_clips','team_members'] loop
    execute format('drop trigger if exists keep_history on public.%I', t);
    execute format('create trigger keep_history after insert or update or delete on public.%I for each row execute function public.capture_history()', t);
  end loop;
end $$;

-- Seed: one version of everything that exists today.
insert into public.history (table_name, row_id, project_id, op, data)
select 'scripts', id::text, id::text, 'SNAPSHOT', to_jsonb(s) from public.scripts s
union all select 'comments', id::text, script_id::text, 'SNAPSHOT', to_jsonb(c) from public.comments c
union all select 'timelines', script_id::text, script_id::text, 'SNAPSHOT', to_jsonb(t) from public.timelines t
union all select 'reference_clips', id::text, null, 'SNAPSHOT', to_jsonb(r) from public.reference_clips r
union all select 'team_members', id::text, null, 'SNAPSHOT', to_jsonb(m) from public.team_members m;

-- 2. Zip backups bucket ----------------------------------------------------
insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do nothing;
drop policy if exists "temp anon read backups" on storage.objects;
create policy "temp anon read backups" on storage.objects for select to anon, authenticated using (bucket_id = 'backups');
-- (no insert/update/delete policy: only the backup function, using the service role, can write)
