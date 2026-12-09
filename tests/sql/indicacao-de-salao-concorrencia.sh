#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002190: duas
# sessões mandam a MESMA indicação anônima ao mesmo tempo.
#   - a sessão A chama brizu_indicar_salao e segura a transação aberta;
#   - a sessão B chama a mesma indicação enquanto A está aberta: tem de ESPERAR
#     a trava consultiva da função (pg_advisory_xact_lock) e, quando A confirma,
#     achar a linha de A e devolver o mesmo id (sem linha nova).
# Sem a trava, B não enxerga a linha de A (ainda não confirmada) e grava uma
# segunda: a deduplicação e o teto diário falhariam sob carga.
# Os dados levam a cidade 'prova-corrida-<id da execução>' e saem no fim (trap).
# Só no banco com as duas marcas de banco local. À mão:
#   sh tests/sql/indicacao-de-salao-concorrencia.sh
set -eu
CT=brizu-supabase-db
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
LIMITES="SET statement_timeout = '60s'; SET idle_in_transaction_session_timeout = '60s';"
TMP=$(mktemp -d)

db() { docker exec -i "$CT" $PSQL; }

GUARDA=$(db <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
if [ "$GUARDA" != "true|true" ]; then
  echo "recusado: o banco não tem as duas marcas de banco local"
  rm -rf "$TMP"
  exit 2
fi

EXEC=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
case "$EXEC" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) echo "FALHOU: não sorteei o id da execução"; rm -rf "$TMP"; exit 1 ;;
esac
CIDADE="prova-corrida-$EXEC"
APP_A="indicacao-corrida-$EXEC-a"
APP_B="indicacao-corrida-$EXEC-b"

encerrar() {
  ST=$?
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  for j in $(jobs -p); do kill "$j" 2>/dev/null; done
  echo "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name IN ('$APP_A', '$APP_B');" | db >/dev/null 2>&1
  wait 2>/dev/null
  echo "DELETE FROM public.indicacoes_de_salao WHERE cidade_slug = '$CIDADE';" | db >/dev/null 2>&1
  R=$(echo "SELECT count(*) FROM public.indicacoes_de_salao WHERE cidade_slug = '$CIDADE';" | db 2>/dev/null) || R=erro
  rm -rf "$TMP"
  if [ "$R" != "0" ]; then
    echo "FALHOU: sobrou dado desta prova ($R)"
    exit 1
  fi
  exit "$ST"
}
trap encerrar EXIT
trap 'exit 130' INT TERM HUP

CHAMADA="SELECT 'id:' || public.brizu_indicar_salao('Salão Corrida', '$CIDADE', 'Prova Corrida', 'SP', NULL, false);"

# A: indica e segura a transação até B estar esperando a trava
docker exec -i -e "PGAPPNAME=$APP_A" "$CT" $PSQL > "$TMP/a.out" 2>&1 <<SQL &
$LIMITES
BEGIN;
SET LOCAL ROLE service_role;
$CHAMADA
RESET ROLE;
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$APP_B' AND wait_event_type = 'Lock');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
SELECT pg_stat_clear_snapshot();
SELECT 'b-esperou:' || EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$APP_B' AND wait_event_type = 'Lock');
COMMIT;
SQL
A=$!

# B: assim que A indicou (está no laço), manda a mesma indicação
SAIDA_B=0
docker exec -i -e "PGAPPNAME=$APP_B" "$CT" $PSQL > "$TMP/b.out" 2>&1 <<SQL || SAIDA_B=$?
$LIMITES
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$APP_A' AND query LIKE 'DO %');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
BEGIN;
SET LOCAL ROLE service_role;
$CHAMADA
COMMIT;
SQL
SAIDA_A=0
wait "$A" || SAIDA_A=$?

falha() {
  echo "FALHOU: $1"
  echo "-- A (saída $SAIDA_A):"; cat "$TMP/a.out"
  echo "-- B (saída $SAIDA_B):"; cat "$TMP/b.out"
  exit 1
}
[ "$SAIDA_A" = 0 ] || falha "a sessão A terminou com erro"
[ "$SAIDA_B" = 0 ] || falha "a sessão B terminou com erro"
grep -qx 'b-esperou:true' "$TMP/a.out" || falha "B não esperou a trava enquanto A estava aberta"
ID_A=$(sed -n 's/^id://p' "$TMP/a.out")
ID_B=$(sed -n 's/^id://p' "$TMP/b.out")
[ -n "$ID_A" ] && [ "$ID_A" = "$ID_B" ] || falha "as duas sessões não devolveram o mesmo id (A=$ID_A B=$ID_B)"
N=$(echo "SELECT count(*) FROM public.indicacoes_de_salao WHERE cidade_slug = '$CIDADE';" | db)
[ "$N" = "1" ] || falha "a indicação simultânea gravou $N linhas"
echo "OK: indicações simultâneas iguais esperaram a trava e gravaram uma linha só"
exit 0
