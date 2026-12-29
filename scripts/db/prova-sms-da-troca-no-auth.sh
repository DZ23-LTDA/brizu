#!/bin/sh
# Item 1.202 no Auth de verdade, com código por SMS: quem só tem a senha não gasta o SMS da dona nem apaga o código dela. Roda por
#   ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-sms-da-troca-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# Com ENSAIO_AUTH_LIMITE_SMS e ENSAIO_AUTH_LIMITE_EMAIL iguais a 5, só mede os limites de envio do Auth, que são do projeto inteiro.
# Contas sintéticas; SMS e e-mail ficam nos servidores falsos, dentro do contêiner que o ensaio apaga.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"
. "$(dirname "$0")/envio-falso-do-ensaio.sh"

com_fator() { criar "$1"; entrar; codigo_por_email true; TOKEN_DELA=$TOKEN; SESSAO_DELA=$SESSAO; entrar; TOKEN_DELE=$TOKEN; dela; }
dela() { TOKEN=$TOKEN_DELA; SESSAO=$SESSAO_DELA; }
pede() { auth PUT /user "$1" "{\"phone\":\"$2\"}"; }
confirma() { auth POST /verify "" "{\"type\":\"phone_change\",\"phone\":\"$1\",\"token\":\"$2\"}"; }
# o relógio do Auth para o último código desta conta
passou() { echo "update auth.users set phone_change_sent_at = now() - interval '$1' where id = '$CONTA'" | db; }
cota() { echo "select coalesce(sum(count), 0) from public.rate_limit_buckets where key like 'auth-sms:%$CONTA'" | db; }
em_laco() { for i in $(seq 1 "$1"); do pede "$TOKEN_DELE" "551197700$(printf %04d "$i")"; done; }

if [ -n "${ENSAIO_AUTH_LIMITE_SMS:-}${ENSAIO_AUTH_LIMITE_EMAIL:-}" ]; then
  com_fator laco; for i in 1 2 3 4 5 6 7 8; do pede "$TOKEN_DELE" "551197700000$i"; echo "invasor, SMS $i: HTTP $CODIGO $(campo error_code)"; done
  echo "SMS mandados na conta dele: $(quantos_sms)"
  criar outra; entrar; pede "$TOKEN" 5511955550001; echo "OUTRA conta, primeiro pedido de SMS: HTTP $CODIGO $(campo error_code) $(campo msg)"
  com_fator laco-email; for i in 1 2 3 4 5 6 7 8; do auth PUT /user "$TOKEN_DELE" "{\"email\":\"vitima$i@prova.invalid\"}"; echo "invasor, e-mail $i: HTTP $CODIGO $(campo error_code)"; done
  echo "e-mails recebidos por endereços escolhidos por ele: $(quantos_emails vitima)"
  criar esqueceu; auth POST /recover "" "{\"email\":\"$EMAIL\"}"; echo "OUTRA conta, esqueci a senha: HTTP $CODIGO $(campo error_code), e-mails $(quantos_emails "$EMAIL")"
  exit 0
fi

echo "── contraprova: sem a pergunta, o invasor gasta o SMS dela ──"
com_fator antes; echo "update ensaio.regra set pergunta = false" | db; em_laco 5
confere "contraprova: três SMS saíram para números dele" "$(quantos_sms)" 3
libera telefone 5511955000001; pede "$TOKEN" 5511955000001
[ "$CODIGO" != 200 ] && ok "contraprova: ela fica sem trocar (HTTP $CODIGO, $(campo msg))" || falha "a contraprova não reproduziu a falha"
echo "update ensaio.regra set pergunta = true" | db

echo "── o invasor em laço, e a dona no meio ──"
com_fator dona; em_laco 12
confere "nenhum SMS saiu" "$(quantos_sms)" 0; confere "nada da cota dela foi gasto" "$(cota)" 0
libera telefone 5511955000002; em_laco 3; pede "$TOKEN" 5511955000002; confere "ela pede o código" "$CODIGO" 200
confere "um SMS, para o número dela" "$(echo "select string_agg(numero, ',') from ensaio.sms where conta = '$CONTA'" | db)" 5511955000002
PRIMEIRO=$(ultimo_codigo); em_laco 3
passou '2 minutes'; pede "$TOKEN_DELE" 5511955000002
[ "$CODIGO" != 200 ] && ok "ATAQUE recusado: ele repete o número dela (HTTP $CODIGO, $(campo msg))" || falha "ATAQUE: ele pediu outro código no lugar dela"
confere "nenhum SMS a mais" "$(quantos_sms)" 1
confirma 5511955000002 "$PRIMEIRO"; confere "o código dela continua valendo, e ela confirma" "$CODIGO" 200
confere "o telefone é o dela" "$(echo "select phone from auth.users where id = '$CONTA'" | db)" 5511955000002

