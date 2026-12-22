#!/bin/sh
# Concorrência REAL da remarcação pelo cliente (migração 20261124002000) contra
# a gerência movendo outro atendimento para o MESMO horário
# (brizu_mover_atendimento, 20261124001940), com duas conexões ao banco local.
# Uma conexão segura a transação aberta depois de gravar; a outra chega no
# meio, ESPERA (a mesma trava consultiva do profissional), termina sem impasse
# e é recusada por horário ocupado. Nas duas ordens:
#   1. a gerência move primeiro: o cliente recebe slot_taken;
#   2. o cliente remarca primeiro: a gerência recebe HORARIO_OCUPADO.
# Rodar: sh tests/sql/cliente-remarca-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-remarca
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000e1
CLI=00000000-0000-4000-8000-0000000000e2
PROF=00000000-0000-4000-8000-0000000000e3
SLUG=conc-remarca-teste
EMAIL=conc-remarca@teste.invalid
EMAIL_CLI=conc-remarca-cliente@teste.invalid
LOJA_SQL="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-remarca-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$CLI' and email='$EMAIL_CLI'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users
                    where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                       or (id='$CLI' and coalesce(email, '') <> '$EMAIL_CLI')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id de uma pessoa desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.appointment_status_history where shop_id in $LOJA_SQL;
    delete from public.appointments where shop_id in $LOJA_SQL;
    delete from public.clients where shop_id in $LOJA_SQL;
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
  trinco_limpar cliente-remarca-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: remarca concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta cliente-remarca-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: remarca concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('cliente-remarca-concorrencia', 0));\n" "$TOKEN" \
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

# a dona cria a loja como no app (loja que pode gravar); profissional, serviço,
# o cliente com login e dois atendimentos: A (do cliente) e B (de outro)
LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now()),
       ('$CLI','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL_CLI',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc remarca','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', :'loja', 'Ana', true);
SELECT :'loja';
SQL
)
[ -n "$LOJA" ] || { echo "FALHOU: não montei a loja da prova"; exit 1; }
# expediente de dia inteiro (00:00 a 00:00) e horário base às 08:00 locais: a
# remarcação do cliente confere o expediente (20261124002030) e a prova não
# pode depender da hora em que roda
$DB -c "insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
          select '$LOJA', d, '00:00', '00:00', false from generate_series(0, 6) as d
          on conflict (shop_id, weekday) do update set opens_at = '00:00', closes_at = '00:00',
            break_start = null, break_end = null, closed = false" >/dev/null
T0=$($DB -c "select ((date_trunc('day', now() at time zone 'America/Sao_Paulo') + interval '4 days 8 hours')
               at time zone 'America/Sao_Paulo')::text")
X=$($DB -c "select ('$T0'::timestamptz + interval '5 hours')::text")
montar_atendimentos() {
  $DB -c "delete from public.appointment_status_history where shop_id = '$LOJA';
          delete from public.appointments where shop_id = '$LOJA';
          delete from public.clients where shop_id = '$LOJA' and phone in ('11900000101', '11900000102');
          delete from public.services where shop_id = '$LOJA' and name = 'Corte prova';" >/dev/null
  $DB <<SQL | tail -2 >"$TMP/ids"
WITH s AS (INSERT INTO public.services (shop_id, name, price, duration_minutes)
           VALUES ('$LOJA', 'Corte prova', 80, 60) RETURNING id),
     c1 AS (INSERT INTO public.clients (shop_id, name, phone, user_id)
            VALUES ('$LOJA', 'Cliente prova', '11900000101', '$CLI') RETURNING id),
     c2 AS (INSERT INTO public.clients (shop_id, name, phone)
            VALUES ('$LOJA', 'Outro cliente', '11900000102') RETURNING id),
     a AS (INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
           SELECT '$LOJA', '$PROF', s.id, c1.id, '$T0'::timestamptz, '$T0'::timestamptz + interval '1 hour', 'confirmed', 80
             FROM s, c1 RETURNING id),
     b AS (INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
           SELECT '$LOJA', '$PROF', s.id, c2.id, '$T0'::timestamptz + interval '2 hours', '$T0'::timestamptz + interval '3 hours', 'confirmed', 80
             FROM s, c2 RETURNING id)
SELECT (SELECT id FROM a)::text
UNION ALL
SELECT (SELECT id FROM b)::text;
SQL
  A=$(sed -n 1p "$TMP/ids"); B=$(sed -n 2p "$TMP/ids")
  [ -n "$A" ] && [ -n "$B" ] || { echo "FALHOU: não montei os atendimentos"; exit 1; }
}
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
COMO_CLI="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$CLI\",\"role\":\"authenticated\"}',false) \\g /dev/null"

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
  wait "$PA" || { echo "FALHOU ($3): a primeira conexão deu erro"; exit 1; }
  RA=$(sed -n 's/^A://p' "$TMP/a" | tail -1)
  [ "$ESPEROU" -ge 2000 ] || { echo "FALHOU ($3): a segunda conexão não esperou a primeira (${ESPEROU} ms)"; exit 1; }
}

