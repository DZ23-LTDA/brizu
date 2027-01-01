#!/bin/sh
# Prova do scripts/db/alvo-do-banco.sh (e da cópia em Node): os roteiros de banco
# leem UMA variável (BRIZU_DB_CONTAINER) e recusam, antes de qualquer docker exec,
# o banco que não é descartável quando é um descartável que eles esperam.
#   1. sem variável, o alvo é o compartilhado (brizu-supabase-db): recusado;
#   2. SUPABASE_DB_CONTAINER apontando para o descartável com BRIZU_DB_CONTAINER
#      vazia (a armadilha de 22/12, que leu o compartilhado): recusado;
#   3. nome fora do sorteado, nome certo sem o rótulo brizu.ensaio, rótulo
#      diferente do BRIZU_ENSAIO_TOKEN: recusados;
#   4. aceitos: nome sorteado com rótulo (e igual ao token, quando há token), o
#      CI numa máquina do GitHub com a marca desta execução no banco (o
#      self-hosted não) e as duas variáveis iguais;
#   5. no CI, sem a marca desta execução: BRIZU_CI_EXECUCAO ausente, de outro run
#      ou de outra tentativa, tentativa com curinga, id ou RUNNER_TEMP faltando
#      (recusados sem docker exec) e a marca ausente ou outra no banco (recusados
#      depois do SELECT de leitura, o único docker exec permitido); com-token
#      sem o token;
#   6. os roteiros de verdade (conferir-acl-gerado.sh, acl-corte-espelha,
#      um de concorrência, os contratos e a função do Node) recusam; a trava,
#      que serve também aos e2e, recusa só as duas variáveis diferentes.
# Não fala com banco nenhum: um docker falso no PATH registra as chamadas e
# responde ao inspect e ao SELECT da marca (FALSO_MARCA_NO_BANCO). Rodar: sh tests/sql/alvo-do-banco-recusas.sh
set -eu
cd "$(dirname "$0")/../.."
if [ "${1:-}" = "--limpar" ]; then echo "limpo: alvo do banco (nada a limpar)"; exit 0; fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
LOG="$TMP/docker.log"
cat > "$TMP/docker" <<'FALSO'
#!/bin/sh
echo "$*" >> "$LOG_DOCKER"
if [ "$1" = "inspect" ]; then
  if [ -n "${FALSO_ROTULO:-}" ]; then echo "$FALSO_ROTULO"; else echo "<no value>"; fi
  exit 0
fi
# o SELECT da marca desta execução: "true" só se o banco falso tem a mesma marca
if [ "$1" = "exec" ]; then
  cat > /dev/null
  case "$*" in
    *"marca=${FALSO_MARCA_NO_BANCO:-sem-marca-no-banco}"*) echo true ;;
    *) echo false ;;
  esac
  exit 0
fi
exit 99
FALSO
chmod +x "$TMP/docker"
export LOG_DOCKER="$LOG"
export PATH="$TMP:$PATH"

BOM=brizu-ensaio-prova-0123456789ab
ROTULO=0123456789abcdef01234567
LIB='. scripts/db/alvo-do-banco.sh; CT=$(alvo_do_banco) || exit 2; exigir_descartavel "$CT"; echo "passou: $CT"'

falha() { echo "FALHOU: $1"; exit 1; }
# ambiente limpo de alvo, token e CI: cada caso põe só o que prova
limpo() {
  env -u GITHUB_ACTIONS -u RUNNER_ENVIRONMENT -u GITHUB_RUN_ID -u GITHUB_RUN_ATTEMPT -u RUNNER_TEMP \
    -u BRIZU_CI_EXECUCAO -u FALSO_MARCA_NO_BANCO -u BRIZU_DB_CONTAINER -u SUPABASE_DB_CONTAINER \
    -u BRIZU_ENSAIO_TOKEN -u FALSO_ROTULO "$@"
}
# o CI de uma execução (id 123, tentativa 2) com tudo certo; cada caso troca uma peça
MARCA=123-2-0123456789abcdef0123456789abcdef
# a pasta temporária num caminho que o sh e o node enxergam (no Git Bash do PC, com
# MSYS_NO_PATHCONV=1, o node não lê /tmp/...: pwd -W dá C:/...; no Linux, pwd)
RT=$(cd "$TMP" && { pwd -W 2>/dev/null || pwd; })
ci() {
  limpo GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=2 \
    RUNNER_TEMP="$RT" BRIZU_CI_EXECUCAO="$MARCA" FALSO_MARCA_NO_BANCO="$MARCA" "$@"
}

