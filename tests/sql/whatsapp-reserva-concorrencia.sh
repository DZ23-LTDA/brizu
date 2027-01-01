#!/bin/sh
# Concorrência da reserva do WhatsApp (book_appointment_whatsapp, migrações
# 20261124001450/001620) no Supabase LOCAL: emissão única com reentregas
# SIMULTÂNEAS do webhook. Complementa tests/unit/whatsapp-booking-emissao-unica.test.ts,
# cujo dublê da RPC é serial — aqui a corrida é real, entre conexões do Postgres.
#
# O que prova, em cada rodada:
#   1. mesma chave e mesmo pedido (uma reentrega), N conexões liberadas JUNTAS
#      por um portão: todas devolvem ok com a MESMA reserva; no banco, uma
#      reserva, um marcador WHATSAPP_BOOKING_CREATED, uma entrada do outbox por
#      canal (realtime, google_sync, push) e um registro da chave;
#   2. chaves e conversas diferentes, mesmo profissional e horário, N conexões
#      juntas: exatamente uma reserva; as demais recebem slot_taken; um
#      marcador e três entradas do outbox no total.
# O portão (lock consultivo exclusivo de uma sessão) só é solto depois que as N
# conexões estão comprovadamente esperando por ele (pg_stat_activity). Um
# gatilho de TESTE (provas_concorrencia.conc_wa_atraso_<token>, só para a loja
# desta prova, criado e apagado por ela) segura ATRASO segundos a gravação da reserva:
# enquanto a primeira transação está aberta, a prova exige ver as N conexões
# DENTRO de book_appointment_whatsapp ao mesmo tempo — sobreposição comprovada,
# não só largada simultânea (uma RPC serializada por fora não passaria daqui).
#
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS de scripts/test-db-local.mjs,
# que também chama o --limpar antes e depois). Sozinho:
#         sh tests/sql/whatsapp-reserva-concorrencia.sh   (RODADAS=n, N=n)
# Requer: contêiner no ar (BRIZU_DB_CONTAINER, um banco descartável; outro é recusado). Apaga o que criou no fim.
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-wa-reserva
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000d1
PROF=00000000-0000-4000-8000-0000000000d2
SERV=00000000-0000-4000-8000-0000000000d3
SLUG=conc-wa-reserva-teste
EMAIL=conc-wa-reserva@teste.invalid
RODADAS=${RODADAS:-1}  # padrão leve para o CI (cada conexão leva segundos sob carga)
N=${N:-6}
ATRASO=${ATRASO:-15}
if [ "${1:-}" != "--limpar" ]; then
  for V in "$RODADAS" "$N" "$ATRASO"; do
    case "$V" in
      '' | *[!0-9]* | 0) echo "FALHOU: RODADAS, N e ATRASO têm de ser inteiros >= 1 (veio '$V')" >&2; exit 1 ;;
    esac
  done
  # o atraso é a janela em que as N conexões têm de ser vistas dentro da RPC
  # ao mesmo tempo: curto demais reprova sem defeito real
  [ "$ATRASO" -ge 10 ] || { echo "FALHOU: ATRASO tem de ser >= 10 s (veio '$ATRASO')" >&2; exit 1; }
  # com uma conexão só não há corrida: a prova passaria sem provar nada
  [ "$N" -ge 2 ] || { echo "FALHOU: N tem de ser >= 2 conexões simultâneas (veio '$N')" >&2; exit 1; }
fi
TMP=$(mktemp -d)

# ── limpeza por MARCADOR (R15): dona de id fixo com o e-mail desta prova, a loja
# de slug fixo dela (e o que a reserva grava fora das cascatas: eventos e
# outbox da loja, chaves com o prefixo desta prova); sessões
# 'conc-wa-reserva-<token>...'. Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-wa-reserva-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
# chaves e gatilho de teste levam o TOKEN da execução no nome; só saem os de
# execução REGISTRADA desta prova que seja esta ou esteja MORTA (nada pelo
# prefixo: chave ou gatilho alheio com nome parecido fica intacto)
tokens_limpaveis() {
  echo "(select e.token from provas_concorrencia.execucoes e where e.prova = '$PFX'
     and (e.token = '${TOKEN:-sem-token}' or not provas_concorrencia.viva(e.token)))"
}
chaves_limpaveis() {
  echo "(select key from public.idempotency_keys where key ~ '^conc-wa-reserva:[0-9a-f]{12}:'
     and split_part(key, ':', 2) in $(tokens_limpaveis))"
}
contar_marcador() {
  echo "select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)
  + (select count(*) from public.domain_events where tenant_id in $DA_LOJA)
  + (select count(*) from $(chaves_limpaveis) k)
  + (select count(*) from pg_trigger where tgrelid = 'public.appointments'::regclass
       and tgname in (select 'prova_conc_wa_atraso_' || t from $(tokens_limpaveis) x(t)))
  + (select count(*) from pg_proc where pronamespace = 'provas_concorrencia'::regnamespace
       and proname in (select 'conc_wa_atraso_' || t from $(tokens_limpaveis) x(t)))"
}
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "do \$f\$ declare t text; begin
      for t in $(tokens_limpaveis) loop
        execute format('drop trigger if exists %I on public.appointments', 'prova_conc_wa_atraso_' || t);
        execute format('drop function if exists provas_concorrencia.%I()', 'conc_wa_atraso_' || t);
      end loop; end \$f\$;
    delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.domain_events where tenant_id in $DA_LOJA;
    delete from public.idempotency_keys where key in $(chaves_limpaveis);
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$(contar_marcador) + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar brizu-whatsapp-reserva-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: reserva WhatsApp concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # as chamadas e o portão desta execução saem ANTES de apagar (uma chamada
  # viva seguraria linhas e travaria o DELETE); trinco e vida ficam até o fim.
  # Só sessões REGISTRADAS sob o token: o nome nunca prova posse.
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1
    C=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$C" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado, e só com o trinco desta execução
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta brizu-whatsapp-reserva-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    C=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$C" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: reserva WhatsApp concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos)
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('brizu-whatsapp-reserva-concorrencia', 0));\n" "$TOKEN" \
  | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-trinco" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
