create or replace function public.clients_self_update_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  is_member boolean := false;
begin
  begin
    is_member := public.is_shop_member(new.shop_id, auth.uid());
  exception when others then
    is_member := false;
  end;

  if is_member then
    return new;
  end if;

  new.shop_id                     := old.shop_id;
  new.user_id                     := old.user_id;
  new.auth_user_id                := old.auth_user_id;
  new.loyalty_points              := old.loyalty_points;
  new.cashback_balance            := old.cashback_balance;
  new.reliability_score           := old.reliability_score;
  new.total_no_shows              := old.total_no_shows;
  new.total_completed             := old.total_completed;
  new.total_canceled              := old.total_canceled;
  new.stripe_customer_id          := old.stripe_customer_id;
  new.default_payment_method_id   := old.default_payment_method_id;
  new.preferred_professional_id   := old.preferred_professional_id;
  return new;
end;
$$;

drop trigger if exists clients_self_update_guard on public.clients;
create trigger clients_self_update_guard
  before update on public.clients
  for each row
  execute function public.clients_self_update_guard();

comment on function public.clients_self_update_guard is
  'Sec: when caller is not a shop member, forces administrative columns to OLD values, preventing customers from inflating their own loyalty / financial data.';

do $$
declare
  v text;
begin
  foreach v in array array[
    'public.marketplace_shops',
    'public.marketplace_shops_public',
    'public.shop_public_kpis',
    'public.shop_portfolio',
    'public.public_services_cache'
  ]
  loop
    begin
      execute format('alter view %s set (security_invoker = on)', v);
    exception
      when undefined_table then null;
      when wrong_object_type then null;
    end;
  end loop;
end$$;