#!/bin/sh
# Ensaio no banco DESCARTÁVEL, o mesmo método para todas as sessões.
#
# Sobe um contêiner novo da imagem de banco que o PC já usa (a do contêiner
# brizu-supabase-db, sem baixar nada), cria o banco do zero como o CI faz
# (.github/actions/banco-descartavel-pronto): segredos de teste no Vault, TODAS as
# migrações pelo psql como o dono postgres, as marcas de banco local e a semente
# mínima. Depois roda o scripts/test-db-local.mjs apontado para ele, que traz sozinho
# a lista de arquivos, o usuário de cada um, o PGOPTIONS e as exclusões (nada é
# copiado aqui). O contêiner é apagado ao final, inclusive quando algo falha.
#
# Uso:  sh scripts/db/ensaio-descartavel.sh [filtro-do-test-db-local]
# Variáveis: ENSAIO_IMAGEM (imagem; sem ela, a do brizu-supabase-db)
#            ENSAIO_SEM_SH=1 (só os .sql; saída de emergência)
#            ENSAIO_MANTER=1 (não apaga o contêiner; para depurar, apague depois)
#            ENSAIO_ATE=<versão> (14 dígitos; exige ENSAIO_MANTER=1): só as migrações
#              até essa versão, inclusive, e as marcas de banco local; sem semente e
#              sem verificações. É a base do scripts/db/ensaio-reversao.sh, que roda
#              depois as migrações seguintes e os rollbacks delas no contêiner mantido.
#            ENSAIO_PROVA_COM_AUTH=<arquivo .sh do repositório>: no lugar do test-db-local,
#              deixa o Auth no ar (a mesma imagem, conta e senha só sintéticas, sem e-mail) e
#              roda esse arquivo. Ele recebe BRIZU_DB_CONTAINER e BRIZU_AUTH_CONTAINER e fala com
#              o Auth pela rede do banco: docker exec "$BRIZU_DB_CONTAINER" curl http://127.0.0.1:9999
#              Os dois contêineres são apagados ao final. Sem a variável, nada disso roda.
#            ENSAIO_AUTH_COM_ENVIO=1 (com a anterior): o Auth pede código por SMS e manda e-mail, só para os
#              servidores falsos que a prova sobe dentro do contêiner (scripts/db/envio-falso-do-ensaio.sh).
#            ENSAIO_AUTH_COM_GANCHO=1 (com as duas): o Auth entrega o e-mail ao Send Email Hook, porta 9996, e não ao SMTP.
#
# Roda também os .sh de concorrência de tests/sql: o nome do contêiner chega a eles por
# BRIZU_DB_CONTAINER (o test-db-local o repassa), então gravam no descartável e nunca
# no banco compartilhado. ENSAIO_SEM_SH=1 (saída de emergência) roda só os .sql.
# Nenhuma porta é publicada no host e o contêiner sobe SEM rede (--network none): o
# acesso é só por docker exec. O caminho do migrador da Storage API (dist/scripts/
# migrate-call.js) é o da imagem local; se uma imagem nova o mudar, o roteiro falha
# com a mensagem do passo, sem seguir.
set -u
export MSYS_NO_PATHCONV=1

RAIZ=$(cd "$(dirname "$0")/../.." && pwd) || exit 1
cd "$RAIZ" || exit 1

# nome com sufixo sorteado: nunca reaproveita (nem apaga) o contêiner de outra rodada
# ENSAIO_SESSAO (opcional, [a-z0-9]{1,16}): prefixo por sessão, para limpezas de fora não pegarem este contêiner
case "${ENSAIO_SESSAO:-}" in
  *[!a-z0-9]*|?????????????????*) echo "FALHA: ENSAIO_SESSAO deve ter só [a-z0-9], até 16 caracteres"; exit 2 ;;
esac
# ENSAIO_ATE (opcional): 14 dígitos, e só com o contêiner mantido (sem ele, o banco
# parcial seria apagado sem uso)
ATE=${ENSAIO_ATE:-}
if [ -n "$ATE" ]; then
  case "$ATE" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
    *) echo "FALHA: ENSAIO_ATE deve ter 14 dígitos (a versão da migração)"; exit 2 ;;
  esac
  [ "${ENSAIO_MANTER:-}" = "1" ] || { echo "FALHA: ENSAIO_ATE exige ENSAIO_MANTER=1"; exit 2; }
  ls supabase/migrations/"$ATE"_*.sql >/dev/null 2>&1 || { echo "FALHA: nenhuma migração $ATE em supabase/migrations"; exit 2; }
