#!/usr/bin/env bash
# A trava ÚNICA de quem GRAVA no banco local: a mesma do test-db-local
# (pg_advisory_lock(hashtext('brizu-test-db-local')) no banco postgres,
# scripts/test-db-local.mjs). Todo executor que semeia ou grava (os e2e de
# scripts/e2e/*-banco-local.sh) roda sob ela; assim um e2e nunca grava no meio de
# uma rodada do test-db-local nem de outro e2e. A flock /tmp/brizu-ci.lock do
# brizu-app-dev continua servindo para o uso do contêiner, mas a garantia do
# BANCO é esta.
#
#   sh scripts/db/segurar-trava-do-banco.sh -- <comando> [argumentos...]
#   sh scripts/db/segurar-trava-do-banco.sh --conferir
#
# Rodar: abre uma sessão psql (application_name único, a "marca") que pega a
# trava e a segura por no máximo BRIZU_TRAVA_MAXIMO segundos; roda o comando com
# BRIZU_TRAVA_DO_BANCO=<marca>. A vida do comando fica PRESA à da sessão:
#   - um vigia (processo à parte, que sobrevive até a um SIGKILL do auxiliar)
#     confere a sessão a cada segundo; se ela cair, mata na hora (KILL) o grupo
#     de processos do comando (que inclui filhos órfãos) e as sessões SQL dele;
#     se o AUXILIAR morrer (SIGKILL, sem trap), mata o comando, confirma que ele
#     e as sessões SQL dele acabaram e só então derruba a sessão da trava (sem
#     a confirmação, a trava fica até expirar); quando faltam BRIZU_TRAVA_MARGEM
#     segundos para o máximo, encerra o grupo (TERM e depois KILL). A margem
#     mínima (30 s) cobre o pior caso desse encerramento (até 5 s de TERM, 5 s
#     de KILL e 10 s esperando as sessões SQL) antes de a sessão expirar;
#   - na saída, com erro ou sem, o trap encerra o grupo do comando, encerra as
#     sessões SQL que ele abriu (application_name "<marca>-...", o padrão dos
#     executores) e ESPERA que acabem; só então solta a trava. Sem essa
#     confirmação, NÃO solta: a trava fica presa até expirar sozinha.
# Sai com o código do comando; sai 1 se a sessão caiu, 124 se o prazo venceu e
# 130, 143 ou 129 se o auxiliar recebeu INT, TERM ou HUP.
# Riscos que sobram (registrados):
#   - se a sessão da trava for derrubada POR FORA (pg_terminate_backend, queda do
#     banco), o PostgreSQL solta a trava no ato e o vigia leva até ~1 s para
#     notar (no Windows, mais o tempo de o docker.exe sair: o teste aceita até
#     5 s) e mata o comando com KILL, sem carência;
#   - a confirmação de que nenhuma sessão do comando sobrou só enxerga as
#     sessões MARCADAS ("<marca>-...", o psql dos executores). Uma gravação por
#     outro caminho (HTTP ao PostgREST ou ao app, cliente sem a marca) que ainda
#     esteja em voo quando o comando morre não é vista; o psql dos executores
#     (semente e conferências) leva a marca, o Playwright não (ver abaixo);
#   - um processo do comando preso no kernel (estado D) que sobreviva ao KILL
#     não impede a sessão da trava de expirar no máximo: a soltura pelo trap
#     espera (e avisa), mas o pg_sleep acaba e a trava sai com ele vivo;
#   - (aceito) um descendente que se destaca do grupo do comando (setsid ou
#     outro grupo) e sobrevive ao principal não é visto: a trava pode sair com
#     ele vivo. Caminho, se virar problema: conter o comando num cgroup (Linux)
#     ou num Job Object (Windows) e soltar só com o contêiner vazio;
#   - (aceito) os e2e gravam também pelo app (Playwright → app/PostgREST), cujas
#     conexões não levam a marca: uma requisição que o app ainda processa
#     quando o comando acaba (morto à força ou no fim normal, se o Playwright
#     sai logo depois de disparar a gravação) pode terminar depois de a trava
#     sair; a soltura espera só o grupo do comando e as sessões marcadas.
#     Caminho, se virar problema: o app conferir a
#     trava (ou o banco recusar gravação de e2e sem ela), ou a soltura esperar
#     o app ficar sem requisição em voo.
# São limites de um mecanismo de TESTES (banco local), não de produção.
#
# Reentrante: com BRIZU_TRAVA_DO_BANCO no ambiente, confere (1) que a sessão
# dessa marca está viva e SEGURA a trava desta chave neste banco e (2) que quem
# chama DESCENDE do auxiliar que a pegou (o pid está na marca). Se sim, só roda
# o comando; se não, recusa. Marca inventada, de uma execução que acabou ou
# usada por um processo de fora da árvore não serve de atalho. --conferir faz só
# essa conferência (sai 0 ou 1): é o que os executores chamam com a marca.
#
# Variáveis: BRIZU_DB_CONTAINER ou SUPABASE_DB_CONTAINER (padrão brizu-supabase-db). A
# trava é a única peça das duas famílias: os roteiros de banco passam BRIZU_DB_CONTAINER
# e os de e2e herdam SUPABASE_DB_CONTAINER (no CI, pelo GITHUB_ENV, com o contêiner
# renomeado). As duas definidas e diferentes são recusadas: não há como saber qual
# banco o chamador usa; BRIZU_TRAVA_ESPERA
# (segundos esperando a trava, padrão 1800); BRIZU_TRAVA_MAXIMO (segundos que a
# sessão vive no máximo, padrão 3600); BRIZU_TRAVA_MARGEM (segundos antes do
# máximo em que o comando é encerrado, padrão 120, mínimo 30); BRIZU_TRAVA_CHAVE
# (padrão brizu-test-db-local; outra só com o prefixo brizu-trava-teste-, do
# teste tests/sql/trava-do-banco.sh; os executores fixam a padrão).
set -u
# precisa do bash (kill -- -PGID e set -m): o dash (o sh do Ubuntu e do CI)
# recusa o grupo de processos; chamado por sh, se roda de novo em bash
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
export MSYS_NO_PATHCONV=1
MODO=rodar
case "${1:-}" in
  --conferir) MODO=conferir; shift ;;
  --) shift ;;
