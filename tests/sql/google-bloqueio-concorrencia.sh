#!/bin/sh
# Concorrência REAL do bloqueio vindo do Google Agenda (migração
# 20261124002040) contra a remarcação do cliente e a reserva pública, com duas
# conexões ao banco local. Uma conexão segura a transação aberta depois de
# gravar; a outra chega no meio, ESPERA a trava do profissional, termina sem
# impasse e vê o resultado da primeira:
#   1. o Google grava o bloqueio; o cliente remarca para o mesmo horário:
#      espera e recebe 'blocked' (a trava hashtextextended(profissional));
#   2. o Google grava o bloqueio; a reserva pública (book_appointment_guest)
#      pede o mesmo horário: espera e recebe 'slot_taken' (a trava
#      'booking-professional:');
#   3. o cliente remarca primeiro; o bloqueio do Google espera e entra depois
#      (sem impasse; a agenda externa é eventual e o bloqueio fica por cima).
# As quebras de propósito mostram que a função pega AS DUAS travas: sem a 1,
# o cenário 1 grava por cima; sem a 2, o cenário 2 grava por cima.
# Sem as travas em brizu_aplicar_bloqueio_google, a segunda conexão não espera
# e grava por cima do bloqueio ainda não confirmado.
# Rodar: sh tests/sql/google-bloqueio-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-google
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000f1
CLI=00000000-0000-4000-8000-0000000000f2
PROF=00000000-0000-4000-8000-0000000000f3
SERV=00000000-0000-4000-8000-0000000000f4
TRAVA=00000000-0000-4000-8000-0000000000f5
SLUG=conc-google-teste
EMAIL=conc-google@teste.invalid
EMAIL_CLI=conc-google-cliente@teste.invalid
LOJA_SQL="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-google-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$CLI' and email='$EMAIL_CLI'))
  + (select count(*) from public.professional_calendar_tokens where professional_id='$PROF' and gcal_releitura_id='$TRAVA')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users
                    where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                       or (id='$CLI' and coalesce(email, '') <> '$EMAIL_CLI'))
                 + (select count(*) from public.professionals p
                    where p.id='$PROF' and p.shop_id not in $LOJA_SQL)")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.professional_calendar_tokens where professional_id='$PROF' and gcal_releitura_id='$TRAVA';
    delete from public.barber_schedule_blocks where shop_id in $LOJA_SQL;
    delete from public.appointment_status_history where shop_id in $LOJA_SQL;
    delete from public.appointments where shop_id in $LOJA_SQL;
    delete from public.clients where shop_id in $LOJA_SQL;
    delete from public.professional_services where shop_id in $LOJA_SQL;
    delete from public.services where shop_id in $LOJA_SQL;
    delete from public.business_hours where shop_id in $LOJA_SQL;
    delete from public.professionals where shop_id in $LOJA_SQL;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where (id='$DONO' and email='$EMAIL'
        and not exists (select 1 from public.shops s where s.owner_id = auth.users.id))
       or (id='$CLI' and email='$EMAIL_CLI');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar google-bloqueio-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: google bloqueio concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
TMP=$(mktemp -d)
limpar() {
  ST=$?
  vida_soltar
  set +e
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta google-bloqueio-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: google bloqueio concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('google-bloqueio-concorrencia', 0));\n" "$TOKEN" \
  | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-trinco" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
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

