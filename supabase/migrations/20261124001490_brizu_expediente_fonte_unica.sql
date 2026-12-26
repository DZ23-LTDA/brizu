-- Expediente com fonte única (correção 5 do diagnóstico de desemaranho).
--
-- A tabela `business_hours` é a fonte (motor de horários, tela Funcionamento,
-- cadastro guiado). `shops.business_hours` (JSON lido pela página pública, SEO
-- e busca) já era um espelho: o gatilho `business_hours_sync_shop_projection`
-- (schema inicial) o recalcula a cada mudança na tabela. Faltava o outro lado:
-- quem pode atualizar a loja podia gravar o JSON direto (a tela Configurações
-- fazia isso) e criar divergência que ficava até a próxima mudança na tabela.
--
-- Agora o JSON é SEMPRE a projeção da tabela: um gatilho BEFORE INSERT/UPDATE
-- em `shops` ignora o valor enviado e recalcula. Sem linhas na tabela, a
-- projeção é `{}` (a disponibilidade também trata a loja como sem expediente).

begin;

-- lock_timeout curto: em vez de esperar atrás de transação longa, falha rápido e o
-- deploy reaplica (a migração é idempotente: create or replace, if not exists,
-- on conflict do nothing)
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Mesma projeção do gatilho do schema inicial (dia fechado guarda os horários;
-- só dias com linha). Toda loja nasce com as 7 linhas (seed_default_business_hours).
create or replace function public.projecao_expediente(_shop_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(
    jsonb_object_agg(
      (array['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[bh.weekday + 1],
      jsonb_build_object(
        'open', coalesce(to_char(bh.opens_at, 'HH24:MI'), ''),
        'close', coalesce(to_char(bh.closes_at, 'HH24:MI'), ''),
        'closed', bh.closed
      )
      order by bh.weekday
    ),
    '{}'::jsonb
  )
  from public.business_hours bh
  where bh.shop_id = _shop_id;
$$;

revoke all on function public.projecao_expediente(uuid) from public, anon, authenticated;

-- O gatilho AFTER da tabela (schema inicial) recalculava só a loja de NEW: uma
-- linha movida para outra loja (UPDATE de shop_id) deixava o espelho da loja
-- antiga velho. Agora recalcula as duas.
create or replace function private.sync_shop_business_hours_projection()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  _loja uuid;
begin
  for _loja in
    select distinct x
      from unnest(array[
        case when tg_op <> 'INSERT' then old.shop_id end,
        case when tg_op <> 'DELETE' then new.shop_id end
      ]) as x
     where x is not null
  loop
    update public.shops
       set business_hours = public.projecao_expediente(_loja)
     where id = _loja
       and business_hours is distinct from public.projecao_expediente(_loja);
  end loop;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function private.shops_expediente_derivado()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  new.business_hours := public.projecao_expediente(new.id);
  return new;
end;
$$;

revoke all on function private.shops_expediente_derivado() from public, anon, authenticated;

drop trigger if exists zz_shops_expediente_derivado on public.shops;
-- "zz_" roda depois das guardas beauty_schedule_* (ordem alfabética). Elas só
-- agem em lojas salao/estetica, que o CHECK shops_motor_brizu (migração
-- 20261124000400) não deixa existir: o Brizu tem um motor só (barbearia).
create trigger zz_shops_expediente_derivado
before insert or update of business_hours on public.shops
for each row execute function private.shops_expediente_derivado();

-- Auditoria ANTES de materializar e reconciliar (o gatilho da tabela regrava o
-- JSON a cada linha inserida; depois disso o JSON antigo já não existiria): loja cujo JSON diverge da tabela num dia que
-- já tem linha (ex.: a tela antiga gravou o JSON e a gravação da tabela falhou).
-- Vale a TABELA — é o expediente que o motor de reservas usava —, mas o JSON
-- antigo fica guardado aqui e a lista sai no WARNING do deploy, para conferir
-- com a loja. Idempotente: reaplicar não duplica.
create table if not exists public.expediente_json_antes_001490 (
  shop_id uuid primary key references public.shops (id) on delete cascade,
  json_antigo jsonb not null,
  projecao_tabela jsonb not null,
  guardado_em timestamptz not null default now()
);
alter table public.expediente_json_antes_001490 enable row level security;
revoke all on table public.expediente_json_antes_001490 from public, anon, authenticated;

insert into public.expediente_json_antes_001490 (shop_id, json_antigo, projecao_tabela)
select s.id, s.business_hours, public.projecao_expediente(s.id)
  from public.shops s
 where jsonb_typeof(s.business_hours) = 'object'
   and s.business_hours is distinct from public.projecao_expediente(s.id)
   and exists (
     -- algum dia com linha na tabela cujo valor no JSON difere da projeção
     select 1
       from jsonb_object_keys(public.projecao_expediente(s.id)) as k(dia)
      where s.business_hours -> k.dia is distinct from public.projecao_expediente(s.id) -> k.dia
        and s.business_hours ? k.dia
   )
on conflict (shop_id) do nothing;

do $$
declare
  _lista text;
begin
  select string_agg(shop_id::text, ', ') into _lista from public.expediente_json_antes_001490;
  if _lista is not null then
    raise warning 'expediente: JSON divergente da tabela nas lojas % (vale a tabela; JSON antigo guardado em expediente_json_antes_001490 para conferir)', _lista;
  end if;
end
$$;

-- Dia com expediente só no JSON (sem linha na tabela, ex.: vítima do antigo
-- DELETE+INSERT da tela Configurações): materializa a linha a partir do JSON
-- antes de reconciliar, para o horário não se perder. Hora fora de 00:00–23:59
-- ou "closed" que não seja o booleano false vira dia fechado (sem cast que derrube a
-- migração; o motor também não oferece horário num dia sem abertura).
insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
select x.loja, x.dia, x.abre, x.fecha,
       -- aberto só com closed = false BOOLEANO no JSON e os dois horários válidos;
       -- string "false", número, null ou ausência = fechado (dado inválido não abre agenda)
       not (x.fechado_bool is false and x.abre is not null and x.fecha is not null)
  from (
    select s.id as loja,
           d.dia,
           -- hora válida (00:00–23:59, segundos opcionais); senão nulo, sem cast que lance
           case when (s.business_hours -> d.chave ->> 'open') ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
                then (s.business_hours -> d.chave ->> 'open')::time end as abre,
           case when (s.business_hours -> d.chave ->> 'close') ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
                then (s.business_hours -> d.chave ->> 'close')::time end as fecha,
           case when jsonb_typeof(s.business_hours -> d.chave -> 'closed') = 'boolean'
                then (s.business_hours -> d.chave -> 'closed')::boolean end as fechado_bool
      from public.shops s
      cross join (values (0, 'sun'), (1, 'mon'), (2, 'tue'), (3, 'wed'), (4, 'thu'), (5, 'fri'), (6, 'sat'))
        as d(dia, chave)
     where jsonb_typeof(s.business_hours) = 'object'
       and jsonb_typeof(s.business_hours -> d.chave) = 'object'
       -- por DIA: só preenche o dia que falta na tabela (a tabela vale onde existe)
       and not exists (
         select 1 from public.business_hours bh where bh.shop_id = s.id and bh.weekday = d.dia
       )
  ) x
on conflict (shop_id, weekday) do nothing;

-- Reconcilia todas as lojas (sem linha nenhuma e sem JSON: `{}`).
update public.shops s
   set business_hours = public.projecao_expediente(s.id)
 where s.business_hours is distinct from public.projecao_expediente(s.id);

-- Gravação de vários dias do expediente com compare-and-swap, numa transação:
-- cada dia só muda se ainda tem o horário que a tela leu (comparado por minuto,
-- como a tela mostra); qualquer conflito desfaz TODOS os dias e devolve quais
-- conflitaram (SQLSTATE BH409). Invoker: valem as políticas de business_hours.
-- _dias: [{weekday, opens_at, closes_at, closed, antes: {open, close, closed} | null}]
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

revoke all on function public.salvar_expediente_cas(uuid, jsonb) from public, anon;
grant execute on function public.salvar_expediente_cas(uuid, jsonb) to authenticated;

-- Verificação: nenhuma loja fora da projeção.
do $$
begin
  if exists (
    select 1 from public.shops s
     where s.business_hours is distinct from public.projecao_expediente(s.id)
  ) then
    raise exception 'expediente: shops.business_hours divergente da tabela após a migração';
  end if;
end
$$;

commit;
