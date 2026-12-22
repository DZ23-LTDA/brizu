#!/bin/sh
# Portão da CI (job banco-descartavel): regera o roteiro de ACL do corte sobre o
# banco RECRIADO só com as migrações e falha se ele diferir do arquivo versionado
# scripts/cutover/reconciliar-acl-funcoes.sql. É o que prova que o roteiro espelha
# as migrações, e não um banco local com deriva (pendência R13).
# Só lê o banco (o gerador é SET + SELECT); não precisa de private.ambiente_local.
# Só no banco descartável (o do CI ou o do scripts/db/ensaio-descartavel.sh): no
# compartilhado do PC, com deriva, a comparação não prova nada e é recusada.
# Uso: BRIZU_DB_CONTAINER=<contêiner descartável> sh scripts/cutover/conferir-acl-gerado.sh
set -eu
cd "$(dirname "$0")/../.."
. scripts/db/alvo-do-banco.sh
CONTAINER=$(alvo_do_banco) || exit 2
exigir_descartavel "$CONTAINER"
GERADOR="scripts/cutover/gerar-reconciliar-acl-funcoes.sql"
ROTEIRO="scripts/cutover/reconciliar-acl-funcoes.sql"
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
docker exec -i "$CONTAINER" psql -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 < "$GERADOR" > "$TMP"
if ! diff -u "$ROTEIRO" "$TMP"; then
  echo "FALHOU: $ROTEIRO difere do gerado sobre o banco recriado pelas migrações."
  echo "Regere com: docker exec -i <contêiner> psql -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 < $GERADOR > $ROTEIRO"
  exit 1
fi
echo "OK: roteiro de ACL do corte igual ao gerado das migrações ($(grep -c '^REVOKE EXECUTE ON ROUTINE' "$ROTEIRO") rotinas)"