recusa() {
  desc=$1; motivo=$2; shift 2
  : > "$LOG"
  if saida=$("$@" 2>&1); then rc=0; else rc=$?; fi
  [ "$rc" = 2 ] || falha "$desc: saída $rc, esperada 2 ($saida)"
  printf '%s\n' "$saida" | grep -q "RECUSADO: .*$motivo" || falha "$desc: sem a recusa \"$motivo\" ($saida)"
  if grep -q '^exec' "$LOG"; then falha "$desc: chegou a um docker exec"; fi
  echo "ok: recusa $desc"
}
# recusado depois de ler a marca: o único docker exec é o SELECT dela
recusa_lendo() {
  desc=$1; motivo=$2; shift 2
  : > "$LOG"
  if saida=$("$@" 2>&1); then rc=0; else rc=$?; fi
  [ "$rc" = 2 ] || falha "$desc: saída $rc, esperada 2 ($saida)"
  printf '%s\n' "$saida" | grep -q "RECUSADO: .*$motivo" || falha "$desc: sem a recusa \"$motivo\" ($saida)"
  [ "$(grep -c '^exec' "$LOG")" = 1 ] || falha "$desc: esperado um docker exec só ($(cat "$LOG"))"
  grep '^exec' "$LOG" | grep -q ' psql .*-v marca=' || falha "$desc: o docker exec não é o SELECT da marca"
  echo "ok: recusa $desc (depois do SELECT da marca)"
}
# o node: no Windows ele não vê o docker falso (o docker de verdade falha no
# contêiner que não existe); no Linux ele vê, e o falso diz que o banco não tem a
# marca. Aceita nenhum ou um docker exec, e o único é o SELECT da marca
recusa_node() {
  desc=$1; motivo=$2; shift 2
  : > "$LOG"
  if saida=$("$@" 2>&1); then rc=0; else rc=$?; fi
  [ "$rc" = 2 ] || falha "$desc: saída $rc, esperada 2 ($saida)"
  printf '%s\n' "$saida" | grep -q "RECUSADO: .*$motivo" || falha "$desc: sem a recusa \"$motivo\" ($saida)"
  n=$(grep -c '^exec' "$LOG" || true)
  [ "$n" -le 1 ] || falha "$desc: mais de um docker exec ($(cat "$LOG"))"
  if [ "$n" = 1 ]; then grep '^exec' "$LOG" | grep -q ' psql .*-v marca=' || falha "$desc: o docker exec não é o SELECT da marca"; fi
  echo "ok: recusa $desc"
}
aceita() {
  desc=$1; shift
  if saida=$("$@" 2>&1); then rc=0; else rc=$?; fi
  [ "$rc" = 0 ] || falha "$desc: saída $rc, esperada 0 ($saida)"
  printf '%s\n' "$saida" | grep -q '^passou: ' || falha "$desc: não passou ($saida)"
  echo "ok: aceita $desc"
}

# 1 a 4: a biblioteca
recusa "sem variável (o compartilhado)" "brizu-supabase-db não é banco descartável" \
  limpo FALSO_ROTULO="$ROTULO" sh -c "$LIB"
recusa "SUPABASE_DB_CONTAINER com BRIZU_DB_CONTAINER vazia" "SUPABASE_DB_CONTAINER=$BOM" \
  limpo FALSO_ROTULO="$ROTULO" SUPABASE_DB_CONTAINER="$BOM" sh -c "$LIB"
recusa "SUPABASE_DB_CONTAINER diferente da BRIZU_DB_CONTAINER" "SUPABASE_DB_CONTAINER=brizu-supabase-db" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER="$BOM" SUPABASE_DB_CONTAINER=brizu-supabase-db sh -c "$LIB"
recusa "nome fora do sorteado" "o nome não é o sorteado" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER=brizu-ensaio-XYZ sh -c "$LIB"
recusa "nome sorteado sem o rótulo" "sem o rótulo brizu.ensaio" \
  limpo BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB"
