#!/bin/sh
# Item 1.202 no Auth de verdade: conta com segundo fator só muda credencial com a liberação da sessão que o conferiu. Roda por
#   ENSAIO_PROVA_COM_AUTH=scripts/db/prova-segundo-fator-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# O invasor, com a senha e uma sessão aberta, repete o pedido dele sem parar ENQUANTO a dona faz o dela.
# Contas sintéticas, sem e-mail nem SMS enviado, tudo dentro do contêiner que o ensaio apaga.
# O login do Google não tem provedor aqui: essa mudança é gravada com o usuário do Auth no banco, que é o que ele faria.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"
N=0
FALSO=$(printf 'a%.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16); FALSO=$FALSO$FALSO$FALSO$FALSO
LOG=$(mktemp); INVASOR=""
trap 'rm -f "$LOG"; [ -z "$INVASOR" ] || kill "$INVASOR" 2>/dev/null' EXIT

criar() { # <apelido>: a conta fica em $CONTA e o e-mail em $EMAIL
  EMAIL="$1.s3572@prova.invalid"; SENHA_DA_CONTA=$SENHA
  auth POST /admin/users "$SERVICO" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\",\"email_confirm\":true}"
  CONTA=$(campo id)
  [ -n "$CONTA" ] || { echo "FALHOU: o Auth não criou a conta $1 (HTTP $CODIGO)"; exit 1; }
}
entrar() { # a sessão fica em $TOKEN e $SESSAO
  auth POST "/token?grant_type=password" "" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA_DA_CONTA\"}"
  TOKEN=$(campo access_token); RENOVA=$(campo refresh_token); SESSAO=""
  [ -z "$TOKEN" ] || SESSAO=$(claim "$TOKEN" session_id)
}
codigo_por_email() { # <liga: true|false>: o que o servidor do Brizu faz quando a pessoa digita o código
  N=$((N + 1)); RESUMO=$(printf '%s' "$SESSAO$N" | sha256sum | cut -c1-64)
  echo "delete from private.brizu_codigo_do_segundo_fator where user_id = '$CONTA'" | db
  echo "select public.brizu_pedir_codigo_do_segundo_fator('$CONTA', '$SESSAO', '$RESUMO')" | db >/dev/null
  confere "o código por e-mail foi conferido" "$(echo "select public.brizu_conferir_codigo_do_segundo_fator('$CONTA', '$SESSAO', '$RESUMO', $1)" | db)" t
}
envelhecer() { # a conferência passa a ter 20 minutos
  echo "update private.brizu_sessao_confirmada set confirmada_em = now() - interval '20 minutes' where user_id = '$CONTA';
        update auth.mfa_amr_claims set updated_at = now() - interval '20 minutes' where session_id in (select id from auth.sessions where user_id = '$CONTA')" | db
}
totp() { # <segredo em base32>
  node -e 'const c=require("crypto"),A="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let b="";for(const x of process.argv[1].replace(/=+$/,""))b+=A.indexOf(x).toString(2).padStart(5,"0");
    const k=Buffer.from(b.match(/.{8}/g).map(x=>parseInt(x,2))),m=Buffer.alloc(8);m.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
    const h=c.createHmac("sha1",k).update(m).digest(),o=h[19]&15;process.stdout.write(String((h.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,"0"))' "$1"
}
conferir_aplicativo() { # <fator> <segredo>: devolve a sessão nova em $TOKEN
  auth POST "/factors/$1/challenge" "$TOKEN" '{}'
  auth POST "/factors/$1/verify" "$TOKEN" "{\"challenge_id\":\"$(campo id)\",\"code\":\"$(totp "$2")\"}"
  [ "$CODIGO" != 200 ] || TOKEN=$(campo access_token)
}
libera() { # <tipo> <valor>: a tela, pela API, na sessão $SESSAO. O segredo, ou a situação, fica em $LIBERADO
  LIBERADO=$(echo "begin; select set_config('request.jwt.claims', '{\"sub\":\"$CONTA\",\"session_id\":\"$SESSAO\",\"role\":\"authenticated\"}', true);
    set local role authenticated;
    select coalesce(r ->> 'segredo', r ->> 'situacao') from public.brizu_liberar_credencial('$1', '${2:-}') r; commit" | db 2>&1 | tail -n 1)
}
google() { # <e-mail do login>: 200 quando o banco deixa ligar
  if echo "set session authorization supabase_auth_admin;
     insert into auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
     values (gen_random_uuid(), '$CONTA', 'google', gen_random_uuid()::text, '{\"email\":\"$1\",\"email_verified\":true}', now(), now())" | db >/dev/null 2>&1
  then CODIGO=200; else CODIGO=500; fi
}
tentar() { # <telefone|aplicativo|google|email|senha>: o pedido do invasor, na sessão $TOKEN
  T=$((${T:-0} + 1))
  case "$1" in
    telefone) auth PUT /user "$TOKEN" "{\"phone\":\"5511966$(printf %06d "$T")\"}" ;;
    aplicativo) auth POST /factors "$TOKEN" "{\"factor_type\":\"totp\",\"friendly_name\":\"dele$T #$FALSO\"}" ;;
    google) google invasor@prova.invalid ;;
    email) auth PUT /user "$TOKEN" "{\"email\":\"dele$T.s3572@prova.invalid\"}" ;;
    senha) auth PUT /user "$TOKEN" "{\"password\":\"Dele$T$SENHA\",\"data\":{\"brizu_liberacao\":\"$FALSO\"}}" ;;
  esac
}
CINCO="telefone aplicativo google email senha"
retrato() {
  echo "select md5(coalesce(u.encrypted_password, '')) || u.email || coalesce(u.phone, '') || coalesce(u.email_change, '') || coalesce(u.phone_change, '')
     || (select count(*) from auth.identities i where i.user_id = u.id) || '/' || (select count(*) from auth.mfa_factors f where f.user_id = u.id)
     || '/' || (select count(*) from auth.sessions s where s.user_id = u.id)
     from auth.users u where u.id = '$CONTA'" | db
}
# roda dentro do contêiner do banco: por fora, cada pedido abre um processo, e uma volta dele passava dos 2 minutos da liberação
invasor_comeca() { # <o que ele tenta>: na sessão dele, sem parar, até invasor_para
  : > "$LOG"
  docker exec "$BRIZU_DB_CONTAINER" rm -f /tmp/invasor-pare
  docker exec -i -e T="$TOKEN_DELE" -e FALSO="$FALSO" -e CONTA="$CONTA" -e SENHA="$SENHA" "$BRIZU_DB_CONTAINER" sh -s -- $1 >> "$LOG" 2>/dev/null <<'DENTRO' &
    pede() { curl -s -m 20 -X "$1" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d "$3" -w '\n%{http_code}' "http://127.0.0.1:9999$2"; }
    n=0
    while [ ! -e /tmp/invasor-pare ]; do
      n=$((n + 1))
      for m in "$@"; do
        case "$m" in
          telefone) c=$(pede PUT /user "{\"phone\":\"5511977$(printf %06d $n)\"}" | tail -n 1) ;;
          aplicativo) c=$(pede POST /factors "{\"factor_type\":\"totp\",\"friendly_name\":\"dele$n #$FALSO\"}" | tail -n 1) ;;
          email) c=$(pede PUT /user "{\"email\":\"invasor$n.s3572@prova.invalid\"}" | tail -n 1) ;;
          senha) c=$(pede PUT /user "{\"password\":\"Dele$n$SENHA\",\"data\":{\"brizu_liberacao\":\"$FALSO\"}}" | tail -n 1) ;;
          google) psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "set session authorization supabase_auth_admin" -c "insert into auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
              values (gen_random_uuid(), '$CONTA', 'google', gen_random_uuid()::text, '{\"email\":\"invasor@prova.invalid\",\"email_verified\":true}', now(), now())" >/dev/null 2>&1 && c=200 || c=500 ;;
        esac
        echo "$m $c"
        # e apaga o aplicativo que ela estiver cadastrando
        [ "$m" != aplicativo ] || for f in $(pede GET /user '' | grep -o '"factors":\[.*' | grep -oE '"id":"[0-9a-f-]{36}"' | cut -d'"' -f4); do
          pede DELETE "/factors/$f" '{}' >/dev/null; echo "apagar-fator"
        done
      done
    done
