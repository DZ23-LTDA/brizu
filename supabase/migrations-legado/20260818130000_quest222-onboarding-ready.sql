-- ============================================================
-- quest222 — ONBOARDING server-side (§18) + READY_TO_RECEIVE_BOOKINGS (§19)
-- + contexto BOOKING_CONFLICT (§17) + timezone do tenant (§16 input).
-- Estado do wizard vive no banco; browser storage nunca é autoridade.
-- ============================================================

-- §16: disponibilidade authoritative precisa do timezone da loja.
alter table public.shops
  add column if not exists timezone text not null default 'America/Sao_Paulo';
-- §19: toggle explícito de aceite de bookings públicos (booking enabled).
alter table public.shops
  add column if not exists bookings_enabled boolean not null default true;

-- §18: estado do wizard de onboarding (server-side).
create table if not exists public.shop_onboarding_state (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  current_step text not null default 'business',
  completed_steps jsonb not null default '[]'::jsonb,
  integrations_state jsonb not null default '{}'::jsonb,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (current_step in (
    'business','segments','services','professionals','schedule',
    'public_booking','slug','integrations','completion'
  ))
);

alter table public.shop_onboarding_state enable row level security;
drop policy if exists "sos: members read" on public.shop_onboarding_state;
create policy "sos: members read" on public.shop_onboarding_state
  for select using (public.is_shop_member(shop_id, auth.uid()));
drop policy if exists "sos: owner write" on public.shop_onboarding_state;
create policy "sos: owner write" on public.shop_onboarding_state
  for all using (public.is_shop_owner(shop_id, auth.uid()))
  with check (public.is_shop_owner(shop_id, auth.uid()));

-- §19: READY_TO_RECEIVE_BOOKINGS — servidor é autoridade.
-- Regra: business configurado + >=1 serviço público ativo + >=1 profissional
-- ativo + schedule válido (business_hours ou jornada regular) + booking enabled
-- + slug válido. Integrações opcionais (Google/WhatsApp) NÃO bloqueiam.
create or replace function public.shop_ready_for_bookings(_shop_id uuid)
returns table (ready boolean, missing text[])
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_missing text[] := '{}';
  v_name text; v_slug text; v_bh jsonb; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
begin
  select s.name, s.slug, s.business_hours, s.plan_status, s.bookings_enabled
    into v_name, v_slug, v_bh, v_plan_status, v_bookings_enabled
  from public.shops s where s.id = _shop_id;

  if not found then
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; return next; return;
  end if;

  if v_name is null or length(trim(v_name)) < 2 then
    v_missing := array_append(v_missing, 'business_not_configured');
  end if;
  if v_plan_status <> 'active' then
    v_missing := array_append(v_missing, 'plan_not_active');
  end if;
  if not coalesce(v_bookings_enabled, false) then
    v_missing := array_append(v_missing, 'bookings_disabled');
  end if;
  if v_slug is null or v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' then
    v_missing := array_append(v_missing, 'invalid_slug');
  end if;
  if not exists (
    select 1 from public.services sv
    where sv.shop_id = _shop_id and sv.active = true and sv.public_visible = true
  ) then
    v_missing := array_append(v_missing, 'no_public_active_service');
  end if;
  if not exists (
    select 1 from public.professionals p
    where p.shop_id = _shop_id and p.active = true
  ) then
    v_missing := array_append(v_missing, 'no_active_professional');
  end if;
  -- schedule válido: business_hours preenchido OU >=1 entrada de jornada regular
  if (v_bh is null or v_bh = '{}'::jsonb)
     and not exists (
       select 1 from public.professional_regular_schedule r
       join public.professionals p on p.id = r.professional_id
       where p.shop_id = _shop_id and p.active = true
     ) then
    v_missing := array_append(v_missing, 'no_valid_schedule');
  end if;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; return next;
end;
$$;

revoke all on function public.shop_ready_for_bookings(uuid) from public, anon, authenticated;
grant execute on function public.shop_ready_for_bookings(uuid) to service_role;

-- Verificação embutida.
do $$
begin
  if to_regclass('public.shop_onboarding_state') is null
     or to_regprocedure('public.shop_ready_for_bookings(uuid)') is null then
    raise exception 'quest222 verification failed';
  end if;
end;
$$;
