#!/usr/bin/env bash
# e2e do pago e do estorno da cobrança online (jornada J6-B do G0-E2E, A2) contra um
# banco LOCAL: o do PC ou o descartável do CI (job banco-descartavel). Nunca contra
# produção, e nunca contra a Stripe de verdade: o app de e2e roda com a válvula
# STRIPE_API_SIMULADA_URL (src/lib/config/ambiente.server.ts, seis condições) e o
# webhook consulta só a Stripe SIMULADA local (scripts/e2e/stripe-simulada.mjs).
#
#   E2E_BASE_URL=http://127.0.0.1:3101 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_STRIPE_WEBHOOK_SEGREDO=<o PAYMENTS_SANDBOX_WEBHOOK_SECRET do app> \
#   E2E_STRIPE_SIMULADA_ESTADO=<o STRIPE_SIMULADA_ESTADO da simulada> \
#   E2E_STRIPE_SIMULADA_LOG=<o STRIPE_SIMULADA_LOG da simulada> \
#     bash scripts/e2e/pagamento-pago-estorno-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback, banco sem as marcas de local e um
#    segredo de webhook que não seja de teste do e2e (whsec_e2e…);
# 2. aplica tests/e2e/fixtures/pagamento-pago-estorno.sql (IDs fixos e3800000-…):
#    a cobrança online PENDING (R$ 50, cartão) de um agendamento de amanhã;
# 3. o 1º teste do spec: a dona vê "Aguardando pagamento online";
# 4. o estado da simulada ganha o PaymentIntent desta execução com o destino
#    ERRADO, e o checkout.session.completed assinado só grava o alerta
#    payment_intent_diverge_da_linha (cobrança PENDING); com o destino certo, o
#    mesmo pagamento vai a PAID (cartão, com o PaymentIntent e o charge gravados);
# 5. o 2º teste: a dona vê "Pago online";
# 6. a reserva do estorno entra no banco como o botão "Estornar" do painel a
#    criaria; o estado da simulada ganha o refund dela (metadata brizu_estorno) e
#    o charge.refunded assinado leva a cobrança a REFUNDED (a reserva SUCCEEDED);
# 7. o 3º teste: a dona vê "Estornado";
# 8. o registro da simulada tem EXATAMENTE as quatro consultas do contrato desta
#    execução, na ordem, todas 200 (nenhum pedido a mais, nenhum a menos);
# 9. remove tudo pelos IDs fixos (scripts/e2e/remover-pagamento-pago-estorno.sql),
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-pagamento-pago-estorno.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do pago e do estorno em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-pagamento-pago-estorno.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do pago e do estorno ficaram no banco; remova com scripts/e2e/remover-pagamento-pago-estorno.sql" >&2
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
  cat "$RAIZ/tests/e2e/fixtures/pagamento-pago-estorno.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_PAGO_TOKEN="$TOKEN" E2E_PAGO_AMANHA="$AMANHA"
export E2E_PAGO_SENHA="$SENHA" E2E_PAGO_MARCA="$MARCA_N"

cd "$RAIZ"

# um teste do spec por vez (--grep), e a marca dele precisa sair igual
rodar_teste() {
  local qual="$1" marca_esperada="$2"
  : > "$MARCA"
  # só o relatório em lista: o HTML guardaria os passos com os valores digitados
  # shellcheck disable=SC2086
  $PW test tests/e2e/pagamento-pago-estorno.spec.ts --project=desktop-chromium --retries=0 \
    --reporter=list --grep "$qual"
  if [ "$(cat "$MARCA")" != "$marca_esperada" ]; then
    echo "o teste \"$qual\" do pago e do estorno não chegou ao fim (pulado ou cortado): sem verde" >&2
    exit 1
  fi
}

PAG=e3800000-0000-4000-8000-0000000000c1
PI="pi_e2epago_${TOKEN}"
CH="ch_e2epago_${TOKEN}"
RE="re_e2epago_${TOKEN}"