DENTRO
  INVASOR=$!
}
ele_tenta() { # espera duas voltas inteiras do invasor, já com a liberação da dona aberta
  ate=$(($(wc -l < "$LOG") + 40)); i=0
  while [ "$(wc -l < "$LOG")" -lt "$ate" ] && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
  [ $i -lt 60 ] || falha "o invasor parou de tentar"
}
invasor_para() { # <quando>
  docker exec "$BRIZU_DB_CONTAINER" touch /tmp/invasor-pare; wait "$INVASOR"; INVASOR=""
  if grep -qE ' 2[0-9][0-9]$' "$LOG"; then falha "ATAQUE: $1, o invasor trocou: $(grep -E ' 2[0-9][0-9]$' "$LOG" | sort | uniq -c | tr '\n' ';')"
  else ok "ATAQUE recusado: $1, $(grep -c ' ' "$LOG") pedidos ($(sort "$LOG" | uniq -c | awk '{print $2, $3 "x" $1}' | tr '\n' ' '))"; fi
}
valor() { echo "select $1 from auth.users u where u.id = '$CONTA'" | db; }

desligar_email() { echo "select public.brizu_desligar_codigo_por_email('$CONTA', '$SESSAO')" | db 2>&1 | grep -oE '^(t|f)$|falta_segundo_fator' | head -1; }

