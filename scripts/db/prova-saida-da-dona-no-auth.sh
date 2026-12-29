#!/bin/sh
# Item 1.207 no Auth de verdade: quem tem só a senha não tranca a dona fora, e quem adivinha o código continua barrado. Roda por
#   ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-saida-da-dona-no-auth.sh sh scripts/db/ensaio-descartavel.sh
# Contas sintéticas; os e-mails ficam no servidor falso, dentro do contêiner que o ensaio apaga.
# O login do Google não tem provedor aqui: a transação dele é repetida no banco com o usuário do Auth.
set -u
: "${BRIZU_DB_CONTAINER:?rode pelo ensaio-descartavel}" "${BRIZU_AUTH_CONTAINER:?rode com ENSAIO_PROVA_COM_AUTH}"
. "$(dirname "$0")/auth-do-ensaio.sh"
. "$(dirname "$0")/envio-falso-do-ensaio.sh"
INVASOR=""; trap '[ -z "$INVASOR" ] || kill "$INVASOR" 2>/dev/null' EXIT

# a porta do servidor (src/lib/conta/segundo-fator.functions.ts): conta a tentativa e só depois fala com o resto do banco
db <<'SQL' >/dev/null
CREATE FUNCTION ensaio.porta(_conta uuid, _sessao uuid, _acao text, _ip text, _codigo text DEFAULT 'x') RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text := public.brizu_tentativa_do_fator(_conta, _sessao, _acao, _ip); h constant text := encode(sha256(convert_to(_codigo || _sessao, 'UTF8')), 'hex');
BEGIN
  IF v <> 'pode' THEN RETURN v; END IF;
  RETURN CASE _acao WHEN 'pedir' THEN public.brizu_pedir_codigo_do_segundo_fator(_conta, _sessao, h)
                    WHEN 'conferir' THEN public.brizu_conferir_codigo_do_segundo_fator(_conta, _sessao, h, false)::text ELSE 'pode' END;
END $$;
SQL
porta() { echo "select ensaio.porta('$CONTA', '$SESSAO', '$1', '${2:-10.0.0.1}', '${3:-x}')" | db; }
origem() { echo "select private.brizu_origem_da_sessao('$CONTA', '$SESSAO')" | db; }
pelo_link() { # a sessão que o link do e-mail abre no navegador, no fluxo que o app usa (sem PKCE)
  abrir_link "$(link_do_email "$EMAIL")"
  TOKEN=$(do_destino access_token); RENOVA=$(do_destino refresh_token); SESSAO=""
  [ -n "$TOKEN" ] && SESSAO=$(claim "$TOKEN" session_id) || falha "o link não abriu a sessão"
}

echo "── de onde a sessão nasceu ──"
criar senha; entrar; confere "senha: comum" "$(origem)" comum
auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"; sessao_aberta; confere "renovada: continua comum" "$(origem)" comum
# o link pedido e não aberto não pode sobrar para outra entrada
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; confere "o esqueci a senha manda o e-mail" "$(quantos_emails "$EMAIL")" 1
entrar; confere "senha, com um link pedido e não aberto: comum" "$(origem)" comum
pelo_link; confere "link do esqueci a senha: e-mail" "$(origem)" email
auth POST "/token?grant_type=refresh_token" "" "{\"refresh_token\":\"$RENOVA\"}"; sessao_aberta; confere "renovada: continua e-mail" "$(origem)" email
entrar; confere "a sessão seguinte, com senha: comum" "$(origem)" comum

criar link; auth POST /otp "" "{\"email\":\"$EMAIL\",\"create_user\":false}"; pelo_link; confere "link de entrada por e-mail: e-mail" "$(origem)" email

criar pkce
VERIFICADOR=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
DESAFIO=$(printf %s "$VERIFICADOR" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>process.stdout.write(require("crypto").createHash("sha256").update(t).digest("base64url")))')
auth POST /recover "" "{\"email\":\"$EMAIL\",\"code_challenge\":\"$DESAFIO\",\"code_challenge_method\":\"s256\"}"
abrir_link "$(link_do_email "$EMAIL")"
auth POST "/token?grant_type=pkce" "" "{\"auth_code\":\"$(do_destino code)\",\"code_verifier\":\"$VERIFICADOR\"}"; sessao_aberta
confere "PKCE, que o app não usa: abre a sessão" "$CODIGO" 200
confere "PKCE: comum, porque a sessão nasce em outra transação" "$(origem)" comum

