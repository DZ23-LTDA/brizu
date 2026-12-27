#!/bin/sh
# Item 1.165 no Auth de verdade: o que só ele responde sobre a sessão de suporte. Roda por
#   ENSAIO_PROVA_COM_AUTH=scripts/db/prova-suporte-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# Contas sintéticas, sem e-mail enviado, tudo dentro do contêiner que o ensaio apaga.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
export MSYS_NO_PATHCONV=1
FALHAS=0
ok() { echo "ok: $1"; }
falha() { echo "FALHOU: $1"; FALHAS=$((FALHAS + 1)); }
confere() { if [ "$2" = "$3" ]; then ok "$1"; else falha "$1 (queria $3, veio $2)"; fi; }
db() { docker exec -i "$BRIZU_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres; }
# auth <método> <caminho> <token> <corpo>: guarda a resposta em $CORPO e o código em $CODIGO
auth() {
  RESPOSTA=$(printf '%s' "$4" | docker exec -i -e T="$3" "$BRIZU_DB_CONTAINER" sh -c \
    'curl -s -m 20 -X "$0" -H "Authorization: Bearer $T" -H "Content-Type: application/json" --data-binary @- -w "\n%{http_code}" "http://127.0.0.1:9999$1"' \
    "$1" "$2")
  CODIGO=$(printf '%s' "$RESPOSTA" | tail -n 1)
  CORPO=$(printf '%s' "$RESPOSTA" | sed '$d')
}
campo() { printf '%s' "$CORPO" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{let v;try{v=JSON.parse(t)}catch{}for(const c of process.argv[1].split("."))v=v?.[c];process.stdout.write(String(v??""))})' "$1"; }
claim() { printf '%s' "$1" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const c=JSON.parse(Buffer.from(t.split(".")[1],"base64url"));process.stdout.write(typeof c[process.argv[1]]==="object"?JSON.stringify(c[process.argv[1]]):String(c[process.argv[1]]??""))})' "$2"; }

# a chave de serviço é assinada com o segredo sorteado do ensaio, lido de dentro do contêiner e nunca mostrado
SERVICO=$(docker exec "$BRIZU_AUTH_CONTAINER" sh -c 'printf %s "$GOTRUE_JWT_SECRET"' | node -e '
  const c=require("crypto");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const b=o=>Buffer.from(JSON.stringify(o)).toString("base64url"),n=Math.floor(Date.now()/1000);
    const t=b({alg:"HS256",typ:"JWT"})+"."+b({role:"service_role",aud:"authenticated",iat:n,exp:n+3600});
    process.stdout.write(t+"."+c.createHmac("sha256",s).update(t).digest("base64url"))})')
SENHA=$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')Aa1

