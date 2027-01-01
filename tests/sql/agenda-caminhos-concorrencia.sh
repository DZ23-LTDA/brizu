#!/bin/sh
# F26, etapa 1 (A5): concorrência dos caminhos de criação e remarcação que ainda
# não tinham prova, SEM mudar comportamento. Supabase LOCAL, conexões de
# verdade e um PORTEIRO (lock consultivo de outra sessão): A grava e para no
# porteiro com a transação aberta; B tenta o MESMO horário do MESMO
# profissional e tem de ficar PARADA numa trava (conferido em
# pg_stat_activity); solto o porteiro, A vence e no horário fica UM atendimento.
#
# Cenários (cada um num dia diferente; as remarcações pelo painel, mover x mover e
# mover x criar nos dois sentidos, são da A1 da Agenda):
#   painel x painel      book_appointment_admin_authorized nas duas
#   pacote x painel      brizu_agendar_com_pacote (A) e o painel (B)
#   cliente x painel     book_appointment_customer (A) e o painel (B): desde a
#                        20261124002300 (trava única do profissional, achado A2)
#                        B espera a trava CONSULTIVA de A, não o EXCLUDE
#   público x público    book_appointment_guest_com_reserva nas duas
#   público x painel e painel x público: a mesma trava consultiva nos dois sentidos
#   cliente remarca x painel: reschedule_appointment_authorized (A) e o painel
#                        (B), também na trava consultiva
#   recorrência x painel brizu_criar_recorrencia (A, a repetição da semana
#                        seguinte) e o painel (B) no horário da repetição
#   Sofia remarca x painel reschedule_appointment_safe (A) e o painel (B)
# B pode responder com recusa (ok falso) ou com o erro do EXCLUDE: o que a
# prova exige é que não haja dois atendimentos no horário.
# E duas corridas no MESMO atendimento (F26, etapa 3a, 20261124002310): o
# arrastar na agenda x a Sofia e o cliente remarcando x a Sofia. Sem a ordem
# das travas da 2310 (profissional antes da linha) elas dão deadlock.
# E dois "qualquer profissional" do painel em ordens opostas (3a-bis,
# 20261124002315): sem soltar a trava do candidato recusado, deadlock.
# E a loja suspensa enquanto a Sofia espera a trava (etapa 5, 20261124002450):
# remarcar e marcar recusam com shop_read_only, sem gravar. Só com o plano
# vencido, remarcar o que já existe é permitido (20261124003389), e quem prova é
# tests/sql/plano-vencido-encerra-o-que-existe.sql.
#
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS). Sozinha:
#         sh tests/sql/agenda-caminhos-concorrencia.sh   (apaga os dados no fim)
#         sh tests/sql/agenda-caminhos-concorrencia.sh --limpar
set -eu
# pasta temporária DESTA prova (nunca TMP/TEMP do ambiente: no Git Bash do
# Windows TMP é a pasta temporária do usuário). Zerada antes de qualquer trap;
# o trap só apaga o que o mktemp criou dentro de /tmp.
PROVA_TMP=""
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
PFX=conc-agenda-caminhos
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT $PSQL"; }
conectar
DONO=00000000-0000-4000-8000-0000000000b1
CLIU=00000000-0000-4000-8000-0000000000b2
SLUG=conc-agenda-caminhos-teste
EMAIL=conc-agenda-caminhos@teste.invalid
EMAIL_CLI=conc-agenda-caminhos-cliente@teste.invalid

# só no banco com as duas marcas de banco local
GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

