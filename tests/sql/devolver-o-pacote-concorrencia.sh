#!/bin/sh
# Devolver o valor de um pacote ao mesmo tempo que alguém o usa (migração 20261124003519):
#   1. a devolução segura: quem gasta uma sessão ESPERA, e encontra o pacote cancelado;
#   2. a dona marca um horário com o pacote (brizu_agendar_com_pacote) e ainda não confirmou: a devolução ESPERA, e é
#      recusada (HORARIO_MARCADO);
#   3. a dona e a sócia devolvem o sugerido ao mesmo tempo: a segunda ESPERA e não devolve outra vez.
# Rodar: sh tests/sql/devolver-o-pacote-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-devolve-pacote
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000351901
ADM=00000000-0000-4000-8000-000000351902
PROF=00000000-0000-4000-8000-000000351903
LOJA=00000000-0000-4000-8000-000000351904
F1=00000000-0000-4000-8000-000000351905
F2=00000000-0000-4000-8000-000000351906
CLI=00000000-0000-4000-8000-000000351908
PAC=00000000-0000-4000-8000-000000351909
SERV=00000000-0000-4000-8000-000000351910
# daqui a dois dias, às 10:00 do estabelecimento
H="(((now() AT TIME ZONE 'America/Sao_Paulo')::date + 2 + time '10:00') AT TIME ZONE 'America/Sao_Paulo')"
SLUG=conc-devolve-pacote-teste
EMAILS="'conc-dev-pac-dona@teste.invalid','conc-dev-pac-socia@teste.invalid','conc-devolve-pacote@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-devolve-pacote-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from public.client_packages where shop_id='$LOJA')
  + (select count(*) from public.finance_entries where shop_id='$LOJA')
  + (select count(*) from public.outbox_events where tenant_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where tenant_id='$LOJA';
    SET session_replication_role = replica;
    delete from private.brizu_devolucoes_do_pacote where shop_id='$LOJA';
    delete from private.brizu_devolucoes_de_balcao where shop_id='$LOJA';
    delete from public.finance_entries where shop_id='$LOJA';
    delete from public.finance_categories where shop_id='$LOJA';
    delete from public.client_packages where shop_id='$LOJA';
    delete from public.service_packages where shop_id='$LOJA';
    delete from public.appointment_status_history where shop_id='$LOJA';
    delete from public.appointments where shop_id='$LOJA';
    delete from public.professional_services where shop_id='$LOJA';
    delete from public.services where shop_id='$LOJA';
    delete from public.clients where shop_id='$LOJA';
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$ADM','$PROF') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar devolver-o-pacote-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: devolver o pacote concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta devolver-o-pacote-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: devolver o pacote concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('devolver-o-pacote-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova, com um pacote de 10 sessões por R$ 100,00 e 3 usadas (gatilhos desligados só nesta conexão)
montar() {
  apagar_sobras || { echo "FALHOU: não consegui limpar antes de montar"; exit 1; }
  R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-dev-pac-dona@teste.invalid', now()),
  ('$ADM', 'conc-dev-pac-socia@teste.invalid', now()), ('$PROF', 'conc-devolve-pacote@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Pacote', '$SLUG', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$ADM', 'owner');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$F1', '$LOJA', 'Ficha 1');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '61900003519');
INSERT INTO public.service_packages (id, shop_id, name, total_sessions, price_cents, active) VALUES ('$F2', '$LOJA', 'Dez', 10, 10000, true);
INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents, status)
VALUES ('$PAC', '$LOJA', '$CLI', '$F2', 10, 3, 10000, 'active');
INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, description, entry_date, client_package_id)
VALUES ('$LOJA', 'income', 10000, 'pix', 'Venda de pacote: Dez', current_date, '$PAC');
INSERT INTO public.services (id, shop_id, name, duration_minutes, price) VALUES ('$SERV', '$LOJA', 'Corte', 30, 50);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$F1', '$SERV');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
  [ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
}
como() {
  printf "SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"%s\"}',false) \\\\g /dev/null" "$1"
}
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
devolver() { printf "public.brizu_devolver_do_pacote('%s', 7000, 'pix', NULL, gen_random_uuid()) ->> '%s'" "$PAC" "$1"; }
pacote() { $DB -c "select status || ':' || sessions_used from public.client_packages where id = '$PAC'"; }
saiu() { $DB -c "select coalesce(sum(amount_cents), 0) from public.finance_entries where shop_id = '$LOJA' and kind = 'expense'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. a devolução segura; gastar uma sessão espera e é recusado ──────────────
montar
segurar "$(como "$DONA")" "$(devolver ok)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT r.ok || ':' || r.error FROM public.consume_package_session('$PAC') r;" "devolver e usar"
[ "$RA" = "true" ] && [ "$R" = "false:not_active" ] && [ "$(pacote)" = "canceled:3" ] && [ "$(saiu)" = "7000" ] \
  || { echo "FALHOU (devolver e usar): '$RA' e '$R', pacote $(pacote), saiu $(saiu)"; exit 1; }
echo "  ok: devolver e usar (a sessão esperou ${ESPEROU} ms e foi recusada)"

# ── 2. o horário marcado com o pacote segura a devolução ──────────────────────
montar
segurar "$(como "$DONA")" "public.brizu_agendar_com_pacote('$LOJA', '$F1', '$SERV', '$CLI', $H, $H + interval '30 minutes', '$PAC', true, true) ->> 'ok'"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como "$DONA")" "SELECT $(devolver code);" "marcar e devolver"
[ "$RA" = "true" ] && [ "$R" = "HORARIO_MARCADO" ] && [ "$(pacote)" = "active:4" ] && [ "$(saiu)" = "0" ] \
  || { echo "FALHOU (marcar e devolver): '$RA' e '$R', pacote $(pacote), saiu $(saiu)"; exit 1; }
echo "  ok: marcar e devolver (a devolução esperou ${ESPEROU} ms e viu o horário)"

# ── 3. duas pessoas devolvem o sugerido ao mesmo tempo ────────────────────────
montar
segurar "$(como "$DONA")" "$(devolver ok)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como "$ADM")" "SELECT $(devolver code);" "duas devoluções"
[ "$RA" = "true" ] && [ "$R" = "MOTIVO_OBRIGATORIO" ] && [ "$(saiu)" = "7000" ] \
  || { echo "FALHOU (duas devoluções): '$RA' e '$R', saiu $(saiu)"; exit 1; }
echo "  ok: duas devoluções (a segunda esperou ${ESPEROU} ms, e o dinheiro saiu uma vez)"

OK=1