# ── 1. a gerência move B para X primeiro; o cliente tenta A em X ─────────────
montar_atendimentos
segurar "$COMO_DONA" "SELECT coalesce(public.brizu_mover_atendimento('$B', '$PROF', '$X')->>'code', 'ok')"
no_meio "$COMO_CLI" "SELECT coalesce(error, 'ok') FROM public.reschedule_appointment_authorized('$A', '$X');" "gerência primeiro"
[ "$RA" = "ok" ] || { echo "FALHOU (gerência primeiro): a gerência devia mover, veio '$RA'"; exit 1; }
[ "$R" = "slot_taken" ] || { echo "FALHOU (gerência primeiro): o cliente devia ver slot_taken, veio '$R'"; exit 1; }
[ "$($DB -c "select starts_at = '$X'::timestamptz from public.appointments where id = '$B'")" = "t" ] \
  && [ "$($DB -c "select starts_at = '$T0'::timestamptz from public.appointments where id = '$A'")" = "t" ] \
  || { echo "FALHOU (gerência primeiro): B devia estar em X e A no lugar"; exit 1; }
echo "  ok: gerência primeiro (o cliente esperou ${ESPEROU} ms e viu slot_taken)"

# ── 2. o cliente remarca A para X primeiro; a gerência tenta B em X ──────────
montar_atendimentos
segurar "$COMO_CLI" "SELECT coalesce(error, 'ok') FROM public.reschedule_appointment_authorized('$A', '$X')"
no_meio "$COMO_DONA" "SELECT coalesce(public.brizu_mover_atendimento('$B', '$PROF', '$X')->>'code', 'ok');" "cliente primeiro"
[ "$RA" = "ok" ] || { echo "FALHOU (cliente primeiro): o cliente devia remarcar, veio '$RA'"; exit 1; }
[ "$R" = "HORARIO_OCUPADO" ] || { echo "FALHOU (cliente primeiro): a gerência devia ver HORARIO_OCUPADO, veio '$R'"; exit 1; }
[ "$($DB -c "select starts_at = '$X'::timestamptz from public.appointments where id = '$A'")" = "t" ] \
  && [ "$($DB -c "select starts_at = '$T0'::timestamptz + interval '2 hours' from public.appointments where id = '$B'")" = "t" ] \
  || { echo "FALHOU (cliente primeiro): A devia estar em X e B no lugar"; exit 1; }
N=$($DB -c "select count(*) from public.appointment_status_history where appointment_id = '$A' and origem = 'cliente'")
[ "$N" = "1" ] || { echo "FALHOU (cliente primeiro): histórico do cliente ($N)"; exit 1; }
echo "  ok: cliente primeiro (a gerência esperou ${ESPEROU} ms e viu HORARIO_OCUPADO)"

OK=1
