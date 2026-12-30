-- Run AFTER the Instagram token is saved: checks the inbox every 2 minutes as a backup to Meta's webhook.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('ig-bot-poll') where exists (select 1 from cron.job where jobname = 'ig-bot-poll');
select cron.schedule('ig-bot-poll', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://ipintcyoncyxthwvhrwi.supabase.co/functions/v1/ig-bot?poll=1',
    headers := jsonb_build_object('content-type', 'application/json',
                                  'x-bot-key', (select value from public.ig_bot_config where key = 'cron_key')),
    body := '{}'::jsonb, timeout_milliseconds := 30000)
$$);
