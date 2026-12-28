-- WAGMI Gaming: PS5 rental bookings.
-- Run this once in a NEW Supabase project (not the BYOB project).
-- Row Level Security is on with no policies, so the public/anon key cannot read or write
-- these tables at all. Only the Edge Functions (server side) can.

create table if not exists public.rental_bookings (
  id                   uuid primary key default gen_random_uuid(),
  ref                  text unique not null,              -- short code shown to customer, e.g. WG-7K3P9
  access_token         text not null,                     -- secret in the customer's booking link
  created_at           timestamptz not null default now(),
  status               text not null default 'kyc_pending'
                       check (status in ('kyc_pending','kyc_failed','verified','payment_pending',
                                         'paid','active','returned','cancelled')),

  -- what they booked
  plan_id              text not null,
  extra_controllers    int  not null default 0,
  extra_games          int  not null default 0,
  start_at             timestamptz not null,
  end_at               timestamptz not null,

  -- what they typed
  customer_name        text not null,
  phone                text not null,
  email                text,

  -- ID check (DigiLocker via Cashfree). No Aadhaar number and no PAN number are stored.
  kyc_attempts         int  not null default 0,
  kyc_verification_id  text,
  kyc_reference_id     bigint,
  kyc_status           text,          -- PENDING / AUTHENTICATED / EXPIRED / CONSENT_DENIED / reason
  kyc_checked_at       timestamptz,
  id_name              text,          -- name as on Aadhaar
  id_dob               text,
  id_gender            text,
  id_address           text,
  id_pincode           text,
  pan_verified         boolean,
  pan_name             text,

  -- money (whole rupees), worked out on the server from the rate card
  rent_inr             int,
  addons_inr           int,
  deposit_inr          int,
  total_inr            int,
  razorpay_order_id    text unique,
  order_created_at     timestamptz,
  razorpay_payment_id  text,
  paid_at              timestamptz,

  -- for staff
  deposit_refunded_inr int,
  staff_notes          text
);

create index if not exists rental_bookings_window on public.rental_bookings (status, start_at, end_at);
create index if not exists rental_bookings_phone  on public.rental_bookings (phone, created_at);

alter table public.rental_bookings enable row level security;

create table if not exists public.rental_settings (
  key   text primary key,
  value text not null
);
alter table public.rental_settings enable row level security;

insert into public.rental_settings (key, value) values
  ('rental_units',   '6'),      -- how many PS5s you rent out at the same time
  ('require_pan',    'false'),  -- 'true' = customer must also share PAN from DigiLocker
  ('kyc_daily_cap',  '40'),     -- max ID checks per day (each one costs money)
  ('bookings_open',  'true')    -- 'false' = page shows "bookings paused"
on conflict (key) do nothing;

-- Handy view for staff in the Table Editor: newest first, no secrets.
create or replace view public.rental_bookings_staff
with (security_invoker = true) as
select ref, status, plan_id, extra_controllers, extra_games,
       start_at at time zone 'Asia/Kolkata' as start_ist,
       end_at   at time zone 'Asia/Kolkata' as end_ist,
       coalesce(id_name, customer_name) as name, phone, email,
       pan_verified, id_address, total_inr, deposit_inr,
       razorpay_payment_id, paid_at at time zone 'Asia/Kolkata' as paid_ist,
       deposit_refunded_inr, staff_notes, created_at
from public.rental_bookings
order by created_at desc;
