-- ElevenLabs narration: private audio cache plus a log of wrong passcodes (for the retry limit).
-- RLS is on with no policies, and the bucket has none either: only the `narrate` edge function can reach them.
create table if not exists public.narration_audio (
  key text primary key, -- sha256 of model, voice and text
  path text not null,
  dur double precision not null,
  chars integer not null,
  created_at timestamptz not null default now()
);
create table if not exists public.narration_attempts (
  id bigint generated always as identity primary key,
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists narration_attempts_ip_at on public.narration_attempts (ip, at);
alter table public.narration_audio enable row level security;
alter table public.narration_attempts enable row level security;
revoke all on public.narration_audio, public.narration_attempts from anon, authenticated;
insert into storage.buckets (id, name, public) values ('narration', 'narration', false) on conflict (id) do nothing;
