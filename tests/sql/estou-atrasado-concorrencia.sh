#!/bin/sh
# "Estou atrasado" com outra coisa acontecendo na mesma agenda (migração 20261124003527):
#   1. dois toques ao mesmo tempo: o segundo ESPERA e não empurra de novo;
#   2. o cliente cancela enquanto o profissional confirma: a gravação ESPERA e recusa a lista velha;
#   3. alguém marca o trecho livre enquanto o profissional confirma: a gravação ESPERA e recusa a lista velha.
# Rodar: sh tests/sql/estou-atrasado-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-estou-atrasado
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000352701
BIA=00000000-0000-4000-8000-000000352702
LOJA=00000000-0000-4000-8000-000000352704
F1=00000000-0000-4000-8000-000000352705
CLI=00000000-0000-4000-8000-000000352708
SERV=00000000-0000-4000-8000-000000352710
AP=00000000-0000-4000-8000-000000352711
SLUG=conc-estou-atrasado-teste
EMAILS="'conc-atraso-dona@teste.invalid','conc-atraso-bia@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-estou-atrasado-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from public.domain_events where tenant_id='$LOJA')
  + (select count(*) from public.outbox_events where tenant_id='$LOJA')
  + (select count(*) from pg_class where oid = to_regclass('provas_concorrencia.fusos_do_atraso'))
  + (select count(*) from auth.users where id in ('$DONA','$BIA') and email in ($EMAILS))"
