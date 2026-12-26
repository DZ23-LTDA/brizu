#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) do teto global de SMS do hook do Auth
# (F23 passo 2, fatia 2; migração 20261124002640 + public.rate_limit_check).
#
# N conexões SIMULTÂNEAS (contas, números e IPs diferentes: o caso do cadastro,
# em que só o IP e o teto seguram) fazem, cada uma, a sequência que o hook faz no
# banco antes de enviar: reserva a entrega, passa nos limites da própria conta e
# consulta o teto global. "Pode enviar" = o teto global autorizou. O total que
# pode enviar tem de ser EXATAMENTE o teto (nunca mais), e o contador do teto
# conta todas as N tentativas que chegaram a ele.
#
# Quebra de propósito: SEM_TRAVA=1 troca o teto global por uma cópia do
# contador SEM trava (lê, espera e grava); a prova tem de falhar com "pode
# enviar X de N (teto T)". A cópia é criada e apagada pela própria prova.
#
# Rodar: sh tests/sql/auth-sms-teto-global-concorrencia.sh   (apaga o que criou)
# Limpeza de execução morta: sh tests/sql/auth-sms-teto-global-concorrencia.sh --limpar
#        SEM_TRAVA=1 sh tests/sql/auth-sms-teto-global-concorrencia.sh   (tem de falhar)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
N=${N:-12}
[ "$N" -le 200 ] || { echo "recusado: N acima de 200 (a limpeza por marcador cobre até 200)"; exit 2; }
TETO=${TETO:-5}
# marcador FIXO (sem o PID): o --limpar de outro processo acha a sobra de uma execução morta
PREFIXO="auth-sms-teto-prova"
PORTAO=$((710000000 + $$ % 100000000))
COPIA=public.zz_prova_auth_sms_teto_sem_trava
TMP=$(mktemp -d)

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  ST=$?
  set +e
  $DB -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE application_name LIKE 'teto-sms-%' AND pid <> pg_backend_pid();" >/dev/null 2>&1
  for j in $(jobs -p); do kill "$j" 2>/dev/null; done
  wait 2>/dev/null
  $DB >/dev/null 2>&1 <<SQL
DELETE FROM public.rate_limit_buckets WHERE key LIKE '$PREFIXO:%';
DELETE FROM private.brizu_auth_sms_entregas
 WHERE entrega IN (SELECT md5('$PREFIXO:' || i) || md5('$PREFIXO:x' || i) FROM generate_series(1, 200) AS i);
DROP FUNCTION IF EXISTS $COPIA(text, integer, integer);
SQL
  RESTO=$($DB -c "SELECT (SELECT count(*) FROM public.rate_limit_buckets WHERE key LIKE '$PREFIXO:%')
                   + (SELECT count(*) FROM pg_proc WHERE oid = to_regprocedure('$COPIA(text,integer,integer)'))" 2>/dev/null || echo erro)
  rm -rf "$TMP"
  [ "$RESTO" = "0" ] || { echo "FALHOU: sobrou dado da prova ($RESTO)"; exit 1; }
  echo "limpo: teto global de SMS (concorrência)"
  exit "$ST"
}
if [ "${1:-}" = "--limpar" ]; then limpar; fi
trap limpar EXIT
trap 'exit 130' INT TERM HUP

falha() { echo "FALHOU: $*" >&2; exit 1; }
esperar() { # "sql que devolve t" "mensagem"
  t=0
  until [ "$($DB -c "$1")" = "t" ]; do
    t=$((t + 1)); [ "$t" -le 600 ] || falha "$2"; sleep 0.1
  done
}

TETO_FN=public.rate_limit_check
if [ "${SEM_TRAVA:-}" = "1" ]; then
  # cópia SEM trava: lê o contador, espera e grava (duas conexões leem o mesmo valor)
  $DB >/dev/null <<SQL
