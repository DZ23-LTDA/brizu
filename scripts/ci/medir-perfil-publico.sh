#!/usr/bin/env bash
# G6-9-P3 / G0-2400: tempo da consulta pública do perfil (loader de /$slug e do
# agendamento, src/lib/loja/barber-catalog.server.ts) num banco com disco nativo, em
# escala: 1.000 lojas públicas e 5.000 pré-cadastros publicados. Mede a
# PRIMEIRA consulta de uma conexão nova (o caso que dava 500 por
# statement_timeout no PC) e a mesma consulta a quente, e imprime as medianas.
# Só reprova acima de um teto folgado na 1ª consulta (LIMITE_FRIO_MS, padrão
# 500), para não ficar instável, ou se a consulta não achar o perfil.
#
# O tempo é o do cliente (\timing do psql) para o SELECT real, com o mesmo
# filtro e o LIMIT 2 do loader: inclui parsing, reescrita das views,
# planejamento e execução. Cada amostra é um backend novo (catálogo, planos e
# funções começam vazios); a 2ª execução, na mesma conexão, é a quente.
#
# Mede, cada um em N conexões novas (N_CONEXOES, padrão 7):
#   1. a view do perfil como anon, por slug de loja (o loader);
#   2. a view do perfil como anon, por slug de pré-cadastro (o loader);
#   3. shop_ready_for_bookings(loja) (a prontidão por trás de booking_enabled);
#   4. a projeção interna (dz23_public_projection) por slug de loja.
#
# A semente FICA no banco: este roteiro só roda no banco DESCARTÁVEL do CI, como
# o último passo que usa o banco (o runner é destruído no fim do job). Exige,
# como o e2e do agendamento, E2E_BANCO_DESCARTAVEL=1 com GITHUB_ACTIONS=true, e
# as marcas de banco local (private.ambiente_local e app.ambiente=local). Nunca
# rode no banco do PC: não há limpeza.
#
# Uso (CI, job banco-descartavel): bash scripts/ci/medir-perfil-publico.sh
# Variáveis: SUPABASE_DB_CONTAINER (padrão brizu-supabase-db), N_CONEXOES,
# LIMITE_FRIO_MS, GITHUB_STEP_SUMMARY (resumo do job, se houver).
set -euo pipefail

if [ "${E2E_BANCO_DESCARTAVEL:-0}" != "1" ] || [ "${GITHUB_ACTIONS:-}" != "true" ]; then
  echo "recusado: só no banco descartável do CI (E2E_BANCO_DESCARTAVEL=1 e GITHUB_ACTIONS=true); a semente não é removida" >&2
  exit 1
fi

DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
N="${N_CONEXOES:-7}"
LIMITE="${LIMITE_FRIO_MS:-500}"
[[ "$N" =~ ^[1-9][0-9]?$ ]] || { echo "N_CONEXOES inválido: $N" >&2; exit 1; }
[[ "$LIMITE" =~ ^[1-9][0-9]*$ ]] || { echo "LIMITE_FRIO_MS inválido: $LIMITE" >&2; exit 1; }

# lock preso de um passo anterior (ex.: e2e que falhou) não pendura o passo
LIMITES_PG="-c lock_timeout=30s -c statement_timeout=120s"
psql_adm() { docker exec -i -e PGOPTIONS="$LIMITES_PG" "$DB" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# 0. só banco local, e semente ainda não aplicada
marcas=$(psql_adm <<'SQL'
SELECT (to_regclass('private.ambiente_local') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)))::text;
SQL
)
[ "$marcas" = "true" ] || { echo "recusado: banco sem as marcas de banco local" >&2; exit 1; }
existentes=$(psql_adm -c "SELECT count(*) FROM public.shops WHERE slug LIKE 'escala-perfil-%'")
[ "$existentes" = "0" ] || { echo "recusado: a semente escala-perfil-* já existe neste banco" >&2; exit 1; }