# contraprova: sem os gatilhos, quem só tem a senha troca os cinco. É o que prova que quem recusa são eles
gatilhos() { # <disable|enable>
  echo "alter table auth.users $1 trigger ab_brizu_exige_liberacao; alter table auth.users $1 trigger zz_brizu_confere_o_segredo;
        alter table auth.identities $1 trigger ab_brizu_exige_liberacao; alter table auth.mfa_factors $1 trigger ab_brizu_exige_liberacao" | db
}
criar sem-a-regra; entrar; codigo_por_email true; envelhecer; entrar
gatilhos disable
for m in $CINCO; do tentar "$m"; confere "contraprova: sem os gatilhos, só a senha troca $m" "$CODIGO" 200; done
gatilhos enable

# contraprova da regra antiga: a liberação aberta pela dona valia para a conta. O invasor troca na vez dela
criar regra-antiga; entrar; TOKEN_DELE=$TOKEN; entrar; codigo_por_email true; TOKEN_DELA=$TOKEN
GUARDADAS=$(echo "select string_agg(pg_get_functiondef(f::regprocedure), E';\n') from unnest(array['private.brizu_usar_liberacao(uuid,text,text)',
  'private.brizu_confere_o_segredo()']) f" | db)
echo "create or replace function private.brizu_usar_liberacao(_usuario uuid, _tipo text, _valor text) returns boolean language sql security definer
        set search_path = pg_catalog as 'select exists (select 1 from private.brizu_liberacoes_abertas(_usuario, _tipo))';
      create or replace function private.brizu_confere_o_segredo() returns trigger language plpgsql as 'begin return null; end'" | db
for m in telefone senha; do
  libera "$m" 5511955000000; TOKEN=$TOKEN_DELE; tentar "$m"; confere "contraprova: com a liberação da conta, o invasor troca $m na vez dela" "$CODIGO" 200; TOKEN=$TOKEN_DELA
done
printf '%s;\n' "$GUARDADAS" | db
confere "a regra voltou" "$(echo "select pg_get_functiondef('private.brizu_confere_o_segredo()'::regprocedure) like '%recusar_mudanca%'" | db)" t

# só com a senha, nada passa
criar parada; entrar; codigo_por_email true; envelhecer; entrar; TOKEN_DELE=$TOKEN
ANTES=$(retrato); invasor_comeca "$CINCO"; ele_tenta; invasor_para "só com a senha"
confere "nada mudou, nem a sessão da dona caiu" "$(retrato)" "$ANTES"

# a dona troca, com o invasor tentando os cinco ao mesmo tempo
criar dona; entrar; TOKEN_DELE=$TOKEN; entrar; codigo_por_email true
invasor_comeca "$CINCO"
libera telefone 5511955000001; confere "ela libera o telefone" "$LIBERADO" liberada; ele_tenta
auth PUT /user "$TOKEN" '{"phone":"5511955000001"}'; confere "ela troca o telefone, com o invasor tentando" "$CODIGO" 200
libera identidade google; confere "ela libera o Google" "$LIBERADO" liberada; ele_tenta
google "$EMAIL"; confere "ela liga o Google, com o invasor tentando" "$CODIGO" 200
libera senha; ele_tenta
auth GET /user "$TOKEN" ''; confere "a tentativa desfeita do invasor não derruba a sessão dela" "$CODIGO" 200
auth PUT /user "$TOKEN" "{\"password\":\"Dela$SENHA\",\"data\":{\"brizu_liberacao\":\"$LIBERADO\"}}"
confere "ela troca a senha, com o invasor tentando" "$CODIGO" 200
SEGREDO_USADO=$LIBERADO
invasor_para "enquanto a dona troca telefone, Google e senha"
confere "o telefone é o dela" "$(valor u.phone)" 5511955000001
confere "um Google só, o dela" "$(echo "select string_agg(identity_data ->> 'email', ',') from auth.identities where user_id = '$CONTA' and provider = 'google'" | db)" "$EMAIL"
auth GET /user "$TOKEN_DELE" ''; [ "$CODIGO" != 200 ] && ok "a sessão do invasor caiu com a senha nova (HTTP $CODIGO)" || falha "a sessão do invasor continua"
entrar; [ -z "$TOKEN" ] && ok "a senha antiga não entra mais" || falha "a senha antiga ainda entra"
SENHA_DA_CONTA=Dela$SENHA; entrar; confere "a senha dela entra" "$CODIGO" 200

