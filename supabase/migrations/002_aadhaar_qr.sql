-- Switch the ID check from DigiLocker (Cashfree) to the free Aadhaar Secure QR check.
alter table public.rental_bookings
  add column if not exists id_qr_signer   text,     -- which UIDAI certificate signed the QR
  add column if not exists id_phone_match boolean,  -- mobile registered with Aadhaar = phone typed? (null = QR has no mobile)
  add column if not exists id_name_match  boolean;  -- name typed matches name on Aadhaar?

delete from public.rental_settings where key in ('require_pan', 'kyc_daily_cap');

drop view if exists public.rental_bookings_staff;
create view public.rental_bookings_staff
with (security_invoker = true) as
select ref, status, plan_id, extra_controllers, extra_games,
       start_at at time zone 'Asia/Kolkata' as start_ist,
       end_at   at time zone 'Asia/Kolkata' as end_ist,
       coalesce(id_name, customer_name) as name, customer_name as name_typed,
       id_name_match, phone, id_phone_match, email, id_dob, id_address, total_inr, deposit_inr,
       razorpay_payment_id, paid_at at time zone 'Asia/Kolkata' as paid_ist,
       deposit_refunded_inr, staff_notes, created_at
from public.rental_bookings
order by created_at desc;
