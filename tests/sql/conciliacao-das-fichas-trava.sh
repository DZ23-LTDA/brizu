#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002840 (revisão
# dos grupos de conciliação). Duas sessões de verdade:
#   A (a recepção editando a ficha) trava a irmã marcada numa transação aberta;
#   B apaga a titular do grupo.
# B NÃO espera A (nem pela chave estrangeira de titular_id): o grupo fica aberto
# e a irmã segue marcada; depois que A termina, a revisão da irmã a promove,
# tira a marca e fecha o grupo. (Achados MÉDIOs do DeepSeek, rodada 3.)
# Segundo cenário: a anonimização da LGPD (ordem da 20261124002620) segura a
# linha do grupo; uma revisão da mesma loja segura a trava da loja e espera essa
# linha. No fim da anonimização, o gatilho adiado não espera a trava da loja:
# sem impasse, as duas terminam (ALTO do DeepSeek, rodada final).
# Rodar: sh tests/sql/conciliacao-das-fichas-trava.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/conciliacao-das-fichas-trava.sh --limpar
# O contêiner é OBRIGATÓRIO (falha fechado antes de tocar em qualquer banco,
# inclusive no --limpar): o test-db-local define BRIZU_DB_CONTAINER; à mão,
# aponte para o banco descartável (BRIZU_DB_CONTAINER, BRIZU_DB_NOME, BRIZU_DB_HOST).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
NOME="${BRIZU_DB_NOME:-postgres}"
HOST="${BRIZU_DB_HOST:+-h $BRIZU_DB_HOST}"
# shellcheck disable=SC2086
DB="docker exec -i $CT psql -X -q -U supabase_admin $HOST -d $NOME -At -v ON_ERROR_STOP=1"
# marcadores fixos desta prova (nenhum dado real usa estes ids nem este e-mail)
DONA=c2000000-0000-4000-8000-000000002840
LOJA=c2000000-0000-4000-8000-000000002841
TITULAR=c2000000-0000-4000-8000-000000002842
IRMA=c2000000-0000-4000-8000-000000002843
GRUPO=c2000000-0000-4000-8000-000000002844
F1=c2000000-0000-4000-8000-000000002845
F2=c2000000-0000-4000-8000-000000002846
GRUPO2=c2000000-0000-4000-8000-000000002847

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

