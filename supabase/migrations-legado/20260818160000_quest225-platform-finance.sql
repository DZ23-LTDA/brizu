-- ============================================================
-- quest225 — FINANCE PLATAFORMA §30 + AUDIT LOG §46
-- Separação explícita entre:
--   1) payment provider events (raw, imutável, dedup) e
--   2) financial ledger (fonte da verdade contábil, append-only).
-- Completa receivables/refunds/settlements sem duplicar finance_entries
-- (revenues/expenses/cash flow já cobertos pela FASE anterior).
-- ============================================================

-- ---------------- AUDIT LOG §46 (append-only) ----------------
-- Refunds, correções de estoque, mudanças de papel, consent etc.
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  actor_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_shop_idx
  on public.audit_logs (shop_id, created_at desc);

-- ---------------- PROVIDER EVENTS §30/§44 ----------------
-- Eventos brutos de providers de pagamento (stripe/woovi/mercadopago...).
-- Dedup por (provider, event_id); processado por webhook/reconciliação.
-- Somente service role escreve (webhooks); tenant lê via RLS.
create table if not exists public.payment_provider_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text,
  shop_id uuid references public.shops(id) on delete set null,
  raw_payload jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_status text not null default 'received'
    check (processing_status in ('received','processed','skipped','failed')),
  processing_error text,
  unique (provider, event_id)
);
create index if not exists payment_provider_events_shop_idx
  on public.payment_provider_events (shop_id, received_at desc);

-- ---------------- FINANCIAL LEDGER §30 (append-only) ----------------
-- Fonte da verdade contábil: cada movimento é uma linha nova e imutável.
-- Nunca confundir com eventos de provider (tabela acima).
create table if not exists public.financial_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  entry_type text not null check (entry_type in (
    'income','expense','refund','settlement','fee','commission','adjustment')),
  amount_cents integer not null check (amount_cents <> 0),
  currency text not null default 'BRL',
  source_table text,
  source_id uuid,
  description text,
  recorded_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists financial_ledger_entries_shop_idx
  on public.financial_ledger_entries (shop_id, created_at desc);

-- ---------------- REFUNDS §30 ----------------
-- Linha única por estorno; imutável após criada (append-only via trigger).
create table if not exists public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  provider text not null default 'manual',
  amount_cents integer not null check (amount_cents > 0),
  reason text,
  status text not null default 'requested'
    check (status in ('requested','processed','failed')),
  requested_by uuid,
  processed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists payment_refunds_shop_idx
  on public.payment_refunds (shop_id, created_at desc);

-- ---------------- SETTLEMENTS §30 ----------------
-- Liquidações de provider: bruto, taxa e líquido por repasse.
create table if not exists public.payment_settlements (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  provider text not null,
  provider_reference text,
  gross_cents integer not null check (gross_cents >= 0),
  fee_cents integer not null default 0 check (fee_cents >= 0),
  net_cents integer not null,
  settled_at date not null default current_date,
  created_at timestamptz not null default now(),
  unique (provider, provider_reference)
);
create index if not exists payment_settlements_shop_idx
  on public.payment_settlements (shop_id, settled_at desc);

-- ---------------- GUARD: ledger/refunds append-only ----------------
create or replace function public.guard_immutable() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'immutable record: % on %', tg_op, tg_table_name;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'financial_ledger_entries','payment_refunds','audit_logs'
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
    'audit_logs','payment_provider_events','financial_ledger_entries',
    'payment_refunds','payment_settlements'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || ': members read', t);
    execute format(
      'create policy %I on public.%I for select using (public.is_shop_member(shop_id, auth.uid()))',
      t || ': members read', t);
  end loop;
end;
$$;

-- Escrita de usuário apenas onde faz sentido:
-- - ledger: membros registram lançamentos (append; update/delete barrados
--   pelo trigger immutable_guard mesmo com policy de insert).
drop policy if exists "financial_ledger_entries: members insert" on public.financial_ledger_entries;
create policy "financial_ledger_entries: members insert" on public.financial_ledger_entries
  for insert with check (public.is_shop_member(shop_id, auth.uid()));

-- - refunds: membros SOLICITAM; transição de status é serviço backend
--   (RPC abaixo), nunca update direto do tenant.
drop policy if exists "payment_refunds: members insert" on public.payment_refunds;
create policy "payment_refunds: members insert" on public.payment_refunds
  for insert with check (public.is_shop_member(shop_id, auth.uid()));

-- audit_logs/provider_events/settlements: sem policy de escrita para
-- tenant — somente service role (webhooks/jobs/RPCs) escreve.

-- ---------------- RPC §30: request_refund (transacional) ----------------
-- Autoridade no servidor: valida valor, escreve o refund, lança linha de
-- ledger e registra auditoria (§46) — tudo em uma transação.
create or replace function public.request_refund(
  _shop_id uuid,
  _appointment_id uuid,
  _amount_cents integer,
  _reason text,
  _provider text default 'manual'
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  _refund_id uuid;
  _appt_shop uuid;
begin
  if _amount_cents is null or _amount_cents <= 0 then
    raise exception 'invalid_amount';
  end if;

  if _appointment_id is not null then
    select shop_id into _appt_shop
    from public.appointments where id = _appointment_id;
    if _appt_shop is null then
      raise exception 'appointment_not_found';
    end if;
    if _appt_shop <> _shop_id then
      raise exception 'appointment_tenant_mismatch';
    end if;
  end if;

  insert into public.payment_refunds
    (shop_id, appointment_id, provider, amount_cents, reason, status, requested_by)
  values
    (_shop_id, _appointment_id, _provider, _amount_cents, _reason, 'requested', auth.uid())
  returning id into _refund_id;

  insert into public.financial_ledger_entries
    (shop_id, entry_type, amount_cents, source_table, source_id, description, recorded_by)
  values
    (_shop_id, 'refund', -_amount_cents, 'payment_refunds', _refund_id, _reason, auth.uid());

  insert into public.audit_logs
    (shop_id, actor_id, action, entity_type, entity_id, metadata)
  values
    (_shop_id, auth.uid(), 'refund.requested', 'payment_refunds', _refund_id,
     jsonb_build_object('amount_cents', _amount_cents, 'provider', _provider));

  return _refund_id;
end;
$$;

revoke all on function public.request_refund(uuid, uuid, integer, text, text) from anon;
revoke all on function public.request_refund(uuid, uuid, integer, text, text) from public;
grant execute on function public.request_refund(uuid, uuid, integer, text, text) to authenticated;
grant execute on function public.request_refund(uuid, uuid, integer, text, text) to service_role;

-- ---------------- GRANTS ----------------
grant select on public.audit_logs to authenticated;
grant select, insert on public.payment_provider_events to authenticated;
grant select, insert on public.financial_ledger_entries to authenticated;
grant select, insert on public.payment_refunds to authenticated;
grant select on public.payment_settlements to authenticated;
grant all on public.audit_logs to service_role;
grant all on public.payment_provider_events to service_role;
grant all on public.financial_ledger_entries to service_role;
grant all on public.payment_refunds to service_role;
grant all on public.payment_settlements to service_role;
