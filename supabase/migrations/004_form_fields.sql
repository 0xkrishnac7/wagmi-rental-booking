-- Fields from the Google Form + pick-up/delivery, and a private bucket for selfies / address proofs.
alter table public.rental_bookings
  add column if not exists alt_contact_name   text,
  add column if not exists alt_contact_phone  text,
  add column if not exists address            text,
  add column if not exists pincode            text,
  add column if not exists handover           text not null default 'self'
                           check (handover in ('self','deliver','collect','both')),
  add column if not exists delivery_fee_inr   int not null default 0,
  add column if not exists extra_games_note   text,
  add column if not exists selfie_path        text,
  add column if not exists address_proof_path text,
  add column if not exists declared_at        timestamptz;

-- Private storage for the selfie and address proof. Only the server (service role) can read/write.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rental-docs', 'rental-docs', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;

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
       address, pincode, id_address, id_dob,
       extra_controllers, extra_games, extra_games_note,
       rent_inr, addons_inr, delivery_fee_inr, deposit_inr, total_inr,
       selfie_path, address_proof_path,
       razorpay_payment_id, paid_at at time zone 'Asia/Kolkata' as paid_ist,
       deposit_refunded_inr, staff_notes, created_at
from public.rental_bookings
order by created_at desc;
revoke all on public.rental_bookings_staff from anon, authenticated;