fi
PROVA_COM_AUTH=${ENSAIO_PROVA_COM_AUTH:-}
if [ -n "$PROVA_COM_AUTH" ]; then
  case "$PROVA_COM_AUTH" in
    /*|*..*|*:*) echo "FALHA: ENSAIO_PROVA_COM_AUTH deve ser um caminho dentro do repositório"; exit 2 ;;
    *.sh) ;;
    *) echo "FALHA: ENSAIO_PROVA_COM_AUTH deve ser um arquivo .sh"; exit 2 ;;
  esac
  [ -f "$PROVA_COM_AUTH" ] || { echo "FALHA: não existe $PROVA_COM_AUTH"; exit 2; }
  # um atalho (do arquivo ou de uma pasta) levaria a um roteiro de fora do repositório
  if [ -L "$PROVA_COM_AUTH" ]; then echo "FALHA: ENSAIO_PROVA_COM_AUTH não pode ser um atalho"; exit 2; fi
  case "$(cd "$(dirname "$PROVA_COM_AUTH")" && pwd -P)/" in
    "$(pwd -P)"/*) ;;
    *) echo "FALHA: ENSAIO_PROVA_COM_AUTH aponta para fora do repositório"; exit 2 ;;
  esac
  [ -z "$ATE" ] || { echo "FALHA: ENSAIO_PROVA_COM_AUTH pede o banco inteiro; tire ENSAIO_ATE"; exit 2; }
fi
NOME="brizu-ensaio-${ENSAIO_SESSAO:+$ENSAIO_SESSAO-}$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')"
CRIADO=0
NOME_AUTH=""
TMP=""
limpar() {
  # antes do banco, de quem usa a rede; com ENSAIO_MANTER=1 também sai: sozinho ele não serve
  [ -n "$NOME_AUTH" ] && docker rm -f -v "$NOME_AUTH" >/dev/null 2>&1
  if [ "$CRIADO" = "1" ]; then
    if [ "${ENSAIO_MANTER:-}" != "1" ]; then
      docker rm -f -v "$NOME" >/dev/null 2>&1
    else
      echo "contêiner mantido: $NOME (docker rm -f -v $NOME para apagar)"
    fi
  fi
  [ -n "$TMP" ] && rm -rf "$TMP"
}
trap limpar EXIT
trap 'exit 130' HUP INT TERM

TMP=$(mktemp -d)
[ -n "$TMP" ] || exit 1

IMAGEM=${ENSAIO_IMAGEM:-}
if [ -z "$IMAGEM" ]; then
  IMAGEM=$(docker inspect brizu-supabase-db --format '{{.Config.Image}}' 2>/dev/null)
fi
[ -n "$IMAGEM" ] || { echo "FALHA: sem imagem (ENSAIO_IMAGEM ou o contêiner brizu-supabase-db no ar)"; exit 2; }
# nunca baixa imagem: sem ela aqui, o ensaio para
docker image inspect "$IMAGEM" >/dev/null 2>&1 || {
  echo "FALHA: a imagem $IMAGEM não está no PC e este roteiro não baixa imagem"
  exit 2
}

# imagens dos serviços que criam os esquemas auth e storage no CI (o `supabase start`
# deixa o GoTrue e a Storage API migrarem o banco): as mesmas do PC, sem baixar
IMAGEM_AUTH=${ENSAIO_IMAGEM_AUTH:-$(docker inspect brizu-supabase-auth --format '{{.Config.Image}}' 2>/dev/null)}
IMAGEM_STORAGE=${ENSAIO_IMAGEM_STORAGE:-$(docker inspect brizu-supabase-storage --format '{{.Config.Image}}' 2>/dev/null)}
for img in "$IMAGEM_AUTH" "$IMAGEM_STORAGE"; do
  [ -n "$img" ] && docker image inspect "$img" >/dev/null 2>&1 || {
    echo "FALHA: imagem do GoTrue ou da Storage API ausente ($img); este roteiro não baixa imagem"
    exit 2
  }
done

# senhas sorteadas só para este contêiner: ficam em variável de ambiente, nunca em
# argumento nem em log
SENHA=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
SEGREDO_JWT=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
# marca de origem: rótulo com um token sorteado; o test-db-local só roda os .sh se o contêiner
# alvo tiver esse rótulo E o mesmo token vier no ambiente (o nome sozinho não prova a origem)
TOKEN=$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
# sem rede e sem porta: o acesso é só por docker exec (e o GoTrue e a Storage API
# entram na rede VAZIA deste contêiner); a senha vai pelo ambiente, não pelo argv
# --no-healthcheck: a imagem roda um docker exec a cada 2 s para sempre; com dez ensaios abertos isso
# afoga o Docker (docker exec de 15 a 35 s, 25/12). Quem espera o banco é a função pronto
# --init: sem ele o postgres é o processo 1, adota os órfãos dos roteiros rodados por dentro e, quando um
# deles morre por sinal, conclui que perdeu um processo seu e reinicia o banco no meio da prova
POSTGRES_PASSWORD="$SENHA" docker run -d --name "$NOME" --pull=never --network none --init --no-healthcheck \
  --label "brizu.ensaio=$TOKEN" -e POSTGRES_PASSWORD "$IMAGEM" >/dev/null || exit 2
CRIADO=1

# espera o banco ficar de pé de verdade (o servidor reinicia uma vez ao subir)
pronto() {
  docker exec "$NOME" sh -c '
    n=0; t=0
    while [ $t -lt 120 ]; do
      # socket (psql) E porta TCP (GoTrue/Storage conectam por 127.0.0.1:5432, que abre depois do socket)
      if psql -U supabase_admin -d postgres -qAtc "select 1" >/dev/null 2>&1 && pg_isready --host=127.0.0.1 --port=5432 -q; then n=$((n+1)); else n=0; fi
      [ $n -ge 3 ] && exit 0
      t=$((t+1)); sleep 2
    done
    exit 1'
}
pronto || { echo "FALHA: o banco do descartável não ficou pronto"; exit 2; }

# SÓ NO DESCARTÁVEL: o pg_cron não dispara rotina nenhuma. Uma batida no meio de uma prova grava linha que ela não
# criou (a prontidão de uma loja de teste) e reprova a pilha na contagem. As rotinas seguem agendadas e ativas em
# cron.job (as provas do agendamento valem); quem precisa do efeito chama a função. Antes das migrações: vale para
# todo o ensaio, também com ENSAIO_ATE
SEM_DISPARO="FALHA: não consegui desligar o disparo das rotinas agendadas no descartável"
docker exec "$NOME" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q \
  -c "ALTER SYSTEM SET cron.launch_active_jobs = off" -c "SELECT pg_reload_conf()" >/dev/null \
  || { echo "$SEM_DISPARO"; exit 2; }
# o reload é assíncrono: a sessão seguinte ainda pode ler o valor antigo, então confere até 5 vezes
n=0
until [ "$(docker exec "$NOME" psql -U supabase_admin -d postgres -qAtc 'SHOW cron.launch_active_jobs')" = "off" ]; do
  n=$((n + 1))
  [ "$n" -lt 5 ] || { echo "$SEM_DISPARO"; exit 2; }
  sleep 1
done

psql_pg() { docker exec -i "$NOME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

# os esquemas auth e storage nascem dos serviços, não das migrações do repositório:
# o GoTrue e a Storage API migram o banco novo e saem (rede do próprio contêiner,
# sem porta no host)
migrar_auth() {
  GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$SENHA@127.0.0.1:5432/postgres" \
  GOTRUE_JWT_SECRET="$SEGREDO_JWT" \
  docker run --rm --pull=never --network "container:$NOME" \
    -e GOTRUE_DB_DATABASE_URL -e GOTRUE_JWT_SECRET \
    -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_MIGRATIONS_PATH=/usr/local/etc/auth/migrations \
    -e API_EXTERNAL_URL=http://localhost:9999 -e GOTRUE_SITE_URL=http://localhost \
    -e GOTRUE_API_HOST=127.0.0.1 \
    "$IMAGEM_AUTH" auth migrate >"$TMP/gotrue.txt" 2>&1
}
migrar_storage() {
  DATABASE_URL="postgres://supabase_storage_admin:$SENHA@127.0.0.1:5432/postgres" \
  AUTH_JWT_SECRET="$SEGREDO_JWT" \
  docker run --rm --pull=never --network "container:$NOME" \
    -e DATABASE_URL -e AUTH_JWT_SECRET \
    -e ANON_KEY=anon-de-teste -e SERVICE_KEY=service-de-teste -e TENANT_ID=ensaio -e REGION=local \
    -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/tmp/storage -e GLOBAL_S3_BUCKET=ensaio \
    -e STORAGE_PUBLIC_URL=http://localhost -e POSTGREST_URL=http://localhost:3000 \
    -e S3_PROTOCOL_ACCESS_KEY_ID=ensaio -e S3_PROTOCOL_ACCESS_KEY_SECRET=ensaio \
    --entrypoint node "$IMAGEM_STORAGE" dist/scripts/migrate-call.js >"$TMP/storage.txt" 2>&1
}
# máquina carregada: o servidor pode ainda estar reiniciando; até 4 tentativas, 8 s entre elas
tentar() {
  _n=1
  until "$1"; do
    [ "$_n" -ge 4 ] && return 1
    _n=$((_n + 1)); sleep 8
    pronto || return 1
  done
  return 0
}
tentar migrar_auth \
  || { echo "FALHA: o GoTrue não migrou o esquema auth"; tail -3 "$TMP/gotrue.txt" | sed "s/$SENHA/***/g;s/$SEGREDO_JWT/***/g" | cut -c1-200; exit 2; }
