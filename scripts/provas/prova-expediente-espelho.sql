-- Prova do expediente com fonte única (migração 20261124001490), no Postgres
-- local: tudo numa transação desfeita; falha (exit != 0 com ON_ERROR_STOP) se a
-- regra mudar. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-expediente-espelho.sql
\set ON_ERROR_STOP on
\if :{?prova_local}
\else
\set prova_local 0
\endif
\if :prova_local
\else
\echo 'recusado: rode com -v prova_local=1 (só no banco local)'
\quit
\endif
begin;

-- guarda de ambiente: só o banco LOCAL tem app.ambiente = 'local' (marcado uma
-- vez com: alter database postgres set app.ambiente = 'local'; como supabase_admin).
-- Produção não tem a marca: a prova recusa antes de tocar em qualquer dado.
-- A marca é lida do catálogo do banco; SET/PGOPTIONS na sessão não a forjam.
do $guarda$
begin
  -- lida do catálogo (origem ALTER DATABASE), não de current_setting: SET ou
  -- PGOPTIONS na sessão não criam a marca
  if not exists (
    select 1
      from pg_catalog.pg_db_role_setting s
      join pg_catalog.pg_database d on d.oid = s.setdatabase
     where d.datname = current_database()
       and s.setrole = 0
       and 'app.ambiente=local' = any (s.setconfig)
  ) then
    raise exception 'prova recusada: banco sem a marca app.ambiente=local (ALTER DATABASE)';
  end if;
end
$guarda$;

do $$
declare
  _a uuid := (select id from public.shops order by created_at limit 1);
  _b uuid := (select id from public.shops where id <> _a order by created_at limit 1);
  _v text;
  _ab text;
  _fe text;
  _fc boolean;
begin
  if _a is null or _b is null then
    raise exception 'seed ausente: precisa de duas lojas';
  end if;

  -- 1) gravação direta do JSON é ignorada (vale a projeção da tabela)
  update public.shops set business_hours = '{"mon": {"open": "01:00", "close": "02:00", "closed": false}}'
   where id = _a;
  if (select business_hours from public.shops where id = _a) is distinct from public.projecao_expediente(_a) then
    raise exception '1: gravação direta não foi ignorada';
  end if;

  -- 2) mudança na tabela reflete no JSON
  update public.business_hours set opens_at = '07:15', closed = false where shop_id = _a and weekday = 1;
  _v := (select business_hours -> 'mon' ->> 'open' from public.shops where id = _a);
  if _v is distinct from '07:15' then
    raise exception '2: tabela não refletiu (mon.open = %)', _v;
  end if;

  -- 3) linha movida de loja: os dois espelhos se recalculam
  delete from public.business_hours where shop_id = _b and weekday = 6;
  update public.business_hours set shop_id = _b where shop_id = _a and weekday = 6;
  if (select business_hours ? 'sat' from public.shops where id = _a) then
    raise exception '3: loja antiga ainda mostra o sábado movido';
  end if;
  if not (select business_hours ? 'sat' from public.shops where id = _b) then
    raise exception '3: loja nova não recebeu o sábado';
  end if;

  -- 4) nenhuma loja fora da projeção
  if exists (select 1 from public.shops s where s.business_hours is distinct from public.projecao_expediente(s.id)) then
    raise exception '4: há loja com JSON divergente da tabela';
  end if;

  -- 4b) a RPC confere a permissão: outra conta (sem vínculo com a loja) recebe 42501
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  begin
    perform public.salvar_expediente_cas(_b, '[]'::jsonb);
    raise exception '4b: conta sem vínculo deveria ser recusada';
  exception when sqlstate '42501' then null;
  end;
  -- daqui em diante, age como o dono da loja _b
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', (select owner_id from public.shops where id = _b))::text,
    true
  );

  -- 5) gravação de vários dias (salvar_expediente_cas): um dia com o "antes"
  --    errado = conflito BH409 e NENHUM dia muda (tudo ou nada)
  select to_char(opens_at, 'HH24:MI'), to_char(closes_at, 'HH24:MI'), closed
    into _ab, _fe, _fc
    from public.business_hours where shop_id = _b and weekday = 2;
  begin
    perform public.salvar_expediente_cas(_b, jsonb_build_array(
      jsonb_build_object('weekday', 2, 'opens_at', '10:00', 'closes_at', '16:00', 'closed', false,
        'antes', jsonb_build_object('open', coalesce(_ab, ''), 'close', coalesce(_fe, ''), 'closed', _fc)),
      jsonb_build_object('weekday', 3, 'opens_at', '10:00', 'closes_at', '16:00', 'closed', false,
        'antes', jsonb_build_object('open', '00:01', 'close', '00:02', 'closed', false))
    ));
    raise exception '5: deveria ter dado conflito';
  exception when sqlstate 'BH409' then
    if sqlerrm <> 'expediente_conflito:3' then
      raise exception '5: conflito errado: %', sqlerrm;
    end if;
  end;
  if (select to_char(opens_at, 'HH24:MI') from public.business_hours where shop_id = _b and weekday = 2)
     is distinct from _ab then
    raise exception '5: o dia sem conflito mudou (deveria desfazer tudo)';
  end if;

  -- 6) "antes" certo (comparado por minuto, mesmo com segundos na tabela) grava
  _ab := coalesce(_ab, '09:00');
  update public.business_hours set opens_at = (_ab || ':30')::time, closed = false
   where shop_id = _b and weekday = 2;
  perform public.salvar_expediente_cas(_b, jsonb_build_array(
    jsonb_build_object('weekday', 2, 'opens_at', '10:00', 'closes_at', '16:00', 'closed', false,
      'antes', jsonb_build_object('open', _ab, 'close', coalesce(_fe, ''), 'closed', false))
  ));
  if (select business_hours -> 'tue' ->> 'open' from public.shops where id = _b) is distinct from '10:00' then
    raise exception '6: gravação certa não refletiu no espelho';
  end if;

  -- 7) entrada inválida da RPC = erro de entrada (22023), nunca sucesso silencioso
  begin
    perform public.salvar_expediente_cas(_b, null);
    raise exception '7: _dias nulo deveria ser recusado';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.salvar_expediente_cas(_b, '[{"weekday": 9, "closed": false}]'::jsonb);
    raise exception '7: weekday 9 deveria ser recusado';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.salvar_expediente_cas(_b, '[{"weekday": 1}]'::jsonb);
    raise exception '7: closed ausente deveria ser recusado';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.salvar_expediente_cas(_b, '[{"weekday": 1, "closed": false, "opens_at": "25:00"}]'::jsonb);
    raise exception '7: hora 25:00 deveria ser recusada';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.salvar_expediente_cas(_b, '[{"weekday": 1.5, "closed": false}]'::jsonb);
    raise exception '7: weekday 1.5 deveria ser recusado';
  exception when sqlstate '22023' then null;
  end;

  raise notice 'prova-expediente-espelho: 8 passos ok';
end
$$;

rollback;
