-- Rollback quest222 — Onboarding (§18) + READY_TO_RECEIVE_BOOKINGS (§19)
revoke all on function public.shop_ready_for_bookings(uuid) from public, anon, authenticated;
drop function if exists public.shop_ready_for_bookings(uuid);
drop policy if exists "sos: owner write" on public.shop_onboarding_state;
drop policy if exists "sos: members read" on public.shop_onboarding_state;
drop table if exists public.shop_onboarding_state;
alter table public.shops drop column if exists bookings_enabled;
alter table public.shops drop column if exists timezone;
