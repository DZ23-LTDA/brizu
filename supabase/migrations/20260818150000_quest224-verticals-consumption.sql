-- ============================================================
-- quest224 — VERTICAIS BELEZA §22-25 + BEFORE/AFTER §26 + CONSENT §27
--            + CONSUMPTION §29
-- Histórico imutável (append-only), clone/reuse cria nova versão,
-- reutiliza Clients/Services/Inventory Core (nunca paralelos).
-- ============================================================

-- ---------------- §22 HAIR ----------------
create table if not exists public.hair_profiles (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  hair_type text, texture text, porosity text, density text,
  scalp_condition text,
  allergies jsonb not null default '[]'::jsonb,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, client_id)
);

-- Histórico químico: append-only (nunca editado/apagado).
create table if not exists public.chemical_history (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  performed_at timestamptz not null default now(),
  category text not null,
  product_name text not null,
  notes text,
  recorded_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists chemical_history_client_idx
  on public.chemical_history (client_id, performed_at desc);

-- Fórmulas de cor: versioning append-only; clone cria nova linha/version.
create table if not exists public.color_formulas (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  name text not null,
  components jsonb not null default '[]'::jsonb,
  notes text,
  version integer not null default 1 check (version >= 1),
  cloned_from uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (shop_id, client_id, name, version)
);

-- Retorno recomendado: integration com agenda (status mutável, resto auditado).
create table if not exists public.recommended_returns (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  recommended_for date not null,
  reason text,
  status text not null default 'recommended'
    check (status in ('recommended','scheduled','completed','ignored')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------- §23 AESTHETICS ----------------
create table if not exists public.aesthetic_anamnesis (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  answers jsonb not null default '{}'::jsonb,
  performed_by uuid,
  performed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.protocol_templates (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null,
  category text,
  steps jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.procedure_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  service_id uuid references public.services(id) on delete set null,
  professional_id uuid,
  protocol_template_id uuid references public.protocol_templates(id) on delete set null,
  session_number integer not null default 1 check (session_number >= 1),
  notes text,
  performed_at timestamptz not null default now(),
  recorded_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.protocol_executions (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  procedure_record_id uuid not null references public.procedure_records(id) on delete cascade,
  protocol_template_id uuid references public.protocol_templates(id) on delete set null,
  steps_completed jsonb not null default '[]'::jsonb,
  notes text,
  executed_by uuid,
  executed_at timestamptz not null default now()
);

-- ---------------- §27 CONSENT ----------------
-- Append-only: aceitação e revogação são linhas novas (audit trail).
-- Nunca inventar texto legal: document_reference/document_version apontam
-- para documento fornecido via backend/configuração.
create table if not exists public.client_consents (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  consent_type text not null
    check (consent_type in ('procedure','internal_photo','marketing')),
  document_reference text not null,
  document_version text not null,
  status text not null check (status in ('accepted','revoked')),
  accepted_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz,
  supersedes_id uuid references public.client_consents(id),
  actor_user_id uuid,
  notes text,
  created_at timestamptz not null default now(),
  check (
    (status = 'accepted' and accepted_at is not null and revoked_at is null)
    or (status = 'revoked' and revoked_at is not null)
  )
);
create index if not exists client_consents_lookup_idx
  on public.client_consents (shop_id, client_id, consent_type, created_at desc);

-- ---------------- §26 BEFORE/AFTER ----------------
-- Metadata de mídia privada; storage path gerado pelo servidor.
create table if not exists public.before_after_photos (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  procedure_record_id uuid references public.procedure_records(id) on delete set null,
  phase text not null check (phase in ('before','after')),
  storage_path text not null,
  mime_type text not null
    check (mime_type in ('image/jpeg','image/png','image/webp')),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  metadata jsonb not null default '{}'::jsonb,
  uploaded_by uuid,
  created_at timestamptz not null default now()
);

-- ---------------- §24 NAILS ----------------
create table if not exists public.nail_profiles (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  nail_condition text, shape text,
  allergies jsonb not null default '[]'::jsonb,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, client_id)
);

create table if not exists public.nail_service_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  service_id uuid references public.services(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  maintenance_due_at timestamptz,
  notes text,
  recorded_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.nail_extension_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  nail_service_record_id uuid references public.nail_service_records(id) on delete set null,
  extension_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  applied_at timestamptz not null default now(),
  recorded_by uuid,
  created_at timestamptz not null default now()
);

-- ---------------- §25 EYE ----------------
create table if not exists public.lash_profiles (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  lash_condition text,
  allergies jsonb not null default '[]'::jsonb,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, client_id)
);

-- Mappings históricos imutáveis; clone/reuse cria nova versão.
create table if not exists public.lash_mappings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  mapping jsonb not null default '{}'::jsonb,
  version integer not null default 1 check (version >= 1),
  cloned_from uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (shop_id, client_id, version)
);

create table if not exists public.lash_service_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  lash_mapping_id uuid references public.lash_mappings(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  notes text,
  recorded_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.brow_profiles (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  brow_condition text,
  allergies jsonb not null default '[]'::jsonb,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, client_id)
);

create table if not exists public.brow_mappings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  mapping jsonb not null default '{}'::jsonb,
  version integer not null default 1 check (version >= 1),
  cloned_from uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (shop_id, client_id, version)
);

create table if not exists public.brow_service_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  brow_mapping_id uuid references public.brow_mappings(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  notes text,
  recorded_by uuid,
  created_at timestamptz not null default now()
);

-- ---------------- §29 CONSUMPTION ----------------
create table if not exists public.service_consumption_templates (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  expected_quantity numeric(14,3) not null check (expected_quantity > 0),
  unit text not null default 'un',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, service_id, product_id)
);