for tipo in WhatsApp chave suporte; do
  criar "servidor-$(printf %s "$tipo" | tr 'A-Z' 'a-z')"
  auth POST /admin/generate_link "$SERVICO" "{\"type\":\"magiclink\",\"email\":\"$EMAIL\"}"; LINK=$(campo hashed_token)
  echo "select public.brizu_registrar_link_do_servidor('$LINK')" | db >/dev/null
  auth POST /verify "" "{\"type\":\"magiclink\",\"token_hash\":\"$LINK\"}"; sessao_aberta
  confere "link do servidor ($tipo), registrado: abre" "$CODIGO" 200
  confere "link do servidor ($tipo): comum" "$(origem)" comum
done
confere "do link fica só o resumo" "$(echo "select count(*) from private.brizu_links_do_servidor l where l::text like '%$LINK%'" | db)" 0

criar google; auth POST /recover "" "{\"email\":\"$EMAIL\"}"
SESSAO=$(echo "begin; set session authorization supabase_auth_admin;
  update auth.users set recovery_token = '', recovery_sent_at = null where id = '$CONTA';
  insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), '$CONTA', now(), now(), 'aal1');
  insert into auth.mfa_amr_claims (id, session_id, authentication_method, created_at, updated_at) select gen_random_uuid(), id, 'oauth', now(), now() from auth.sessions where user_id = '$CONTA';
  select id from auth.sessions where user_id = '$CONTA'; commit" | db | tail -n 1)
confere "Google, com a limpeza dos links na mesma transação: externo" "$(origem)" externo

criar troca; entrar; auth POST /recover "" "{\"email\":\"$EMAIL\"}"
auth PUT /user "$TOKEN" "{\"password\":\"Nova$SENHA\"}"; confere "conta sem segundo fator troca a senha" "$CODIGO" 200
confere "a troca de senha, que também limpa o link, não dá a marca" "$(origem)" comum

echo "── o invasor com a senha, em laço, e a dona recuperando a conta ──"
criar dona; entrar; codigo_por_email true; entrar; TOKEN_DELE=$TOKEN; SESSAO_DELE=$SESSAO
docker exec -i -e CONTA="$CONTA" -e EMAIL="$EMAIL" -e SENHA="$SENHA" "$BRIZU_DB_CONTAINER" sh -s > /dev/null 2>&1 <<'DENTRO' &
  n=0
  while [ ! -e /tmp/invasor-pare ]; do
    n=$((n + 1))
    s=$(curl -s -m 20 -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\"}" 'http://127.0.0.1:9999/token?grant_type=password' | sed -n 's/.*"access_token":"[^.]*\.\([^.]*\)\..*/\1/p' | tr '_-' '/+' | sed 's/$/==/' | base64 -d 2>/dev/null | grep -oE '"session_id":"[0-9a-f-]+"' | cut -d'"' -f4)
    [ -n "$s" ] || continue
    for a in pedir conferir recuperar saida saida-conferir; do for i in 1 2 3 4 5 6; do
      echo "insert into ensaio.pedidos (conta, numero, resposta) select '$CONTA', '$a', ensaio.porta('$CONTA', '$s', '$a', '10.1.$n.$i', '$a$i');"
    done; done | psql -X -q -U supabase_admin -d postgres
  done
DENTRO
INVASOR=$!
i=0; until [ "$(echo "select count(distinct numero) from ensaio.pedidos where conta = '$CONTA' and resposta = 'use_o_email'" | db)" = 5 ] || [ $i -ge 60 ]; do sleep 1; i=$((i + 1)); done
[ $i -lt 60 ] && ok "ele encheu as cinco portas da conta comum" || falha "o invasor não encheu as portas"
entrar; confere "a dona, só com a senha, é mandada para o e-mail" "$(porta pedir)" use_o_email
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; confere "ela pede o link" "$CODIGO" 200
pelo_link; confere "e entra por ele" "$(origem)" email
auth PUT /user "$TOKEN" "{\"password\":\"Dela$SENHA\"}"; [ "$CODIGO" != 200 ] && ok "a senha nova ainda pede o segundo fator (HTTP $CODIGO)" || falha "a senha mudou sem o segundo fator"
for a in recuperar saida saida-conferir; do confere "a porta $a está aberta para ela" "$(porta "$a")" pode; done
confere "ela pede o código" "$(porta pedir 10.0.0.9 482913)" enviar
confere "ela confere o código" "$(porta conferir 10.0.0.9 482913)" true
libera senha
auth PUT /user "$TOKEN" "{\"password\":\"Dela$SENHA\",\"data\":{\"brizu_liberacao\":\"$LIBERADO\"}}"; confere "e troca a senha, com ele em laço" "$CODIGO" 200
# um login dele que já tinha conferido a senha velha pode terminar depois da troca: por isso a tela pede a saída das outras em seguida
echo "sessões dele abertas no meio da troca: $(echo "select count(*) from auth.sessions where user_id = '$CONTA' and id <> '$SESSAO'" | db)"
auth POST "/logout?scope=others" "$TOKEN" '{}'; confere "a tela pede a saída das outras" "$CODIGO" 204
docker exec "$BRIZU_DB_CONTAINER" touch /tmp/invasor-pare; wait "$INVASOR"; INVASOR=""
confere "nenhum palpite dele acertou" "$(echo "select count(*) from ensaio.pedidos where conta = '$CONTA' and resposta = 'true'" | db)" 0
echo "ele tentou $(echo "select count(*) from ensaio.pedidos where conta = '$CONTA'" | db) vezes"
auth GET /user "$TOKEN_DELE" ''; [ "$CODIGO" != 200 ] && ok "a sessão dele caiu (HTTP $CODIGO)" || falha "a sessão do invasor continua"
confere "só a sessão dela ficou" "$(echo "select string_agg(id::text, ',') from auth.sessions where user_id = '$CONTA'" | db)" "$SESSAO"
entrar; [ -z "$TOKEN" ] && ok "a senha vazada não entra mais" || falha "a senha vazada ainda entra"
SENHA_DA_CONTA=Dela$SENHA; entrar; confere "a senha nova entra" "$CODIGO" 200