echo "── reenviar, vencer e esgotar ──"
com_fator reenvio; libera telefone 5511955000003; pede "$TOKEN" 5511955000003; PRIMEIRO=$(ultimo_codigo)
passou '2 minutes'; libera telefone 5511955000003; pede "$TOKEN" 5511955000003; confere "ela pede outro" "$CODIGO" 200
confere "são dois SMS" "$(quantos_sms)" 2
[ "$PRIMEIRO" = "$(ultimo_codigo)" ] || { confirma 5511955000003 "$PRIMEIRO"; [ "$CODIGO" != 200 ] && ok "o primeiro código não vale mais" || falha "o código antigo valeu"; }
passou '9 minutes'; confirma 5511955000003 "$(ultimo_codigo)"; confere "aos 9 minutos o código vale" "$CODIGO" 200
com_fator vencido; libera telefone 5511955000004; pede "$TOKEN" 5511955000004; passou '11 minutes'
confirma 5511955000004 "$(ultimo_codigo)"; confere "aos 11 minutos venceu" "$(campo error_code)" otp_expired
for i in 2 3; do libera telefone 5511955000004; pede "$TOKEN" 5511955000004; confere "ela pede de novo ($i)" "$CODIGO" 200; passou '2 minutes'; done
libera telefone 5511955000004; pede "$TOKEN" 5511955000004
case "$CODIGO $(campo msg)" in "429 espere "[1-9]*) ok "cota esgotada de verdade: a recusa chega à tela com o tempo ($(campo msg) s)" ;; *) falha "cota esgotada: veio HTTP $CODIGO, $CORPO" ;; esac

echo "── ele usa a vez dela ──"
com_fator vez; libera telefone 5511955000005; pede "$TOKEN_DELE" 5511955000005
confere "o SMS que ele provoca vai para o número dela" "$(echo "select numero from ensaio.sms where conta = '$CONTA'" | db)" 5511955000005
pede "$TOKEN" 5511955000005; confere "o pedido dela diz quanto esperar" "$CODIGO" 429
case "$(campo msg)" in *"after "[0-9]*" second"*) ok "com os segundos, que a tela lê" ;; *) falha "a frase do Auth mudou: $(campo msg)" ;; esac
auth GET /user "$TOKEN" ''; confere "a tela vê que o número pendente é o dela e segue para o código" "$(campo new_phone)" 5511955000005
confirma 5511955000005 "$(ultimo_codigo)"; confere "e o código que chegou serve" "$CODIGO" 200

echo "── quem não pede liberação continua como hoje ──"
criar sem-fator; entrar; pede "$TOKEN" 5511955000006; confere "conta sem segundo fator pede o código" "$CODIGO" 200
confere "o SMS sai" "$(quantos_sms)" 1; confirma 5511955000006 "$(ultimo_codigo)"; confere "e confirma" "$CODIGO" 200
auth POST /otp "" '{"phone":"5511955000006","create_user":false}'
[ "$CODIGO" != 200 ] && ok "login por SMS: recusado como antes (HTTP $CODIGO, $(campo msg))" || falha "o login por SMS passou"
auth POST /admin/users "$SERVICO" "{\"phone\":\"5511955000007\",\"password\":\"$SENHA\"}"; CONTA=$(campo id)
auth POST /otp "" '{"phone":"5511955000007","create_user":false}'
[ "$CODIGO" != 200 ] && ok "cadastro por SMS: recusado como antes (HTTP $CODIGO, $(campo msg))" || falha "o cadastro por SMS passou"
confere "nenhum SMS nos dois" "$(quantos_sms)" 0

[ "$FALHAS" -eq 0 ] && { echo "ok: o SMS da troca, no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
