#!/bin/sh
# Prova de CORRIDA (Supabase local) da migração 20261124002010: a exclusão da
# conta chega enquanto a PRIMEIRA reserva de foto da pessoa está aberta.
#   - a reserva cria a pasta pública da conta (profiles.foto_pasta_publica) e
#     segura a transação;
#   - no meio dela, a conta é apagada (DELETE em auth.users);
#   - o gatilho brizu_limpeza_de_fotos_ao_excluir decide, lendo profiles, se há
#     o que limpar. Sem travar a linha ele vê o perfil ainda sem pasta, não
#     registra nada, e a foto enviada logo depois fica sem limpeza (LGPD). Com a
#     linha travada ele espera a reserva confirmar e registra.
# Passa se a exclusão esperou a transação da reserva e a limpeza ficou
# registrada com a MESMA pasta pública que a reserva criou. Conferido: verde com
# a trava do gatilho, vermelho sem ela.
#
# Ciclo de vida (risco R15 dos roteiros de concorrência):
#   - cada execução sorteia um id: a conta de teste (id e e-mail) e as sessões
#     (application_name foto-corrida-<id>-...) levam esse id;
#   - POSSE: antes de criar a conta, a execução abre a sessão "vida", que segura
#     a trava consultiva (20102010, hashtext(id)) em modo COMPARTILHADO (no
#     máximo 5 min); cada sessão de trabalho também a segura, compartilhada,
#     como primeira coisa. A limpeza só apaga um id se conseguir a trava
#     EXCLUSIVA (pg_try_advisory_xact_lock) na MESMA transação do DELETE:
#     basta uma sessão da execução viva (a vida OU uma de trabalho) para o id
#     não ser tocado, nem no intervalo entre criar a conta e abrir as sessões;
#   - a limpeza tem lock_timeout e statement_timeout próprios, id a id: um id
#     preso numa sessão órfã fica para a próxima rodada, sem travar o --limpar;
#   - as sessões de trabalho têm statement_timeout e
#     idle_in_transaction_session_timeout: com o shell morto à força, a
#     transação cai sozinha em segundos;
#   - o trap (EXIT/INT/TERM/HUP) encerra os processos e as sessões de trabalho,
#     e só apaga a conta e a pendência se TODAS sumiram (ainda segurando a vida);
#     senão sai com erro e deixa os dados para o --limpar;
#   - `--limpar` espera até 90 s as execuções vivas da prova terminarem, recusa
#     se continuarem, e apaga só os ids cuja trava conseguir.
# Só no banco com as duas marcas de banco local. Roda no npm run test:db-local;
# à mão:
#   sh tests/sql/foto-exclusao-corrida.sh            (a prova)
#   sh tests/sql/foto-exclusao-corrida.sh --limpar   (só a limpeza por marcador)
set -eu
# contêiner FIXO (como o test:db-local): nunca outro alvo
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
# marcadores da prova: o id da conta começa com este prefixo e termina no id da
# execução (12 hex); o e-mail e as sessões levam o mesmo id
PREFIXO_ID=f0f0f0f0-2010-4000-8000-
EMAIL_RE='^corrida-foto-2010-[0-9a-f]{12}@teste[.]invalid$'
SESSOES_DA_PROVA="application_name ~ '^foto-corrida-[0-9a-f]{12}-'"
# chave da trava consultiva de posse (a outra metade é hashtext(id))
CLASSE=20102010
# limites de vida de cada sessão de trabalho (a espera mais longa é 30 s)
LIMITES="SET statement_timeout = '60s'; SET idle_in_transaction_session_timeout = '60s';"
TMP=$(mktemp -d)

db() { docker exec -i "$CT" $PSQL; }

# Guarda com as MESMAS marcas persistentes do test:db-local (não uma
# configuração de sessão, que PGOPTIONS forjaria): a tabela private.ambiente_local
# e o app.ambiente=local gravado no banco (ALTER DATABASE).
GUARDA=$(db <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
if [ "$GUARDA" != "true|true" ]; then
  echo "recusado: o banco não tem as duas marcas de banco local (private.ambiente_local e app.ambiente=local)"
  rm -rf "$TMP"
  exit 2
fi

# Apaga o que é de execuções MORTAS da prova: só os ids cuja trava de posse
# esta transação consegue (dona viva segura a trava; ninguém reabre um id).
# A conta primeiro (o gatilho pode registrar a pendência de novo) e depois as
# pendências de contas da prova que já não existem.
limpar_mortas() {
  db <<SQL
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
DO \$\$
DECLARE v record; falhou int := 0;
BEGIN
  FOR v IN SELECT u.id, right(u.id::text, 12) AS exec FROM auth.users u
            WHERE u.id::text LIKE '$PREFIXO_ID%' AND u.email ~ '$EMAIL_RE'
              AND u.email = 'corrida-foto-2010-' || right(u.id::text, 12) || '@teste.invalid' LOOP
    BEGIN
      IF pg_try_advisory_xact_lock($CLASSE, hashtext(v.exec)) THEN
        DELETE FROM auth.users WHERE id = v.id;
      END IF;
    EXCEPTION WHEN lock_not_available OR query_canceled THEN
      falhou := falhou + 1;  -- preso numa sessão órfã: fica para a próxima rodada
    END;
  END LOOP;
  FOR v IN SELECT l.user_id AS id, right(l.user_id::text, 12) AS exec
             FROM private.limpeza_de_fotos_pendente l
            WHERE l.user_id::text LIKE '$PREFIXO_ID%'
              AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = l.user_id) LOOP
    BEGIN
      IF pg_try_advisory_xact_lock($CLASSE, hashtext(v.exec)) THEN
        DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = v.id;
      END IF;
    EXCEPTION WHEN lock_not_available OR query_canceled THEN
      falhou := falhou + 1;
    END;
  END LOOP;
  IF falhou > 0 THEN
    RAISE WARNING 'limpeza: % id(s) presos em sessão órfã ficaram para a próxima rodada', falhou;
  END IF;
END \$\$;
COMMIT;
SQL
}

