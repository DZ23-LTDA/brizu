#!/bin/sh
# Prova de que scripts/deploy/pre-checagens.sql é SOMENTE LEITURA e roda inteiro
# sobre o banco migrado (o roteiro docs/deploy/roteiro-de-deploy.md manda rodá-lo
# na produção antes e depois das migrações):
#   1. inteiro, como o operador roda (psql -f, ON_ERROR_STOP), sem erro, com o
#      último resultado nada_gravado = true (a transação não recebeu id);
#   2. o arquivo abre uma transação READ ONLY: uma escrita injetada antes do
#      ROLLBACK é recusada ("read-only transaction");
#   3. a sessão NÃO fica marcada: depois do arquivo, na mesma sessão,
#      transaction_read_only é off e uma escrita passa (os passos de escrita do
#      roteiro rodam na mesma sessão, PLANO-BRIZU R17.1).
# Uma consulta que escrevesse, ou que falhasse no banco migrado, derruba a prova.
# Rodar: sh tests/sql/pre-checagens-somente-leitura.sh
set -eu
# no Git Bash do Windows, os caminhos /tmp/... passados ao docker exec viravam
# caminhos do host (C:/Users/.../Temp/...) e o psql do contêiner não os achava
# (PLANO-BRIZU R44.2); no Linux e no CI a variável não tem efeito
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."
. scripts/db/alvo-do-banco.sh
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
F=scripts/deploy/pre-checagens.sql
DESTINO=/tmp/pre-checagens-prova.sql
INJETADO=/tmp/pre-checagens-prova-escrita.sql
# --limpar (chamado pelo test-db-local antes e depois de cada roteiro .sh): a
# prova não grava nada no banco; só as cópias do arquivo no contêiner podem sobrar
if [ "${1:-}" = "--limpar" ]; then
  docker exec "$CT" rm -f "$DESTINO" "$INJETADO" >/dev/null 2>&1 || true
  echo "limpo: pré-checagens (cópias do arquivo no contêiner)"; exit 0
fi
trap 'docker exec "$CT" rm -f "$DESTINO" "$INJETADO" >/dev/null 2>&1 || true' EXIT
docker cp "$F" "$CT:$DESTINO" >/dev/null

R1=$(docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt -f "$DESTINO" 2>&1) \
  || { echo "FALHOU: o arquivo deu erro"; echo "$R1" | tail -5; exit 1; }
[ "$(echo "$R1" | grep -v '^$' | tail -1)" = "t" ] \
  || { echo "FALHOU: o último resultado (nada_gravado) não é true"; echo "$R1" | tail -3; exit 1; }
echo "ok: inteiro, sem erro, nada_gravado = true"

# escrita injetada logo antes do ROLLBACK final (a linha ROLLBACK; é achada pelo
# conteúdo, não pela posição): tem de ser recusada
[ "$(grep -c '^ROLLBACK;$' "$F")" = "1" ] \
  || { echo "FALHOU: o arquivo não tem exatamente um ROLLBACK; no fim"; exit 1; }
docker exec "$CT" sh -c "sed 's/^ROLLBACK;\$/CREATE TEMP TABLE prova_escrita_pre_checagens (x int);\nROLLBACK;/' $DESTINO > $INJETADO"
docker exec "$CT" grep -q 'CREATE TEMP TABLE prova_escrita_pre_checagens' "$INJETADO" \
  || { echo "FALHOU: não consegui injetar a escrita"; exit 1; }
R2=$(docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt -f "$INJETADO" 2>&1 || true)
echo "$R2" | grep -q 'read-only transaction' \
  || { echo "FALHOU: o arquivo não abre transação READ ONLY (a escrita passou)"; exit 1; }
echo "ok: dentro do arquivo, escrita é recusada (transação READ ONLY)"

R3=$(docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt <<SQL 2>&1
\i $DESTINO
SHOW transaction_read_only;
CREATE TEMP TABLE prova_sessao_livre (x int);
SELECT 'SESSAO_LIVRE';
SQL
) || { echo "FALHOU: depois do arquivo a sessão recusou escrita"; echo "$R3" | tail -3; exit 1; }
echo "$R3" | grep -q '^SESSAO_LIVRE$' && [ "$(echo "$R3" | grep -x 'off' | head -1)" = "off" ] \
  || { echo "FALHOU: a sessão ficou marcada como somente leitura"; echo "$R3" | tail -3; exit 1; }
echo "ok: depois do arquivo a sessão aceita escrita (não fica marcada)"
