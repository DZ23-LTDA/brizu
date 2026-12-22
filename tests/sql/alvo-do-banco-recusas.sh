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
#      CI numa máquina do GitHub (o self-hosted não) e as duas variáveis iguais;
#   5. os roteiros de verdade (conferir-acl-gerado.sh, acl-corte-espelha,
#      um de concorrência, os contratos e a função do Node) recusam; a trava,
#      que serve também aos e2e, recusa só as duas variáveis diferentes.
# Não fala com banco nenhum: um docker falso no PATH registra as chamadas e
# responde ao inspect. Rodar: sh tests/sql/alvo-do-banco-recusas.sh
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
limpo() { env -u GITHUB_ACTIONS -u RUNNER_ENVIRONMENT -u BRIZU_DB_CONTAINER -u SUPABASE_DB_CONTAINER -u BRIZU_ENSAIO_TOKEN -u FALSO_ROTULO "$@"; }

recusa() {
  desc=$1; motivo=$2; shift 2
  : > "$LOG"
  if saida=$("$@" 2>&1); then rc=0; else rc=$?; fi
  [ "$rc" = 2 ] || falha "$desc: saída $rc, esperada 2 ($saida)"
  printf '%s\n' "$saida" | grep -q "RECUSADO: .*$motivo" || falha "$desc: sem a recusa \"$motivo\" ($saida)"
  if grep -q '^exec' "$LOG"; then falha "$desc: chegou a um docker exec"; fi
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
aceita "CI numa máquina do GitHub" \
  limpo GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted sh -c "$LIB"
recusa "runner self-hosted (o do PC usa o compartilhado)" "brizu-supabase-db não é banco descartável" \
  limpo GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=self-hosted FALSO_ROTULO="$ROTULO" sh -c "$LIB"
recusa "GITHUB_ACTIONS sem RUNNER_ENVIRONMENT" "brizu-supabase-db não é banco descartável" \
  limpo GITHUB_ACTIONS=true FALSO_ROTULO="$ROTULO" sh -c "$LIB"

# 5: os roteiros de verdade
recusa "conferir-acl-gerado.sh sem variável" "não é banco descartável" \
  limpo sh scripts/cutover/conferir-acl-gerado.sh
recusa "conferir-acl-gerado.sh só com SUPABASE_DB_CONTAINER" "SUPABASE_DB_CONTAINER=$BOM" \
  limpo FALSO_ROTULO="$ROTULO" SUPABASE_DB_CONTAINER="$BOM" sh scripts/cutover/conferir-acl-gerado.sh
recusa "acl-corte-espelha sem variável" "não é banco descartável" \
  limpo sh tests/sql/acl-corte-espelha-migracoes.sh
recusa "roteiro de concorrência sem variável" "não é banco descartável" \
  limpo sh tests/sql/sofia-reserva-concorrencia.sh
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
recusa "função do Node com SUPABASE_DB_CONTAINER diferente" "SUPABASE_DB_CONTAINER=$BOM" \
  limpo SUPABASE_DB_CONTAINER="$BOM" node --input-type=module \
  -e 'import { alvoDoBanco } from "./scripts/db/alvo-do-banco.mjs"; alvoDoBanco(); console.log("passou");'

echo "ok: alvo do banco recusa o que não é descartável"