CREATE FUNCTION $COPIA(_key text, _limit integer, _window_seconds integer)
RETURNS TABLE(allowed boolean, current_count integer, retry_after integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS \$f\$
DECLARE v integer;
BEGIN
  SELECT count INTO v FROM public.rate_limit_buckets WHERE key = _key;
  v := coalesce(v, 0) + 1;
  PERFORM pg_sleep(0.3);
  INSERT INTO public.rate_limit_buckets(key, window_start, count, updated_at)
  VALUES (_key, now(), v, now())
  ON CONFLICT (key) DO UPDATE SET count = excluded.count, updated_at = excluded.updated_at;
  allowed := v <= _limit; current_count := v; retry_after := 0;
  RETURN NEXT;
END \$f\$;
GRANT EXECUTE ON FUNCTION $COPIA(text, integer, integer) TO service_role;
SQL
  TETO_FN=$COPIA
fi

# o juiz segura o portão; as N conexões esperam nele e saem juntas
( printf "SET application_name = 'teto-sms-juiz-%s';\nBEGIN;\nSELECT pg_advisory_xact_lock(%s);\nSELECT pg_sleep(300);\nCOMMIT;\n" "$$" "$PORTAO" \
  | $DB >/dev/null 2>&1 || true ) &
esperar "SELECT count(*) = 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = $PORTAO AND granted;" \
  "o juiz não pegou o portão"

i=1
while [ "$i" -le "$N" ]; do
  # a sequência do hook no banco, como o service_role: reserva, limites da
  # própria conta e do próprio IP (todos novos: passam) e o teto global
  cat >"$TMP/sql$i" <<SQL
SET application_name = 'teto-sms-w-$$';
SET ROLE service_role;
SELECT pg_advisory_lock_shared($PORTAO);
SELECT 'reserva=' || public.brizu_auth_sms_reservar(md5('$PREFIXO:$i') || md5('$PREFIXO:x$i'));
SELECT 'conta=' || allowed FROM public.rate_limit_check('$PREFIXO:conta:$i', 3, 600);
SELECT 'ip=' || allowed FROM public.rate_limit_check('$PREFIXO:ip:$i', 5, 600);
SELECT 'teto=' || allowed FROM $TETO_FN('$PREFIXO:global-hora', $TETO, 3600);
SQL
  { rc=0; $DB <"$TMP/sql$i" >"$TMP/o$i" 2>&1 || rc=$?; echo "$rc" >"$TMP/c$i"; } &
  i=$((i + 1))
done
esperar "SELECT count(*) = $N FROM pg_locks WHERE locktype = 'advisory' AND objid = $PORTAO AND NOT granted;" \
  "as $N conexões não chegaram ao portão"
$DB -c "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name = 'teto-sms-juiz-$$';" >/dev/null
wait

PODE=0
i=1
while [ "$i" -le "$N" ]; do
  [ "$(cat "$TMP/c$i")" = "0" ] || falha "conexão $i deu erro: $(tr '\n' ' ' <"$TMP/o$i")"
  grep -qx 'reserva=reservado' "$TMP/o$i" || falha "conexão $i não reservou: $(tr '\n' ' ' <"$TMP/o$i")"
  grep -qx 'conta=true' "$TMP/o$i" || falha "conexão $i barrada no limite da conta (devia passar)"
  grep -qx 'ip=true' "$TMP/o$i" || falha "conexão $i barrada no limite do IP (devia passar)"
  if grep -qx 'teto=true' "$TMP/o$i"; then PODE=$((PODE + 1)); fi
  i=$((i + 1))
done
CONT=$($DB -c "SELECT count FROM public.rate_limit_buckets WHERE key = '$PREFIXO:global-hora';")
[ "$PODE" = "$TETO" ] || falha "pode enviar $PODE de $N (teto $TETO): o teto global foi ultrapassado ou perdeu tentativa"
[ "$CONT" = "$N" ] || falha "o contador do teto ficou em $CONT (esperado $N: toda tentativa que chega ao teto conta)"
echo "ok: pedidos simultâneos, pode enviar exatamente o teto ($TETO de $N); o contador contou as $N tentativas"
