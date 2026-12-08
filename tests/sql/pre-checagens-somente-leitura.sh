#!/bin/sh
# Prova de que scripts/deploy/pre-checagens.sql é SOMENTE LEITURA e roda inteiro
# sobre o banco migrado (o roteiro docs/deploy/roteiro-de-deploy.md manda rodá-lo
# na produção antes e depois das migrações):
#   1. inteiro, dentro de BEGIN TRANSACTION READ ONLY, sem erro e sem id de
#      transação atribuído no fim (nenhuma escrita aconteceu);
#   2. inteiro, em autocommit, como o operador roda (psql -f), sem erro;
#   3. depois da primeira linha do arquivo, a própria sessão recusa escrita
#      ("read-only transaction").
# Uma consulta que escrevesse, ou que falhasse no banco migrado, derruba a prova.
# Rodar: sh tests/sql/pre-checagens-somente-leitura.sh
set -eu
cd "$(dirname "$0")/../.."
CT=brizu-supabase-db
F=scripts/deploy/pre-checagens.sql
DESTINO=/tmp/pre-checagens-prova.sql
# --limpar (chamado pelo test-db-local antes e depois de cada roteiro .sh): a
# prova não grava nada no banco; só a cópia do arquivo no contêiner pode sobrar
if [ "${1:-}" = "--limpar" ]; then
  docker exec "$CT" rm -f "$DESTINO" >/dev/null 2>&1 || true
  echo "limpo: pré-checagens (cópia do arquivo no contêiner)"; exit 0
fi
trap 'docker exec "$CT" rm -f "$DESTINO" >/dev/null 2>&1 || true' EXIT
docker cp "$F" "$CT:$DESTINO" >/dev/null

R1=$(docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt <<SQL 2>&1
BEGIN TRANSACTION READ ONLY;
\i $DESTINO
SELECT 'XID_' || coalesce(txid_current_if_assigned()::text, 'nenhum');
ROLLBACK;
SQL
) || { echo "FALHOU: o arquivo deu erro dentro da transação READ ONLY"; echo "$R1" | tail -5; exit 1; }
echo "$R1" | grep -q '^XID_nenhum$' \
  || { echo "FALHOU: a transação recebeu id (houve escrita)"; echo "$R1" | tail -3; exit 1; }
echo "ok: inteiro numa transação READ ONLY, sem erro e sem escrita"

R2=$(docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt -f "$DESTINO" 2>&1) \
  || { echo "FALHOU: o arquivo deu erro em autocommit"; echo "$R2" | tail -5; exit 1; }
echo "ok: inteiro em autocommit, sem erro"

R3=$(docker exec -i "$CT" psql -X -U postgres -d postgres -qAt <<SQL 2>&1 || true
\i $DESTINO
CREATE TEMP TABLE prova_escrita_pre_checagens (x int);
SQL
)
echo "$R3" | grep -q 'read-only transaction' \
  || { echo "FALHOU: depois da primeira linha a sessão aceitou escrita"; exit 1; }
echo "ok: depois da primeira linha a sessão recusa escrita"
