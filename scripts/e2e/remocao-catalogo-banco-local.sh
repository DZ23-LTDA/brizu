#!/usr/bin/env bash
# e2e da remoção de estabelecimento NÃO reivindicado (G4) contra um banco LOCAL:
# o do PC ou o descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/remocao-catalogo-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/remocao-do-catalogo.sql (IDs fixos e4c00000-…;
#    recusa se já existirem): dois perfis fictícios só com dados comerciais. O
#    token da execução vai no nome deles e no arquivo da importação;
# 3. roda tests/e2e/remocao-do-catalogo.spec.ts (visitante, sem conta; 390 e 1280
#    nos dois temas, com axe);
# 4. confere no banco o conjunto EXATO: o perfil removido fora da vitrine e da
#    indexação, com a marca da remoção e UM pedido removido_da_vitrine sem contato
#    nem consentimento; o outro perfil intocado e sem pedido;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-remocao-catalogo.sql), no PC
#    e no CI, mesmo se o teste falhar ou a resposta da fixture se perder depois do
#    commit; só remove a fixture com o token desta execução; falha da remoção não
#    é engolida.
#
# O limite por endereço de rede da rota é de 5 pedidos por hora: cada execução faz
# um. Mais de 5 execuções na mesma hora, no mesmo PC, reprovam com "limite".
#
# Variáveis: E2E_BASE_URL e E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app),
# obrigatórias; SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT
# (padrão "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão dona
# está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-remocao-catalogo.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da remoção em andamento ($TRAVA)" >&2
  echo "Se nenhuma estiver rodando (sobra de execução interrompida): rmdir \"$TRAVA\"" >&2
  exit 1
}
trap 'rmdir "$TRAVA" 2> /dev/null || true' EXIT

# as sessões levam a marca da trava: o auxiliar as encerra antes de soltá-la
psql_db() { docker exec -i -e PGAPPNAME="$BRIZU_TRAVA_DO_BANCO-sql" "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

for url in "$E2E_BASE_URL" "$E2E_SUPABASE_URL"; do
  node -e '
    const u = new URL(process.argv[1]);
    const ok = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
      && u.username === "" && u.password === "";
    if (!ok) { console.error("recusado: " + process.argv[1] + " não é loopback"); process.exit(1); }
  ' "$url"
done

marcas=$(psql_db <<'SQL'
SELECT (to_regclass('private.ambiente_local') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)))::text;
SQL
)
[ "$marcas" = "true" ] || { echo "recusado: banco sem as marcas de banco local" >&2; exit 1; }

TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
[[ "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "token da execução inválido" >&2; exit 1; }

# a remoção roda desde o momento em que a fixture PODE ter entrado (TENTOU=1),
# mesmo que a resposta dela se perca depois do commit; só apaga o que é DESTA
# execução (o token vai no arquivo da importação)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-remocao-catalogo.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da remoção ficaram no banco; remova com scripts/e2e/remover-remocao-catalogo.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
{
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  cat "$RAIZ/tests/e2e/fixtures/remocao-do-catalogo.sql"
} | psql_db

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_REMOCAO_TOKEN="$TOKEN"

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/remocao-do-catalogo.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o conjunto exato dos dois perfis e dos pedidos deles (por ID e por slug: pedido
# órfão também conta)
gravado=$(psql_db <<'SQL'
SELECT string_agg(x, ',' ORDER BY x) FROM (
  SELECT 'perfil ' || p.slug || ' visivel=' || p.catalog_visible || ' indexavel=' || p.seo_indexable
         || ' marca=' || (p.removal_requested_at IS NOT NULL) || ' dono=' || (p.claimed_shop_id IS NOT NULL) AS x
    FROM public.pre_registered_businesses p
   WHERE p.id IN ('e4c00000-0000-4000-8000-0000000000b1', 'e4c00000-0000-4000-8000-0000000000b2')
  UNION ALL
  SELECT 'pedido ' || r.slug || ' ' || r.status || ' perfil=' || coalesce(right(r.pre_registration_id::text, 2), '--')
         || ' cidade=' || coalesce(r.cidade, '-') || '/' || coalesce(r.uf, '-')
         || ' motivo=' || (r.motivo IS NOT NULL) || ' contato=' || (r.contato IS NOT NULL)
         || ' aceite=' || (r.contato_consentido_em IS NOT NULL) || ' resolvido=' || (r.resolvido_em IS NOT NULL)
    FROM public.catalog_removal_requests r
   WHERE r.pre_registration_id IN ('e4c00000-0000-4000-8000-0000000000b1', 'e4c00000-0000-4000-8000-0000000000b2')
      OR r.slug IN ('e2e-remocao-vitrine', 'e2e-remocao-remover')
) s;
SQL
)
esperado="pedido e2e-remocao-remover removido_da_vitrine perfil=b2 cidade=Cidade Prova Remoção/ZZ motivo=true contato=false aceite=false resolvido=false"
esperado="$esperado,perfil e2e-remocao-remover visivel=false indexavel=false marca=true dono=false"
esperado="$esperado,perfil e2e-remocao-vitrine visivel=true indexavel=false marca=false dono=false"
if [ "$gravado" != "$esperado" ]; then
  echo "o que o e2e da remoção gravou difere do esperado" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $gravado" >&2
  exit 1
fi

echo "e2e da remoção ok: perfil fora da vitrine na hora, um pedido sem contato, o outro perfil intocado"
