#!/bin/sh
# O desfazer do destaque patrocinado (20261124003640) é uma transação só: com uma falha no ÚLTIMO passo, nada do que
# veio antes fica (rotinas, gatilho, tabelas, visão). E, desfeito por inteiro (dentro da mesma transação, que volta),
# a visão pública é a da base mais a coluna destaque_posicao, com as mesmas opções. Por fim o ciclo aplica, desfaz,
# aplica e desfaz, com a MESMA referência de pagamento nos dois: o segundo desfazer passa e devolve o premium de
# antes (o vencido volta desligado), o arquivo guarda os dois ciclos e a ACL do corte, sem as linhas do destaque,
# roda no banco desfeito. Não grava nada.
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

RAIZ="$(dirname "$0")/../.."
MIG="$RAIZ/supabase/migrations/20261124003640_brizu_destaque_patrocinado.sql"
ACL="$RAIZ/scripts/cutover/reconciliar-acl-funcoes.sql"
# o miolo de um roteiro, sem abrir nem confirmar transação
miolo() { sed -n '/^BEGIN;/,/^COMMIT;/p' "$1" | sed '/^BEGIN;/d;/^COMMIT;/d'; }
CICLO=$( {
  cat <<'SQL'
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-0000000c1c10', 'ciclo@teste.invalid');
INSERT INTO public.shops (id, owner_id, name, slug, timezone, business_type, marketplace_visible, plan_status,
  bookings_enabled, trial_ends_at, city, state, ramos, claim_status, marketplace_premium, marketplace_premium_until)
SELECT ('00000000-0000-0000-0000-0000000c1c1' || n)::uuid, '00000000-0000-0000-0000-0000000c1c10', nome, 'ciclo-' || n,
  'America/Sao_Paulo', 'barbearia', true, 'active', true, now() + interval '30 days', 'Cidade Ciclo', 'SP',
  '{barbearia}', 'claimed', premium, ate
  FROM (VALUES (1, 'zz valido', true, now() + interval '90 days'),
               (2, 'zz vencido', true, now() - interval '1 day'),
               (3, 'aa premium por fora', true, now() + interval '90 days')) AS v(n, nome, premium, ate);
INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  SELECT id, 'Corte', 50, 30, true, true FROM public.shops WHERE slug LIKE 'ciclo-%';
INSERT INTO public.professionals (shop_id, name, active)
  SELECT id, 'Pro', true FROM public.shops WHERE slug LIKE 'ciclo-%';
INSERT INTO public.professional_services (professional_id, service_id, shop_id)
  SELECT p.id, s.id, p.shop_id FROM public.professionals p JOIN public.services s ON s.shop_id = p.shop_id
    JOIN public.shops l ON l.id = p.shop_id WHERE l.slug LIKE 'ciclo-%';
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT id, 1, '09:00', '18:00', false FROM public.shops WHERE slug LIKE 'ciclo-%';
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE antes AS
  SELECT id, marketplace_premium AND marketplace_premium_until > now() AS premium, marketplace_premium_until AS ate
    FROM public.shops WHERE slug IN ('ciclo-1', 'ciclo-2');
CREATE FUNCTION pg_temp.comprar() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM private.brizu_destaque_criar(a.id, 'barbearia', 7, 'compra', 'ciclo-pagamento-' || a.id, 111, NULL) FROM antes a;
  -- a ordem da vitrine com limite: os três são premium, e os dois com posição entram no corte antes do premium posto
  -- por fora (sem posição), apesar de o nome dele vir primeiro
  IF (SELECT count(*) FROM (SELECT destaque_posicao FROM public.marketplace_shops WHERE slug LIKE 'ciclo-%'
        ORDER BY marketplace_premium DESC, destaque_posicao, name, id LIMIT 2) c
       WHERE c.destaque_posicao IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'patrocinado ficou fora do corte';
  END IF;
END $$;
CREATE FUNCTION pg_temp.conferir(_ciclos int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM antes a JOIN public.shops s ON s.id = a.id
              WHERE s.marketplace_premium IS DISTINCT FROM a.premium
                 OR s.marketplace_premium_until IS DISTINCT FROM a.ate) THEN
    RAISE EXCEPTION 'o desfazer % não devolveu o premium de antes', _ciclos;
  END IF;
  IF (SELECT count(*) FROM private.brizu_destaques_arquivados x JOIN antes a ON a.id = x.shop_id
       WHERE x.referencia_pagamento = 'ciclo-pagamento-' || a.id) <> 2 * _ciclos THEN
    RAISE EXCEPTION 'o arquivo não guardou os ciclos';
  END IF;
END $$;
SELECT pg_temp.comprar();
SQL
  miolo "$ROTEIRO"
  echo 'SELECT pg_temp.conferir(1);'
  miolo "$MIG"
  echo 'SELECT pg_temp.comprar();'
  miolo "$ROTEIRO"
  echo 'SELECT pg_temp.conferir(2);'
  # escrita de fora durante o destaque: DE PROPÓSITO o desfazer não toca nessa loja, e devolve a outra
  miolo "$MIG"
  cat <<'SQL'
SELECT pg_temp.comprar();
UPDATE public.shops SET marketplace_premium_until = now() + interval '200 days' WHERE slug = 'ciclo-1';
SQL
  miolo "$ROTEIRO"
  cat <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.shops WHERE slug = 'ciclo-1' AND marketplace_premium
                    AND marketplace_premium_until = now() + interval '200 days') THEN
    RAISE EXCEPTION 'o desfazer mexeu no premium posto por fora';
  END IF;
  IF EXISTS (SELECT 1 FROM antes a JOIN public.shops s ON s.id = a.id WHERE s.slug = 'ciclo-2'
              AND (s.marketplace_premium IS DISTINCT FROM a.premium OR s.marketplace_premium_until IS DISTINCT FROM a.ate)) THEN
    RAISE EXCEPTION 'o desfazer não devolveu a loja sem escrita de fora';
  END IF;
END $$;
SQL
  grep -v 'brizu_destaque' "$ACL" | sed '/^BEGIN;/d;/^COMMIT;/d'
  echo "SELECT 'ciclo_conferido'; ROLLBACK;"
} | $DB 2>&1 ) || falhou "ciclo aplica e desfaz: $(echo "$CICLO" | grep -m3 -E 'ERROR|DETAIL')"
case "$CICLO" in
  *ciclo_conferido*) ;;
  *) falhou "o ciclo não rodou até o fim" ;;
esac
[ "$(retrato)" = "$ANTES" ] || falhou "o ciclo deixou efeito"
echo "ok: destaque desfazer atômico"
