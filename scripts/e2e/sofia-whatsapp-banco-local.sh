#!/usr/bin/env bash
# e2e da Sofia no WhatsApp (I1, F3b) contra um banco LOCAL: o do PC ou o descartável do
# CI (job banco-descartavel). Nunca contra produção, nunca contra o WhatsApp nem contra
# um provedor de IA de verdade: a loja aponta para a Evolution SIMULADA e o app, para a
# IA SIMULADA (válvula SOFIA_IA_SIMULADA, src/lib/config/ambiente.server.ts).
#
#   E2E_BASE_URL=http://127.0.0.1:3100 E2E_SUPABASE_URL=http://127.0.0.1:54321 \
#     bash scripts/e2e/sofia-whatsapp-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. aplica tests/e2e/fixtures/sofia-whatsapp.sql (IDs fixos e17f0000-…; recusa se já
#    existirem): loja com a resposta automática da Sofia ligada, instância simulada
#    "dz23_e17f00000000400080000000" e o segredo do webhook DESTA execução (gerado aqui, passado ao psql pela
#    entrada padrão e ao spec pelo ambiente, mascarado no log do CI);
# 3. roda tests/e2e/sofia-whatsapp.spec.ts (desktop; só API): (a) caminho feliz, (b) a
#    mesma mensagem duas vezes, (c) segredo errado ou ausente, (d) IA fora do ar e
#    (e) pedido de atendente;
# 4. confere no BANCO, por caso e por telefone, o estado exato (conversas, mensagens
#    de entrada e de saída, itens da fila da Sofia e seus estados) e os registros de
#    webhook não autorizado;
# 5. remove tudo pelos IDs fixos (scripts/e2e/remover-sofia-whatsapp.sql), no PC e no CI,
#    mesmo se o teste falhar; só remove a loja com o token desta execução; a falha da
#    remoção não é engolida.
#
# Variáveis (obrigatórias): E2E_BASE_URL, E2E_SUPABASE_URL (o VITE_SUPABASE_URL do app),
# CRON_SECRET (o do app), EVOLUTION_SIMULADA_LOG (o arquivo da Evolution simulada que o
# app usa) e IA_SIMULADA_LOG (o arquivo da IA simulada que o app usa).
# Opcionais: IA_SIMULADA_PORTA (padrão 4030), SUPABASE_DB_CONTAINER (padrão
# brizu-supabase-db), E2E_PLAYWRIGHT (padrão "npx playwright"). Uma execução por vez.
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${CRON_SECRET:?CRON_SECRET é obrigatória (a rota da fila da Sofia pede o segredo do cron)}"
: "${EVOLUTION_SIMULADA_LOG:?EVOLUTION_SIMULADA_LOG é obrigatória (o registro da Evolution simulada)}"
: "${IA_SIMULADA_LOG:?IA_SIMULADA_LOG é obrigatória (o registro da IA simulada)}"
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
PORTA_IA="${IA_SIMULADA_PORTA:-4030}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
LOJA='e17f0000-0000-4000-8000-0000000000a0'
# a trava ÚNICA de quem grava no banco local (a do test-db-local): sem ela, este
# roteiro se roda de novo sob ela; com a marca, confere no banco que a sessão
# dona está viva e a segura (scripts/db/segurar-trava-do-banco.sh)
if [ -z "${BRIZU_TRAVA_DO_BANCO:-}" ]; then
  exec env BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" -- bash "$0" "$@"
