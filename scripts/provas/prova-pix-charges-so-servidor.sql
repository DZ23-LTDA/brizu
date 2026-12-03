-- Prova da migração 20261124001530 (pix_charges só pelo servidor), no Postgres
-- local: tudo numa transação desfeita. Rodar SÓ no banco local:
--   psql -v prova_local=1 -f scripts/provas/prova-pix-charges-so-servidor.sql
-- Matriz: anon e authenticated não escrevem (insert, update, delete, truncate);
-- authenticated (dono) lê a cobrança da própria loja; service_role escreve; a
-- migração (incluída com \\ir) remove grant de coluna e falha diante de drift.
-- Rodar a partir da raiz do repositório (o \\ir é relativo a este arquivo).
\set ON_ERROR_STOP on
\if :{?prova_local}
\else
\set prova_local 0
\endif
\if :prova_local
\else
do $$ begin raise exception 'recusado: rode com -v prova_local=1 (só no banco local)'; end $$;
\endif
begin;

do $guarda$
begin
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

-- fixture: uma cobrança conhecida na loja do dono (gravada como servidor)
select set_config('prova.loja', (select id::text from public.shops where owner_id is not null order by created_at limit 1), true);
select set_config('prova.pix', gen_random_uuid()::text, true);
insert into public.pix_charges (id, shop_id, plan_code, amount_cents, status, correlation_id)
values (current_setting('prova.pix')::uuid, current_setting('prova.loja')::uuid,
        'prova_monthly', 1, 'cancelled', 'prova-' || current_setting('prova.pix'));

-- tenta as quatro escritas no papel atual; devolve quantas foram recusadas
create function pg_temp.recusas(_loja uuid) returns int language plpgsql as $$
declare
  _n int := 0;
begin
  begin
    insert into public.pix_charges (shop_id, plan_code, amount_cents, status, paid_at, correlation_id)
    values (_loja, 'prova_yearly', 1, 'paid', now(), 'prova-' || gen_random_uuid());
  exception when insufficient_privilege then _n := _n + 1;
  end;
  begin
    update public.pix_charges set status = 'paid' where shop_id = _loja;
  exception when insufficient_privilege then _n := _n + 1;
  end;
  begin
    delete from public.pix_charges where shop_id = _loja;
  exception when insufficient_privilege then _n := _n + 1;
  end;
  begin
    truncate public.pix_charges;
  exception when insufficient_privilege then _n := _n + 1;
  end;
  return _n;
end
$$;
grant execute on function pg_temp.recusas(uuid) to anon, authenticated;

-- 1) anon
set local role anon;
do $$
begin
  if pg_temp.recusas(current_setting('prova.loja')::uuid) <> 4 then
    raise exception 'FALHA 1: anon conseguiu escrever em pix_charges';
  end if;
  raise notice 'ok 1: anon não escreve (4/4 recusadas)';
end
$$;
reset role;

-- 2) authenticated como dono da loja
select set_config('request.jwt.claims',
  json_build_object('sub', (select owner_id::text from public.shops where id = current_setting('prova.loja')::uuid),
                    'role', 'authenticated')::text, true);
set local role authenticated;
do $$
begin
  if pg_temp.recusas(current_setting('prova.loja')::uuid) <> 4 then
    raise exception 'FALHA 2: membro conseguiu escrever em pix_charges';
  end if;
  raise notice 'ok 2: membro não escreve (4/4 recusadas)';
  if (select count(*) from public.pix_charges where id = current_setting('prova.pix')::uuid) <> 1 then
    raise exception 'FALHA 3: membro não lê a cobrança da própria loja';
  end if;
  raise notice 'ok 3: membro lê a cobrança da própria loja';
end
$$;
reset role;

-- 4) service_role (o servidor) continua escrevendo
set local role service_role;
do $$
begin
  update public.pix_charges set updated_at = now() where id = current_setting('prova.pix')::uuid;
  if not found then
    raise exception 'FALHA 4: service_role não atualizou';
  end if;
  insert into public.pix_charges (shop_id, plan_code, amount_cents, status, correlation_id)
  values (current_setting('prova.loja')::uuid, 'prova_monthly', 1, 'cancelled', 'prova-' || gen_random_uuid());
  raise notice 'ok 4: service_role insere e atualiza';
end
$$;
reset role;

