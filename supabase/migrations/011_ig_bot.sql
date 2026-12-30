-- Instagram DM bot: what it saw and did, per-person reply times, and its private config.
create table if not exists public.ig_bot_log (
  mid          text primary key,          -- Instagram message id (dedupe)
  created_at   timestamptz not null default now(),
  sender       text,                      -- Instagram-scoped id of the customer
  text         text,
  via          text,                      -- webhook | poll
  intent       text,                      -- rental | mixed | cafe | unclear
  rental_score int, cafe_score int,
  ad_id        text,
  action       text,                      -- replied | left_for_team | skipped_* | send_failed
  reply_mid    text,
  error        text
);
create index if not exists ig_bot_log_reply_mid on public.ig_bot_log (reply_mid);

create table if not exists public.ig_bot_contacts (
  igsid                text primary key,
  last_bot_reply_at    timestamptz,
  last_human_reply_at  timestamptz
);

create table if not exists public.ig_bot_config (key text primary key, value text not null);
-- Random key the 2-minute inbox check uses to call the bot (made here, never typed or shown anywhere).
insert into public.ig_bot_config (key, value)
values ('cron_key', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (key) do nothing;

alter table public.ig_bot_log      enable row level security;
alter table public.ig_bot_contacts enable row level security;
alter table public.ig_bot_config   enable row level security;
revoke all on public.ig_bot_log, public.ig_bot_contacts, public.ig_bot_config from anon, authenticated;
grant all on public.ig_bot_log, public.ig_bot_contacts, public.ig_bot_config to service_role;

-- Readable log for staff: newest first, in India time.
create or replace view public.ig_bot_recent with (security_invoker = true) as
select created_at at time zone 'Asia/Kolkata' as at_ist, action, intent, text, via, ad_id, error
from public.ig_bot_log order by created_at desc;
revoke all on public.ig_bot_recent from anon, authenticated;