fi
BRIZU_TRAVA_CHAVE=brizu-test-db-local sh "$RAIZ/scripts/db/segurar-trava-do-banco.sh" --conferir || exit 1
TRAVA="${TMPDIR:-/tmp}/brizu-e2e-sofia-whatsapp.trava"
mkdir "$TRAVA" 2> /dev/null || {
  echo "recusado: outra execução do e2e da Sofia em andamento ($TRAVA)" >&2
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

# as duas simuladas no ar (a do CI as sobe antes do app; no PC, suba as duas)
curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:4010/health \
  || { echo "recusado: a Evolution simulada não responde em 127.0.0.1:4010" >&2; exit 1; }
curl -fsS --max-time 3 -o /dev/null "http://127.0.0.1:$PORTA_IA/health" \
  || { echo "recusado: a IA simulada não responde em 127.0.0.1:$PORTA_IA" >&2; exit 1; }

# a rota da fila da Sofia é global (reivindica itens de qualquer loja): só roda com a fila
# livre de itens de outras lojas, senão o teste responderia mensagens que não são dele
outros=$(psql_db -v loja="$LOJA" <<'SQL'
SELECT count(*) FROM public.sofia_dispatch_outbox
 WHERE shop_id <> :'loja' AND status IN ('pending', 'retry', 'processing');
SQL
)
[ "$outros" = "0" ] || { echo "recusado: $outros item(ns) da fila da Sofia de outras lojas ainda abertos; a rota global os processaria" >&2; exit 1; }

TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
[[ "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "token da execução inválido" >&2; exit 1; }
# o segredo do webhook desta execução: nunca em argumento de processo nem em log
SEGREDO="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')"
[[ "$SEGREDO" =~ ^[0-9a-f]{48}$ ]] || { echo "segredo do webhook inválido" >&2; exit 1; }
# no CI o segredo é mascarado no log; fora dele o comando não é impresso
[ "${GITHUB_ACTIONS:-}" = "true" ] && echo "::add-mask::$SEGREDO"

# um telefone por caso e por execução, com DDD 23: válido no formato, inexistente no
# Brasil. Mesmo com o app apontado por engano para uma Evolution real, nada chega a
# pessoa nenhuma (e a instância "dz23_e17f00000000400080000000" da fixture só existe na simulada).
telefone() { printf '2397%s' "$(node -e 'process.stdout.write(String(require("crypto").randomInt(1000000, 9999999)))')"; }
TEL_FELIZ="$(telefone)"
TEL_DUPLICADA="$(telefone)"
TEL_SEGREDO="$(telefone)"
TEL_FORA_DO_AR="$(telefone)"
TEL_ATENDENTE="$(telefone)"
[ "$(printf '%s\n' "$TEL_FELIZ" "$TEL_DUPLICADA" "$TEL_SEGREDO" "$TEL_FORA_DO_AR" "$TEL_ATENDENTE" | sort -u | wc -l | tr -d ' ')" = "5" ] \
  || { echo "telefones repetidos; rode de novo" >&2; exit 1; }

# a remoção roda desde o momento em que a fixture PODE ter entrado (TENTOU=1),
# mesmo que a resposta dela se perca depois do commit; só apaga o que é DESTA execução
TENTOU=0
limpar() {
  local status=$?
  if [ "$TENTOU" = "1" ]; then
    if ! { printf "\\set e2e_dono '%s'\n" "$TOKEN"; cat "$RAIZ/scripts/e2e/remover-sofia-whatsapp.sql"; } | psql_db; then
      echo "ERRO: os dados do e2e da Sofia ficaram no banco; remova com scripts/e2e/remover-sofia-whatsapp.sql" >&2
      status=1
    fi
  fi
  rmdir "$TRAVA" 2> /dev/null || true
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT TERM

TENTOU=1
{
  printf "\\set e2e_token '%s'\n" "$TOKEN"
  printf "\\set webhook_segredo '%s'\n" "$SEGREDO"
  cat "$RAIZ/tests/e2e/fixtures/sofia-whatsapp.sql"
} | psql_db

export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_SOFIA_TOKEN="$TOKEN" E2E_SOFIA_SEGREDO="$SEGREDO"
export E2E_SOFIA_TEL_FELIZ="$TEL_FELIZ" E2E_SOFIA_TEL_DUPLICADA="$TEL_DUPLICADA" E2E_SOFIA_TEL_SEGREDO="$TEL_SEGREDO"
export E2E_SOFIA_TEL_FORA_DO_AR="$TEL_FORA_DO_AR" E2E_SOFIA_TEL_ATENDENTE="$TEL_ATENDENTE" IA_SIMULADA_PORTA="$PORTA_IA"
export E2E_BASE_URL E2E_SUPABASE_URL CRON_SECRET EVOLUTION_SIMULADA_LOG IA_SIMULADA_LOG

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/sofia-whatsapp.spec.ts --project=desktop-chromium --retries=0 --reporter=list

# o estado no BANCO de cada caso (por telefone, na loja da fixture):
#   conversas | mensagens de entrada | respostas 'sent' com o id da Evolution e o texto
#   esperado do caso (padrão LIKE) | itens da fila da Sofia | itens 'succeeded'
retrato() {
  psql_db -v tel="$1" -v loja="$LOJA" -v padrao="$2" <<'SQL'
SELECT (SELECT count(*) FROM public.whatsapp_conversations c
         WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel')) = :'tel')
  || '|' || (SELECT count(*) FROM public.whatsapp_messages m
               JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
              WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel')) = :'tel'
                AND m.direction = 'inbound')
  || '|' || (SELECT count(*) FROM public.whatsapp_messages m
               JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
              WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel')) = :'tel'
                AND m.direction = 'outbound' AND m.status = 'sent'
                AND m.external_id IS NOT NULL AND m.body LIKE :'padrao')
  || '|' || (SELECT count(*) FROM public.sofia_dispatch_outbox o
               JOIN public.whatsapp_conversations c ON c.id = o.conversation_id
              WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel')) = :'tel')
  || '|' || (SELECT count(*) FROM public.sofia_dispatch_outbox o
               JOIN public.whatsapp_conversations c ON c.id = o.conversation_id
              WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel')) = :'tel'
                AND o.status = 'succeeded');
SQL
}
erros=0
confere() {
  local caso="$1" tel="$2" esperado="$3" padrao="${4:-%Resposta simulada da Sofia%}" obtido
  obtido=$(retrato "$tel" "$padrao")
  if [ "$obtido" != "$esperado" ]; then
    echo "caso ($caso): banco diferente do esperado: conversas|entradas|respostas|fila|fila concluída = $obtido (esperado $esperado)" >&2
    erros=1
  fi
}
confere "a) caminho feliz" "$TEL_FELIZ" "1|1|1|1|1"
confere "b) mesma mensagem duas vezes" "$TEL_DUPLICADA" "1|1|1|1|1"
confere "c) segredo errado ou ausente" "$TEL_SEGREDO" "0|0|0|0|0"
# (d) a IA caiu: o cliente recebeu o aviso de instabilidade (e não uma resposta da IA), a
# fila concluiu o item e o registro da Sofia marca a falha da IA
confere "d) IA fora do ar" "$TEL_FORA_DO_AR" "1|1|1|1|1" "%instabilidade no sistema%"
# (e) pedido de atendente: a confirmação saiu do webhook, nada entrou na fila da Sofia
confere "e) pedido de atendente" "$TEL_ATENDENTE" "1|1|1|0|0" "%já estou chamando alguém%"
extras=$(psql_db -v loja="$LOJA" -v tel_d="$TEL_FORA_DO_AR" -v tel_e="$TEL_ATENDENTE" <<'SQL'
SELECT (SELECT count(*) FROM public.whatsapp_message_logs l
          JOIN public.whatsapp_conversations c ON c.id = l.conversation_id
         WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel_d')) = :'tel_d'
           AND l.kind = 'sofia:ai_generated' AND l.payload->>'ai_failed' = 'true')
  || '|' || (SELECT count(*) FROM public.whatsapp_conversations c
              WHERE c.shop_id = :'loja' AND right(c.phone, length(:'tel_e')) = :'tel_e'
                AND c.human_requested IS TRUE AND c.ai_paused_until > now())
  || '|' || (SELECT count(*) FROM public.platform_notifications n
               JOIN public.whatsapp_conversations c ON c.id::text = n.metadata->>'conversation_id'
              WHERE n.source_shop_id = :'loja' AND n.kind = 'whatsapp.human_handoff'
                AND right(c.phone, length(:'tel_e')) = :'tel_e');
SQL
)
# (d) 1 registro de IA que falhou; (e) a conversa pedida à equipe e a IA pausada, e 1 aviso
if [ "$extras" != "1|1|1" ]; then
  echo "casos (d) e (e): registro da IA que falhou | conversa na equipe | avisos de atendente = $extras (esperado 1|1|1)" >&2
  erros=1
fi

# o segredo errado do caso (c) foi anotado UMA vez (a chamada sem segredo é recusada antes)
recusados=$(psql_db -v loja="$LOJA" <<'SQL'
SELECT count(*) FROM public.whatsapp_message_logs
 WHERE shop_id = :'loja' AND kind = 'webhook:unauthorized';
SQL
)
if [ "$recusados" != "1" ]; then
  echo "caso (c): registros de webhook não autorizado = $recusados (esperado 1)" >&2
  erros=1
fi
[ "$erros" = "0" ] || exit 1

echo "e2e da Sofia ok: uma resposta no caminho feliz, uma só na mensagem repetida, nada gravado nem respondido com o segredo errado, aviso de instabilidade com a IA fora do ar e conversa passada à equipe no pedido de atendente (tudo conferido no banco)"
