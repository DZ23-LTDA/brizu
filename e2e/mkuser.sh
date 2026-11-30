#!/bin/bash
# Cria um usuário de teste no auth do Supabase e imprime o uid (idempotente:
# se o e-mail já existe, imprime o uid dele; NUNCA apaga usuário).
#   uso: E2E_SERVICE_ROLE_KEY=... E2E_MKUSER_SENHA=... bash e2e/mkuser.sh <email>
#        (sem E2E_MKUSER_SENHA, a senha é lida da entrada padrão — nunca do argv)
#
# Trava (a mesma de e2e/_ambiente.mjs):
#   - padrão LOCAL: E2E_AUTH_URL=http://127.0.0.1:8100/auth/v1 (Supabase local);
#   - host que não seja local (localhost, 127.0.0.1, [::1], *.localhost, *.test)
#     exige E2E_CONFIRMA_PRODUCAO=sim E E2E_CONFIRMA_HOST=<o mesmo host>;
#   - URL com usuário/senha embutidos (`@`) é recusada;
#   - nenhuma chave, URL de produção ou nome de contêiner fixo neste arquivo:
#     a service role vem SÓ de E2E_SERVICE_ROLE_KEY (sem ela, falha dizendo o nome);
#   - usuário que já existe: só troca a senha (atualização administrativa, sem
#     apagar) com E2E_MKUSER_ATUALIZAR=sim; senão devolve o uid e não mexe.
#     A busca do usuário existente usa o banco em E2E_DB_CONTAINER (padrão
#     brizu-supabase-db, o local).
# Pré-requisito: acesso direto ao Docker (`docker exec` sem sudo; o Docker
# Desktop local já dá). Não há fallback com sudo: o script é para o banco local.
# Segredos não vão para a linha de comando (ficam fora da lista de processos):
# a senha chega por variável ou stdin; cabeçalhos e corpo do curl saem de
# arquivos temporários só do dono, apagados na saída (também em INT/TERM); o
# e-mail vai ao psql pelo stdin.
set -euo pipefail

falha() {
  echo "mkuser: $*" >&2
  exit 1
}

[ "$#" -eq 1 ] || falha "uso: E2E_MKUSER_SENHA=... mkuser.sh <email>  (a senha não vai no argv)"
EMAIL=$1
if [ -n "${E2E_MKUSER_SENHA:-}" ]; then
  SENHA=$E2E_MKUSER_SENHA
  unset E2E_MKUSER_SENHA # não passa para os processos filhos
else
  IFS= read -r SENHA || true
fi
# validação sobre a string INTEIRA (o grep leria só a 1ª linha de um valor
# com quebra de linha); o GoTrue guarda o e-mail em minúsculas
case "$EMAIL" in
  *[[:space:][:cntrl:]]*) falha "e-mail inválido" ;;
esac
[[ "$EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || falha "e-mail inválido"
EMAIL=$(printf '%s' "$EMAIL" | tr 'A-Z' 'a-z')
[ -n "$SENHA" ] || falha "senha vazia (use E2E_MKUSER_SENHA ou a entrada padrão)"
case "$SENHA" in
  *[[:cntrl:]]*) falha "senha com caractere de controle" ;;
esac

AUTH=${E2E_AUTH_URL:-http://127.0.0.1:8100/auth/v1}
AUTH=${AUTH%/}
# (case do bash e não grep: o grep lê por linha e não veria a quebra de linha)
case "$AUTH" in
  *[[:space:][:cntrl:]]*) falha "E2E_AUTH_URL com espaço ou caractere de controle" ;;
esac
case "$AUTH" in
  http://* | https://*) ;;
  *) falha "E2E_AUTH_URL precisa começar com http:// ou https://" ;;
esac
AUTORIDADE=$(printf '%s' "$AUTH" | sed -E 's#^https?://##; s#[/?#].*$##')
case "$AUTORIDADE" in
  *@*) falha "E2E_AUTH_URL não pode ter usuário/senha embutidos (@)" ;;
esac
# host em minúsculas, sem porta e sem ponto final
HOST=$(printf '%s' "$AUTORIDADE" | sed -E 's#:[0-9]+$##; s#\.$##' | tr 'A-Z' 'a-z')
case "$HOST" in
  localhost | 127.0.0.1 | '[::1]' | *.localhost | *.test) ;;
  *)
    [ "${E2E_CONFIRMA_PRODUCAO:-}" = "sim" ] ||
      falha "E2E_AUTH_URL aponta para $HOST (não local): exige E2E_CONFIRMA_PRODUCAO=sim"
    [ "$(printf '%s' "${E2E_CONFIRMA_HOST:-}" | tr 'A-Z' 'a-z')" = "$HOST" ] ||
      falha "E2E_AUTH_URL aponta para $HOST: exige E2E_CONFIRMA_HOST=$HOST"
    # a service role e a senha não podem ir em claro para fora da máquina
    case "$AUTH" in
      https://*) ;;
      *) falha "E2E_AUTH_URL remoto exige https:// (http só para host local)" ;;
    esac
    ;;
esac
[ -n "${E2E_SERVICE_ROLE_KEY:-}" ] || falha "falta a variável E2E_SERVICE_ROLE_KEY"

