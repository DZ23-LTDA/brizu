#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002190: duas
# sessões mandam a MESMA indicação anônima ao mesmo tempo.
#   - a sessão A chama brizu_indicar_salao e segura a transação aberta;
#   - a sessão B chama a mesma indicação enquanto A está aberta: tem de ESPERAR
#     a trava consultiva da função (pg_advisory_xact_lock) e, quando A confirma,
#     achar a linha de A e devolver o mesmo id (sem linha nova).
# Sem a trava, B não enxerga a linha de A (ainda não confirmada) e grava uma
# segunda: a deduplicação e o teto diário falhariam sob carga.
# Rodar: sh tests/sql/indicacao-de-salao-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/indicacao-de-salao-concorrencia.sh --limpar
set -eu
# pasta temporária DESTA prova (nunca TMP/TEMP do ambiente: no Git Bash do
# Windows TMP é a pasta temporária do usuário). Zerada antes de qualquer trap;
# o trap só apaga o que o mktemp criou dentro de /tmp.
PROVA_TMP=""
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-indicacao
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# marcador: a cidade fixa desta prova (nenhuma cidade real tem esse slug)
CIDADE=prova-corrida-indicacao

# só no banco com as duas marcas de banco local (a prova grava, apaga e derruba
# sessões); vale também para o --limpar
GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

# ── limpeza por MARCADOR (R15): as indicações da cidade desta prova; sessões
# 'conc-indicacao-<token>...'. Os dados de marcador só saem com o TRINCO desta
# execução (ou no --limpar, sem execução viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-indicacao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select count(*) from public.indicacoes_de_salao where cidade_slug='$CIDADE'"
apagar_sobras() {
  apagar_e_conferir "delete from public.indicacoes_de_salao where cidade_slug='$CIDADE';" \
    "select ($CONTAR_MARCADOR) + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trap '' INT TERM HUP
  trinco_limpar indicacao-de-salao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: indicação de salão concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  # um TERM/INT ou um erro no meio da limpeza não pode cortá-la (sobraria dado
  # e registro)
  set +e
  trap '' INT TERM HUP
  vida_soltar
  # 1) derruba as sessões de trabalho desta execução (só as registradas sob o
  # token), menos o trinco e a vida: uma transação aberta seguraria linhas e
  # travaria o DELETE
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # 2) a limpeza entra no resultado: sobra é falha (só com o trinco)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta indicacao-de-salao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # 3) por último, solta o trinco e encerra a execução (sessões e registro)
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  [ -n "$PROVA_TMP" ] && [ -d "$PROVA_TMP" ] && case "$PROVA_TMP" in /tmp/*) rm -rf -- "$PROVA_TMP" ;; esac
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: indicação de salão concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (cidade fixa). Se outra já o tem, desiste.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('indicacao-de-salao-concorrencia', 0));\n" "$TOKEN" \
  | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-trinco" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
PT=$!
N=0
for _ in $(seq 1 120); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }
# com o trinco, nenhuma outra execução está viva: o que tiver o marcador é sobra
apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

PROVA_TMP=$(mktemp -d "/tmp/$PFX.XXXXXX")
LIMITES="SET statement_timeout = '60s'; SET idle_in_transaction_session_timeout = '60s';"
CHAMADA="SELECT 'id:' || public.brizu_indicar_salao('Salão Corrida', '$CIDADE', 'Prova Corrida', 'SP', NULL, false);"

# A (registrada, de fundo): indica e segura a transação até B estar esperando a trava
reg_db > "$PROVA_TMP/a.out" 2>&1 <<SQL &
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
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND wait_event_type = 'Lock');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
SELECT pg_stat_clear_snapshot();
SELECT 'b-esperou:' || EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND wait_event_type = 'Lock');
COMMIT;
SQL
A=$!

# B: assim que A indicou (está no laço), manda a mesma indicação
SAIDA_B=0
$DB > "$PROVA_TMP/b.out" 2>&1 <<SQL || SAIDA_B=$?
$LIMITES
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND query LIKE 'DO %');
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
  echo "-- A (saída $SAIDA_A):"; cat "$PROVA_TMP/a.out"
  echo "-- B (saída $SAIDA_B):"; cat "$PROVA_TMP/b.out"
  exit 1
}
[ "$SAIDA_A" = 0 ] || falha "a sessão A terminou com erro"
[ "$SAIDA_B" = 0 ] || falha "a sessão B terminou com erro"
grep -qx 'b-esperou:true' "$PROVA_TMP/a.out" || falha "B não esperou a trava enquanto A estava aberta"
ID_A=$(sed -n 's/^id://p' "$PROVA_TMP/a.out")
ID_B=$(sed -n 's/^id://p' "$PROVA_TMP/b.out")
[ -n "$ID_A" ] && [ "$ID_A" = "$ID_B" ] || falha "as duas sessões não devolveram o mesmo id (A=$ID_A B=$ID_B)"
N=$($DB -c "SELECT count(*) FROM public.indicacoes_de_salao WHERE cidade_slug = '$CIDADE';")
[ "$N" = "1" ] || falha "a indicação simultânea gravou $N linhas"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
