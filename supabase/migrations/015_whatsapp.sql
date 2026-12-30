-- Automatic WhatsApp messages: when the confirmation and the return reminder went out.
alter table rental_bookings add column if not exists wa_confirmed_at timestamptz;
alter table rental_bookings add column if not exists wa_reminded_at timestamptz;
