#!/usr/bin/env bash
# e2e do agendamento público (TEC-12) contra um banco LOCAL: o do PC ou o
# descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/agendamento-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback (http, hostname localhost,
#    127.0.0.1 ou ::1) e banco sem as marcas de local (private.ambiente_local e
#    app.ambiente=local);
# 2. no PC, recusa semente do CI já existente (a fixture apaga os agendamentos e
#    fichas da loja da semente) e a remove no fim, inclusive se o teste falhar.
#    No banco descartável do CI (E2E_BANCO_DESCARTAVEL=1) reaproveita a semente
#    do passo anterior;
# 3. aplica a semente (idempotente) e a fixture. A senha da dona A e do comum 1 é
#    sorteada NO BANCO pela fixture (nenhum comando a leva como texto) e lida da
#    saída dela para uma variável — nunca vai para o Git, argumento de processo
#    nem log. O token da execução vira o nome da loja A: o spec só segue se a
#    página pública do APP mostrar esse nome, prova de que o app lê ESTE banco;
# 4. roda contraste-campos.spec.ts (/login), agendar-ultima-escolha.spec.ts e agendar-dia-visivel.spec.ts (celular),
#    fontes-adiadas.spec.ts e fontes-reserva.spec.ts (o /agendar da loja A), css-no-html-com-banco.spec.ts
#    (o /agendar e a página da loja A sem folha de estilo por link), agendar-disputa.spec.ts
#    (celular e desktop, 4 reservas conferidas no banco) e agendamento.spec.ts
#    (cls-paginas.spec.ts, o CLS da loja A e do /agendar dela, roda no grupo 3);
# 5. confere no banco que o MESMO id da resposta 201 foi gravado na loja A, hoje
#    + 2 dias (data calculada uma vez, E2E_DIA) às 10:30 no fuso da loja, no
#    profissional da dona, para a ficha com
#    o nome gerado pelo teste, e que o cliente não ganhou vínculo de membro.
#
# 6. roda o axe (acessibilidade) na loja, no agendamento e no painel.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY (o login dos specs é pela API), obrigatórias;
# SUPABASE_SERVICE_ROLE_KEY (a do Supabase LOCAL, só pelo ambiente), obrigatória nos
# grupos 2 (mídia) e 3 (R094);
# SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT (comando do
# Playwright, padrão "npx playwright"); E2E_BANCO_DESCARTAVEL=1 só no banco
# descartável do CI (exige GITHUB_ACTIONS=true); E2E_PROVA_TRACE=1 só roda a
# prova de que a senha não vai para o trace; E2E_GRUPO (padrão "todos") escolhe a
# parte dos specs longos (1, 2 ou 3, ver no_grupo abaixo). Uma execução por vez:
# trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
# o login da equipe de teste é pela API do Auth (tests/e2e/support/sessao-pela-api.ts)
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login dos specs é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
DESCARTAVEL="${E2E_BANCO_DESCARTAVEL:-0}"
# O CI divide os specs longos em três jobs paralelos, cada um com o seu banco
# descartável (o passo inteiro passava de 35 min). O trecho comum roda nos dois:
# semente, fixtures, os specs da reserva com as conferências no banco e o link do
# horário (os grupos dependem deles). Depois, cada grupo roda a sua parte, na
# ordem de sempre; "todos" (o padrão, e o do PC) roda tudo, como antes. O grupo 3 é o da
# acessibilidade nova (dimensão 6: estados abertos e passeios por teclado).
GRUPO="${E2E_GRUPO:-todos}"
case "$GRUPO" in
  todos | 1 | 2 | 3) ;;
  *)
    echo "recusado: E2E_GRUPO deve ser todos, 1, 2 ou 3 (veio: $GRUPO)" >&2
    exit 1
    ;;
esac
# antes de semear: sem a chave, o R094 (último do grupo 3) só falharia no fim da rodada
# (a prova do trace termina antes dele)
if [ "${E2E_PROVA_TRACE:-0}" != 1 ] && { [ "$GRUPO" = 3 ] || [ "$GRUPO" = todos ]; }; then
  : "${SUPABASE_SERVICE_ROLE_KEY:?o e2e do R094 precisa da SUPABASE_SERVICE_ROLE_KEY do Supabase local (a imagem da prova entra pelo servidor)}"
fi
# uso: no_grupo N && $PW test ... (o falso não derruba o set -e; a falha do spec, sim)
no_grupo() { [ "$GRUPO" = todos ] || [ "$GRUPO" = "$1" ]; }
# o modo que reaproveita a semente (e não a remove) só vale no job do CI, onde o
# banco é recriado a cada execução; no PC a recusa de semente existente vale sempre
if [ "$DESCARTAVEL" = "1" ] && [ "${GITHUB_ACTIONS:-}" != "true" ]; then
  echo "recusado: E2E_BANCO_DESCARTAVEL=1 só no CI (GITHUB_ACTIONS=true)" >&2
  exit 1
fi
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
# (a chave é sempre a do test-db-local: nenhuma variável herdada a troca)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
# uma execução por vez neste computador: duas trocariam a senha, o token e os
# agendamentos uma da outra (mkdir é atômico; a trava sai no trap)
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-agendamento.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do agendamento em andamento ($TRAVA)" >&2
  echo "Se nenhuma estiver rodando (sobra de execução interrompida): rmdir \"$TRAVA\"" >&2
  exit 1
}
SAIDA="$(mktemp -d)"
# até a semente entrar, sair só solta a trava e a pasta (trocado por limpar abaixo)
trap 'rm -rf "$SAIDA"; rmdir "$TRAVA" 2> /dev/null || true' EXIT