# loja pronta para reservar e para o cliente remarcar: um profissional com o
# Google conectado (trava de releitura válida), um serviço de 30 min, expediente
# o dia todo, o cliente com login (gatilhos de cadastro desligados só nesta
# conexão)
LOJA=$(reg_db <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL'), ('$CLI', '$EMAIL_CLI');
INSERT INTO public.shops (owner_id, name, slug, timezone, marketplace_visible, plan_status,
                          bookings_enabled, city)
VALUES ('$DONO', 'Conc Google', '$SLUG', 'America/Sao_Paulo', true, 'active', true, 'Prova')
RETURNING id \gset
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', :'id', 'Conc Google', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', :'id', 'Conc Google', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id)
VALUES (:'id', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT :'id', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
INSERT INTO public.professional_calendar_tokens (professional_id, provider, gcal_releitura_id, gcal_releitura_ate)
VALUES ('$PROF', 'google', '$TRAVA', now() + interval '1 hour');
SET session_replication_role = origin;
SELECT :'id';
SQL
)
case "$LOJA" in
  ????????-????-????-????-????????????) ;;
  *) echo "FALHOU: não consegui criar a loja da prova ('$LOJA')"; exit 1 ;;
esac
# horário base às 08:00 locais daqui a 4 dias (não depende da hora em que roda)
T0=$($DB -c "select ((date_trunc('day', now() at time zone 'America/Sao_Paulo') + interval '4 days 8 hours')
               at time zone 'America/Sao_Paulo')::text")
X=$($DB -c "select ('$T0'::timestamptz + interval '5 hours')::text")
Y=$($DB -c "select ('$T0'::timestamptz + interval '7 hours')::text")
Z=$($DB -c "select ('$T0'::timestamptz + interval '9 hours')::text")
montar() {
  $DB -c "delete from public.barber_schedule_blocks where shop_id = '$LOJA';
          delete from public.appointment_status_history where shop_id = '$LOJA';
          delete from public.appointments where shop_id = '$LOJA';
          delete from public.clients where shop_id = '$LOJA';" >/dev/null
  A=$($DB -q <<SQL | tail -1
SET session_replication_role = replica;
WITH c AS (INSERT INTO public.clients (shop_id, name, phone, user_id)
           VALUES ('$LOJA', 'Cliente prova', '11900000201', '$CLI') RETURNING id)
INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT '$LOJA', '$PROF', '$SERV', c.id, '$T0'::timestamptz, '$T0'::timestamptz + interval '30 minutes', 'confirmed', 50
  FROM c RETURNING id;
SQL
)
  [ -n "$A" ] || { echo "FALHOU: não montei o atendimento"; exit 1; }
}
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_CLI="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$CLI\",\"role\":\"authenticated\"}',false) \\g /dev/null"
bloqueio() { # $1 = início, $2 = motivo
  echo "SELECT public.brizu_aplicar_bloqueio_google('$PROF', '$TRAVA', gen_random_uuid(), '$LOJA', '$1'::timestamptz, '$1'::timestamptz + interval '1 hour', 'Google', '$2', false) IS NOT NULL"
}

