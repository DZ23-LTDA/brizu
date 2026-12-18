#!/usr/bin/env bash
# Capturas para a homologação (item 15: 15a, Agenda e Início; 15b, Clientes,
# Configurações, Integrações, Sofia "Em breve", página pública e /agendar; 390 e
# 1280, claro e escuro) contra um banco LOCAL: o do PC ou o descartável do CI. As
# capturas NUNCA vão para o repositório: ficam na pasta E2E_CAPTURAS_DIR (fora do
# repositório), que o workflow homologacao-capturas sobe como artefato. O
# repositório é público: o artefato pode ser baixado por qualquer conta.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#   E2E_CAPTURAS_DIR=<pasta nova, fora do repositório> \
#     bash scripts/e2e/homologacao-capturas-banco-local.sh
#
# 1. as guardas das jornadas (loopback, marcas de banco local, trava única);
# 2. aplica tests/e2e/fixtures/homologacao-capturas.sql (IDs fixos e5c00000-…,
#    100% sintética: nomes "Exemplo", e-mails @exemplo.test, telefones fictícios);
# 3. roda tests/e2e/homologacao-capturas.spec.ts (as 4 variações; cada uma grava
#    a marca só no fim: spec pulado não vira verde);
# 4. CHECAGEM DE SEGREDO: o texto visível de cada captura (gravado ao lado da PNG),
#    o manifest e o índice não podem ter chave da Stripe, JWT, segredo de webhook,
#    service_role, o domínio real, endereço interno (loopback, host do Docker,
#    porta do Supabase local) nem a senha sorteada; achou, apaga a pasta inteira
#    (nada sobe) e falha, dizendo só o arquivo e o tipo do padrão;
# 5. monta o manifest.json (commit, data, capturas e as conferências) e o
#    index.html (uma grade por tela e estado, com as 4 variações lado a lado);
# 6. remove os dados pelos IDs fixos (scripts/e2e/remover-homologacao-capturas.sql),
#    mesmo se algo falhar; falha da remoção não é engolida.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${E2E_CAPTURAS_DIR:?E2E_CAPTURAS_DIR é obrigatória (pasta nova, fora do repositório)}"
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login do spec é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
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

TENTOU=0
OK=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-homologacao-capturas.sql"; } | psql_db; then
      echo "ERRO: os dados das capturas ficaram no banco; remova com scripts/e2e/remover-homologacao-capturas.sql" >&2
      status=1
    fi
  fi
  # sem o fim verde (checagem de segredo incluída), nada fica para subir
  if [ "$OK" != "1" ]; then
    find "$SAIDA" -mindepth 1 -delete 2> /dev/null || true
  fi
  rm -f "$MARCA" || true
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

# 5. o manifest e o índice, a partir do registro do spec
# já na raiz do repositório (o cd acima): sem -C, que no Git Bash sem conversão de
# caminhos passaria /c/... ao git do Windows
COMMIT="${GITHUB_SHA:-$(git rev-parse HEAD)}"
node - "$(para_nativo "$SAIDA")" "$COMMIT" <<'JS'
const fs = require("fs");
const path = require("path");
const [pasta, commit] = process.argv.slice(2);
const capturas = fs.readFileSync(path.join(pasta, "registro.jsonl"), "utf8")
  .split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (capturas.length === 0) { console.error("nenhuma captura no registro"); process.exit(1); }
for (const c of capturas) {
  if (!/^[a-z0-9-]+--[a-z0-9-]+--\d+--(light|dark)\.png$/.test(c.arquivo)
      || !fs.existsSync(path.join(pasta, c.arquivo))) {
    console.error("captura fora do padrão ou sem arquivo no registro"); process.exit(1);
  }
}
const manifest = {
  commit, data: new Date().toISOString(), fatia: "15a",
  conferencias: [
    "tema pedido aplicado",
    "sem rolagem horizontal",
    "texto visível, campos, atributos, texto de SVG, ::before/::after e endereço das imagens sem segredo, domínio real nem endereço interno",
    "nada que pinte fora do DOM (canvas, iframe, vídeo)",
    "o domínio dos campos com endereço (o link público da loja) aparece como exemplo.test",
  ],
  capturas,
};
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
figure{margin:0}figcaption{font-size:13px;color:#555}img{border:1px solid #ccc;max-width:640px;height:auto}</style></head><body>
<h1>Capturas da homologação (fatia 15a)</h1><p>Commit ${esc(commit)} · ${esc(manifest.data)} · conferências automáticas: ${esc(manifest.conferencias.join("; "))}.</p>`;
for (const [k, lista] of grupos) {
  lista.sort((a, b) => a.largura - b.largura || a.tema.localeCompare(b.tema));
  html += `<h2>${esc(k)}</h2><div class="grade">`;
  for (const c of lista) {
    html += `<figure><img src="${esc(c.arquivo)}" alt="${esc(`${k}, ${c.largura} px, ${c.tema === "dark" ? "escuro" : "claro"}`)}" loading="lazy">`
      + `<figcaption>${c.largura} px · ${c.tema === "dark" ? "escuro" : "claro"}</figcaption></figure>`;
  }
  html += "</div>";
}
fs.writeFileSync(path.join(pasta, "index.html"), `${html}</body></html>\n`);
console.log(`índice e manifest das capturas: ${capturas.length} capturas em ${grupos.size} estados`);
JS

# 4. a checagem de segredo, no texto visível de cada captura, no manifest e no
# índice (os nomes dos padrões, nunca o que casou)
SENHA="$SENHA" node - "$(para_nativo "$SAIDA")" <<'JS'
const fs = require("fs");
const path = require("path");
const pasta = process.argv[2];
const proibidos = [
  ["chave da Stripe", /\b[sr]k_(live|test)_/],
  ["token JWT", /\beyJ[A-Za-z0-9_-]{10,}/],
  ["segredo de webhook", /\bwhsec_/],
  ["service_role", /service_role/i],
  ["domínio real", /brizu\.com\.br/i],
  ["projeto do Supabase", /supabase\.co\b/i],
  ["endereço interno", /\b(127\.0\.0\.1|localhost|host\.docker\.internal)\b|:54321\b/i],
];
const senha = process.env.SENHA ?? "";
const achados = [];
for (const nome of fs.readdirSync(pasta)) {
  if (!/\.(txt|json|jsonl|html)$/.test(nome)) continue;
  const texto = fs.readFileSync(path.join(pasta, nome), "utf8");
  for (const [rotulo, re] of proibidos) if (re.test(texto)) achados.push(`${nome}: ${rotulo}`);
  if (senha && texto.includes(senha)) achados.push(`${nome}: a senha do e2e`);
}
if (achados.length) {
  console.error("recusado: padrão proibido nas capturas (nada vai subir):\n  " + achados.join("\n  "));
  process.exit(1);
}
console.log("checagem de segredo das capturas: nenhum padrão proibido");
JS

# os textos ficaram para a checagem; o artefato leva as PNGs, o índice e o manifest
find "$SAIDA" -maxdepth 1 \( -name '*.txt' -o -name 'registro.jsonl' \) -delete
OK=1
echo "capturas da homologação ok: $(find "$SAIDA" -maxdepth 1 -name '*.png' | wc -l) PNGs, index.html e manifest.json em $SAIDA"
