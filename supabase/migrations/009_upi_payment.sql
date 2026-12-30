-- Pay by UPI QR: the customer uploads a payment screenshot, staff check it and set status = 'paid'.
alter table public.rental_bookings
  add column if not exists payment_proof_path   text,
  add column if not exists payment_submitted_at timestamptz;

alter table public.rental_bookings drop constraint if exists rental_bookings_status_check;
alter table public.rental_bookings add constraint rental_bookings_status_check
  check (status in ('kyc_pending','kyc_failed','verified','payment_pending','payment_submitted',
                    'paid','active','returned','cancelled'));

drop view if exists public.rental_bookings_staff;
create view public.rental_bookings_staff
with (security_invoker = true) as
select ref, status, plan_id,
       case handover when 'self' then 'Pick up at WAGMI' when 'deliver' then 'Deliver (they return)'
                     when 'collect' then 'They pick up (we collect)' else 'Deliver + collect' end as handover,
       start_at at time zone 'Asia/Kolkata' as start_ist,
       end_at   at time zone 'Asia/Kolkata' as end_ist,
       coalesce(id_name, customer_name) as name, customer_name as name_typed, id_name_match,
       phone, id_phone_match, alt_contact_name, alt_contact_phone, email,
       address, pincode, id_address, id_address_match, id_address_score, id_pincode_match, id_dob,
       extra_games_note as games, extra_controllers,
       rent_inr, addons_inr, games_inr, delivery_fee_inr, deposit_inr, total_inr,
       aadhaar_front_path, aadhaar_back_path, selfie_path as photo_path, address_proof_path,
       payment_proof_path, payment_submitted_at at time zone 'Asia/Kolkata' as payment_submitted_ist,
       razorpay_payment_id, paid_at at time zone 'Asia/Kolkata' as paid_ist,
       terms_version, terms_accepted_at at time zone 'Asia/Kolkata' as terms_accepted_ist,
       deposit_refunded_inr, staff_notes, created_at
from public.rental_bookings
order by created_at desc;
revoke all on public.rental_bookings_staff from anon, authenticated;
