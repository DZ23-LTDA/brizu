#!/usr/bin/env bash
# Remove do banco LOCAL o e2e da mídia do Atendimento (fixture
# tests/e2e/fixtures/atendimento-midia.sql e o que o spec gravou), na ordem certa:
#   1. os arquivos, pela API do Storage (apagar só a linha de storage.objects
#      deixaria os bytes órfãos), e só os de conversa VALIDADA como da fixture:
#      ID fixo e2410000-…, telefone fictício da fixture, nome de contato da
#      fixture (com o token da execução, se E2E_BOOK_TOKEN vier) e o caminho
#      <loja da conversa>/<conversa>/…; qualquer outro objeto nesses IDs recusa;
#   2. as linhas, por scripts/e2e/remover-atendimento-midia.sql (que recusa se
#      ainda houver arquivo no Storage).
# Roda no fim do e2e (scripts/e2e/agendamento-banco-local.sh) e é o comando de
# recuperação de uma execução interrompida:
#
#   E2E_SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=<chave local> \
#     bash scripts/e2e/remover-atendimento-midia.sh
#
# A chave de serviço é a do Supabase LOCAL e vai pelo ambiente (nunca argumento
# nem log); só é exigida se houver arquivo a remover.
set -euo pipefail

: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
TOKEN="${E2E_BOOK_TOKEN:-}"
psql_db() { docker exec -i "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

node -e '
  const u = new URL(process.argv[1]);
  const ok = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    && u.username === "" && u.password === "";
  if (!ok) { console.error("recusado: " + process.argv[1] + " não é loopback"); process.exit(1); }
' "$E2E_SUPABASE_URL"
[[ -z "$TOKEN" || "$TOKEN" =~ ^[0-9a-f]{12}$ ]] || { echo "recusado: E2E_BOOK_TOKEN inválido" >&2; exit 1; }

# a lista vem do banco já validada; um objeto nos IDs da fixture que não passa na
# validação (conversa alheia, caminho de outra loja) recusa tudo, nada é apagado
lista=$(psql_db -v token="$TOKEN" <<'SQL'
SELECT CASE
  WHEN to_regclass('private.ambiente_local') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                        JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                       WHERE d.datname = current_database() AND s.setrole = 0
                         AND 'app.ambiente=local' = ANY (s.setconfig))
    THEN 'RECUSA:banco sem as marcas de banco local'
  WHEN EXISTS (
    SELECT 1 FROM storage.objects o
     WHERE o.bucket_id = 'whatsapp-media'
       AND split_part(o.name, '/', 2) IN ('e2410000-0000-4000-8000-0000000000c1',
                                          'e2410000-0000-4000-8000-0000000000c2')
       AND NOT EXISTS (
         SELECT 1 FROM public.whatsapp_conversations c
          WHERE c.id::text = split_part(o.name, '/', 2)
            AND c.shop_id::text = split_part(o.name, '/', 1)
            AND c.phone IN ('5511900024101', '5511900024102')
            AND c.contact_name ~ '^Mídia e2e (desktop|celular) [0-9a-f]{12}$'
            AND (:'token' = '' OR c.contact_name LIKE '% ' || :'token')))
    THEN 'RECUSA:há arquivo nos IDs da fixture que não é de uma conversa da fixture'
  ELSE coalesce((SELECT string_agg(o.name, E'\n' ORDER BY o.name) FROM storage.objects o
                  WHERE o.bucket_id = 'whatsapp-media'
                    AND split_part(o.name, '/', 2) IN ('e2410000-0000-4000-8000-0000000000c1',
                                                       'e2410000-0000-4000-8000-0000000000c2')), '')
END;
SQL
)
case "$lista" in RECUSA:*) echo "recusado: ${lista#RECUSA:}; nada apagado" >&2; exit 1 ;; esac

if [ -n "$lista" ]; then
  : "${SUPABASE_SERVICE_ROLE_KEY:?há arquivos do e2e da mídia no Storage: SUPABASE_SERVICE_ROLE_KEY (local) é obrigatória}"
  NOMES="$lista" node -e '
    const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const nomes = process.env.NOMES.split("\n").filter(Boolean);
    const url = new URL("/storage/v1/object/whatsapp-media", process.env.E2E_SUPABASE_URL);
    fetch(url, {
      method: "DELETE",
      headers: { apikey: chave, authorization: `Bearer ${chave}`, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: nomes }),
    }).then(async (r) => {
      if (!r.ok) { console.error("o Storage recusou a remoção: " + r.status); process.exit(1); }
      const apagados = await r.json();
      if (!Array.isArray(apagados) || apagados.length !== nomes.length) {
        console.error("o Storage apagou " + (Array.isArray(apagados) ? apagados.length : "?") + " de " + nomes.length);
        process.exit(1);
      }
    }, (e) => { console.error("o Storage não respondeu: " + e.message); process.exit(1); });
  '
fi

psql_db < "$RAIZ/scripts/e2e/remover-atendimento-midia.sql" > /dev/null
echo "limpo: e2e da mídia"
