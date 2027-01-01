#!/usr/bin/env bash
# e2e das falhas do estorno pelo botão do painel (jornada J6-D do G0-E2E, A2 fatia
# 4c) contra um banco LOCAL: o do PC ou o descartável do CI. Nunca contra produção,
# e nunca contra a Stripe de verdade: o app de e2e roda com a válvula
# STRIPE_API_SIMULADA_URL (seis condições) e a Stripe SIMULADA local força a
# resposta do estorno (forcar_post_refunds no estado dela).
#
#   E2E_BASE_URL=http://127.0.0.1:3101 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_STRIPE_WEBHOOK_SEGREDO=<o PAYMENTS_SANDBOX_WEBHOOK_SECRET do app> \
#   E2E_STRIPE_SIMULADA_ESTADO=<o STRIPE_SIMULADA_ESTADO da simulada> \
#   E2E_STRIPE_SIMULADA_LOG=<o STRIPE_SIMULADA_LOG da simulada> \
#     bash scripts/e2e/pagamento-falha-estorno-banco-local.sh
#
# 1. as guardas das jornadas (loopback, marcas de local, segredo de teste);
# 2. aplica tests/e2e/fixtures/pagamento-falha-estorno.sql (IDs fixos e3600000-…):
#    a cobrança online já PAGA de um agendamento de amanhã;
# 3. "recusar": a Stripe simulada recusa o estorno (400); o teste da dona confere o
#    aviso e a cobrança ainda paga; o executor confere no banco a cobrança PAID e a
#    reserva fechada em FAILED (sem reserva presa) e, na simulada, a recusa e a conferência
#    da lista que o produto faz antes de fechar a reserva;
# 4. "criar_e_falhar": a simulada cria o estorno e "perde" a resposta (500); o
#    teste confere, entre os cliques, a tela e o banco ainda pagos, e o segundo
#    clique, com a mesma chave, concluindo; o executor confere a cobrança REFUNDED,
#    UMA reserva SUCCEEDED com o estorno criado no 1º pedido e, na simulada, um
#    POST só (o segundo clique concilia pela lista);
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-pagamento-falha-estorno.sql),
#    no PC e no CI, mesmo se o teste falhar; só remove a loja com o token desta
#    execução; falha da remoção não é engolida.
#
# Variáveis: as mesmas da J6-C (scripts/e2e/pagamento-botao-estorno-banco-local.sh).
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-pagamento-falha-estorno.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e das falhas do estorno em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-pagamento-falha-estorno.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e das falhas do estorno ficaram no banco; remova com scripts/e2e/remover-pagamento-falha-estorno.sql" >&2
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
  cat "$RAIZ/tests/e2e/fixtures/pagamento-falha-estorno.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_FALHA_TOKEN="$TOKEN" E2E_FALHA_AMANHA="$AMANHA"
export E2E_FALHA_SENHA="$SENHA" E2E_FALHA_MARCA="$MARCA_N"

cd "$RAIZ"

# um teste do spec por vez (--grep), e a marca dele precisa sair igual
rodar_teste() {
  local qual="$1" marca_esperada="$2"
  : > "$MARCA"
  # só o relatório em lista: o HTML guardaria os passos com os valores digitados
  # shellcheck disable=SC2086
  $PW test tests/e2e/pagamento-falha-estorno.spec.ts --project=desktop-chromium --retries=0 \
    --reporter=list --grep "$qual"
  if [ "$(cat "$MARCA")" != "$marca_esperada" ]; then
    echo "o teste \"$qual\" das falhas do estorno não chegou ao fim (pulado ou cortado): sem verde" >&2
    exit 1
  fi
}

PAG=e3600000-0000-4000-8000-0000000000c1
PI="pi_e2efalha${TOKEN}"
CH="ch_e2efalha_${TOKEN}"

