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
# exigir_descartavel recusa (saída 2) o que não é banco descartável. Vale:
#   - o CI numa máquina do GitHub (GITHUB_ACTIONS=true E RUNNER_ENVIRONMENT=
#     github-hosted; o runner self-hosted do PC, que usa o banco compartilhado, não
#     conta), e só com a prova DESTA execução: GITHUB_RUN_ID e GITHUB_RUN_ATTEMPT
#     só com dígitos, RUNNER_TEMP existente, BRIZU_CI_EXECUCAO no formato
#     <run_id>-<tentativa>-<32 hex> desta execução E a mesma marca gravada no
#     próprio banco (app.ci_execucao, que a action banco-descartavel-pronto sorteia
#     e grava). As variáveis qualquer um imita no PC; a marca no banco, não. A
#     marca é lida por um SELECT só de leitura, o único docker exec da guarda;
#   - fora dele, o contêiner do scripts/db/ensaio-descartavel.sh: o nome sorteado
#     brizu-ensaio-[<sessão>-]<12 hex> E o rótulo brizu.ensaio (24 hex); com
#     BRIZU_ENSAIO_TOKEN definido, o rótulo tem de ser igual a ele. Com o segundo
#     argumento "com-token", o token é obrigatório (roteiros que apagam por ID).
# A mesma regra do scripts/db/alvo-do-banco.mjs.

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

# o valor inteiro casa com o padrão: uma linha só (o grep -x aceitaria uma linha
# boa no meio de várias) e o padrão de ponta a ponta
_NL='
'
_casa() {
  case "$1" in *"$_NL"*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eqx "$2"
}

# a marca desta execução do CI, nas variáveis e no próprio banco
_exigir_marca_do_ci() {
  _casa "${GITHUB_RUN_ID:-}" '[0-9]+' \
    || _recusa_descartavel "$1" "CI sem GITHUB_RUN_ID numérico"
  # a tentativa entra no padrão da marca: só dígitos (um curinga aceitaria outra)
  _casa "${GITHUB_RUN_ATTEMPT:-}" '[0-9]+' \
    || _recusa_descartavel "$1" "CI sem GITHUB_RUN_ATTEMPT numérico"
  { [ -n "${RUNNER_TEMP:-}" ] && [ -d "$RUNNER_TEMP" ]; } \
    || _recusa_descartavel "$1" "CI sem RUNNER_TEMP"
  _casa "${BRIZU_CI_EXECUCAO:-}" "${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-[0-9a-f]{32}" \
    || _recusa_descartavel "$1" "BRIZU_CI_EXECUCAO não é a marca desta execução"
  _marca=$(MSYS_NO_PATHCONV=1 docker exec -i "$1" psql -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 \
    -v marca="$BRIZU_CI_EXECUCAO" 2>/dev/null <<'SQL'
SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                 JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                WHERE d.datname = current_database() AND s.setrole = 0
                  AND ('app.ci_execucao=' || :'marca') = ANY (s.setconfig))::text;
SQL
) || _marca=""
  [ "$_marca" = "true" ] || _recusa_descartavel "$1" "o banco não tem a marca desta execução do CI"
}

exigir_descartavel() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ] && [ "${RUNNER_ENVIRONMENT:-}" = "github-hosted" ]; then
    _exigir_marca_do_ci "$1"
    return 0
  fi
  _casa "$1" 'brizu-ensaio-([a-z0-9]{1,16}-)?[0-9a-f]{12}' \
    || _recusa_descartavel "$1" "o nome não é o sorteado pelo ensaio"
  if [ "${2:-}" = "com-token" ]; then
    _casa "${BRIZU_ENSAIO_TOKEN:-}" '[0-9a-f]{24}' \
      || _recusa_descartavel "$1" "sem o BRIZU_ENSAIO_TOKEN do ensaio em curso"
  fi
  _rotulo=$(MSYS_NO_PATHCONV=1 docker inspect --format '{{index .Config.Labels "brizu.ensaio"}}' "$1" 2>/dev/null) || _rotulo=""
  _casa "$_rotulo" '[0-9a-f]{24}' \
    || _recusa_descartavel "$1" "sem o rótulo brizu.ensaio"
  if [ -n "${BRIZU_ENSAIO_TOKEN:-}" ] && [ "$_rotulo" != "$BRIZU_ENSAIO_TOKEN" ]; then
    _recusa_descartavel "$1" "o rótulo brizu.ensaio não é o do ensaio em curso"
  fi
  return 0
}
