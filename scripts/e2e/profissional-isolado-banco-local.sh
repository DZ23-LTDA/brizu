#!/usr/bin/env bash
# e2e do profissional (jornada J4 do G0-E2E: vê só a própria agenda e as próprias
# comissões, e o atendimento que conclui vira comissão) contra um banco LOCAL: o
# do PC ou o descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/profissional-isolado-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/profissional-isolado.sql (IDs fixos e3a00000-…;
#    recusa se já existirem): dois profissionais da loja, o A (com login pela
#    senha sorteada no banco, a única saída, guardada numa variável e nunca
#    impressa) e o colega B, um agendamento confirmado de cada um amanhã e uma
#    comissão pendente do B. O token da execução vai no nome da loja;
# 3. roda tests/e2e/profissional-isolado.spec.ts (desktop): pela API, com a
#    sessão do A, o agendamento e a comissão do B não vêm; na tela, o A vê só o
#    próprio cliente e nenhuma comissão do B, conclui o atendimento e vê a
#    comissão de R$ 20,00;
# 4. confere o estado exato: o agendamento do A concluído com uma comissão
#    pendente de 20.00; o do B confirmado, com a comissão de 33.33 intacta;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-profissional-isolado.sql),
#    no PC e no CI, mesmo se o teste falhar; só remove a loja com o token desta
#    execução; falha da remoção não é engolida.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY (o login do spec é pela API), obrigatórias;
# SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT (padrão
# "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
# o login da dona de teste é pela API do Auth (tests/e2e/support/sessao-pela-api.ts)
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login do spec é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-profissional-isolado.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do profissional em andamento ($TRAVA)" >&2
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
# execução (o token vai no nome da loja)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-profissional-isolado.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do profissional ficaram no banco; remova com scripts/e2e/remover-profissional-isolado.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/profissional-isolado.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_PROF_TOKEN="$TOKEN" E2E_PROF_SENHA="$SENHA"

cd "$RAIZ"
# só o relatório em lista: o HTML guardaria os passos com os valores digitados
# shellcheck disable=SC2086
$PW test tests/e2e/profissional-isolado.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o estado exato do fim: agendamento:status:comissões de cada profissional (A, B)
estado=$(psql_db <<'SQL'
SELECT string_agg(a.status::text || ':' || coalesce(
         (SELECT string_agg(c.amount::text || '/' || c.status, ',' ORDER BY c.amount)
            FROM public.commissions c
           WHERE c.professional_id = a.professional_id AND c.shop_id = a.shop_id), '-'),
       ' | ' ORDER BY a.starts_at)
  FROM public.appointments a
 WHERE a.shop_id = 'e3a00000-0000-4000-8000-0000000000a0';
SQL
)
esperado="completed:20.00/pending | confirmed:33.33/pending"
if [ "$estado" != "$esperado" ]; then
  echo "estado do banco diferente do esperado no fim do e2e do profissional" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $estado" >&2
  exit 1
fi

echo "e2e do profissional ok: só vê o que é dele (tela e API), e o atendimento concluído virou comissão de R\$ 20,00"
