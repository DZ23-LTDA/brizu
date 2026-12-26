-- F20 (R026): a duração zero do expediente. A regra única do horário de funcionamento:
--   dia aberto com abertura e fechamento: fecha DEPOIS de abre (mesmo dia), fecha ANTES de abre (termina no dia
--   seguinte, ex.: 18:00 às 02:00; o motor e o banco já tratam assim: private.brizu_no_expediente, 2370) ou
--   fecha = 00:00 (meia-noite; 00:00 às 00:00 = 24 h). Só NÃO diz quando fecha o dia aberto com abertura IGUAL
--   ao fechamento (09:00 às 09:00).
-- 1) CHECK business_hours_duracao_check NOT VALID: vale para linha NOVA ou ALTERADA; não toca, não apaga e não
--    corrige linha nenhuma. Uma linha antiga que viole só falha se for atualizada mantendo a hora igual (o CHECK
--    avalia a linha nova: reescrever com hora válida, ou marcar "Fechado", passa). Quem decide o que fazer com as
--    linhas antigas é a dona: o passo 31 do pré-voo as lista por loja (sem dado pessoal) e o roteiro (item 1.24)
--    diz como. VALIDATE CONSTRAINT só numa migração futura, depois de a lista zerar.
-- 2) salvar_expediente_cas (1490) passa a recusar a duração zero com BH422 (a tela mostra a frase certa) e, se o
--    dia trouxer break_start/break_end, grava o intervalo junto (a tela de Funcionamento deixa de ser texto livre).
-- Rollback: docs/deploy/rollback/20261124003030-desfaz-duracao-do-expediente.sql.
BEGIN;

ALTER TABLE public.business_hours
  ADD CONSTRAINT business_hours_duracao_check
  CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00')
  NOT VALID;

COMMENT ON CONSTRAINT business_hours_duracao_check ON public.business_hours IS
  'F20: dia aberto não pode ter abertura igual ao fechamento (exceto 00:00 às 00:00, que é 24 h). Fechar antes de abrir é o dia seguinte e vale. NOT VALID: linhas antigas ficam como estão até a dona corrigir (pré-voo, passo 31).';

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
  -- F20: dia aberto com abertura IGUAL ao fechamento (exceto 00:00/00:00 = 24 h) não diz quando fecha: recusa
  -- com código próprio (BH422) e a lista dos dias, para a tela apontar o campo. Fechar DEPOIS da meia-noite
  -- (fecha antes de abre, ex.: 18:00 às 02:00) é válido: o motor trata o fechamento como o dia seguinte.
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where (v ->> 'closed') = 'false'
       and (v ->> 'opens_at') = (v ->> 'closes_at')
       and (v ->> 'closes_at') <> '00:00'
  ) then
    raise exception 'expediente_duracao_zero:%',
      (select string_agg(v ->> 'weekday', ',' order by (v ->> 'weekday')::int)
         from jsonb_array_elements(_dias) e(v)
        where (v ->> 'closed') = 'false'
          and (v ->> 'opens_at') = (v ->> 'closes_at')
          and (v ->> 'closes_at') <> '00:00')
      using errcode = 'BH422';
  end if;
  -- intervalo (opcional): só muda quando o dia traz break_start/break_end (a tela de Funcionamento); precisa de
  -- início E fim (ou nenhum dos dois), no formato HH:MM, e diferentes. Sem as chaves, o intervalo NÃO é tocado
  -- (a tela de Configurações não mexe nele).
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where (v ? 'break_start' or v ? 'break_end')
       and (
         coalesce(v ->> 'break_start', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
         or coalesce(v ->> 'break_end', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
         or (coalesce(v ->> 'break_start', '') = '') <> (coalesce(v ->> 'break_end', '') = '')
         or (coalesce(v ->> 'break_start', '') <> '' and (v ->> 'break_start') = (v ->> 'break_end'))
       )
  ) then
    raise exception 'expediente: o intervalo precisa de início e fim diferentes (HH:MM), ou nenhum dos dois' using errcode = '22023';
  end if;
  for d in select value from jsonb_array_elements(_dias) loop
    if jsonb_typeof(d -> 'antes') = 'object' then
      update public.business_hours bh
         set opens_at = nullif(d ->> 'opens_at', '')::time,
             closes_at = nullif(d ->> 'closes_at', '')::time,
             closed = (d ->> 'closed')::boolean,
             break_start = case when d ? 'break_start' then nullif(d ->> 'break_start', '')::time else bh.break_start end,
             break_end = case when d ? 'break_end' then nullif(d ->> 'break_end', '')::time else bh.break_end end
       where bh.shop_id = _shop_id
         and bh.weekday = (d ->> 'weekday')::smallint
         and bh.closed is not distinct from coalesce((d -> 'antes' ->> 'closed')::boolean, false)
         and to_char(bh.opens_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'open', '')
         and to_char(bh.closes_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'close', '');
    else
      insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed, break_start, break_end)
      values (
        _shop_id,
        (d ->> 'weekday')::smallint,
        nullif(d ->> 'opens_at', '')::time,
        nullif(d ->> 'closes_at', '')::time,
        (d ->> 'closed')::boolean,
        nullif(d ->> 'break_start', '')::time,
        nullif(d ->> 'break_end', '')::time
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