auth POST /admin/users "$SERVICO" "{\"email\":\"dona.s425@prova.invalid\",\"password\":\"$SENHA\",\"email_confirm\":true}"
DONA=$(campo id)
[ -n "$DONA" ] || { echo "FALHOU: o Auth não criou a conta sintética (HTTP $CODIGO)"; exit 1; }
EQUIPE=$(echo "select gen_random_uuid()" | db)
EQUIPE_S=$(echo "select gen_random_uuid()" | db)
LOJA=$(echo "select gen_random_uuid()" | db)
db <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at)
VALUES ('$EQUIPE', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'equipe.s425@prova.invalid', now());
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES ('$EQUIPE_S', '$EQUIPE', now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES ('$EQUIPE', 'super_admin');
INSERT INTO public.shops (ramos, id, name, slug, owner_id) VALUES (ARRAY['barbearia'], '$LOJA', 'Prova', 'prova-s425-auth', '$DONA');
SQL

entrar() { auth POST "/token?grant_type=password" "" "{\"email\":\"dona.s425@prova.invalid\",\"password\":\"$1\"}"; }
entrar "$SENHA"; confere "a dona entra com a senha" "$CODIGO" 200
DELA=$(campo access_token)
ANTES=$(echo "select last_sign_in_at from auth.users where id = '$DONA'" | db)

# o que o servidor faz: registra, gera o link, consome o link e liga a sessão
ID=$(echo "select public.brizu_suporte_preparar('$EQUIPE', '$EQUIPE_S', '$DONA', '$LOJA', 'prova') ->> 'id'" | db)
[ -n "$ID" ] || { echo "FALHOU: a entrada não foi preparada"; exit 1; }
auth POST /admin/generate_link "$SERVICO" '{"type":"magiclink","email":"dona.s425@prova.invalid"}'
confere "o link é gerado com a trava ligada" "$CODIGO" 200
RESUMO=$(campo hashed_token)
auth POST /verify "" "{\"type\":\"magiclink\",\"token_hash\":\"$RESUMO\"}"
confere "o servidor consome o link" "$CODIGO" 200
SUPORTE=$(campo access_token); RENOVA=$(campo refresh_token)
SESSAO=$(claim "$SUPORTE" session_id)
[ -n "$SESSAO" ] && ok "o token traz session_id" || falha "o token não traz session_id: PARE, o desenho não vale"
echo "select public.brizu_suporte_ligar('$ID', '$SESSAO') is not null" | db | grep -qx t && ok "a sessão ficou registrada" || falha "não ligou"
auth POST /verify "" "{\"type\":\"magiclink\",\"token_hash\":\"$RESUMO\"}"
[ "$CODIGO" != 200 ] && ok "o link não vale duas vezes" || falha "o link valeu de novo"

auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"
confere "a sessão de suporte renova" "$CODIGO" 200
SUPORTE=$(campo access_token); RENOVA=$(campo refresh_token)
confere "o session_id é o mesmo depois de renovar" "$(claim "$SUPORTE" session_id)" "$SESSAO"

# chamadas DIRETAS ao Auth, com o token do suporte
atacar() { # <nome> <método> <caminho> <corpo>
  auth "$2" "$3" "$SUPORTE" "$4"
  case "$CODIGO" in 2*) falha "ATAQUE: $1 passou" ;; *) ok "ATAQUE recusado: $1 (HTTP $CODIGO)" ;; esac
}
RESUMO_ANTES=$(echo "select md5(encrypted_password) || email || coalesce(phone, '') from auth.users where id = '$DONA'" | db)
atacar "trocar a senha" PUT /user "{\"password\":\"Outra$SENHA\"}"
atacar "trocar a senha dizendo a atual" PUT /user "{\"password\":\"Outra$SENHA\",\"current_password\":\"$SENHA\"}"
atacar "trocar o e-mail" PUT /user '{"email":"outra.s425@prova.invalid"}'
atacar "trocar o telefone" PUT /user '{"phone":"5511900000425"}'
atacar "criar segundo fator" POST /factors '{"factor_type":"totp","friendly_name":"suporte"}'
confere "nada mudou na conta" "$(echo "select md5(encrypted_password) || email || coalesce(phone, '') from auth.users where id = '$DONA'" | db)" "$RESUMO_ANTES"
confere "nenhum fator ficou" "$(echo "select count(*) from auth.mfa_factors where user_id = '$DONA'" | db)" 0
auth DELETE "/admin/users/$DONA" "$SERVICO" '{}'
case "$CODIGO" in 2*) falha "ATAQUE: a conta foi excluída com o suporte aberto" ;; *) ok "ATAQUE recusado: excluir a conta (HTTP $CODIGO)" ;; esac

entrar "$SENHA"; confere "a dona continua entrando com o suporte aberto" "$CODIGO" 200
DELA=$(campo access_token)
echo "último acesso: antes $ANTES; depois $(echo "select last_sign_in_at from auth.users where id = '$DONA'" | db); guardado $(echo "select ultimo_acesso_antes from private.brizu_sessoes_de_suporte where id = '$ID'" | db)"

# a dona encerra: a renovação e o token param, e a senha volta a mudar
echo "select public.brizu_suporte_encerrar('$ID', '$DONA')" | db | grep -qx t && ok "a dona encerrou" || falha "não encerrou"
auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"
[ "$CODIGO" != 200 ] && ok "ATAQUE recusado: renovar depois de encerrada (HTTP $CODIGO)" || falha "ATAQUE: renovou depois de encerrada"
auth GET /user "$SUPORTE" ''
[ "$CODIGO" != 200 ] && ok "ATAQUE recusado: o token não vale mais no Auth (HTTP $CODIGO)" || falha "ATAQUE: o Auth ainda aceita o token"
auth PUT /user "$DELA" "{\"password\":\"Nova$SENHA\",\"current_password\":\"$SENHA\"}"
confere "a dona troca a senha depois de encerrar" "$CODIGO" 200

# contraprova: sem o gatilho, o ataque passa. É o que prova que quem recusa é a trava
echo "alter table auth.users disable trigger aa_brizu_guarda_credencial" | db
echo "select private.brizu_suporte_protegido()" | db | grep -qx f && ok "sem o gatilho a entrada fica fechada" || falha "a entrada abriria sem o gatilho"
db <<SQL
INSERT INTO private.brizu_sessoes_de_suporte (user_id, shop_id, ator, ator_sessao, motivo, vale_ate)
VALUES ('$DONA', '$LOJA', '$EQUIPE', '$EQUIPE_S', 'contraprova', now() + interval '5 minutes');
SQL
auth POST /admin/generate_link "$SERVICO" '{"type":"magiclink","email":"dona.s425@prova.invalid"}'
auth POST /verify "" "{\"type\":\"magiclink\",\"token_hash\":\"$(campo hashed_token)\"}"
auth PUT /user "$(campo access_token)" "{\"password\":\"Ataque$SENHA\"}"
confere "contraprova: sem o gatilho a senha seria trocada" "$CODIGO" 200

[ "$FALHAS" -eq 0 ] && { echo "ok: a sessão de suporte no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
