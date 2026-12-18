#!/usr/bin/env bash
# e2e do pagamento online (jornada J6 do G0-E2E, opção A1: a parte local, sem rede
# e sem chave da Stripe) contra um banco LOCAL: o do PC ou o descartável do CI (job
# banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_STRIPE_WEBHOOK_SEGREDO=<o PAYMENTS_SANDBOX_WEBHOOK_SECRET com que o app subiu> \
#     bash scripts/e2e/pagamento-online-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback, banco sem as marcas de local e um
#    segredo de webhook que não seja de teste gerado para o e2e (whsec_e2e…);
# 2. aplica tests/e2e/fixtures/pagamento-online.sql (IDs fixos e3700000-…; recusa
#    se já existirem): a cobrança online PENDING (R$ 50, cartão) de um agendamento
#    de amanhã, com a sessão cs_test_e2epag_<token>; a senha da dona, sorteada no
#    banco, é a única saída (guardada numa variável, nunca impressa);
# 3. roda o 1º teste do spec (a dona vê "Aguardando pagamento online");
# 4. manda ao /webhook/stripe?env=sandbox do app, conferindo o banco depois de cada:
#    a) checkout.session.expired com assinatura FORJADA (outro segredo): 400, a
#       cobrança segue PENDING e nenhum alerta;
#    b) checkout.session.expired assinado certo, mas com valor que não confere
#       (R$ 40): 200, UM alerta "sessao_diverge_da_linha" da loja, cobrança PENDING;
#    c) checkout.session.expired assinado certo e que confere: 200, cobrança
#       EXPIRED, nenhum alerta novo;
#    d) o mesmo evento (c) de novo: 200, nada muda (reentrega da Stripe);
# 5. roda o 2º teste do spec (a dona vê "Pagamento não concluído");
# 6. remove tudo pelos IDs fixos (scripts/e2e/remover-pagamento-online.sql), no PC
#    e no CI, mesmo se o teste falhar; só remove a loja com o token desta execução;
#    falha da remoção não é engolida.
#
# Nada aqui fala com a Stripe: o caminho da expiração não consulta a API, e o app de
# e2e não tem chave da Stripe. O pago e o estorno (que consultam a API) ficam fora.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app),
# SUPABASE_PUBLISHABLE_KEY (o login do spec é pela API) e E2E_STRIPE_WEBHOOK_SEGREDO,
# obrigatórias; SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT
# (padrão "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${E2E_STRIPE_WEBHOOK_SEGREDO:?E2E_STRIPE_WEBHOOK_SEGREDO é obrigatória (o segredo de teste do app de e2e)}"
# o login da dona de teste é pela API do Auth (tests/e2e/support/sessao-pela-api.ts)
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login do spec é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# só um segredo de teste gerado para o e2e (nunca o de um ambiente de verdade)
[[ "$E2E_STRIPE_WEBHOOK_SEGREDO" =~ ^whsec_e2e[0-9a-f]{32,}$ ]] || {
  echo "recusado: E2E_STRIPE_WEBHOOK_SEGREDO não é um segredo de teste do e2e (whsec_e2e + hex)" >&2
  exit 1
}
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-pagamento-online.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do pagamento em andamento ($TRAVA)" >&2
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

# temporários: a marca do spec, o corpo do evento e o cabeçalho da assinatura
MARCA="$(mktemp)"
CORPO="$(mktemp)"
CABECALHO="$(mktemp)"
RESPOSTA="$(mktemp)"

# a remoção roda desde o momento em que a fixture PODE ter entrado (TENTOU=1),
# mesmo que a resposta dela se perca depois do commit; só apaga o que é DESTA
# execução (o token vai no nome da loja)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-pagamento-online.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do pagamento ficaram no banco; remova com scripts/e2e/remover-pagamento-online.sql" >&2
      status=1
    fi
  fi
  for f in "$MARCA" "$CORPO" "$CABECALHO" "$RESPOSTA"; do
    if [ -n "$f" ]; then rm -f "$f" || true; fi
  done
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