# o segredo não fica em lugar nenhum
auth GET /user "$TOKEN" ''
case "$CORPO" in *brizu_liberacao*|*"$SEGREDO_USADO"*) falha "o segredo volta no GET /user" ;; *) ok "o segredo não está no GET /user" ;; esac
auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"; confere "a sessão se renova" "$CODIGO" 200
case "$(claim "$(campo access_token)" user_metadata)" in *brizu_liberacao*) falha "o segredo está no token" ;; *) ok "o segredo não está no token" ;; esac
confere "nem na conta, nem na auditoria do Auth, nem na tabela das liberações" "$(echo "select
  (select count(*) from auth.users u where u::text like '%$SEGREDO_USADO%') + (select count(*) from auth.audit_log_entries a where a::text like '%$SEGREDO_USADO%')
  + (select count(*) from private.brizu_liberacoes l where l::text like '%$SEGREDO_USADO%')" | db)" 0
echo "a auditoria do Auth tem $(echo 'select count(*) from auth.audit_log_entries' | db) registros"
[ "$(docker logs "$BRIZU_AUTH_CONTAINER" 2>&1 | grep -c "$SEGREDO_USADO\|brizu_liberacao")" = 0 ] && ok "nem no registro do Auth" || falha "o segredo está no registro do Auth"
auth PUT /user "$TOKEN" "{\"password\":\"Outra$SENHA\",\"data\":{\"brizu_liberacao\":\"$SEGREDO_USADO\"}}"
[ "$CODIGO" != 200 ] && ok "ATAQUE recusado: o segredo já usado (HTTP $CODIGO)" || falha "ATAQUE: o segredo valeu duas vezes"

# aplicativo: o invasor encheu a lista antes de ela ligar o código por e-mail, e apaga o que ela cadastra
criar aplicativo; entrar; TOKEN_DELE=$TOKEN; entrar; TOKEN_DELA=$TOKEN; TOKEN=$TOKEN_DELE; T=0
for i in 1 2 3 4 5 6 7 8 9 10; do tentar aplicativo; [ "$CODIGO" = 200 ] && { DELE=$(campo id); DELE_S=$(campo totp.secret); }; done
tentar aplicativo; [ "$CODIGO" != 200 ] && ok "a lista está cheia (HTTP $CODIGO)" || falha "a lista não encheu"
TOKEN=$TOKEN_DELA; codigo_por_email true
TOKEN=$TOKEN_DELE; conferir_aplicativo "$DELE" "$DELE_S"; [ "$CODIGO" != 200 ] && ok "ATAQUE recusado: o aplicativo dele, de antes, não passa a valer (HTTP $CODIGO)" || falha "ATAQUE: o aplicativo dele valeu"
invasor_comeca "aplicativo senha"; TOKEN=$TOKEN_DELA
for vez in "desiste no meio" "recomeça"; do
  libera aplicativo; ele_tenta
  auth POST /factors "$TOKEN" "{\"factor_type\":\"totp\",\"friendly_name\":\"Aplicativo #$LIBERADO\"}"; confere "ela cadastra, com o invasor tentando ($vez)" "$CODIGO" 200
  FATOR=$(campo id); SEGREDO=$(campo totp.secret)
done
ele_tenta
conferir_aplicativo "$FATOR" "$SEGREDO"; confere "ela confirma o aplicativo que o invasor tentou apagar" "$CODIGO" 200
invasor_para "enquanto ela cadastra o aplicativo"
grep -q apagar-fator "$LOG" && ok "ele tentou apagar o aplicativo dela" || falha "o invasor não chegou a tentar apagar"
confere "um aplicativo só, o dela, sem o segredo no nome" "$(echo "select string_agg(id::text || friendly_name || status, ',') from auth.mfa_factors where user_id = '$CONTA'" | db)" "${FATOR}Aplicativoverified"
confere "com o aplicativo valendo, ela desliga o código por e-mail" "$(desligar_email)" t
auth DELETE "/factors/$FATOR" "$TOKEN" '{}'; confere "sem liberação, nem ela tira (HTTP $CODIGO)" "$(retrato | cut -d/ -f2)" 1
libera desligar_aplicativo "$FATOR"; auth DELETE "/factors/$FATOR" "$TOKEN" '{}'; confere "com ela, desliga o aplicativo" "$CODIGO" 200

