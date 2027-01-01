#!/bin/sh
# Salvar o horário do profissional e reservar ao mesmo tempo (migração 20261124003700):
#   1. a reserva em andamento: salvar espera a trava dela e a encontra na lista de quem fica de fora;
#   2. salvar em andamento, reserva sem conta esperando: ela só confere o horário DEPOIS da trava, e é recusada. Antes da
#      003700 a conferência vinha antes da trava, e a reserva entrava no horário que a gerência acabou de fechar;
#   3. salvar em andamento, reserva da equipe esperando: recusada com o aviso de fora do expediente;
#   4. duas telas salvando juntas: a segunda recebe MUDOU, e fica o que a primeira gravou.
# Rodar: sh tests/sql/horario-do-profissional-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-horprof
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000034b1
PROF=00000000-0000-4000-8000-0000000034b2
CLI=00000000-0000-4000-8000-0000000034b3
SERV=00000000-0000-4000-8000-0000000034b4
SLUG=conc-horario-profissional-teste
EMAIL=conc-horario-profissional@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-horprof-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-horprof-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos não sai com a loja: sai antes, pela loja
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar horario-do-profissional-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: horário do profissional concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
TMP=$(mktemp -d)
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # encerra os jobs de fundo,
  # menos o trinco (que segura a exclusão mútua até a limpeza terminar) e a vida
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado: sobra de loja ou usuário é falha (só com o
  # trinco: sem ele, os dados podem ser de outra execução)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta horario-do-profissional-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # por último, solta o trinco e encerra a execução (sessões e registro)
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
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: horário do profissional concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas (inclusive um trinco órfão)
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos). Se outra já o tem, desiste sem
# tocar em nada.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('horario-do-profissional-concorrencia', 0));\n" "$TOKEN" \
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

# com o trinco, nenhuma outra execução está viva: o que tiver o marcador é sobra
apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

# loja publicada e pronta para reservar, das 09:00 às 19:00 (gatilhos de cadastro desligados só nesta conexão)
LOJA=$($DB <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status, bookings_enabled, city, trial_ends_at)
VALUES (ARRAY['barbearia'], '$DONO', 'Conc horário', '$SLUG', 'America/Sao_Paulo', true, 'active', true, 'Prova', now() + interval '10 days')
RETURNING id AS loja \gset
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'loja', '$DONO', 'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', :'loja', 'Ana', true);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', :'loja', 'Cliente', '61900000079');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', :'loja', 'Serviço', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (:'loja', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT :'loja', d, '09:00', '19:00', false FROM generate_series(0, 6) d;
SET session_replication_role = origin;
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"
TRAVA_DO_PROFISSIONAL=$(trava_advisory "booking-professional:$PROF")

# só a identidade da dona: o papel do navegador ainda não executa a função (a tela é a B2)
DONA="SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
SERVICO="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
# cada caso usa um dia: hoje + 14 + $1, às 10:00 da loja
dez() { printf "(((now() at time zone 'America/Sao_Paulo')::date + %s + time '10:00') at time zone 'America/Sao_Paulo')" "$((14 + $1))"; }
salvar() { # $1 = início, $2 = versão; a semana inteira até as 19:00
  printf "SELECT coalesce(r ->> 'code', 'ok') FROM public.brizu_salvar_horario_do_profissional('%s', (SELECT jsonb_agg(jsonb_build_object('weekday', d, 'trabalha', true, 'inicio', '%s', 'fim', '19:00')) FROM generate_series(0, 6) d), %s) AS r" \
    "$PROF" "$1" "$2"
}
da_equipe() {
  printf "SELECT coalesce(error, 'ok') FROM public.book_appointment_admin_authorized('%s', '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50, NULL, true, false)" \
    "$DONO" "$LOJA" "$PROF" "$SERV" "$CLI" "$(dez "$1")" "$(dez "$1")"
}
sem_conta() {
  printf "SELECT coalesce(error, 'ok') FROM public.book_appointment_guest('%s', '%s', '%s', %s, %s + interval '30 minutes', 'Pessoa da prova', '61988887771')" \
    "$LOJA" "$PROF" "$SERV" "$(dez "$1")" "$(dez "$1")"
}
exigir() { # $1 = consulta, $2 = esperado, $3 = o que é
  V=$($DB -c "$1")
  [ "$V" = "$2" ] || { echo "FALHOU ($3): esperava $2, veio $V"; exit 1; }
}
marcados() { printf "select count(*) from public.appointments where shop_id = '%s' and starts_at = %s" "$LOJA" "$(dez "$1")"; }
INICIO="select coalesce(min(start_time)::text, 'nenhum') || ' ' || count(*) from public.professional_regular_schedule where professional_id = '$PROF'"
VERSAO="select coalesce((select versao from private.brizu_versao_do_horario where professional_id = '$PROF'), 0)"

# 1) reserva em andamento: salvar espera e a encontra na lista; nada fica gravado
segurar "$SERVICO" "$(da_equipe 1)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(salvar 13:00 0);" "salvar durante a reserva"
[ "$R" = "FICAM_DE_FORA" ] || { echo "FALHOU: salvar durante a reserva devolveu '$R'"; exit 1; }
exigir "$(marcados 1)" 1 "a reserva que estava em andamento"
exigir "$INICIO" "nenhum 0" "o horário sem a confirmação"

# controle: sem mudança no meio, a reserva sem conta das 10:00 entra
$DB -c "delete from public.appointments where shop_id = '$LOJA'" >/dev/null
R0=$(printf "%s\n%s;\n" "$SERVICO" "$(sem_conta 2)" | $DB | tail -1)
[ "$R0" = "ok" ] || { echo "FALHOU: a reserva de controle devolveu '$R0'"; exit 1; }
$DB -c "delete from public.appointments where shop_id = '$LOJA'" >/dev/null

# 2) salvar em andamento: a reserva sem conta espera a trava e é recusada
segurar "$DONA" "$(salvar 13:00 0)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$SERVICO" "$(sem_conta 3);" "reservar sem conta durante o salvar"
[ "$R" = "outside_business_hours" ] || { echo "FALHOU: reservar sem conta durante o salvar devolveu '$R'"; exit 1; }
exigir "$(marcados 3)" 0 "reserva no horário que acabou de fechar"
exigir "$INICIO" "13:00:00 7" "o horário salvo"

# 3) o mesmo com a equipe: volta a abrir às 09:00 e fecha a manhã com a reserva esperando
$DB >/dev/null <<SQL
$DONA
$(salvar 09:00 1);
SQL
exigir "$VERSAO" 2 "a versão depois de reabrir a manhã"
segurar "$DONA" "$(salvar 13:00 2)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$SERVICO" "$(da_equipe 4);" "reservar pela equipe durante o salvar"
[ "$R" = "fora_do_expediente" ] || { echo "FALHOU: reservar pela equipe durante o salvar devolveu '$R'"; exit 1; }
exigir "$(marcados 4)" 0 "reserva da equipe sem a confirmação"

# 4) duas telas: a segunda não grava por cima
segurar "$DONA" "$(salvar 14:00 3)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(salvar 15:00 3);" "duas telas salvando"
[ "$R" = "MUDOU" ] || { echo "FALHOU: a segunda tela devolveu '$R'"; exit 1; }
exigir "$INICIO" "14:00:00 7" "o horário da primeira tela"
exigir "$VERSAO" 4 "a versão depois das duas telas"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
