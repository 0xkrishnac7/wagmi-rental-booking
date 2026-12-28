-- Automatic address check: pincode must match and >= 70% of the typed address words must be in the Aadhaar address.
alter table public.rental_bookings
  add column if not exists id_address_match boolean,
  add column if not exists id_address_score int,     -- % of typed address words found on the Aadhaar
  add column if not exists id_pincode_match boolean;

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
       extra_controllers, extra_games, extra_games_note,
       rent_inr, addons_inr, delivery_fee_inr, deposit_inr, total_inr,
       aadhaar_front_path, aadhaar_back_path, selfie_path as photo_path, address_proof_path,
       razorpay_payment_id, paid_at at time zone 'Asia/Kolkata' as paid_ist,
       deposit_refunded_inr, staff_notes, created_at
from public.rental_bookings
order by created_at desc;
revoke all on public.rental_bookings_staff from anon, authenticated;
