#!/usr/bin/env bash
# e2e (axe e teclado) da área da PLATAFORMA contra um banco LOCAL: o do PC ou o
# descartável do CI. Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/plataforma-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. sorteia um segredo de TESTE do segundo fator (base32) e aplica
#    tests/e2e/fixtures/plataforma-super-admin.sql: um super_admin só de teste
#    (e2e-plataforma@teste.invalid) com um fator TOTP verificado, IDs e2500000-….
#    A senha é sorteada NO BANCO e lida da saída da fixture para uma variável; o
#    segredo vai para o psql e para o spec pelo ambiente. Nada vai para o Git,
#    argumento de processo nem log;
# 3. roda tests/e2e/axe-plataforma.spec.ts (entra, passa pelo código de 6 dígitos
#    e confere o teclado e o axe nas telas da plataforma);
# 4. remove tudo pelos IDs fixos (scripts/e2e/remover-plataforma.sql), no PC e no
#    CI, mesmo se o teste falhar; falha da remoção não é engolida.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY, obrigatórias; SUPABASE_DB_CONTAINER (padrão
# brizu-supabase-db); E2E_PLAYWRIGHT (padrão "npx playwright"). Uma execução por
# vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login dos specs é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-plataforma.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da plataforma em andamento ($TRAVA)" >&2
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

# segredo de TESTE do segundo fator: 20 bytes aleatórios em base32 (32 caracteres)
TOTP="$(node -e '
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const b = require("crypto").randomBytes(20); let bits = "", s = "";
  for (const x of b) bits += x.toString(2).padStart(8, "0");
  for (let i = 0; i < bits.length; i += 5) s += A[parseInt(bits.slice(i, i + 5), 2)];
  process.stdout.write(s);
')"
[[ "$TOTP" =~ ^[A-Z2-7]{32}$ ]] || { echo "segredo do fator inválido" >&2; exit 1; }

# pasta própria, criada aqui: a sessão de teste (com o segundo fator) que o spec guarda em
# arquivo mora nela e sai no fim; nunca se apaga pasta que não é nossa
SAIDA="$(mktemp -d)"

# a remoção roda desde o momento em que a fixture PODE ter entrado
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! psql_db < "$RAIZ/scripts/e2e/remover-plataforma.sql"; then
      echo "ERRO: o usuário de teste da plataforma ficou no banco; remova com scripts/e2e/remover-plataforma.sql" >&2
      status=1
    fi
  fi
  rm -rf "$SAIDA"
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
SENHA=$({
  printf "\\set e2e_totp '%s'\n" "$TOTP"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/plataforma-super-admin.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_PLATAFORMA_EMAIL=e2e-plataforma@teste.invalid
export E2E_PLATAFORMA_SENHA="$SENHA" E2E_PLATAFORMA_TOTP="$TOTP"
export E2E_PLATAFORMA_SESSAO="$SAIDA/sessao.json"

cd "$RAIZ"
# só o relatório em lista: o HTML guarda os passos com os valores digitados
# shellcheck disable=SC2086
$PW test tests/e2e/axe-plataforma.spec.ts --project=desktop-chromium --retries=0 --reporter=list

echo "e2e da plataforma ok: entrada com o segundo fator, teclado e axe nas telas"
