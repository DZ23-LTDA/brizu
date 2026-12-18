#!/usr/bin/env bash
# e2e da recepção que agenda por telefone (jornada J5 do G0-E2E: cadastrar o
# cliente novo e marcar o horário dele) contra um banco LOCAL: o do PC ou o
# descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/recepcao-por-telefone-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/recepcao-por-telefone.sql (IDs fixos e3b00000-…;
#    recusa se já existirem), que sorteia a senha da recepção no banco e a devolve
#    como única saída (guardada numa variável, nunca impressa). O token da execução
#    vai no nome da loja;
# 3. roda tests/e2e/recepcao-por-telefone.spec.ts (desktop): a recepção cadastra o
#    cliente novo em Clientes (telefone sorteado por execução), marca o horário
#    dele às 10:00 do dia-alvo (hoje + 2) na Agenda, e um visitante no /agendar
#    da loja não vê mais as 10:00 desse dia;
# 4. confere o estado exato: UM cliente da loja, com o nome e o telefone digitados,
#    e UM agendamento dele às 10:00 do dia-alvo, com o profissional e o serviço da
#    loja, R$ 50 e em aberto;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-recepcao-por-telefone.sql),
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-recepcao-por-telefone.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da recepção em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-recepcao-por-telefone.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da recepção ficaram no banco; remova com scripts/e2e/remover-recepcao-por-telefone.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

DIA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2)::text")
[[ "$DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $DIA" >&2; exit 1; }
# um telefone por execução, digitado pela recepção (DDD 61, celular)
TELEFONE="6198$(node -e 'process.stdout.write(String(require("crypto").randomInt(1000000, 9999999)))')"

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/recepcao-por-telefone.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_TELEFONE_TOKEN="$TOKEN" E2E_TELEFONE_DIA="$DIA" E2E_TELEFONE_CLIENTE="$TELEFONE"
export E2E_TELEFONE_RECEPCAO_EMAIL=e2e-telefone-recepcao@teste.invalid
export E2E_TELEFONE_SENHA="$SENHA"

cd "$RAIZ"
# só o relatório em lista: o HTML guardaria os passos com os valores digitados
# shellcheck disable=SC2086
$PW test tests/e2e/recepcao-por-telefone.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o estado exato do fim, numa linha: clientes | agendamentos
estado=$(psql_db <<'SQL'
WITH loja AS (SELECT 'e3b00000-0000-4000-8000-0000000000a0'::uuid AS id)
SELECT concat_ws(' | ',
  -- o telefone só com os dígitos, sem o 55 do país se o app o acrescentou
  (SELECT string_agg(c.name || ':' || right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 11), ',')
     FROM public.clients c, loja WHERE c.shop_id = loja.id),
  (SELECT string_agg(to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI')
                     || ':' || a.status::text
                     || ':' || (a.professional_id = 'e3b00000-0000-4000-8000-0000000000a1')::text
                     || ':' || (a.service_id = 'e3b00000-0000-4000-8000-0000000000a2')::text
                     || ':' || coalesce(a.price::text, '-')
                     || ':' || (a.client_id = (SELECT c.id FROM public.clients c WHERE c.shop_id = loja.id))::text,
                     ',')
     FROM public.appointments a, loja WHERE a.shop_id = loja.id));
SQL
)
esperado="Cliente E2E Telefone:$TELEFONE | $DIA 10:00:confirmed:true:true:50:true"
if [ "$estado" != "$esperado" ]; then
  echo "estado do banco diferente do esperado no fim da recepção por telefone" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $estado" >&2
  exit 1
fi

echo "e2e da recepção ok: cliente novo cadastrado e agendado às 10:00 de $DIA, com o profissional e o serviço da loja"