# espera até $1 segundos as sessões da condição $2 sumirem; imprime quantas sobraram
esperar_sessoes() {
  _n=0
  while :; do
    case "$2" in
      locktype*) _v=$(echo "SELECT count(*) FROM pg_locks WHERE granted AND $2;" | db) || _v=999 ;;
      *) _v=$(echo "SELECT count(*) FROM pg_stat_activity WHERE $2;" | db) || _v=999 ;;
    esac
    if [ "$_v" = "0" ] || [ "$_n" -ge "$1" ]; then echo "$_v"; return 0; fi
    _n=$((_n + 1))
    sleep 1
  done
}

if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  # execução viva (trava de posse segura): espera até 90 s; se continuar, está
  # em andamento e nada dela é apagado (os ids mortos saem no limpar_mortas)
  V=$(esperar_sessoes 90 "locktype = 'advisory' AND classid = $CLASSE AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")
  [ "$V" = "0" ] || { echo "AVISO: execução desta prova em andamento ($V); nada apagado"; exit 1; }
  limpar_mortas || { echo "FALHOU: a limpeza por marcador deu erro (veja acima)"; exit 1; }
  R=$(db <<SQL
SELECT (SELECT count(*) FROM auth.users WHERE id::text LIKE '$PREFIXO_ID%' AND email ~ '$EMAIL_RE')
     + (SELECT count(*) FROM private.limpeza_de_fotos_pendente WHERE user_id::text LIKE '$PREFIXO_ID%');
SQL
) || R=erro
  [ "$R" = "0" ] || { echo "FALHOU: sobrou dado desta prova ($R)"; exit 1; }
  echo "limpo: foto-exclusao-corrida"
  exit 0
fi

EXEC=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
case "$EXEC" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) echo "FALHOU: não sorteei o id da execução"; rm -rf "$TMP"; exit 1 ;;
esac
U="$PREFIXO_ID$EXEC"
EMAIL="corrida-foto-2010-$EXEC@teste.invalid"
APP_R="foto-corrida-$EXEC-reserva"
APP_E="foto-corrida-$EXEC-exclusao"

APP_V="foto-corrida-$EXEC-vida"
TRABALHO="application_name IN ('$APP_R', '$APP_E')"

# Fim desta execução (normal, erro ou sinal): encerra processos e sessões de
# trabalho; só apaga a conta e a pendência se TODAS sumiram, ainda segurando a
# trava de posse (vida); por último solta a vida.
encerrar() {
  ST=$?
  # a limpeza IGNORA sinais (não volta ao padrão): um TERM no meio dela
  # mataria o sh antes de derrubar a vida, que seguraria a trava até 5 min
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  for j in $(jobs -p); do [ "$j" = "${VIDA:-}" ] || kill "$j" 2>/dev/null; done
  echo "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE $TRABALHO;" | db >/dev/null 2>&1
  V=$(esperar_sessoes 20 "$TRABALHO")
  R=nao-apagado
  if [ "$V" = "0" ]; then
    db >/dev/null 2>&1 <<SQL
DELETE FROM auth.users WHERE id = '$U' AND email = '$EMAIL';
DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = '$U'
   AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = '$U');
SQL
    R=$(echo "SELECT (SELECT count(*) FROM auth.users WHERE id = '$U') + (SELECT count(*) FROM private.limpeza_de_fotos_pendente WHERE user_id = '$U');" | db 2>/dev/null) || R=erro
  fi
  echo "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '$APP_V';" | db >/dev/null 2>&1
  [ -z "${VIDA:-}" ] || kill "$VIDA" 2>/dev/null
  wait 2>/dev/null
  rm -rf "$TMP"
  if [ "$V" != "0" ] || [ "$R" != "0" ]; then
    echo "FALHOU: a limpeza desta execução não terminou (sessões de trabalho=$V, dados=$R); rode com --limpar"
    exit 1
  fi
  exit "$ST"
}
trap encerrar EXIT
trap 'exit 130' INT TERM HUP