esac
if [ -n "${BRIZU_DB_CONTAINER:-}" ] && [ -n "${SUPABASE_DB_CONTAINER:-}" ] \
  && [ "$BRIZU_DB_CONTAINER" != "$SUPABASE_DB_CONTAINER" ]; then
  echo "RECUSADO: BRIZU_DB_CONTAINER=$BRIZU_DB_CONTAINER e SUPABASE_DB_CONTAINER=$SUPABASE_DB_CONTAINER apontam para contêineres diferentes; defina só uma" >&2
  exit 2
fi
DB=${BRIZU_DB_CONTAINER:-${SUPABASE_DB_CONTAINER:-brizu-supabase-db}}
CHAVE=${BRIZU_TRAVA_CHAVE:-brizu-test-db-local}
case "$CHAVE" in
  brizu-test-db-local) ;;
  brizu-trava-teste-*) case "$CHAVE" in *[!a-z0-9-]*) CHAVE="" ;; esac ;;
  *) CHAVE="" ;;
esac
[ -n "$CHAVE" ] || { echo "recusado: BRIZU_TRAVA_CHAVE só brizu-test-db-local (ou brizu-trava-teste-... no teste da trava)" >&2; exit 2; }

psql_db() { docker exec "$DB" psql -U postgres -d postgres -At -q -c "$1"; }

