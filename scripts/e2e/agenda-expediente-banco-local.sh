#!/usr/bin/env bash
# e2e da agenda (F26: expediente, Google e o caminho por papel no aviso) contra
# um banco LOCAL: o do PC ou o descartável do CI (job banco-descartavel). Nunca
# contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/agenda-expediente-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/agenda-expediente.sql (IDs fixos e2a00000-…; recusa
#    se já existirem). A senha da dona e da recepção é sorteada NO BANCO e lida da
#    saída da fixture para uma variável: nunca vai para o Git, argumento de
#    processo nem log. O token da execução vai no nome das lojas;
# 3. roda tests/e2e/agenda-expediente.spec.ts (desktop 1280 e celular 390);
# 4. confere no banco o conjunto EXATO de agendamentos: na loja com horário, 07:00
#    (fora do expediente, confirmado), 14:00 (Google, confirmado) e 21:00 (os
#    dois, confirmados) nos dias-alvo 1 e 2, e 10:00 no 3º (dia fechado da loja,
#    pela Semana, confirmado); nada às 07:30 nem às 21:30 (os dois
#    "Voltar"), nada na loja sem horário, cancelados inclusive;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-agenda-expediente.sql), no
#    PC e no CI, mesmo se o teste falhar ou a resposta da fixture se perder
#    depois do commit; só remove lojas com o token desta execução; falha da
#    remoção não é engolida.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app) e
# SUPABASE_PUBLISHABLE_KEY (o login dos specs é pela API), obrigatórias;
# SUPABASE_DB_CONTAINER (padrão brizu-supabase-db); E2E_PLAYWRIGHT (padrão
# "npx playwright"). Uma execução por vez: trava em $TMPDIR.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
# o login da equipe de teste é pela API do Auth (tests/e2e/support/sessao-pela-api.ts)
: "${SUPABASE_PUBLISHABLE_KEY:=${E2E_SUPABASE_PUBLISHABLE_KEY:-}}"
: "${SUPABASE_PUBLISHABLE_KEY:?SUPABASE_PUBLISHABLE_KEY é obrigatória (o login dos specs é pela API)}"
export SUPABASE_PUBLISHABLE_KEY
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
# (a chave é sempre a do test-db-local: nenhuma variável herdada a troca)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-agenda-expediente.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da agenda em andamento ($TRAVA)" >&2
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
# mesmo que a resposta dela se perca depois do commit. Ela só apaga o que é DESTA
# execução: o token vai no nome das lojas, e a remoção recusa lojas com outro
# token (sobra de outra execução, que esta fixture também recusa)
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-agenda-expediente.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da agenda ficaram no banco; remova com scripts/e2e/remover-agenda-expediente.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

# dias-alvo calculados UMA vez (hoje + 2, + 3 e + 4 no fuso da loja): fixture,
# spec e conferência usam os mesmos, mesmo que a execução cruze a meia-noite
read -r DIA1 DIA2 DIA3 < <(psql_db -F ' ' -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2)::text,
                                                     ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 3)::text,
                                                     ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 4)::text")
for d in "$DIA1" "$DIA2" "$DIA3"; do
  [[ "$d" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $d" >&2; exit 1; }
done

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set e2e_dia1 '%s'\n" "$DIA1"
  printf "\\set e2e_dia2 '%s'\n" "$DIA2"
  printf "\\set e2e_dia3 '%s'\n" "$DIA3"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/agenda-expediente.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_AGENDA_TOKEN="$TOKEN" E2E_AGENDA_DIA1="$DIA1" E2E_AGENDA_DIA2="$DIA2" E2E_AGENDA_DIA3="$DIA3"
export E2E_AGENDA_DONA_EMAIL=e2e-agenda-dona@teste.invalid
export E2E_AGENDA_RECEPCAO_EMAIL=e2e-agenda-recepcao@teste.invalid
export E2E_AGENDA_SENHA="$SENHA"

cd "$RAIZ"
# só o relatório em lista: o HTML guarda os passos com os valores digitados (a senha)
# shellcheck disable=SC2086
$PW test tests/e2e/agenda-expediente.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o conjunto exato, cancelados inclusive: 3 por dia na loja com horário (07:00,
# 14:00, 21:00) nos dias 1 e 2, 10:00 no dia 3 (dia fechado, pela Semana), nada mais em nenhuma das duas lojas (nem às 07:30 nem às 21:30,
# os dois "Voltar")
gravados=$(psql_db <<'SQL'
SELECT coalesce(string_agg(to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI')
                             || '@' || s.slug || ':' || a.status, ',' ORDER BY a.starts_at, s.slug), '')
  FROM public.appointments a
  JOIN public.shops s ON s.id = a.shop_id
 WHERE a.shop_id IN ('e2a00000-0000-4000-8000-0000000000a0', 'e2a00000-0000-4000-8000-0000000000b0');
SQL
)
esperado=""
for d in "$DIA1" "$DIA2"; do
  for h in 07:00 14:00 21:00; do
    esperado="${esperado:+$esperado,}$d $h@e2e-agenda-com-horario:confirmed"
  done
done
esperado="$esperado,$DIA3 10:00@e2e-agenda-com-horario:confirmed"
if [ "$gravados" != "$esperado" ]; then
  echo "agendamentos gravados diferentes do esperado" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $gravados" >&2
  exit 1
fi

echo "e2e da agenda ok: 7 encaixes confirmados gravados; os Voltar e a loja sem horário não gravaram nada"
