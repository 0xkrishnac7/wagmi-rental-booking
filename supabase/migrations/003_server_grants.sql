-- The project doesn't auto-grant API access to new tables (safer). Give the server role
-- (used only by the Edge Functions) what it needs. The public anon key gets nothing.
grant usage on schema public to service_role;
grant select, insert, update on public.rental_bookings to service_role;
grant select on public.rental_settings to service_role;
revoke all on public.rental_bookings, public.rental_settings, public.rental_bookings_staff from anon, authenticated;
