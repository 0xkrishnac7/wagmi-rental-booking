-- Every time the site refuses a booking attempt, one row: what was refused and why, plus a few facts
-- about the Aadhaar QR (its format version and size: never its content). The team gets a Telegram alert
-- when the same customer is refused twice within 30 minutes. Rows older than 30 days are deleted.
create table if not exists booking_issues (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  action      text not null,
  reason      text not null,
  phone       text,               -- 10 digits, so the team can call the customer
  name        text,
  qr_digits   int,
  qr_gzip     boolean,
  qr_version  text,
  qr_fields   int,
  user_agent  text,
  alerted     boolean not null default false
);
create index if not exists booking_issues_phone_at on booking_issues (phone, at desc);
alter table booking_issues enable row level security;   -- server key only, no public access

select cron.unschedule('booking-issues-cleanup') where exists (select 1 from cron.job where jobname = 'booking-issues-cleanup');
select cron.schedule('booking-issues-cleanup', '17 3 * * *', $$delete from booking_issues where at < now() - interval '30 days'$$);