# ── limpeza por MARCADOR (R15): a dona e a usuária cliente de ids fixos COM os
# e-mails desta prova, e a loja de slug fixo da dona (com tudo o que a prova
# grava nela); sessões 'conc-agenda-caminhos-<token>...'. Os dados só saem com
# o TRINCO desta execução (ou no --limpar, sem execução viva). Ver
# tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-agenda-caminhos-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$CLIU' and email='$EMAIL_CLI'))
  + (select count(*) from public.appointments where shop_id in $DA_LOJA)
  + (select count(*) from public.clients where shop_id in $DA_LOJA)
  + (select count(*) from public.client_packages where shop_id in $DA_LOJA)
  + (select count(*) from private.brizu_ficha_criada where client_id in
       (select id from public.clients where shop_id in $DA_LOJA))
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)
  + (select count(*) from public.domain_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                     or (id='$CLIU' and coalesce(email, '') <> '$EMAIL_CLI')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id fixo desta prova é de outro usuário; nada apagado"; return 1; }
  # os gatilhos de cadastro e de pacote seguram alguns DELETEs: saem com
  # session_replication_role = replica, só nesta conexão, só nesta loja
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.domain_events where tenant_id in $DA_LOJA;
    -- a ficha criada pelo caminho público/cliente: FK com ON DELETE CASCADE para
    -- clients, mas os clientes saem em modo replica (sem cascade); sai antes
    delete from private.brizu_ficha_criada where client_id in
      (select id from public.clients where shop_id in $DA_LOJA);
    -- a marca da reserva sem conta (20261124003411): também sairia só por cascade
    delete from private.brizu_reserva_sem_login where appointment_id in
      (select id from public.appointments where shop_id in $DA_LOJA);
    set session_replication_role = replica;
    delete from public.appointment_status_history where appointment_id in
      (select id from public.appointments where shop_id in $DA_LOJA);
    delete from public.appointments where shop_id in $DA_LOJA;
    delete from public.client_packages where shop_id in $DA_LOJA;
    delete from public.service_packages where shop_id in $DA_LOJA;
    delete from public.clients where shop_id in $DA_LOJA;
    delete from public.business_hours where shop_id in $DA_LOJA;
    delete from public.professional_services where shop_id in $DA_LOJA;
    delete from public.services where shop_id in $DA_LOJA;
    delete from public.professionals where shop_id in $DA_LOJA;
    delete from public.shop_members where shop_id in $DA_LOJA;
    set session_replication_role = origin;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);
    delete from auth.users where id='$CLIU' and email='$EMAIL_CLI';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trap '' INT TERM HUP
  trinco_limpar agenda-caminhos-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: caminhos da agenda concorrência"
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
  # um TERM/INT ou um erro no meio da limpeza não pode cortá-la
  set +e
  trap '' INT TERM HUP
  vida_soltar
  # 1) derruba as sessões de trabalho desta execução, menos o trinco e a vida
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta agenda-caminhos-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  [ -n "$PROVA_TMP" ] && [ -d "$PROVA_TMP" ] && case "$PROVA_TMP" in /tmp/*) rm -rf -- "$PROVA_TMP" ;; esac
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: caminhos da agenda concorrência"; fi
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

# TRINCO: uma execução por vez (ids fixos). Se outra já o tem, desiste.
printf "SELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('agenda-caminhos-concorrencia', 0));\n" \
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
PROVA_TMP=$(mktemp -d "/tmp/$PFX.XXXXXX")

# ids da loja novos a cada execução (a dona e o slug são o marcador)
IDS=$($DB -c "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1,18)")
[ "$(echo "$IDS" | wc -w | tr -d ' ')" = "18" ] || { echo "FALHOU: não consegui gerar os ids da loja ('$IDS')"; exit 1; }
set -- $IDS
LOJA=$1; PROF=$2; SERV=$3; CLI1=$4; CLI2=$5; CLIC=$6; PAC=$7; CP=$8; XREM=$9
shift 9; XMOV=$1; XCLI=$2; XCS=$3; PROF2=$4; XPLANO=$5
# os quatro atendimentos das corridas de remarcar pelo painel (A1 da Agenda)
shift 5; XA=$1; XB=$2; XC=$3; XD=$4
set --
# dia D (horário de Brasília) às 10h, D dias à frente
NO_DIA() { echo "((date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '$1 days $2 hours') AT TIME ZONE 'America/Sao_Paulo')"; }
# com o trinco e as sobras já apagadas, os ids fixos não podem existir: se
# existirem, são de outra coisa e a prova não toca neles
[ "$($DB -c "select count(*) from auth.users where id in ('$DONO', '$CLIU')")" = "0" ] \
  || { echo "FALHOU: um id fixo desta prova já existe em auth.users; nada foi criado"; exit 1; }
# posse R15: os usuários ficam marcados como desta execução ANTES de existir
marcar_usuario "$DONO"
marcar_usuario "$CLIU"
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL'), ('$CLIU', '$EMAIL_CLI');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, marketplace_visible, bookings_enabled, city)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONO', 'Conc caminhos da agenda', '$SLUG', 'America/Sao_Paulo', now() + interval '20 days', true, true, 'Prova');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', '$LOJA', 'P1', true), ('$PROF2', '$LOJA', 'P2', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
VALUES ('$SERV', '$LOJA', 'Corte', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT '$LOJA', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI1', '$LOJA', 'Cliente 1', '11955551001'), ('$CLI2', '$LOJA', 'Cliente 2', '11955551002');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES ('$CLIC', '$LOJA', 'Cliente conta', '11955551003', '$CLIU');
INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids) VALUES ('$PAC', '$LOJA', 'Pacote', 3, ARRAY['$SERV'::uuid]);
INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, expires_at)
VALUES ('$CP', '$LOJA', '$CLI1', '$PAC', 3, 0, now() + interval '30 days');
-- atendimento que a Sofia remarca (dia 9, 9h) e o pai da recorrência (dia 7, 10h)
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES ('$XREM', '$LOJA', '$PROF', '$SERV', '$CLI2', $(NO_DIA 9 9), $(NO_DIA 9 9) + interval '30 minutes', 'confirmed', 50),
-- atendimento que o arrastar e a Sofia mexem ao mesmo tempo (dia 13, 9h)
       ('$XMOV', '$LOJA', '$PROF', '$SERV', '$CLI1', $(NO_DIA 13 9), $(NO_DIA 13 9) + interval '30 minutes', 'confirmed', 50),
-- atendimentos da cliente com conta: um que ela remarca contra o painel (dia
-- 15, 9h) e um que ela e a Sofia mexem ao mesmo tempo (dia 16, 9h)
       ('$XCLI', '$LOJA', '$PROF', '$SERV', '$CLIC', $(NO_DIA 15 9), $(NO_DIA 15 9) + interval '30 minutes', 'confirmed', 50),
       ('$XCS', '$LOJA', '$PROF', '$SERV', '$CLIC', $(NO_DIA 16 9), $(NO_DIA 16 9) + interval '30 minutes', 'confirmed', 50),
-- atendimento que a Sofia tenta remarcar enquanto a loja é suspensa (dia 18, 9h)
       ('$XPLANO', '$LOJA', '$PROF', '$SERV', '$CLI1', $(NO_DIA 18 9), $(NO_DIA 18 9) + interval '30 minutes', 'confirmed', 50);
-- dia 17, 10h: os dois profissionais ocupados ("qualquer profissional" recusa nos dois)
INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES ('$LOJA', '$PROF', '$SERV', '$CLI1', $(NO_DIA 17 10), $(NO_DIA 17 10) + interval '30 minutes', 'confirmed', 50),
       ('$LOJA', '$PROF2', '$SERV', '$CLI1', $(NO_DIA 17 10), $(NO_DIA 17 10) + interval '30 minutes', 'confirmed', 50);
-- remarcar pelo painel (A1 da Agenda): dois atendimentos que vão ao MESMO horário (dia
-- 20, 9h e 11h), e um para cada corrida com a marcação do painel (dias 22 e 23, 9h)
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES ('$XA', '$LOJA', '$PROF', '$SERV', '$CLI1', $(NO_DIA 20 9), $(NO_DIA 20 9) + interval '30 minutes', 'confirmed', 50),
       ('$XB', '$LOJA', '$PROF', '$SERV', '$CLI2', $(NO_DIA 20 11), $(NO_DIA 20 11) + interval '30 minutes', 'confirmed', 50),
       ('$XC', '$LOJA', '$PROF', '$SERV', '$CLI1', $(NO_DIA 22 9), $(NO_DIA 22 9) + interval '30 minutes', 'confirmed', 50),
       ('$XD', '$LOJA', '$PROF', '$SERV', '$CLI2', $(NO_DIA 23 9), $(NO_DIA 23 9) + interval '30 minutes', 'confirmed', 50);
SET session_replication_role = origin;
SQL
[ "$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO'")" = "1" ] \
  || { echo "FALHOU: a loja de teste não foi criada"; exit 1; }
R=$($DB -c "select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) is null; select ok || '|' || coalesce(appointment_id::text, '') || '|' || coalesce(error, '') from public.book_appointment_admin_authorized('$DONO', '$LOJA', '$PROF', '$SERV', '$CLI2', $(NO_DIA 7 10), $(NO_DIA 7 10) + interval '30 minutes', 50, 'pai')" 2>&1) || true
# (ok || '|' converte o booleano para texto: 'true'; aceita também 't')
PAI=$(echo "$R" | sed -n 's/^t\(rue\)\{0,1\}|\([0-9a-f-]\{36\}\)|$/\2/p')
[ -n "$PAI" ] || { echo "FALHOU: o atendimento pai da recorrência não foi criado ($R)"; exit 1; }

# espera a sessão de fundo $1 cumprir a condição $2 em pg_stat_activity: os mesmos 60 s, numa conexão só (cada
# docker exec chega a custar 10 s com a máquina cheia, e um por volta levava a prova a 40 minutos)
esperar_sessao() {
  $DB >/dev/null <<SQL && return 0
DO \$espera\$
BEGIN
  FOR i IN 1..120 LOOP
    PERFORM pg_stat_clear_snapshot();
    IF (select count(*) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and state='active' and $2) = 1 THEN
      RETURN;
    END IF;
    PERFORM pg_sleep(0.5);
  END LOOP;
  RAISE EXCEPTION 'a sessão % não chegou ao ponto de espera', '$RUN-$1';
END \$espera\$;
SQL
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
# solta o porteiro $1 (só a sessão registrada desta execução)
soltar_porteiro() {
  V=$($DB -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name='$RUN-$1' and $(registrada_desta) and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro $1 não estava segurando ($V)"; exit 1; }
}
COMO_DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims', '{\"sub\":\"$DONO\",\"role\":\"authenticated\"}', false) \\g /dev/null"
COMO_CLIENTE="SET ROLE authenticated;
SELECT set_config('request.jwt.claims', '{\"sub\":\"$CLIU\",\"role\":\"authenticated\"}', false) \\g /dev/null"
COMO_SERVICO="SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) \\g /dev/null"
PAINEL() { # $1 = cliente, $2 = início
  echo "SELECT ok, error FROM public.book_appointment_admin_authorized('$DONO', '$LOJA', '$PROF', '$SERV', '$1', $2, $2 + interval '30 minutes', 50, NULL);"
}

# corrida <nome> <prep A> <sql A> <prep B> <sql B> <início do horário> [<espera de B>]
# <espera de B>: wait_event exigido (ex.: transactionid, a espera do EXCLUDE
# pela gravação ainda aberta de A); sem ele, qualquer trava, desde que de A
corrida() {
  NOME=$1; PREPA=$2; SQLA=$3; PREPB=$4; SQLB=$5; INI=$6; ESPERA=${7:-}
  GATE="hashtextextended('$RUN-$NOME', 0)"
  printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo "porteiro-$NOME" >/dev/null 2>&1 &
  esperar_sessao "porteiro-$NOME" "wait_event='PgSleep'"
  printf "%s\nBEGIN;\n%s\nSELECT pg_advisory_xact_lock_shared(%s) \\\\g /dev/null\nCOMMIT;\n" \
    "$PREPA" "$SQLA" "$GATE" | fundo "$NOME-A" > "$PROVA_TMP/$NOME-A" 2>&1 &
  PA=$!
  esperar_sessao "$NOME-A" "wait_event_type='Lock' and wait_event='advisory'"
  printf "%s\n%s\n" "$PREPB" "$SQLB" | fundo "$NOME-B" > "$PROVA_TMP/$NOME-B" 2>&1 &
  PB=$!
  # B PARADA numa trava que é DE A: A está entre os bloqueadores de B
  # (pg_blocking_pids), e não uma trava qualquer de outra sessão
  POR_A="wait_event_type='Lock' and exists (select 1 from pg_stat_activity a
           where a.application_name='$RUN-$NOME-A' and a.pid = any(pg_blocking_pids(pg_stat_activity.pid)))"
  [ -z "$ESPERA" ] || POR_A="$POR_A and wait_event='$ESPERA'"
  esperar_sessao "$NOME-B" "$POR_A"
  soltar_porteiro "porteiro-$NOME"
  SA=0; wait $PA || SA=$?
  SB=0; wait $PB || SB=$?
  [ "$SA" = "0" ] || { echo "FALHOU: $NOME, A terminou com erro: $(cat "$PROVA_TMP/$NOME-A")"; exit 1; }
  grep -Eq '^t\||"ok": ?true' "$PROVA_TMP/$NOME-A" \
    || { echo "FALHOU: $NOME, A não gravou: $(cat "$PROVA_TMP/$NOME-A")"; exit 1; }
  # B: recusa (ok falso) ou o erro do EXCLUDE; nunca um segundo atendimento
  if [ "$SB" = "0" ]; then
    # B é sempre o painel ou o público: uma linha "f|<motivo>", nada além
    [ "$(grep -c . "$PROVA_TMP/$NOME-B")" = "1" ] && grep -Eq '^f\|.+' "$PROVA_TMP/$NOME-B" \
      || { echo "FALHOU: $NOME, B não recusou com ok falso e motivo: $(cat "$PROVA_TMP/$NOME-B")"; exit 1; }
  else
    grep -q 'appointments_no_overlap' "$PROVA_TMP/$NOME-B" \
      || { echo "FALHOU: $NOME, B falhou com erro inesperado: $(cat "$PROVA_TMP/$NOME-B")"; exit 1; }
  fi
  N=$($DB -c "select count(*) from public.appointments where professional_id='$PROF'
                and status not in ('canceled','no_show')
                and tstzrange(starts_at, ends_at, '[)') && tstzrange($INI, $INI + interval '30 minutes', '[)')")
  [ "$N" = "1" ] || { echo "FALHOU: $NOME, $N atendimentos no mesmo horário (A: $(cat "$PROVA_TMP/$NOME-A"); B: $(cat "$PROVA_TMP/$NOME-B"))"; exit 1; }
  echo "  corrida $NOME: B esperou a trava de A${ESPERA:+ ($ESPERA)}; um atendimento só"
}

H=$(NO_DIA 3 10)
corrida painel "$COMO_SERVICO" "$(PAINEL "$CLI1" "$H")" "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H"

H=$(NO_DIA 4 10)
corrida pacote "$COMO_DONA" \
  "SELECT public.brizu_agendar_com_pacote('$LOJA', '$PROF', '$SERV', '$CLI1', $H, $H + interval '30 minutes', '$CP');" \
  "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H"

H=$(NO_DIA 5 10)
corrida cliente "$COMO_CLIENTE" \
  "SELECT ok, error FROM public.book_appointment_customer('$LOJA', '$PROF', '$SERV', '$CLIC', $H, $H + interval '30 minutes', NULL, NULL);" \
  "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H" advisory

H=$(NO_DIA 6 10)
PUBLICO() { echo "SELECT ok, error FROM public.book_appointment_guest_com_reserva('$LOJA', '$PROF', '$SERV', $H, $H + interval '30 minutes', '$1', '$2', NULL, NULL, NULL, NULL);"; }
corrida publico "$COMO_SERVICO" "$(PUBLICO 'Visitante A' '11955552001')" \
  "$COMO_SERVICO" "$(PUBLICO 'Visitante B' '11955552002')" "$H"

# público e painel, nos dois sentidos: com a trava única (20261124002300) B
# espera a trava CONSULTIVA de A, não o EXCLUDE
H=$(NO_DIA 11 10)
corrida publico-painel "$COMO_SERVICO" "$(PUBLICO 'Visitante C' '11955552003')" \
  "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H" advisory

H=$(NO_DIA 12 10)
corrida painel-publico "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" \
  "$COMO_SERVICO" "$(PUBLICO 'Visitante D' '11955552004')" "$H" advisory

H=$(NO_DIA 14 10)
corrida recorrencia "$COMO_DONA" \
  "SELECT public.brizu_criar_recorrencia('$PAI', 'WEEKLY', 1);" \
  "$COMO_SERVICO" "$(PAINEL "$CLI1" "$H")" "$H"

H=$(NO_DIA 9 10)
corrida remarca "$COMO_SERVICO" \
  "SELECT ok, error FROM public.reschedule_appointment_safe('$XREM', '$PROF', $H, $H + interval '30 minutes');" \
  "$COMO_SERVICO" "$(PAINEL "$CLI1" "$H")" "$H"

H=$(NO_DIA 15 10)
corrida cliente-remarca "$COMO_CLIENTE" \
  "SELECT ok, error FROM public.reschedule_appointment_authorized('$XCLI', $H);" \
  "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H" advisory

# ── o MESMO atendimento mexido por dois caminhos ao mesmo tempo (F26, 3a) ──
# mesma_linha <nome> <atendimento> <dia> <prep X> <sql X, com %s = início>
# A Sofia (S, reschedule_appointment_safe) pega a trava do profissional e
# depois atualiza a linha. X é o arrastar (brizu_mover_atendimento) ou o
# cliente (reschedule_appointment_authorized). Ordem de chegada controlada por
# um porteiro que segura a trava do profissional: S entra na fila da trava; X
# entra depois dela. Sem a 20261124002310, X trava a LINHA antes de entrar na
# fila: solto o porteiro, a trava vai para S, que espera a linha presa por X,
# que espera a trava presa por S, e o Postgres derruba uma delas (40P01). Com a
# 2310, X espera a trava do profissional sem a linha. Exigido: as duas
# terminam sem impasse e o atendimento fica num dos dois horários.
mesma_linha() {
  NOME=$1; APT=$2; DIA=$3; PREPX=$4; SQLX=$5
  GATE_PROF="hashtextextended('booking-professional:' || '$PROF', 0)"
  printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE_PROF" | fundo "porteiro-$NOME" >/dev/null 2>&1 &
  esperar_sessao "porteiro-$NOME" "wait_event='PgSleep'"
  H_S=$(NO_DIA "$DIA" 11)
  H_X=$(NO_DIA "$DIA" 10)
  printf "%s\nSELECT ok, error FROM public.reschedule_appointment_safe('%s', '%s', %s, %s + interval '30 minutes');\n" \
    "$COMO_SERVICO" "$APT" "$PROF" "$H_S" "$H_S" | fundo "$NOME-S" > "$PROVA_TMP/$NOME-S" 2>&1 &
  PS=$!
  esperar_sessao "$NOME-S" "wait_event_type='Lock' and wait_event='advisory'"
  # shellcheck disable=SC2059 # SQLX traz o %s do início
  printf "%s\n$SQLX\n" "$PREPX" "$H_X" | fundo "$NOME-X" > "$PROVA_TMP/$NOME-X" 2>&1 &
  PX=$!
  # X parada na fila da trava do profissional (antes da 2310, já com a linha presa)
  esperar_sessao "$NOME-X" "wait_event_type='Lock' and wait_event='advisory'"
  soltar_porteiro "porteiro-$NOME"
  SS=0; wait $PS || SS=$?
  SX=0; wait $PX || SX=$?
  # (a remarcação da Sofia engolia o impasse como internal_error; desde a 2310
  # ele seria try_again. Mas try_again da Sofia também é o desfecho certo se X
  # acordar primeiro e mover o atendimento: a ordem da fila não é contrato.
  # Impasse é deadlock ou internal_error; o invariante final decide o resto)
  if grep -qiE 'deadlock|internal_error' "$PROVA_TMP/$NOME-S" "$PROVA_TMP/$NOME-X"; then
    echo "FALHOU: $NOME, impasse no mesmo atendimento (S saída $SS: $(cat "$PROVA_TMP/$NOME-S"); X saída $SX: $(cat "$PROVA_TMP/$NOME-X"))"
    exit 1
  fi
  [ "$SS" = "0" ] && [ "$SX" = "0" ] \
    || { echo "FALHOU: $NOME, erro inesperado (S: $(cat "$PROVA_TMP/$NOME-S"); X: $(cat "$PROVA_TMP/$NOME-X"))"; exit 1; }
  # ao menos uma das duas gravou (nenhuma ficou sem desfecho)
  grep -Eq '^t\||^ok$' "$PROVA_TMP/$NOME-S" "$PROVA_TMP/$NOME-X" \
    || { echo "FALHOU: $NOME, nenhuma das duas remarcou (S: $(cat "$PROVA_TMP/$NOME-S"); X: $(cat "$PROVA_TMP/$NOME-X"))"; exit 1; }
  N=$($DB -c "select count(*) from public.appointments where id='$APT' and starts_at in ($H_S, $H_X)")
  [ "$N" = "1" ] || { echo "FALHOU: $NOME, o atendimento não ficou em nenhum dos dois horários"; exit 1; }
  echo "  corrida $NOME: sem impasse no mesmo atendimento; ficou num dos dois horários"
}

mesma_linha arrastar-sofia "$XMOV" 13 "$COMO_DONA" \
  "SELECT coalesce(public.brizu_mover_atendimento('$XMOV', '$PROF', %s)->>'code', 'ok');"
mesma_linha cliente-sofia "$XCS" 16 "$COMO_CLIENTE" \
  "SELECT ok, error FROM public.reschedule_appointment_authorized('$XCS', %s);"

# ── remarcar pelo painel (A1 da Agenda): o botão "Remarcar" usa o MESMO
# brizu_mover_atendimento do arrastar. Duas pessoas no mesmo horário do mesmo
# profissional, com conexões de verdade: B espera a trava de A (que é do
# profissional), A grava e B recusa; no horário fica UM atendimento.
#   mover x mover      duas remarcações para o mesmo horário
#   mover x criar      a remarcação (A) e a marcação do painel (B)
#   criar x mover      a marcação do painel (A) e a remarcação (B)
MOVER() { # $1 = atendimento, $2 = início: uma linha "t|" ou "f|<código>"
  echo "SELECT (r->>'ok')::boolean, coalesce(r->>'code', '') FROM (SELECT public.brizu_mover_atendimento('$1', '$PROF', $2) AS r) s;"
}
H=$(NO_DIA 21 10)
corrida mover-mover "$COMO_DONA" "$(MOVER "$XA" "$H")" "$COMO_DONA" "$(MOVER "$XB" "$H")" "$H"
# B recusou por horário ocupado, e o atendimento recusado ficou onde estava
grep -Eq '^f\|HORARIO_OCUPADO$' "$PROVA_TMP/mover-mover-B" \
  || { echo "FALHOU: mover-mover, B devia recusar com HORARIO_OCUPADO: $(cat "$PROVA_TMP/mover-mover-B")"; exit 1; }
[ "$($DB -c "select count(*) from public.appointments where id='$XB' and starts_at = $(NO_DIA 20 11)")" = "1" ] \
  || { echo "FALHOU: mover-mover, o atendimento recusado saiu do horário dele"; exit 1; }

H=$(NO_DIA 24 10)
corrida mover-criar "$COMO_DONA" "$(MOVER "$XC" "$H")" "$COMO_SERVICO" "$(PAINEL "$CLI2" "$H")" "$H"
# A (a remarcação) ganhou: o atendimento está no horário novo, e a marcação recusada não deixou nada
[ "$($DB -c "select count(*) from public.appointments where id='$XC' and starts_at = $H")" = "1" ] \
  || { echo "FALHOU: mover-criar, o atendimento remarcado não ficou no horário novo"; exit 1; }
[ "$($DB -c "select count(*) from public.appointments where client_id='$CLI2' and starts_at = $H")" = "0" ] \
  || { echo "FALHOU: mover-criar, a marcação recusada gravou uma linha"; exit 1; }

H=$(NO_DIA 25 10)
corrida criar-mover "$COMO_SERVICO" "$(PAINEL "$CLI1" "$H")" "$COMO_DONA" "$(MOVER "$XD" "$H")" "$H"
grep -Eq '^f\|HORARIO_OCUPADO$' "$PROVA_TMP/criar-mover-B" \
  || { echo "FALHOU: criar-mover, B devia recusar com HORARIO_OCUPADO: $(cat "$PROVA_TMP/criar-mover-B")"; exit 1; }

# ── dois "qualquer profissional" do painel em ordens opostas (F26, 3a-bis) ──
# book_appointment_any_professional_admin tenta os profissionais em ordem
# sorteada; com os dois ocupados no dia 17 às 10h, cada candidato recusa.
# Sem a 20261124002315 a trava do recusado ficava presa: A (P1 depois P2) e
# B (P2 depois P1) se esperavam em cruz e o Postgres derrubava uma (40P01, que
# o painel devolvia como try_again). A ordem de cada um é fixada com setseed
# (sementes sondadas aqui, com a mesma consulta da função) e dois porteiros
# seguram P1 e P2: A espera P1, B espera P2; soltos juntos, cada um pega o seu
# primeiro. Exigido: os dois recusam com slot_taken, sem impasse.
CHAVE() { echo "hashtextextended('booking-professional:' || '$1', 0)"; }
SEMENTES="0.1 0.2 0.3 0.4 0.5 0.6 0.7 0.8 0.9 -0.1 -0.2 -0.3 -0.4 -0.5"
# uma linha por semente, na ordem: quem a consulta da função sorteia primeiro
SORTEADOS=$(for S in $SEMENTES; do
  printf 'select setseed(%s) \\g /dev/null\n' "$S"
  echo "select p.id from public.professionals p where p.shop_id = '$LOJA' and p.active = true order by random() limit 1;"
done | $DB)
SEM_P1=""; SEM_P2=""
set -- $SEMENTES
for Q in $SORTEADOS; do
  [ -z "$SEM_P1" ] && [ "$Q" = "$PROF" ] && SEM_P1=$1
  [ -z "$SEM_P2" ] && [ "$Q" = "$PROF2" ] && SEM_P2=$1
  shift
done
[ -n "$SEM_P1" ] && [ -n "$SEM_P2" ] \
  || { echo "FALHOU: qualquer-profissional, não achei sementes para as duas ordens ($SEM_P1/$SEM_P2)"; exit 1; }
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$(CHAVE "$PROF")" | fundo porteiro-q1 >/dev/null 2>&1 &
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$(CHAVE "$PROF2")" | fundo porteiro-q2 >/dev/null 2>&1 &
esperar_sessao porteiro-q1 "wait_event='PgSleep'"
esperar_sessao porteiro-q2 "wait_event='PgSleep'"
H=$(NO_DIA 17 10)
QUALQUER="SELECT ok, error FROM public.book_appointment_any_professional_admin('$LOJA', '$SERV', '$CLI2', $H, $H + interval '30 minutes', 50, NULL);"
printf "%s\nSELECT setseed(%s) \\\\g /dev/null\n%s\n" "$COMO_SERVICO" "$SEM_P1" "$QUALQUER" | fundo qualquer-A > "$PROVA_TMP/qualquer-A" 2>&1 &
PA=$!
printf "%s\nSELECT setseed(%s) \\\\g /dev/null\n%s\n" "$COMO_SERVICO" "$SEM_P2" "$QUALQUER" | fundo qualquer-B > "$PROVA_TMP/qualquer-B" 2>&1 &
PB=$!
# cada um parado na trava do SEU primeiro profissional: A pelo porteiro do P1,
# B pelo do P2 (chaves diferentes; senão as duas só se enfileiram e a prova
# não exercita as ordens opostas)
POR_PORTEIRO() { # $1 = porteiro que tem de estar entre os bloqueadores
  echo "wait_event_type='Lock' and wait_event='advisory' and exists (select 1 from pg_stat_activity g
          where g.application_name='$RUN-$1' and g.pid = any(pg_blocking_pids(pg_stat_activity.pid)))"
}
esperar_sessao qualquer-A "$(POR_PORTEIRO porteiro-q1)"
esperar_sessao qualquer-B "$(POR_PORTEIRO porteiro-q2)"
# solta os dois porteiros no mesmo comando
V=$($DB -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name in ('$RUN-porteiro-q1', '$RUN-porteiro-q2') and $(registrada_desta) and wait_event='PgSleep'")
[ "$V" = "2" ] || { echo "FALHOU: qualquer-profissional, os porteiros não estavam segurando ($V)"; exit 1; }
SA=0; wait $PA || SA=$?
SB=0; wait $PB || SB=$?
if grep -qiE 'deadlock|try_again|internal_error' "$PROVA_TMP/qualquer-A" "$PROVA_TMP/qualquer-B"; then
  echo "FALHOU: qualquer-profissional, impasse entre as duas ordens (A saída $SA: $(cat "$PROVA_TMP/qualquer-A"); B saída $SB: $(cat "$PROVA_TMP/qualquer-B"))"
  exit 1
fi
[ "$SA" = "0" ] && [ "$SB" = "0" ] \
  && [ "$(cat "$PROVA_TMP/qualquer-A")" = "f|slot_taken" ] && [ "$(cat "$PROVA_TMP/qualquer-B")" = "f|slot_taken" ] \
  || { echo "FALHOU: qualquer-profissional, resposta inesperada (A: $(cat "$PROVA_TMP/qualquer-A"); B: $(cat "$PROVA_TMP/qualquer-B"))"; exit 1; }
echo "  corrida qualquer-profissional: ordens opostas (sementes $SEM_P1 e $SEM_P2) sem impasse; os dois recusaram"

# ── a loja é suspensa enquanto a Sofia espera a trava (F26, etapa 5, 20261124002450) ──
# Um porteiro segura a trava do profissional; a remarcação (R,
# reschedule_appointment_safe) e a marcação (M, book_appointment_admin, o marcar
# da Sofia) passam pela loja ainda em teste e param na fila da trava. Com as
# duas paradas, a loja é suspensa, e só isso muda: o teste grátis segue em dia.
# Solto o porteiro, as duas têm de recusar com 'shop_read_only' — R pela
# conferência com a linha presa, M pelo gatilho de escrita no INSERT, que o
# WHEN OTHERS não pode mais engolir como internal_error — e nada é gravado. É a última corrida:
# a loja fica somente leitura.
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$(CHAVE "$PROF")" | fundo porteiro-suspensa >/dev/null 2>&1 &
esperar_sessao porteiro-suspensa "wait_event='PgSleep'"
H_R=$(NO_DIA 18 11)
H_M=$(NO_DIA 18 14)
printf "%s\nSELECT ok, error FROM public.reschedule_appointment_safe('%s', '%s', %s, %s + interval '30 minutes');\n" \
  "$COMO_SERVICO" "$XPLANO" "$PROF" "$H_R" "$H_R" | fundo suspensa-R > "$PROVA_TMP/suspensa-R" 2>&1 &
PR=$!
esperar_sessao suspensa-R "$(POR_PORTEIRO porteiro-suspensa)"
printf "%s\nSELECT ok, error FROM public.book_appointment_admin('%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50, NULL);\n" \
  "$COMO_SERVICO" "$LOJA" "$PROF" "$SERV" "$CLI1" "$H_M" "$H_M" | fundo suspensa-M > "$PROVA_TMP/suspensa-M" 2>&1 &
PM=$!
esperar_sessao suspensa-M "$(POR_PORTEIRO porteiro-suspensa)"
# antes, a loja aceita escrita: a recusa que vier é da suspensão
[ "$($DB -c "select private.brizu_loja_aceita_escrita('$LOJA')::text")" = "true" ] \
  || { echo "FALHOU: loja-suspensa, a loja já não aceitava escrita antes da suspensão"; exit 1; }
# a suspensão entra com as duas na fila (gatilhos da loja fora só nesta escrita)
$DB >/dev/null <<SQL
SET session_replication_role = replica;
UPDATE public.shops SET suspensa_em = now() WHERE id = '$LOJA';
SET session_replication_role = origin;
SQL
[ "$($DB -c "select private.brizu_recurso_liberado('$LOJA', 'agenda')::text")" = "false" ] \
  || { echo "FALHOU: loja-suspensa, a loja não ficou somente leitura"; exit 1; }
soltar_porteiro porteiro-suspensa
SR=0; wait $PR || SR=$?
SM=0; wait $PM || SM=$?
[ "$SR" = "0" ] && [ "$(cat "$PROVA_TMP/suspensa-R")" = "f|shop_read_only" ] \
  || { echo "FALHOU: loja-suspensa, a remarcação devia recusar com shop_read_only (saída $SR: $(cat "$PROVA_TMP/suspensa-R"))"; exit 1; }
[ "$SM" = "0" ] && [ "$(cat "$PROVA_TMP/suspensa-M")" = "f|shop_read_only" ] \
  || { echo "FALHOU: loja-suspensa, a marcação devia recusar com shop_read_only (saída $SM: $(cat "$PROVA_TMP/suspensa-M"))"; exit 1; }
# duas contas separadas: o atendimento segue às 9h, e nenhuma linha (nem ele
# remarcado, nem uma nova) foi parar nos horários pedidos
N=$($DB -c "select count(*) from public.appointments where id='$XPLANO' and starts_at = $(NO_DIA 18 9)")
[ "$N" = "1" ] || { echo "FALHOU: loja-suspensa, o atendimento saiu das 9h ($N)"; exit 1; }
N=$($DB -c "select count(*) from public.appointments where shop_id='$LOJA' and starts_at in ($H_R, $H_M)")
[ "$N" = "0" ] || { echo "FALHOU: loja-suspensa, a remarcação ou a marcação gravou algo nos horários pedidos ($N)"; exit 1; }
echo "  corrida loja-suspensa: a suspensão entrou na espera da trava; remarcar e marcar recusaram com shop_read_only"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