# 1. semente em escala (~12.000 linhas). Gatilhos e checagem de chave
#    estrangeira desligados só na carga, para as linhas não dispararem
#    notificações e projeções; as linhas-pai são semeadas antes das filhas, então
#    as referências ficam íntegras por construção, e os CHECK continuam valendo.
psql_adm <<'SQL'
CREATE OR REPLACE FUNCTION pg_temp.id_semente(grupo text, n int) RETURNS uuid
  LANGUAGE sql IMMUTABLE AS $$ SELECT ('e5ca1a00-0000-4000-' || grupo || '-' || lpad(to_hex(n), 12, '0'))::uuid $$;
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email)
SELECT pg_temp.id_semente('8000', i),
       CASE WHEN i = 0 THEN 'escala-perfil-importador@teste.invalid' ELSE 'escala-perfil-' || i || '@teste.invalid' END
  FROM generate_series(0, 1000) i;
INSERT INTO public.marketplace_imports (id, created_by, filename, vertical)
VALUES (pg_temp.id_semente('a000', 1), pg_temp.id_semente('8000', 0), 'escala-perfil.csv', 'BARBER');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, marketplace_visible, claim_status, business_type,
                          bookings_enabled, plan_status, address, city, timezone)
SELECT ARRAY['barbearia'], pg_temp.id_semente('9000', i), pg_temp.id_semente('8000', i),
       'Loja escala ' || i, 'escala-perfil-loja-' || i, true, 'claimed', 'barbearia', true, 'active',
       'Rua ' || i, 'São Paulo', 'America/Sao_Paulo'
  FROM generate_series(1, 1000) i;
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
SELECT pg_temp.id_semente('c000', (i - 1) * 3 + k), pg_temp.id_semente('9000', i),
       'Serviço ' || k, 50, 30, true, true
  FROM generate_series(1, 1000) i, generate_series(1, 3) k;
INSERT INTO public.professionals (id, shop_id, name, active)
SELECT pg_temp.id_semente('d000', (i - 1) * 2 + k), pg_temp.id_semente('9000', i), 'Profissional ' || k, true
  FROM generate_series(1, 1000) i, generate_series(1, 2) k;
-- 5.000 pré-cadastros publicados no catálogo; os 500 primeiros reivindicados
-- pelas lojas 501..1000
INSERT INTO public.pre_registered_businesses (
  id, vertical, slug, name, normalized_name, record_hash, source, source_url, import_id,
  identity_classification, catalog_visible, catalog_classification, provenance_status, status,
  claimed_shop_id, city, state)
SELECT pg_temp.id_semente('b000', i), 'BARBER', 'escala-perfil-pre-' || i, 'Pré escala ' || i,
       'pre escala ' || i, encode(sha256(convert_to('escala-perfil-' || i, 'UTF8')), 'hex'), 'medicao-ci',
       'https://exemplo.invalid/' || i, pg_temp.id_semente('a000', 1), 'UNIQUE', true,
       'READY_FOR_CATALOG', 'APPROVED', 'PUBLISHED',
       CASE WHEN i <= 500 THEN pg_temp.id_semente('9000', 500 + i) END, 'São Paulo', 'SP'
  FROM generate_series(1, 5000) i;
COMMIT;
ANALYZE public.shops, public.services, public.professionals, public.pre_registered_businesses;
SQL
contagem=$(psql_adm -c "SELECT count(*) FILTER (WHERE slug LIKE 'escala-perfil-loja-%') FROM public.shops")
[ "$contagem" = "1000" ] || { echo "semente incompleta: $contagem lojas" >&2; exit 1; }

# 2. medição
LOJA="e5ca1a00-0000-4000-9000-$(printf '%012x' 250)"
VIEW="public.barber_catalog_profiles_scoped"
PROJ="dz23_public_projection.barber_catalog_profiles_scoped"
declare -a ROTULOS=(
  "perfil por loja (anon, loader)"
  "perfil por pré-cadastro (anon, loader)"
  "shop_ready_for_bookings"
  "projeção interna"
)
declare -a PAPEIS=(anon anon postgres postgres)
declare -a CONSULTAS=(
  "SELECT * FROM $VIEW WHERE slug = 'escala-perfil-loja-250' AND published = true LIMIT 2"
  "SELECT * FROM $VIEW WHERE slug = 'escala-perfil-pre-4000' AND published = true LIMIT 2"
  "SELECT * FROM public.shop_ready_for_bookings('$LOJA')"
  "SELECT * FROM $PROJ WHERE slug = 'escala-perfil-loja-250' LIMIT 2"
)