# aplicativo sem o código por e-mail: ele próprio é a conferência
criar com-aplicativo; entrar
auth POST /factors "$TOKEN" '{"factor_type":"totp","friendly_name":"primeiro"}'; confere "conta sem segundo fator cadastra o aplicativo" "$CODIGO" 200
FATOR=$(campo id); SEGREDO=$(campo totp.secret)
conferir_aplicativo "$FATOR" "$SEGREDO"; confere "e o confirma" "$CODIGO" 200
envelhecer; libera telefone 5511955000002; confere "conferência de 20 minutos" "$LIBERADO" confirmar
conferir_aplicativo "$FATOR" "$SEGREDO"; libera telefone 5511955000002; confere "confere de novo, na mesma sessão" "$LIBERADO" liberada
auth PUT /user "$TOKEN" '{"phone":"5511955000002"}'; confere "e troca o telefone" "$CODIGO" 200

# desligar o código por e-mail: vale a conferência da própria sessão
criar desliga; entrar; codigo_por_email true; envelhecer
confere "ATAQUE recusado: conferência de 20 minutos" "$(desligar_email)" falta_segundo_fator
codigo_por_email false; DELA=$SESSAO
entrar; confere "ATAQUE recusado: outra sessão, com a dela conferida" "$(desligar_email)" f
SESSAO=$DELA; confere "a dela desliga" "$(desligar_email)" t

# senha antiga guardada com outro custo: o Auth pode regravá-la no login, e isso não pode barrar a entrada
criar hash-antigo; entrar; codigo_por_email true; envelhecer
for custo in 4 10 12; do
  echo "set session authorization postgres;
        update auth.users set encrypted_password = extensions.crypt('$SENHA', extensions.gen_salt('bf', $custo)) where id = '$CONTA'" | db
  ANTES=$(valor u.encrypted_password); entrar; confere "entra com a senha de custo $custo" "$CODIGO" 200
  [ "$(valor u.encrypted_password)" = "$ANTES" ] && echo "custo $custo: o Auth não regravou a senha" || echo "custo $custo: o Auth regravou a senha"
done

# esqueci minha senha, e a primeira senha de quem só entrou por link
for tipo in recovery magiclink; do
  criar "por-$tipo"; entrar; codigo_por_email true; envelhecer
  [ "$tipo" = recovery ] || echo "set session authorization postgres; update auth.users set encrypted_password = '' where id = '$CONTA'" | db
  auth POST /admin/generate_link "$SERVICO" "{\"type\":\"$tipo\",\"email\":\"$EMAIL\"}"
  auth POST /verify "" "{\"type\":\"$tipo\",\"token_hash\":\"$(campo hashed_token)\"}"; confere "o link $tipo abre a sessão" "$CODIGO" 200
  TOKEN=$(campo access_token); SESSAO=$(claim "$TOKEN" session_id)
  tentar senha; [ "$CODIGO" != 200 ] && ok "ATAQUE recusado: só com o link $tipo, sem o fator (HTTP $CODIGO)" || falha "ATAQUE: o link $tipo trocou a senha sem o fator"
  codigo_por_email false; libera senha
  auth PUT /user "$TOKEN" "{\"password\":\"Dela$SENHA\",\"data\":{\"brizu_liberacao\":\"$LIBERADO\"}}"; confere "com o fator, a senha nova entra ($tipo)" "$CODIGO" 200
done

# o fim do resgate: o invasor tem sessão e o segundo fator da conta; quem resgata só tem o link
criar resgatada; entrar; codigo_por_email true; TOKEN_DELE=$TOKEN
LINK=$(head -c 32 /dev/urandom | sha256sum | cut -c1-64)
echo "insert into private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, estado, user_id, libera_em, link_hash, link_expira)
  values (gen_random_uuid(), 'x', 'Prova', 'nova.s3572@prova.invalid', '11900000000', 'liberado', '$CONTA', now() - interval '1 minute', '$LINK', now() + interval '1 hour')" | db