recusa "rótulo diferente do token" "não é o do ensaio em curso" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_ENSAIO_TOKEN=ffffffffffffffffffffffff BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB"
aceita "nome sorteado com rótulo" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB"
aceita "rótulo igual ao token" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_ENSAIO_TOKEN="$ROTULO" BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB"
aceita "as duas variáveis iguais" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER="$BOM" SUPABASE_DB_CONTAINER="$BOM" sh -c "$LIB"
aceita "CI numa máquina do GitHub com a marca desta execução no banco" \
  ci sh -c "$LIB"
recusa "runner self-hosted (o do PC usa o compartilhado)" "brizu-supabase-db não é banco descartável" \
  limpo GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=self-hosted FALSO_ROTULO="$ROTULO" sh -c "$LIB"
recusa "GITHUB_ACTIONS sem RUNNER_ENVIRONMENT" "brizu-supabase-db não é banco descartável" \
  limpo GITHUB_ACTIONS=true FALSO_ROTULO="$ROTULO" sh -c "$LIB"

# 5: o CI sem a prova desta execução
recusa "CI sem BRIZU_CI_EXECUCAO" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO= sh -c "$LIB"
recusa "CI com a marca de outro run" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO=999-2-0123456789abcdef0123456789abcdef sh -c "$LIB"
recusa "CI com a marca de outra tentativa" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO=123-1-0123456789abcdef0123456789abcdef sh -c "$LIB"
recusa "CI com tentativa curinga" "GITHUB_RUN_ATTEMPT numérico" \
  ci GITHUB_RUN_ATTEMPT='[0-9]*' BRIZU_CI_EXECUCAO=123-1-0123456789abcdef0123456789abcdef sh -c "$LIB"
recusa "CI com id curinga" "GITHUB_RUN_ID numérico" \
  ci GITHUB_RUN_ID='.*' sh -c "$LIB"
recusa "CI com a marca em várias linhas" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO="lixo
$MARCA" sh -c "$LIB"
recusa "CI com a tentativa em várias linhas (padrão injetado)" "GITHUB_RUN_ATTEMPT numérico" \
  ci GITHUB_RUN_ATTEMPT="2
.*" sh -c "$LIB"
recusa "CI sem RUNNER_TEMP" "CI sem RUNNER_TEMP" \
  ci RUNNER_TEMP="$RT/nao-existe" sh -c "$LIB"
recusa_lendo "CI com a marca ausente no banco" "o banco não tem a marca desta execução" \
  ci FALSO_MARCA_NO_BANCO= sh -c "$LIB"
recusa_lendo "CI com outra marca no banco (outro sorteio)" "o banco não tem a marca desta execução" \
  ci FALSO_MARCA_NO_BANCO=123-2-ffffffffffffffffffffffffffffffff sh -c "$LIB"
LIB_TOKEN='. scripts/db/alvo-do-banco.sh; CT=$(alvo_do_banco) || exit 2; exigir_descartavel "$CT" com-token; echo "passou: $CT"'
recusa "com-token sem BRIZU_ENSAIO_TOKEN" "sem o BRIZU_ENSAIO_TOKEN" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB_TOKEN"
aceita "com-token com o token igual ao rótulo" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_ENSAIO_TOKEN="$ROTULO" BRIZU_DB_CONTAINER="$BOM" sh -c "$LIB_TOKEN"

# 6: os roteiros de verdade
recusa "conferir-acl-gerado.sh sem variável" "não é banco descartável" \
  limpo sh scripts/cutover/conferir-acl-gerado.sh
recusa "conferir-acl-gerado.sh só com SUPABASE_DB_CONTAINER" "SUPABASE_DB_CONTAINER=$BOM" \
  limpo FALSO_ROTULO="$ROTULO" SUPABASE_DB_CONTAINER="$BOM" sh scripts/cutover/conferir-acl-gerado.sh
recusa "acl-corte-espelha sem variável" "não é banco descartável" \
  limpo sh tests/sql/acl-corte-espelha-migracoes.sh
recusa "roteiro de concorrência sem variável" "não é banco descartável" \
  limpo sh tests/sql/sofia-reserva-concorrencia.sh
