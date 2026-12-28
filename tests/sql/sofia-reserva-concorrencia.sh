#!/bin/sh
# Concorrência da reserva da Sofia pela mensagem (sofia_reservar_por_mensagem,
# migração 20261124001770) no Supabase LOCAL, com duas conexões de verdade e
# um PORTEIRO (lock consultivo de outra sessão). Nada depende de tempo fixo: a
# prova confere em pg_stat_activity que a segunda conexão está PARADA na trava
# da primeira antes de soltar o porteiro.
#
# Cenário "pacote": duas reservas simultâneas para o MESMO cliente, que tem um
# pacote de 1 sessão (vence antes) e outro de 3. A segura o pacote com a
# transação aberta no porteiro; B espera a trava da linha. Esperado: uma usa o
# de 1 sessão, a outra o de 3 (nenhuma fica sem pacote com outro disponível).
#
# Cenário "superada": uma mensagem NOVA do cliente sendo gravada (A, aberta no
# porteiro; o gatilho trg_wa_msg_bump atualiza a conversa) enquanto a Sofia
# reserva pela mensagem ANTIGA (B). B tem de parar na trava da conversa e,
# solto o porteiro, recusar com mensagem_superada, sem criar reserva.
#
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS). Sozinha:
#         sh tests/sql/sofia-reserva-concorrencia.sh   (apaga os dados no fim)
#         sh tests/sql/sofia-reserva-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
PFX=conc-sofia-reserva
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT $PSQL"; }
conectar
DONO=00000000-0000-4000-8000-0000000000e1
SLUG=conc-sofia-reserva-teste
EMAIL=conc-sofia-reserva@teste.invalid
TMP=$(mktemp -d)

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela (com tudo o que a prova grava na loja); sessões
# 'conc-sofia-reserva-<token>...'. Os dados só saem com o TRINCO desta
# execução (ou no --limpar, sem execução viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-sofia-reserva-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.appointments where shop_id in $DA_LOJA)
  + (select count(*) from public.sofia_reserva_da_mensagem where shop_id in $DA_LOJA)
  + (select count(*) from public.client_packages where shop_id in $DA_LOJA)
  + (select count(*) from public.whatsapp_messages where shop_id in $DA_LOJA)
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)
  + (select count(*) from public.domain_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # os gatilhos de cadastro e de pacote seguram alguns DELETEs: saem com
  # session_replication_role = replica, só nesta conexão, só nesta loja
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.domain_events where tenant_id in $DA_LOJA;
    delete from public.sofia_reserva_da_mensagem where shop_id in $DA_LOJA;
    delete from public.appointments where shop_id in $DA_LOJA;
    set session_replication_role = replica;
    delete from public.client_packages where shop_id in $DA_LOJA;
    delete from public.service_packages where shop_id in $DA_LOJA;
    delete from public.whatsapp_messages where shop_id in $DA_LOJA;
    delete from public.whatsapp_conversations where shop_id in $DA_LOJA;
    delete from public.clients where shop_id in $DA_LOJA;
    delete from public.business_hours where shop_id in $DA_LOJA;
    delete from public.professional_services where shop_id in $DA_LOJA;
    delete from public.services where shop_id in $DA_LOJA;
    delete from public.professionals where shop_id in $DA_LOJA;
    set session_replication_role = origin;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar sofia-reserva-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: reserva da Sofia concorrência"
  exit 0
fi

# conexão de fundo registrada desta execução: $1 = sufixo do application_name
fundo() {
  { printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"; cat; } \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-$1" $CT $PSQL
}

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # 1) derruba as sessões de trabalho desta execução (só as registradas sob o
  # token), menos o trinco e a vida: uma transação aberta seguraria linhas e
  # travaria o DELETE
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || kill "$J" 2>/dev/null
  done
  # 2) a limpeza entra no resultado, e só com o trinco desta execução
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta sofia-reserva-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # 3) por último, solta o trinco e encerra a execução (sessões e registro)
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: reserva da Sofia concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

docker exec $CT true >/dev/null 2>&1 \
  || { echo "FALHOU: o contêiner $CT não responde (Docker fora do ar?)"; exit 1; }

# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas (inclusive um trinco órfão)
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos). Se outra já o tem, desiste sem
# tocar em nada.
printf "SELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('sofia-reserva-concorrencia', 0));\n" \
  | fundo trinco >/dev/null 2>&1 &
PT=$!
N=0
for _ in $(seq 1 120); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }

# com o trinco, nenhuma outra execução está viva: o que tiver o marcador é sobra
apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

# ids da loja novos a cada execução (a dona e o slug são o marcador)
IDS=$($DB -c "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1,15)")
[ "$(echo "$IDS" | wc -w | tr -d ' ')" = "15" ] || { echo "FALHOU: não consegui gerar os ids da loja ('$IDS')"; exit 1; }
set -- $IDS
LOJA=$1; PROF=$2; PROF2=$3; SERV=$4; CLI=$5; CONV=$6; CONV2=$7; MSGA=$8; MSGB=$9
shift 9; PAC=$1; CP1=$2; CP3=$3; CLI3=$4; CONV3=$5; MSGV=$6
set --
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, marketplace_visible, plan_status, bookings_enabled, city)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONO', 'Conc Sofia reserva', '$SLUG', 'America/Sao_Paulo', true, 'active', true, 'Prova');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', '$LOJA', 'P1', true), ('$PROF2', '$LOJA', 'P2', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', '$LOJA', 'Corte', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$PROF', '$SERV'), ('$LOJA', '$PROF2', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT '$LOJA', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
-- com conta, a cliente não passa pelo teto por número (20261124003436): a espera provada aqui é a do pacote
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES ('$CLI', '$LOJA', 'Cliente', '11955550000', '$DONO'), ('$CLI3', '$LOJA', 'Cliente 3', '11955550002', NULL);
INSERT INTO public.whatsapp_conversations (id, shop_id, phone)
VALUES ('$CONV', '$LOJA', '11955550000'), ('$CONV2', '$LOJA', '11955550001'), ('$CONV3', '$LOJA', '11955550002');
INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body, created_at)
VALUES ('$MSGA', '$CONV', '$LOJA', 'inbound', 'a', now()), ('$MSGB', '$CONV2', '$LOJA', 'inbound', 'b', now()),
       ('$MSGV', '$CONV3', '$LOJA', 'inbound', 'marca 10h', now() - interval '1 minute');
INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids) VALUES ('$PAC', '$LOJA', 'Pacote', 3, ARRAY['$SERV'::uuid]);
INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, expires_at)
VALUES ('$CP1', '$LOJA', '$CLI', '$PAC', 1, 0, now() + interval '10 days'),
       ('$CP3', '$LOJA', '$CLI', '$PAC', 3, 0, NULL);
SET session_replication_role = origin;
SQL
[ "$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO'")" = "1" ] \
  || { echo "FALHOU: a loja de teste não foi criada"; exit 1; }

# espera a sessão de fundo $1 cumprir a condição $2 em pg_stat_activity
esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
# solta o porteiro $1 (só a sessão registrada desta execução)
soltar_porteiro() {
  V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro $1 não estava segurando ($V)"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta)" >/dev/null
}
CLAIMS="SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) \\g /dev/null"

# ── cenário "pacote" ────────────────────────────────────────────────────────────
INI="(date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '3 days 10 hours') AT TIME ZONE 'America/Sao_Paulo'"
GATE="hashtextextended('$RUN-pacote', 0)"
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro-pacote >/dev/null 2>&1 &
esperar_sessao porteiro-pacote "wait_event='PgSleep'"
printf "%s\nBEGIN;\nSELECT pacote_consumido, sessoes_restantes, pacote_erro FROM public.sofia_reservar_por_mensagem('%s', gen_random_uuid(), '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50);\nSELECT pg_advisory_xact_lock_shared(%s) \\\\g /dev/null\nCOMMIT;\n" \
  "$CLAIMS" "$MSGA" "$LOJA" "$PROF" "$SERV" "$CLI" "$INI" "$INI" "$GATE" | fundo pacote-A > "$TMP/pacote-A" 2>&1 &
