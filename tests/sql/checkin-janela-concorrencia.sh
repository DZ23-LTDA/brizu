#!/bin/sh
# Concorrência do check-in pelo QR com janela de horário (brizu_checkin_por_token,
# migração 20261124001950) no Supabase LOCAL, com duas conexões de verdade e um
# PORTEIRO (lock consultivo de outra sessão). A prova confere em pg_stat_activity
# que a conexão do QR está PARADA na trava da linha antes de soltar o porteiro.
#
# Cenário "mover": a dona move o atendimento (que está na janela) para daqui a 2
# dias e para no porteiro com a transação aberta; o QR espera a linha e, solto o
# porteiro, tem de ver o horário NOVO: FORA_DO_HORARIO, sem chegada.
#
# Cenário "fim": o fim do atendimento chega enquanto o QR espera. A segura a linha
# no porteiro; o QR começa DENTRO da janela e espera. Solto o porteiro, A põe o fim
# no relógio daquele instante, deixa passar 1 s e confirma: o QR tem de decidir com
# o horário de AGORA (clock_timestamp depois da trava), não com o do início da
# transação: FORA_DO_HORARIO, sem chegada. O fim vem do banco, e não de uma janela
# curta no relógio: cada docker exec já levou 36 s num PC carregado (24/12/2026), e
# a janela antiga, de 15 s, fechava antes de o QR começar.
#
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS). Sozinha:
#         sh tests/sql/checkin-janela-concorrencia.sh   (apaga os dados no fim)
#         sh tests/sql/checkin-janela-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
PFX=conc-checkin-janela
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT $PSQL"; }
conectar
DONO=00000000-0000-4000-8000-0000000000e7
SLUG=conc-checkin-janela-teste
EMAIL=conc-checkin-janela@teste.invalid
TMP=$(mktemp -d)

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela (com tudo o que a prova grava na loja). Ver
# tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-checkin-janela-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.appointments where shop_id in $DA_LOJA)
  + (select count(*) from public.appointment_status_history where shop_id in $DA_LOJA)
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)
  + (select count(*) from public.domain_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.domain_events where tenant_id in $DA_LOJA;
    delete from public.appointment_status_history where shop_id in $DA_LOJA;
    delete from public.appointments where shop_id in $DA_LOJA;
    set session_replication_role = replica;
    delete from public.shop_members where shop_id in $DA_LOJA;
    delete from public.clients where shop_id in $DA_LOJA;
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
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar checkin-janela-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: check-in janela concorrência"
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
  vida_soltar
  set +e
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta checkin-janela-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: check-in janela concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

docker exec $CT true >/dev/null 2>&1 \
  || { echo "FALHOU: o contêiner $CT não responde (Docker fora do ar?)"; exit 1; }

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos)
printf "SELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('checkin-janela-concorrencia', 0));\n" \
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

apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

IDS=$($DB -c "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1,7)")
[ "$(echo "$IDS" | wc -w | tr -d ' ')" = "7" ] || { echo "FALHOU: não consegui gerar os ids da loja ('$IDS')"; exit 1; }
set -- $IDS
LOJA=$1; PROF=$2; PROF2=$3; SERV=$4; CLI=$5; APM=$6; APF=$7
set --
TOKM=conc-checkin-janela-mover-$TOKEN
TOKF=conc-checkin-janela-fim-$TOKEN
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, city)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONO', 'Conc check-in janela', '$SLUG', 'America/Sao_Paulo', now() + interval '10 days', 'Prova');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', '$LOJA', 'P1', true), ('$PROF2', '$LOJA', 'P2', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active) VALUES ('$SERV', '$LOJA', 'Corte', 50, 60, true);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550070');
-- "mover": começa em 10 min (dentro da janela)
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, check_in_token)
VALUES ('$APM', '$LOJA', '$PROF', '$SERV', '$CLI', date_trunc('minute', now()) + interval '10 minutes',
        date_trunc('minute', now()) + interval '70 minutes', 'confirmed', 50, '$TOKM');
SET session_replication_role = origin;
SQL
[ "$($DB -c "select count(*) from public.appointments where shop_id='$LOJA'")" = "1" ] \
  || { echo "FALHOU: os atendimentos de teste não foram criados"; exit 1; }

esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
soltar_porteiro() {
  V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro $1 não estava segurando ($V)"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta)" >/dev/null
}
SERVIDOR="SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) \\g /dev/null"

# ── cenário "mover" ─────────────────────────────────────────────────────────────
GATE="hashtextextended('$RUN-mover', 0)"
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(3600);\n' "$GATE" | fundo porteiro-mover >/dev/null 2>&1 &
esperar_sessao porteiro-mover "wait_event='PgSleep'"
# A: a dona move para daqui a 2 dias (pela sessão dela) e para no porteiro; a
# loja de teste não tem expediente, então ela confirma o aviso do expediente
# (_confirmar_expediente, 20261124002370): o assunto aqui é o QR
printf "BEGIN;\nSET LOCAL ROLE authenticated;\nSELECT set_config('request.jwt.claims', '{\"sub\":\"%s\",\"role\":\"authenticated\"}', true) \\\\g /dev/null\nSELECT public.brizu_mover_atendimento('%s', '%s', date_trunc('minute', now()) + interval '2 days', false, true) ->> 'ok';\nSELECT pg_advisory_xact_lock_shared(%s) \\\\g /dev/null\nCOMMIT;\n" \
  "$DONO" "$APM" "$PROF" "$GATE" | fundo mover-A > "$TMP/mover-A" 2>&1 &
