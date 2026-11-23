-- ============================================================
-- quest220 — PROFESSIONALS CORE (§8)
-- Service assignment, regular schedule e schedule exceptions
-- como objetos de primeira classe, RLS tenant-scoped.
-- Professional ≠ User: user_id segue NULLABLE, sem criação de conta.
-- Preservação de histórico: nada aqui cascade-deleteia dados históricos.
-- ============================================================

-- 1) Service assignment: quais serviços cada profissional realiza.
create table if not exists public.professional_services (
  professional_id uuid not null references public.professionals(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (professional_id, service_id)
);
create index if not exists professional_services_shop_idx
  on public.professional_services (shop_id);

-- Garantia de integridade multi-tenant: profissional e serviço devem ser da mesma loja.
drop trigger if exists trg_professional_services_same_shop on public.professional_services;
create function public.check_professional_service_same_shop()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_prof_shop uuid;
  v_svc_shop uuid;
begin
  select shop_id into v_prof_shop from public.professionals where id = new.professional_id;
  select shop_id into v_svc_shop from public.services where id = new.service_id;
  if v_prof_shop is null or v_svc_shop is null or v_prof_shop <> v_svc_shop or v_prof_shop <> new.shop_id then
    raise exception 'cross_tenant_assignment';
  end if;
  return new;
end;
$$;
create trigger trg_professional_services_same_shop
  before insert or update on public.professional_services
  for each row execute function public.check_professional_service_same_shop();

-- 2) Jornada regular semanal (inputs de disponibilidade §8).
create table if not exists public.professional_regular_schedule (
  id uuid primary key default gen_random_uuid(),
  professional_id uuid not null references public.professionals(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  weekday integer not null check (weekday between 0 and 6), -- 0=domingo .. 6=sábado
  start_time time not null,
  end_time time not null,
  check (end_time > start_time),
  unique (professional_id, weekday)
);
create index if not exists professional_regular_schedule_shop_idx
  on public.professional_regular_schedule (shop_id);

-- 3) Exceções de agenda (férias, folgas, horário especial num dia concreto).
create table if not exists public.professional_schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  professional_id uuid not null references public.professionals(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  exception_date date not null,
  exception_type text not null check (exception_type in ('day_off', 'custom_hours')),
  start_time time,
  end_time time,
  reason text,
  created_at timestamptz not null default now(),
  unique (professional_id, exception_date),
  check (
    exception_type = 'day_off'
    or (start_time is not null and end_time is not null and end_time > start_time)
  )
);
create index if not exists professional_schedule_exceptions_shop_idx
  on public.professional_schedule_exceptions (shop_id);

-- 4) RLS: leitura para membros do tenant; escrita para owner/admin do tenant.
alter table public.professional_services enable row level security;
alter table public.professional_regular_schedule enable row level security;
alter table public.professional_schedule_exceptions enable row level security;

drop policy if exists "ps: members read" on public.professional_services;
create policy "ps: members read" on public.professional_services
  for select using (public.is_shop_member(shop_id, auth.uid()));
drop policy if exists "ps: owner write" on public.professional_services;
create policy "ps: owner write" on public.professional_services
  for all using (public.is_shop_owner(shop_id, auth.uid()))
  with check (public.is_shop_owner(shop_id, auth.uid()));

drop policy if exists "prs: members read" on public.professional_regular_schedule;
create policy "prs: members read" on public.professional_regular_schedule
  for select using (public.is_shop_member(shop_id, auth.uid()));
drop policy if exists "prs: owner write" on public.professional_regular_schedule;
create policy "prs: owner write" on public.professional_regular_schedule
  for all using (public.is_shop_owner(shop_id, auth.uid()))
  with check (public.is_shop_owner(shop_id, auth.uid()));

drop policy if exists "pse: members read" on public.professional_schedule_exceptions;
create policy "pse: members read" on public.professional_schedule_exceptions
  for select using (public.is_shop_member(shop_id, auth.uid()));
drop policy if exists "pse: owner write" on public.professional_schedule_exceptions;
create policy "pse: owner write" on public.professional_schedule_exceptions
  for all using (public.is_shop_owner(shop_id, auth.uid()))
  with check (public.is_shop_owner(shop_id, auth.uid()));

-- 5) Verificação embutida (roda no apply): objetos presentes.
do $$
begin
  if to_regclass('public.professional_services') is null
     or to_regclass('public.professional_regular_schedule') is null
     or to_regclass('public.professional_schedule_exceptions') is null then
    raise exception 'quest220 verification failed: missing tables';
  end if;
end;
$$;
