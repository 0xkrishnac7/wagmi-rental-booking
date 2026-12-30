-- Telegram team alerts: message id per booking (to update it), reminder time, and the bot's private keys.
alter table public.rental_bookings
  add column if not exists telegram_msg_id      bigint,
  add column if not exists telegram_reminded_at timestamptz;

create table if not exists public.app_config (key text primary key, value text not null);
alter table public.app_config enable row level security;
revoke all on public.app_config from anon, authenticated;
grant all on public.app_config to service_role;
-- Made here, never typed or shown: Telegram's webhook secret, and the key our scheduled jobs use.
insert into public.app_config (key, value) values
  ('tg_webhook_secret', encode(extensions.gen_random_bytes(24), 'hex')),
  ('tg_cron_key',       encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;
