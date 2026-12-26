#!/usr/bin/env bash
# Capturas para a homologação (item 15: 15a, Agenda e Início; 15b, Clientes,
# Configurações, Integrações, Sofia "Em breve", página pública e /agendar; 390 e
# 1280, claro e escuro; a D8, telas vazias e com dado; e o PH-10, as telas do
# profissional, das comandas, do checkout e do cliente nas duas visões) SÓ contra o banco
# descartável do CI: recusa, antes de qualquer SQL, fora do runner do GitHub
# Actions (máquina efêmera) ou sem o contêiner do banco dele, e nunca usa o banco
# local compartilhado do PC (brizu-supabase-db), nem como padrão. As
# capturas NUNCA vão para o repositório: ficam na pasta E2E_CAPTURAS_DIR (fora do
# repositório), que o workflow homologacao-capturas sobe como artefato. O
# repositório é público: o artefato pode ser baixado por qualquer conta.
#
#   (no workflow homologacao-capturas, depois do banco-descartavel-pronto)
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_CAPTURAS_DIR=<pasta nova, fora do repositório> \
#     bash scripts/e2e/homologacao-capturas-banco-local.sh
#
# 0. só no banco descartável do CI (as fixtures nascem e morrem nele);
# 1. as guardas das jornadas (loopback, marcas de banco local, trava única);
# 2. aplica tests/e2e/fixtures/homologacao-capturas.sql (IDs fixos e5c00000-…,
#    100% sintética: nomes "Exemplo", e-mails @exemplo.test, telefones fictícios);
# 3. roda tests/e2e/homologacao-capturas.spec.ts (as 4 variações; cada uma grava
#    a marca só no fim: spec pulado não vira verde);
# 3b. D8 (experiência): DEPOIS dele (as 72 capturas de hoje não mudam), aplica
#    tests/e2e/fixtures/homologacao-experiencia.sql (IDs fixos e5d00000-…: uma loja
#    VAZIA com outra dona e, na loja da 15a, mais clientes, conversas e lançamentos),
#    antecedida da própria remoção (idempotente: rodar duas vezes não quebra), e roda
#    tests/e2e/homologacao-experiencia.spec.ts (as 4 variações, com marca própria);
# 3c. PH-10 (papéis): DEPOIS dele (as capturas da 15a e da D8 não mudam), aplica
#    tests/e2e/fixtures/homologacao-papeis.sql (as contas do profissional e do cliente,
#    nas duas lojas, e uma comanda aberta na 15a; IDs fixos e5d00000-…) e roda
#    tests/e2e/homologacao-papeis.spec.ts (as 4 variações, com marca própria); o
#    banco tem de terminar igual nas duas lojas: toda tabela de public e private com
#    shop_id ou tenant_id, e as próprias lojas, com as mesmas linhas;
# 3d. PÚBLICAS: DEPOIS dele (a impressão digital das lojas já conferida), aplica
#    tests/e2e/fixtures/blog-publicado.sql (o artigo com subtítulos, lista e parágrafo
#    longo) e roda tests/e2e/homologacao-publicas.spec.ts (a home, planos,
#    funcionalidades, blog, artigo, termos, política e o cartão da Sofia; as 4 variações,
#    com marca própria) e junta o LCP da home e dos planos em lcp.json (só registro);
# 4. CHECAGEM DE SEGREDO E DE DADO PESSOAL (scripts/e2e/conferir-capturas-publicas.mjs)
#    em TODO arquivo da pasta: o texto visível de cada captura (gravado ao lado da
#    PNG), o manifest e o índice não podem ter chave da Stripe, JWT, segredo de
#    webhook, service_role, o domínio real, endereço interno, as senhas sorteadas
#    nem dado pessoal fora da faixa sintética (e-mail fora de .test, CPF, telefone
#    fora da faixa fictícia); os PNG não podem levar bloco de texto nem EXIF; achou,
#    apaga a pasta inteira (nada sobe) e falha, dizendo só o arquivo e o padrão;
# 5. monta o manifest.json (commit, data, capturas e as conferências) e o
#    index.html (um sumário e uma grade por tela e estado, com as 4 variações lado
#    a lado);
# 6. remove os dados pelos IDs fixos (scripts/e2e/remover-homologacao-experiencia.sql
#    e scripts/e2e/remover-homologacao-capturas.sql) e o artigo do blog pelo slug,
#    mesmo se algo falhar; falha da remoção não é engolida.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${E2E_CAPTURAS_DIR:?E2E_CAPTURAS_DIR é obrigatória (pasta nova, fora do repositório)}"
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login do spec é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
# 0. as fixtures só nascem no banco descartável do CI: o runner do GitHub Actions
# (máquina que some no fim do job) e o contêiner do banco que a ação
# banco-descartavel-pronto subiu nele. O banco local compartilhado do PC fica de
# fora mesmo com as marcas de banco local (elas não provam que o banco é descartável)
if [ "${GITHUB_ACTIONS:-}" != "true" ] || [ -z "${RUNNER_TEMP:-}" ]; then
  echo "recusado: as capturas da homologação só rodam no banco descartável do CI (GitHub Actions); nada foi aplicado" >&2
  exit 1
