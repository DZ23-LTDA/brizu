#!/bin/sh
# O desfazer do destaque patrocinado (20261124003640) é uma transação só: com uma falha no ÚLTIMO passo, nada do que
# veio antes fica (rotinas, gatilho, tabelas, visão). E, desfeito por inteiro (dentro da mesma transação, que volta),
# a visão pública é a da base mais a coluna destaque_posicao, com as mesmas opções. Não grava nada.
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

# a última definição da visão pública anterior ao destaque, tirada da própria migração
BASE=$(grep -l '^CREATE OR REPLACE VIEW public\.marketplace_shops' "$(dirname "$0")"/../../supabase/migrations/*.sql \
  | awk -F/ '$NF < "20261124003640"' | tail -1)
[ -n "$BASE" ] || falhou "não achei a visão pública da base"
CONFERIDO=$( {
  sed -n '/^COMMIT;/q;p' "$ROTEIRO"
  sed -n '/^CREATE OR REPLACE VIEW public\.marketplace_shops/,/;/p' "$BASE" \
    | sed 's/^CREATE OR REPLACE VIEW public\.marketplace_shops/CREATE TEMP VIEW vitrine_da_base/'
  cat <<'SQL'
DO $$
DECLARE
  v_agora text := regexp_replace(pg_get_viewdef('public.marketplace_shops'::regclass), '\s+', ' ', 'g');
  v_base text := regexp_replace(pg_get_viewdef('vitrine_da_base'::regclass), '\s+', ' ', 'g');
BEGIN
  IF position(', destaque_posicao FROM' IN v_agora) = 0
     OR replace(v_agora, ', destaque_posicao FROM', ' FROM') <> v_base THEN
    RAISE EXCEPTION 'a visão pública não voltou à da base: % / %', v_agora, v_base;
  END IF;
  IF (SELECT reloptions FROM pg_class WHERE oid = 'public.marketplace_shops'::regclass)
     IS DISTINCT FROM (SELECT reloptions FROM pg_class WHERE oid = 'vitrine_da_base'::regclass)
     OR NOT has_table_privilege('anon', 'public.marketplace_shops', 'SELECT') THEN
    RAISE EXCEPTION 'opções ou leitura da visão pública mudaram';
  END IF;
END $$;
SELECT 'visao_conferida';
ROLLBACK;
SQL
} | $DB 2>&1 ) || falhou "conferência da visão: $CONFERIDO"
case "$CONFERIDO" in
  *visao_conferida*) ;;
  *) falhou "a conferência da visão não rodou: $CONFERIDO" ;;
esac
[ "$(retrato)" = "$ANTES" ] || falhou "a conferência da visão deixou efeito"
echo "ok: destaque desfazer atômico"
