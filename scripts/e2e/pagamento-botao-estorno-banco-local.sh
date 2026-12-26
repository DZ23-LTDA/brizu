#!/usr/bin/env bash
# e2e do estorno pelo botão do painel (jornada J6-C do G0-E2E, A2 fatia 4) contra um
# banco LOCAL: o do PC ou o descartável do CI (job banco-descartavel). Nunca contra
# produção, e nunca contra a Stripe de verdade: o app de e2e roda com a válvula
# STRIPE_API_SIMULADA_URL (src/lib/config/ambiente.server.ts, seis condições) e o
# estorno vai só à Stripe SIMULADA local (scripts/e2e/stripe-simulada.mjs).
#
#   E2E_BASE_URL=http://127.0.0.1:3101 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_STRIPE_WEBHOOK_SEGREDO=<o PAYMENTS_SANDBOX_WEBHOOK_SECRET do app> \
#   E2E_STRIPE_SIMULADA_ESTADO=<o STRIPE_SIMULADA_ESTADO da simulada> \
#   E2E_STRIPE_SIMULADA_LOG=<o STRIPE_SIMULADA_LOG da simulada> \
#     bash scripts/e2e/pagamento-botao-estorno-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback, banco sem as marcas de local e um
#    segredo de webhook que não seja de teste do e2e (whsec_e2e…; é a 6ª condição
#    da válvula, que o app desta instância também exige);
# 2. aplica tests/e2e/fixtures/pagamento-botao-estorno.sql (IDs fixos e3900000-…):
#    a cobrança online já PAGA (R$ 50, cartão, PaymentIntent e charge gravados) de
#    um agendamento de amanhã, a dona e a recepção (que não é dona);
# 3. põe o PaymentIntent desta execução no estado da simulada (sem refunds);
# 4. 1º teste: a recepção pede o estorno pela API e recebe 403; nada muda no banco
#    e a simulada não recebe nenhum pedido;
# 5. 2º teste: a dona estorna pelo botão e vê "Estornado"; o mesmo pedido, de novo
#    com a mesma chave, devolve a resposta gravada; no banco, a cobrança REFUNDED e
#    UMA reserva SUCCEEDED com o refund da simulada; na simulada, EXATAMENTE um
#    POST /v1/refunds, com a chave de idempotência, 200;
# 6. remove tudo pelos IDs fixos (scripts/e2e/remover-pagamento-botao-estorno.sql),
#    no PC e no CI, mesmo se o teste falhar; só remove a loja com o token desta
#    execução; falha da remoção não é engolida.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY,
# E2E_STRIPE_WEBHOOK_SEGREDO, E2E_STRIPE_SIMULADA_ESTADO e E2E_STRIPE_SIMULADA_LOG,
# obrigatórias; SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT
# (padrão "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${E2E_STRIPE_WEBHOOK_SEGREDO:?E2E_STRIPE_WEBHOOK_SEGREDO é obrigatória (o segredo de teste do app de e2e)}"
: "${E2E_STRIPE_SIMULADA_ESTADO:?E2E_STRIPE_SIMULADA_ESTADO é obrigatória (o estado da Stripe simulada)}"
: "${E2E_STRIPE_SIMULADA_LOG:?E2E_STRIPE_SIMULADA_LOG é obrigatória (o registro da Stripe simulada)}"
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-pagamento-botao-estorno.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do botão de estorno em andamento ($TRAVA)" >&2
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

# temporário: a marca do spec
MARCA="$(mktemp)"

# a remoção roda desde o momento em que a fixture PODE ter entrado (TENTOU=1),
# mesmo que a resposta dela se perca depois do commit; só apaga o que é DESTA
# execução (o token vai no nome da loja)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-pagamento-botao-estorno.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do botão de estorno ficaram no banco; remova com scripts/e2e/remover-pagamento-botao-estorno.sql" >&2
      status=1
    fi
  fi
  for f in "$MARCA"; do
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
ESTADO_N="$(para_nativo "$E2E_STRIPE_SIMULADA_ESTADO")"
LOG_N="$(para_nativo "$E2E_STRIPE_SIMULADA_LOG")"

# antes de gravar o estado e zerar o registro: os dois têm de ser os arquivos da
# Stripe simulada (comuns, já existentes, diferentes, com o formato dela); um
# caminho errado ou herdado do ambiente nunca sobrescreve outro arquivo
node -e '
  const fs = require("fs");
  const path = require("path");
  const [estado, registro] = process.argv.slice(1);
  const falha = (m) => {
    console.error("recusado: " + m);
    process.exit(1);
  };
  for (const [nome, p] of [["estado", estado], ["registro", registro]]) {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      falha("o " + nome + " da Stripe simulada não existe (quem sobe a simulada o cria)");
    }
    if (!st.isFile()) falha("o " + nome + " da Stripe simulada não é um arquivo comum");
  }
  if (path.resolve(estado) === path.resolve(registro)) {
    falha("o estado e o registro da Stripe simulada são o mesmo arquivo");
  }
  let e;
  try {
    e = JSON.parse(fs.readFileSync(estado, "utf8"));
  } catch {
    falha("o estado da Stripe simulada não é JSON");
  }
  const chaves = ["payment_intents", "charges", "refunds", "forcar_post_refunds"];
  if (!e || typeof e !== "object" || Array.isArray(e) || Object.keys(e).some((k) => !chaves.includes(k))) {
    falha("o estado da Stripe simulada não tem o formato dela");
  }
  for (const l of fs.readFileSync(registro, "utf8").split("\n").filter(Boolean)) {
    let o = null;
    try {
      o = JSON.parse(l);
    } catch {
      o = null;
    }
    if (!o || typeof o.metodo !== "string" || typeof o.caminho !== "string") {
      falha("o registro da Stripe simulada tem linha que não é dela");
    }
  }