invasor_comeca "$CINCO"
ABERTO=$(echo "select r ->> 'segredo' from public.brizu_abrir_conclusao_do_resgate('$LINK') r" | db); ele_tenta
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"nova.s3572@prova.invalid\",\"password\":\"Nova$SENHA\",\"email_confirm\":true}"
[ "$CODIGO" != 200 ] && ok "sem o segredo, nem a chave de serviço termina (HTTP $CODIGO)" || falha "terminou sem o segredo"
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"nova.s3572@prova.invalid\",\"password\":\"Nova$SENHA\",\"email_confirm\":true,\"user_metadata\":{\"brizu_liberacao\":\"$ABERTO\"}}"
confere "o resgate termina, com o invasor tentando" "$CODIGO" 200
invasor_para "nos minutos do resgate"
EMAIL=nova.s3572@prova.invalid; SENHA_DA_CONTA=Nova$SENHA; entrar; confere "quem resgatou entra" "$CODIGO" 200

# o primeiro e-mail da conta só de WhatsApp: o servidor conclui, e quem tem outra sessão não passa na frente
EMAIL="wa_s3572@dz23.local"; SENHA_DA_CONTA=$SENHA
auth POST /admin/users "$SERVICO" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\",\"email_confirm\":true}"; CONTA=$(campo id)
entrar; TOKEN_DELE=$TOKEN
echo "insert into private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate) values ('$CONTA', 'email', 'h', now(), now() + interval '5 minutes')" | db
invasor_comeca "email senha"
ABERTO=$(echo "select public.brizu_liberar_primeiro_email('$CONTA', 'primeiro.s3572@prova.invalid')" | db); ele_tenta
auth PUT "/admin/users/$CONTA" "$SERVICO" "{\"email\":\"primeiro.s3572@prova.invalid\",\"password\":\"Nova$SENHA\",\"email_confirm\":true,\"user_metadata\":{\"brizu_liberacao\":\"$ABERTO\"}}"
confere "o primeiro e-mail entra, com o invasor tentando" "$CODIGO" 200
invasor_para "enquanto ela põe o primeiro e-mail"
EMAIL=primeiro.s3572@prova.invalid; SENHA_DA_CONTA=Nova$SENHA; entrar; confere "ela entra com o e-mail e a senha dela" "$CODIGO" 200

# a liberação do cadastro é de quem prova o e-mail. Pedir links e errar o código não limpa nada; provar limpa
EMAIL="cadastro.s3572@prova.invalid"
auth POST /admin/users "$SERVICO" "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\",\"email_confirm\":false}"; CONTA=$(campo id)
# o ensaio não manda e-mail: a marca do envio é gravada aqui. E o fator é o de antes da 20261124003538, que hoje o recusa
echo "update auth.users set confirmation_sent_at = now() where id = '$CONTA';
      alter table auth.mfa_factors disable trigger aa_brizu_guarda_fator_novo;
      insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
      values (gen_random_uuid(), '$CONTA', 'de quem abriu', 'totp', 'verified', 's', now(), now());
      alter table auth.mfa_factors enable trigger aa_brizu_guarda_fator_novo" | db
ANTES=$(retrato)
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; auth POST /otp "" "{\"email\":\"$EMAIL\",\"create_user\":false}"
auth POST /resend "" "{\"type\":\"signup\",\"email\":\"$EMAIL\"}"
auth POST /verify "" "{\"type\":\"email\",\"email\":\"$EMAIL\",\"token\":\"000000\"}"
[ "$CODIGO" != 200 ] && ok "ATAQUE recusado: código errado (HTTP $CODIGO)" || falha "ATAQUE: o código errado valeu"
confere "ATAQUE recusado: sem provar o e-mail, senha e fator ficam" "$(retrato)" "$ANTES"
auth POST /admin/generate_link "$SERVICO" "{\"type\":\"magiclink\",\"email\":\"$EMAIL\"}"
auth POST /verify "" "{\"type\":\"magiclink\",\"token_hash\":\"$(campo hashed_token)\"}"; confere "o dono do e-mail prova e entra" "$CODIGO" 200
confere "e a senha e o fator de quem abriu a conta caíram" \
  "$(echo "select coalesce(encrypted_password, '') = '' and not exists (select 1 from auth.mfa_factors f where f.user_id = u.id) from auth.users u where u.id = '$CONTA'" | db)" t

[ "$FALHAS" -eq 0 ] && { echo "ok: o segundo fator nas credenciais, no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