-- Expected != Actual: expected copiado do template no momento, actual registrado.
-- Idempotente por (appointment, product).
create table if not exists public.actual_consumptions (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  template_id uuid references public.service_consumption_templates(id) on delete set null,
  expected_quantity numeric(14,3) not null,
  actual_quantity numeric(14,3) not null check (actual_quantity > 0),
  unit text not null default 'un',
  recorded_by uuid,
  created_at timestamptz not null default now(),
  unique (appointment_id, product_id)
);

-- ---------------- IMUTABILIDADE ----------------
create or replace function public.guard_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'IMMUTABLE_RECORD: % não permite update/delete', tg_table_name;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'chemical_history','color_formulas','aesthetic_anamnesis',
    'protocol_executions','client_consents','nail_service_records',
    'nail_extension_records','lash_mappings','lash_service_records',
    'brow_mappings','brow_service_records'
  ] loop
    execute format('drop trigger if exists %I on public.%I', 'immutable_guard_' || t, t);
    execute format(
      'create trigger %I before update or delete on public.%I for each row execute function public.guard_immutable()',
      'immutable_guard_' || t, t);
  end loop;
end;
$$;

-- ---------------- RLS (padrão tenant) ----------------
do $$
declare t text;
begin
  foreach t in array array[
    'hair_profiles','chemical_history','color_formulas','recommended_returns',
    'aesthetic_anamnesis','protocol_templates','procedure_records',
    'protocol_executions','client_consents','before_after_photos',
    'nail_profiles','nail_service_records','nail_extension_records',
    'lash_profiles','lash_mappings','lash_service_records',
    'brow_profiles','brow_mappings','brow_service_records',
    'service_consumption_templates','actual_consumptions'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || ': members read', t);
    execute format(
      'create policy %I on public.%I for select using (public.is_shop_member(shop_id, auth.uid()))',
      t || ': members read', t);
    execute format('drop policy if exists %I on public.%I', t || ': members write', t);
    execute format(
      'create policy %I on public.%I for all using (public.is_shop_member(shop_id, auth.uid())) with check (public.is_shop_member(shop_id, auth.uid()))',
      t || ': members write', t);
  end loop;
end;
$$;

