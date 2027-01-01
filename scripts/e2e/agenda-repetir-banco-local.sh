#!/usr/bin/env bash
# e2e da tela "Repetir" da Agenda (R021, fatia 4) contra um banco LOCAL: o do PC
# ou o descartável do CI (job banco-descartavel). Nunca contra produção.
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/agenda-repetir-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/agenda-repetir.sql (IDs fixos e2470000-…; recusa se
#    já existirem). A senha da dona e da recepção é sorteada NO BANCO e lida da
#    saída da fixture para uma variável: nunca vai para o Git, argumento de
#    processo nem log. O token da execução vai no nome da loja;
# 3. roda tests/e2e/agenda-repetir.spec.ts (a dona no desktop 1280, a recepção no
#    celular 390);
# 4. confere no banco o conjunto EXATO: as repetições de cada série (desktop: + 7
#    e + 21 com o Google confirmado; celular: só + 7, o Google sem confirmar),
#    nada no feriado (+ 14) e, no + 28, só os atendimentos que já estavam lá; os
#    dois atendimentos de origem marcados como série; UM push
#    APPOINTMENT_SERIES_CREATED por série e nenhum push por repetição;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-agenda-repetir.sql), no PC e
#    no CI, mesmo se o teste falhar ou a resposta da fixture se perder depois do
#    commit; só remove a loja com o token desta execução; falha da remoção não é
#    engolida.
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
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão dona
# está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-agenda-repetir.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e do Repetir em andamento ($TRAVA)" >&2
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
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-agenda-repetir.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e do Repetir ficaram no banco; remova com scripts/e2e/remover-agenda-repetir.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

# o dia-alvo calculado UMA vez (hoje + 2 no fuso da loja): fixture, spec e
# conferência usam o mesmo, mesmo que a execução cruze a meia-noite
DIA=$(psql_db -c "SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2)::text")
[[ "$DIA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "data-alvo inválida: $DIA" >&2; exit 1; }

TENTOU=1
SENHA=$({
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set e2e_dia '%s'\n" "$DIA"
  # o trecho comum do login por senha, na MESMA conexão, antes da fixture
  cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql"
  cat "$RAIZ/tests/e2e/fixtures/agenda-repetir.sql"
} | psql_db)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_REPETIR_TOKEN="$TOKEN" E2E_REPETIR_DIA="$DIA"
export E2E_REPETIR_DONA_EMAIL=e2e-repetir-dona@teste.invalid
export E2E_REPETIR_RECEPCAO_EMAIL=e2e-repetir-recepcao@teste.invalid
export E2E_REPETIR_SENHA="$SENHA"

cd "$RAIZ"
# só o relatório em lista: o HTML guarda os passos com os valores digitados (a senha)
# shellcheck disable=SC2086
$PW test tests/e2e/agenda-repetir.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o conjunto exato da loja, cancelados inclusive: horário local, cliente, a origem
# (pai) de cada repetição e o estado
gravados=$(psql_db <<'SQL'
SELECT coalesce(string_agg(to_char(a.starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI')
                             || ' ' || CASE WHEN a.client_id = 'e2470000-0000-4000-8000-0000000000a4'
                                            THEN 'outro' ELSE 'cliente' END
                             || ' ' || coalesce(right(a.recurrence_parent_id::text, 2), '--')
                             || ' ' || a.status, ',' ORDER BY a.starts_at, a.client_id), '')
  FROM public.appointments a
 WHERE a.shop_id = 'e2470000-0000-4000-8000-0000000000a0';
SQL
)
d() { psql_db -c "SELECT ('$DIA'::date + $1)::text"; }
D7=$(d 7); D21=$(d 21); D28=$(d 28)
esperado="$DIA 10:00 cliente -- confirmed,$DIA 15:00 cliente -- confirmed"
esperado="$esperado,$D7 10:00 cliente c1 confirmed,$D7 15:00 cliente c2 confirmed"
esperado="$esperado,$D21 10:00 cliente c1 confirmed"
esperado="$esperado,$D28 10:00 outro -- confirmed,$D28 15:00 outro -- confirmed"
if [ "$gravados" != "$esperado" ]; then
  echo "agendamentos gravados diferentes do esperado" >&2
  echo "  esperado: $esperado" >&2
  echo "  gravado:  $gravados" >&2
  exit 1
fi

# as duas origens marcadas como série; UM push da série por origem (com a
# quantidade criada) e nenhum push por repetição
avisos=$(psql_db <<'SQL'
SELECT string_agg(x, ',' ORDER BY x) FROM (
  SELECT 'regra ' || right(a.id::text, 2) || ' ' || coalesce(a.recurrence_rule, '-') AS x
    FROM public.appointments a
   WHERE a.id IN ('e2470000-0000-4000-8000-0000000000c1', 'e2470000-0000-4000-8000-0000000000c2')
  UNION ALL
  SELECT 'serie ' || right(o.aggregate_id::text, 2) || ' ' || count(*) || ' criadas ' || string_agg(o.payload ->> 'criadas', '/')
    FROM public.outbox_events o
   WHERE o.tenant_id = 'e2470000-0000-4000-8000-0000000000a0'
     AND o.channel = 'push' AND o.event_type = 'APPOINTMENT_SERIES_CREATED'
   GROUP BY o.aggregate_id
  UNION ALL
  SELECT 'push por repeticao ' || count(*)
    FROM public.outbox_events o
    JOIN public.appointments a ON a.id = o.aggregate_id
   WHERE a.shop_id = 'e2470000-0000-4000-8000-0000000000a0'
     AND a.recurrence_parent_id IS NOT NULL AND o.channel = 'push'
) s;
SQL
)
esperado_avisos="push por repeticao 0,regra c1 FREQ=WEEKLY;COUNT=4,regra c2 FREQ=WEEKLY;COUNT=4,serie c1 1 criadas 2,serie c2 1 criadas 1"
if [ "$avisos" != "$esperado_avisos" ]; then
  echo "série ou avisos diferentes do esperado" >&2
  echo "  esperado: $esperado_avisos" >&2
  echo "  gravado:  $avisos" >&2
  exit 1
fi

echo "e2e do Repetir ok: 3 repetições nas datas certas, nada no feriado nem no horário ocupado, um push por série"
