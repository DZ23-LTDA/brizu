#!/usr/bin/env bash
# e2e do feriado municipal fechado (fatia 4 do G0-feriados-estaduais-e-municipais:
# a dona fecha o feriado da cidade e o cliente não agenda no dia) contra um banco
# LOCAL: o do PC ou o descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/feriado-municipal-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/feriado-municipal.sql (IDs fixos e5f00000-…; recusa
#    se já existirem): a loja em Campinas/SP recebendo agendamentos, a dona com a
#    senha sorteada no banco (guardada numa variável e nunca impressa) e, num
#    dia-alvo D de hoje + 3 a hoje + 10, o feriado municipal "Feriado E2E <token>"
#    (com a marca de carga do ano, se faltar). O token da execução vai no nome da
#    loja e do feriado;
# 3. roda tests/e2e/feriado-municipal.spec.ts (desktop): a dona liga o feriado em
#    Funcionamento; o visitante do /agendar lê "Sem horários livres neste dia." em D
#    e vê horários no dia seguinte;
# 4. confere no banco: UM bloqueio na loja, o da loja inteira com a marca
#    feriado_regional:D cobrindo exatamente o dia local de D, e nenhum agendamento;
# 5. remove tudo (scripts/e2e/remover-feriado-municipal.sql), no PC e no CI, mesmo se
#    o teste falhar; só remove o que tem o token desta execução; falha da remoção não
#    é engolida.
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-feriado-municipal.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do feriado municipal em andamento ($TRAVA)" >&2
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
# execução (o token vai no nome da loja e do feriado)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-feriado-municipal.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do feriado municipal ficaram no banco; remova com scripts/e2e/remover-feriado-municipal.sql" >&2
      status=1
    fi
  fi
  if [ -n "${MARCA:-}" ]; then rm -f "$MARCA" || true; fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
SAIDA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/feriado-municipal.sql"
} | psql_db)
[[ "$SAIDA" =~ ^[0-9a-f]{48}\|[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] \
  || { echo "a fixture não devolveu a saída esperada (senha|dia|controle)" >&2; exit 1; }
IFS='|' read -r SENHA DIA CONTROLE <<< "$SAIDA"
unset SAIDA

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_FERIADO_TOKEN="$TOKEN" E2E_FERIADO_DIA="$DIA" E2E_FERIADO_CONTROLE="$CONTROLE"
export E2E_FERIADO_SENHA="$SENHA"
# o spec grava o token aqui só no fim do fluxo inteiro: sem ele, o teste não rodou
# (pulado ou cortado) e a conferência do banco não vale como verde
MARCA="$(mktemp)"
: > "$MARCA"
# no Git Bash do Windows o Node não entende /c/...: passa o caminho misto (C:/...)
if command -v cygpath > /dev/null 2>&1; then MARCA="$(cygpath -m "$MARCA")"; fi
export E2E_FERIADO_MARCA="$MARCA"

cd "$RAIZ"
# só o relatório em lista: o HTML guardaria os passos com os valores digitados
# shellcheck disable=SC2086
$PW test tests/e2e/feriado-municipal.spec.ts --project=desktop-chromium --retries=0 --reporter=list

if [ "$(cat "$MARCA")" != "$TOKEN" ]; then
  echo "o spec do feriado municipal não chegou ao fim (pulado ou cortado): sem verde" >&2
  exit 1
fi

# o bloqueio da loja inteira cobre exatamente o dia local de D, e é o único; nenhum
# agendamento nasceu
estado=$(psql_db -v dia="$DIA" <<'SQL'
WITH loja AS (SELECT 'e5f00000-0000-4000-8000-0000000000a0'::uuid AS id)
SELECT concat_ws(' | ',
  (SELECT string_agg(coalesce(b.professional_id::text, 'loja') || ':' || b.reason || ':'
                     || (b.starts_at = (:'dia'::date)::timestamp AT TIME ZONE 'America/Sao_Paulo'
                         AND b.ends_at = (:'dia'::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')::text,
                     ',')
     FROM public.barber_schedule_blocks b, loja WHERE b.shop_id = loja.id),
  (SELECT count(*) FROM public.appointments a, loja WHERE a.shop_id = loja.id));
SQL
)
esperado="loja:feriado_regional:$DIA:true | 0"
if [ "$estado" != "$esperado" ]; then
  echo "o banco não ficou como o e2e do feriado municipal espera" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $estado" >&2
  exit 1
fi

echo "e2e do feriado municipal ok: a dona fechou o feriado da cidade, o cliente não achou horário no dia e o banco tem só o bloqueio da loja inteira"
