#!/bin/sh
# O desfazer do destaque patrocinado (20261124003640) é uma transação só: com uma falha no ÚLTIMO passo, nada do que
# veio antes fica (rotinas, gatilho, tabelas, visão). Não grava nada.
# Rodar: sh tests/sql/destaque-desfazer-atomico.sh
set -eu
# nada é gravado (a transação sempre falha): não há o que limpar
if [ "${1:-}" = "--limpar" ]; then
  echo "limpo: destaque desfazer atômico"
  exit 0
fi
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"
ROTEIRO="$(dirname "$0")/../../docs/deploy/rollback/20261124003640-desfaz-destaque-patrocinado.sql"
falhou() { echo "FALHOU: $1"; exit 1; }
retrato() {
  $DB -c "select (select count(*) from pg_proc where proname like 'brizu_destaque%')
    || ':' || (select count(*) from pg_trigger where tgname = 'brizu_destaque_premium_mudou')
    || ':' || (to_regclass('private.brizu_destaques') is not null)
    || ':' || (to_regclass('private.brizu_destaques_arquivados') is null)
    || ':' || md5(pg_get_viewdef('dz23_public_projection.marketplace_shops'))"
}
[ "$(grep -c '^BEGIN;' "$ROTEIRO")" = "1" ] && [ "$(grep -c '^COMMIT;' "$ROTEIRO")" = "1" ] \
  || falhou "o roteiro precisa de um BEGIN e um COMMIT só"
ANTES=$(retrato)
if SAIDA=$(sed 's/^COMMIT;/SELECT falha_proposital_do_desfazer();\nCOMMIT;/' "$ROTEIRO" | $DB 2>&1); then
  falhou "o roteiro com falha no fim não falhou"
fi
case "$SAIDA" in
  *falha_proposital_do_desfazer*) ;;
  *) falhou "falhou antes do ponto provado: $SAIDA" ;;
esac
DEPOIS=$(retrato)
[ "$DEPOIS" = "$ANTES" ] || falhou "sobrou efeito do desfazer: antes $ANTES, depois $DEPOIS"
echo "ok: destaque desfazer atômico"