echo "── contraprova: sem a origem, o invasor tranca a dona ──"
criar trancada; entrar; codigo_por_email true; entrar
GUARDADA=$(echo "select pg_get_functiondef('private.brizu_origem_da_sessao(uuid,uuid)'::regprocedure)" | db)
echo "create or replace function private.brizu_origem_da_sessao(_usuario uuid, _sessao uuid) returns text language sql stable as 'select ''comum''::text'" | db
for i in 1 2 3; do entrar; for j in 1 2 3 4 5; do porta pedir "10.2.$i.$j" >/dev/null; done; done
auth POST /recover "" "{\"email\":\"$EMAIL\"}"; pelo_link
confere "contraprova: pelo link do e-mail, ela é recusada" "$(porta pedir 10.0.0.9)" use_o_email
printf '%s;\n' "$GUARDADA" | db; confere "com a regra de volta, passa" "$(porta pedir 10.0.0.9 1)" enviar

echo "── quem adivinha, com 50 sessões ──"
adivinhar() { # <sessões, uma por linha>: 10 palpites por sessão, cada um de um IP
  { echo "create temp table r (v text);"; k=0; for s in $1; do k=$((k + 1)); for j in 1 2 3 4 5 6 7 8 9 10; do
      echo "insert into r select ensaio.porta('$CONTA', '$s', 'conferir', '10.$k.$j.$2', 'palpite$j');"; done; done
    echo "select count(*) filter (where v = 'false') from r;"; } | db
}
criar alvo; entrar; codigo_por_email true; SESSOES=""
for i in $(seq 1 50); do entrar; SESSOES="$SESSOES $SESSAO"; done
confere "500 palpites de 50 sessões e 500 IPs: só 20 chegam ao código" "$(adivinhar "$SESSOES" 1)" 20
TOTAL=20
for volta in 2 3 4 5 6 7; do
  # passam os 15 minutos: só vencem as contas curtas
  echo "update public.rate_limit_buckets set expira_em = now() - interval '1 second', window_start = window_start - interval '1 hour' where key like 'segundo-fator:conferir:%' and key not like '%conta-dia%'" | db
  TOTAL=$((TOTAL + $(adivinhar "$SESSOES" "$volta")))
done
confere "o dia inteiro: no máximo 100" "$TOTAL" 100
criar caixa; entrar; codigo_por_email true; auth POST /recover "" "{\"email\":\"$EMAIL\"}"; pelo_link
confere "a sessão do e-mail também tem teto: 10 por sessão" "$(adivinhar "$SESSAO" 1)" 10
confere "e a recusa dela não manda para o e-mail de novo" "$(porta conferir 10.9.9.9)" aguarde

echo "── a marca morre com a sessão ──"
auth POST "/logout?scope=local" "$TOKEN" '{}'; confere "ela sai" "$CODIGO" 204
confere "a marca foi junto" "$(echo "select count(*) from private.brizu_sessoes_do_email where session_id = '$SESSAO'" | db)" 0

[ "$FALHAS" -eq 0 ] && { echo "ok: a saída da dona, no Auth de verdade"; exit 0; }
echo "FALHAS: $FALHAS"; exit 1