PT=$!
C=0
for _ in $(seq 1 120); do
  C=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$C" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$C" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }

apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

# loja pronta para reservar: um profissional, um serviço de 30 min, expediente
# o dia todo (gatilhos de cadastro desligados só nesta conexão)
LOJA=$(reg_db <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL');
INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                          bookings_enabled, city)
VALUES (ARRAY['barbearia'], '$DONO', 'Conc WA reserva', '$SLUG', 'America/Sao_Paulo', true, 'active', true, 'Prova')
RETURNING id \gset
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', :'id', 'Conc WA', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', :'id', 'Conc WA', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id)
VALUES (:'id', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT :'id', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
SET session_replication_role = origin;
SELECT :'id';
SQL
)
case "$LOJA" in
  ????????-????-????-????-????????????) ;;
  *) echo "FALHOU: não consegui criar a loja da prova ('$LOJA')"; exit 1 ;;
esac
# gatilho de TESTE: atrasa a gravação de reserva SÓ desta loja (sai na limpeza)
$DB >/dev/null <<SQL
CREATE FUNCTION provas_concorrencia.conc_wa_atraso_$TOKEN() RETURNS trigger
LANGUAGE plpgsql AS \$f\$ BEGIN PERFORM pg_sleep($ATRASO); RETURN NEW; END; \$f\$;
CREATE TRIGGER prova_conc_wa_atraso_$TOKEN BEFORE INSERT ON public.appointments
  FOR EACH ROW WHEN (NEW.shop_id = '$LOJA'::uuid)
  EXECUTE FUNCTION provas_concorrencia.conc_wa_atraso_$TOKEN();
SQL

