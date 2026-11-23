-- Rollback quest223 — Inventory Core (§28)
revoke all on function public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid) from public, anon, authenticated;
drop function if exists public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid);
drop index if exists public.stock_movements_idem_idx;
alter table public.stock_movements drop column if exists idempotency_key;
drop view if exists public.v_low_stock;
alter table public.stock_movements alter column quantity type integer using round(quantity)::integer;
alter table public.products alter column stock_qty type integer using round(stock_qty)::integer;
alter table public.products alter column min_stock type integer using round(min_stock)::integer;
-- restaura trigger legado com _delta integer
create or replace function public.apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare _delta int;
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
