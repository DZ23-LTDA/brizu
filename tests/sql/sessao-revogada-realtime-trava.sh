#!/bin/sh
# R094 (migrações 20261124003080 e 20261124003085), no banco descartável:
#   0. sem o Realtime (o descartável e o CI sobem sem ele), carrega a tabela
#      realtime.subscription do Realtime v2.148.3 (tests/fixtures), liga os
#      gatilhos com private.brizu_realtime_ligar_gatilhos() e roda a prova SQL
#      (tests/sql/sessao-revogada-realtime.sql);
#   1. A (manutenção do Realtime) trava realtime.subscription em ACCESS EXCLUSIVE;
#      B (a conexão do Auth, supabase_auth_admin) apaga a sessão ("sair"). B NÃO
#      espera A: o gatilho desiste da trava em 200 ms, só avisa, e a sessão some;
#   2. os dois rollbacks tiram os gatilhos, as funções e as políticas (nada sobra
#      em auth, realtime, private nem storage); reaplicar as migrações volta tudo.
# No fim (e no --limpar), a tabela carregada (marcada pelo comentário) e os
# gatilhos que ela permitiu saem: o banco volta ao retrato de antes.
# Só no banco descartável (o rollback mexe no esquema): BRIZU_ALVO_DESCARTAVEL=1,
# que o scripts/db/ensaio-descartavel.sh passa (ou GITHUB_ACTIONS=true no CI).
# Rodar: sh tests/sql/sessao-revogada-realtime-trava.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/sessao-revogada-realtime-trava.sh --limpar
set -eu
export MSYS_NO_PATHCONV=1
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
. "$RAIZ/scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
# a conexão do Auth é simulada com SET SESSION AUTHORIZATION, que pede superusuário
DBA="docker exec -i $CT psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1"
# marcadores fixos desta prova (nenhum dado real usa estes ids nem este e-mail)
CONTA=c3000000-0000-4000-8000-000000003085
SESSAO=c3000000-0000-4000-8000-000000003021
INSCRICAO=c3000000-0000-4000-8000-000000003022
SESSAO2=c3000000-0000-4000-8000-000000003023
INSCRICAO2=c3000000-0000-4000-8000-000000003024
SESSAO3=c3000000-0000-4000-8000-000000003025
EMAIL=conc-sessao-3020@teste.invalid
MARCA="fixture de teste do R094 (sessao-revogada-realtime-trava.sh)"
FIXTURE=tests/fixtures/realtime-subscription-v2.148.3.sql
MIG_STORAGE=supabase/migrations/20261124003080_brizu_storage_barra_sessao_revogada.sql
MIG_REALTIME=supabase/migrations/20261124003085_brizu_realtime_barra_sessao_revogada.sql
RB_STORAGE=docs/deploy/rollback/20261124003080-desfaz-storage-barra-sessao.sql
RB_REALTIME=docs/deploy/rollback/20261124003085-desfaz-realtime-barra-sessao.sql

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  # a sessão A (trava da tabela) primeiro: com ela viva, a limpeza esperaria
  $DBA -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name in ('conc-sessao-3020-a', 'conc-sessao-3020-c', 'conc-sessao-3020-s', 'conc-sessao-3020-l')" >/dev/null 2>&1 || true
  # interrompido entre o rollback e a reaplicação (passo 2): as migrações voltam
  # antes de tudo (são idempotentes), para o banco ficar como estava
  if [ "$($DB -c "select to_regprocedure('private.brizu_realtime_ligar_gatilhos()') is null
                       or (select count(*) from pg_policies where schemaname = 'storage'
                             and policyname in ('Sessão encerrada não usa arquivos',
                                                'Sessão encerrada não vê os buckets')) < 2" 2>/dev/null)" = "t" ]; then
    $DB -q < "$RAIZ/$MIG_STORAGE" >/dev/null 2>&1 || true
    $DB -q < "$RAIZ/$MIG_REALTIME" >/dev/null 2>&1 || true
  fi
  $DBA <<SQL >/dev/null
