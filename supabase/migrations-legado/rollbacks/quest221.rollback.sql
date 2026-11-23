-- Rollback quest221 — Services Core + Customer Core (§20-21)
drop index if exists public.services_shop_public_idx;
alter table public.services drop column if exists public_visible;
alter table public.services drop column if exists buffer_minutes;
