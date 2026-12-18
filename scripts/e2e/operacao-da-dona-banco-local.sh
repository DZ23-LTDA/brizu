#!/usr/bin/env bash
# e2e da operação da dona (jornada J3 do G0-E2E: confirmar, check-in, concluir,
# comanda e caixa) contra um banco LOCAL: o do PC ou o descartável do CI (job
# banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/operacao-da-dona-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/operacao-da-dona.sql (IDs fixos e3d00000-…; recusa
#    se já existirem). A senha da dona é sorteada NO BANCO e lida da saída da
#    fixture para uma variável: nunca vai para o Git, argumento de processo nem
#    log. O token da execução vai no nome da loja;
# 3. roda tests/e2e/operacao-da-dona.spec.ts (desktop 1280);
# 4. confere no banco o estado EXATO do fim: o agendamento concluído e com a
#    chegada registrada; UMA comanda, fechada em dinheiro, total R$ 45 e desconto
#    R$ 5, com o item do serviço; UM lançamento de entrada de R$ 45 em dinheiro
#    na sessão de caixa; UMA sessão, fechada, aberta com R$ 100, esperado R$ 145,
#    conferido R$ 145 e diferença zero. (Só os lançamentos DA SESSÃO: a conclusão
#    do agendamento também lança "Atendimento concluído" sem sessão, pelo gatilho
#    on_appointment_completed; esse lançamento não entra na conferência);
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-operacao-da-dona.sql), no
#    PC e no CI, mesmo se o teste falhar ou a resposta da fixture se perder
#    depois do commit; só remove a loja com o token desta execução; falha da
#    remoção não é engolida.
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-operacao-da-dona.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da operação em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-operacao-da-dona.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da operação ficaram no banco; remova com scripts/e2e/remover-operacao-da-dona.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

# o agendamento é de HOJE (Hoje e a Agenda listam o dia da loja): perto da
# meia-noite, a fixture e o spec poderiam cair em dias diferentes. Faltando menos
# de 5 min (o fluxo leva ~1 min), espera a virada (o passo do CI tem folga)
read -r FALTA HORA < <(psql_db -F ' ' -c "SELECT ceil(extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') - (now() AT TIME ZONE 'America/Sao_Paulo')))::int, to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'HH24') || ':00'")
if [ "$FALTA" -lt 300 ]; then
  echo "perto da meia-noite na loja: espera $((FALTA + 30)) s pela virada"
  sleep $((FALTA + 30))
  HORA="00:00"
fi
[[ "$HORA" =~ ^([01][0-9]|2[0-3]):00$ ]] || { echo "hora do agendamento inválida: $HORA" >&2; exit 1; }

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set e2e_hora '%s'\n" "$HORA"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/operacao-da-dona.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_OPERACAO_TOKEN="$TOKEN" E2E_OPERACAO_HORA="$HORA"
export E2E_OPERACAO_DONA_EMAIL=e2e-operacao-dona@teste.invalid
export E2E_OPERACAO_SENHA="$SENHA"

cd "$RAIZ"
# só o relatório em lista: o HTML guardaria os passos com os valores digitados
# shellcheck disable=SC2086
$PW test tests/e2e/operacao-da-dona.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o estado exato do fim, numa linha: agendamento | comandas | lançamentos | caixa
estado=$(psql_db <<'SQL'
WITH loja AS (SELECT 'e3d00000-0000-4000-8000-0000000000a0'::uuid AS id)
SELECT concat_ws(' | ',
  (SELECT string_agg(a.status::text || ':' || (a.checked_in_at IS NOT NULL)::text, ',')
     FROM public.appointments a, loja WHERE a.shop_id = loja.id),
  (SELECT string_agg(c.status || ':' || coalesce(c.payment_method, '-') || ':' || c.total_cents
                     || ':' || c.discount_cents || ':' || (c.closed_at IS NOT NULL)::text
                     || ':' || (SELECT count(*) FROM public.comanda_items i
                                 WHERE i.comanda_id = c.id
                                   AND i.service_id = 'e3d00000-0000-4000-8000-0000000000a2'),
                     ',')
     FROM public.comandas c, loja WHERE c.shop_id = loja.id),
  (SELECT string_agg(f.kind || ':' || f.amount_cents || ':' || coalesce(f.payment_method, '-')
                     || ':' || (f.cash_session_id IS NOT NULL)::text, ',')
     FROM public.finance_entries f, loja
    WHERE f.shop_id = loja.id AND f.cash_session_id IS NOT NULL),
  (SELECT string_agg(s.status || ':' || s.opening_amount_cents || ':' || s.expected_amount_cents
                     || ':' || s.closing_amount_cents || ':' || s.difference_cents, ',')
     FROM public.cash_register_sessions s, loja WHERE s.shop_id = loja.id));
SQL
)
esperado="completed:true | closed:cash:4500:500:true:1 | income:4500:cash:true | closed:10000:14500:14500:0"
if [ "$estado" != "$esperado" ]; then
  echo "estado do banco diferente do esperado no fim da operação da dona" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $estado" >&2
  exit 1
fi

echo "e2e da operação da dona ok: concluído com chegada, comanda de R\$ 45 em dinheiro lançada no caixa, caixa fechado em R\$ 145 sem diferença"