# POSSE: a vida segura a trava desta execução ANTES de a conta existir
docker exec -i -e "PGAPPNAME=$APP_V" "$CT" $PSQL > "$TMP/vida.out" 2>&1 <<SQL &
SET statement_timeout = '310s';
SELECT pg_advisory_lock_shared($CLASSE, hashtext('$EXEC'));
SELECT pg_sleep(300);
SQL
VIDA=$!
n=0
until [ "$(echo "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted AND classid = $CLASSE AND objid = hashtext('$EXEC')::oid;" | db)" = "1" ]; do
  n=$((n + 1))
  [ "$n" -lt 40 ] || { echo "FALHOU: a sessão de posse não pegou a trava"; exit 1; }
  sleep 0.5
done

# sobras de execuções mortas (as vivas de outra cópia ficam: a trava delas não sai)
limpar_mortas >/dev/null

db <<SQL
INSERT INTO auth.users (id, email) VALUES ('$U', '$EMAIL');
INSERT INTO public.profiles (id, full_name) VALUES ('$U', 'Corrida foto')
  ON CONFLICT (id) DO UPDATE SET foto_pasta_publica = NULL, foto_reserva = NULL,
    foto_reserva_ate = NULL, foto_profissional_caminho = NULL, foto_cliente_caminho = NULL;
SQL

# Sincronia por ESTADO, não por tempo:
#   - a reserva reserva, informa a pasta que criou e espera até 30 s a exclusão
#     ficar esperando EXATAMENTE a transação dela (pg_locks: transactionid =
#     backend_xid da reserva; a reserva só escreve na linha de profiles);
#   - a exclusão espera a reserva ter reservado e então apaga a conta.
# pg_stat_activity é um retrato por transação: cada volta o renova.
ESPERA_A_RESERVA="EXISTS (SELECT 1 FROM pg_stat_activity e
                     JOIN pg_locks l ON l.pid = e.pid AND NOT l.granted AND l.locktype = 'transactionid'
                     JOIN pg_stat_activity r ON r.application_name = '$APP_R'
                    WHERE e.application_name = '$APP_E' AND l.transactionid = r.backend_xid)"

# 1) a primeira reserva (como a server fn, service_role)
docker exec -i -e "PGAPPNAME=$APP_R" "$CT" $PSQL > "$TMP/reserva.out" 2>&1 <<SQL &
$LIMITES
SELECT pg_advisory_lock_shared($CLASSE, hashtext('$EXEC')) IS NULL AS posse \g /dev/null
BEGIN;
SET LOCAL ROLE service_role;
SELECT 'reservou:' || (public.reservar_foto_de_perfil('$U') IS NOT NULL);
RESET ROLE;
SELECT 'pasta:' || coalesce(foto_pasta_publica::text, '') FROM public.profiles WHERE id = '$U';
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN $ESPERA_A_RESERVA;
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
SELECT pg_stat_clear_snapshot();
SELECT 'exclusao-esperou-a-reserva:' || $ESPERA_A_RESERVA;
COMMIT;
SQL
RESERVA=$!

# 2) a exclusão, assim que a reserva reservou (a sessão dela já está no laço)
SAIDA_E=0
docker exec -i -e "PGAPPNAME=$APP_E" "$CT" $PSQL > "$TMP/exclusao.out" 2>&1 <<SQL || SAIDA_E=$?
$LIMITES
SELECT pg_advisory_lock_shared($CLASSE, hashtext('$EXEC')) IS NULL AS posse \g /dev/null
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$APP_R' AND query LIKE 'DO %');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
SELECT pg_stat_clear_snapshot();
SELECT 'reserva-no-meio:' || EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$APP_R' AND query LIKE 'DO %');
DELETE FROM auth.users WHERE id = '$U';
SQL
SAIDA_R=0
wait "$RESERVA" || SAIDA_R=$?

falha() {
  echo "FALHOU: $1"
  echo "-- reserva (saída $SAIDA_R):"; cat "$TMP/reserva.out"
  echo "-- exclusão (saída $SAIDA_E):"; cat "$TMP/exclusao.out"
  exit 1
}
[ "$SAIDA_R" = 0 ] || falha "a sessão da reserva terminou com erro"
[ "$SAIDA_E" = 0 ] || falha "a sessão da exclusão terminou com erro"
grep -qx 'reservou:true' "$TMP/reserva.out" || falha "a reserva não reservou"
grep -qx 'reserva-no-meio:true' "$TMP/exclusao.out" || falha "a exclusão não chegou com a reserva aberta"
grep -qx 'exclusao-esperou-a-reserva:true' "$TMP/reserva.out" || falha "a exclusão não esperou a transação da reserva"
PASTA=$(sed -n 's/^pasta://p' "$TMP/reserva.out")
[ -n "$PASTA" ] || falha "a reserva não criou a pasta pública"

# 3) a limpeza tem de estar registrada, com a MESMA pasta que a reserva criou
R=$(echo "SELECT count(*) || ':' || count(*) FILTER (WHERE pasta_publica::text = '$PASTA') FROM private.limpeza_de_fotos_pendente WHERE user_id = '$U';" | db)
[ "$R" = "1:1" ] || falha "limpeza registrada (linhas:com a pasta da reserva) = $R"
echo "OK: exclusão durante a primeira reserva esperou a reserva e registrou a limpeza com a pasta criada"
exit 0
