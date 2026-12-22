# Alvo dos roteiros de banco (incluído com ".", não executado).
#
# UMA variável escolhe o contêiner: BRIZU_DB_CONTAINER (padrão brizu-supabase-db,
# o banco compartilhado do PC). SUPABASE_DB_CONTAINER é o nome dos roteiros de
# e2e e do CI; aqui ela não escolhe nada, e apontando para outro contêiner é
# recusada: era a armadilha de achar que rodou no descartável e ter lido o
# compartilhado.
#
#   CT=$(alvo_do_banco) || exit 2
#   exigir_descartavel "$CT"
#
# exigir_descartavel recusa (saída 2, antes de qualquer docker exec) o que não é
# banco descartável. Vale: o CI numa máquina do GitHub (GITHUB_ACTIONS=true E
# RUNNER_ENVIRONMENT=github-hosted; o contêiner nasce no job; o runner self-hosted
# do PC, que usa o banco compartilhado, não conta) ou o contêiner do scripts/db/ensaio-descartavel.sh, com o nome sorteado
# brizu-ensaio-[<sessão>-]<12 hex> E o rótulo brizu.ensaio (24 hex); com
# BRIZU_ENSAIO_TOKEN definido, o rótulo tem de ser igual a ele. A mesma regra do
# scripts/test-db-local.mjs e do scripts/db/alvo-do-banco.mjs.

alvo_do_banco() {
  _alvo=${BRIZU_DB_CONTAINER:-brizu-supabase-db}
  if [ -n "${SUPABASE_DB_CONTAINER:-}" ] && [ "$SUPABASE_DB_CONTAINER" != "$_alvo" ]; then
    echo "RECUSADO: SUPABASE_DB_CONTAINER=$SUPABASE_DB_CONTAINER não escolhe o banco destes roteiros (o alvo seria $_alvo). Use BRIZU_DB_CONTAINER." >&2
    return 2
  fi
  printf '%s\n' "$_alvo"
}

_recusa_descartavel() {
  echo "RECUSADO: $1 não é banco descartável ($2). Este roteiro grava ou compara com o banco recriado pelas migrações: rode no scripts/db/ensaio-descartavel.sh (BRIZU_DB_CONTAINER=brizu-ensaio-...)." >&2
  exit 2
}

exigir_descartavel() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ] && [ "${RUNNER_ENVIRONMENT:-}" = "github-hosted" ]; then
    return 0
  fi
  printf '%s\n' "$1" | grep -Eqx 'brizu-ensaio-([a-z0-9]{1,16}-)?[0-9a-f]{12}' \
    || _recusa_descartavel "$1" "o nome não é o sorteado pelo ensaio"
  _rotulo=$(MSYS_NO_PATHCONV=1 docker inspect --format '{{index .Config.Labels "brizu.ensaio"}}' "$1" 2>/dev/null) || _rotulo=""
  printf '%s\n' "$_rotulo" | grep -Eqx '[0-9a-f]{24}' \
    || _recusa_descartavel "$1" "sem o rótulo brizu.ensaio"
  if [ -n "${BRIZU_ENSAIO_TOKEN:-}" ] && [ "$_rotulo" != "$BRIZU_ENSAIO_TOKEN" ]; then
    _recusa_descartavel "$1" "o rótulo brizu.ensaio não é o do ensaio em curso"
  fi
  return 0
}