tentar migrar_storage \
  || { echo "FALHA: a Storage API não migrou o esquema storage"; tail -3 "$TMP/storage.txt" | sed "s/$SENHA/***/g;s/$SEGREDO_JWT/***/g" | cut -c1-200; exit 2; }
[ -n "$PROVA_COM_AUTH" ] || unset SENHA SEGREDO_JWT

# os segredos das rotinas agendadas (o valor é sorteado DENTRO do Postgres)
psql_pg <<'SQL' || exit 2
SELECT vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'CRON_SECRET');
SELECT vault.create_secret('http://host.docker.internal:3100', 'BARBER_HOOK_BASE_URL');
SQL

# todas as migrações (ou até ENSAIO_ATE, inclusive), em ordem, como o dono postgres,
# parando no primeiro erro
ls supabase/migrations/*.sql 2>/dev/null | LC_ALL=C sort > "$TMP/migracoes.txt"
if [ -n "$ATE" ]; then
  awk -v ate="$ATE" '{ n = $0; sub(/.*\//, "", n); if (substr(n, 1, 14) <= ate) print }' \
    "$TMP/migracoes.txt" > "$TMP/ate.txt" && mv "$TMP/ate.txt" "$TMP/migracoes.txt"
fi
TOTAL=$(wc -l < "$TMP/migracoes.txt")
[ "$TOTAL" -gt 0 ] || { echo "FALHA: nenhuma migração em supabase/migrations"; exit 2; }
# um docker exec só para todas: com o PC cheio, abrir cada um leva de 9 a 19 s, e são mais
# de 200 arquivos. Dentro do contêiner cada arquivo segue com o SEU psql (sessão limpa).
tar -cf - -T "$TMP/migracoes.txt" | docker exec -i "$NOME" sh -c '
  d=$(mktemp -d)
  [ -n "$d" ] && tar -xf - -C "$d" && cd "$d/supabase/migrations" || exit 2
  n=0
  ls | LC_ALL=C sort > "$d/lista"
  while IFS= read -r f; do
    psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < "$f" > "$d/saida" 2>&1 || {
      echo "FALHA: a migração $f não aplicou"
      grep -m3 -E "ERROR|FATAL" "$d/saida"
      exit 2
    }
    n=$((n + 1))
  done < "$d/lista"
  rm -rf "$d"
  echo "aplicadas=$n"' > "$TMP/saida.txt" 2>&1 || { cat "$TMP/saida.txt"; exit 2; }
# a contagem vem de dentro: envio ou saída cortados (Docker caindo) não passam por sucesso
N=$(sed -n 's/^aplicadas=\([0-9][0-9]*\)$/\1/p' "$TMP/saida.txt")
N=${N:-0}
echo "migrações aplicadas: $N de $TOTAL"
[ "$N" -eq "$TOTAL" ] || exit 2

# as duas marcas de banco local (a guarda do test-db-local exige as duas)
psql_pg <<'SQL' || exit 2
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE IF NOT EXISTS private.ambiente_local (criado_em timestamptz NOT NULL DEFAULT now());
SQL
docker exec "$NOME" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q \
  -c "ALTER DATABASE postgres SET app.ambiente = 'local'" || exit 2

# ENSAIO_ATE: o banco parcial fica pronto aqui, sem semente nem verificações (as das
# migrações seguintes falhariam nele)
if [ -n "$ATE" ]; then
  echo "pronto até $ATE: contêiner $NOME (scripts/db/ensaio-reversao.sh $NOME <versões seguintes>)"
  exit 0
fi

# a semente mínima que as verificações pressupõem (lojas e usuários de teste)
[ -f scripts/ci/semear-banco-descartavel.sql ] || { echo "FALHA: falta scripts/ci/semear-banco-descartavel.sql"; exit 2; }
psql_pg < scripts/ci/semear-banco-descartavel.sql || exit 2

if [ -n "$PROVA_COM_AUTH" ]; then
  # o nome antes de subir: interrompido no meio, a limpeza já sabe o que apagar
  # SENHA e SEGREDO_JWT não são exportadas: só este docker run as recebe, e somem antes de a prova rodar. A prova
  # é código do repositório, com o mesmo poder deste roteiro
  # GOTRUE_SMS_AUTOCONFIRM=true SÓ AQUI, no contêiner sem rede que o ensaio apaga: não há provedor de SMS, e sem isso o Auth
  # recusaria a troca de telefone por falta dele, então a prova da nossa trava passaria sem prová-la. Em qualquer outro
  # ambiente a linha deixaria trocar o telefone sem código (tests/unit/ensaio-descartavel.test.ts cobra que não exista)
  NOME_AUTH="$NOME-auth"
  # ENSAIO_AUTH_COM_ENVIO=1: o Auth pede código por SMS e manda e-mail, como em produção, mas para os servidores falsos que a prova
  # sobe dentro do contêiner (portas 9998, 2525 e 9997, com os modelos de supabase/templates). Nada sai dele. O cadastro fica aberto. Os
  # limites de envio do projeto são os do roteiro de deploy (0.6b); com ENSAIO_AUTH_LIMITE_SMS e ENSAIO_AUTH_LIMITE_EMAIL a prova mede
  # outros (os padrões do Auth são 30 por hora)
  SMS_SEM_CODIGO=true; SMTP_FALSO=""; COM_ENVIO=""; SEM_CADASTRO=true
  if [ "${ENSAIO_AUTH_COM_ENVIO:-}" = "1" ]; then
    LIMITE_SMS=${ENSAIO_AUTH_LIMITE_SMS:-30000}; LIMITE_EMAIL=${ENSAIO_AUTH_LIMITE_EMAIL:-30000}
    case "$LIMITE_SMS$LIMITE_EMAIL" in *[!0-9]*) echo "FALHA: os limites do Auth são números por hora"; exit 2 ;; esac
    SMS_SEM_CODIGO=false; SMTP_FALSO=127.0.0.1; SEM_CADASTRO=false
    COM_ENVIO="-e GOTRUE_EXTERNAL_PHONE_ENABLED=true -e GOTRUE_HOOK_SEND_SMS_ENABLED=true
      -e GOTRUE_HOOK_SEND_SMS_URI=http://127.0.0.1:9998/hook -e GOTRUE_HOOK_SEND_SMS_SECRETS -e GOTRUE_SMS_OTP_EXP=600
      -e GOTRUE_MAILER_TEMPLATES_RECOVERY=http://127.0.0.1:9997/recuperar-senha.html
      -e GOTRUE_MAILER_TEMPLATES_MAGIC_LINK=http://127.0.0.1:9997/link-magico.html -e GOTRUE_SMTP_PORT=2525 -e GOTRUE_SMTP_ADMIN_EMAIL=auth@prova.invalid -e GOTRUE_SMTP_SENDER_NAME=ensaio
      -e GOTRUE_RATE_LIMIT_SMS_SENT=$LIMITE_SMS -e GOTRUE_RATE_LIMIT_EMAIL_SENT=$LIMITE_EMAIL"
    [ "${ENSAIO_AUTH_COM_GANCHO:-}" != "1" ] || COM_ENVIO="$COM_ENVIO -e GOTRUE_HOOK_SEND_EMAIL_ENABLED=true
      -e GOTRUE_HOOK_SEND_EMAIL_URI=http://127.0.0.1:9996/hook -e GOTRUE_HOOK_SEND_EMAIL_SECRETS
      -e GOTRUE_MAILER_NOTIFICATIONS_PASSWORD_CHANGED_ENABLED=true"
  fi
  # COM_ENVIO sem aspas: são vários argumentos, todos escritos aqui
  # shellcheck disable=SC2086
  GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$SENHA@127.0.0.1:5432/postgres" \
  GOTRUE_JWT_SECRET="$SEGREDO_JWT" \
  GOTRUE_HOOK_SEND_SMS_SECRETS="v1,whsec_$(head -c 32 /dev/urandom | base64 | tr -d '\n')" \
  GOTRUE_HOOK_SEND_EMAIL_SECRETS="v1,whsec_$(head -c 32 /dev/urandom | base64 | tr -d '\n')" \
  docker run -d --name "$NOME_AUTH" --pull=never --network "container:$NOME" --no-healthcheck \
    --label "brizu.ensaio=$TOKEN" -e GOTRUE_DB_DATABASE_URL -e GOTRUE_JWT_SECRET \
    -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_MIGRATIONS_PATH=/usr/local/etc/auth/migrations \
    -e API_EXTERNAL_URL=http://localhost:9999 -e GOTRUE_SITE_URL=http://localhost \
    -e GOTRUE_API_HOST=127.0.0.1 -e GOTRUE_API_PORT=9999 \
    -e GOTRUE_JWT_EXP=600 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
    -e GOTRUE_JWT_ADMIN_ROLES=service_role -e "GOTRUE_DISABLE_SIGNUP=$SEM_CADASTRO" \
    -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=false -e "GOTRUE_SMTP_HOST=$SMTP_FALSO" \
    -e "GOTRUE_SMS_AUTOCONFIRM=$SMS_SEM_CODIGO" $COM_ENVIO \
    "$IMAGEM_AUTH" >/dev/null || { echo "FALHA: o Auth do ensaio não subiu"; exit 2; }
  unset SENHA SEGREDO_JWT
  docker exec "$NOME" sh -c '
    t=0
    until curl -fsS -m 3 http://127.0.0.1:9999/health >/dev/null 2>&1; do
      t=$((t+1)); [ $t -ge 60 ] && exit 1; sleep 2
    done' || { echo "FALHA: o Auth do ensaio não respondeu"; exit 2; }
  unset SUPABASE_DB_CONTAINER
  BRIZU_DB_CONTAINER="$NOME" BRIZU_AUTH_CONTAINER="$NOME_AUTH" BRIZU_ALVO_DESCARTAVEL=1 \
    BRIZU_ENSAIO_TOKEN="$TOKEN" sh "$PROVA_COM_AUTH"
  CODIGO=$?
  [ "$CODIGO" -eq 0 ] && echo "ok: prova com o Auth no banco descartável"
  exit "$CODIGO"
fi

# o test-db-local escolhe arquivos, usuários, PGOPTIONS e exclusões; aqui só se aponta
# para o contêiner (os .sh recebem o nome dele)
if [ "${ENSAIO_SEM_SH:-}" = "1" ]; then SEM_SH=1; else SEM_SH=0; fi
# o alvo é só BRIZU_DB_CONTAINER: um SUPABASE_DB_CONTAINER herdado do ambiente
# (nome do e2e) faria os roteiros recusarem (scripts/db/alvo-do-banco.sh)
unset SUPABASE_DB_CONTAINER
BRIZU_DB_CONTAINER="$NOME" BRIZU_ALVO_DESCARTAVEL=1 BRIZU_ENSAIO_TOKEN="$TOKEN" BRIZU_SEM_SH="$SEM_SH" node scripts/test-db-local.mjs "$@"
CODIGO=$?
if [ "$CODIGO" -eq 0 ]; then
  echo "ok: ensaio no banco descartável"
fi
exit "$CODIGO"
