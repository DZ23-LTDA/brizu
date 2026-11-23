-- Rollback quest220 — Professionals Core (§8)
drop policy if exists "pse: owner write" on public.professional_schedule_exceptions;
drop policy if exists "pse: members read" on public.professional_schedule_exceptions;
drop policy if exists "prs: owner write" on public.professional_regular_schedule;
drop policy if exists "prs: members read" on public.professional_regular_schedule;
drop policy if exists "ps: owner write" on public.professional_services;
drop policy if exists "ps: members read" on public.professional_services;
drop trigger if exists trg_professional_services_same_shop on public.professional_services;
drop function if exists public.check_professional_service_same_shop();
drop table if exists public.professional_schedule_exceptions;
drop table if exists public.professional_regular_schedule;
drop table if exists public.professional_services;