TMP=$(umask 077 && mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM
printf 'apikey: %s\nAuthorization: Bearer %s\nContent-Type: application/json\n' \
  "$E2E_SERVICE_ROLE_KEY" "$E2E_SERVICE_ROLE_KEY" >"$TMP/cab"
unset E2E_SERVICE_ROLE_KEY # a chave fica só no arquivo de cabeçalhos

# JSON com aspas e barras escapadas; corpo lido de arquivo (não do argv)
json() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

# O banco consultado tem de ser o MESMO do auth: com auth local o padrão é o
# contêiner local; com auth remoto o contêiner tem de ser dito explicitamente.
# curl sem .curlrc (-q); no host local, sem proxy (a chave não sai da máquina)
CURL_EXTRA=(-q)
case "$HOST" in
  localhost | 127.0.0.1 | '[::1]' | *.localhost | *.test)
    DB=${E2E_DB_CONTAINER:-brizu-supabase-db}
    CURL_EXTRA+=(--noproxy '*')
    ;;
  *)
    [ -n "${E2E_DB_CONTAINER:-}" ] ||
      falha "auth em $HOST: diga o banco DESSA instância em E2E_DB_CONTAINER"
    DB=$E2E_DB_CONTAINER
    ;;
esac
printf '%s' "$DB" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_.-]*$' ||
  falha "E2E_DB_CONTAINER inválido"
# curl com prazo; devolve o código HTTP (o corpo vai para $TMP/resp)
http() { # método url [com-corpo]
  local cod
  if [ "${3:-}" = "sem-corpo" ]; then
    cod=$(curl "${CURL_EXTRA[@]}" -s -o "$TMP/resp" -w '%{http_code}' --connect-timeout 10 --max-time 30 \
      -X "$1" "$2" -H @"$TMP/cab") || cod=000
  else
    cod=$(curl "${CURL_EXTRA[@]}" -s -o "$TMP/resp" -w '%{http_code}' --connect-timeout 10 --max-time 30 \
      -X "$1" "$2" -H @"$TMP/cab" --data-binary @"$TMP/corpo") || cod=000
  fi
  # falha de transporte: o curl já escreve 000 e sai != 0; normaliza para "000"
  case "$cod" in
    [0-9][0-9][0-9]) printf '%s' "$cod" ;;
    *) printf '000' ;;
  esac
}
# confirma no PRÓPRIO auth que o uid achado no banco existe nele (banco e auth
# da mesma instância); senão falha em vez de devolver um uid de outro lugar
confirmar_no_auth() { # uid
  local cod
  cod=$(http GET "$AUTH/admin/users/$1" sem-corpo)
  [ "$cod" = "200" ] ||
    falha "o uid achado em $DB não existe no auth $HOST (HTTP $cod): banco e auth não batem"
  # o uid tem de ser DESTE e-mail no auth (banco desatualizado ou de outra
  # instância não pode fazer devolver/atualizar a conta de outra pessoa)
  grep -Fqi "\"email\":\"$EMAIL\"" "$TMP/resp" ||
    falha "o uid achado em $DB pertence a outro e-mail no auth $HOST: banco e auth não batem"
}
# uid do usuário com este e-mail (vazio se não existe); o e-mail já foi validado
# pela regex acima (sem aspas) e vai ao psql pelo stdin, não pelo argv
uid_existente() {
  printf '\\set email %s\nSELECT id FROM auth.users WHERE email = :%s;\n' "'$EMAIL'" "'email'" |
    docker exec -i "$DB" psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 ||
    falha "não consegui consultar o banco em $DB (defina E2E_DB_CONTAINER)"
}

ANTIGO=$(uid_existente)
if [ -n "$ANTIGO" ]; then
  confirmar_no_auth "$ANTIGO"
  if [ "${E2E_MKUSER_ATUALIZAR:-}" = "sim" ]; then
    # atualização administrativa da senha: nada é apagado, então não há como
    # ficar sem a conta se o auth recusar
    printf '{"password":"%s","email_confirm":true}' "$(json "$SENHA")" >"$TMP/corpo"
    COD=$(http PUT "$AUTH/admin/users/$ANTIGO")
    [ "$COD" = "200" ] || falha "o auth recusou atualizar a senha (HTTP $COD)"
  fi
  if [ "${E2E_MKUSER_ATUALIZAR:-}" != "sim" ]; then
    echo "mkuser: usuário já existe; senha NÃO atualizada (use E2E_MKUSER_ATUALIZAR=sim se ela mudou)" >&2
  fi
  printf '%s\n' "$ANTIGO"
  exit 0
fi

printf '{"email":"%s","password":"%s","email_confirm":true}' "$(json "$EMAIL")" "$(json "$SENHA")" \
  >"$TMP/corpo"
COD=$(http POST "$AUTH/admin/users")
case "$COD" in
  200 | 201) ;;
  000)
    # sem resposta: o auth pode ter criado mesmo assim; rode de novo (a busca
    # por e-mail acha o usuário e não cria outro)
    falha "sem resposta do auth (rede/tempo esgotado); rode de novo para conferir"
    ;;
  409 | 422)
    # corrida com outra execução: o e-mail foi criado entre a busca e o POST
    OUTRO=$(uid_existente)
    if [ -n "$OUTRO" ]; then
      confirmar_no_auth "$OUTRO"
      echo "mkuser: usuário criado por outra execução ao mesmo tempo; senha NÃO atualizada" >&2
      printf '%s\n' "$OUTRO"
      exit 0
    fi
    falha "o auth recusou criar o usuário (HTTP $COD)"
    ;;
  *) falha "o auth recusou criar o usuário (HTTP $COD)" ;;
esac
UID_NOVO=$(grep -oE '"id":"[0-9a-f-]+"' "$TMP/resp" | head -1 | cut -d'"' -f4 || true)
[ -n "$UID_NOVO" ] || falha "o auth não devolveu o id do usuário criado"
printf '%s\n' "$UID_NOVO"