-- ---------------- §26 STORAGE: bucket privado ----------------
insert into storage.buckets (id, name, public)
values ('before-after', 'before-after', false)
on conflict (id) do update set public = false;

-- Path = {shop_id}/{client_id}/{phase}/{file}; tenant via foldername[1].
drop policy if exists "before-after members read" on storage.objects;
create policy "before-after members read" on storage.objects
  for select using (
    bucket_id = 'before-after'
    and public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  );
drop policy if exists "before-after members write" on storage.objects;
create policy "before-after members write" on storage.objects
  for all using (
    bucket_id = 'before-after'
    and public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  ) with check (
    bucket_id = 'before-after'
    and public.is_shop_member(((storage.foldername(name))[1])::uuid, auth.uid())
  );

-- ---------------- §29 RPC: consumo transacional ----------------
-- Atendimento concluído dispara consumo real: atual + movimento de estoque
-- idempotentes; falha de qualquer item aborta tudo (transactional).
create or replace function public.apply_consumption_for_appointment(_appointment_id uuid)
returns table (consumptions_created integer, stock_movements_created integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_appt record;
  v_tpl record;
  v_cnt integer := 0;
  v_mov integer := 0;
  v_ins integer;
  v_shortfall numeric(14,3);
begin
  select id, shop_id, service_id, status::text as status
    into v_appt
  from public.appointments where id = _appointment_id for update;
  if not found then
    raise exception 'appointment_not_found';
  end if;
  if v_appt.status <> 'completed' then
    raise exception 'appointment_not_completed';
  end if;
  if v_appt.service_id is null then
    consumptions_created := 0; stock_movements_created := 0; return next; return;
  end if;

  -- Pré-validação: estoque suficiente para todos os itens (all-or-nothing).
  select coalesce(sum(greatest(t.expected_quantity - p.stock_qty, 0)), 0)
    into v_shortfall
  from public.service_consumption_templates t
  join public.products p on p.id = t.product_id
  where t.shop_id = v_appt.shop_id and t.service_id = v_appt.service_id
    and t.active = true;
  if v_shortfall > 0 then
    raise exception 'insufficient_stock';
  end if;

  for v_tpl in
    select t.id as tid, t.product_id, t.expected_quantity, t.unit
    from public.service_consumption_templates t
    where t.shop_id = v_appt.shop_id and t.service_id = v_appt.service_id
      and t.active = true
  loop
    insert into public.actual_consumptions
      (shop_id, appointment_id, product_id, template_id,
       expected_quantity, actual_quantity, unit)
    values
      (v_appt.shop_id, _appointment_id, v_tpl.product_id, v_tpl.tid,
       v_tpl.expected_quantity, v_tpl.expected_quantity, v_tpl.unit)
    on conflict (appointment_id, product_id) do update
      set actual_quantity = excluded.actual_quantity,
          expected_quantity = excluded.expected_quantity;
    get diagnostics v_ins = row_count;
    v_cnt := v_cnt + 1;

    perform m.movement_id from public.record_stock_movement(
      v_appt.shop_id, v_tpl.product_id, 'out', v_tpl.expected_quantity,
      'consumption:' || _appointment_id || ':' || v_tpl.product_id,
      'consumo automático do atendimento', null
    ) m;
    v_mov := v_mov + 1;
  end loop;

  consumptions_created := v_cnt;
  stock_movements_created := v_mov;
  return next;
end;
$$;

revoke all on function public.apply_consumption_for_appointment(uuid)
  from public, anon, authenticated;
grant execute on function public.apply_consumption_for_appointment(uuid)
  to service_role;

-- ---------------- Verificação embutida ----------------
do $$
begin
  if to_regclass('public.hair_profiles') is null
     or to_regclass('public.client_consents') is null
     or to_regclass('public.actual_consumptions') is null
     or to_regprocedure('public.apply_consumption_for_appointment(uuid)') is null
     or to_regprocedure('public.guard_immutable()') is null then
    raise exception 'quest224 verification failed';
  end if;
end;
$$;