esperar_trava() {
  for _ in $(seq 1 60); do
    [ "$($DB -c "select count(*) from pg_stat_activity
        where application_name = '$RUN' and wait_event = 'PgSleep' and pid <> pg_backend_pid()")" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo não pegou a trava em 30 s"
  sed 's/^/  A: /' "$TMP/a" 2>/dev/null | head -5
  exit 1
}
ms() { date +%s%3N; }
# A: como $1, abre transação, roda o SELECT $2, segura 8 s e confirma
segurar() {
  printf "%s\nBEGIN;\nSELECT 'A:' || (%s)::text;\nSELECT pg_sleep(8);\nCOMMIT;\n" "$1" "${2%;}" \
    | reg_db -q >"$TMP/a" 2>&1 &
  PA=$!
  esperar_trava
}
# B: como $1, com A segurando, roda $2 até 30 s; precisa ESPERAR e terminar sem erro
no_meio() {
  T1=$(ms)
  R=$(printf "%s\nSET statement_timeout = '30s';\n%s\n" "$1" "$2" | $DB -q | tail -1) \
    || { echo "FALHOU ($3): a segunda conexão deu erro (impasse ou tempo esgotado)"; exit 1; }
  ESPEROU=$(( $(ms) - T1 ))
  wait "$PA" || { echo "FALHOU ($3): a primeira conexão deu erro"; sed 's/^/  A: /' "$TMP/a" | head -5; exit 1; }
  RA=$(sed -n 's/^A://p' "$TMP/a" | tail -1)
  [ "$ESPEROU" -ge 2000 ] || { echo "FALHOU ($3): a segunda conexão não esperou a primeira (${ESPEROU} ms, veio '$R')"; exit 1; }
}

# ── 1. o Google grava o bloqueio em X; o cliente remarca para X ──────────────
montar
segurar "$COMO_SERVIDOR" "$(bloqueio "$X" 'gcal:conc-1')"
no_meio "$COMO_CLI" "SELECT coalesce(error, 'ok') FROM public.reschedule_appointment_authorized('$A', '$X');" "Google antes da remarcação"
[ "$RA" = "true" ] || { echo "FALHOU (Google antes da remarcação): o bloqueio devia entrar, veio '$RA'"; exit 1; }
[ "$R" = "blocked" ] || { echo "FALHOU (Google antes da remarcação): o cliente devia ver blocked, veio '$R'"; exit 1; }
[ "$($DB -c "select starts_at = '$T0'::timestamptz from public.appointments where id = '$A'")" = "t" ] \
  || { echo "FALHOU (Google antes da remarcação): o atendimento não podia mudar"; exit 1; }
echo "  ok: Google antes da remarcação (o cliente esperou ${ESPEROU} ms e viu blocked)"

# ── 2. o Google grava o bloqueio em Y; a reserva pública pede Y ──────────────
montar
segurar "$COMO_SERVIDOR" "$(bloqueio "$Y" 'gcal:conc-2')"
no_meio "$COMO_SERVIDOR" "SELECT coalesce(error, 'ok') FROM public.book_appointment_guest('$LOJA', '$PROF', '$SERV', '$Y'::timestamptz, '$Y'::timestamptz + interval '30 minutes', 'Cliente Conc', '11977770201');" "Google antes da reserva"
[ "$RA" = "true" ] || { echo "FALHOU (Google antes da reserva): o bloqueio devia entrar, veio '$RA'"; exit 1; }
[ "$R" = "slot_taken" ] || { echo "FALHOU (Google antes da reserva): a reserva devia ver slot_taken, veio '$R'"; exit 1; }
[ "$($DB -c "select count(*) from public.appointments where shop_id = '$LOJA' and starts_at = '$Y'::timestamptz")" = "0" ] \
  || { echo "FALHOU (Google antes da reserva): nenhuma reserva podia entrar em Y"; exit 1; }
echo "  ok: Google antes da reserva (a reserva esperou ${ESPEROU} ms e viu slot_taken)"

# ── 3. o cliente remarca para Z primeiro; o bloqueio do Google em Z espera ───
montar
segurar "$COMO_CLI" "SELECT coalesce(error, 'ok') FROM public.reschedule_appointment_authorized('$A', '$Z')"
no_meio "$COMO_SERVIDOR" "$(bloqueio "$Z" 'gcal:conc-3');" "remarcação antes do Google"
[ "$RA" = "ok" ] || { echo "FALHOU (remarcação antes do Google): o cliente devia remarcar, veio '$RA'"; exit 1; }
[ "$R" = "t" ] || { echo "FALHOU (remarcação antes do Google): o bloqueio devia entrar depois, veio '$R'"; exit 1; }
[ "$($DB -c "select starts_at = '$Z'::timestamptz from public.appointments where id = '$A'")" = "t" ] \
  && [ "$($DB -c "select count(*) from public.barber_schedule_blocks where shop_id = '$LOJA' and reason = 'gcal:conc-3'")" = "1" ] \
  || { echo "FALHOU (remarcação antes do Google): a remarcação e o bloqueio deviam estar gravados"; exit 1; }
echo "  ok: remarcação antes do Google (o bloqueio esperou ${ESPEROU} ms e entrou depois)"

OK=1