# LC_ALL=C: ponto decimal em qualquer runner (o psql já sai em LC_ALL=C)
mediana() { LC_ALL=C sort -n | LC_ALL=C awk '{v[NR]=$1} END{ if (NR==0) {print "nan"; exit}
  if (NR%2) printf "%.1f", v[(NR+1)/2]; else printf "%.1f", (v[NR/2]+v[NR/2+1])/2 }'; }
pior() { LC_ALL=C sort -n | tail -1 | LC_ALL=C awk '{printf "%.1f", $1}'; }

reprovou=0
tabela="| consulta | 1ª consulta (ms, mediana de $N) | 1ª consulta (pior) | a quente (ms, mediana) | linhas |"$'\n'"|---|---|---|---|---|"
for k in "${!ROTULOS[@]}"; do
  frios=(); quentes=(); linhas=""
  for _ in $(seq 1 "$N"); do
    # as 2 execuções cronometradas têm a saída descartada; a contagem de linhas
    # vem depois, na mesma conexão (já quente, fora da medição)
    saida=$(printf '%s\n' "BEGIN;" "SET LOCAL ROLE ${PAPEIS[$k]};" '\o /dev/null' '\timing on' \
      "${CONSULTAS[$k]};" "${CONSULTAS[$k]};" '\timing off' '\o' \
      "SELECT 'linhas=' || count(*) FROM (${CONSULTAS[$k]}) AS q;" "ROLLBACK;" \
      | docker exec -i -e LC_ALL=C -e PGOPTIONS="$LIMITES_PG" "$DB" \
          psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -qAt 2>&1) || {
      echo "FALHOU: ${ROTULOS[$k]}: o psql parou com erro:" >&2; printf '%s\n' "$saida" >&2; exit 1; }
    # LC_ALL=C: "Time: 12.345 ms" (sem rótulo nem vírgula decimal de outro idioma)
    tempos=$(printf '%s\n' "$saida" | sed -nE 's/^(Time|Tempo): ([0-9]+)[.,]?([0-9]*) ms.*/\2.\3/p')
    [ "$(printf '%s\n' "$tempos" | grep -c .)" = 2 ] || { echo "medição sem tempos: ${ROTULOS[$k]}" >&2; printf '%s\n' "$saida" >&2; exit 1; }
    frios+=("$(printf '%s\n' "$tempos" | sed -n 1p)")
    quentes+=("$(printf '%s\n' "$tempos" | sed -n 2p)")
    linhas=$(printf '%s\n' "$saida" | sed -nE 's/^linhas=([0-9]+)$/\1/p')
  done
  mf=$(printf '%s\n' "${frios[@]}" | mediana)
  pf=$(printf '%s\n' "${frios[@]}" | pior)
  mq=$(printf '%s\n' "${quentes[@]}" | mediana)
  tabela+=$'\n'"| ${ROTULOS[$k]} | $mf | $pf | $mq | $linhas |"
  [ "$linhas" = "1" ] || { echo "FALHOU: ${ROTULOS[$k]} devia achar 1 linha, achou '$linhas'" >&2; reprovou=1; }
  LC_ALL=C awk -v m="$mf" -v l="$LIMITE" 'BEGIN{exit !(m > l)}' && {
    echo "FALHOU: ${ROTULOS[$k]}: 1ª consulta com mediana ${mf} ms, acima do teto de ${LIMITE} ms" >&2; reprovou=1; }
done

resumo="### Consulta pública do perfil (G6-9-P3): 1.000 lojas e 5.000 pré-cadastros"$'\n\n'"$tabela"$'\n\n'"Tempo do cliente (\\timing) do SELECT real com o LIMIT 2 do loader; cada 1ª consulta num backend novo. Teto da 1ª consulta: ${LIMITE} ms (mediana)."
printf '%s\n' "$resumo"
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n' "$resumo" >> "$GITHUB_STEP_SUMMARY"
exit "$reprovou"
