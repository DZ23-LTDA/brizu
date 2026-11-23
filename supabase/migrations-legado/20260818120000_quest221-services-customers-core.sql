-- ============================================================
-- quest221 — SERVICES CORE (§20) + CUSTOMER CORE (§21)
-- §20: uma única fonte de verdade; sem catálogos paralelos por vertical.
--      Adiciona buffer e visibilidade pública ao catálogo único `services`.
-- §21: clients já é o Customer Core único (dedup por shop+phone garantido
--      por clients_shop_id_phone_key). Sem duplicação de schema.
-- ============================================================

-- §20: buffer pós-serviço (minutos) e visibilidade no portal público.
alter table public.services
  add column if not exists buffer_minutes integer not null default 0
    check (buffer_minutes >= 0 and buffer_minutes <= 480);
alter table public.services
  add column if not exists public_visible boolean not null default true;

create index if not exists services_shop_public_idx
  on public.services (shop_id) where active = true and public_visible = true;

-- Verificação embutida.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='services'
      and column_name in ('buffer_minutes','public_visible')
    group by table_name having count(*) = 2
  ) then
    raise exception 'quest221 verification failed: services columns missing';
  end if;
end;
$$;
