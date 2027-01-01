#!/usr/bin/env bash
# e2e das passkeys (R111) contra um banco LOCAL. Nunca contra produção.
#
#   E2E_BASE_URL=http://localhost:3111 E2E_SUPABASE_URL=http://127.0.0.1:8100 \
#     bash scripts/e2e/passkeys-banco-local.sh
#
# 1. recusa app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. cria o cliente da fixture tests/e2e/fixtures/passkeys-cliente.sql (senha
#    sorteada NO BANCO, lida da saída para uma variável, nunca impressa);
# 3. sobe o receptor SMTP de teste (scripts/e2e/smtp-de-teste.mjs) como
#    "supabase-mail" na rede do Supabase local, para o GoTrue entregar o código
#    do cadastro (o spec lê o código pela porta 127.0.0.1:3112), e o derruba no fim;
#    com E2E_MAILPIT_URL (o CI: o coletor de e-mails que a CLI do Supabase já sobe)
#    nada disso é preciso, e o spec lê o código dele;
# 4. roda tests/e2e/passkeys.spec.ts (390 px, autenticador virtual do Chromium): cria
#    a chave com o código do e-mail, entra com ela, liga o segundo fator, usa os
#    códigos de recuperação, remove a chave e confere que ela deixa de entrar;
# 5. confere no banco que a conta terminou sem passkey e apaga o cliente (a
#    passkey e os desafios saem em cascata), inclusive se o teste falhar.
# O app tem de ter WEBAUTHN_ORIGIN igual a E2E_BASE_URL e WEBAUTHN_RP_ID=localhost,
# e RESEND_API_KEY vazio (o aviso de passkey nova não sai do PC no teste).
# O GoTrue local tem de buscar o modelo do e-mail no receptor:
#   GOTRUE_MAILER_TEMPLATES_MAGIC_LINK=http://supabase-mail:8025/modelos/link-magico.html
# (o modelo padrão só traz o link, sem o código; ver brizu-local/LEIA-ME.md).
set -euo pipefail

: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
DB="${SUPABASE_DB_CONTAINER:-brizu-supabase-db}"
PW="${E2E_PLAYWRIGHT:-npx playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
# caminho que o Docker entende (no Git Bash do Windows, C:/...; no Linux, o mesmo)
RAIZ_DOCKER="$( (cd "$RAIZ" && pwd -W) 2> /dev/null || echo "$RAIZ")"
ID="e2b11100-0000-4000-8000-000000000111"
SMTP="brizu-e2e-smtp"
REDE="${E2E_REDE_SUPABASE:-brizu-local_default}"
AUTH="${E2E_AUTH_CONTAINER:-brizu-supabase-auth}"

psql_db() { docker exec -i "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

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

if [ -z "${E2E_MAILPIT_URL:-}" ]; then
# o receptor só aceita o modelo do Brizu: exige o modelo E o assunto, senão o
# código "não chega" e o erro parece de SMTP
env_auth=$(docker inspect "$AUTH" --format '{{range .Config.Env}}{{println .}}{{end}}')
for esperado in \
  'GOTRUE_MAILER_TEMPLATES_MAGIC_LINK=http://supabase-mail:8025/modelos/link-magico.html' \
  'GOTRUE_MAILER_SUBJECTS_MAGIC_LINK=Seu acesso ao Brizu'; do
  printf '%s\n' "$env_auth" | grep -qxF "$esperado" \
    || { echo "recusado: o GoTrue local não usa o modelo com o código (ver brizu-local/LEIA-ME.md)" >&2; exit 1; }
done
fi

limpar() {
  docker rm -f "$SMTP" > /dev/null 2>&1 || true
  psql_db <<SQL > /dev/null
DELETE FROM public.passkey_challenges WHERE user_id = '$ID';
DELETE FROM auth.users WHERE id = '$ID';
DELETE FROM public.rate_limit_buckets
 WHERE key IN ('passkey:cadastro:$ID', 'passkey:remocao:$ID',
               'passkey:codigo:$ID', 'passkey:conferir:$ID')
    -- o login por passkey é anônimo (balde por IP); sem isto, execuções seguidas esgotam o limite
    OR key LIKE 'passkey:begin:%'
    OR key LIKE 'segundo-fator:%:$ID';
SQL
}
trap limpar EXIT

if [ -z "${E2E_MAILPIT_URL:-}" ]; then
# o receptor só sobe se NENHUM contêiner da rede já responde como supabase-mail
# (um coletor de verdade com o mesmo apelido dividiria a entrega do código)
for c in $(docker network inspect "$REDE" --format '{{range .Containers}}{{.Name}} {{end}}'); do
  apelidos=$(docker inspect "$c" --format "{{with index .NetworkSettings.Networks \"$REDE\"}}{{.Aliases}} {{.DNSNames}}{{end}}")
  if [ "$c" = "$SMTP" ] || echo "$apelidos" | grep -qw "supabase-mail"; then
    echo "recusado: $c já responde como supabase-mail na rede $REDE" >&2; exit 1
  fi
done
docker run -d --rm --name "$SMTP" --network "$REDE" --network-alias supabase-mail \
  -p 127.0.0.1:3112:8025 -v "$RAIZ_DOCKER/scripts/e2e/smtp-de-teste.mjs:/smtp.mjs:ro" \
  -v "$RAIZ_DOCKER/supabase/templates:/modelos:ro" \
  node:22.23.2-bookworm-slim node /smtp.mjs > /dev/null
export E2E_SMTP_URL=http://127.0.0.1:3112
fi

# o trecho comum do login por senha, na MESMA conexão, antes da fixture
SENHA=$(cat "$RAIZ/tests/e2e/fixtures/login-por-senha.sql" "$RAIZ/tests/e2e/fixtures/passkeys-cliente.sql" \
  | psql_db | tail -1)
[[ "$SENHA" =~ ^[0-9a-f]{48}$ ]] || { echo "a fixture não devolveu a senha esperada" >&2; exit 1; }
export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local
export E2E_PASSKEYS_EMAIL="e2e-passkeys-cliente@teste.invalid"
export E2E_PASSKEYS_SENHA="$SENHA"

# só o relatório em lista: o HTML guardaria os valores digitados (a senha)
$PW test tests/e2e/passkeys.spec.ts --project=desktop-chromium --reporter=list

restam=$(psql_db -c "SELECT count(*) FROM public.user_passkeys WHERE user_id = '$ID'")
[ "$restam" = "0" ] || { echo "a conta terminou com $restam passkey(s)" >&2; exit 1; }
echo "e2e das passkeys ok"