# no Git Bash do Windows o Node e o curl não entendem /c/...: caminhos mistos (C:/...)
para_nativo() { if command -v cygpath > /dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
MARCA_N="$(para_nativo "$MARCA")"
CORPO_N="$(para_nativo "$CORPO")"
CABECALHO_N="$(para_nativo "$CABECALHO")"
RESPOSTA_N="$(para_nativo "$RESPOSTA")"

AMANHA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1)::text")
[[ "$AMANHA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data de amanhã inválida: $AMANHA" >&2; exit 1; }

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/pagamento-online.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_PAGAMENTO_TOKEN="$TOKEN" E2E_PAGAMENTO_AMANHA="$AMANHA"
export E2E_PAGAMENTO_SENHA="$SENHA" E2E_PAGAMENTO_MARCA="$MARCA_N"

cd "$RAIZ"

# um teste do spec por vez (--grep), e a marca dele precisa sair igual
rodar_teste() {
  local qual="$1" marca_esperada="$2"
  : > "$MARCA"
  # só o relatório em lista: o HTML guardaria os passos com os valores digitados
  # shellcheck disable=SC2086
  $PW test tests/e2e/pagamento-online.spec.ts --project=desktop-chromium --retries=0 \
    --reporter=list --grep "$qual"
  if [ "$(cat "$MARCA")" != "$marca_esperada" ]; then
    echo "o teste \"$qual\" do pagamento não chegou ao fim (pulado ou cortado): sem verde" >&2
    exit 1
  fi
}

# o estado da cobrança e dos alertas DESTA execução (da loja ou com o token no ID do
# evento): status | alertas (motivo/loja). O token é 12 hex, conferido acima
estado() {
  psql_db <<SQL
SELECT concat_ws(' | ',
  (SELECT status FROM public.customer_payments WHERE id = 'e3700000-0000-4000-8000-0000000000c1'),
  coalesce((SELECT string_agg(e.processing_error || '/' ||
                    CASE WHEN e.shop_id = 'e3700000-0000-4000-8000-0000000000a0' THEN 'loja' ELSE 'outra' END,
                    ',' ORDER BY e.event_id)
              FROM public.payment_provider_events e
             WHERE e.provider = 'stripe_cliente_alerta'
               AND (e.event_id LIKE 'evt\\_e2epag\\_${TOKEN}\\_%'
                    OR e.shop_id = 'e3700000-0000-4000-8000-0000000000a0')), '-'));
SQL
}
conferir() {
  local passo="$1" esperado="$2" agora
  agora="$(estado)"
  if [ "$agora" != "$esperado" ]; then
    echo "estado diferente do esperado depois de: $passo" >&2
    echo "  esperado: $esperado" >&2
    echo "  gravado:  $agora" >&2
    exit 1
  fi
}

# monta o evento checkout.session.expired desta execução (sem segredo no corpo)
evento() {
  local id="$1" valor="$2"
  node -e '
    const [id, token, valor] = process.argv.slice(1);
    const agora = Math.floor(Date.now() / 1000);
    process.stdout.write(JSON.stringify({
      id, object: "event", type: "checkout.session.expired", api_version: "2026-03-25.dahlia",
      created: agora, livemode: false,
      data: { object: {
        id: "cs_test_e2epag_" + token, object: "checkout.session", mode: "payment",
        status: "expired", payment_status: "unpaid", amount_total: Number(valor), currency: "brl",
        client_reference_id: "e3700000-0000-4000-8000-0000000000c1", payment_intent: null,
        metadata: { brizu_pagamento: "e3700000-0000-4000-8000-0000000000c1" },
      } },
    }));
  ' "$id" "$TOKEN" "$valor" > "$CORPO"
}

# assina o corpo como a Stripe (t=…,v1=HMAC-SHA256(segredo, "t.corpo")) e grava o
# cabeçalho num arquivo; o segredo entra pelo ambiente, nunca pela linha de comando
assinar() {
  local segredo_var="$1"
  E2E_SEGREDO_DO_PASSO="${!segredo_var}" node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const [corpo, cabecalho] = process.argv.slice(1);
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac("sha256", process.env.E2E_SEGREDO_DO_PASSO)
      .update(t + "." + fs.readFileSync(corpo, "utf8")).digest("hex");
    fs.writeFileSync(cabecalho, "Stripe-Signature: t=" + t + ",v1=" + v1 + "\n");
  ' "$CORPO_N" "$CABECALHO_N"
}

# manda o evento ao webhook do app e confere o código HTTP
mandar() {
  local passo="$1" codigo_esperado="$2" codigo
  codigo=$(curl -sS -o "$RESPOSTA_N" -w '%{http_code}' --max-time 30 \
    -H "Content-Type: application/json" -H "@$CABECALHO_N" \
    --data-binary "@$CORPO_N" "$E2E_BASE_URL/webhook/stripe?env=sandbox")
  if [ "$codigo" != "$codigo_esperado" ]; then
    echo "webhook ($passo): HTTP $codigo, esperado $codigo_esperado" >&2
    head -c 300 "$RESPOSTA" >&2 || true
    echo >&2
    exit 1
  fi
}

# 3. antes: a dona vê a cobrança aguardando
conferir "a fixture" "PENDING | -"
rodar_teste "antes do webhook" "antes:$TOKEN"

# 4a. assinatura forjada (um segredo qualquer, não o do app): recusada, nada muda
SEGREDO_FORJADO="whsec_e2e$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
evento "evt_e2epag_${TOKEN}_forjado" 5000
assinar SEGREDO_FORJADO
mandar "assinatura forjada" 400
conferir "a assinatura forjada" "PENDING | -"

# 4b. assinado certo, mas a sessão não confere com a cobrança (R$ 40): só o alerta
evento "evt_e2epag_${TOKEN}_diverge" 4000
assinar E2E_STRIPE_WEBHOOK_SEGREDO
mandar "sessão que não confere" 200
conferir "a sessão que não confere" "PENDING | sessao_diverge_da_linha/loja"

# 4c. assinado certo e conferindo: a cobrança expira
evento "evt_e2epag_${TOKEN}_expira" 5000
assinar E2E_STRIPE_WEBHOOK_SEGREDO
mandar "expiração" 200
conferir "a expiração" "EXPIRED | sessao_diverge_da_linha/loja"

# 4d. a Stripe reentrega o mesmo evento: nada muda
assinar E2E_STRIPE_WEBHOOK_SEGREDO
mandar "reentrega da expiração" 200
conferir "a reentrega" "EXPIRED | sessao_diverge_da_linha/loja"

# 5. depois: a dona vê o pagamento não concluído
rodar_teste "depois do webhook" "depois:$TOKEN"

echo "e2e do pagamento ok: assinatura forjada recusada, sessão divergente só alerta, a expiração assinada fechou a cobrança e a dona vê 'Pagamento não concluído'"
