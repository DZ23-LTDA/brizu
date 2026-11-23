-- ============================================================
-- quest223 — INVENTORY CORE (§28): autoridade única de itens/estoque.
-- Balance NUNCA controlado pelo frontend; movimentação transacional,
-- auditada e idempotente. Quantidade decimal (ml/g/kg/l — §29).
-- ============================================================

-- §29: unidades decimais (ml, g, kg, l) exigem numeric.
-- v_low_stock depende das colunas: drop/recreate com a mesma definição.
drop view if exists public.v_low_stock;
alter table public.stock_movements
  alter column quantity type numeric(14,3) using quantity::numeric(14,3);
alter table public.products
  alter column stock_qty type numeric(14,3) using stock_qty::numeric(14,3);
alter table public.products
  alter column min_stock type numeric(14,3) using min_stock::numeric(14,3);

create view public.v_low_stock as
select p.id, p.shop_id, p.name, p.stock_qty, p.min_stock,
  case
    when p.stock_qty <= 0 then 'out_of_stock'::text
    when p.min_stock > 0 and p.stock_qty <= p.min_stock then 'low'::text
    else 'ok'::text
  end as alert_level
from public.products p
where p.active = true
  and (p.stock_qty <= coalesce(p.min_stock, 0) or p.stock_qty <= 0);

-- Idempotência de movimentação (escopo por tenant).
alter table public.stock_movements
  add column if not exists idempotency_key text;

-- Trigger legado de balance: _delta vira numeric para suportar ml/g/kg/l (§29).
create or replace function public.apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare _delta numeric(14,3);
begin
  if tg_op = 'INSERT' then
    _delta := case when new.kind = 'out' then -abs(new.quantity)
                   when new.kind = 'in'  then  abs(new.quantity)
                   else new.quantity end;
    update public.products
      set stock_qty = stock_qty + _delta, updated_at = now()
      where id = new.product_id;
  elsif tg_op = 'DELETE' then
    _delta := case when old.kind = 'out' then -abs(old.quantity)
                   when old.kind = 'in'  then  abs(old.quantity)
                   else old.quantity end;
    update public.products
      set stock_qty = stock_qty - _delta, updated_at = now()
      where id = old.product_id;
  end if;
  return coalesce(new, old);
end;
$$;

create unique index if not exists stock_movements_idem_idx
  on public.stock_movements (shop_id, idempotency_key)
  where idempotency_key is not null;

-- ============================================================
-- RPC: registrar movimentação transacional + atualizar balance.
-- Autoridade do banco: o frontend nunca seta stock_qty diretamente.
-- ============================================================
create or replace function public.record_stock_movement(
  _shop_id uuid,
  _product_id uuid,
  _kind text,
  _quantity numeric,
  _idempotency_key text default null,
  _reason text default null,
  _created_by uuid default null
)
returns table (movement_id uuid, new_balance numeric, idempotent_hit boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_product record;
  v_delta numeric;
  v_id uuid;
  v_existing uuid;
  v_balance numeric;
begin
  if _kind not in ('in','out','adjust') then
    raise exception 'invalid_kind';
  end if;
  if _quantity is null or _quantity = 0 then
    raise exception 'invalid_quantity';
  end if;

  -- idempotência: mesma chave no mesmo tenant retorna o movimento original
  if _idempotency_key is not null then
    select sm.id into v_existing
    from public.stock_movements sm
    where sm.shop_id = _shop_id and sm.idempotency_key = _idempotency_key;
    if v_existing is not null then
      select p.stock_qty into v_balance
      from public.products p where p.id = _product_id and p.shop_id = _shop_id;
      movement_id := v_existing; new_balance := coalesce(v_balance, 0);
      idempotent_hit := true; return next; return;
    end if;
  end if;

  -- trava o produto (evita corrida de balance) e valida tenant
  select p.id, p.shop_id, p.stock_qty, p.active
    into v_product
  from public.products p
  where p.id = _product_id and p.shop_id = _shop_id
  for update;

  if v_product.id is null then
    raise exception 'product_not_found';
  end if;

  if _kind = 'in' then
    if _quantity <= 0 then raise exception 'invalid_quantity'; end if;
    v_delta := _quantity;
  elsif _kind = 'out' then
    if _quantity <= 0 then raise exception 'invalid_quantity'; end if;
    v_delta := -_quantity;
    if v_product.stock_qty + v_delta < 0 then
      raise exception 'insufficient_stock';
    end if;
  else -- adjust: quantidade é o novo saldo absoluto (auditado)
    if _quantity < 0 then raise exception 'invalid_quantity'; end if;
    v_delta := _quantity - v_product.stock_qty;
    if v_delta = 0 then
      movement_id := null; new_balance := v_product.stock_qty;
      idempotent_hit := false; return next; return;
    end if;
  end if;

  insert into public.stock_movements (shop_id, product_id, kind, quantity, reason, created_by, idempotency_key)
  values (_shop_id, _product_id, _kind, case when _kind = 'adjust' then v_delta else _quantity end, _reason, _created_by, _idempotency_key)
  returning id into v_id;

  -- O balance é aplicado pelo trigger legado stock_movements_apply
  -- (AFTER INSERT → products.stock_qty); NÃO atualizar aqui (evita dupla contagem).
  select p.stock_qty into v_balance
  from public.products p where p.id = _product_id;

  movement_id := v_id; new_balance := v_balance; idempotent_hit := false;
  return next;
end;
$$;

revoke all on function public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid) from public, anon, authenticated;
grant execute on function public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid) to service_role;

-- Verificação embutida.
do $$
begin
  if to_regprocedure('public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)') is null then
    raise exception 'quest223 verification failed';
  end if;
end;
$$;
