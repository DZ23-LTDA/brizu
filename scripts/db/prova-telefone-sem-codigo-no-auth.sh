#!/bin/sh
# Item 1.319 no Auth de verdade: com a confirmação automática de telefone LIGADA, o Auth não grava telefone sem código. Roda por
#   ENSAIO_PROVA_COM_AUTH=scripts/db/prova-telefone-sem-codigo-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# O ensaio nasce marcado como banco de teste, que é a exceção: a prova tira a marca do banco, como em produção, e a devolve no fim.
# Contas sintéticas, sem SMS, tudo dentro do contêiner que o ensaio apaga.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"

criar() { # <apelido>: a conta fica em $CONTA e a sessão em $TOKEN
  auth POST /admin/users "$SERVICO" "{\"email\":\"$1.s3588@prova.invalid\",\"password\":\"$SENHA\",\"email_confirm\":true}"
  CONTA=$(campo id)
  [ -n "$CONTA" ] || { echo "FALHOU: o Auth não criou a conta $1 (HTTP $CODIGO)"; exit 1; }
  auth POST "/token?grant_type=password" "" "{\"email\":\"$1.s3588@prova.invalid\",\"password\":\"$SENHA\"}"
  TOKEN=$(campo access_token)
}
retrato() {
  echo "select coalesce(u.phone, '') || '/' || (u.phone_confirmed_at is not null) || '/' || coalesce(u.phone_change, '') || '/'
          || (select count(*) from private.brizu_cadastro_prova_canal p where p.user_id = u.id and p.canal = 'phone')
          from auth.users u where u.id = '$CONTA'" | db
}
recusado() { # <o quê>
  [ "$CODIGO" != 200 ] && ok "recusado: $1 (HTTP $CODIGO)" || falha "o Auth aceitou: $1"
  case "$CORPO" in *telefone_sem_codigo*) falha "o nome interno do erro chegou a quem pediu: $1" ;; esac
  confere "e a conta ficou igual: $1" "$(retrato)" "$ANTES"
}

# com a marca de banco de teste, o Auth troca sem código: a confirmação automática está mesmo ligada
criar controle
auth PUT /user "$TOKEN" '{"phone":"5511935880101"}'; confere "controle: a confirmação automática está ligada" "$CODIGO" 200
confere "controle: telefone confirmado e nenhuma prova" "$(retrato)" "5511935880101/true//0"

trap 'echo "alter database postgres set app.ambiente = '"'local'"'" | db' EXIT
echo "alter database postgres reset app.ambiente" | db

criar cliente; ANTES=$(retrato)
auth PUT /user "$TOKEN" '{"phone":"5511935880102"}'; recusado "a pessoa põe telefone sem código"
echo "a resposta do Auth: $CORPO"
auth PUT "/admin/users/$CONTA" "$SERVICO" '{"phone":"5511935880103","phone_confirm":true}'; recusado "o painel põe telefone confirmado"
auth POST /admin/users "$SERVICO" "{\"email\":\"nova.s3588@prova.invalid\",\"phone\":\"5511935880104\",\"phone_confirm\":true}"
[ "$CODIGO" != 200 ] && ok "recusado: o painel cria conta com telefone confirmado (HTTP $CODIGO)" || falha "o painel criou conta com telefone confirmado"

# o resto da conta continua funcionando
auth PUT /user "$TOKEN" '{"data":{"nome":"Ana"}}'; confere "a pessoa muda outro dado" "$CODIGO" 200
auth DELETE "/admin/users/$CONTA" "$SERVICO" '{"should_soft_delete":true}'; confere "a conta é excluída" "$CODIGO" 200

[ "$FALHAS" -eq 0 ] && { echo "ok: telefone só com código, no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
