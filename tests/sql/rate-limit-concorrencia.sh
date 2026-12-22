#!/bin/sh
# Contrato de concorrência da RPC public.rate_limit_check (migração
# 20261124000000_brizu_schema_inicial.sql) contra o Supabase LOCAL.
#
# O que prova:
#   1. dedupe de booking_completed (limite 1, como recordCompletedBooking): N
#      chamadas SIMULTÂNEAS com a mesma chave -> exatamente 1 autorizada;
#   2. corrida forçada: a conexão A chama a RPC numa transação aberta e para
#      numa trava; a B, comprovadamente bloqueada pela linha de A (pg_stat_activity),
#      sai negada quando A confirma; se A desfaz (ROLLBACK), B é a única
#      autorizada (nada é contado em dobro);
#   3. limite de telemetria (limite L > 1, como marketplace-event): N > L
#      chamadas simultâneas -> exatamente L autorizadas;
#   4. só o service_role executa a função (anon e authenticated, não).
# Cada cenário roda várias vezes, com chave nova a cada rodada.
#
# Roda junto das demais verificações de banco local em `npm run test:db-local`
# (scripts/test-db-local.mjs executa todo tests/sql/*.sh). Sozinho:
#         sh tests/sql/rate-limit-concorrencia.sh        (padrão 2 rodadas; RODADAS=n para repetir mais)
# Requer: contêiner no ar (BRIZU_DB_CONTAINER, um banco descartável; outro é recusado). Apaga as chaves que criou no fim.
# Pode rodar em paralelo com outra cópia: portões e nomes são por execução.
# Precisa de `sleep` com frações de segundo (GNU coreutils, busybox ou o do Git
# Bash) e de `docker` no PATH.
#
# Prova de que o contrato pega uma implementação NÃO atômica: com uma cópia que
# lê, espera e grava (FUNCAO=public.<copia>), a rodada 1 falha em
# "dedupe autorizou 10 de 10 (esperado 1)" (conferido em 2026-11-30).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"
# chave POR EXECUÇÃO: o TOKEN desta execução (posse por execução, R15)
TOKEN=""
PREFIXO="conc-teste-rate-limit:sem-execucao"
RODADAS=${RODADAS:-2}  # padrão leve para o CI (~1 min por rodada sob carga)
# (o modo --limpar não usa RODADAS: uma variável inválida herdada não pode
# impedir a limpeza)
if [ "${1:-}" != "--limpar" ]; then
  case "$RODADAS" in
    '' | *[!0-9]* | 0) echo "FALHOU: RODADAS tem de ser inteiro >= 1 (veio '$RODADAS')" >&2; exit 1 ;;
  esac
fi
TMP=$(mktemp -d)

# ── limpeza por MARCADOR (R15): sobras de execuções mortas desta prova ──────────
# marcador: chaves 'conc-teste-rate-limit:<token>:...' e sessões
# rl-<x>-<pid> / juiz-rl-<pid> / trava-rl-<pid>, todas REGISTRADAS sob o token
# desta execução. Esta prova pode rodar em paralelo com outra cópia: só sai o
# que é de execução MORTA (token sem o lock de vida). Chave no formato antigo
# (PID no lugar do token) não tem posse verificável: nunca sai sozinha; o
# --limpar recusa e diz como resolver à mão.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="(application_name ~ '^(rl-[A-Za-z]+|juiz-rl|trava-rl)-[0-9]+\$'
    or application_name ~ '^rl-vida-[0-9a-f]{12}-(fg|vida)\$')"
CHAVES_MORTAS="key LIKE 'conc-teste-rate-limit:%'
    AND split_part(key, ':', 2) <> '${TOKEN:-sem-token}'
    AND CASE WHEN split_part(key, ':', 2) ~ '^[0-9a-f]{12}\$'
          THEN NOT provas_concorrencia.viva(split_part(key, ':', 2))
          -- formato antigo (PID, de antes do R15): sem posse verificável e
          -- idade não prova morte: NUNCA sai sozinha (o --limpar recusa)
          ELSE false END"