' "$ESTADO_N" "$LOG_N"

AMANHA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1)::text")
[[ "$AMANHA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data de amanhã inválida: $AMANHA" >&2; exit 1; }

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/pagamento-botao-estorno.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_ESTORNO_TOKEN="$TOKEN" E2E_ESTORNO_AMANHA="$AMANHA"
export E2E_ESTORNO_SENHA="$SENHA" E2E_ESTORNO_MARCA="$MARCA_N"

cd "$RAIZ"

# um teste do spec por vez (--grep), e a marca dele precisa sair igual
rodar_teste() {
  local qual="$1" marca_esperada="$2"
  : > "$MARCA"
  # só o relatório em lista: o HTML guardaria os passos com os valores digitados
  # shellcheck disable=SC2086
  $PW test tests/e2e/pagamento-botao-estorno.spec.ts --project=desktop-chromium --retries=0 \
    --reporter=list --grep "$qual"
  if [ "$(cat "$MARCA")" != "$marca_esperada" ]; then
    echo "o teste \"$qual\" do botão de estorno não chegou ao fim (pulado ou cortado): sem verde" >&2
    exit 1
  fi
}

PAG=e3900000-0000-4000-8000-0000000000c1
PI="pi_e2eestorno${TOKEN}"
CH="ch_e2eestorno_${TOKEN}"

# o estado da cobrança, das reservas de estorno e dos alertas desta loja:
# status:meio:PI:charge | reservas (status/refund) | alertas. O refund criado pela
# simulada tem id aleatório (re_simulado_…): aparece como re_simulado
estado() {
  psql_db <<SQL
SELECT concat_ws(' | ',
  (SELECT status || ':' || method || ':' || coalesce(provider_payment_id, '-') || ':'
          || coalesce(provider_charge_id, '-') || ':' || refunded_cents
     FROM public.customer_payments WHERE id = '$PAG'),
  coalesce((SELECT string_agg(status || '/' ||
                    CASE WHEN stripe_refund_id ~ '^re_simulado_[0-9a-f]{16}\$' THEN 're_simulado'
                         ELSE coalesce(stripe_refund_id, '-') END, ',')
              FROM public.customer_payment_refunds WHERE payment_id = '$PAG'), '-'),
  coalesce((SELECT string_agg(e.processing_error, ',' ORDER BY e.event_id)
              FROM public.payment_provider_events e
             WHERE e.provider = 'stripe_cliente_alerta'
               AND e.shop_id = 'e3900000-0000-4000-8000-0000000000a0'), '-'));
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

# os pedidos que a simulada recebeu: "método caminho status idempotência", na ordem
pedidos_da_simulada() {
  node -e '
    const linhas = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)
      .map((l) => JSON.parse(l));
    process.stdout.write(linhas.map((l) => [l.metodo, l.caminho, l.status, l.idempotencia].join(" ")).join(" ; "));
  ' "$LOG_N"
}

# 3. o PaymentIntent desta execução no estado da simulada (temporário e rename)
E2E_PI="$PI" E2E_CH="$CH" E2E_PAG="$PAG" node -e '
  const fs = require("fs");
  const e = process.env;
  const agora = Math.floor(Date.now() / 1000);
  const estado = {
    payment_intents: { [e.E2E_PI]: {
      id: e.E2E_PI, object: "payment_intent", amount: 5000, currency: "brl",
      status: "succeeded", created: agora, latest_charge: e.E2E_CH,
      payment_method_types: ["card"], metadata: { brizu_pagamento: e.E2E_PAG },
      transfer_data: { destination: "acct_e2eestorno_local" }, on_behalf_of: "acct_e2eestorno_local",
    } },
    charges: { [e.E2E_CH]: {
      id: e.E2E_CH, object: "charge", created: agora, payment_intent: e.E2E_PI,
      payment_method_details: { type: "card" },
    } },
    refunds: {},
  };
  const destino = process.argv[1];
  fs.writeFileSync(destino + ".tmp", JSON.stringify(estado));
  fs.renameSync(destino + ".tmp", destino);
' "$ESTADO_N"
# o registro da simulada começa vazio nesta execução (só os pedidos deste e2e)
: > "$E2E_STRIPE_SIMULADA_LOG"

conferir "a fixture" "PAID:CARD:$PI:$CH:0 | - | -"

# 4. a recepção (não é dona): 403, nada muda e nada chega à simulada
rodar_teste "a recepção" "recusado:$TOKEN"
conferir "o pedido da recepção" "PAID:CARD:$PI:$CH:0 | - | -"
if [ -n "$(pedidos_da_simulada)" ]; then
  echo "o pedido de quem não é dono chegou à Stripe simulada: $(pedidos_da_simulada)" >&2
  exit 1
fi

# 5. a dona estorna pelo botão (e reenvia o mesmo pedido)
rodar_teste "a dona estorna" "estornado:$TOKEN"
conferir "o estorno pelo botão" "REFUNDED:CARD:$PI:$CH:5000 | SUCCEEDED/re_simulado | -"
recebido="$(pedidos_da_simulada)"
esperado_simulada="POST /v1/refunds 200 true"
if [ "$recebido" != "$esperado_simulada" ]; then
  echo "a Stripe simulada não recebeu exatamente um estorno com a chave de idempotência:" >&2
  echo "  esperado: $esperado_simulada" >&2
  echo "  recebido: ${recebido:-(nenhum pedido)}" >&2
  exit 1
fi

echo "e2e do botão de estorno ok: quem não é dona é recusada sem chegar à Stripe, a dona estorna pelo botão e vê estornado, o mesmo pedido não estorna de novo, e a Stripe simulada recebeu um estorno só, com a chave de idempotência"