PA=$!
esperar_sessao mover-A "wait_event_type='Lock' and wait_event='advisory'"
# B: o QR pelo servidor, enquanto A segura o atendimento
printf "%s\nSELECT public.brizu_checkin_por_token('%s') ->> 'code';\n" "$SERVIDOR" "$TOKM" | fundo mover-B > "$TMP/mover-B" 2>&1 &
PB=$!
esperar_sessao mover-B "wait_event_type='Lock' and wait_event in ('transactionid','tuple')"
soltar_porteiro porteiro-mover
wait $PA || { echo "FALHOU: mover, conexão A: $(cat "$TMP/mover-A")"; exit 1; }
wait $PB || { echo "FALHOU: mover, conexão B: $(cat "$TMP/mover-B")"; exit 1; }
R=$($DB -c "select (checked_in_at is null)::text from public.appointments where id='$APM'")
[ "$(cat "$TMP/mover-A")" = "true" ] && [ "$(cat "$TMP/mover-B")" = "FORA_DO_HORARIO" ] && [ "$R" = "true" ] \
  || { echo "FALHOU: mover: o QR não viu o horário novo (A: $(cat "$TMP/mover-A"); B: $(cat "$TMP/mover-B"); sem chegada=$R)"; exit 1; }

# ── cenário "fim" ───────────────────────────────────────────────────────────────
# o atendimento é criado em andamento, com o fim longe (quem o traz para agora é A)
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, check_in_token)
VALUES ('$APF', '$LOJA', '$PROF2', '$SERV', '$CLI', clock_timestamp() - interval '40 minutes',
        clock_timestamp() + interval '6 hours', 'confirmed', 50, '$TOKF');
SET session_replication_role = origin;
SQL
GATE2="hashtextextended('$RUN-fim', 0)"
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(3600);\n' "$GATE2" | fundo porteiro-fim >/dev/null 2>&1 &
esperar_sessao porteiro-fim "wait_event='PgSleep'"
# A: segura a linha do atendimento e para no porteiro; solta, encerra o atendimento
# agora e só confirma 1 s depois (como na semente, sem os gatilhos)
printf "BEGIN;\nSET LOCAL session_replication_role = replica;\nSELECT id FROM public.appointments WHERE id = '%s' FOR UPDATE \\\\g /dev/null\nSELECT pg_advisory_xact_lock_shared(%s) \\\\g /dev/null\nUPDATE public.appointments SET ends_at = clock_timestamp() WHERE id = '%s';\nSELECT pg_sleep(1) \\\\g /dev/null\nCOMMIT;\n" \
  "$APF" "$GATE2" "$APF" | fundo fim-A > "$TMP/fim-A" 2>&1 &
PA=$!
esperar_sessao fim-A "wait_event_type='Lock' and wait_event='advisory'"
# B: o QR começa DENTRO da janela (o atendimento ainda não terminou)
printf "%s\nSELECT public.brizu_checkin_por_token('%s') ->> 'code';\n" "$SERVIDOR" "$TOKF" | fundo fim-B > "$TMP/fim-B" 2>&1 &
PB=$!
esperar_sessao fim-B "wait_event_type='Lock' and wait_event in ('transactionid','tuple')"
# B parada na trava: guarda quando a transação dela começou, para conferir no fim
INICIO_B=$($DB -c "select min(xact_start) from pg_stat_activity where application_name='$RUN-fim-B' and $(registrada_desta)")
[ -n "$INICIO_B" ] || { echo "FALHOU: fim: a conexão do QR não estava parada na trava"; exit 1; }
soltar_porteiro porteiro-fim
wait $PA || { echo "FALHOU: fim, conexão A: $(cat "$TMP/fim-A")"; exit 1; }
wait $PB || { echo "FALHOU: fim, conexão B: $(cat "$TMP/fim-B")"; exit 1; }
# o que a prova exige: o QR começou antes do fim e respondeu depois dele
COMECOU_DENTRO=$($DB -c "select ('$INICIO_B'::timestamptz < ends_at and ends_at < clock_timestamp())::text from public.appointments where id='$APF'")
[ "$COMECOU_DENTRO" = "true" ] || { echo "FALHOU: fim: a transação do QR não começou dentro da janela"; exit 1; }
R=$($DB -c "select (checked_in_at is null)::text from public.appointments where id='$APF'")
[ "$(cat "$TMP/fim-B")" = "FORA_DO_HORARIO" ] && [ "$R" = "true" ] \
  || { echo "FALHOU: fim: o QR que esperou a trava decidiu com o horário velho (B: $(cat "$TMP/fim-B"); sem chegada=$R)"; exit 1; }

OK=1