PA=$!
esperar_sessao pacote-A "wait_event_type='Lock' and wait_event='advisory'"
printf "%s\nSELECT pacote_consumido, sessoes_restantes, pacote_erro FROM public.sofia_reservar_por_mensagem('%s', gen_random_uuid(), '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50);\n" \
  "$CLAIMS" "$MSGB" "$LOJA" "$PROF2" "$SERV" "$CLI" "$INI" "$INI" | fundo pacote-B > "$TMP/pacote-B" 2>&1 &
PB=$!
# B parada esperando a trava de A (linha do pacote)
esperar_sessao pacote-B "wait_event_type='Lock' and wait_event in ('transactionid','tuple')"
soltar_porteiro porteiro-pacote
wait $PA || { echo "FALHOU: pacote, conexão A: $(cat "$TMP/pacote-A")"; exit 1; }
wait $PB || { echo "FALHOU: pacote, conexão B: $(cat "$TMP/pacote-B")"; exit 1; }
R=$($DB -c "select (select sessions_used from public.client_packages where id='$CP1') || '/' || (select sessions_used from public.client_packages where id='$CP3') || '/' || (select count(*) from public.appointments where shop_id='$LOJA' and price = 0)")
[ "$R" = "1/1/2" ] \
  || { echo "FALHOU: pacote: uma reserva ficou sem pacote com outro válido disponível (pacote1/pacote3/reservas_com_pacote = $R; A: $(cat "$TMP/pacote-A"); B: $(cat "$TMP/pacote-B"))"; exit 1; }

# ── cenário "superada" ──────────────────────────────────────────────────────────
INI2="(date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '4 days 10 hours') AT TIME ZONE 'America/Sao_Paulo'"
GATE2="hashtextextended('$RUN-superada', 0)"
MSGN=$($DB -c "select gen_random_uuid()")
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE2" | fundo porteiro-superada >/dev/null 2>&1 &
esperar_sessao porteiro-superada "wait_event='PgSleep'"
# A: o cliente manda mensagem nova (o gatilho atualiza a conversa) e para no porteiro
printf "BEGIN;\nINSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body) VALUES ('%s', '%s', '%s', 'inbound', 'melhor 11h');\nSELECT pg_advisory_xact_lock_shared(%s) \\\\g /dev/null\nCOMMIT;\n" \
  "$MSGN" "$CONV3" "$LOJA" "$GATE2" | fundo superada-A > "$TMP/superada-A" 2>&1 &
PA=$!
esperar_sessao superada-A "wait_event_type='Lock' and wait_event='advisory'"
# B: a Sofia reserva pela mensagem ANTIGA, com a nova ainda não confirmada
printf "%s\nSELECT ok, erro, situacao FROM public.sofia_reservar_por_mensagem('%s', gen_random_uuid(), '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50);\n" \
  "$CLAIMS" "$MSGV" "$LOJA" "$PROF" "$SERV" "$CLI3" "$INI2" "$INI2" | fundo superada-B > "$TMP/superada-B" 2>&1 &
PB=$!
# B tem de ficar PARADA na trava da conversa (é isso que serializa)
esperar_sessao superada-B "wait_event_type='Lock' and wait_event in ('transactionid','tuple')"
soltar_porteiro porteiro-superada
wait $PA || { echo "FALHOU: superada, conexão A: $(cat "$TMP/superada-A")"; exit 1; }
wait $PB || { echo "FALHOU: superada, conexão B: $(cat "$TMP/superada-B")"; exit 1; }
R=$($DB -c "select count(*) from public.appointments where shop_id='$LOJA' and client_id='$CLI3'")
[ "$(cat "$TMP/superada-B")" = "f|mensagem_superada|nova" ] && [ "$R" = "0" ] \
  || { echo "FALHOU: superada: a mensagem antiga reservou com a nova chegando ao mesmo tempo (B: $(cat "$TMP/superada-B"); reservas=$R)"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
