#!/bin/sh
# Roda tests/integration/google-oauth-tokens-banco-local.test.ts contra o
# Supabase LOCAL (contêineres brizu-supabase-db e brizu-app-dev).
#  - Antes de tocar em QUALQUER coisa: o banco precisa ter as DUAS marcas de
#    banco local (tabela private.ambiente_local e app.ambiente=local, a mesma
#    guarda do scripts/test-db-local.mjs) e o endereço do Supabase que o app
#    usa precisa ser localhost/127.0.0.1. Produção não tem as marcas.
#  - Uma execução por vez: a trava de sessão 'test-oauth-tokens-local' no banco
#    fica presa por uma conexão de fundo do começo ao fim.
#  - Amarra o app a ESTE banco: grava no Vault um segredo de prova
#    (brizu_teste_oauth_local_<número>) com um número aleatório desta execução e passa
#    o número ao teste, que só roda se ler o mesmo valor pelo Supabase que o
#    app usa (outro banco não tem o segredo). Definir a variável à mão não
#    basta.
#  - A chave mestra QUEST_TOKEN_ENCRYPTION_KEY precisa estar no Vault para a
#    cifra ser a de produção. Se faltar, o roteiro cria uma SINTÉTICA aleatória
#    (nunca impressa). No fim apaga, pelo id, só o que ele criou.
#  - O teste roda no contêiner do app, na fila do CI (flock), com só o endereço
#    e a chave de serviço do Supabase local lidos do .env.local do contêiner
#    (nada é impresso nem gravado). Falha se o teste não tiver rodado de fato.
# Rodar: sh scripts/test-oauth-tokens-local.sh
set -eu
DB="docker exec -i brizu-supabase-db psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
APP=brizu-app-dev
NOME=QUEST_TOKEN_ENCRYPTION_KEY
LER_ENV='cd /app
  export SUPABASE_URL="$(grep -E "^SUPABASE_URL=" .env.local | head -1 | cut -d= -f2- | tr -d "\r\"")"
  export SUPABASE_SERVICE_ROLE_KEY="$(grep -E "^SUPABASE_SERVICE_ROLE_KEY=" .env.local | head -1 | cut -d= -f2- | tr -d "\r\"")"
  case "$SUPABASE_URL" in http://localhost:[0-9]*|http://127.0.0.1:[0-9]*) ;;
    *) echo "RECUSADO: SUPABASE_URL do contêiner não é local"; exit 1;; esac'

GUARDA=$($DB -c "select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
  exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
          where d.datname = current_database() and 'app.ambiente=local' = any(s.setconfig))::text" 2>/dev/null || echo erro)
[ "$GUARDA" = "true|true" ] || { echo "RECUSADO: o banco não tem as duas marcas de banco local"; exit 1; }
MSYS_NO_PATHCONV=1 docker exec "$APP" sh -c "$LER_ENV" \
  || { echo "RECUSADO: o app não aponta para o Supabase local"; exit 1; }

CRIADA=""
PROVA=""
PT=""
SAIDA=$(mktemp)
limpar() {
  ST=$?
  [ -z "$PROVA" ] || $DB -c "delete from vault.secrets where id = '$PROVA'" >/dev/null \
    || { echo "FALHOU: o segredo de prova não saiu do Vault"; ST=1; }
  [ -z "$CRIADA" ] || $DB -c "delete from vault.secrets where id = '$CRIADA'" >/dev/null \
    || { echo "FALHOU: a chave sintética não saiu do Vault"; ST=1; }
  # solta a trava encerrando a sessão de fundo NO BANCO (matar o cliente do
  # docker exec não derruba o psql dentro do contêiner)
  if [ -n "$PT" ]; then
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity
             where application_name = 'test-oauth-tokens-local' and pid <> pg_backend_pid()" >/dev/null 2>&1 || true
    kill "$PT" 2>/dev/null || true
  fi
  rm -f "$SAIDA"
  exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

# trava desta prova: uma conexão de fundo a segura até o fim
printf "SELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('test-oauth-tokens-local', 0));\n" \
  | docker exec -i -e PGAPPNAME=test-oauth-tokens-local brizu-supabase-db psql -X -U postgres -d postgres -At >/dev/null 2>&1 &
PT=$!
N=0
for _ in $(seq 1 40); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name = 'test-oauth-tokens-local' and wait_event = 'PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento"; PT=""; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui a trava da prova"; exit 1; }

if [ "$($DB -c "select count(*) from vault.secrets where name = '$NOME'")" = "0" ]; then
  CRIADA=$($DB -c "select vault.create_secret(md5(random()::text) || md5(random()::text), '$NOME',
            'sintetica: test-oauth-tokens-local')" | head -1)
  [ -n "$CRIADA" ] || { echo "FALHOU: não criei a chave sintética"; exit 1; }
fi
NONCE=$($DB -c "select md5(random()::text || clock_timestamp()::text)")
PROVA=$($DB -c "select vault.create_secret('$NONCE', 'brizu_teste_oauth_local_$NONCE', 'prova: test-oauth-tokens-local')" | head -1)
[ -n "$PROVA" ] || { echo "FALHOU: não gravei o segredo de prova"; exit 1; }

MSYS_NO_PATHCONV=1 docker exec -e "BRIZU_TESTE_BANCO_LOCAL=$NONCE" "$APP" flock /tmp/brizu-ci.lock sh -c "$LER_ENV
  npx vitest run --reporter=verbose tests/integration/google-oauth-tokens-banco-local.test.ts" >"$SAIDA" 2>&1 || FALHOU=1
# nunca mostra token, nem os sintéticos: mascara antes de imprimir
sed -E 's#ya29\.[A-Za-z0-9._-]+#ya29.***#g; s#1//[A-Za-z0-9._-]+#1//***#g; s#cab\.[A-Za-z0-9+/=]+\.ass#cab.***.ass#g' "$SAIDA"
[ -z "${FALHOU:-}" ] || exit 1
# o teste precisa ter RODADO (um pulo também sai verde)
tr -d '\033' <"$SAIDA" | sed 's/\[[0-9;]*m//g' | grep -qE "✓ .*grava só o envelope cifrado" \
  || { echo "FALHOU: o teste dos tokens não rodou de fato"; exit 1; }
