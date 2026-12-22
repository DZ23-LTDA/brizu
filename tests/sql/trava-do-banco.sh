#!/bin/sh
# A trava única de quem grava no banco local (scripts/db/segurar-trava-do-banco.sh):
#   1. duas execuções se enfileiram: a 2ª só começa depois que a 1ª termina, e
#      enquanto espera a sessão dela está PARADA na trava consultiva;
#   2. o comando que falha solta a trava, e o código dele volta; o comando lê
#      a entrada do auxiliar (2b);
#   3. auxiliar morto com SIGKILL (sem trap): o vigia encerra o comando na hora
#      e só depois solta a trava, bem antes do prazo; quando a trava volta,
#      nenhum escritor antigo está vivo; morto antes de liberar o comando (3b)
#      ou antes de o vigia existir (3d), o comando não roda e a trava sai;
#   4. a sessão da trava cai no meio: o comando é encerrado e o auxiliar sai 1;
#   5. o prazo (máximo menos a margem) vence: o comando é encerrado, sai 124,
#      também quando ele ignora o TERM (5b: só o KILL o derruba);
#   6. reentrância só com posse real: a marca dentro da aquisição passa; a marca
#      isolada, inventada ou de uma aquisição que acabou é recusada;
#   7. valores sem sentido (máximo 0, margem abaixo de 30 s, zero à esquerda)
#      são recusados;
#   8. --limpar poupa a execução viva e limpa a registrada que morreu ou cujo
#      pid foi reaproveitado por outro processo.
# Usa uma chave própria por execução (nunca a do test-db-local, que a segura
# enquanto roda este roteiro) e não grava dado nenhum: só travas consultivas.
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS). Sozinha:
#         sh tests/sql/trava-do-banco.sh
set -eu
export MSYS_NO_PATHCONV=1
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
AUX="$RAIZ/scripts/db/segurar-trava-do-banco.sh"
. "$RAIZ/scripts/db/alvo-do-banco.sh"
DB=$(alvo_do_banco) || exit 2
exigir_descartavel "$DB"
# cada execução registra a sua chave (arquivo com o nome da chave, o pid do
# roteiro e a hora em que esse processo nasceu) e apaga o registro quando
# termina; o que sobra é de uma execução morta
REGISTRO=/tmp/brizu-trava-do-banco-execucoes
# a hora de nascimento do processo $1: o campo starttime do /proc/<pid>/stat
# (Linux e Git Bash); sem /proc, o lstart do ps. Com o pid, distingue a execução
# de um processo posterior que reaproveitou o mesmo número
inicio_de() {
  ini_linha=""
  if { read -r ini_linha < "/proc/$1/stat"; } 2> /dev/null; then
    ini_linha=${ini_linha##*) }
    # shellcheck disable=SC2086
    set -- $ini_linha
    echo "${20:-}"
  else
    ps -o lstart= -p "$1" 2> /dev/null | tr -s ' ' '_'
  fi
}
# --limpar (contrato R15 do test-db-local, que o roda antes e depois da prova):
# só para as execuções registradas cujo roteiro morreu (o pid não existe mais ou
# é de outro processo, nascido em outra hora), encerra as sessões que seguram ou
# esperam a chave delas e as sessões "<marca>-sql" dessas marcas; não roda os
# casos. Execução viva (de outro terminal) e sessões de qualquer outra trava
# ficam intactas.
if [ "${1:-}" = "--limpar" ]; then
  N=0
  for R in "$REGISTRO"/brizu-trava-teste-*; do
    [ -f "$R" ] || continue
    C=${R##*/}
    case "$C" in brizu-trava-teste-[0-9a-f]*) ;; *) continue ;; esac
    case "$C" in *[!a-z0-9-]*) continue ;; esac
    DONO=""
    INICIO=""
    { read -r DONO INICIO < "$R"; } 2> /dev/null || true
    case "$DONO" in
      "" | *[!0-9]*) ;;
      *) kill -0 "$DONO" 2> /dev/null && [ "$(inicio_de "$DONO")" = "$INICIO" ] && continue ;;
    esac
    DA="l.locktype = 'advisory' and l.objsubid = 1
      and l.classid::bigint = ((hashtext('$C')::bigint >> 32) & 4294967295)
      and l.objid::bigint = (hashtext('$C')::bigint & 4294967295)"
    M=$(docker exec "$DB" psql -U postgres -d postgres -At -q -c "select count(pg_terminate_backend(a.pid))
      from pg_stat_activity a
     where a.pid in (select l.pid from pg_locks l where $DA)
        or a.application_name in (select s.application_name || '-sql'
                                    from pg_locks l join pg_stat_activity s on s.pid = l.pid
                                   where $DA)") || exit 1
    N=$((N + M))
    rm -f -- "$R"
  done
  echo "limpeza da trava do banco: $N sessão(ões) encerrada(s)"
  exit 0
fi
CHAVE="brizu-trava-teste-$(od -An -N4 -tx4 /dev/urandom | tr -d ' \n')"
export BRIZU_TRAVA_CHAVE="$CHAVE"
mkdir -p "$REGISTRO"
echo "$$ $(inicio_de $$)" > "$REGISTRO/$CHAVE"
unset BRIZU_TRAVA_DO_BANCO
T=$(mktemp -d "/tmp/trava-do-banco.XXXXXX")
# a linha de pg_locks da trava consultiva pg_advisory_lock(bigint) desta chave
# (classid = 32 bits altos, objid = 32 baixos, objsubid = 1)
DA_CHAVE="l.locktype = 'advisory' and l.objsubid = 1
  and l.classid::bigint = ((hashtext('$CHAVE')::bigint >> 32) & 4294967295)
  and l.objid::bigint = (hashtext('$CHAVE')::bigint & 4294967295)"
psql_db() { docker exec "$DB" psql -U postgres -d postgres -At -q -c "$1"; }
limpar() {
  st=$?
  set +e
  for J in $(jobs -p); do kill "$J" 2> /dev/null; done
  for P in "$T"/*.pid; do [ -e "$P" ] && kill "$(cat "$P")" 2> /dev/null; done
  # nenhuma sessão desta chave pode sobrar
  psql_db "select pg_terminate_backend(l.pid) from pg_locks l where $DA_CHAVE" > /dev/null 2>&1
  rm -f -- "$REGISTRO/$CHAVE"
  case "$T" in /tmp/trava-do-banco.*) rm -rf -- "$T" ;; esac
  [ "$st" = "0" ] && echo "ok: trava do banco"
  exit "$st"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP
falhou() { echo "FALHOU: $1"; exit 1; }
quem_segura() { psql_db "select count(*) from pg_locks l where $DA_CHAVE and l.granted"; }
esperando() { psql_db "select count(*) from pg_locks l where $DA_CHAVE and not l.granted"; }
esperar_arquivo() { # $1 = arquivo, $2 = segundos
  for _ in $(seq 1 "$2"); do [ -e "$1" ] && return 0; sleep 1; done
  return 1
}
vivo() { kill -0 "$(cat "$1")" 2> /dev/null; }
esperar_morte() { # $1 = arquivo .pid, $2 = segundos
  for _ in $(seq 1 "$2"); do vivo "$1" || return 0; sleep 1; done
  return 1
}
# comando de teste: grava o próprio pid e dorme (o pid passa a ser o do sleep)
dorminhoco() { echo "echo \$\$ > '$T/$1.pid'; touch '$T/$1-ini'; exec sleep 60"; }

# 1. fila: A segura até o teste mandar soltar (sem prazo fixo: numa máquina
#    carregada B pode levar segundos para chegar à fila); B tem de esperar A
sh "$AUX" -- sh -c "touch '$T/a-ini'; until [ -e '$T/a-solta' ]; do sleep 0.2; done; touch '$T/a-fim'" 2> /dev/null &
PA=$!
esperar_arquivo "$T/a-ini" 60 || falhou "A não começou"
sh "$AUX" -- sh -c "touch '$T/b-ini'" 2> /dev/null &
PB=$!
N=0
for _ in $(seq 1 60); do N=$(esperando); [ "$N" = "1" ] && break; sleep 0.5; done
[ "$N" = "1" ] || falhou "B não ficou parada na trava de A ($N esperando)"
sleep 1
touch "$T/a-solta"
[ ! -e "$T/b-ini" ] || falhou "B começou com A ainda segurando a trava"
wait "$PA" || falhou "A terminou com erro"
wait "$PB" || falhou "B terminou com erro"
[ -e "$T/b-ini" ] || falhou "B não rodou depois de A"
[ "$(stat -c %Y "$T/b-ini")" -ge "$(stat -c %Y "$T/a-fim")" ] || falhou "B começou antes de A terminar"
[ "$(quem_segura)" = "0" ] || falhou "a trava ficou presa depois da fila"
echo "  fila: B esperou A terminar; a trava saiu"

# 2. comando que falha solta a trava, e o código dele volta
S=0
sh "$AUX" -- sh -c "exit 7" 2> /dev/null || S=$?
[ "$S" = "7" ] || falhou "o auxiliar devia sair com o código do comando (7), saiu com $S"
[ "$(quem_segura)" = "0" ] || falhou "o comando falhou e a trava ficou presa"
BRIZU_TRAVA_ESPERA=10 sh "$AUX" -- true 2> /dev/null || falhou "a trava não voltou depois do comando que falhou"
echo "  comando que falha: código devolvido e a trava solta"

# 2b. o comando lê a entrada do auxiliar (não um /dev/null)
printf 'entrada-da-trava\n' | sh "$AUX" -- cat > "$T/entrada" 2> /dev/null || falhou "2b: o auxiliar saiu com erro"
[ "$(cat "$T/entrada")" = "entrada-da-trava" ] || falhou "o comando não recebeu a entrada do auxiliar"
echo "  entrada: o comando lê o que chega ao auxiliar"

# 3. auxiliar morto sem trap (SIGKILL só no pid dele; o cliente da sessão da
#    trava segue vivo): o vigia mata o comando na hora e só depois solta a
#    trava, muito antes do prazo (MAXIMO - MARGEM = 90 s)
BRIZU_TRAVA_MAXIMO=120 BRIZU_TRAVA_MARGEM=30 sh "$AUX" -- sh -c "$(dorminhoco c)" 2> /dev/null &
PC=$!
esperar_arquivo "$T/c-ini" 60 || falhou "C não começou"
kill -9 "$PC" 2> /dev/null || true
wait "$PC" 2> /dev/null || true
LIVRE=0
for _ in $(seq 1 20); do
  if [ "$(quem_segura)" = "0" ]; then
    ! vivo "$T/c.pid" || falhou "a trava de C saiu com o comando ainda vivo"
    LIVRE=1
    break
  fi
  sleep 1
done
[ "$LIVRE" = "1" ] || falhou "o auxiliar morreu e a trava de C não saiu em 20 s"
! vivo "$T/c.pid" || falhou "o vigia não encerrou o comando de C"
BRIZU_TRAVA_ESPERA=10 sh "$AUX" -- true 2> /dev/null || falhou "a trava de C não voltou"
echo "  auxiliar morto: o comando morreu e só então a trava voltou"

# 3b. auxiliar morto com SIGKILL ANTES de liberar o comando (parado na barreira,
#     já com a trava): o comando desiste e nunca roda sem vigia, e a trava sai
#     sem esperar o máximo (a pausa de 20 s, bem maior que o atraso do teste
#     para ver a trava, garante que a morte cai antes da liberação)
BRIZU_TRAVA_PAUSA_ANTES_DE_LIBERAR=20 sh "$AUX" -- sh -c "touch '$T/j-rodou'" 2> /dev/null &
PJ=$!
for _ in $(seq 1 60); do [ "$(quem_segura)" = "1" ] && break; sleep 1; done
[ "$(quem_segura)" = "1" ] || falhou "3b: o auxiliar não pegou a trava"
sleep 1
kill -9 "$PJ" 2> /dev/null || true
wait "$PJ" 2> /dev/null || true
LIVRE=0
for _ in $(seq 1 20); do [ "$(quem_segura)" = "0" ] && LIVRE=1 && break; sleep 1; done
[ ! -e "$T/j-rodou" ] || falhou "o comando rodou depois de o auxiliar morrer antes de liberá-lo"
[ "$LIVRE" = "1" ] || falhou "3b: o auxiliar morreu antes de liberar e a trava não saiu em 20 s"
echo "  auxiliar morto antes de liberar: o comando nunca rodou e a trava saiu"

# 3d. auxiliar morto com SIGKILL logo depois de pegar a trava, antes até de o
#     vigia existir: o guardião da sessão derruba a trava sem esperar o máximo
BRIZU_TRAVA_PAUSA_ANTES_DE_LIBERAR=20 sh "$AUX" -- sh -c "touch '$T/o-rodou'" 2> /dev/null &
PO=$!
for _ in $(seq 1 600); do [ "$(quem_segura)" = "1" ] && break; sleep 0.1; done
kill -9 "$PO" 2> /dev/null || true
wait "$PO" 2> /dev/null || true
LIVRE=0
for _ in $(seq 1 20); do [ "$(quem_segura)" = "0" ] && LIVRE=1 && break; sleep 1; done
[ ! -e "$T/o-rodou" ] || falhou "3d: o comando rodou depois de o auxiliar morrer"
[ "$LIVRE" = "1" ] || falhou "3d: o auxiliar morreu logo depois de pegar a trava e ela não saiu em 20 s"
echo "  auxiliar morto logo depois de pegar a trava: a trava saiu sem esperar o máximo"

# 3c. KILL no GRUPO inteiro do auxiliar (ele, o cliente da sessão da trava e o
#     que mais estiver no grupo dele) com o comando rodando: o vigia, em grupo
#     próprio, sobrevive e mata o comando na hora
bash -c 'f=$1; shift; set -m; "$@" & echo $! > "$f"; wait $!' _ "$T/k.grp" \
  env BRIZU_TRAVA_MAXIMO=60 BRIZU_TRAVA_MARGEM=30 sh "$AUX" -- sh -c "$(dorminhoco k)" 2> /dev/null &
PK=$!
esperar_arquivo "$T/k-ini" 60 || falhou "3c: o comando não começou"
bash -c 'kill -KILL -- "-$1"' _ "$(cat "$T/k.grp")" 2> /dev/null || true
wait "$PK" 2> /dev/null || true
esperar_morte "$T/k.pid" 5 || falhou "KILL no grupo do auxiliar e o comando seguiu vivo por mais de 5 s"
psql_db "select pg_terminate_backend(l.pid) from pg_locks l where $DA_CHAVE and l.granted" > /dev/null
echo "  KILL no grupo do auxiliar: o vigia sobreviveu e matou o comando"

# 4. a sessão da trava cai no meio: o comando é encerrado, o auxiliar sai 1
S=0
sh "$AUX" -- sh -c "$(dorminhoco d)" 2> /dev/null &
PD=$!
esperar_arquivo "$T/d-ini" 60 || falhou "D não começou"
psql_db "select pg_terminate_backend(l.pid) from pg_locks l where $DA_CHAVE and l.granted" > /dev/null
esperar_morte "$T/d.pid" 5 || falhou "a sessão caiu e o comando de D seguiu vivo por mais de 5 s"
wait "$PD" || S=$?
[ "$S" = "1" ] || falhou "a sessão caiu e o auxiliar devia sair 1, saiu com $S"
echo "  sessão caiu: o comando morreu em até 5 s e o auxiliar saiu 1"

# 4b. sessão SQL que o comando deixou para trás ("<marca>-sql", como nos
#     executores) é encerrada ANTES de a trava sair
sh "$AUX" -- sh -c "docker exec -e PGAPPNAME=\"\$BRIZU_TRAVA_DO_BANCO-sql\" '$DB' psql -U postgres -d postgres -At -q -c 'select pg_sleep(60)' > /dev/null 2>&1 &
  echo \"\$BRIZU_TRAVA_DO_BANCO\" > '$T/marca-sql'; sleep 2" 2> /dev/null || falhou "4b: o auxiliar saiu com erro"
M=$(cat "$T/marca-sql")
[ "$(psql_db "select count(*) from pg_stat_activity where application_name like '$M-%'")" = "0" ] \
  || falhou "a sessão SQL do comando sobrou depois da trava"
[ "$(quem_segura)" = "0" ] || falhou "4b: a trava ficou presa"
echo "  sessão SQL do comando: encerrada antes de a trava sair"

# 4c. o processo principal do comando morre com SIGKILL e deixa um filho órfão
#     (como um Playwright cujo bash morreu): o grupo inteiro sai antes da trava
sh "$AUX" -- sh -c "sleep 60 & echo \$! > '$T/i.pid'; touch '$T/i-ini'; kill -9 \$\$" 2> /dev/null || true
[ -e "$T/i-ini" ] || falhou "4c: o comando não começou"
! vivo "$T/i.pid" || falhou "o filho órfão do comando seguiu vivo depois de a trava sair"
[ "$(quem_segura)" = "0" ] || falhou "4c: a trava ficou presa"
echo "  filho órfão do comando: encerrado antes de a trava sair"

# 5. o prazo vence: MAXIMO - MARGEM = 12 s
S=0
BRIZU_TRAVA_MAXIMO=42 BRIZU_TRAVA_MARGEM=30 sh "$AUX" -- sh -c "$(dorminhoco e)" 2> /dev/null || S=$?
[ "$S" = "124" ] || falhou "o prazo venceu e o auxiliar devia sair 124, saiu com $S"
esperar_morte "$T/e.pid" 10 || falhou "o prazo venceu e o comando de E seguiu vivo"
[ "$(quem_segura)" = "0" ] || falhou "o prazo venceu e a trava ficou presa"
echo "  prazo vencido: o comando parou, saída 124 e a trava solta"

# 5b. o prazo vence com um comando que IGNORA o TERM (o sinal ignorado passa
#     pelo exec): só o KILL o derruba, e ainda dentro da margem
S=0
BRIZU_TRAVA_MAXIMO=42 BRIZU_TRAVA_MARGEM=30 sh "$AUX" -- sh -c "trap '' TERM; $(dorminhoco m)" 2> /dev/null || S=$?
[ "$S" = "124" ] || falhou "5b: o prazo venceu e o auxiliar devia sair 124, saiu com $S"
! vivo "$T/m.pid" || falhou "5b: o comando que ignora o TERM seguiu vivo depois da soltura"
[ "$(quem_segura)" = "0" ] || falhou "5b: o prazo venceu e a trava ficou presa"
echo "  prazo vencido com TERM ignorado: o KILL derrubou o comando antes de a trava sair"

# 6. reentrância só com posse real
S=0
BRIZU_TRAVA_DO_BANCO=brizu-trava-1-abcd sh "$AUX" -- touch "$T/f-isolada" 2> /dev/null || S=$?
[ "$S" = "1" ] && [ ! -e "$T/f-isolada" ] || falhou "a marca inventada devia ser recusada (saiu $S)"
S=0
BRIZU_TRAVA_DO_BANCO=1 sh "$AUX" --conferir 2> /dev/null || S=$?
[ "$S" = "1" ] || falhou "a marca antiga (1) devia ser recusada"
S=0
sh "$AUX" --conferir 2> /dev/null || S=$?
[ "$S" = "1" ] || falhou "--conferir fora da trava devia recusar"
sh "$AUX" -- sh -c "echo \"\$BRIZU_TRAVA_DO_BANCO\" > '$T/marca'; sh '$AUX' --conferir && sh '$AUX' -- touch '$T/f-dentro'" 2> /dev/null \
  || falhou "reentrante: dentro da aquisição devia passar"
[ -e "$T/f-dentro" ] || falhou "reentrante: o comando de dentro não rodou"
S=0
BRIZU_TRAVA_DO_BANCO="$(cat "$T/marca")" sh "$AUX" --conferir 2> /dev/null || S=$?
[ "$S" = "1" ] || falhou "a marca de uma aquisição que acabou devia ser recusada"
# a marca VIVA de H, usada por um processo de fora da árvore dela, é recusada
sh "$AUX" -- sh -c "echo \"\$BRIZU_TRAVA_DO_BANCO\" > '$T/marca-h'; $(dorminhoco h)" 2> /dev/null &
PH=$!
esperar_arquivo "$T/h-ini" 60 || falhou "H não começou"
S=0
BRIZU_TRAVA_DO_BANCO="$(cat "$T/marca-h")" sh "$AUX" -- touch "$T/f-fora" 2> /dev/null || S=$?
[ "$S" = "1" ] && [ ! -e "$T/f-fora" ] || falhou "a marca viva usada fora da árvore devia ser recusada (saiu $S)"
kill "$(cat "$T/h.pid")" 2> /dev/null || true
wait "$PH" 2> /dev/null || true
esperar_morte "$T/h.pid" 10 || falhou "H não terminou"
[ "$(quem_segura)" = "0" ] || falhou "reentrante: a trava ficou presa"
echo "  reentrância: só passa com a sessão dona viva"

# 7. valores sem sentido são recusados antes de pegar a trava
for V in "BRIZU_TRAVA_MAXIMO=0" "BRIZU_TRAVA_MARGEM=29" "BRIZU_TRAVA_ESPERA=0" "BRIZU_TRAVA_MAXIMO=39 BRIZU_TRAVA_MARGEM=30" "BRIZU_TRAVA_MARGEM=038" "BRIZU_TRAVA_CHAVE=outra-trava"; do
  S=0
  env $V sh "$AUX" -- touch "$T/g" 2> /dev/null || S=$?
  [ "$S" = "2" ] && [ ! -e "$T/g" ] || falhou "$V devia ser recusado (saiu $S)"
done
echo "  valores sem sentido: recusados"

# 8. --limpar só alcança execução registrada cujo roteiro morreu: com o dono
#    vivo, a sessão de outra execução segue segurando a trava dela
C2="brizu-trava-teste-$(od -An -N4 -tx4 /dev/urandom | tr -d ' \n')"
DA_C2="l.locktype = 'advisory' and l.objsubid = 1
  and l.classid::bigint = ((hashtext('$C2')::bigint >> 32) & 4294967295)
  and l.objid::bigint = (hashtext('$C2')::bigint & 4294967295)"
sleep 120 &
DONO_C2=$!
sleep 1  # no Git Bash a hora do /proc muda no exec do sleep: ler depois dele
echo "$DONO_C2 $(inicio_de "$DONO_C2")" > "$REGISTRO/$C2"
BRIZU_TRAVA_CHAVE="$C2" sh "$AUX" -- sh -c "$(dorminhoco l)" 2> /dev/null &
PL=$!
esperar_arquivo "$T/l-ini" 60 || falhou "8: a outra execução não começou"
sh "$RAIZ/tests/sql/trava-do-banco.sh" --limpar > /dev/null || falhou "8: --limpar saiu com erro"
[ "$(psql_db "select count(*) from pg_locks l where $DA_C2 and l.granted")" = "1" ] \
  || falhou "--limpar derrubou a sessão de uma execução viva"
vivo "$T/l.pid" || falhou "--limpar matou o comando de uma execução viva"
[ -e "$REGISTRO/$C2" ] || falhou "--limpar apagou o registro de uma execução viva"
# o mesmo pid, vivo, mas com outra hora de nascimento: é um processo posterior
# que reaproveitou o número, e a execução registrada está morta
echo "$DONO_C2 1" > "$REGISTRO/$C2"
sh "$RAIZ/tests/sql/trava-do-banco.sh" --limpar > /dev/null || falhou "8: --limpar saiu com erro"
[ "$(psql_db "select count(*) from pg_locks l where $DA_C2")" = "0" ] \
  || falhou "--limpar tratou o pid reaproveitado como execução viva"
[ ! -e "$REGISTRO/$C2" ] || falhou "--limpar não apagou o registro do pid reaproveitado"
esperar_morte "$T/l.pid" 10 || falhou "8: a sessão caiu e o comando seguiu vivo"
wait "$PL" 2> /dev/null || true
kill "$DONO_C2" 2> /dev/null || true
wait "$DONO_C2" 2> /dev/null || true
# dono que morreu de vez: outra execução registrada, com o pid de um processo
# que já acabou
C3="brizu-trava-teste-$(od -An -N4 -tx4 /dev/urandom | tr -d ' \n')"
DA_C3="l.locktype = 'advisory' and l.objsubid = 1
  and l.classid::bigint = ((hashtext('$C3')::bigint >> 32) & 4294967295)
  and l.objid::bigint = (hashtext('$C3')::bigint & 4294967295)"
sleep 120 &
DONO_C3=$!
sleep 1
echo "$DONO_C3 $(inicio_de "$DONO_C3")" > "$REGISTRO/$C3"
BRIZU_TRAVA_CHAVE="$C3" sh "$AUX" -- sh -c "$(dorminhoco n)" 2> /dev/null &
PN=$!
esperar_arquivo "$T/n-ini" 60 || falhou "8: a execução de C3 não começou"
kill "$DONO_C3" 2> /dev/null || true
wait "$DONO_C3" 2> /dev/null || true
sh "$RAIZ/tests/sql/trava-do-banco.sh" --limpar > /dev/null || falhou "8: --limpar saiu com erro"
[ "$(psql_db "select count(*) from pg_locks l where $DA_C3")" = "0" ] \
  || falhou "--limpar não encerrou a sessão da execução morta"
[ ! -e "$REGISTRO/$C3" ] || falhou "--limpar não apagou o registro da execução morta"
esperar_morte "$T/n.pid" 10 || falhou "8: a sessão de C3 caiu e o comando seguiu vivo"
wait "$PN" 2> /dev/null || true
[ "$(quem_segura)" = "0" ] || falhou "8: a trava desta execução ficou presa"
echo "  --limpar: poupa a execução viva e limpa a morta e a de pid reaproveitado"
