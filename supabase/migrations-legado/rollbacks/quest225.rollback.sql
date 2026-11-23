-- ============================================================
-- quest225 ROLLBACK — FINANCE PLATAFORMA §30 + AUDIT LOG §46
-- Remove exatamente o que a migration cria (idempotente).
-- ============================================================

drop function if exists public.request_refund(uuid, uuid, integer, text, text);

drop table if exists public.payment_settlements;
drop table if exists public.payment_refunds;
drop table if exists public.financial_ledger_entries;
drop table if exists public.payment_provider_events;
drop table if exists public.audit_logs;

-- guard_immutable é compartilhada com a quest224: só remove se a quest224
-- não estiver mais aplicada (nenhum trigger restante a referencia).
do $$
begin
  if not exists (
    select 1 from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    where p.proname = 'guard_immutable'
  ) then
    drop function if exists public.guard_immutable();
  end if;
end;
$$;

-- Verificação: nenhuma das 5 tabelas pode existir após o rollback.
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public'
      and table_name in (
        'audit_logs','payment_provider_events','financial_ledger_entries',
        'payment_refunds','payment_settlements'
      )
  ) then
    raise exception 'quest225 rollback incomplete: tables still exist';
  end if;
end;
$$;