soltar_a() { # encerra a sessão A (solta a trava da irmã)
  $DB -c "select pg_cancel_backend(pid) from pg_stat_activity where application_name in ('conc-2840-a', 'conc-2840-lgpd')" >/dev/null || true
}
limpar() {
  soltar_a
  $DB <<SQL >/dev/null
delete from public.clientes_telefone_conciliacao where id = '$GRUPO' or shop_id = '$LOJA';
delete from public.clients where id in ('$TITULAR', '$IRMA', '$F1', '$F2');
delete from public.shops where id = '$LOJA';
delete from auth.users where id = '$DONA' and email like 'conc-2840%@teste.invalid';
SQL
  echo "limpo: conciliação das fichas (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null
$DB <<SQL >/dev/null
set session_replication_role = replica;
insert into auth.users (id, email) values ('$DONA', 'conc-2840-dona@teste.invalid');
insert into public.shops (ramos, id, owner_id, name, slug, trial_ends_at)
values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Prova Concorrência 2840', 'prova-conc-2840', now() + interval '10 days');
insert into public.clients (id, shop_id, name, phone) values ('$TITULAR', '$LOJA', 'Titular', '11933332840');
insert into public.clients (id, shop_id, name, phone, telefone_em_conciliacao)
values ('$IRMA', '$LOJA', 'Irmã', '11933332840', true);
insert into public.clientes_telefone_conciliacao (id, shop_id, motivo, client_ids, titular_id)
values ('$GRUPO', '$LOJA', 'duplicada', array['$TITULAR', '$IRMA']::uuid[], '$TITULAR');
SQL

# A: trava a irmã até o roteiro cancelá-la depois de B (no máximo 60 s; uma
# espera fixa curta deixava B chegar com a trava já solta na máquina carregada)
# shellcheck disable=SC2086
docker exec -i -e PGAPPNAME=conc-2840-a "$CT" psql -X -U supabase_admin $HOST -d "$NOME" -At -v ON_ERROR_STOP=1 >/dev/null <<SQL &
begin;
select 1 from public.clients where id = '$IRMA' for update;
select pg_sleep(60);
commit;
SQL
A=$!
for _ in $(seq 1 40); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name = 'conc-2840-a' and query like '%pg_sleep%' and state = 'active'")
  [ "$N" = "1" ] && break
  sleep 0.25
done
[ "$N" = "1" ] || { echo "FALHOU: a sessão A não travou a irmã"; exit 1; }

# B: apaga a titular com limite de 3 s de espera por trava: se esperar a irmã, falha
SAIDA=$($DB <<SQL
set lock_timeout = '3s';
delete from public.clients where id = '$TITULAR';
select (select telefone_em_conciliacao from public.clients where id = '$IRMA')::text || '|' ||
       (select (resolvido_em is null)::text from public.clientes_telefone_conciliacao where id = '$GRUPO');
SQL
)
[ "$SAIDA" = "true|true" ] || { echo "FALHOU: durante a trava esperava irmã marcada e grupo aberto (true|true), veio '$SAIDA'"; exit 1; }

soltar_a
wait "$A" || true
# depois de A: a revisão da irmã a promove, tira a marca e fecha o grupo
DEPOIS=$($DB <<SQL
select private.brizu_conciliacao_rever('$IRMA');
select (select telefone_em_conciliacao from public.clients where id = '$IRMA')::text || '|' ||
       (select (resolvido_em is null)::text || '|' || (titular_id = '$IRMA')::text
          from public.clientes_telefone_conciliacao where id = '$GRUPO');
SQL
)
[ "$(echo "$DEPOIS" | tail -1)" = "false|false|true" ] || { echo "FALHOU: depois da trava esperava 'false|false|true', veio '$DEPOIS'"; exit 1; }

# --- segundo cenário: anonimização da LGPD contra uma revisão da mesma loja ---
$DB <<SQL >/dev/null
set session_replication_role = replica;
insert into public.clients (id, shop_id, name, phone) values ('$F1', '$LOJA', 'F1', '11933332841');
insert into public.clients (id, shop_id, name, phone, telefone_em_conciliacao)
values ('$F2', '$LOJA', 'F2', '11933332841', true);
insert into public.clientes_telefone_conciliacao (id, shop_id, motivo, client_ids, titular_id)
values ('$GRUPO2', '$LOJA', 'duplicada', array['$F1', '$F2']::uuid[], '$F1');
SQL
CHAVE="hashtextextended('brizu-conciliacao:$LOJA', 0)"
# T1 (anonimização): segura a linha do grupo e só termina quando T2 já espera por ela
# shellcheck disable=SC2086
docker exec -i -e PGAPPNAME=conc-2840-lgpd "$CT" psql -X -U supabase_admin $HOST -d "$NOME" -At -v ON_ERROR_STOP=1 >/tmp/conc-2840-t1.log 2>&1 <<SQL &
begin;
update public.clientes_telefone_conciliacao set titular_id = null where titular_id = '$F1';
update public.clientes_telefone_conciliacao set client_ids = array_remove(client_ids, '$F1') where '$F1' = any (client_ids);
update public.clients set name = 'Cliente removido', phone = '', anonimizada_em = now() where id = '$F1';
do \$\$
declare i int := 0;
begin
  while i < 150 and not exists (select 1 from pg_stat_activity
                                 where application_name = 'conc-2840-rev' and wait_event_type = 'Lock') loop
    perform pg_sleep(0.1);
    i := i + 1;
  end loop;
end \$\$;
commit;
SQL
T1=$!
for _ in $(seq 1 40); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name = 'conc-2840-lgpd' and query like '%pg_stat_activity%' and state = 'active'")
  [ "$N" = "1" ] && break
  sleep 0.25
done
[ "$N" = "1" ] || { echo "FALHOU: a anonimização não chegou a segurar o grupo"; exit 1; }
# T2 (revisão da loja): segura a trava da loja e espera a linha do grupo
# shellcheck disable=SC2086
T2=$(docker exec -i -e PGAPPNAME=conc-2840-rev "$CT" psql -X -q -U supabase_admin $HOST -d "$NOME" -At -v ON_ERROR_STOP=1 2>&1 <<SQL
set lock_timeout = '20s';
begin;
select pg_advisory_xact_lock($CHAVE);
select 1 from public.clientes_telefone_conciliacao where id = '$GRUPO2' for update;
commit;
select 'rev-ok';
SQL
) || true
S1=0
wait "$T1" || S1=$?
[ "$S1" = "0" ] && echo "$T2" | grep -q 'rev-ok' || {
  echo "FALHOU: anonimização contra revisão da loja (impasse?) T1=$S1 $(tr '\n' ' ' </tmp/conc-2840-t1.log) T2=$(echo "$T2" | tr '\n' ' ')"
  exit 1
}
# o grupo que a anonimização deixou para depois se resolve na próxima revisão
DEPOIS2=$($DB <<SQL
select private.brizu_conciliacao_rever('$F2');
select (select telefone_em_conciliacao from public.clients where id = '$F2')::text || '|' ||
       (select (resolvido_em is null)::text from public.clientes_telefone_conciliacao where id = '$GRUPO2');
SQL
)
[ "$(echo "$DEPOIS2" | tail -1)" = "false|false" ] || { echo "FALHOU: depois da anonimização esperava 'false|false', veio '$DEPOIS2'"; exit 1; }
echo "OK: conciliação das fichas sob concorrência (a titular apagada não espera a irmã travada)"
