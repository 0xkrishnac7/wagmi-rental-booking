-- Run AFTER TELEGRAM_BOT_TOKEN is saved: connect the bot to Telegram, and remind the team every 10 minutes.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select net.http_post(
  url := 'https://ipintcyoncyxthwvhrwi.supabase.co/functions/v1/telegram-bot?setup=1',
  headers := jsonb_build_object('content-type', 'application/json', 'x-key', (select value from public.app_config where key = 'tg_cron_key')),
  body := '{}'::jsonb, timeout_milliseconds := 30000);
select cron.unschedule('tg-reminders') where exists (select 1 from cron.job where jobname = 'tg-reminders');
select cron.schedule('tg-reminders', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://ipintcyoncyxthwvhrwi.supabase.co/functions/v1/telegram-bot?reminders=1',
    headers := jsonb_build_object('content-type', 'application/json', 'x-key', (select value from public.app_config where key = 'tg_cron_key')),
    body := '{}'::jsonb, timeout_milliseconds := 30000)
$$);