# Solta N chamadas JUNTAS. $1 = nome do cenário; $2 = função que imprime o
# SQL da chamada i (argumento: i). Resultados em $TMP/<cenário>-<i>.
disparar() {
  CEN=$1
  GERAR=$2
  PORTAO="conc-wa-portao-$TOKEN-$CEN"
  printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_advisory_lock(hashtextextended('%s', 0)) \\\\g /dev/null\nSELECT pg_sleep(600);\n" "$TOKEN" "$PORTAO" \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-portao-$CEN" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
  PP=$!
  C=0
  for _ in $(seq 1 120); do
    C=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-portao-$CEN' and wait_event='PgSleep'")
    [ "$C" = "1" ] && break
    sleep 0.25
  done
  [ "$C" = "1" ] || { echo "FALHOU: o portão do cenário $CEN não fechou"; exit 1; }
  PIDS=""
  for I in $(seq 1 "$N"); do
    {
      printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"
      printf "SELECT pg_advisory_lock_shared(hashtextextended('%s', 0)) \\\\g /dev/null\n" "$PORTAO"
      "$GERAR" "$I"
    } | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-c-$CEN-$I" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 \
      >"$TMP/$CEN-$I" 2>&1 &
    PIDS="$PIDS $!"
  done
  # as N conexões esperando o portão ao mesmo tempo
  C=0
  for _ in $(seq 1 240); do
    C=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-c-$CEN-%'
                 and wait_event_type = 'Lock' and wait_event = 'advisory'")
    [ "$C" = "$N" ] && break
    sleep 0.25
  done
  [ "$C" = "$N" ] || { echo "FALHOU: só $C de $N chamadas do cenário $CEN chegaram ao portão"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-portao-$CEN' and $(registrada_desta)" >/dev/null
  # sobreposição: as N dentro da RPC ao mesmo tempo (a 1ª segura a transação
  # aberta no gatilho de atraso; as outras esperam as travas da RPC)
  DENTRO=0
  for _ in $(seq 1 60); do
    DENTRO=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-c-$CEN-%'
                      and state = 'active' and query ilike '%book_appointment_whatsapp%'")
    [ "$DENTRO" = "$N" ] && break
    sleep 0.25
  done
  [ "$DENTRO" = "$N" ] || { echo "FALHOU: cenário $CEN sem sobreposição: só $DENTRO de $N dentro da RPC ao mesmo tempo"; exit 1; }
  for P in $PIDS; do wait "$P" || { echo "FALHOU: chamada do cenário $CEN terminou com erro:"; cat "$TMP/$CEN"-*; exit 1; }; done
  wait "$PP" 2>/dev/null || true
}

R=0
while [ "$R" -lt "$RODADAS" ]; do
  R=$((R + 1))
  # horários próprios da rodada: depois de amanhã, 08:00 + 2 h por rodada
  INI1=$($DB -c "select ((date_trunc('day', now() at time zone 'America/Sao_Paulo') + interval '2 days'
                  + interval '8 hours' + ($R * 2) * interval '1 hour') at time zone 'America/Sao_Paulo')::text")
  INI2=$($DB -c "select ('$INI1'::timestamptz + interval '1 hour')::text")
  CHAVE="conc-wa-reserva:$TOKEN:r$R:mesma"

  # 1) a mesma reentrega N vezes ao mesmo tempo
  mesma() {
    printf "SELECT ok, appointment_id, error FROM public.book_appointment_whatsapp('%s', '%s', '%s', '%s', '%s'::timestamptz + interval '30 minutes', 'Cliente Conc', '11977776666', 'conc-wa-conv-%s-r%s', _idempotency_key => '%s', _correlation_id => gen_random_uuid(), _request_id => gen_random_uuid());\n" \
      "$LOJA" "$PROF" "$SERV" "$INI1" "$INI1" "$TOKEN" "$R" "$CHAVE"
  }
  disparar "r$R-mesma" mesma
  IDS=$(cat "$TMP/r$R-mesma"-* | sort -u)
  case "$IDS" in
    "t|"????????-????-????-????-????????????"|") ;;
    *) echo "FALHOU: rodada $R, reentrega simultânea deveria devolver a mesma reserva a todos:"; cat "$TMP/r$R-mesma"-*; exit 1 ;;
  esac
  AG=$(echo "$IDS" | cut -d'|' -f2)
  CONTAS=$($DB -c "select (select count(*) from public.appointments where shop_id='$LOJA' and starts_at='$INI1'::timestamptz)
    || '|' || (select count(*) from public.domain_events where aggregate_id='$AG' and event_type='WHATSAPP_BOOKING_CREATED')
    || '|' || (select coalesce(string_agg(channel::text, ',' order by channel::text), '') from public.outbox_events
               where aggregate_id='$AG' and event_type='APPOINTMENT_CREATED')
    || '|' || (select count(*) from public.idempotency_keys where key='$CHAVE')")
  [ "$CONTAS" = "1|1|google_sync,push,realtime|1" ] \
    || { echo "FALHOU: rodada $R, reentrega simultânea: reservas|marcadores|outbox|chaves = $CONTAS (esperado 1|1|google_sync,push,realtime|1)"; exit 1; }

  # 2) pedidos diferentes (outra conversa e chave) para o mesmo horário
  disputa() {
    printf "SELECT ok, appointment_id, error FROM public.book_appointment_whatsapp('%s', '%s', '%s', '%s', '%s'::timestamptz + interval '30 minutes', 'Cliente Conc %s', '1197777%04d', 'conc-wa-conv-%s-r%s-d%s', _idempotency_key => 'conc-wa-reserva:%s:r%s:d%s');\n" \
      "$LOJA" "$PROF" "$SERV" "$INI2" "$INI2" "$1" "$1" "$TOKEN" "$R" "$1" "$TOKEN" "$R" "$1"
  }
  disparar "r$R-disputa" disputa
  GANHOS=$(cat "$TMP/r$R-disputa"-* | grep -c '^t|' || true)
  PERDAS=$(cat "$TMP/r$R-disputa"-* | grep -c '^f||slot_taken$' || true)
  [ "$GANHOS" = "1" ] && [ "$PERDAS" = "$((N - 1))" ] \
    || { echo "FALHOU: rodada $R, disputa do horário: $GANHOS reserva(s), $PERDAS slot_taken (esperado 1 e $((N - 1))):"; cat "$TMP/r$R-disputa"-*; exit 1; }
  AG2=$(cat "$TMP/r$R-disputa"-* | grep '^t|' | cut -d'|' -f2)
  CONTAS=$($DB -c "select (select count(*) from public.appointments where shop_id='$LOJA' and starts_at='$INI2'::timestamptz)
    || '|' || (select count(*) from public.domain_events d join public.appointments a on a.id = d.aggregate_id
               where a.shop_id='$LOJA' and a.starts_at='$INI2'::timestamptz and d.event_type='WHATSAPP_BOOKING_CREATED')
    || '|' || (select count(*) from public.outbox_events where aggregate_id='$AG2')")
  [ "$CONTAS" = "1|1|3" ] \
    || { echo "FALHOU: rodada $R, disputa do horário: reservas|marcadores|outbox = $CONTAS (esperado 1|1|3)"; exit 1; }
done

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