delete from auth.sessions where id in ('$SESSAO', '$SESSAO2', '$SESSAO3');
delete from auth.users where id = '$CONTA' and email = '$EMAIL';
do \$\$
begin
  if to_regclass('realtime.subscription') is null then
    return;
  end if;
  delete from realtime.subscription
   where subscription_id in ('$INSCRICAO', '$INSCRICAO2') or claims ->> 'prova_r094' = 'volume';
  -- só a tabela que esta prova carregou: sai com o gatilho da inscrição (que é
  -- dela). O gatilho do logout fica: a migração o liga mesmo sem o Realtime
  if obj_description('realtime.subscription'::regclass, 'pg_class') = '$MARCA' then
    drop table realtime.subscription;
    drop function if exists realtime.subscription_check_filters(), realtime.apply_rls(jsonb, integer),
      realtime.build_prepared_statement_sql(text, regclass, realtime.wal_column[]),
      realtime.is_visible_through_filters(realtime.wal_column[], realtime.user_defined_filter[]),
      realtime.check_equality_op(realtime.equality_op, regtype, text, text),
      realtime.check_equality_op(realtime.equality_op, regtype, text, text, boolean),
      realtime."cast"(text, regtype), realtime.quote_wal2json(regclass), realtime.to_regrole(text),
      realtime.wal2json_escape_identifier(text);
    drop type if exists realtime.wal_rls, realtime.wal_column, realtime.user_defined_filter,
      realtime.equality_op, realtime.action;
  end if;
end
\$\$;
SQL
  echo "limpo: sessão revogada no Realtime (trava)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
trap 'exit 130' INT TERM HUP

limpar >/dev/null

# 0) a tabela do Realtime (só se faltar) e os gatilhos; depois a prova SQL
if [ "$($DB -c "select to_regclass('realtime.subscription') is null")" = "t" ]; then
  $DBA -q < "$RAIZ/$FIXTURE" >/dev/null
  $DBA -c "comment on table realtime.subscription is '$MARCA'" >/dev/null
fi
LIGADOS=$($DB -c "select private.brizu_realtime_ligar_gatilhos()" 2>/dev/null | tail -1)
[ "$LIGADOS" = "2" ] || { echo "FALHOU: com a tabela do Realtime, esperado 2 gatilhos ligados; veio $LIGADOS"; exit 1; }
SAIDA=$($DBA < "$RAIZ/tests/sql/sessao-revogada-realtime.sql" 2>&1) || { echo "$SAIDA" | tail -5; echo "FALHOU: a prova SQL do Realtime"; exit 1; }
echo "$SAIDA" | grep -q "OK: Realtime corta a sessão apagada" || { echo "$SAIDA" | tail -5; echo "FALHOU: a prova SQL do Realtime não chegou ao fim"; exit 1; }
echo "ok: prova SQL do Realtime (inscrição recusada, apagada e fora do apply_rls)"
# com a tabela do Realtime de pé, o tempo real da agenda também é conferido (20261124003460)
SAIDA=$($DBA < "$RAIZ/tests/sql/anotacao-do-horario.sql" 2>&1) || { echo "$SAIDA" | tail -5; echo "FALHOU: a anotação do horário no tempo real"; exit 1; }
echo "$SAIDA" | grep -q "OK: tempo real do horário sem a anotação" || { echo "$SAIDA" | tail -5; echo "FALHOU: a prova da anotação no tempo real não rodou"; exit 1; }
echo "ok: tempo real do horário sem a anotação interna"
# e o dos bloqueios da agenda, que não chega à sessão de suporte (20261124003578)
SAIDA=$($DBA < "$RAIZ/tests/sql/textos-fora-do-suporte.sql" 2>&1) || { echo "$SAIDA" | tail -5; echo "FALHOU: os bloqueios no tempo real do suporte"; exit 1; }
echo "$SAIDA" | grep -q "OK: tempo real dos bloqueios fora do suporte" || { echo "$SAIDA" | tail -5; echo "FALHOU: a prova dos bloqueios no tempo real não rodou"; exit 1; }
echo "ok: tempo real dos bloqueios fora do suporte"

$DB <<SQL >/dev/null
insert into auth.users (id, instance_id, aud, role, email)
values ('$CONTA', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '$EMAIL');
insert into auth.sessions (id, user_id, created_at, updated_at) values ('$SESSAO', '$CONTA', now(), now());
SQL
$DBA <<SQL >/dev/null
insert into realtime.subscription (subscription_id, entity, claims)
values ('$INSCRICAO', 'public.shops'::regclass,
        jsonb_build_object('role', 'authenticated', 'sub', '$CONTA', 'session_id', '$SESSAO'));
SQL

# 1) A segura realtime.subscription (conexão marcada pelo application_name) até
# ser encerrada depois do passo de B; o prazo de 120 s só cobre um B que travou
docker exec -i -e PGAPPNAME=conc-sessao-3020-a "$CT" psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
begin;
lock table realtime.subscription in access exclusive mode;
select pg_sleep(120);
commit;
SQL
PA=$!
TRAVA_DE_A="select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
             where a.application_name = 'conc-sessao-3020-a' and l.granted
               and l.relation = 'realtime.subscription'::regclass and l.mode = 'AccessExclusiveLock'"
i=0
until [ "$($DB -c "$TRAVA_DE_A")" = "1" ] || [ $i -ge 300 ]; do
  sleep 0.1; i=$((i + 1))