recusa "prova de remoção no descartável sem o token" "sem o BRIZU_ENSAIO_TOKEN" \
  limpo FALSO_ROTULO="$ROTULO" BRIZU_DB_CONTAINER="$BOM" sh tests/sql/remover-homologacao-capturas.sh
recusa "ensaio de reversão no CI sem a marca" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO= sh scripts/db/ensaio-reversao.sh brizu-supabase-db 20261124002990
# com a marca, a guarda deixa passar (um docker exec só, o SELECT dela) e o roteiro
# para no passo seguinte, a conferência dos arquivos de uma versão que não existe
: > "$LOG"
if saida=$(ci sh scripts/db/ensaio-reversao.sh brizu-supabase-db 99999999999999 2>&1); then rc=0; else rc=$?; fi
[ "$rc" = 1 ] || falha "ensaio de reversão no CI com a marca: saída $rc, esperada 1 ($saida)"
printf '%s\n' "$saida" | grep -q "RECUSADO" && falha "ensaio de reversão no CI com a marca: recusado ($saida)"
printf '%s\n' "$saida" | grep -q "faltam arquivos" || falha "ensaio de reversão no CI com a marca: não chegou à conferência ($saida)"
[ "$(grep -c '^exec' "$LOG")" = 1 ] || falha "ensaio de reversão no CI com a marca: esperado só o SELECT ($(cat "$LOG"))"
echo "ok: aceita ensaio de reversão no CI com a marca (passa da guarda)"
recusa "ensaio de reversão no PC sem variável de descartável" "o nome não é o sorteado" \
  limpo sh scripts/db/ensaio-reversao.sh brizu-supabase-db 20261124002990
recusa "prova de remoção no CI sem a marca" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_CI_EXECUCAO= sh tests/sql/remover-homologacao-experiencia.sh --limpar
# a trava serve também aos e2e (que herdam SUPABASE_DB_CONTAINER): aceita uma ou
# outra, e recusa as duas diferentes
recusa "trava do banco com as duas variáveis diferentes" "apontam para contêineres diferentes" \
  limpo BRIZU_DB_CONTAINER="$BOM" SUPABASE_DB_CONTAINER=brizu-supabase-db \
  sh scripts/db/segurar-trava-do-banco.sh -- true
# o node não vê o docker falso no Windows (procura docker.exe): o alvo é um
# contêiner que não existe, e uma guarda quebrada só erra no docker exec, sem
# tocar banco nenhum
recusa "contratos do banco fora do descartável" "não é banco descartável" \
  limpo BRIZU_DB_CONTAINER=brizu-prova-nao-existe node scripts/test-supabase-contracts.mjs
recusa "contratos no CI sem a marca" "BRIZU_CI_EXECUCAO não é a marca desta execução" \
  ci BRIZU_DB_CONTAINER=brizu-prova-nao-existe BRIZU_CI_EXECUCAO= node scripts/test-supabase-contracts.mjs
recusa "contratos no CI com tentativa curinga" "GITHUB_RUN_ATTEMPT numérico" \
  ci BRIZU_DB_CONTAINER=brizu-prova-nao-existe GITHUB_RUN_ATTEMPT='.*' node scripts/test-supabase-contracts.mjs
# a marca certa nas variáveis, mas o banco (aqui um contêiner que não existe: o
# docker exec do SELECT falha) não a tem
recusa_node "contratos no CI com o banco sem a marca" "o banco não tem a marca desta execução" \
  ci FALSO_MARCA_NO_BANCO= BRIZU_DB_CONTAINER=brizu-prova-nao-existe node scripts/test-supabase-contracts.mjs
# no CI, o executor sem a marca reprova em vez de pular os .sh em silêncio
recusa_node "test-db-local no CI com o banco sem a marca" "o banco não tem a marca desta execução" \
  ci FALSO_MARCA_NO_BANCO= BRIZU_DB_CONTAINER=brizu-prova-nao-existe node scripts/test-db-local.mjs nenhum-filtro
recusa "função do Node com SUPABASE_DB_CONTAINER diferente" "SUPABASE_DB_CONTAINER=$BOM" \
  limpo SUPABASE_DB_CONTAINER="$BOM" node --input-type=module \
  -e 'import { alvoDoBanco } from "./scripts/db/alvo-do-banco.mjs"; alvoDoBanco(); console.log("passou");'

echo "ok: alvo do banco recusa o que não é descartável"
