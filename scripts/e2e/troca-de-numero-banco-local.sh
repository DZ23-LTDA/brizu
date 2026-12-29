#!/usr/bin/env bash
# e2e da troca de número (20261124003513) com o Auth de verdade. SÓ no banco descartável do GitHub: ele troca o
# contêiner do Auth por um igual que confere o código do SMS, e o do PC serve a outras sessões.
#
# 1. recusa fora do GitHub, app ou Supabase fora do loopback e banco sem as marcas de local;
# 2. sobe o Auth com a mesma imagem e o mesmo ambiente, mais o código fixo do número novo (GOTRUE_SMS_TEST_OTP: para
#    ele o Auth não chama provedor nenhum, e os dados do provedor são inventados). No fim, devolve o Auth de antes;
# 3. cria a conta que ocupa o terceiro número e roda tests/e2e/troca-de-numero.spec.ts e, com outros dois números,
#    tests/e2e/email-da-conta.spec.ts, o "Continuar por aqui" do primeiro e-mail (390 px);
# 4. confere no banco: cada número abre uma conta, o endereço interno acompanhou, a troca está na auditoria e nenhum
#    aviso de e-mail foi criado; o e-mail entrou só na conta de quem usou o link; e apaga as contas, inclusive se o teste
#    falhar.
#
# Com --devolver, só devolve o Auth de antes, se a troca ficou no meio. É o passo seguinte do job, que roda sempre: se o
# GitHub matar este roteiro (tempo esgotado, cancelamento), a limpeza daqui pode não chegar ao fim.
#
# Variáveis: E2E_BASE_URL, E2E_SUPABASE_URL, SUPABASE_DB_CONTAINER, SUPABASE_SERVICE_ROLE_KEY, EVOLUTION_SIMULADA_LOG
# e, para assinar os links, E2E_OTP_SEGREDO: o OTP_HMAC_SECRET sorteado para este job
# (todas do job). O app tem de ter OTP_WA_INSTANCE, senão o código do WhatsApp não sai.
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = "true" ] || { echo "recusado: este e2e troca o Auth e só roda no GitHub" >&2; exit 1; }
: "${E2E_BASE_URL:?E2E_BASE_URL é obrigatória}"
: "${E2E_SUPABASE_URL:?E2E_SUPABASE_URL é obrigatória}"
: "${SUPABASE_SERVICE_ROLE_KEY:?SUPABASE_SERVICE_ROLE_KEY é obrigatória}"
: "${EVOLUTION_SIMULADA_LOG:?EVOLUTION_SIMULADA_LOG é obrigatória}"
DB="${SUPABASE_DB_CONTAINER:?SUPABASE_DB_CONTAINER é obrigatória}"
PW="${E2E_PLAYWRIGHT:-npm exec --no -- playwright}"
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
PROJ="${DB#supabase_db_}"
AUTH="supabase_auth_$PROJ"
PORTA="supabase_kong_$PROJ"
ANTIGO=5511933513801 NOVO=5511933513802 OCUPADO=5511933513803
CODIGO=351302
COM_LINK=5511933513804 SEM_LINK=5511933513805 CAIXA=e2e-continuar-por-aqui@teste.invalid

for url in "$E2E_BASE_URL" "$E2E_SUPABASE_URL"; do
  node -e '
    const u = new URL(process.argv[1]);
    const ok = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
      && u.username === "" && u.password === "";
    if (!ok) { console.error("recusado: " + process.argv[1] + " não é loopback"); process.exit(1); }
  ' "$url"
done

psql_db() { docker exec -i "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }

marcas=$(psql_db <<'SQL'
SELECT (to_regclass('private.ambiente_local') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)))::text;
SQL
)
[ "$marcas" = "true" ] || { echo "recusado: banco sem as marcas de banco local" >&2; exit 1; }

esperar_auth() {
  for _ in $(seq 1 60); do
    curl -fsS --max-time 3 -o /dev/null -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" "$E2E_SUPABASE_URL/auth/v1/health" 2> /dev/null && return 0
    sleep 1
  done
  echo "o Auth não respondeu em 60 s" >&2
  return 1
}

# serve em qualquer ponto da troca: antes de mudar o nome, depois, ou com o Auth do teste já de pé
devolver_auth() {
  if docker container inspect "$AUTH-antes" > /dev/null 2>&1; then
    docker rm -f "$AUTH" > /dev/null 2>&1 || true
    docker rename "$AUTH-antes" "$AUTH" || return 1
  elif [ "$(docker container inspect --format '{{.State.Running}}' "$AUTH" 2> /dev/null)" = "true" ]; then
    return 0
  fi
  docker start "$AUTH" > /dev/null && docker restart "$PORTA" > /dev/null && esperar_auth
}
if [ "${1:-}" = "--devolver" ]; then
  devolver_auth
  echo "o Auth do job é o de antes"
  exit 0
fi
[[ "${E2E_OTP_SEGREDO:-}" =~ ^[0-9a-f]{64}$ ]] || { echo "recusado: E2E_OTP_SEGREDO não é o segredo sorteado para o job" >&2; exit 1; }

CONTAS_DO_TESTE="phone IN ('$ANTIGO', '$NOVO', '$OCUPADO', '$COM_LINK', '$SEM_LINK')
  OR email IN ('wa_$OCUPADO@dz23.local', 'wa_$COM_LINK@dz23.local', 'wa_$SEM_LINK@dz23.local', '$CAIXA')"