done
[ $i -lt 300 ] || { echo "FALHOU: a sessão A não pegou a trava a tempo"; exit 1; }

# B: o logout pela conexão do Auth, com a tabela do Realtime travada por A. O tempo
# é medido DENTRO do banco (a partida do docker exec não conta), e a mesma sessão
# confere, logo depois, que A ainda segurava a trava
R=$($DBA 2>/dev/null <<SQL | tail -1
set session authorization supabase_auth_admin;
select set_config('brizu.t0', clock_timestamp()::text, false) is not null as t0 \gset
delete from auth.sessions where id = '$SESSAO';
reset session authorization;
select (extract(epoch from clock_timestamp() - current_setting('brizu.t0')::timestamptz) * 1000)::int
       || '|' || ($TRAVA_DE_A);
SQL
)
# A sai já (a trava não serve mais): encerrada, a sessão termina com erro, esperado
$DBA -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'conc-sessao-3020-a'" >/dev/null
wait $PA || true
MS=${R%%|*}
case "$MS" in "" | *[!0-9]*) echo "FALHOU: o logout com o Realtime travado não respondeu ($R)"; exit 1 ;; esac
[ "${R#*|}" = "1" ] || { echo "FALHOU: A já não segurava a trava quando o logout terminou ($R); a prova não vale"; exit 1; }
# 200 ms de prazo de trava, com folga para um PC carregado
[ "$MS" -lt 2000 ] || { echo "FALHOU: o logout esperou a trava do Realtime (${MS} ms)"; exit 1; }

