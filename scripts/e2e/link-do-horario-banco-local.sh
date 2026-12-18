#!/usr/bin/env bash
# e2e do link do horário (jornada J2 do G0-E2E: remarcar e cancelar pelo link, de
# verdade) contra um banco LOCAL: o do PC ou o descartável do CI (job
# banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/link-do-horario-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. sorteia o token do link (32 bytes, base64url) e passa ao banco SÓ o hash
#    (sha-256); aplica tests/e2e/fixtures/link-do-horario.sql (IDs fixos
#    e3e00000-…; recusa se já existirem), com o agendamento confirmado às 10:00
#    do 1º dia-alvo (hoje + 3) e o link dele. O token da execução vai no nome da
#    loja; o do link só vive no ambiente do spec;
# 3. roda tests/e2e/link-do-horario.spec.ts (desktop): remarca para o dia novo
#    (hoje + 4) às 15:00, recarrega, cancela e confere que o link velho não age;
# 4. confere no banco o estado EXATO: UM agendamento, cancelado, no dia novo às
#    15:00, remarcado (rescheduled_at preenchido), e o link com 1 remarcação;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-link-do-horario.sql), no PC
#    e no CI, mesmo se o teste falhar; só remove a loja com o token desta
#    execução; falha da remoção não é engolida.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY (o mesmo contrato dos outros executores), obrigatórias;
# SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT (padrão
# "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o contrato comum dos executores de e2e; este spec não faz login)}"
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
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-link-do-horario.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do link em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-link-do-horario.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do link ficaram no banco; remova com scripts/e2e/remover-link-do-horario.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

read -r DIA1 DIANOVO < <(psql_db -F ' ' -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 3)::text,
                                                 ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 4)::text")
for d in "$DIA1" "$DIANOVO"; do
  [[ "$d" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $d" >&2; exit 1; }
done
# o token do link nasce aqui; o banco só recebe o hash
CHAVE="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))')"
HASH="$(CHAVE="$CHAVE" node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.env.CHAVE).digest("hex"))')"
[[ "$HASH" =~ ^[0-9a-f]{64}$ ]] || { echo "hash do link inválido" >&2; exit 1; }

TENTOU=1
{
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set e2e_dia1 '%s'\n" "$DIA1"
  printf "\\set e2e_hash '%s'\n" "$HASH"
  cat "$RAIZ/tests/e2e/fixtures/link-do-horario.sql"
} | psql_db

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_LINK_HORARIO_TOKEN="$TOKEN" E2E_LINK_HORARIO_CHAVE="$CHAVE" E2E_LINK_HORARIO_DIA_NOVO="$DIANOVO"

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/link-do-horario.spec.ts --project=desktop-chromium --retries=0 --reporter=list

estado=$(psql_db <<'SQL'
SELECT concat_ws(' | ',
  (SELECT string_agg(a.status::text || ':' || to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI')
                     || ':' || (a.rescheduled_at IS NOT NULL)::text, ',')
     FROM public.appointments a WHERE a.shop_id = 'e3e00000-0000-4000-8000-0000000000a0'),
  (SELECT string_agg(l.remarcacoes::text, ',')
     FROM private.brizu_links_do_horario l
    WHERE l.appointment_id = 'e3e00000-0000-4000-8000-0000000000a4'));
SQL
)
esperado="canceled:$DIANOVO 15:00:true | 1"
if [ "$estado" != "$esperado" ]; then
  echo "estado do banco diferente do esperado no fim do link do horário" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $estado" >&2
  exit 1
fi

echo "e2e do link do horário ok: remarcado pelo link para $DIANOVO 15:00, cancelado, e o link velho não age"