# o estado da cobrança, da reserva do estorno e dos alertas DESTA execução:
# status:meio:PI:charge | reserva | alertas (motivo/loja). O token é 12 hex.
estado() {
  psql_db <<SQL
SELECT concat_ws(' | ',
  (SELECT status || ':' || method || ':' || coalesce(provider_payment_id, '-') || ':'
          || coalesce(provider_charge_id, '-')
     FROM public.customer_payments WHERE id = '$PAG'),
  coalesce((SELECT string_agg(status || '/' || coalesce(stripe_refund_id, '-'), ',')
              FROM public.customer_payment_refunds WHERE payment_id = '$PAG'), '-'),
  coalesce((SELECT string_agg(e.processing_error || '/' ||
                    CASE WHEN e.shop_id = 'e3800000-0000-4000-8000-0000000000a0' THEN 'loja' ELSE 'outra' END,
                    ',' ORDER BY e.event_id)
              FROM public.payment_provider_events e
             WHERE e.provider = 'stripe_cliente_alerta'
               AND (e.event_id LIKE 'evt\\_e2epago\\_${TOKEN}\\_%'
                    OR e.shop_id = 'e3800000-0000-4000-8000-0000000000a0')), '-'));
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

# o estado da Stripe simulada: grava num temporário e renomeia (um pedido nunca lê
# o arquivo pela metade). $1 = destino do PaymentIntent; $2 = com o refund (0/1);
# $3 = id da reserva do estorno (metadata brizu_estorno)
estado_da_simulada() {
  local destino="$1" com_refund="$2" reserva="${3:-}"
  E2E_DESTINO="$destino" E2E_COM_REFUND="$com_refund" E2E_RESERVA="$reserva" \
    E2E_PI="$PI" E2E_CH="$CH" E2E_RE="$RE" E2E_PAG="$PAG" node -e '
    const fs = require("fs");
    const e = process.env;
    const agora = Math.floor(Date.now() / 1000);
    const estado = {
      payment_intents: { [e.E2E_PI]: {
        id: e.E2E_PI, object: "payment_intent", amount: 5000, currency: "brl",
        status: "succeeded", created: agora, latest_charge: e.E2E_CH,
        payment_method_types: ["card"],
        metadata: { brizu_pagamento: e.E2E_PAG },
        transfer_data: { destination: e.E2E_DESTINO }, on_behalf_of: e.E2E_DESTINO,
      } },
      charges: { [e.E2E_CH]: {
        id: e.E2E_CH, object: "charge", created: agora, payment_intent: e.E2E_PI,
        payment_method_details: { type: "card" },
      } },
      refunds: e.E2E_COM_REFUND === "1" ? { [e.E2E_RE]: {
        id: e.E2E_RE, object: "refund", amount: 5000, currency: "brl", status: "succeeded",
        charge: e.E2E_CH, payment_intent: e.E2E_PI, created: agora, failure_reason: null,
        metadata: { brizu_estorno: e.E2E_RESERVA, brizu_pagamento: e.E2E_PAG },
      } } : {},
    };
    const destino = process.argv[1];
    fs.writeFileSync(destino + ".tmp", JSON.stringify(estado));
    fs.renameSync(destino + ".tmp", destino);
  ' "$ESTADO_N"
}

# monta o evento desta execução (sem segredo no corpo): checkout.session.completed
# pago ou charge.refunded
evento() {
  local id="$1" tipo="$2"
  E2E_TIPO="$tipo" E2E_PI="$PI" E2E_CH="$CH" E2E_PAG="$PAG" node -e '
    const [id, token] = process.argv.slice(1);
    const e = process.env;
    const agora = Math.floor(Date.now() / 1000);
    const objeto = e.E2E_TIPO === "checkout.session.completed"
      ? { id: "cs_test_e2epago_" + token, object: "checkout.session", mode: "payment",
          status: "complete", payment_status: "paid", amount_total: 5000, currency: "brl",
          client_reference_id: e.E2E_PAG, payment_intent: e.E2E_PI,
          metadata: { brizu_pagamento: e.E2E_PAG } }
      : { id: e.E2E_CH, object: "charge", payment_intent: e.E2E_PI, amount: 5000,
          amount_refunded: 5000, refunded: true, currency: "brl" };
    process.stdout.write(JSON.stringify({
      id, object: "event", type: e.E2E_TIPO, api_version: "2026-03-25.dahlia",
      created: agora, livemode: false, data: { object: objeto },
    }));
  ' "$id" "$TOKEN" > "$CORPO"
}

# assina o corpo como a Stripe (t=…,v1=HMAC-SHA256(segredo, "t.corpo")); o segredo
# entra pelo ambiente, nunca pela linha de comando
assinar() {
  E2E_SEGREDO_DO_PASSO="$E2E_STRIPE_WEBHOOK_SEGREDO" node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const [corpo, cabecalho] = process.argv.slice(1);
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac("sha256", process.env.E2E_SEGREDO_DO_PASSO)
      .update(t + "." + fs.readFileSync(corpo, "utf8")).digest("hex");
    fs.writeFileSync(cabecalho, "Stripe-Signature: t=" + t + ",v1=" + v1 + "\n");
  ' "$CORPO_N" "$CABECALHO_N"
}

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

# o registro da simulada começa vazio nesta execução (só os pedidos deste e2e)
: > "$E2E_STRIPE_SIMULADA_LOG"

# 3. antes: a dona vê a cobrança aguardando
conferir "a fixture" "PENDING:CARD:-:- | - | -"
rodar_teste "antes do webhook" "antes:$TOKEN"

# 4a. o PaymentIntent com o destino ERRADO: só o alerta, a cobrança segue PENDING
estado_da_simulada "acct_outra_conta" 0
evento "evt_e2epago_${TOKEN}_diverge" checkout.session.completed
assinar
mandar "pagamento com destino errado" 200
conferir "o destino errado" "PENDING:CARD:-:- | - | payment_intent_diverge_da_linha/loja"

# 4b. o destino certo: PAID com o PaymentIntent e o charge
estado_da_simulada "acct_e2epago_local" 0
evento "evt_e2epago_${TOKEN}_pago" checkout.session.completed
assinar
mandar "pagamento" 200
conferir "o pagamento" "PAID:CARD:$PI:$CH | - | payment_intent_diverge_da_linha/loja"

# 5. a dona vê pago online
rodar_teste "depois do pagamento" "pago:$TOKEN"

# 6. a reserva do estorno (o que o botão "Estornar" do painel grava antes de chamar a
#    Stripe) e o refund dela na simulada; o charge.refunded leva a REFUNDED
RESERVA=$(psql_db <<SQL
INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, idempotency_key)
VALUES ('$PAG', 'e3800000-0000-4000-8000-0000000000a0', 5000, 'e2e-pago-estorno-$TOKEN')
RETURNING id;
SQL
)
[[ "$RESERVA" =~ ^[0-9a-f-]{36}$ ]] || { echo "a reserva do estorno não entrou" >&2; exit 1; }
estado_da_simulada "acct_e2epago_local" 1 "$RESERVA"
evento "evt_e2epago_${TOKEN}_estorno" charge.refunded
assinar
mandar "estorno" 200
conferir "o estorno" "REFUNDED:CARD:$PI:$CH | SUCCEEDED/$RE | payment_intent_diverge_da_linha/loja"

# 7. a dona vê estornado
rodar_teste "depois do estorno" "estornado:$TOKEN"

# 8. a simulada recebeu EXATAMENTE as consultas do contrato desta execução, na ordem,
#    todas atendidas (200): o PaymentIntent no pagamento com destino errado e no
#    certo, a lista dos refunds do charge e o refund, e nada mais
recebido=$(node -e '
  const linhas = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l));
  process.stdout.write(linhas.map((l) => l.metodo + " " + l.caminho + " " + l.status).join(" ; "));
' "$LOG_N")
esperado_simulada="GET /v1/payment_intents/$PI 200 ; GET /v1/payment_intents/$PI 200 ; GET /v1/refunds 200 ; GET /v1/refunds/$RE 200"
if [ "$recebido" != "$esperado_simulada" ]; then
  echo "a Stripe simulada não recebeu exatamente as consultas do contrato:" >&2
  echo "  esperado: $esperado_simulada" >&2
  echo "  recebido: ${recebido:-(nenhum pedido)}" >&2
  exit 1
fi

echo "e2e do pago e do estorno ok: destino errado só alerta, o pagamento fechou em PAID e o estorno em REFUNDED, a dona viu cada estado, e a Stripe simulada só recebeu as consultas do contrato"
