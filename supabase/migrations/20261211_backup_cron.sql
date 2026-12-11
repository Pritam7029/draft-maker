-- Daily full zip backup at 02:00 IST (20:30 UTC) via the `backup` edge function.
-- Needs a Vault secret named `backup_anon_key` holding the project's anon/publishable key:
--   select vault.create_secret('<anon key>', 'backup_anon_key');
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('daily-backup') where exists (select 1 from cron.job where jobname = 'daily-backup');
select cron.schedule('daily-backup', '30 20 * * *', $$
  select net.http_post(
    url := 'https://iemshfpfncitotmujnus.supabase.co/functions/v1/backup',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'backup_anon_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$$);