# pai de um processo pelo /proc (Linux: stat; Git Bash: ppid), que existe até
# onde não há ps (o contêiner brizu-unit)
pai_de() {
  if [ -r "/proc/$1/ppid" ]; then
    cat "/proc/$1/ppid" 2> /dev/null
  elif [ -r "/proc/$1/stat" ]; then
    sed 's/.*) //' "/proc/$1/stat" 2> /dev/null | cut -d' ' -f2
  elif command -v ps > /dev/null 2>&1; then
    # sem /proc (macOS e BSD): o ps diz o pai
    ps -o ppid= -p "$1" 2> /dev/null | tr -d ' '
  fi
}
filhos_de() {
  # ps quando existe (rápido também no Git Bash); senão o /proc
  if command -v ps > /dev/null 2>&1; then
    ps -ef 2> /dev/null | awk -v p="$1" '$3 == p { print $2 }'
    return 0
  fi
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    [ "$(pai_de "$p")" = "$1" ] && echo "$p"
  done
  return 0
}
# a árvore inteira de $1 (ele e todos os descendentes), uma linha por pid
arvore_de() {
  echo "$1"
  for f in $(filhos_de "$1"); do arvore_de "$f"; done
}
# $1 é ancestral (pid > 1) deste processo
descende_de() {
  [ "$1" -gt 1 ] 2> /dev/null || return 1
  a=$$
  while [ -n "$a" ] && [ "$a" -gt 1 ] 2> /dev/null; do
    [ "$a" = "$1" ] && return 0
    a=$(pai_de "$a")
  done
  return 1
}

# a sessão $1 está viva e segura pg_advisory_lock(bigint) desta chave neste
# banco, e quem chama descende do auxiliar que a pegou
dona_da_trava() {
  case "$1" in brizu-trava-[0-9]*-[0-9a-f]*) ;; *) return 1 ;; esac
  case "$1" in *[!a-z0-9-]*) return 1 ;; esac
  pid=${1#brizu-trava-}
  pid=${pid%%-*}
  descende_de "$pid" || return 1
  [ "$(psql_db "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
    where a.application_name = '$1' and l.locktype = 'advisory' and l.granted
      and l.mode = 'ExclusiveLock' and l.objsubid = 1
      and l.database = (select oid from pg_database where datname = current_database())
      and l.classid::bigint = ((hashtext('$CHAVE')::bigint >> 32) & 4294967295)
      and l.objid::bigint = (hashtext('$CHAVE')::bigint & 4294967295)" 2> /dev/null)" = "1" ]
}

if [ -n "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  dona_da_trava "$BRIZU_TRAVA_DO_BANCO" || {
    echo "recusado: BRIZU_TRAVA_DO_BANCO não aponta para uma sessão viva segurando a trava do banco ($CHAVE) numa execução da qual este processo descende" >&2
    exit 1
  }
  [ "$MODO" = "conferir" ] && exit 0
  [ $# -gt 0 ] || exit 0
  exec "$@"
fi
if [ "$MODO" = "conferir" ]; then
  echo "recusado: fora da trava do banco ($CHAVE); rode por scripts/db/segurar-trava-do-banco.sh" >&2
  exit 1
fi
[ $# -gt 0 ] || { echo "uso: sh scripts/db/segurar-trava-do-banco.sh -- <comando> [argumentos...]" >&2; exit 2; }

ESPERA=${BRIZU_TRAVA_ESPERA:-1800}
MAXIMO=${BRIZU_TRAVA_MAXIMO:-3600}
MARGEM=${BRIZU_TRAVA_MARGEM:-120}
for v in "$ESPERA" "$MAXIMO" "$MARGEM"; do
  # sem zero à esquerda: o bash leria 038 como octal (e erraria a conta do prazo)
  case "$v" in "" | *[!0-9]* | 0[0-9]*) echo "recusado: ESPERA, MAXIMO e MARGEM são segundos inteiros, sem zero à esquerda" >&2; exit 2 ;; esac
done
[ "$ESPERA" -ge 1 ] || { echo "recusado: BRIZU_TRAVA_ESPERA mínimo 1" >&2; exit 2; }
[ "$MARGEM" -ge 30 ] || { echo "recusado: BRIZU_TRAVA_MARGEM mínimo 30" >&2; exit 2; }
[ "$MAXIMO" -ge $((MARGEM + 10)) ] || { echo "recusado: BRIZU_TRAVA_MAXIMO tem de passar a margem em 10 s ou mais" >&2; exit 2; }

APP="brizu-trava-$$-$(od -An -N4 -tx4 /dev/urandom | tr -d ' \n')"
SAIDA=$(mktemp)
# o tempo-limite vale só para a ESPERA; depois de pega, a sessão dorme o máximo
printf "SET statement_timeout = '%ss';\nSELECT pg_advisory_lock(hashtext('%s'));\nSET statement_timeout = 0;\nSELECT 'travado';\nSELECT pg_sleep(%s);\n" \
  "$ESPERA" "$CHAVE" "$MAXIMO" \
  | docker exec -i -e PGAPPNAME="$APP" "$DB" psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1 > "$SAIDA" 2>&1 &
PT=$!
PC=""
PC_INICIO=""
PV=""

GRUPO=0
case "$(uname -s 2> /dev/null)" in Linux*) NO_LINUX=1 ;; *) NO_LINUX=0 ;; esac