# Devolve a lista de fusos do Brasil (shops_fuso_chk, 003548), que esta prova tira para o fuso sorteado, no banco descartável. Uma
# instrução só: ou a trava volta igual à de antes e validada, ou nada muda e o texto dela continua guardado.
# $1 = sem-trinco: esta execução perdeu o trinco; só mexe se nenhuma outra o tiver.
devolver_fuso() {
  $DB -q >/dev/null <<SQL
DO \$fuso\$
DECLARE v_def text; v_agora text;
BEGIN
  IF to_regclass('provas_concorrencia.fusos_do_atraso') IS NULL THEN
    -- nada foi tirado por esta prova: ainda assim a trava tem de estar lá, validada
    PERFORM 1 FROM pg_constraint WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated;
    IF NOT FOUND THEN RAISE EXCEPTION 'a lista de fusos não está no banco, e não há texto guardado dela'; END IF;
    RETURN;
  END IF;
  IF '${1:-}' = 'sem-trinco' AND NOT pg_try_advisory_xact_lock(hashtextextended('estou-atrasado-concorrencia', 0)) THEN
    RAISE NOTICE 'outra execução desta prova está com a lista de fusos';
    RETURN;
  END IF;
  SELECT t.def INTO STRICT v_def FROM provas_concorrencia.fusos_do_atraso t;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk') THEN
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET timezone = 'America/Sao_Paulo' WHERE id = '$LOJA' AND slug = '$SLUG';
    SET LOCAL session_replication_role = origin;
    EXECUTE 'ALTER TABLE public.shops ADD CONSTRAINT shops_fuso_chk ' || v_def;
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_agora FROM pg_constraint
   WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated;
  IF v_agora IS DISTINCT FROM v_def THEN
    RAISE EXCEPTION 'a lista de fusos não voltou como era: %', coalesce(v_agora, 'ausente ou sem validar');
  END IF;
  DROP TABLE provas_concorrencia.fusos_do_atraso;
END \$fuso\$;
SQL
}
apagar_sobras() {
  devolver_fuso || { echo "FALHOU: a lista de fusos não voltou; rode de novo com --limpar"; return 1; }
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$BIA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where tenant_id='$LOJA';
    SET session_replication_role = replica;
    delete from private.brizu_atrasos_do_horario where appointment_id in (select id from public.appointments where shop_id='$LOJA');
    delete from public.domain_events where tenant_id='$LOJA';
    delete from public.appointment_holds where shop_id='$LOJA';
    delete from public.barber_schedule_blocks where shop_id='$LOJA';
    delete from public.business_hours where shop_id='$LOJA';
    delete from public.appointment_status_history where shop_id='$LOJA';
    delete from public.appointments where shop_id='$LOJA';
    delete from public.professional_services where shop_id='$LOJA';
    delete from public.services where shop_id='$LOJA';
    delete from public.clients where shop_id='$LOJA';
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$BIA') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar estou-atrasado-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: estou atrasado concorrência"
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
  if [ "$DA_VEZ" = "1" ]; then
    if ! trinco_ainda_desta estou-atrasado-concorrencia; then devolver_fuso sem-trinco; OK=0; ST=1
    elif ! apagar_sobras; then OK=0; ST=1; fi
  fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: estou atrasado concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('estou-atrasado-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: a Bia tem um atendimento daqui a duas horas e o trecho seguinte livre, num fuso em que agora são 10 h
montar() {
  apagar_sobras || { echo "FALHOU: não consegui limpar antes de montar"; exit 1; }
  R=$(reg_db -q <<SQL | tail -1
-- o texto da trava fica guardado antes de ela sair, na mesma transação: uma prova morta não a perde
BEGIN;
CREATE TABLE provas_concorrencia.fusos_do_atraso (def text NOT NULL);
INSERT INTO provas_concorrencia.fusos_do_atraso
  VALUES ((SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated));
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
COMMIT;
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-atraso-dona@teste.invalid', now()),
  ('$BIA', 'conc-atraso-bia@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
SELECT ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Atraso', '$SLUG', 'pro', 'active', now() + interval '10 days', now() + interval '10 days',
       CASE WHEN h.d >= 0 THEN 'Etc/GMT+' || h.d ELSE 'Etc/GMT-' || -h.d END
  FROM (SELECT mod(extract(hour FROM now() AT TIME ZONE 'UTC')::integer - 10 + 36, 24) - 12 AS d) AS h;
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT '$LOJA', d, '08:00', '20:00', false FROM generate_series(0, 6) AS d;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$BIA', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active) VALUES ('$F1', '$LOJA', 'Bia', '$BIA', true);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '61900003527');
INSERT INTO public.services (id, shop_id, name, duration_minutes, price) VALUES ('$SERV', '$LOJA', 'Corte', 30, 50);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$F1', '$SERV');
SET session_replication_role = origin;
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES ('$AP', '$LOJA', '$F1', '$SERV', '$CLI', date_trunc('hour', now()) + interval '2 hours', date_trunc('hour', now()) + interval '2 hours 30 minutes', 'confirmed', 50);
SELECT 'montado';
SQL
)
  [ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
  INI=$($DB -c "select starts_at from public.appointments where id = '$AP'")
  # a lista que a Bia conferiu antes de confirmar
  VISTO=$($DB -c "select jsonb_build_array(jsonb_build_object('id', id, 'de', starts_at, 'para', starts_at + interval '15 minutes')) from public.appointments where id = '$AP'")
}
COMO_BIA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$BIA\",\"role\":\"authenticated\"}',false) \\g /dev/null"
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
atrasar() { printf "(SELECT coalesce(r ->> 'code', r ->> 'idempotente') FROM public.brizu_avisar_atraso('%s', 15, '%s') AS r)" "$F1" "$VISTO"; }
andou() { $DB -c "select round(extract(epoch from starts_at - '$INI'::timestamptz) / 60) from public.appointments where id = '$AP'"; }
avisos() { $DB -c "select count(*) from public.outbox_events where tenant_id = '$LOJA' and channel = 'atraso'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. dois toques ao mesmo tempo ─────────────────────────────────────────────
montar
segurar "$COMO_BIA" "$(atrasar)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_BIA" "SELECT $(atrasar);" "dois toques"
[ "$RA" = "false" ] && [ "$R" = "true" ] && [ "$(andou)" = "15" ] && [ "$(avisos)" = "1" ] \
  || { echo "FALHOU (dois toques): '$RA' e '$R', andou $(andou) min, avisos $(avisos)"; exit 1; }
echo "  ok: dois toques (o segundo esperou ${ESPEROU} ms e não empurrou de novo)"

# ── 2. o cliente cancela no meio ──────────────────────────────────────────────
montar
segurar "" "UPDATE public.appointments SET status = 'canceled' WHERE id = '$AP'" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_BIA" "SELECT $(atrasar);" "cancelar e atrasar"
[ "$R" = "LISTA_MUDOU" ] && [ "$(andou)" = "0" ] && [ "$(avisos)" = "0" ] \
  || { echo "FALHOU (cancelar e atrasar): '$R', andou $(andou) min, avisos $(avisos)"; exit 1; }
echo "  ok: cancelar e atrasar (a gravação esperou ${ESPEROU} ms e recusou a lista velha)"

# ── 3. outra pessoa marca o trecho livre ──────────────────────────────────────
montar
segurar "$COMO_SERVIDOR" "(SELECT ok FROM public.book_appointment_admin_authorized('$DONA', '$LOJA', '$F1', '$SERV', '$CLI', '$INI'::timestamptz + interval '30 minutes', '$INI'::timestamptz + interval '1 hour', 50, NULL, true, true))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_BIA" "SELECT $(atrasar);" "marcar e atrasar"
[ "$RA" = "true" ] && [ "$R" = "LISTA_MUDOU" ] && [ "$(andou)" = "0" ] && [ "$(avisos)" = "0" ] \
  || { echo "FALHOU (marcar e atrasar): '$RA' e '$R', andou $(andou) min, avisos $(avisos)"; exit 1; }
echo "  ok: marcar e atrasar (a gravação esperou ${ESPEROU} ms e recusou a lista velha)"

OK=1