R=$($DB -c "select (select count(*) from auth.sessions where id = '$SESSAO') || '|' ||
                   (select count(*) from realtime.subscription where subscription_id = '$INSCRICAO')")
[ "$R" = "0|1" ] || { echo "FALHOU: com o Realtime travado, esperado sessão apagada e inscrição intacta (0|1); veio $R"; exit 1; }
echo "ok: logout com o Realtime travado passa em ${MS} ms"

# 1b) corrida (achado ALTO do Codex): a inscrição S já conferiu a sessão e NÃO
# confirmou; o logout L chega no meio. S só confirma quando o controle C soltar a
# trava consultiva 30203020, depois que L já chegou: a ordem não depende da partida
# do docker exec. Com a trava da sessão no gatilho da inscrição, L ESPERA S e o
# gatilho dele apaga a inscrição (0|0). Sem ela, L terminava antes de S confirmar,
# não via a inscrição e ela ficava (0|1).
$DB -c "insert into auth.sessions (id, user_id, created_at, updated_at) values ('$SESSAO2', '$CONTA', now(), now())" >/dev/null
esperar() { # $1 = consulta que tem de dar 1, $2 = o que se espera (mensagem)
  i=0
  until [ "$($DB -c "$1")" = "1" ] || [ $i -ge 300 ]; do sleep 0.1; i=$((i + 1)); done
  [ $i -lt 300 ] || { echo "FALHOU: $2 não aconteceu a tempo"; exit 1; }
}
docker exec -i -e PGAPPNAME=conc-sessao-3020-c "$CT" psql -X -U supabase_admin -d postgres -At >/dev/null 2>&1 <<SQL &
select pg_advisory_lock(30203020);
select pg_sleep(120);
SQL
PC=$!
esperar "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
          where a.application_name = 'conc-sessao-3020-c' and l.locktype = 'advisory' and l.granted" \
  "o controle C pegar a trava consultiva"
docker exec -i -e PGAPPNAME=conc-sessao-3020-s "$CT" psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
begin;
insert into realtime.subscription (subscription_id, entity, claims)
values ('$INSCRICAO2', 'public.shops'::regclass,
        jsonb_build_object('role', 'authenticated', 'sub', '$CONTA', 'session_id', '$SESSAO2'));
select pg_advisory_lock(30203020);
commit;
SQL
PS=$!
esperar "select count(*) from pg_stat_activity
          where application_name = 'conc-sessao-3020-s' and wait_event_type = 'Lock' and query like '%pg_advisory_lock%'" \
  "a inscrição S ficar aberta, já gravada, esperando o controle"
docker exec -i -e PGAPPNAME=conc-sessao-3020-l "$CT" psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
set session authorization supabase_auth_admin;
delete from auth.sessions where id = '$SESSAO2';
SQL
PL=$!
# L chega: ou espera uma trava (com a correção) ou termina (sem ela)
i=0
ESTADO=""
while [ $i -lt 300 ]; do
  if ! kill -0 "$PL" 2>/dev/null; then ESTADO=terminou; break; fi
  if [ "$($DB -c "select count(*) from pg_stat_activity where application_name = 'conc-sessao-3020-l' and wait_event_type = 'Lock'")" = "1" ]; then
    ESTADO=esperando; break
  fi
  sleep 0.1; i=$((i + 1))
done
# solta S (encerrar C solta a trava consultiva), S confirma, L segue
$DBA -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'conc-sessao-3020-c'" >/dev/null
wait $PC || true
wait $PS
wait $PL
R=$($DB -c "select (select count(*) from auth.sessions where id = '$SESSAO2') || '|' ||
                   (select count(*) from realtime.subscription where subscription_id = '$INSCRICAO2')")
[ "$ESTADO" = "esperando" ] || { echo "FALHOU: o logout não esperou a inscrição em curso (estado: ${ESTADO:-nenhum}; fim $R)"; exit 1; }
[ "$R" = "0|0" ] || { echo "FALHOU: na corrida inscrição x logout, esperado sessão e inscrição apagadas (0|0); veio $R"; exit 1; }
echo "ok: corrida inscrição x logout não deixa inscrição"

# 1c) volume: com 5.000 inscrições de outros aparelhos, o logout (a varredura de
# realtime.subscription, sem índice em claims) segue curto. Medido no banco.
$DBA -c "insert into realtime.subscription (subscription_id, entity, claims)
         select gen_random_uuid(), 'public.shops'::regclass,
                jsonb_build_object('role', 'anon', 'prova_r094', 'volume')
           from generate_series(1, 5000)" >/dev/null
$DB -c "insert into auth.sessions (id, user_id, created_at, updated_at) values ('$SESSAO3', '$CONTA', now(), now())" >/dev/null
MS=$($DBA 2>/dev/null <<SQL | tail -1
set session authorization supabase_auth_admin;
select set_config('brizu.t0', clock_timestamp()::text, false) is not null as t0 \gset
delete from auth.sessions where id = '$SESSAO3';
reset session authorization;
select (extract(epoch from clock_timestamp() - current_setting('brizu.t0')::timestamptz) * 1000)::int;
SQL
)
case "$MS" in "" | *[!0-9]*) echo "FALHOU: o logout com volume não respondeu ($MS)"; exit 1 ;; esac
[ "$MS" -lt 1000 ] || { echo "FALHOU: com 5.000 inscrições, o logout levou ${MS} ms"; exit 1; }
$DBA -c "delete from realtime.subscription where claims ->> 'prova_r094' = 'volume'" >/dev/null
echo "ok: logout com 5.000 inscrições no Realtime em ${MS} ms"

# 2) rollback e volta. O histórico de migrações (quando existe) é restaurado no fim.
HIST=""
if [ "$($DB -c "select to_regclass('supabase_migrations.schema_migrations') is not null")" = "t" ]; then
  HIST=$($DB -c "select coalesce(string_agg(version, ' ' order by version), '')
                   from supabase_migrations.schema_migrations
                  where version in ('20261124003080', '20261124003085')")
fi
SOBRA="select (select count(*) from pg_trigger
                where not tgisinternal
                  and tgname in ('brizu_realtime_tira_sessoes_apagadas', 'brizu_realtime_recusa_sessao_apagada'))
          || '|' || (select count(*) from pg_proc
                      where pronamespace = 'private'::regnamespace
                        and proname in ('brizu_realtime_tira_sessoes_apagadas', 'brizu_realtime_recusa_sessao_apagada',
                                        'brizu_realtime_ligar_gatilhos'))
          || '|' || (select count(*) from pg_policies
                      where schemaname = 'storage'
                        and policyname in ('Sessão encerrada não usa arquivos', 'Sessão encerrada não vê os buckets'))"
R=$($DB -c "$SOBRA")
[ "$R" = "2|3|2" ] || { echo "FALHOU: antes do rollback, esperado 2|3|2; veio $R"; exit 1; }
$DB -q < "$RAIZ/$RB_REALTIME" >/dev/null
$DB -q < "$RAIZ/$RB_STORAGE" >/dev/null
R=$($DB -c "$SOBRA")
[ "$R" = "0|0|0" ] || { echo "FALHOU: depois dos rollbacks, sobrou gatilho, função ou política ($R)"; exit 1; }
$DB -q < "$RAIZ/$MIG_STORAGE" >/dev/null 2>&1
$DB -q < "$RAIZ/$MIG_REALTIME" >/dev/null 2>&1
R=$($DB -c "$SOBRA")
[ "$R" = "2|3|2" ] || { echo "FALHOU: reaplicar as migrações não voltou tudo ($R)"; exit 1; }
for V in $HIST; do
  $DB -c "insert into supabase_migrations.schema_migrations (version) values ('$V') on conflict do nothing" >/dev/null
done
echo "ok: sessão revogada no Realtime, trava e rollback"
