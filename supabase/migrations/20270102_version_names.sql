-- Version tabs can be renamed, and a new version can start blank.
alter table public.scripts add column if not exists version_name text; -- null = "Version <version_no>"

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
    'id', new_id, 'parent_id', root, 'html', new_html, 'created_at', now(), 'updated_at', now(), 'version_name', null,
    'version_no', (select max(version_no) + 1 from scripts where id = root or parent_id = root)))).*
    returning * into res;
  insert into comments select (jsonb_populate_record(m, jsonb_build_object('id', ids->>(m.id::text), 'script_id', new_id))).*
    from comments m where m.script_id = source_id;
  insert into timelines select (jsonb_populate_record(t, jsonb_build_object('script_id', new_id, 'updated_at', now()))).*
    from timelines t where t.script_id = source_id;
  return res;
end $$;

/** Add an empty version to the same project: no text, comments or timeline items. The footage list and project settings come along. */
create or replace function public.new_blank_version(source_id uuid) returns public.scripts
language plpgsql security invoker set search_path = public as $$
declare
  src public.scripts;
  res public.scripts;
  root uuid;
begin
  select coalesce(parent_id, id) into root from scripts where id = source_id;
  if root is null then raise exception 'Script not found'; end if;
  perform 1 from scripts where id = root for update;
  select * into src from scripts where id = source_id;
  insert into scripts select (jsonb_populate_record(src, jsonb_build_object(
    'id', gen_random_uuid(), 'parent_id', root, 'html', '<p></p>', 'file_path', null,
    'created_at', now(), 'updated_at', now(), 'version_name', null,
    'version_no', (select max(version_no) + 1 from scripts where id = root or parent_id = root)))).*
    returning * into res;
  insert into timelines select (jsonb_populate_record(t, jsonb_build_object('script_id', res.id, 'updated_at', now(),
    'data', (t.data - 'cues' - 'orderPending') || '{"video": [], "script": [], "refs": []}'))).*
    from timelines t where t.script_id = source_id;
  return res;
end $$;
