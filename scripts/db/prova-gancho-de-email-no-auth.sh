#!/bin/sh
# Item 1.317 no Auth de verdade: com o Send Email Hook ligado, o Auth não manda e-mail nenhum sozinho, e o ataque da troca de e-mail (1.307)
# chega ao gancho como um tipo que o Brizu descarta. Roda por
#   ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_AUTH_COM_GANCHO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-gancho-de-email-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# O gancho daqui só anota o pedido e responde sucesso. As regras do nosso são de tests/unit/auth-email-hook.test.ts, que as roda sobre pedidos
# gravados por esta prova (tests/fixtures/pedidos-do-gancho-de-email.json; GRAVAR_PEDIDOS=1 refaz o arquivo). Contas sintéticas.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"
. "$(dirname "$0")/envio-falso-do-ensaio.sh"

docker exec -i "$BRIZU_DB_CONTAINER" sh -c 'mkdir -p /tmp/pedidos; cat > /tmp/gancho.sh; chmod 755 /tmp/gancho.sh' <<'GANCHO'
#!/bin/sh
tamanho=0
while IFS= read -r linha; do
  linha=$(printf '%s' "$linha" | tr -d '\r'); [ -n "$linha" ] || break
  case "$linha" in [Cc]ontent-[Ll]ength:*) tamanho=$(printf '%s' "${linha#*:}" | tr -d ' ') ;; esac
done
arquivo=$(mktemp /tmp/pedidos/chegando.XXXXXX); head -c "$tamanho" > "$arquivo"
mv "$arquivo" "/tmp/pedidos/$(date +%s)-${arquivo##*.}.json"
resposta='{}'; [ ! -f /tmp/gancho-erro ] || resposta='{"error":{"http_code":503,"message":"fora do ar"}}'
printf 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %s\r\nConnection: close\r\n\r\n%s' "${#resposta}" "$resposta"
GANCHO
docker exec -d "$BRIZU_DB_CONTAINER" nc -lk -s 127.0.0.1 -p 9996 -e /tmp/gancho.sh

# <tipo> <campo>: do último pedido desse tipo para a conta $CONTA. Sem pedido, vazio
pedido() {
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'cat $(ls -tr /tmp/pedidos/*.json)' | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      const [conta,tipo,campo]=process.argv.slice(1);
      const p=t.replace(/\}\{"/g,"}\n{\"").split("\n").filter(Boolean).map((l)=>JSON.parse(l))
        .filter((p)=>p.user.id===conta&&p.email_data.email_action_type===tipo).at(-1);
      let v=p;for(const c of campo.split("."))v=v?.[c];process.stdout.write(String(v??""))})' "$CONTA" "$1" "$2"
}
# os tipos pedidos para a conta $CONTA, sem repetir
tipos() {
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'cat $(ls -tr /tmp/pedidos/*.json)' | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      const p=t.replace(/\}\{"/g,"}\n{\"").split("\n").filter(Boolean).map((l)=>JSON.parse(l)).filter((p)=>p.user.id===process.argv[1]);
      process.stdout.write([...new Set(p.map((p)=>p.email_data.email_action_type))].sort().join(" "))})' "$CONTA"
}
chegou() { confere "$1: o pedido chega ao gancho com o endereço e o IP" "$(pedido "$2" user.email) $([ -n "$(pedido "$2" metadata.ip_address)" ] && echo ip)" "$EMAIL ip"; }

echo "── o que o Brizu manda ──"
EMAIL=gancho1317@prova.invalid; SENHA_DA_CONTA=$SENHA
auth POST /signup "" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\"}"; CONTA=$(campo id); chegou "cadastro" signup
abrir_sem_tocar "http://x/verify?token=$(pedido signup email_data.token_hash)&type=signup"
[ -n "$(do_destino access_token)" ] && ok "cadastro: o link montado com o pedido confirma a conta" || falha "cadastro: o link não abriu ($DESTINO)"

criar senha1317; auth POST /recover "" "{\"email\":\"$EMAIL\"}"; chegou "senha nova" recovery
tocar recovery "$(pedido recovery email_data.token_hash)"; TOKEN=$(do_destino access_token)
[ -n "$TOKEN" ] && ok "senha nova: o link do pedido abre a sessão" || falha "senha nova: o link não abriu"
auth PUT /user "$TOKEN" "{\"password\":\"Nova$SENHA\"}"; confere "senha nova: troca" "$CODIGO" 200
chegou "aviso de senha trocada" password_changed_notification

criar entrada1317; auth POST /otp "" "{\"email\":\"$EMAIL\",\"create_user\":false}"; chegou "link de entrada" magiclink
tocar magiclink "$(pedido magiclink email_data.token_hash)"; [ -n "$(do_destino access_token)" ] && ok "link de entrada: abre a sessão" || falha "link de entrada: não abriu"

EMAIL=convite1317@prova.invalid; auth POST /invite "$SERVICO" "{\"email\":\"$EMAIL\"}"; CONTA=$(campo id); chegou "convite" invite

echo "── o ataque da 1.307 ──"
criar ataque1317; entrar; VEZES=0
for i in 1 2 3; do
  auth PUT /user "$TOKEN" "{\"email\":\"alvo-$i-$CONTA@prova.invalid\",\"password\":\"T$i$SENHA\"}"; [ "$CODIGO" != 200 ] || VEZES=$((VEZES + 1))
done
confere "ATAQUE: e-mail e senha juntos, o Auth aceita os três" "$VEZES" 3
confere "ATAQUE: ao gancho só chegam a troca, que o Brizu descarta, e o aviso de senha trocada" "$(tipos)" "email_change password_changed_notification"
confere "ATAQUE: e o aviso vai para o e-mail da própria conta" "$(pedido password_changed_notification user.email)" "$EMAIL"

echo "── o gancho responde erro ──"
criar caido1317; docker exec "$BRIZU_DB_CONTAINER" touch /tmp/gancho-erro
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; [ "$CODIGO" != 200 ] && ok "quem pediu fica sabendo (HTTP $CODIGO)" || falha "o Auth respondeu sucesso"
confere "e o Auth desfaz o pedido: um link que tivesse saído estaria morto" "$(echo "select coalesce(recovery_token, '') = '' from auth.users where id = '$CONTA'" | db)" t
docker exec "$BRIZU_DB_CONTAINER" rm /tmp/gancho-erro
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; confere "de volta, o pedido seguinte passa na hora" "$CODIGO" 200

confere "com o gancho ligado, o Auth não mandou e-mail nenhum pelo SMTP" "$(docker exec "$BRIZU_DB_CONTAINER" sh -c 'ls /tmp/emails | wc -l' | tr -d ' ')" 0

if [ "${GRAVAR_PEDIDOS:-}" = "1" ]; then
  docker exec "$BRIZU_DB_CONTAINER" sh -c 'cat $(ls -tr /tmp/pedidos/*.json)' | node -e '
    let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
      const um={};for(const l of t.replace(/\}\{"/g,"}\n{\"").split("\n").filter(Boolean)){const p=JSON.parse(l);um[p.email_data.email_action_type]=p}
      process.stdout.write(JSON.stringify(Object.values(um),null,2)+"\n")})' > "$(dirname "$0")/../../tests/fixtures/pedidos-do-gancho-de-email.json"
fi
[ "$FALHAS" -eq 0 ] && { echo "ok: o gancho de e-mail no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
