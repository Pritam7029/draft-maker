-- Script versions: a version is its own `scripts` row, so it has its own text, comments, timeline and history.
-- Version 1 is the project itself (parent_id is null); later versions point at it.
alter table public.scripts
  add column if not exists parent_id uuid references public.scripts(id) on delete cascade,
  add column if not exists version_no int not null default 1;
create unique index if not exists scripts_version_idx on public.scripts ((coalesce(parent_id, id)), version_no);
create index if not exists scripts_parent_idx on public.scripts (parent_id);

/** Copy a version (text, comments, timeline) into the next version number. The source is not changed. */
create or replace function public.save_as_version(source_id uuid) returns public.scripts
language plpgsql security invoker set search_path = public as $$
declare
  src public.scripts;
  res public.scripts;
  root uuid;
  new_id uuid := gen_random_uuid();
  ids jsonb := '{}';   -- old comment id -> new comment id
  new_html text;
  c record;
begin
  select coalesce(parent_id, id) into root from scripts where id = source_id;
  if root is null then raise exception 'Script not found'; end if;
  perform 1 from scripts where id = root for update;  -- one new version at a time per project
  select * into src from scripts where id = source_id;

  -- Comments get new ids in the copy, so the marks in its text must point at those
  new_html := src.html;
  for c in select id, gen_random_uuid() as copy_id from comments where script_id = source_id loop
    ids := ids || jsonb_build_object(c.id::text, c.copy_id);
    new_html := replace(new_html, c.id::text, c.copy_id::text);
  end loop;

  -- Whole rows are copied, so columns added later come along too
  insert into scripts select (jsonb_populate_record(src, jsonb_build_object(
    'id', new_id, 'parent_id', root, 'html', new_html, 'created_at', now(), 'updated_at', now(),
    'version_no', (select max(version_no) + 1 from scripts where id = root or parent_id = root)))).*
    returning * into res;
  insert into comments select (jsonb_populate_record(m, jsonb_build_object('id', ids->>(m.id::text), 'script_id', new_id))).*
    from comments m where m.script_id = source_id;
  insert into timelines select (jsonb_populate_record(t, jsonb_build_object('script_id', new_id, 'updated_at', now()))).*
    from timelines t where t.script_id = source_id;
  return res;
end $$;