AMBIENTE=$(mktemp)
limpar() {
  status=$?
  trap - EXIT
  [ "$status" = 0 ] || docker logs --tail 30 "$AUTH" 2>&1 | grep -iE '"level":"(error|fatal)"' >&2 || true
  psql_db > /dev/null <<SQL || status=1
DELETE FROM public.clients WHERE auth_user_id IN (SELECT id FROM auth.users WHERE $CONTAS_DO_TESTE);
DELETE FROM auth.users WHERE $CONTAS_DO_TESTE;
DELETE FROM public.wa_otp_codes WHERE phone IN ('$ANTIGO', '$NOVO', '$COM_LINK', '$SEM_LINK');
SQL
  devolver_auth || status=1
  rm -f "$AMBIENTE"
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# o ambiente de antes, sem as linhas que mudam
docker inspect "$AUTH" --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -vE '^(GOTRUE_SMS_[A-Z_]*|GOTRUE_EXTERNAL_PHONE_ENABLED)=|^$' > "$AMBIENTE"
cat >> "$AMBIENTE" <<EOF
GOTRUE_EXTERNAL_PHONE_ENABLED=true
GOTRUE_SMS_AUTOCONFIRM=false
GOTRUE_SMS_MAX_FREQUENCY=1s
GOTRUE_SMS_OTP_EXP=600
GOTRUE_SMS_OTP_LENGTH=6
GOTRUE_SMS_PROVIDER=twilio
GOTRUE_SMS_TWILIO_ACCOUNT_SID=inventado-para-o-teste
GOTRUE_SMS_TWILIO_AUTH_TOKEN=inventado-para-o-teste
GOTRUE_SMS_TWILIO_MESSAGE_SERVICE_SID=inventado-para-o-teste
GOTRUE_SMS_TEST_OTP=$NOVO:$CODIGO
EOF
IMAGEM=$(docker inspect "$AUTH" --format '{{.Config.Image}}')
REDE=$(docker inspect "$AUTH" --format '{{range $rede, $_ := .NetworkSettings.Networks}}{{println $rede}}{{end}}' | head -1)
mapfile -t COMANDO < <(docker inspect "$AUTH" --format '{{range .Config.Cmd}}{{println .}}{{end}}' | sed '/^$/d')
docker stop "$AUTH" > /dev/null
docker rename "$AUTH" "$AUTH-antes"
docker run -d --pull never --name "$AUTH" --network "$REDE" --env-file "$AMBIENTE" "$IMAGEM" "${COMANDO[@]}" > /dev/null
# a porta de entrada guarda o endereço do contêiner de antes
docker restart "$PORTA" > /dev/null
esperar_auth

psql_db > /dev/null <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, encrypted_password, created_at, updated_at,
                        confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current,
                        phone_change, phone_change_token, reauthentication_token, raw_app_meta_data, raw_user_meta_data)
VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'wa_$OCUPADO@dz23.local',
        now(), '', now(), now(), '', '', '', '', '', '', '', '', '{"provider":"email","providers":["email"]}', '{}');
SQL
E2E_TROCA_LOJA=$(psql_db -c "SELECT id FROM public.shops ORDER BY created_at, id LIMIT 1")
[ -n "$E2E_TROCA_LOJA" ] || { echo "a semente não tem loja" >&2; exit 1; }
export E2E_TROCA_LOJA E2E_TROCA_CODIGO="$CODIGO"
export E2E_TROCA_ANTIGO="${ANTIGO#55}" E2E_TROCA_NOVO="${NOVO#55}" E2E_TROCA_OCUPADO="${OCUPADO#55}"
export E2E_COM_LINK="${COM_LINK#55}" E2E_SEM_LINK="${SEM_LINK#55}" E2E_CAIXA="$CAIXA" E2E_OTP_SEGREDO
export E2E_MUTATION_TARGET=local E2E_SUPABASE_PROJECT_REF=local

cd "$RAIZ"
# shellcheck disable=SC2086
$PW test tests/e2e/troca-de-numero.spec.ts tests/e2e/email-da-conta.spec.ts --project=desktop-chromium --retries=0 --reporter=list

confere=$(psql_db <<SQL
SELECT concat_ws(' ',
  (SELECT string_agg(u.email, ',' ORDER BY u.phone) FROM auth.users u WHERE u.phone IN ('$ANTIGO', '$NOVO')),
  (SELECT count(*) FROM public.platform_audit_log a JOIN auth.users u ON u.id = a.target_user_id
    WHERE u.phone = '$NOVO' AND a.action = 'conta.telefone_trocado'),
  (SELECT count(*) FROM private.brizu_avisos_por_email m JOIN auth.users u ON u.id = m.user_id WHERE u.phone IN ('$ANTIGO', '$NOVO')));
SQL
)
esperado="wa_$ANTIGO@dz23.local,wa_$NOVO@dz23.local 1 0"
[ "$confere" = "$esperado" ] || { echo "o banco terminou com '$confere', e não '$esperado'" >&2; exit 1; }

# a conta de quem usou o link tem o e-mail; a outra, que tentou o link já usado, continua só com o número
contas=$(psql_db -c "SELECT string_agg(u.email, ',' ORDER BY u.phone) FROM auth.users u WHERE u.phone IN ('$COM_LINK', '$SEM_LINK')")
[ "$contas" = "$CAIXA,wa_$SEM_LINK@dz23.local" ] || { echo "o primeiro e-mail terminou com '$contas'" >&2; exit 1; }
echo "e2e da troca de número e do primeiro e-mail ok"
