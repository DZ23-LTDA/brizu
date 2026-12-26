-- Desfaz a 20261124003030 (F20): tira o CHECK de duração do expediente e volta a salvar_expediente_cas da 1490.
-- Não toca em linha de business_hours. Depois, regere a ACL do corte só se o roteiro pedir (a assinatura e os grants
-- da função não mudam).
BEGIN;

ALTER TABLE public.business_hours DROP CONSTRAINT IF EXISTS business_hours_duracao_check;

create or replace function public.salvar_expediente_cas(_shop_id uuid, _dias jsonb)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  d jsonb;
  n integer;
  conflitos text[] := '{}';
begin
  -- quem não pode gravar o expediente desta loja recebe 42501 (e não um falso
  -- "mudou em outra tela"): mesma regra da política de business_hours
  -- coalesce: NULL (sem usuário, loja inexistente) também é "sem permissão"
  if not coalesce(public.is_shop_manager(_shop_id, auth.uid()) and public.dz23_can_write(_shop_id), false) then
    raise exception 'expediente: sem permissão para esta loja' using errcode = '42501';
  end if;
  if _dias is null or jsonb_typeof(_dias) <> 'array' or jsonb_array_length(_dias) > 7 then
    raise exception 'expediente: _dias deve ser uma lista de até 7 dias' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where jsonb_typeof(v -> 'weekday') is distinct from 'number'
        or (v ->> 'weekday') !~ '^[0-6]$'
        or jsonb_typeof(v -> 'closed') is distinct from 'boolean'
        or coalesce(v ->> 'opens_at', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
        or coalesce(v ->> 'closes_at', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
        -- dia aberto precisa dos dois horários
        or ((v ->> 'closed') = 'false' and (coalesce(v ->> 'opens_at', '') = '' or coalesce(v ->> 'closes_at', '') = ''))
        -- "antes" é objeto (com closed booleano) ou nulo
        or jsonb_typeof(coalesce(v -> 'antes', 'null'::jsonb)) not in ('object', 'null')
        or (jsonb_typeof(v -> 'antes') = 'object'
            and jsonb_typeof(v -> 'antes' -> 'closed') is distinct from 'boolean')
  ) or (
    select count(distinct v ->> 'weekday') <> count(*) from jsonb_array_elements(_dias) e(v)
  ) then
    raise exception 'expediente: cada dia precisa de weekday 0-6 (sem repetir), closed booleano e horas HH:MM' using errcode = '22023';
  end if;
  for d in select value from jsonb_array_elements(_dias) loop
    if jsonb_typeof(d -> 'antes') = 'object' then
      update public.business_hours bh
         set opens_at = nullif(d ->> 'opens_at', '')::time,
             closes_at = nullif(d ->> 'closes_at', '')::time,
             closed = (d ->> 'closed')::boolean
       where bh.shop_id = _shop_id
         and bh.weekday = (d ->> 'weekday')::smallint
         and bh.closed is not distinct from coalesce((d -> 'antes' ->> 'closed')::boolean, false)
         and to_char(bh.opens_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'open', '')
         and to_char(bh.closes_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'close', '');
    else
      insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
      values (
        _shop_id,
        (d ->> 'weekday')::smallint,
        nullif(d ->> 'opens_at', '')::time,
        nullif(d ->> 'closes_at', '')::time,
        (d ->> 'closed')::boolean
      )
      on conflict (shop_id, weekday) do nothing;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      conflitos := conflitos || (d ->> 'weekday');
    end if;
  end loop;
  if cardinality(conflitos) > 0 then
    raise exception 'expediente_conflito:%', array_to_string(conflitos, ',') using errcode = 'BH409';
  end if;
end;
$$;

REVOKE ALL ON FUNCTION public.salvar_expediente_cas(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salvar_expediente_cas(uuid, jsonb) TO authenticated;

COMMIT;