# as sessões levam a marca da trava: o auxiliar as encerra antes de soltá-la
psql_db() { docker exec -i -e PGAPPNAME="$BRIZU_TRAVA_DO_BANCO-sql" "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

# loopback de verdade: o hostname da URL, não um prefixo do texto
# (http://127.0.0.1:1@host-real passaria num glob)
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

# O limite é de 10 reservas por IP e hora; repetir o roteiro estouraria. Só depois
# das marcas acima, e só os contadores do acesso local (sem proxy o IP é
# "unknown"): os de qualquer outro endereço ficam como estão.
psql_db <<'SQL'
DELETE FROM public.rate_limit_buckets
 WHERE key IN ('public_booking:unknown', 'public_booking:127.0.0.1', 'public_booking:::1',
               'public_booking_captcha:unknown', 'public_booking_captcha:127.0.0.1',
               'public_booking_captcha:::1');
SQL

# QUALQUER artefato da semente (loja ou usuário, até estado parcial) conta: a
# limpeza só apaga o que esta execução criou por inteiro
tinha=$(psql_db -c "SELECT (SELECT count(*) FROM public.shops WHERE slug LIKE 'ci-semente-%')
                         + (SELECT count(*) FROM auth.users WHERE email LIKE 'ci-semente-%')")
if [ "$tinha" != "0" ] && [ "$DESCARTAVEL" != "1" ]; then
  echo "recusado: a semente do CI (ou parte dela) já existe neste banco; a fixture apagaria dados dela." >&2
  echo "Remova com scripts/e2e/remover-semente-local.sql ou use um banco descartável." >&2
  exit 1
fi

# a semente criada por esta execução sai no fim, mesmo se o teste falhar; falha
# da limpeza não é engolida. Só depois de a semente ENTRAR inteira (CRIOU=1):
# semeadura recusada ou pela metade não apaga nada
CRIOU=0
limpar() {
  local status=$?
  rm -rf "$SAIDA"
  if [ "$DESCARTAVEL" != "1" ] && [ "$CRIOU" = "1" ]; then
    if ! psql_db < "$RAIZ/scripts/e2e/remover-semente-local.sql"; then
      echo "ERRO: a semente do CI ficou no banco local; remova com scripts/e2e/remover-semente-local.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT

psql_db < "$RAIZ/scripts/ci/semear-banco-descartavel.sql"
CRIOU=1

TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
# data-alvo calculada UMA vez (hoje + 2 no fuso da loja): fixture, spec e
# conferência usam a mesma, mesmo que a execução cruze a meia-noite
DIA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2)::text")
[[ "$DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $DIA" >&2; exit 1; }
# a fixture sorteia a senha no banco e a devolve como única saída
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set e2e_dia '%s'\n" "$DIA"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/agendamento-cliente-e-dona.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

# o contrato do TEC-12 é fixo aqui (o spec aceita outros valores para rodar à mão)
export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_BOOK_SLUG=ci-semente-loja-a E2E_BOOK_TOKEN="$TOKEN"
export E2E_CLIENTE_EMAIL=ci-semente-comum-1@teste.invalid E2E_CLIENTE_SENHA="$SENHA"
export E2E_DONA_EMAIL=ci-semente-dona-a@teste.invalid E2E_DONA_SENHA="$SENHA"
export E2E_HORA_OCUPADA=10:00 E2E_HORA_LIVRE=10:30 E2E_DIA="$DIA"
# no Git Bash do Windows o Node não enxerga /tmp: caminho no formato C:/...
if command -v cygpath > /dev/null 2>&1; then
  export E2E_RESULTADO="$(cygpath -m "$SAIDA")/resultado.json"
else
  export E2E_RESULTADO="$SAIDA/resultado.json"
fi

cd "$RAIZ"
# PROVA de que a senha não vai para o trace (E2E_PROVA_TRACE=1, à mão): um spec
# loga e falha de propósito; o trace guardado é conferido; depois, os specs da
# suíte manual (login pela API) e o teste do próprio formulário de login também
# têm os artefatos conferidos, e a execução termina
# aqui (a limpeza do trap roda). A saída é só o resultado da conferência.
if [ "${E2E_PROVA_TRACE:-}" = "1" ]; then
  PROVA="$SAIDA/prova-trace"
  if command -v cygpath > /dev/null 2>&1; then PROVA="$(cygpath -m "$PROVA")"; fi
  export E2E_PROVA_MARCA="$PROVA-marca"
  # shellcheck disable=SC2086
  $PW test tests/e2e/login-sem-senha-no-trace.spec.ts --project=desktop-chromium --retries=0 \
    --trace=retain-on-failure --output="$PROVA" > /dev/null 2>&1 \
    && { echo "a prova devia falhar de propósito e passou" >&2; exit 1; }
  # a falha tem de ser a de propósito, depois dos dois logins (não um login quebrado)
  test -s "$E2E_PROVA_MARCA" || { echo "a prova falhou antes de logar: o trace não prova nada" >&2; exit 1; }
  node scripts/e2e/conferir-trace-sem-senha.mjs E2E_DONA_SENHA "$PROVA"
  # os specs da suíte manual, com as contas da semente e os dados que eles esperam
  # (tests/e2e/fixtures/manuais-semente-local.sql, só neste modo: o de hoje às
  # 12:00 de "Cliente Agenda E2E" para a agenda; o de amanhã às 10:00 de
  # "Cliente E2E", o comum 2, para o cancelamento; e o das 14:00 de "Cliente
  # Tempo Real", o comum 1, para o realtime). Os que entram
  # pela API rodam com trace em TODO teste (--trace=on); o cadastro do onboarding
  # fica de fora (cria conta e loja que não são da semente)
  {
    cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
    cat "$RAIZ/tests/e2e/fixtures/manuais-semente-local.sql"
  } | psql_db > /dev/null
  export E2E_EMAIL="$E2E_DONA_EMAIL" E2E_PASSWORD="$SENHA"
  export E2E_CLIENT_EMAIL=ci-semente-comum-2@teste.invalid E2E_CLIENT_PASSWORD="$SENHA"
  export E2E_RT_EMAIL="$E2E_CLIENTE_EMAIL" E2E_CLIENT_NAME="Cliente Agenda E2E"
  MANUAIS="$PROVA-manuais"
  # shellcheck disable=SC2086
  PLAYWRIGHT_HTML_REPORT="$MANUAIS-relatorio" PLAYWRIGHT_HTML_OPEN=never \
    PLAYWRIGHT_JSON_OUTPUT_NAME="$MANUAIS-relatorio/resultado.json" \
    $PW test tests/e2e/agenda.spec.ts tests/e2e/realtime.spec.ts tests/e2e/authed-modules.spec.ts \
    tests/e2e/cancelamento-remarcacao.spec.ts tests/e2e/onboarding-dono.spec.ts \
    --project=desktop-chromium --retries=0 --trace=on \
    --reporter=html,json --output="$MANUAIS" > /dev/null 2>&1 || true
  # cada um dos cinco specs tem de ter ao menos um teste terminado (passando ou
  # falhando); os que estouraram o tempo ou foram pulados ficam listados: a senha
  # só é usada no login, e teste pulado nem faz login (decisão do orquestrador,
  # 14/12)
  node -e '
    const r = require(require("node:path").resolve(process.argv[1]));
    const testes = [];
    const andar = (s, arq) => {
      (s.specs || []).forEach((t) => testes.push({ arq: (s.file || arq).replace(/^.*\//, ""), t }));
      (s.suites || []).forEach((f) => andar(f, s.file || arq));
    };
    (r.suites || []).forEach((s) => andar(s, s.file));
    const fim = (t) => t.tests.map((x) => (x.results.at(-1) || {}).status || "sem resultado");
    const terminou = (t) => fim(t).every((st) => st === "passed" || st === "failed");
    const esperados = ["agenda", "realtime", "authed-modules", "cancelamento-remarcacao", "onboarding-dono"];
    const semTerminar = esperados.filter((e) => !testes.some(({ arq, t }) => arq === `${e}.spec.ts` && terminou(t)));
    testes.filter(({ t }) => fim(t).some((st) => st !== "passed")).forEach(({ arq, t }) => {
      const erro = t.tests.map((x) => ((x.results.at(-1) || {}).error || {}).message || "").join(" ");
      console.log(`  ${terminou(t) ? "falhou" : "não terminou"}: ${arq} › ${t.title}: ${fim(t).join(",")}`);
      if (erro) console.log(`    ${erro.replace(/\x1b\[[0-9;]*m/g, "").split("\n").slice(0, 4).join(" | ")}`);
    });
    if (semTerminar.length) {
      console.error(`a prova não tem teste terminado de: ${semTerminar.join(", ")}`);
      process.exit(1);
    }
    const st = r.stats || {};
    console.log(`testes manuais: ${testes.length} (ok ${st.expected}, falha ${st.unexpected}, instável ${st.flaky}, pulados ${st.skipped})`);
  ' "$MANUAIS-relatorio/resultado.json"
  # cada um dos cinco tem de ter deixado trace (um trace de outro spec não vale por ele)
  for spec in agenda realtime authed-modules cancelamento-remarcacao onboarding-dono; do
    compgen -G "$MANUAIS/$spec-*/trace.zip" > /dev/null \
      || { echo "a prova não tem trace de $spec.spec.ts: o spec não rodou" >&2; exit 1; }
  done
  node scripts/e2e/conferir-trace-sem-senha.mjs E2E_PASSWORD "$MANUAIS" "$MANUAIS-relatorio"
  node scripts/e2e/conferir-trace-sem-senha.mjs E2E_CLIENT_PASSWORD "$MANUAIS" "$MANUAIS-relatorio"
  # o teste do PRÓPRIO formulário de login digita a senha (sem trace, de propósito):
  # com uma senha errada sorteada ele falha DEPOIS de digitá-la, e nada pode trazê-la
  SENHA_ERRADA="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
  export SENHA_ERRADA
  FORMULARIO="$PROVA-formulario"
  # shellcheck disable=SC2086
  E2E_PASSWORD="$SENHA_ERRADA" PLAYWRIGHT_HTML_REPORT="$FORMULARIO-relatorio" PLAYWRIGHT_HTML_OPEN=never \
    PLAYWRIGHT_JSON_OUTPUT_NAME="$FORMULARIO-relatorio/resultado.json" \
    $PW test tests/e2e/auth.spec.ts --grep "credencial válida" --project=desktop-chromium \
    --retries=0 --reporter=html,json --output="$FORMULARIO" > /dev/null 2>&1 \
    && { echo "o login com a senha errada devia falhar e passou" >&2; exit 1; }
  # a falha tem de ser a esperada (a conferência de URL depois de digitar a senha),
  # não um erro de carga ou de ambiente que nem chegou ao formulário
  node -e '
    const r = require(process.argv[1]);
    const testes = [];
    const andar = (s) => { (s.specs || []).forEach((t) => testes.push(t)); (s.suites || []).forEach(andar); };
    (r.suites || []).forEach(andar);
    const t = testes.find((x) => /credencial válida/.test(x.title));
    const erro = t && t.tests[0] && t.tests[0].results[0] && t.tests[0].results[0].error;
    if (!t || !erro || !/toHaveURL/.test(String(erro.message))) {
      console.error("o teste do formulário não falhou na conferência de URL: a prova não vale");
      process.exit(1);
    }
  ' "$FORMULARIO-relatorio/resultado.json"
  node scripts/e2e/conferir-trace-sem-senha.mjs --sem-trace SENHA_ERRADA "$FORMULARIO" "$FORMULARIO-relatorio"
  exit 0
fi
# shellcheck disable=SC2086
# contorno dos campos de /login (WCAG 1.4.11): precisa do app com o banco configurado
$PW test tests/e2e/contraste-campos.spec.ts --project=desktop-chromium --retries=0
$PW test tests/e2e/agendar-ultima-escolha.spec.ts --project=mobile-chromium --retries=0
# a 390 px, o dia escolhido no fim da faixa de dias fica dentro da área visível da faixa (PH-06); não reserva
$PW test tests/e2e/agendar-dia-visivel.spec.ts --project=mobile-chromium --retries=0
# /agendar com as fontes da marca depois da hidratação (src/lib/fontes-adiadas.ts):
# o adiamento em si (com a troca em partes e o registro das tarefas longas) e,
# com a loja semeada, a troca sem pulo de layout no /agendar e na vitrine da loja
: "${E2E_BOOK_SLUG:?a loja semeada é obrigatória para os specs das fontes}"
E2E_LOJA_FONTES="$E2E_BOOK_SLUG" $PW test tests/e2e/fontes-adiadas.spec.ts --project=desktop-chromium --retries=0
E2E_ROTAS_FONTES="/agendar/$E2E_BOOK_SLUG,/$E2E_BOOK_SLUG" E2E_VITRINE_FONTES="/$E2E_BOOK_SLUG" $PW test tests/e2e/fontes-reserva.spec.ts --project=desktop-chromium --retries=0
# o CSS vem no HTML e não volta por link no /agendar da loja nem na página da loja
# (celular, depois dos pedaços sob demanda): zero <link> de estilo, zero pedido de .css
$PW test tests/e2e/css-no-html-com-banco.spec.ts --project=mobile-chromium --retries=0
# CSP com nonce na página da loja e no /agendar: nenhum script do app bloqueado, e o embutido por um ataque não roda
$PW test tests/e2e/csp-nonce.spec.ts --project=mobile-chromium --retries=0
# TEC-23: dois visitantes disputam a mesma vaga, no celular e no computador
if command -v cygpath > /dev/null 2>&1; then
  export E2E_RESULTADO_DISPUTA="$(cygpath -m "$SAIDA")/disputa.txt"
else
  export E2E_RESULTADO_DISPUTA="$SAIDA/disputa.txt"
fi
$PW test tests/e2e/agendar-disputa.spec.ts --project=mobile-chromium --retries=0
$PW test tests/e2e/agendar-disputa.spec.ts --project=desktop-chromium --retries=0
# no banco: cada reserva da disputa existe, é da pessoa certa e é a única do horário
disputas=0
while IFS='|' read -r id nome inicio; do
  [[ "$id" =~ ^[0-9a-f-]{36}$ && "$nome" =~ ^Disputa\ [AB]\ (cel|pc)\ [0-9a-z]+$ ]] \
    || { echo "linha inválida no resultado da disputa" >&2; exit 1; }
  certo=$(psql_db -v id="$id" -v nome="$nome" -v inicio="$inicio" <<'SQL'
SELECT (count(*) FILTER (WHERE a.id = :'id'::uuid AND c.name = :'nome') = 1 AND count(*) = 1)::text
  FROM public.appointments a
  JOIN public.shops s ON s.id = a.shop_id
  JOIN public.clients c ON c.id = a.client_id
 WHERE s.slug = 'ci-semente-loja-a'
   AND a.starts_at = :'inicio'::timestamptz
   AND a.status <> 'canceled';
SQL
)
  [ "$certo" = "true" ] || { echo "a reserva $id da disputa não está sozinha no horário" >&2; exit 1; }
  disputas=$((disputas + 1))
done < "$E2E_RESULTADO_DISPUTA"
total=$(psql_db -c "SELECT count(*) FROM public.appointments a JOIN public.clients c ON c.id = a.client_id JOIN public.shops s ON s.id = a.shop_id WHERE s.slug = 'ci-semente-loja-a' AND c.name LIKE 'Disputa %'")
[ "$disputas" = "4" ] && [ "$total" = "4" ] \
  || { echo "esperadas 4 reservas da disputa (2 por tela), há $total no banco e $disputas no resultado" >&2; exit 1; }

$PW test tests/e2e/agendamento.spec.ts --project=desktop-chromium --retries=0

test -s "$E2E_RESULTADO" || { echo "o spec não gravou o resultado da reserva" >&2; exit 1; }
ler() { node -e 'const r=require(process.argv[1]); process.stdout.write(String(r[process.argv[2]] ?? ""))' "$E2E_RESULTADO" "$1"; }
ID=$(ler appointment_id)
NOME=$(ler cliente)
[[ "$ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
  || { echo "id da reserva inválido no resultado" >&2; exit 1; }
[[ "$NOME" =~ ^Cliente\ E2E\ [0-9a-z]+$ ]] || { echo "nome do cliente inválido no resultado" >&2; exit 1; }

conferido=$(psql_db -v id="$ID" -v nome="$NOME" -v dia="$DIA" <<'SQL'
SELECT count(*) FROM public.appointments a
  JOIN public.shops s ON s.id = a.shop_id
  JOIN public.professionals p ON p.id = a.professional_id
  JOIN public.clients c ON c.id = a.client_id
 WHERE a.id = :'id'::uuid
   AND s.slug = 'ci-semente-loja-a'
   AND a.starts_at = (:'dia'::date + time '10:30') AT TIME ZONE 'America/Sao_Paulo'
   AND p.user_id = 'c1000000-0000-4000-8000-0000000000a1'
   AND c.name = :'nome'
   AND a.status <> 'canceled';
SQL
)
[ "$conferido" = "1" ] || { echo "a reserva $ID não está no banco como esperado" >&2; exit 1; }

# exatamente UMA reserva ativa no horário (além do id, nenhuma duplicata)
nesse_horario=$(psql_db -v dia="$DIA" <<'SQL'
SELECT count(*) FROM public.appointments a
  JOIN public.shops s ON s.id = a.shop_id
 WHERE s.slug = 'ci-semente-loja-a'
   AND a.starts_at = (:'dia'::date + time '10:30') AT TIME ZONE 'America/Sao_Paulo'
   AND a.status <> 'canceled';
SQL
)
[ "$nesse_horario" = "1" ] || { echo "esperada 1 reserva às 10:30, há $nesse_horario" >&2; exit 1; }

membro=$(psql_db <<'SQL'
SELECT count(*) FROM public.shop_members
 WHERE user_id = 'c1000000-0000-4000-8000-0000000000c1';
SQL
)
[ "$membro" = "0" ] || { echo "o cliente ganhou vínculo de membro com a loja" >&2; exit 1; }

echo "e2e do agendamento ok: reserva $ID gravada na loja A às 10:30; cliente sem vínculo de membro"

# acessibilidade (axe, WCAG 2.2 AA) das telas que precisam de banco, com a mesma
# semente: loja, agendamento, busca e painel da dona (tests/e2e/axe-logado.spec.ts)
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/axe-logado.spec.ts --project=desktop-chromium --retries=0
# link do horário (F27-2): para a reserva ocupada da semente (nunca a do cliente
# comum, que o /app usa). O token nasce aqui; o banco só recebe o hash
E2E_LINK_TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))')"
export E2E_LINK_TOKEN
criado=$(psql_db -v id="$ID" -v hash="$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.env.E2E_LINK_TOKEN).digest("hex"))')" <<'SQL'
SELECT public.brizu_criar_link_do_horario(alvo.id, :'hash')::text
  FROM (
    SELECT a.id
      FROM public.appointments a
      JOIN public.shops s ON s.id = a.shop_id
     WHERE s.slug = 'ci-semente-loja-a' AND a.id <> :'id'::uuid
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now() + interval '1 day'
     ORDER BY a.starts_at
     LIMIT 1
  ) alvo;
SQL
)
[ "$criado" = "true" ] || { echo "não consegui criar o link do horário da semente" >&2; exit 1; }
# painel do profissional (início, agenda, comissões e perfil) com agendamentos e comissões da
# dona, que também atende na loja A; os dados saem com a semente
psql_db < "$RAIZ/tests/e2e/fixtures/painel-do-profissional.sql" > /dev/null
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/medidas-profissional.spec.ts --project=desktop-chromium --retries=0
# telas de operação do painel da dona (mesma semente e fixture)
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/medidas-admin-operacao.spec.ts --project=desktop-chromium --retries=0
# telas de cadastro do painel da dona, com linhas de nome comprido (saem com a semente)
psql_db < "$RAIZ/tests/e2e/fixtures/painel-cadastros.sql" > /dev/null
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/medidas-admin-cadastros.spec.ts --project=desktop-chromium --retries=0
# telas de financeiro e relatórios do painel da dona (mesmas fixtures)
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/medidas-admin-financeiro.spec.ts --project=desktop-chromium --retries=0
# várias unidades (1.231): a aba em Relatórios e o cadastro de outra
# shellcheck disable=SC2086
no_grupo 1 && $PW test tests/e2e/minhas-unidades.spec.ts --project=desktop-chromium --retries=0
# telas de comunicação e da loja no painel da dona (mesmas fixtures)
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/medidas-admin-comunicacao.spec.ts --project=desktop-chromium --retries=0
# o cliente comum 1 ganha pontos e recompensa, para a passada de responsividade da
# área do cliente ver a aba Fidelidade com dados (sai com a semente, em cascata)
psql_db < "$RAIZ/tests/e2e/fixtures/cliente-fidelidade.sql" > /dev/null
# cliente final: loja, agendamento até a confirmação, link do horário e /app; o último
# teste cancela a reserva do cliente comum (já conferida no banco acima)
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/axe-cliente.spec.ts --project=desktop-chromium --retries=0
# fatia 4 (J3): o cliente final só com o teclado (perfil e tela de exclusão da conta, sem excluir)
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/teclado-cliente.spec.ts --project=desktop-chromium --retries=0
# "Avisos e ofertas" (F27-8): o cliente comum liga e desliga o consentimento de
# marketing no /app/perfil, no celular. A fixture confirma o telefone da ficha dele
psql_db < "$RAIZ/tests/e2e/fixtures/avisos-e-ofertas.sql" > /dev/null
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/avisos-e-ofertas.spec.ts --project=desktop-chromium --retries=0
# PWA com experiência de app: manifestos, cor da barra nos dois temas e o modo sem
# rede (página do service worker no /agendar, painel e /app; aviso dentro do app).
# Não grava no banco: roda contra o build de produção, que traz o sw.js
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/pwa-offline.spec.ts --project=desktop-chromium --retries=0

# aviso de erro no painel abaixo do cabeçalho (altura real), 390 e 1280 px, claro e escuro: a
# dona da semente entra pela API e o clique em "Salvar tudo" de Configurações tem o PATCH em
# shops simulado com 500 (page.route); o resto é o caminho real. Não grava: o PATCH não chega ao banco.
E2E_LOJA_ID="$(psql_db -c "SELECT id FROM public.shops WHERE slug = 'ci-semente-loja-a'")"
[ -n "$E2E_LOJA_ID" ] || { echo "::error::loja ci-semente-loja-a não achada para o e2e do aviso" >&2; exit 1; }
export E2E_LOJA_ID
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/altura-cabecalho-toast.spec.ts --project=desktop-chromium --retries=0

# D7, encontrabilidade: o <head> servido das 5 páginas públicas (home, planos,
# funcionalidades, a loja semeada e o /agendar dela) com as regras do teste unit
# (tests/support/regras-seo.ts), mais o robots.txt e o sitemap.xml servidos e cada
# imagem pedida ao servidor. Só lê (nada no banco). Custo em segundos: NOT_VERIFIED
# (regra de 17/12: e2e não roda no PC); o número sai do relatório da primeira qa/.
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/seo-head.spec.ts --project=desktop-chromium --retries=0

# R58 F0.2: a busca que pergunta a cidade (/sou-cliente): escolher e ver a lista, voltar e ver
# "Continuar em X" sem salto de layout, a lista de sugestões em janela baixa e a localização
# recusada. O spec abre as próprias larguras (celular e computador). Só lê: usa a cidade da
# semente. Custo em segundos: NOT_VERIFIED (e2e não roda no PC); sai do relatório da primeira qa/.
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/busca-por-cidade.spec.ts --project=desktop-chromium --retries=0

# R58 F0.3: "Mostrar mais resultados", três lotes numa cidade só deste teste, e a volta de um
# estabelecimento para a lista. Só lê; a cidade entra antes e sai depois, para não aparecer nos
# outros specs. Custo em segundos: NOT_VERIFIED (e2e não roda no PC); sai da primeira qa/.
if no_grupo 2; then psql_db < "$RAIZ/tests/e2e/fixtures/busca-com-muitas-lojas.sql" > /dev/null; fi
# shellcheck disable=SC2086
no_grupo 2 && $PW test tests/e2e/mostrar-mais-resultados.spec.ts --project=desktop-chromium --retries=0
if no_grupo 2; then
  psql_db -c "DELETE FROM public.pre_registered_businesses WHERE slug LIKE 'ci-semente-lote-%'" > /dev/null
  psql_db -c "DELETE FROM public.marketplace_imports WHERE filename = 'ci-semente-lotes.csv'" > /dev/null
fi

# GRUPO 3, acessibilidade (dimensão 6, fatia 2): os estados abertos que o axe de página não vê
# (cadastro, exclusão e menu do celular), abertos pelo teclado, percorridos com Tab, com foco
# visível medido (3:1 e 2 px) e varridos pelo axe, nos dois temas. A dona de teste e a semente.
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/axe-estados.spec.ts --project=desktop-chromium --retries=0
# fatia 3a: as páginas públicas que leem dado (busca por lugar, check-in, pagamento, artigo), sem login
# o post publicado do blog (tests/e2e/fixtures/blog-publicado.sql): a lista e o artigo com conteúdo
if no_grupo 3; then psql_db < "$RAIZ/tests/e2e/fixtures/blog-publicado.sql" > /dev/null; fi
# check-in com token VÁLIDO, sem deixar o token em log nem em arquivo: o atendimento da semente (em
# aberto) ganha a chegada registrada, o que o põe no estado "Já registrado" em qualquer horário (a
# janela de 30 min só vale para chegada nova); o token sai do banco para a variável do processo, é
# mascarado no log do Actions e nunca é impresso. O registro de rotas o troca por "x".
if no_grupo 3; then
  ID_CHECKIN="$(psql_db -c "SELECT a.id FROM public.appointments a JOIN public.shops s ON s.id = a.shop_id WHERE s.slug = 'ci-semente-loja-a' AND a.check_in_token IS NOT NULL AND a.status IN ('pending', 'confirmed') ORDER BY a.created_at LIMIT 1")"
  [[ "$ID_CHECKIN" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "::error::nenhum atendimento em aberto com token de check-in na semente" >&2; exit 1; }
  psql_db -c "UPDATE public.appointments SET checked_in_at = COALESCE(checked_in_at, now()) WHERE id = '$ID_CHECKIN'" > /dev/null
  E2E_CHECKIN_TOKEN="$(psql_db -c "SELECT check_in_token FROM public.appointments WHERE id = '$ID_CHECKIN'")"
  [ -n "$E2E_CHECKIN_TOKEN" ] || { echo "::error::o atendimento da semente ficou sem token de check-in" >&2; exit 1; }
  echo "::add-mask::$E2E_CHECKIN_TOKEN"
  export E2E_CHECKIN_TOKEN
fi
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/axe-publico-com-dado.spec.ts --project=desktop-chromium --retries=0
# convite de reivindicação VÁLIDO: o token e o hash saem do MESMO módulo do servidor
# (src/lib/seguranca/hash-de-token.ts, por scripts/e2e/emitir-convite.mjs), lidos por substituição
# de processo (não vão ao log); o token é mascarado. Uma loja de teste ainda não reivindicada ganha o
# convite, válido por 1 hora; o hash entra no banco descartável e mais nada.
if no_grupo 3; then
  read -r E2E_CONVITE_TOKEN HASH_CONVITE < <(node --experimental-strip-types --no-warnings "$RAIZ/scripts/e2e/emitir-convite.mjs")
  [[ "$HASH_CONVITE" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::o roteiro do convite não devolveu um hash" >&2; exit 1; }
  echo "::add-mask::$E2E_CONVITE_TOKEN"
  psql_db -v "hash=$HASH_CONVITE" <<'SQL' > /dev/null
DELETE FROM public.shop_claim_invites WHERE shop_id IN (SELECT id FROM public.shops WHERE slug = 'ci-semente-loja-convite');
DELETE FROM public.shops WHERE slug = 'ci-semente-loja-convite';
WITH loja AS (
  INSERT INTO public.shops
    (ramos, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled, claim_status)
  SELECT ARRAY['barbearia'], owner_id, 'CI Semente Convite', 'ci-semente-loja-convite', 'barbearia', 'Rua da Semente, 200',
         'Brasília', 'DF', '61900000001', 'active', false, false, 'invited'
  FROM public.shops WHERE slug = 'ci-semente-loja-b'
  RETURNING id
)
INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at)
SELECT id, :'hash', 'active', now() + interval '1 hour' FROM loja;
SQL
  export E2E_CONVITE_TOKEN
fi
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/axe-publico-com-token.spec.ts --project=desktop-chromium --retries=0
# domínio próprio (1.232): o da loja A, já conferido, só no banco descartável. O recurso é dos planos
# pagos e a semente está no teste grátis: a loja fica no Pro só durante o spec
if no_grupo 3; then
  psql_db <<'SQL' > /dev/null
DELETE FROM public.brizu_dominios WHERE dominio = 'loja-a.e2e-prova.com';
INSERT INTO public.brizu_dominios (shop_id, dominio, verificado_em, conferido_em)
SELECT id, 'loja-a.e2e-prova.com', now(), now() FROM public.shops WHERE slug = 'ci-semente-loja-a';
UPDATE public.shops SET plan = 'pro' WHERE slug = 'ci-semente-loja-a';
SQL
fi
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/dominio-proprio.spec.ts --project=desktop-chromium --retries=0
if no_grupo 3; then
  psql_db -c "UPDATE public.shops SET plan = 'free' WHERE slug = 'ci-semente-loja-a'" > /dev/null
fi
# fatia 5d: a tela de escolha de contexto só abre para quem tem 2 ou mais contextos. A conta nova
# ci-semente-multi (profissional da loja B e cliente da loja A), com a senha da semente por stdin
if no_grupo 3; then
  {
    printf "\\set e2e_senha '%s'\n" "$SENHA"
    cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
    cat "$RAIZ/tests/e2e/fixtures/usuario-com-dois-contextos.sql"
  } | psql_db > /dev/null
fi
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/axe-escolher-contexto.spec.ts --project=desktop-chromium --retries=0
# fatia 3b: as telas logadas que faltavam, com a dona da semente. O cartaz do QR precisa de um
# agendamento da semente que já tenha o token de check-in (lido do banco descartável)
if no_grupo 3; then
  E2E_AGENDAMENTO_ID="$(psql_db -c "SELECT a.id FROM public.appointments a JOIN public.shops s ON s.id = a.shop_id WHERE s.slug = 'ci-semente-loja-a' AND a.check_in_token IS NOT NULL ORDER BY a.created_at LIMIT 1")"
  # um uuid de verdade: saída de psql fora do formato viraria uma URL inválida
  [[ "$E2E_AGENDAMENTO_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "::error::nenhum agendamento com token de check-in na loja da semente para o e2e do QR" >&2; exit 1; }
  export E2E_AGENDAMENTO_ID
fi
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/axe-logado-restante.spec.ts --project=desktop-chromium --retries=0
# fatia 4 (J1 e J2): o teclado nas páginas inteiras (nome, foco visível medido, sem armadilha), do
# visitante e da dona, e o login só com o teclado
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/teclado-paginas.spec.ts --project=desktop-chromium --retries=0
# 1.217: as telas públicas do cliente com teclado e zoom de 400%, e o prazo do sinal vencendo
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/publico-teclado-e-zoom.spec.ts --project=desktop-chromium --retries=0
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/teclado-login.spec.ts --project=desktop-chromium --retries=0
# CLS da loja semeada e do /agendar dela, a 390 e a 1280 px, com a lista de quem
# se deslocou (a home e os planos rodam no contraste-e2e, sem banco)
# o título de cada página traz o nome da loja da execução (o token), prova de que é ela
export E2E_ROTAS_CLS="/$E2E_BOOK_SLUG,/agendar/$E2E_BOOK_SLUG" E2E_TITULO_CLS="$E2E_BOOK_TOKEN"
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/cls-paginas.spec.ts --project=desktop-chromium --retries=0
# só para este spec: nenhum Playwright depois daqui herda as rotas da loja
unset E2E_ROTAS_CLS E2E_TITULO_CLS

# R094: o token de uma sessão apagada ("sair") é recusado pela API do banco (gancho
# pre-request da 2830) e pelo Storage (política da 3080); uma sessão nova da dona
# segue funcionando. Só pedidos HTTP pelo fetch do Node (sem navegador), segundos.
# A imagem da prova entra e sai pela chave de serviço (a sessão só lê o shop-assets)
# shellcheck disable=SC2086
no_grupo 3 && $PW test tests/e2e/sessao-revogada-api.spec.ts --project=desktop-chromium --retries=0

# fila de mídia do Atendimento (2410, fatia 2): a dona de teste anexa uma imagem
# sintética, vê "já foi enviado" com "Enviar de novo" e recarrega no meio de um
# envio, no desktop (1280) e no celular (390), cada um na sua conversa (fixture
# própria, IDs e2410000-…, tests/e2e/fixtures/atendimento-midia.sql). Sem
# Evolution no job: o e2e para no 'queued' (a entrega fica com o unit do worker).
# A fixture e o que o e2e gravou saem no fim, no PC e no CI, também se falhar,
# por scripts/e2e/remover-atendimento-midia.sh: os arquivos pela API do Storage
# (só os de conversa validada como da fixture), depois as linhas. A limpeza só
# é armada DEPOIS que a fixture desta execução entrou: uma fixture recusada
# (sobra ou ID ocupado) não apaga nada. A chave de serviço do Supabase LOCAL
# (SUPABASE_SERVICE_ROLE_KEY, a do job no CI) vai pelo ambiente, nunca por
# argumento nem log. O bloco roda num subshell com set -e PRÓPRIO, fora de
# qualquer `||` (que desligaria o set -e lá dentro): toda falha da fixture, de um
# projeto do Playwright ou da conferência reprova; o status é lido depois.
# a mídia é do grupo 2: os grupos 1 e 3 terminam aqui (a limpeza do trap roda)
if ! no_grupo 2; then
  echo "e2e do grupo $GRUPO ok"
  exit 0
fi
# antes de gravar qualquer coisa: o token (vai para o psql) e a chave de serviço
# local (sem ela a limpeza dos arquivos não roda e a semente teria de ficar)
[[ "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "token da execução inválido" >&2; exit 1; }
: "${SUPABASE_SERVICE_ROLE_KEY:?o e2e da mídia precisa da SUPABASE_SERVICE_ROLE_KEY do Supabase local (limpeza dos arquivos pela API do Storage)}"
rm -f "$SAIDA/midia-pendente"
set +e
(
  set -e
  MIDIA_CRIADA=0
  trap 'st=$?
        if [ "$MIDIA_CRIADA" = 1 ] && ! E2E_BOOK_TOKEN="$TOKEN" E2E_SUPABASE_URL="$E2E_SUPABASE_URL" \
             SUPABASE_DB_CONTAINER="$DB" bash "$RAIZ/scripts/e2e/remover-atendimento-midia.sh"; then
          # a marca segura a semente: sem as lojas, as conversas somem (CASCADE)
          # e os arquivos que sobraram não teriam mais como ser validados
          : > "$SAIDA/midia-pendente"
          st=1
        fi
        exit "$st"' EXIT
  {
    printf "\\set e2e_token '%s'\n" "$TOKEN"
    if [ "${E2E_ENTREGA_MIDIA:-0}" = "1" ]; then printf "\\set entrega_midia '1'\n"; fi
    cat "$RAIZ/tests/e2e/fixtures/atendimento-midia.sql"
  } | psql_db > /dev/null
  MIDIA_CRIADA=1
  # shellcheck disable=SC2086
  $PW test tests/e2e/atendimento-midia.spec.ts --project=desktop-chromium --retries=0
  # shellcheck disable=SC2086
  $PW test tests/e2e/atendimento-midia.spec.ts --project=mobile-chromium --retries=0
  # no banco, por conversa, o conjunto EXATO: 3 pedidos enfileirados (a imagem
  # com reenvio 0 e 1, o PDF com reenvio 0), nenhum aberto nem cancelado, 3
  # mensagens na fila com o id do pedido e 3 eventos de mídia no outbox, sem URL
  midia=$(psql_db <<'SQL'
SELECT string_agg(retrato, ' ; ' ORDER BY c.contact_name) FROM (
  SELECT c.contact_name, split_part(c.contact_name, ' ', 3) || ':'
    || ' pedidos=' || (SELECT count(*) FROM public.whatsapp_media_pedidos p WHERE p.conversation_id = c.id)
    || ' enfileirados=' || (SELECT count(*) FROM public.whatsapp_media_pedidos p
                             WHERE p.conversation_id = c.id AND p.estado = 'enfileirado')
    || ' arquivos=' || (SELECT count(DISTINCT p.sha256_original) FROM public.whatsapp_media_pedidos p
                         WHERE p.conversation_id = c.id)
    || ' reenvios=' || coalesce((SELECT string_agg(p.media_type::text || p.reenvio::text, ',' ORDER BY p.media_type::text, p.reenvio)
                                   FROM public.whatsapp_media_pedidos p WHERE p.conversation_id = c.id), '-')
    || ' mensagens=' || (SELECT count(*) FROM public.whatsapp_messages m WHERE m.conversation_id = c.id)
    || ' na_fila_do_pedido=' || (SELECT count(*) FROM public.whatsapp_messages m
                                   JOIN public.whatsapp_media_pedidos p ON p.id = m.id
                                  WHERE m.conversation_id = c.id AND m.status = 'queued'
                                    AND m.direction = 'outbound')
    || ' outbox_midia=' || (SELECT count(*) FROM public.outbox_events o
                              JOIN public.whatsapp_media_pedidos p ON p.id = o.aggregate_id
                             WHERE p.conversation_id = c.id AND o.payload->>'kind' = 'media')
    || ' outbox_com_url=' || (SELECT count(*) FROM public.outbox_events o
                                JOIN public.whatsapp_media_pedidos p ON p.id = o.aggregate_id
                               WHERE p.conversation_id = c.id
                                 AND o.payload::text ~* '(https?://|dz23-media:)') AS retrato
    FROM public.whatsapp_conversations c
   WHERE c.id IN ('e2410000-0000-4000-8000-0000000000c1',
                  'e2410000-0000-4000-8000-0000000000c2')
) c;
SQL
)
  esperado="celular: pedidos=3 enfileirados=3 arquivos=2 reenvios=document0,image0,image1 mensagens=3 na_fila_do_pedido=3 outbox_midia=3 outbox_com_url=0 ; desktop: pedidos=3 enfileirados=3 arquivos=2 reenvios=document0,image0,image1 mensagens=3 na_fila_do_pedido=3 outbox_midia=3 outbox_com_url=0"
  [ "$midia" = "$esperado" ] || {
    echo "o e2e da mídia não deixou no banco o conjunto esperado" >&2
    echo "  esperado: $esperado" >&2
    echo "  no banco: $midia" >&2
    exit 1
  }
  # entrega (2410, pendência 1): só quando o CI liga E2E_ENTREGA_MIDIA=1 (com a
  # Evolution simulada do job). Depois da conferência da fila, o worker de saída
  # roda pelo cron do app até o outbox de mídia das duas conversas sair DELIVERED
  # (até 20 voltas, 1 s entre elas; a fila antiga é isolada pela fixture, ver lá: o lote
  # do worker é por created_at). Sem o sinal, o e2e para no 'queued', como antes.
  # diagnóstico quando a entrega falha (para o CI mostrar a causa): as respostas
  # do cron, o outbox e os logs de mensagem das conversas, o log do simulador e
  # o do app. Os segredos saem mascarados (o GitHub também os oculta).
  diagnostico_da_entrega() {
    local motivo="$1" sed_mascara="" esc
    # o valor entra no sed como texto literal (escapa os metacaracteres e o #)
    esc() { printf '%s' "$1" | sed -e 's/[][\/.*^$#]/\\&/g'; }
    [ -n "${CRON_SECRET:-}" ] && sed_mascara="s#$(esc "$CRON_SECRET")#[oculto]#g"
    [ -n "${EVOLUTION_API_KEY:-}" ] && sed_mascara="$sed_mascara;s#$(esc "$EVOLUTION_API_KEY")#[oculto]#g"
    mascarar() { if [ -n "$sed_mascara" ]; then sed "$sed_mascara"; else cat; fi; }
    echo "::group::diagnóstico da entrega da mídia: $motivo"
    echo "--- respostas do cron (uma linha por volta):"
    tail -n 20 "$CRON_RESPOSTAS" 2>/dev/null | mascarar || true
    echo "--- outbox de mídia das duas conversas:"
    psql_db <<'SQL' | mascarar || true
SELECT o.status, o.attempt_count, o.max_attempts, o.next_attempt_at, o.channel,
       left(coalesce(o.last_error, '-'), 400) AS erro
  FROM public.outbox_events o
  JOIN public.whatsapp_media_pedidos p ON p.id = o.aggregate_id
 WHERE p.conversation_id IN ('e2410000-0000-4000-8000-0000000000c1',
                             'e2410000-0000-4000-8000-0000000000c2')
   AND o.payload->>'kind' = 'media'
 ORDER BY o.created_at;
SQL
    echo "--- envios do WhatsApp da loja da semente (situação e motivo de cada um):"
    psql_db <<'SQL' | mascarar || true
SELECT e.situacao, left(coalesce(e.motivo, '-'), 200) AS motivo, e.tentativas, e.atualizado_em
  FROM private.whatsapp_envios e
  JOIN public.shops s ON s.id = e.shop_id
 WHERE s.slug = 'ci-semente-loja-a'
 ORDER BY e.atualizado_em DESC
 LIMIT 12;
SQL
    echo "--- instância do WhatsApp da loja da semente:"
    psql_db <<'SQL' | mascarar || true
SELECT s.active_whatsapp_provider, s.whatsapp_status, s.whatsapp_instance_name
  FROM public.shops s
 WHERE s.slug = 'ci-semente-loja-a';
SQL
    echo "--- mensagens das duas conversas (status):"
    psql_db <<'SQL' | mascarar || true
SELECT m.status, m.direction, count(*), count(m.external_id) AS com_external_id
  FROM public.whatsapp_messages m
 WHERE m.conversation_id IN ('e2410000-0000-4000-8000-0000000000c1',
                             'e2410000-0000-4000-8000-0000000000c2')
 GROUP BY m.status, m.direction;
SQL
    echo "--- logs de mensagem das duas conversas (últimos 30):"
    psql_db <<'SQL' | mascarar || true
SELECT l.created_at, l.kind, l.level, left(coalesce(l.error, '-'), 400) AS erro
  FROM public.whatsapp_message_logs l
 WHERE l.conversation_id IN ('e2410000-0000-4000-8000-0000000000c1',
                             'e2410000-0000-4000-8000-0000000000c2')
 ORDER BY l.created_at DESC
 LIMIT 30;
SQL
    echo "--- provedor simulado: envios registrados e log do processo:"
    [ -n "${EVOLUTION_SIMULADA_LOG:-}" ] && tail -n 20 "$EVOLUTION_SIMULADA_LOG" 2>/dev/null | mascarar || true
    tail -n 60 "${RUNNER_TEMP:-/tmp}/evolution-simulada.txt" 2>/dev/null | mascarar || true
    echo "--- log do app (últimas 200 linhas):"
    tail -n 200 "${RUNNER_TEMP:-/tmp}/app-e2e.log" 2>/dev/null | mascarar || true
    echo "::endgroup::"
  }
  if [ "${E2E_ENTREGA_MIDIA:-0}" = "1" ]; then
    : "${CRON_SECRET:?a entrega da mídia precisa do CRON_SECRET do app do job}"
    : "${EVOLUTION_SIMULADA_LOG:?a entrega da mídia precisa do log da Evolution simulada}"
    CRON_RESPOSTAS="${RUNNER_TEMP:-/tmp}/cron-respostas-midia.txt"
    : > "$CRON_RESPOSTAS"
    curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:4010/health \
      || { diagnostico_da_entrega "a Evolution simulada não respondeu"; exit 1; }
    entregue=0
    for _volta in $(seq 1 20); do
      codigo=$(curl -sS --max-time 30 -o "$CRON_RESPOSTAS.corpo" -w '%{http_code}' -X POST \
        -H "Authorization: Bearer $CRON_SECRET" "$E2E_BASE_URL/api/cron/outbox-process") || codigo=000
      echo "volta $_volta: HTTP $codigo $(head -c 400 "$CRON_RESPOSTAS.corpo" 2>/dev/null)" >> "$CRON_RESPOSTAS"
      [ "$codigo" = 200 ] || { diagnostico_da_entrega "o cron respondeu $codigo na volta $_volta"; exit 1; }
      pendentes=$(psql_db <<'SQL'
SELECT count(*) FROM public.outbox_events o
  JOIN public.whatsapp_media_pedidos p ON p.id = o.aggregate_id
 WHERE p.conversation_id IN ('e2410000-0000-4000-8000-0000000000c1',
                             'e2410000-0000-4000-8000-0000000000c2')
   AND o.payload->>'kind' = 'media' AND o.status <> 'DELIVERED'
SQL
)
      if [ "$pendentes" = "0" ]; then entregue=1; break; fi
      sleep 1
    done
    [ "$entregue" = 1 ] || { diagnostico_da_entrega "o outbox de mídia não chegou a DELIVERED em 20 voltas"; echo "a mídia não saiu toda no outbox (pendente ou com falha)" >&2; exit 1; }
    enviadas=$(psql_db <<'SQL'
SELECT count(*) FROM public.whatsapp_messages m
 WHERE m.conversation_id IN ('e2410000-0000-4000-8000-0000000000c1',
                             'e2410000-0000-4000-8000-0000000000c2')
   AND m.direction = 'outbound' AND m.status = 'sent' AND m.external_id IS NOT NULL
SQL
)
    [ "$enviadas" = "6" ] || { diagnostico_da_entrega "mensagens enviadas no banco: $enviadas (esperado 6)"; echo "esperado 6 mensagens enviadas, no banco: $enviadas" >&2; exit 1; }
    # o provedor simulado recebeu exatamente os 6 envios DESTAS duas conversas
    # (instância da loja e os telefones da fixture): 4 imagens e 2 PDFs, com 2
    # conteúdos distintos (a imagem e o PDF que a dona anexou)
    provedor=$(INSTANCIA="dz23_$(printf %s "$E2E_LOJA_ID" | tr -d - | cut -c1-24)" node -e '
      const fs = require("fs");
      const log = process.env.EVOLUTION_SIMULADA_LOG;
      const linhas = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
      const fixture = ["5511900024101", "5511900024102"];
      const r = linhas.map((l) => JSON.parse(l))
        .filter((x) => x.instancia === process.env.INSTANCIA && fixture.includes(x.numero));
      const tipos = (t) => r.filter((x) => x.tipo === t).length;
      const distintos = new Set(r.map((x) => x.sha256)).size;
      process.stdout.write(`envios=${r.length} imagens=${tipos("image")} pdfs=${tipos("document")} conteudos=${distintos}`);
    ')
    # mínimo, não igualdade: uma reentrega legítima (o worker é pelo menos uma
    # vez) não reprova; o banco já exige as 6 mensagens 'sent'
    provedor_ok=$(node -e '
      const m = /envios=(\d+) imagens=(\d+) pdfs=(\d+) conteudos=(\d+)/.exec(process.argv[1]);
      process.stdout.write(m && +m[1] >= 6 && +m[2] >= 4 && +m[3] >= 2 && +m[4] === 2 ? "ok" : "nao");
    ' "$provedor")
    [ "$provedor_ok" = "ok" ] || {
      diagnostico_da_entrega "o provedor simulado registrou: $provedor"
      echo "o provedor simulado não recebeu o conjunto esperado: $provedor" >&2; exit 1; }
    echo "entrega da mídia ok: 6 mensagens enviadas e 6 envios no provedor simulado"
  fi
  echo "e2e da mídia ok: 3 envios na fila por tela (imagem, Enviar de novo e o PDF depois de recarregar)"
)
st_midia=$?
set -e
if [ "$st_midia" -ne 0 ]; then
  # a limpeza da mídia falhou: a semente fica (o limpar() geral não a apaga),
  # para a recuperação validar as conversas e remover os arquivos
  if [ -e "$SAIDA/midia-pendente" ]; then
    CRIOU=0
    echo "ERRO: sobrou o e2e da mídia no banco local, e a semente do CI ficou junto; rode scripts/e2e/remover-atendimento-midia.sh (com a chave de serviço local) e depois scripts/e2e/remover-semente-local.sql" >&2
  fi
  exit 1
fi