# o estado da cobrança e das reservas de estorno (na ordem em que nasceram):
# status:meio:PI:charge:devolvido | reservas (status/refund). O refund criado pela
# simulada tem id aleatório (re_simulado_…): aparece como re_simulado
estado() {
  psql_db <<SQL
SELECT concat_ws(' | ',
  (SELECT status || ':' || method || ':' || coalesce(provider_payment_id, '-') || ':'
          || coalesce(provider_charge_id, '-') || ':' || refunded_cents
     FROM public.customer_payments WHERE id = '$PAG'),
  coalesce((SELECT string_agg(status || '/' ||
                    CASE WHEN stripe_refund_id ~ '^re_simulado_[0-9a-f]{16}\$' THEN 're_simulado'
                         ELSE coalesce(stripe_refund_id, '-') END, ',' ORDER BY created_at, id)
              FROM public.customer_payment_refunds WHERE payment_id = '$PAG'), '-'));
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
conferir_simulada() {
  local passo="$1" esperado="$2" recebido
  recebido="$(pedidos_da_simulada)"
  if [ "$recebido" != "$esperado" ]; then
    echo "a Stripe simulada não recebeu exatamente o esperado depois de: $passo" >&2
    echo "  esperado: $esperado" >&2
    echo "  recebido: ${recebido:-(nenhum pedido)}" >&2
    exit 1
  fi
}

# o estado da simulada desta execução, com a resposta forçada do estorno
# (temporário e rename); zera o registro para conferir só o próximo teste
estado_da_simulada() {
  E2E_FORCAR="$1" E2E_PI="$PI" E2E_CH="$CH" E2E_PAG="$PAG" node -e '
    const fs = require("fs");
    const e = process.env;
    const agora = Math.floor(Date.now() / 1000);
    const estado = {
      payment_intents: { [e.E2E_PI]: {
        id: e.E2E_PI, object: "payment_intent", amount: 5000, currency: "brl",
        status: "succeeded", created: agora, latest_charge: e.E2E_CH,
        payment_method_types: ["card"], metadata: { brizu_pagamento: e.E2E_PAG },
        transfer_data: { destination: "acct_e2efalha_local" }, on_behalf_of: "acct_e2efalha_local",
      } },
      charges: { [e.E2E_CH]: {
        id: e.E2E_CH, object: "charge", created: agora, payment_intent: e.E2E_PI,
        payment_method_details: { type: "card" },
      } },
      refunds: {},
      forcar_post_refunds: e.E2E_FORCAR,
    };
    const destino = process.argv[1];
    fs.writeFileSync(destino + ".tmp", JSON.stringify(estado));
    fs.renameSync(destino + ".tmp", destino);
  ' "$ESTADO_N"
  : > "$E2E_STRIPE_SIMULADA_LOG"
}

conferir "a fixture" "PAID:CARD:$PI:$CH:0 | -"

# 3. a Stripe recusa o estorno
estado_da_simulada recusar
rodar_teste "a Stripe recusa" "recusa:$TOKEN"
# a recusa de negócio fecha a reserva (FAILED): nada fica preso para o próximo pedido
conferir "a recusa" "PAID:CARD:$PI:$CH:0 | FAILED/-"
# a recusa (400) e a lista que o produto confere antes de fechar a reserva
conferir_simulada "a recusa" "POST /v1/refunds 400 true ; GET /v1/refunds 200 false"

# 4. a resposta do estorno se perde, e o segundo clique conclui o mesmo estorno
estado_da_simulada criar_e_falhar
rodar_teste "a resposta da Stripe se perde" "incerto:$TOKEN"
# a reserva da recusa segue FAILED; a do estorno incerto, que ficou aberta entre os
# cliques, fecha SUCCEEDED com o estorno criado no 1º pedido
conferir "o estorno incerto" "REFUNDED:CARD:$PI:$CH:5000 | FAILED/-,SUCCEEDED/re_simulado"
# um POST só (o 500 da resposta perdida); o segundo clique concilia pela lista do
# PaymentIntent, sem um segundo pedido de estorno
conferir_simulada "o estorno incerto" "POST /v1/refunds 500 true ; GET /v1/refunds 200 false"

echo "e2e das falhas do estorno ok: a recusa da Stripe deixa a cobrança paga e a reserva fechada; a resposta perdida deixa a cobrança paga até o segundo clique, que conclui o mesmo estorno, sem um segundo"