fi
DB="${SUPABASE_DB_CONTAINER:?o nome do contêiner do banco descartável do CI é obrigatório}"
# o nome REAL do contêiner (um ID ou apelido apontaria para o mesmo banco)
NOME_DO_BANCO="$(docker inspect --format '{{.Name}}' "$DB" 2> /dev/null)" || {
  echo "recusado: não foi possível conferir o contêiner do banco ($DB); nada foi aplicado" >&2
  exit 1
}
if [ "${NOME_DO_BANCO#/}" = "brizu-supabase-db" ]; then
  echo "recusado: brizu-supabase-db é o banco local compartilhado do PC; nada foi aplicado" >&2
  exit 1
fi
# a identidade do banco descartável: o workflow o marca, logo depois de criá-lo, com
# a execução do GitHub (app.capturas_ci = <run_id>-<tentativa>); conferida abaixo,
# no próprio banco, antes de qualquer fixture
EXECUCAO_DO_CI="${GITHUB_RUN_ID:-}-${GITHUB_RUN_ATTEMPT:-}"
[[ "$EXECUCAO_DO_CI" =~ ^[0-9]+-[0-9]+$ ]] || {
  echo "recusado: sem GITHUB_RUN_ID e GITHUB_RUN_ATTEMPT (só no CI); nada foi aplicado" >&2
  exit 1
}
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"

# uma vida só com a trava ÚNICA do banco (a mesma do test-db-local)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-homologacao-capturas.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução das capturas da homologação em andamento ($TRAVA)" >&2
  echo "Se nenhuma estiver rodando (sobra de execução interrompida): rmdir \"$TRAVA\"" >&2
  exit 1
}
trap 'rmdir "$TRAVA" 2> /dev/null || true' EXIT

psql_db() { docker exec -i -e PGAPPNAME="$BRIZU_TRAVA_DO_BANCO-sql" "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

for url in "$E2E_BASE_URL" "$E2E_SUPABASE_URL"; do
  node -e '
    const u = new URL(process.argv[1]);
    const ok = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
      && u.username === "" && u.password === "";
    if (!ok) { console.error("recusado: " + u.protocol + "//" + u.host + " não é loopback"); process.exit(1); }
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
# o banco é o descartável DESTA execução do CI (a marca que o workflow pôs nele)
marca_ci=$(psql_db -v execucao="$EXECUCAO_DO_CI" <<'SQL'
SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                 JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                WHERE d.datname = current_database() AND s.setrole = 0
                  AND ('app.capturas_ci=' || :'execucao') = ANY (s.setconfig))::text;
SQL
)
[ "$marca_ci" = "true" ] || { echo "recusado: o banco não é o descartável desta execução do CI (sem a marca app.capturas_ci); nada foi aplicado" >&2; exit 1; }

