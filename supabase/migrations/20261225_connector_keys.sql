-- Keys that let Claude's custom connector call the `mcp` edge function. Only the SHA-256 of a key is stored.
-- RLS is on with no policies: only the service role can read this table.
-- New key:  insert into public.connector_keys (label, key_hash) values ('Claude', encode(sha256('<key>'::bytea), 'hex'));
-- Turn off: update public.connector_keys set revoked_at = now() where label = 'Claude';
create table if not exists public.connector_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.connector_keys enable row level security;
revoke all on public.connector_keys from anon, authenticated;