-- 5) a MIGRAÇÃO de verdade (arquivo incluído com \ir) remove um grant de coluna
--    plantado em authenticated
grant insert (status), update (status) on public.pix_charges to authenticated;
-- Pix "pago" forjado ANTES da migração, ainda não ativado (o caso real)
insert into public.pix_charges (shop_id, plan_code, amount_cents, status, paid_at, correlation_id)
values (current_setting('prova.loja')::uuid, 'prova_yearly', 1, 'paid', now(),
        'prova-forjado-' || gen_random_uuid());
\ir ../../supabase/migrations/20261124001530_brizu_pix_charges_so_servidor.sql
do $$
begin
  if has_any_column_privilege('authenticated', 'public.pix_charges', 'INSERT')
     or has_any_column_privilege('authenticated', 'public.pix_charges', 'UPDATE') then
    raise exception 'FALHA 5: a migração não removeu o grant de coluna de authenticated';
  end if;
  raise notice 'ok 5: a migração remove grant de coluna plantado em authenticated';
end
$$;

-- 5b) a quarentena da migração pegou o Pix forjado plantado antes dela; ele
--     não trava a compra por cartão; nenhum paid ficou sem ativado_em; e um Pix
--     aplicado pelo servidor continua cobrindo
do $$
declare
  _loja uuid := current_setting('prova.loja')::uuid;
begin
  if not exists (
    select 1 from public.pix_charges
     where shop_id = _loja and correlation_id like 'prova-forjado-%'
       and ativado_em is not null and ativacao_resultado = 'conferir_manual'
  ) then
    raise exception 'FALHA 5b: a migração não pôs o Pix forjado em quarentena';
  end if;
  if exists (select 1 from public.pix_charges where status = 'paid' and ativado_em is null) then
    raise exception 'FALHA 5b: sobrou Pix pago sem ativado_em fora da quarentena';
  end if;
  if public.brizu_pix_cobre_hoje(_loja) then
    raise exception 'FALHA 5b: Pix em quarentena trava a compra por cartão';
  end if;
  -- Pix aplicado pelo servidor (fora das filas manuais) cobre, mesmo antigo, com
  -- paid_at_confirmado = false (padrão da 001400 para as linhas históricas)
  update public.pix_charges set ativacao_resultado = 'aplicado', paid_at_confirmado = false
   where shop_id = _loja and correlation_id like 'prova-forjado-%';
  if not public.brizu_pix_cobre_hoje(_loja) then
    raise exception 'FALHA 5b: Pix aplicado antigo deixou de cobrir';
  end if;
  raise notice 'ok 5b: quarentena não trava o cartão; Pix aplicado (mesmo antigo) cobre';
end
$$;

-- 6) a MIGRAÇÃO de verdade falha (fechada) diante de drift que ela não revoga:
--    papel desconhecido com permissão de coluna e papel que herda escrita
create role prova_coluna nologin;
grant insert (status) on public.pix_charges to prova_coluna;
create role prova_heranca_base nologin;
grant update on public.pix_charges to prova_heranca_base;
create role prova_herda nologin inherit;
grant prova_heranca_base to prova_herda;
savepoint antes_do_drift;
-- ON_ERROR_ROLLBACK: o erro do bloco de checagem não aborta a transação, então
-- :LAST_ERROR_MESSAGE guarda a mensagem DELE (e não a de um comando seguinte)
\set ON_ERROR_STOP off
\set ON_ERROR_ROLLBACK on
\ir ../../supabase/migrations/20261124001530_brizu_pix_charges_so_servidor.sql
\set ON_ERROR_ROLLBACK off
\set ON_ERROR_STOP on
rollback to savepoint antes_do_drift;
select (:'LAST_ERROR_MESSAGE' like 'pix_charges ainda tem escrita fora do servidor:%'
        and :'LAST_ERROR_MESSAGE' like '%prova_coluna:INSERT%'
        and :'LAST_ERROR_MESSAGE' like '%prova_herda:UPDATE%') as drift_barrado \gset
\if :drift_barrado
do $$ begin raise notice 'ok 6: a migração falha listando prova_coluna e prova_herda'; end $$;
do $$ begin raise notice 'prova pix_charges só pelo servidor: 7/7'; end $$;
\else
do $$ begin raise exception 'FALHA 6: a migração não barrou o drift'; end $$;
\endif

rollback;
