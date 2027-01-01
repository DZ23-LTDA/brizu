#!/bin/sh
# Item 1.307 no Auth de verdade: quem tem uma sessão aberta não faz o Auth mandar o e-mail da troca, a mensagem que escapa (e-mail e senha
# nova juntos) não troca nada, e os caminhos que o app usa continuam. Roda por
#   ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-troca-de-email-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# Contas sintéticas; os e-mails ficam no servidor falso, dentro do contêiner que o ensaio apaga.
# O login do Google não tem provedor aqui: a identidade é gravada no banco, e a sessão é a da senha.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"
. "$(dirname "$0")/envio-falso-do-ensaio.sh"

fechada() { echo "select email_change_sent_at = private.brizu_troca_de_email_fechada(false) from auth.users where id = '$CONTA'" | db; }
email_da_conta() { echo "select email from auth.users where id = '$CONTA'" | db; }
pede_troca() { auth PUT /user "$TOKEN" "{\"email\":\"$1\"}"; }
# <endereço>: os links da troca nas mensagens que citam o endereço, um por linha. O e-mail vem com as linhas quebradas: junta antes de procurar
links_da_troca() {
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'for f in /tmp/emails/*.txt; do cat "$f"; printf "\036"; done' | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      const mensagens=t.split("\x1e").map((m)=>m.replace(/=\r?\n/g,"").replace(/=([0-9A-F]{2})/g,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/&amp;/g,"&"));
      const links=mensagens.filter((m)=>m.toLowerCase().includes(process.argv[1].toLowerCase()))
        .flatMap((m)=>[...new Set([...m.matchAll(/verify\?token=([^&"\s]+)&type=email_change/g)].map((l)=>l[1]))]);
      process.stdout.write(links.join("\n")+(links.length?"\n":""))})' "$1"
}
# <endereço>: usa cada um. Em $USOS, uma resposta do Auth por link
usa_links() {
  USOS=""
  for token in $(links_da_troca "$1"); do
    auth POST /verify "" "{\"type\":\"email_change\",\"token_hash\":\"$token\"}"; USOS="$USOS$CODIGO "
  done
}
# <quem> <mensagens com e-mail e senha juntos>: a sessão que está em $TOKEN pede a troca, e a conta segue funcionando
nao_sai() {
  confere "$1: a conta nasceu fechada" "$(fechada)" t
  for i in 1 2 3; do
    pede_troca "alvo-$i-$CONTA@prova.invalid"
    [ "$CODIGO" != 200 ] || falha "ATAQUE, $1: o Auth aceitou o pedido $i"
  done
  confere "ATAQUE, $1: nenhum e-mail saiu" "$(links_da_troca "$CONTA@prova.invalid" | wc -l | tr -d ' ')" 0
  auth PUT /user "$TOKEN" "{\"email\":\"alvo-4-$CONTA@prova.invalid\",\"password\":\"Outra$SENHA\"}"
  confere "SOBRA, $1: mensagens com e-mail e senha juntos (HTTP $CODIGO)" "$(links_da_troca "alvo-4-$CONTA@prova.invalid" | wc -l | tr -d ' ')" "$2"
  ANTES=$(email_da_conta); case "$2" in 0) RECUSAS="" ;; 1) RECUSAS="403 " ;; *) RECUSAS="403 403 " ;; esac
  for quando in "na hora" "depois de 24 horas"; do
    usa_links "alvo-4-$CONTA@prova.invalid"
    confere "ATAQUE, $1: o link que escapou não vale $quando" "$USOS" "$RECUSAS"
    echo "update auth.one_time_tokens set created_at = created_at - interval '25 hours', updated_at = updated_at - interval '25 hours' where user_id = '$CONTA'" | db
  done
  for codigo in "" 000000; do
    auth POST /verify "" "{\"type\":\"email_change\",\"email\":\"alvo-4-$CONTA@prova.invalid\",\"token\":\"$codigo\"}"
    [ "$CODIGO" != 200 ] && ok "ATAQUE, $1: código \"$codigo\" recusado (HTTP $CODIGO)" || falha "ATAQUE, $1: o Auth aceitou o código \"$codigo\""
  done
  confere "ATAQUE, $1: o e-mail da conta não mudou" "$(email_da_conta)" "$ANTES"
  auth GET /user "$TOKEN" ""; confere "$1: a conta continua abrindo" "$CODIGO" 200
  auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"; sessao_aberta; confere "$1: a sessão renova" "$CODIGO" 200
}

echo "── quem pede ao Auth ──"
criar troca-sem-fator; entrar; nao_sai "conta sem segundo fator" 2
criar troca-com-fator; entrar; codigo_por_email true; nao_sai "conta com segundo fator, na sessão que o conferiu" 0
criar troca-google; echo "insert into auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
  values (gen_random_uuid(), '$CONTA', 'google', 'g-$CONTA', jsonb_build_object('sub', 'g-$CONTA', 'email', '$EMAIL', 'email_verified', true), now(), now())" | db
entrar; nao_sai "conta do Google" 2
auth POST /admin/users "$SERVICO" "{\"phone\":\"5511944440001\",\"password\":\"$SENHA\",\"phone_confirm\":true}"; CONTA=$(campo id)
auth POST "/token?grant_type=password" "" "{\"phone\":\"5511944440001\",\"password\":\"$SENHA\"}"; sessao_aberta; nao_sai "conta sem e-mail" 1

echo "── o que o app usa continua ──"
EMAIL=cadastro3579@prova.invalid; SENHA_DA_CONTA=$SENHA
auth POST /signup "" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\"}"; confere "cadastro" "$CODIGO" 200; CONTA=$(campo id)
confere "cadastro: a conta nasceu fechada" "$(fechada)" t
confere "cadastro: o e-mail de confirmação saiu" "$(quantos_emails "$EMAIL")" 1
abrir_link "$(link_do_email "$EMAIL")"; [ -n "$(do_destino access_token)" ] && ok "cadastro: o link confirma e abre a sessão" || falha "cadastro: o link não abriu a sessão"
confere "cadastro: continua fechada" "$(fechada)" t
# a primeira confirmação apaga a senha escolhida antes dela (20261124002130), e a pessoa vê o aviso de criar outra
entrar; confere "cadastro: a senha de antes da confirmação não entra" "$CODIGO" 400
confere "cadastro: ela vê o aviso de criar uma senha" "$(echo "begin; select set_config('request.jwt.claims', '{\"sub\":\"$CONTA\",\"role\":\"authenticated\"}', true) is null;
  set local role authenticated; select public.aviso_senha_redefinida(); rollback" | db | tail -n 1)" t

criar esqueceu3579; auth POST /recover "" "{\"email\":\"$EMAIL\"}"; confere "esqueci a senha: o e-mail saiu" "$(quantos_emails "$EMAIL")" 1
abrir_link "$(link_do_email "$EMAIL")"; TOKEN=$(do_destino access_token)
auth PUT /user "$TOKEN" "{\"password\":\"Nova$SENHA\"}"; confere "esqueci a senha: a senha nova entra" "$CODIGO" 200
SENHA_DA_CONTA=Nova$SENHA; entrar; confere "esqueci a senha: ela entra" "$CODIGO" 200

SENHA_DA_CONTA=$SENHA; EMAIL="wa_s3579@dz23.local"
auth POST /admin/users "$SERVICO" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\",\"email_confirm\":true}"; CONTA=$(campo id)
echo "insert into private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate) values ('$CONTA', 'email', 'h', now(), now() + interval '5 minutes')" | db
ABERTO=$(echo "select public.brizu_liberar_primeiro_email('$CONTA', 'primeiro3579@prova.invalid')" | db)
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"primeiro3579@prova.invalid\",\"password\":\"$SENHA\",\"email_confirm\":true,\"user_metadata\":{\"brizu_liberacao\":\"$ABERTO\"}}"
confere "primeiro e-mail" "$CODIGO $(email_da_conta)" "200 primeiro3579@prova.invalid"; confere "primeiro e-mail: continua fechada" "$(fechada)" t

criar resgate3579; LINK=$(printf '%064d' 3579)
echo "insert into private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, estado, user_id, libera_em, link_hash, link_expira)
  values (gen_random_uuid(), 'x', 'Prova', 'volta3579@prova.invalid', '11987654321', 'liberado', '$CONTA', now() - interval '1 minute', '$LINK', now() + interval '1 hour')" | db
ABERTO=$(echo "select public.brizu_abrir_conclusao_do_resgate('$LINK') ->> 'segredo'" | db)
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"volta3579@prova.invalid\",\"password\":\"$SENHA\",\"email_confirm\":true,\"user_metadata\":{\"brizu_liberacao\":\"$ABERTO\"}}"
confere "resgate" "$CODIGO $(email_da_conta)" "200 volta3579@prova.invalid"
confere "resgate: fecha" "$(echo "select public.brizu_fechar_resgate(id) from private.brizu_resgates where user_id = '$CONTA'" | db)" t

criar plataforma3579
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"trocada3579@prova.invalid\",\"email_confirm\":true}"
confere "troca pela plataforma" "$CODIGO $(email_da_conta)" "200 trocada3579@prova.invalid"; confere "troca pela plataforma: continua fechada" "$(fechada)" t
auth DELETE "/admin/users/$CONTA" "$SERVICO" '{}'; confere "exclusão" "$CODIGO $(echo "select count(*) from auth.users where id = '$CONTA'" | db)" "200 0"

echo "── contraprova: sem o gatilho, a mensagem sai ──"
echo "alter table auth.users disable trigger zz_brizu_fechar_troca_de_email" | db
criar aberta3579; entrar; pede_troca "alvo-$CONTA@prova.invalid"
confere "contraprova: o Auth aceita" "$CODIGO" 200; confere "contraprova: e o e-mail sai para o endereço escolhido" "$(quantos_emails "alvo-$CONTA@prova.invalid")" 1
echo "alter table auth.users enable trigger zz_brizu_fechar_troca_de_email" | db

echo "── contraprova: com o código guardado e a data em 2100, o link não vence ──"
echo "alter table auth.one_time_tokens disable trigger zz_brizu_descartar_codigo_da_troca" | db
criar viva3579; entrar; auth PUT /user "$TOKEN" "{\"email\":\"alvo-$CONTA@prova.invalid\",\"password\":\"Outra$SENHA\"}"
echo "update auth.one_time_tokens set created_at = created_at - interval '25 hours', updated_at = updated_at - interval '25 hours' where user_id = '$CONTA'" | db
usa_links "alvo-$CONTA@prova.invalid"; case "$USOS" in *200*) ok "contraprova: o Auth aceita o link de ontem ($USOS)" ;; *) falha "contraprova: o link não valeu ($USOS)" ;; esac
echo "alter table auth.one_time_tokens enable trigger zz_brizu_descartar_codigo_da_troca" | db

[ "$FALHAS" -eq 0 ] && { echo "ok: a troca de e-mail só pelo servidor, no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