para_nativo() { if command -v cygpath > /dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

# a pasta das capturas: nova (ou vazia) e FORA do repositório (nada é versionado).
# Os dois caminhos vão ao Node no formato nativo (no Git Bash, /c/... viraria
# C:\c\... no path.resolve do Windows e a comparação falharia)
SAIDA="$(node -e '
  const fs = require("fs"); const path = require("path");
  const [pasta, raiz] = process.argv.slice(1).map((p) => path.resolve(p));
  // compara o caminho real (links resolvidos no ancestral que já existe; caixa
  // ignorada no Windows), para um link ou "c:/" minúsculo não driblar a guarda
  const real = (p) => {
    let base = p; const resto = [];
    while (!fs.existsSync(base)) { resto.unshift(path.basename(base)); base = path.dirname(base); }
    const r = path.join(fs.realpathSync.native(base), ...resto);
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  const [pReal, rReal] = [real(pasta), real(raiz)];
  const dentro = pReal === rReal || pReal.startsWith(rReal + path.sep);
  if (dentro) { console.error("recusado: E2E_CAPTURAS_DIR fica dentro do repositório"); process.exit(1); }
  if (fs.existsSync(pasta)) {
    const st = fs.lstatSync(pasta);
    if (!st.isDirectory() || st.isSymbolicLink() || fs.readdirSync(pasta).length > 0) {
      console.error("recusado: E2E_CAPTURAS_DIR existe e não é uma pasta vazia"); process.exit(1);
    }
  } else fs.mkdirSync(pasta, { recursive: true });
  process.stdout.write(pasta);
' "$(para_nativo "$E2E_CAPTURAS_DIR")" "$(para_nativo "$RAIZ")")"

TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
[[ "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "token da execução inválido" >&2; exit 1; }
MARCA="$(mktemp)"
MARCA_D8="$(mktemp)"
MARCA_PH10="$(mktemp)"
MARCA_PUB="$(mktemp)"
BLOG=0

TENTOU=0
OK=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-homologacao-capturas.sql"; } | psql_db; then
      echo "ERRO: os dados das capturas ficaram no banco; remova com scripts/e2e/remover-homologacao-capturas.sql" >&2
      status=1
    fi
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-homologacao-experiencia.sql"; } | psql_db; then
      echo "ERRO: os dados da D8 ficaram no banco; remova com scripts/e2e/remover-homologacao-experiencia.sql" >&2
      status=1
    fi
  fi
  if [ "$BLOG" = "1" ]; then
    if ! psql_db -c "DELETE FROM public.blog_posts WHERE slug = 'post-de-teste-axe'" > /dev/null; then
      echo "ERRO: o artigo do blog das capturas ficou no banco (slug post-de-teste-axe)" >&2
      status=1
    fi
  fi
  # sem o fim verde (checagem de segredo incluída), nada fica para subir
  if [ "$OK" != "1" ]; then
    find "$SAIDA" -mindepth 1 -delete 2> /dev/null || true
  fi
  rm -f "$MARCA" "$MARCA_D8" "$MARCA_PH10" "$MARCA_PUB" || true
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/homologacao-capturas.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_HOMOLOG_TOKEN="$TOKEN" E2E_HOMOLOG_SENHA="$SENHA"
export E2E_HOMOLOG_MARCA="$(para_nativo "$MARCA")" E2E_CAPTURAS="$(para_nativo "$SAIDA")"

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/homologacao-capturas.spec.ts --project=desktop-chromium --retries=0 --reporter=list
[ "$(($(wc -l < "$MARCA")))" = "4" ] || { echo "nem todas as variações das capturas chegaram ao fim: sem verde" >&2; exit 1; }

# 3b. D8: a fixture da experiência (antecedida da própria remoção) e o spec dela
SENHA_D8=$({
  cat "$RAIZ/scripts/e2e/remover-homologacao-experiencia.sql"
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/homologacao-experiencia.sql"
} | psql_db)
[[ "$SENHA_D8" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture da D8 não devolveu a senha esperada" >&2; exit 1; }
export E2E_HOMOLOG_SENHA_D8="$SENHA_D8" E2E_HOMOLOG_MARCA_D8="$(para_nativo "$MARCA_D8")"
# o dia da folga da Bruna Exemplo como a fixture o gravou (no fuso da loja): o spec
# usa este dia, e não "hoje + 2" recalculado, que muda se a execução passar da
# meia-noite de Brasília
FOLGA_D8="$(psql_db <<'SQL'
SELECT (starts_at AT TIME ZONE 'America/Sao_Paulo')::date
  FROM public.barber_schedule_blocks WHERE id = 'e5d00000-0000-4000-8000-000000000701';
SQL
)"
[[ "$FOLGA_D8" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "a fixture da D8 não gravou a folga esperada" >&2; exit 1; }
export E2E_HOMOLOG_FOLGA_D8="$FOLGA_D8"
# o dia da fixture da 15a (o atendimento da Ana Exemplo às 09:00, no fuso da loja):
# o Dia com dado espera a Ana nesse dia e a Gabi Exemplo no seguinte, se a variação
# rodar depois da meia-noite de Brasília
DIA_15A="$(psql_db <<'SQL'
SELECT (starts_at AT TIME ZONE 'America/Sao_Paulo')::date
  FROM public.appointments
 WHERE shop_id = 'e5c00000-0000-4000-8000-0000000000a0'
   AND client_id = 'e5c00000-0000-4000-8000-000000000101'
   AND (starts_at AT TIME ZONE 'America/Sao_Paulo')::time = time '09:00';
SQL
)"
[[ "$DIA_15A" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "a fixture da 15a não tem o atendimento de referência" >&2; exit 1; }
export E2E_HOMOLOG_DIA_15A="$DIA_15A"
# o /agendar da D8 para no 409 respondido no navegador: o banco tem de terminar com
# os mesmos agendamentos das duas lojas (a prova do lado do banco)
contar_agendamentos() {
  psql_db <<'SQL'
SELECT count(*) FROM public.appointments
 WHERE shop_id IN ('e5c00000-0000-4000-8000-0000000000a0', 'e5d00000-0000-4000-8000-0000000000a0');
SQL
}
AGENDAMENTOS_ANTES="$(contar_agendamentos)"
# shellcheck disable=SC2086
$PW test tests/e2e/homologacao-experiencia.spec.ts --project=desktop-chromium --retries=0 --reporter=list
[ "$(($(wc -l < "$MARCA_D8")))" = "4" ] || { echo "nem todas as variações da D8 chegaram ao fim: sem verde" >&2; exit 1; }
[ "$(contar_agendamentos)" = "$AGENDAMENTOS_ANTES" ] || { echo "a D8 gravou agendamento no banco (o /agendar tinha de parar no 409 local)" >&2; exit 1; }

# 3c. PH-10: a fixture dos papéis (as lojas da 15a e da D8 já estão no banco) e o spec
SENHA_PH10=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/homologacao-papeis.sql"
} | psql_db)
[[ "$SENHA_PH10" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture do PH-10 não devolveu a senha esperada" >&2; exit 1; }
export E2E_HOMOLOG_SENHA_PH10="$SENHA_PH10" E2E_HOMOLOG_MARCA_PH10="$(para_nativo "$MARCA_PH10")"
# o PH-10 só olha (selecionar a comanda não grava, o pagamento é barrado no
# navegador): a impressão digital das duas lojas (o md5 das linhas de cada tabela
# de public e private com shop_id ou tenant_id, e das próprias lojas) não muda.
# Diferença: o erro diz só QUAIS tabelas mudaram, nunca o conteúdo
impressao_das_lojas() {
  psql_db <<'SQL'
CREATE FUNCTION pg_temp.impressao_das_lojas() RETURNS SETOF text LANGUAGE plpgsql AS $impressao$
DECLARE
  v_lojas uuid[] := ARRAY['e5c00000-0000-4000-8000-0000000000a0', 'e5d00000-0000-4000-8000-0000000000a0']::uuid[];
  t record;
  v_md5 text;
BEGIN
  FOR t IN
    SELECT c.table_schema, c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables tb
        ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
     WHERE c.table_schema IN ('public', 'private')
       AND c.column_name IN ('shop_id', 'tenant_id')
       AND c.data_type = 'uuid'
       AND tb.table_type = 'BASE TABLE'
     ORDER BY 1, 2, 3
  LOOP
    EXECUTE format('SELECT md5(coalesce(string_agg(x::text, %L ORDER BY x::text), %L)) FROM %I.%I x WHERE x.%I = ANY ($1)',
                   '|', '', t.table_schema, t.table_name, t.column_name)
      INTO v_md5 USING v_lojas;
    RETURN NEXT format('%s.%s(%s) %s', t.table_schema, t.table_name, t.column_name, v_md5);
  END LOOP;
  SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) INTO v_md5
    FROM public.shops x WHERE x.id = ANY (v_lojas);
  RETURN NEXT 'public.shops(id) ' || v_md5;
END
$impressao$;
SELECT * FROM pg_temp.impressao_das_lojas();
SQL
}
IMPRESSAO_ANTES="$(impressao_das_lojas)"
[ -n "$IMPRESSAO_ANTES" ] || { echo "a impressão digital das lojas saiu vazia" >&2; exit 1; }
# shellcheck disable=SC2086
$PW test tests/e2e/homologacao-papeis.spec.ts --project=desktop-chromium --retries=0 --reporter=list
[ "$(($(wc -l < "$MARCA_PH10")))" = "4" ] || { echo "nem todas as variações do PH-10 chegaram ao fim: sem verde" >&2; exit 1; }
IMPRESSAO_DEPOIS="$(impressao_das_lojas)"
if [ "$IMPRESSAO_DEPOIS" != "$IMPRESSAO_ANTES" ]; then
  echo "o PH-10 gravou no banco; as capturas só olham. Tabelas que mudaram:" >&2
  diff <(printf '%s\n' "$IMPRESSAO_ANTES") <(printf '%s\n' "$IMPRESSAO_DEPOIS") | sed -n 's/^[<>] \([^ ]*\) .*/  \1/p' | sort -u >&2 || true
  exit 1
fi

# 3d. as páginas públicas: o artigo do blog (a semente do axe) e o spec delas. Nada
# fica gravado pelo spec: só o artigo, removido no fim pelo slug
BLOG=1
psql_db < "$RAIZ/tests/e2e/fixtures/blog-publicado.sql" > /dev/null
export E2E_HOMOLOG_MARCA_PUB="$(para_nativo "$MARCA_PUB")"
# shellcheck disable=SC2086
$PW test tests/e2e/homologacao-publicas.spec.ts --project=desktop-chromium --retries=0 --reporter=list
[ "$(($(wc -l < "$MARCA_PUB")))" = "4" ] || { echo "nem todas as variações das páginas públicas chegaram ao fim: sem verde" >&2; exit 1; }

# 5. o manifest e o índice, a partir do registro do spec
# já na raiz do repositório (o cd acima): sem -C, que no Git Bash sem conversão de
# caminhos passaria /c/... ao git do Windows
COMMIT="${GITHUB_SHA:-$(git rev-parse HEAD)}"
node - "$(para_nativo "$SAIDA")" "$COMMIT" "$(para_nativo "$RAIZ")" <<'JS'
const fs = require("fs");
const path = require("path");
const [pasta, commit, raiz] = process.argv.slice(2);
const capturas = fs.readFileSync(path.join(pasta, "registro.jsonl"), "utf8")
  .split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (capturas.length === 0) { console.error("nenhuma captura no registro"); process.exit(1); }
// duas capturas com o mesmo nome: a segunda teria sobrescrito a primeira
if (new Set(capturas.map((c) => c.arquivo)).size !== capturas.length) {
  console.error("captura repetida no registro (um spec sobrescreveu outro)"); process.exit(1);
}
// a matriz exata (scripts/e2e/capturas-esperadas.json): nada pode faltar nem sobrar
const matriz = JSON.parse(fs.readFileSync(path.join(raiz, "scripts/e2e/capturas-esperadas.json"), "utf8"));
const esperadas = new Set();
for (const spec of ["15a", "D8", "PH10", "PUB"])
  for (const { captura, soCelular } of matriz[spec])
    for (const [largura, celular] of [[390, true], [1280, false]])
      for (const tema of ["light", "dark"])
        if (!soCelular || celular) esperadas.add(`${captura}--${largura}--${tema}.png`);
const geradas = new Set(capturas.map((c) => c.arquivo));
const faltam = [...esperadas].filter((a) => !geradas.has(a));
const sobram = [...geradas].filter((a) => !esperadas.has(a));
if (faltam.length || sobram.length) {
  console.error(`matriz de capturas incompleta: faltam ${faltam.length} (${faltam.slice(0, 10).join(", ")}), sobram ${sobram.length} (${sobram.slice(0, 10).join(", ")})`);
  process.exit(1);
}
for (const c of capturas) {
  if (!/^[a-z0-9-]+--[a-z0-9-]+--\d+--(light|dark)\.png$/.test(c.arquivo)
      || !fs.existsSync(path.join(pasta, c.arquivo))) {
    console.error("captura fora do padrão ou sem arquivo no registro"); process.exit(1);
  }
}
const manifest = {
  commit, data: new Date().toISOString(), fatias: ["15a", "15b", "D8", "PH-10", "PUB"],
  conferencias: [
    "tema pedido aplicado",
    "sem rolagem horizontal",
    "texto visível, campos, atributos, texto de SVG, ::before/::after e endereço das imagens sem segredo, domínio real nem endereço interno",
    "nada que pinte fora do DOM (canvas, iframe, vídeo)",
    "o domínio dos campos com endereço (o link público da loja) aparece como exemplo.test",
    "dado pessoal só da faixa sintética (e-mail .test, telefone 61 9 0000-XXXX, nenhum CPF); PNG sem texto nem EXIF",
    "D8: estados vazio e com dado; nenhuma gravação saiu do navegador no 409 do /agendar",
    "PH-10: profissional, comandas, checkout e cliente vazios e com dado; o pagamento barrado no navegador e as duas lojas iguais no banco antes e depois (toda tabela com shop_id ou tenant_id)",
    "PUB: páginas públicas sem sessão, página inteira e sem texto trocado; o LCP da home e dos planos em lcp.json, só registro",
    "exceção da conferência: o domínio público da marca (MARCA.dominio) e os caminhos que o código escreve com ele (como brizu.com.br/seu-negocio), e a origem exata https://<domínio> com os caminhos fixos que o código escreve (como https://brizu.com.br/app), só esses literais e como palavra inteira; http, subdomínio, domínio parecido, porta, outro caminho, busca ou fragmento reprovam",
  ],
  capturas,
};
// o LCP: o valor é só registro (nenhum limite); o registro tem de estar completo, 2
// páginas x 4 variações, cada uma com valor, ou não há verde
const lcp = fs.readFileSync(path.join(pasta, "lcp.jsonl"), "utf8")
  .split("\n").filter(Boolean).map((l) => JSON.parse(l));
const medidas = new Set(lcp.map((m) => `${m.pagina}|${m.largura}|${m.tema}`));
const lcpEsperadas = [];
for (const pagina of ["/", "/planos"])
  for (const largura of [390, 1280])
    for (const tema of ["light", "dark"]) lcpEsperadas.push(`${pagina}|${largura}|${tema}`);
if (lcp.length !== lcpEsperadas.length || lcpEsperadas.some((k) => !medidas.has(k))
    || lcp.some((m) => !m.lcp || !Number.isFinite(m.lcp.ms))) {
  console.error(`LCP incompleto: ${lcp.length} medições de ${lcpEsperadas.length} (cada página em cada variação, com valor)`);
  process.exit(1);
}
fs.writeFileSync(path.join(pasta, "lcp.json"), JSON.stringify({
  commit,
  observacao: "LCP (ms) do candidato mais recente do PerformanceObserver, numa aba nova de um contexto novo (cache frio do navegador), no runner do CI contra o build servido localmente; só registro, não reprova",
  medicoes: lcp,
}, null, 2));
fs.unlinkSync(path.join(pasta, "lcp.jsonl"));
manifest.lcp = "lcp.json";
fs.writeFileSync(path.join(pasta, "manifest.json"), JSON.stringify(manifest, null, 2));
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const grupos = new Map();
for (const c of capturas) {
  const k = `${c.tela} / ${c.estado}`;
  if (!grupos.has(k)) grupos.set(k, []);
  grupos.get(k).push(c);
}
let html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Capturas da homologação</title>
<style>body{font-family:system-ui,sans-serif;margin:24px}h2{margin-top:32px}.grade{display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start}
figure{margin:0}figcaption{font-size:13px;color:#555}img{border:1px solid #ccc;max-width:640px;height:auto}
nav ul{columns:3 16em}</style></head><body>
<h1>Capturas da homologação (15a, 15b, D8, PH-10 e páginas públicas)</h1><p>Commit ${esc(commit)} · ${esc(manifest.data)} · conferências automáticas: ${esc(manifest.conferencias.join("; "))}.</p>`;
const ancora = (k) => k.replace(/[^a-z0-9]+/gi, "-");
html += `<nav aria-label="Telas e estados"><ul>${[...grupos.keys()].map((k) => `<li><a href="#${esc(ancora(k))}">${esc(k)}</a></li>`).join("")}</ul></nav>`;
for (const [k, lista] of grupos) {
  lista.sort((a, b) => a.largura - b.largura || a.tema.localeCompare(b.tema));
  html += `<h2 id="${esc(ancora(k))}">${esc(k)}</h2><div class="grade">`;
  for (const c of lista) {
    html += `<figure><img src="${esc(c.arquivo)}" alt="${esc(`${k}, ${c.largura} px, ${c.tema === "dark" ? "escuro" : "claro"}`)}" loading="lazy">`
      + `<figcaption>${c.largura} px · ${c.tema === "dark" ? "escuro" : "claro"}</figcaption></figure>`;
  }
  html += "</div>";
}
fs.writeFileSync(path.join(pasta, "index.html"), `${html}</body></html>\n`);
console.log(`índice e manifest das capturas: ${capturas.length} capturas em ${grupos.size} estados`);
JS

# 4. a checagem de segredo e de dado pessoal, em todo arquivo da pasta (os nomes
# dos padrões, nunca o que casou)
CAPTURAS_SENHA_15A="$SENHA" CAPTURAS_SENHA_D8="$SENHA_D8" CAPTURAS_SENHA_PH10="$SENHA_PH10" CAPTURAS_TOKEN="$TOKEN" \
  node "$RAIZ/scripts/e2e/conferir-capturas-publicas.mjs" "$(para_nativo "$SAIDA")" "$(para_nativo "$RAIZ")"

# os textos ficaram para a checagem; o artefato leva as PNGs, o índice e o manifest
find "$SAIDA" -maxdepth 1 \( -name '*.txt' -o -name 'registro.jsonl' \) -delete
OK=1
echo "capturas da homologação ok: $(find "$SAIDA" -maxdepth 1 -name '*.png' | wc -l) PNGs, index.html e manifest.json em $SAIDA"