limpar_sobras() {
  # cópias vivas são toleradas; falha da consulta (999) não
  _v=$(encerrar_sessoes_mortas rate-limit "$SESSOES_DA_PROVA") || _v=999
  [ "$_v" -lt 999 ] || { echo "FALHOU: não consegui consultar as sessões da prova" >&2; return 1; }
  CHAVES_MORTAS="key LIKE 'conc-teste-rate-limit:%'
    AND split_part(key, ':', 2) <> '${TOKEN:-sem-token}'
    AND CASE WHEN split_part(key, ':', 2) ~ '^[0-9a-f]{12}\$'
          THEN NOT provas_concorrencia.viva(split_part(key, ':', 2))
          -- formato antigo (PID, de antes do R15): sem posse verificável e
          -- idade não prova morte: NUNCA sai sozinha (o --limpar recusa)
          ELSE false END"
  apagar_e_conferir "DELETE FROM public.rate_limit_buckets WHERE $CHAVES_MORTAS;" \
    "SELECT count(*) FROM public.rate_limit_buckets WHERE $CHAVES_MORTAS" || return 1
  registro_esquecer_mortas rate-limit \
    || { echo "FALHOU: não consegui esquecer as execuções mortas no registro" >&2; return 1; }
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  # no --limpar (o test-db-local roda uma prova por vez) uma cópia viva ou uma
  # sessão desconhecida da prova é falha: não dá para dizer "limpo" com ela
  V=$(encerrar_sessoes_mortas rate-limit "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova em modo EXCLUSIVO fica com esta limpeza até o fim: cada
  # execução o segura em modo compartilhado, então ocupado = execução no ar
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar rate-limit-concorrencia "limpar-rl-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco
  V=$(encerrar_sessoes_mortas rate-limit "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  limpar_sobras || exit 1
  # conferência global: nenhuma chave nem sessão da prova pode restar
  RESTO=$($DB -q -c "SELECT (SELECT count(*) FROM public.rate_limit_buckets WHERE key LIKE 'conc-teste-rate-limit:%')
      + (SELECT count(*) FROM pg_stat_activity WHERE $SESSOES_DA_PROVA)" 2>/dev/null || echo erro)
  if [ "$RESTO" != "0" ]; then
    echo "FALHOU: a limpeza não terminou (sobra: $RESTO)"
    LEG=$($DB -q -c "SELECT count(*) FROM public.rate_limit_buckets
        WHERE key LIKE 'conc-teste-rate-limit:%' AND split_part(key, ':', 2) !~ '^[0-9a-f]{12}\$'" 2>/dev/null || echo '?')
    [ "$LEG" = "0" ] || echo "  $LEG chave(s) da versão anterior (conc-teste-rate-limit:<PID>:...), sem posse verificável:
  confirme que nenhuma cópia antiga desta prova está rodando e apague à mão
  (DELETE FROM public.rate_limit_buckets WHERE key LIKE 'conc-teste-rate-limit:<PID>:%')"
    exit 1
  fi
  echo "limpo: rate-limit concorrência"
  exit 0
fi
OK=0

# Limpeza também em falha no meio: encerra as sessões desta execução (juízes,
# A/B e conexões no portão, todas com application_name terminado em -PID) e os
# processos em segundo plano ANTES de apagar as chaves, para nenhuma delas
# acordar depois e gravar resíduo.
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  $DB -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE $(registrada_desta) AND application_name <> 'rl-trinco-$$' AND pid <> pg_backend_pid();" >/dev/null 2>&1
  for j in $(jobs -p); do kill "$j" 2>/dev/null; done
  wait 2>/dev/null
  # pg_terminate_backend só sinaliza: espera as sessões sumirem antes do DELETE
  n=0
  while [ "$($DB -c "SELECT count(*) FROM pg_stat_activity
      WHERE $(registrada_desta) AND application_name <> 'rl-trinco-$$';" 2>/dev/null)" != "0" ] && [ "$n" -lt 100 ]; do
    n=$((n + 1))
    sleep 0.1
  done
  # a limpeza entra no resultado: chave ou sessão desta execução que sobrar é falha
  if ! apagar_e_conferir "DELETE FROM public.rate_limit_buckets WHERE key LIKE '$PREFIXO:%';" \
       "SELECT (SELECT count(*) FROM public.rate_limit_buckets WHERE key LIKE '$PREFIXO:%')
             + (SELECT count(*) FROM pg_stat_activity WHERE $(registrada_desta) AND application_name <> 'rl-trinco-$$')"; then
    OK=0
    ST=1
  fi
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  rm -rf "$TMP"
  # o "OK" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then
    echo "OK: rate_limit_check autoriza exatamente o limite sob concorrência ($RODADAS rodadas)"
  fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

# registra ESTA execução (token, sessão de vida); as chaves levam o token
execucao_registrar rl-vida rate-limit || exit 1
PREFIXO="conc-teste-rate-limit:$TOKEN"

# stderr: também aparece quando a falha acontece dentro de $(...)
falha() {
  echo "FALHOU: $*" >&2
  exit 1
}

# FUNCAO permite apontar o contrato para outra implementação (prova de que o
# teste pega uma versão não atômica); o padrão é a função de produção.
FUNCAO=${FUNCAO:-public.rate_limit_check}
# vai direto no SQL: só nome qualificado simples (esquema.funcao)
echo "$FUNCAO" | grep -Eq '^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$' ||
  falha "FUNCAO inválida: '$FUNCAO' (esperado esquema.funcao)"
# advisory locks usados só como portões deste teste, com chave POR EXECUÇÃO
# (duas cópias do script em paralelo não enxergam os portões uma da outra)
PORTAO=$((700000000 + $$ % 100000000 * 4))
TRAVA_A=$((PORTAO + 1))

# espera (até ~60 s) a consulta booleana devolver t; senão falha com a mensagem
esperar() { # "sql que devolve t/f" "mensagem"
  t=0
  until [ "$($DB -c "$1")" = "t" ]; do
    t=$((t + 1))
    [ "$t" -le 600 ] || falha "$2"
    sleep 0.1
  done
}

# TRINCO COMPARTILHADO: cópias desta prova rodam em paralelo, cada uma com o
# trinco em modo compartilhado (registrado sob o token); o --limpar o pega em
# modo exclusivo e só limpa sem nenhuma execução no ar. Sai no fim, com as
# sessões desta execução (execucao_encerrar). Roda DESTACADO (subshell com &),
# fora dos jobs: os `wait` sem PID da prova não esperam por ele.
( printf "SET application_name = 'rl-trinco-%s';\nSELECT pg_advisory_lock_shared(hashtextextended('rate-limit-concorrencia', 0));\nSELECT pg_sleep(3600);\n" "$$" \
  | reg_db >/dev/null 2>&1 & )
esperar "SELECT count(*) = 1 FROM pg_stat_activity WHERE application_name = 'rl-trinco-$$' AND wait_event = 'PgSleep';" \
  "não consegui o trinco compartilhado da prova (um --limpar em andamento?)"
# sobras de execuções mortas (as de cópias vivas ficam), já sob o trinco
# compartilhado: um --limpar não roda ao mesmo tempo
limpar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior" >&2; exit 1; }

# o "juiz" segura um advisory lock numa transação até ser cancelado
segurar() { # nome chave
  {
    printf "SET application_name = '%s';\nBEGIN;\nSELECT pg_advisory_xact_lock(%s);\nSELECT pg_sleep(300);\nCOMMIT;\n" \
      "$1" "$2" | reg_db >/dev/null 2>&1 || true
  } &
  esperar "SELECT count(*) = 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = $2 AND granted;" \
    "o juiz $1 não pegou o lock $2"
}
soltar() { # nome
  $DB -c "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name = '$1';" >/dev/null
}

# uma chamada como o servidor faz (papel service_role); imprime t ou f
chamar() { # chave limite janela [application_name]
  printf "SET application_name = '%s';\nSET ROLE service_role;\nSELECT allowed FROM %s('%s', %s, %s);\n" \
    "${4:-rl-chamada-$$}" "$FUNCAO" "$1" "$2" "$3" | reg_db | tail -1
}

# N chamadas SIMULTÂNEAS: cada conexão espera no portão (advisory lock
# compartilhado) segurado pelo juiz; quando as N estão esperando (conferido em
# pg_locks, só com a chave desta execução), o juiz é cancelado, o portão abre e
# todas chamam a RPC juntas.
simultaneas() { # chave limite janela n -> imprime quantas foram autorizadas
  segurar "juiz-rl-$$" "$PORTAO"
  i=0
  while [ "$i" -lt "$4" ]; do
    # tudo o que não é a RPC vem ANTES do portão: aberto o portão, o próximo
    # comando de cada conexão já é a chamada
    printf "SET application_name = 'rl-w-%s';\nSET ROLE service_role;\nSELECT pg_advisory_lock_shared(%s);\nSELECT allowed FROM %s('%s', %s, %s);\n" \
      "$$" "$PORTAO" "$FUNCAO" "$1" "$2" "$3" >"$TMP/sql$i"
    # cada conexão guarda a saída E o código do psql: erro não vira "negada"
    {
      rc=0
      reg_db <"$TMP/sql$i" >"$TMP/o$i" 2>&1 || rc=$?
      echo "$rc" >"$TMP/c$i"
    } &
    i=$((i + 1))
  done
  esperar "SELECT count(*) = $4 FROM pg_locks WHERE locktype = 'advisory' AND objid = $PORTAO AND NOT granted;" \
    "as $4 conexões não chegaram ao portão"
  soltar "juiz-rl-$$"
  wait
  i=0
  while [ "$i" -lt "$4" ]; do
    [ "$(cat "$TMP/c$i")" = "0" ] || falha "conexão $i deu erro: $(tr '\n' ' ' <"$TMP/o$i")"
    tail -1 "$TMP/o$i" | grep -Eq '^(t|f)$' || falha "conexão $i não respondeu t/f: $(tr '\n' ' ' <"$TMP/o$i")"
    i=$((i + 1))
  done
  cat "$TMP"/o* | grep -c '^t$' || true
  rm -f "$TMP"/o* "$TMP"/c* "$TMP"/sql*
}

# Corrida FORÇADA, sem sleep: A chama a RPC numa transação e fica presa na
# TRAVA_A (segurada pelo juiz) com a linha do contador já gravada e não
# confirmada. Só com A comprovadamente parada ali (pg_locks) B é lançada, e só
# com B comprovadamente bloqueada POR A (pg_blocking_pids de B contém o pid de
# A) o juiz solta e A termina com $2 (COMMIT ou ROLLBACK).
corrida() { # chave COMMIT|ROLLBACK -> grava A e B em $TMP/a e $TMP/b
  segurar "trava-rl-$$" "$TRAVA_A"
  printf "SET application_name = 'rl-A-%s';\nBEGIN;\nSET LOCAL ROLE service_role;\nSELECT allowed FROM %s('%s', 1, 86400);\nSELECT pg_advisory_xact_lock(%s);\n%s;\n" \
    "$$" "$FUNCAO" "$1" "$TRAVA_A" "$2" | reg_db >"$TMP/a" &
  esperar "SELECT count(*) = 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = $TRAVA_A AND NOT granted;" \
    "A não chegou à trava depois da RPC"
  chamar "$1" 1 86400 "rl-B-$$" >"$TMP/b" &
  esperar "SELECT count(*) = 1 FROM pg_stat_activity b, pg_stat_activity a
      WHERE b.application_name = 'rl-B-$$' AND a.application_name = 'rl-A-$$'
        AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid));" \
    "B não ficou bloqueada por A"
  soltar "trava-rl-$$"
  wait
}

# 4. permissões
P=$($DB -c "SELECT has_function_privilege('anon','public.rate_limit_check(text,integer,integer)','execute')::text
  || has_function_privilege('authenticated','public.rate_limit_check(text,integer,integer)','execute')::text
  || has_function_privilege('service_role','public.rate_limit_check(text,integer,integer)','execute')::text;")
[ "$P" = "falsefalsetrue" ] || falha "permissões da função: $P (esperado só service_role)"

r=1
while [ "$r" -le "$RODADAS" ]; do
  # 1. dedupe de booking_completed: 10 simultâneas, limite 1
  N=$(simultaneas "$PREFIXO:booking:$r" 1 86400 10)
  [ "$N" = "1" ] || falha "rodada $r: dedupe autorizou $N de 10 (esperado 1)"
  CONT=$($DB -c "SELECT count FROM public.rate_limit_buckets WHERE key = '$PREFIXO:booking:$r';")
  [ "$CONT" = "10" ] || falha "rodada $r: contador do dedupe = $CONT (esperado 10)"

  # 2a. corrida forçada com COMMIT: B esperou a linha de A e sai negada
  K="$PREFIXO:forcada-commit:$r"
  corrida "$K" COMMIT
  A=$(grep -E '^(t|f)$' "$TMP/a" | head -1)
  B=$(cat "$TMP/b")
  [ "$A" = "t" ] || falha "rodada $r: A (primeira) não foi autorizada: '$A'"
  [ "$B" = "f" ] || falha "rodada $r: B autorizada junto com A (dupla autorização)"

  # 2b. corrida forçada com ROLLBACK: A desfaz; B (que esperava) é a única autorizada
  K="$PREFIXO:forcada-rollback:$r"
  corrida "$K" ROLLBACK
  B=$(cat "$TMP/b")
  [ "$B" = "t" ] || falha "rodada $r: após o ROLLBACK de A, B devia ser autorizada"
  C=$(chamar "$K" 1 86400)
  [ "$C" = "f" ] || falha "rodada $r: depois de B, uma terceira chamada foi autorizada"

  # 3. limite de telemetria: 12 simultâneas, limite 5 -> exatamente 5
  N=$(simultaneas "$PREFIXO:telemetria:$r" 5 3600 12)
  [ "$N" = "5" ] || falha "rodada $r: telemetria autorizou $N de 12 (esperado 5)"

  # contador final bate com o número de chamadas (nenhuma se perdeu)
  CONT=$($DB -c "SELECT count FROM public.rate_limit_buckets WHERE key = '$PREFIXO:telemetria:$r';")
  [ "$CONT" = "12" ] || falha "rodada $r: contador da telemetria = $CONT (esperado 12)"

  echo "rodada $r ok"
  r=$((r + 1))
done
# o "OK" sai no limpar, depois de conferida a limpeza
OK=1