# o comando roda num GRUPO de processos próprio (setsid no Linux; controle de
# jobs, set -m, no Git Bash): o grupo existe enquanto houver um membro vivo,
# mesmo que o processo principal morra primeiro e os filhos fiquem órfãos
comando_vivo() {
  [ "$GRUPO" = "1" ] && grupo_vivo && return 0
  pc_e_o_comando && vivo_de_fato "$PC"
}
# o pid $PC ainda é o do comando? Depois que o auxiliar o recolhe (wait), o
# número pode ir para outro processo: a hora de nascimento, guardada no
# lançamento, separa os dois. Só no Linux: no Git Bash a hora do /proc muda no
# exec (que o comando sempre faz ao passar a barreira), então lá as duas ficam
# vazias e vale o pid, como sem /proc
pc_e_o_comando() { [ "$(inicio_pid "$PC")" = "$PC_INICIO" ]; }
inicio_pid() {
  local linha
  [ "$NO_LINUX" = "1" ] || return 0
  { read -r linha < "/proc/$1/stat"; } 2> /dev/null || return 0
  linha=${linha##*) }
  # shellcheck disable=SC2086
  set -- $linha
  echo "${20:-}"
}
# o processo $1 existe e NÃO é zumbi? O kill -0 responde também para um zumbi
# (morto, ainda não recolhido: num contêiner cujo pid 1 não recolhe órfãos, ou
# filho que o pai ainda não esperou); no Linux, o estado no /proc/<pid>/stat
# decide. No Git Bash, o kill -0 (lá o morto é recolhido)
vivo_de_fato() {
  kill -0 "$1" 2> /dev/null || return 1
  [ "$NO_LINUX" = "1" ] || return 0
  local linha
  { read -r linha < "/proc/$1/stat"; } 2> /dev/null || return 1
  linha=${linha##*) }
  [ "${linha%% *}" != "Z" ]
}
# algum membro do grupo $PC vivo de verdade? No Linux, pelo /proc, só com o
# bash, sem abrir processo: zumbi não conta (num contêiner cujo pid 1 não
# recolhe órfãos, o morto fica zumbi e o kill -0 ainda responde). Fora do Linux
# (Git Bash), o kill -0 no grupo: lá o /proc é lento (segundos por volta do
# vigia) e o órfão morto é recolhido
grupo_vivo() {
  if [ "$NO_LINUX" = "1" ]; then
    local d linha resto estado grupo
    for d in /proc/[0-9]*; do
      { read -r linha < "$d/stat"; } 2> /dev/null || continue
      resto=${linha##*) }           # estado ppid pgrp ...
      estado=${resto%% *}
      resto=${resto#* }
      resto=${resto#* }
      grupo=${resto%% *}
      [ "$grupo" = "$PC" ] && [ "$estado" != "Z" ] && return 0
    done
    return 1
  fi
  kill -0 -- "-$PC" 2> /dev/null
}
# sinal $1 no grupo inteiro e, por garantia, na árvore de descendentes que ainda
# está pendurada no processo principal (quem trocou de grupo)
sinal_no_comando() {
  [ "$GRUPO" = "1" ] && kill "-$1" -- "-$PC" 2> /dev/null
  pc_e_o_comando || return 0
  for p in $(arvore_de "$PC"); do kill "-$1" "$p" 2> /dev/null; done
  return 0
}
encerrar_comando() { # TERM, até 5 s, KILL, até 5 s; 1 se ainda houver alguém vivo
  [ -n "$PC" ] || return 0
  comando_vivo || return 0
  sinal_no_comando TERM
  for _ in 1 2 3 4 5; do
    comando_vivo || return 0
    sleep 1
  done
  sinal_no_comando KILL
  for _ in 1 2 3 4 5; do
    comando_vivo || return 0
    sleep 1
  done
  return 1
}
# encerra as sessões SQL do comando ("<marca>-...") e espera até não sobrar nenhuma
encerrar_sessoes_do_comando() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    n=$(psql_db "select count(pg_terminate_backend(pid)) from pg_stat_activity
      where application_name like '$APP-%'" 2> /dev/null)
    [ "$n" = "0" ] && return 0
    sleep 1
  done
  return 1
}
soltar() {
  st=$?
  trap '' INT TERM HUP
  if ! encerrar_comando; then
    # alguém do comando segue vivo mesmo depois do KILL (processo preso no
    # kernel): soltar agora deixaria um escritor antigo correndo com a trava livre
    echo "AVISO: o comando ($APP) não morreu nem com KILL; a trava fica presa até expirar sozinha (${MAXIMO}s após pegá-la)." >&2
    rm -f "$SAIDA" "$SAIDA.motivo" "$SAIDA.liberado" "$SAIDA.vigia"
    exit 1
  fi
  # o vigia segue vivo até a trava sair: se o auxiliar morrer no meio desta
  # soltura, é ele quem a termina (com a mesma confirmação)
  if ! encerrar_sessoes_do_comando; then
    # sem a confirmação de que nenhuma sessão do comando sobrou, a trava NÃO sai:
    # a sessão dela segue segurando até o máximo (pg_sleep), e quem vier espera
    echo "AVISO: não confirmei o fim das sessões SQL do comando ($APP-...); a trava fica presa até expirar sozinha (${MAXIMO}s após pegá-la). Conferir: select pid, application_name, state from pg_stat_activity where application_name like '$APP%';" >&2
    rm -f "$SAIDA" "$SAIDA.motivo" "$SAIDA.liberado" "$SAIDA.vigia"
    exit 1
  fi
  psql_db "select pg_terminate_backend(pid) from pg_stat_activity where application_name = '$APP'" > /dev/null 2>&1
  [ -n "$PV" ] && kill "$PV" 2> /dev/null
  kill "$PT" 2> /dev/null
  wait "$PT" 2> /dev/null
  rm -f "$SAIDA" "$SAIDA.motivo" "$SAIDA.liberado" "$SAIDA.vigia"
  exit "$st"
}
trap soltar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# o guardião da sessão: cobre o trecho entre abrir a sessão da trava e o vigia
# existir. Se o auxiliar morrer aí (SIGKILL, sem trap), derruba a sessão desta
# marca (o comando, se já nasceu, está parado na barreira e desiste sozinho);
# sai quando o vigia assume (arquivo .vigia) ou quando a sessão acaba. Grupo
# próprio (set -m), como o vigia: um KILL no grupo do auxiliar não o leva
set -m
(
  trap '' INT HUP
  until [ -e "$SAIDA.vigia" ]; do
    if ! vivo_de_fato "$$"; then
      psql_db "select pg_terminate_backend(pid) from pg_stat_activity where application_name = '$APP'" > /dev/null 2>&1
      exit 0
    fi
    vivo_de_fato "$PT" || exit 0
    sleep 1
  done
) &
set +m
until grep -q '^travado$' "$SAIDA" 2> /dev/null; do
  vivo_de_fato "$PT" || {
    echo "FALHOU: não consegui a trava do banco ($CHAVE) em ${ESPERA}s: $(cat "$SAIDA")" >&2
    exit 1
  }
  sleep 1
done
PRAZO=$(($(date +%s) + MAXIMO - MARGEM))
echo "trava do banco pega ($CHAVE)" >&2

# o comando nasce PARADO numa barreira: só roda depois que o grupo próprio e o
# vigia existem; se o auxiliar morrer antes de liberá-lo (SIGKILL), ele desiste
# sem rodar (sai 125)
BARREIRA="$SAIDA.liberado"
AUXILIAR=$$
# (o auxiliar é conferido também DEPOIS de ver a barreira, e zumbi conta como
# morto: o mesmo critério de vivo_de_fato, com o /proc onde houver)
ESPERAR_BARREIRA='vivo() { kill -0 "$1" 2> /dev/null || return 1; l=""; { read -r l < "/proc/$1/stat"; } 2> /dev/null || return 0; l=${l##*) }; [ "${l%% *}" != "Z" ]; }
until [ -e "$1" ]; do vivo "$2" || exit 125; sleep 0.1; done
vivo "$2" || exit 125
shift 2
exec "$@"'
# a entrada do comando é a do auxiliar (fd 3): sem isso, o bash não interativo
# daria /dev/null a um comando em segundo plano sem controle de jobs (setsid)
exec 3<&0
if command -v setsid > /dev/null 2>&1; then
  BRIZU_TRAVA_DO_BANCO="$APP" setsid bash -c "$ESPERAR_BARREIRA" barreira "$BARREIRA" "$AUXILIAR" "$@" <&3 3<&- &
  PC=$!
else
  set -m
  BRIZU_TRAVA_DO_BANCO="$APP" bash -c "$ESPERAR_BARREIRA" barreira "$BARREIRA" "$AUXILIAR" "$@" <&3 3<&- &
  PC=$!
  set +m
fi
exec 3<&-
PC_INICIO=$(inicio_pid "$PC")
# grupo próprio de fato? (o comando está parado na barreira, então vivo) Sem
# grupo não há como garantir que nenhum órfão siga vivo quando a trava sair:
# recusa, e o trap encerra o que começou
for _ in $(seq 1 20); do
  kill -0 -- "-$PC" 2> /dev/null && GRUPO=1 && break
  sleep 0.1
done
if [ "$GRUPO" != "1" ]; then
  echo "recusado: não consegui pôr o comando num grupo de processos próprio (setsid ou set -m)" >&2
  exit 1
fi
# o vigia: processo à parte, vive enquanto houver alguém do comando vivo. Tem
# GRUPO PRÓPRIO (set -m): um KILL no grupo do auxiliar não o leva junto. Vigia
# duas coisas: o cliente da sessão da trava ($PT) e o próprio auxiliar. Um KILL
# no GRUPO do auxiliar leva o $PT junto (a "sessão caída"); um SIGKILL só no pid
# do auxiliar deixa o $PT vivo, e é a morte do auxiliar que o vigia vê
set -m
(
  trap '' INT HUP
  while comando_vivo; do
    if ! vivo_de_fato "$PT"; then
      # a trava já saiu: nada de carência, KILL na hora (grupo, árvore e SQL)
      echo "a sessão da trava caiu" > "$SAIDA.motivo"
      echo "PARADO: a sessão da trava caiu; comando morto na hora" >&2
      sinal_no_comando KILL
      encerrar_sessoes_do_comando
      exit 0
    fi
    if ! vivo_de_fato "$AUXILIAR"; then
      # o auxiliar morreu sem trap: ninguém vai soltar a trava. O vigia faz a
      # soltura dele, na mesma ordem: comando morto e confirmado, sessões SQL
      # confirmadas, e só então a sessão da trava. Sem confirmação, não solta
      echo "PARADO: o auxiliar ($APP) morreu; comando morto na hora" >&2
      sinal_no_comando KILL
      for _ in 1 2 3 4 5; do comando_vivo || break; sleep 1; done
      if comando_vivo || ! encerrar_sessoes_do_comando; then
        echo "AVISO: sem confirmar o fim do comando ($APP) e das sessões SQL dele; a trava fica presa até expirar sozinha (${MAXIMO}s após pegá-la)." >&2
        exit 0
      fi
      psql_db "select pg_terminate_backend(pid) from pg_stat_activity where application_name = '$APP'" > /dev/null 2>&1
      exit 0
    fi
    if [ "$(date +%s)" -ge "$PRAZO" ]; then
      echo "o prazo da trava venceu" > "$SAIDA.motivo"
      echo "PARADO: o prazo da trava venceu (${MAXIMO}s menos ${MARGEM}s de margem)" >&2
      if ! encerrar_comando; then
        # processo preso no kernel (estado D) que nem o KILL derruba: a sessão
        # da trava expira sozinha no máximo, e ninguém consegue segurá-la além
        # disso. Fica o aviso (risco registrado no cabeçalho)
        echo "AVISO: o comando ($APP) não morreu nem com KILL no prazo; a trava expira sozinha em até ${MARGEM}s com ele vivo." >&2
      fi
      encerrar_sessoes_do_comando
      exit 0
    fi
    sleep 1
  done
  # o comando acabou sozinho. A soltura é do trap do auxiliar, que mata este
  # vigia quando a faz; até lá, o vigia segue de olho: se o auxiliar morrer
  # antes (SIGKILL entre o fim do comando e o trap), a soltura fica com ele, com
  # a mesma confirmação. Termina também se a sessão da trava acabar
  while vivo_de_fato "$PT"; do
    if ! vivo_de_fato "$AUXILIAR"; then
      encerrar_sessoes_do_comando \
        && psql_db "select pg_terminate_backend(pid) from pg_stat_activity where application_name = '$APP'" > /dev/null 2>&1
      exit 0
    fi
    sleep 1
  done
) &
PV=$!
set +m
for _ in $(seq 1 20); do
  kill -0 -- "-$PV" 2> /dev/null && break
  sleep 0.1
done
kill -0 -- "-$PV" 2> /dev/null || {
  echo "recusado: não consegui pôr o vigia num grupo de processos próprio (set -m)" >&2
  exit 1
}
: > "$SAIDA.vigia" # o vigia assume: o guardião da sessão sai
# só para o teste da trava provar a barreira: segura a liberação N segundos
case "${BRIZU_TRAVA_PAUSA_ANTES_DE_LIBERAR:-}" in
  "") ;;
  *[!0-9]*) echo "recusado: BRIZU_TRAVA_PAUSA_ANTES_DE_LIBERAR são segundos" >&2; exit 2 ;;
  *) sleep "$BRIZU_TRAVA_PAUSA_ANTES_DE_LIBERAR" ;;
esac
: > "$BARREIRA"
st=0
wait "$PC" || st=$?
if [ -s "$SAIDA.motivo" ]; then
  case "$(cat "$SAIDA.motivo")" in "o prazo"*) exit 124 ;; *) exit 1 ;; esac
fi
exit "$st"
