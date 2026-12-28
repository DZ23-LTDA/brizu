#!/bin/sh
# O aviso de um agendamento, uma vez para cada pessoa (migração 20261124003536):
#   1. dois processadores pegam o mesmo evento: o segundo ESPERA, e não leva ninguém;
#   2. a fila trata a reserva enquanto ela é solta: soltar ESPERA, vê que a equipe não foi avisada e devolve o aviso à fila;
#   3. a reserva é solta enquanto a fila a trata: a fila ESPERA e anuncia, sem linha a mais.
# Rodar: sh tests/sql/avisos-uma-vez-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-avisos-uma-vez
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000353601
SOCIA=00000000-0000-4000-8000-000000353602
LOJA=00000000-0000-4000-8000-000000353604
F1=00000000-0000-4000-8000-000000353605
CLI=00000000-0000-4000-8000-000000353608
SERV=00000000-0000-4000-8000-000000353610
AP=00000000-0000-4000-8000-000000353611
SLUG=conc-avisos-uma-vez-teste
EMAILS="'conc-avisos-dona@teste.invalid','conc-avisos-socia@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-avisos-uma-vez-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from public.domain_events where tenant_id='$LOJA')
  + (select count(*) from public.outbox_events where tenant_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$SOCIA') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$SOCIA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where tenant_id='$LOJA';
    SET session_replication_role = replica;
    delete from private.brizu_avisos_enviados where evento_id in (select id from public.domain_events where tenant_id='$LOJA');
    delete from private.brizu_anuncios_a_equipe where appointment_id in (select id from public.appointments where shop_id='$LOJA');
    delete from public.domain_events where tenant_id='$LOJA';
    delete from public.appointment_status_history where shop_id='$LOJA';
    delete from public.appointments where shop_id='$LOJA';
    delete from public.professional_services where shop_id='$LOJA';
    delete from public.services where shop_id='$LOJA';
    delete from public.clients where shop_id='$LOJA';
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$SOCIA') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar avisos-uma-vez-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: avisos uma vez concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta avisos-uma-vez-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  JOBS=$(jobs -p)
  for J in $JOBS; do kill "$J" 2>/dev/null; done
  for J in $JOBS; do wait "$J" 2>/dev/null; done
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: avisos uma vez concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('avisos-uma-vez-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova, com uma reserva do site à espera do pagamento; o evento nasce pelo gatilho de verdade
montar() {
  apagar_sobras || { echo "FALHOU: não consegui limpar antes de montar"; exit 1; }
  R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-avisos-dona@teste.invalid', now()),
  ('$SOCIA', 'conc-avisos-socia@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Avisos', '$SLUG', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'owner');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$F1', '$LOJA', 'Ficha 1');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '61900003536');
INSERT INTO public.services (id, shop_id, name, duration_minutes, price) VALUES ('$SERV', '$LOJA', 'Corte', 30, 50);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$F1', '$SERV');
SET session_replication_role = origin;
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, payment_hold_until)
VALUES ('$AP', '$LOJA', '$F1', '$SERV', '$CLI', now() + interval '2 days', now() + interval '2 days 30 minutes', 'pending', 50, now() + interval '30 minutes');
SELECT 'montado';
SQL
)
  [ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
  EV=$($DB -c "select id from public.domain_events where aggregate_id = '$AP'")
}
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
soltar() { printf "public.brizu_soltar_reserva_sem_cobranca('%s', '%s', '%s')" "$AP" "$LOJA" "$CLI"; }
na_fila() { $DB -c "select count(*) from public.outbox_events where event_id = '$EV' and channel = 'push' and status = 'PENDING'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. dois processadores no mesmo evento ─────────────────────────────────────
montar
segurar "$COMO_SERVIDOR" "cardinality(public.brizu_reservar_avisos('$EV', ARRAY['$DONA', '$SOCIA']::uuid[]))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT cardinality(public.brizu_reservar_avisos('$EV', ARRAY['$SOCIA', '$DONA']::uuid[]));" "dois processadores"
[ "$RA" = "2" ] && [ "$R" = "0" ] || { echo "FALHOU (dois processadores): '$RA' e '$R'"; exit 1; }
echo "  ok: dois processadores (o segundo esperou ${ESPEROU} ms e não levou ninguém)"

# ── 2. soltar a reserva enquanto a fila a trata ───────────────────────────────
montar
$DB -c "update public.outbox_events set status = 'PROCESSING' where event_id = '$EV' and channel = 'push'" >/dev/null
segurar "$COMO_SERVIDOR" "public.brizu_anunciar_horario('$EV')"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT $(soltar);" "tratar e soltar"
[ "$RA" = "calado" ] && [ "$R" = "solta" ] && [ "$(na_fila)" = "1" ] \
  || { echo "FALHOU (tratar e soltar): '$RA' e '$R', na fila $(na_fila)"; exit 1; }
echo "  ok: tratar e soltar (soltar esperou ${ESPEROU} ms e devolveu o aviso à fila)"

# ── 3. tratar enquanto a reserva é solta ──────────────────────────────────────
montar
segurar "$COMO_SERVIDOR" "$(soltar)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT public.brizu_anunciar_horario('$EV');" "soltar e tratar"
[ "$RA" = "solta" ] && [ "$R" = "agora" ] && [ "$(na_fila)" = "1" ] \
  || { echo "FALHOU (soltar e tratar): '$RA' e '$R', na fila $(na_fila)"; exit 1; }
echo "  ok: soltar e tratar (a fila esperou ${ESPEROU} ms e anunciou)"

OK=1
