#!/bin/sh
# Prova de CONCORRÊNCIA (banco descartável) da migração 20261124003165 (agendar
# para outra pessoa): a anonimização da ficha e o cadastro de quem ela agenda
# correm juntos, em duas conexões de verdade, e nada do apelido sobra.
#   Lista:   INSERT em atendidos_da_ficha (private.brizu_atendido_confere).
#   Horário: INSERT em appointments com client_id pronto e atendido_nome (o
#            caminho da conta e o da equipe, fatia 2), e UPDATE do nome que
#            estava vazio (private.brizu_atendido_da_mesma_ficha).
# Cada caso roda nas duas ordens, numa ficha própria:
#   anonimização primeiro: a gravação ESPERA a anonimização e é recusada com
#     ficha_anonimizada;
#   gravação primeiro: a anonimização ESPERA a gravação e depois apaga o que
#     ela gravou (cada comando do gatilho lê de novo, em READ COMMITTED).
# A primeira transação fica aberta presa a uma trava consultiva que a prova
# segura (portão); a segunda só vale se esperar por trava de LINHA, e não pelo
# portão. Sem o FOR SHARE das duas funções a segunda não espera e a prova reprova.
# Rodar: sh tests/sql/atendido-anonimizacao-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/atendido-anonimizacao-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
APP=conc-atendido-3165
PORTAO=736531650
# marcadores fixos desta prova (nenhum dado real usa estes ids nem estes telefones)
FICHAS="'c3165000-0000-4000-8000-000000000001','c3165000-0000-4000-8000-000000000002',
'c3165000-0000-4000-8000-000000000003','c3165000-0000-4000-8000-000000000004',
'c3165000-0000-4000-8000-000000000005','c3165000-0000-4000-8000-000000000006',
'c3165000-0000-4000-8000-000000000007'"

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

soltar() {
  $DB -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name like '$APP-%'" >/dev/null
}
limpar() {
  soltar || true
  $DB <<SQL >/dev/null
delete from public.appointments where client_id in ($FICHAS);
delete from public.atendidos_da_ficha where client_id in ($FICHAS);
delete from public.clients where id in ($FICHAS);
SQL
  echo "limpo: atendido e anonimização (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar >/dev/null

# loja pronta e dois horários livres (a sonda reserva e apaga, como em atendido-da-ficha.sql)
DADOS=$($DB <<'SQL' | tail -1
create function pg_temp.sonda() returns text language plpgsql as $f$
declare v_loja uuid; v_prof uuid; v_serv uuid; v_dur int; v_ini timestamptz; v_r record; v_livres text[] := '{}';
begin
  select s.id, ps.professional_id, sv.id, sv.duration_minutes into v_loja, v_prof, v_serv, v_dur
    from public.shops s
    join public.services sv on sv.shop_id = s.id and sv.active
    join public.professional_services ps on ps.service_id = sv.id
   where public.dz23_shop_ready_for_booking(s.id)
   order by s.created_at limit 1;
  if v_loja is null then return 'sem loja pronta'; end if;
  for v_ini in select g from generate_series(date_trunc('day', now() + interval '60 days') + interval '9 hours',
                                             date_trunc('day', now() + interval '63 days') + interval '17 hours',
                                             interval '15 minutes') g loop
    select * into v_r from public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_ini + make_interval(mins => v_dur), 'Sonda', '11924459099', null, null,
      'conc-atendido-sonda-' || md5(random()::text), null);
    -- o horário fica reservado até o segundo ser achado: os dois não se sobrepõem
    if v_r.ok then
      v_livres := v_livres || (v_ini::text || '|' || (v_ini + make_interval(mins => v_dur))::text);
      exit when cardinality(v_livres) = 2;
    end if;
  end loop;
  delete from public.appointments
   where client_id in (select id from public.clients where shop_id = v_loja and phone = '11924459099');
  delete from public.clients where shop_id = v_loja and phone = '11924459099';
  if cardinality(v_livres) < 2 then return 'sem dois horários livres'; end if;
  return v_loja || '|' || v_prof || '|' || v_serv || '|' || v_livres[1] || '|' || v_livres[2];
end $f$;
select pg_temp.sonda();
SQL
)
case "$DADOS" in *"|"*"|"*"|"*"|"*"|"*"|"*) ;; *) echo "FALHOU: preparo: $DADOS"; exit 1 ;; esac
LOJA=$(echo "$DADOS" | cut -d'|' -f1)
PROF=$(echo "$DADOS" | cut -d'|' -f2)
SERV=$(echo "$DADOS" | cut -d'|' -f3)
INI=$(echo "$DADOS" | cut -d'|' -f4)
FIM=$(echo "$DADOS" | cut -d'|' -f5)
INI2=$(echo "$DADOS" | cut -d'|' -f6)
FIM2=$(echo "$DADOS" | cut -d'|' -f7)

# fichas criadas sem gatilhos (como em atendido-da-ficha.sql); os horários sem
# nome dos casos de UPDATE ficam fora da agenda de verdade (status cancelado)
$DB <<SQL >/dev/null
set session_replication_role = replica;
insert into public.clients (id, shop_id, name, phone) values
  ('c3165000-0000-4000-8000-000000000001', '$LOJA', 'Conc Lista A', '11924459001'),
  ('c3165000-0000-4000-8000-000000000002', '$LOJA', 'Conc Lista B', '11924459002'),
  ('c3165000-0000-4000-8000-000000000003', '$LOJA', 'Conc Horario A', '11924459003'),
  ('c3165000-0000-4000-8000-000000000004', '$LOJA', 'Conc Horario B', '11924459004'),
  ('c3165000-0000-4000-8000-000000000005', '$LOJA', 'Conc Nome A', '11924459005'),
  ('c3165000-0000-4000-8000-000000000006', '$LOJA', 'Conc Nome B', '11924459006');
-- ficha arquivada: o horário novo a reativa (gatilho dz23_reactivate_client_on_appointment)
insert into public.clients (id, shop_id, name, phone, archived_at) values
  ('c3165000-0000-4000-8000-000000000007', '$LOJA', 'Conc Arquivada', '11924459007', now());
insert into public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price) values
  ('c3165000-0000-4000-8000-0000000000a5', '$LOJA', '$PROF', '$SERV', 'c3165000-0000-4000-8000-000000000005',
   '$INI'::timestamptz - interval '3 days', '$FIM'::timestamptz - interval '3 days', 'canceled', 40),
  ('c3165000-0000-4000-8000-0000000000a6', '$LOJA', '$PROF', '$SERV', 'c3165000-0000-4000-8000-000000000006',
   '$INI'::timestamptz - interval '4 days', '$FIM'::timestamptz - interval '4 days', 'canceled', 40);
SQL

anonimizar() {
  echo "update public.clients set anonimizada_em = now(), name = 'Cliente removido' where id = '$1';"
}
gravar_lista() {
  echo "insert into public.atendidos_da_ficha (shop_id, client_id, apelido) values ('$LOJA', '$1', 'Pedro');"
}
gravar_horario() {
  echo "insert into public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, atendido_nome)
        values ('$LOJA', '$PROF', '$SERV', '$1', '${2:-$INI}', '${3:-$FIM}', 'confirmed', 40, 'Pedro');"
}
gravar_nome() {
  echo "update public.appointments set atendido_nome = 'Pedro' where id = '$2';"
}

# conta quantas sessões com o nome dado esperam pela trava dada: 'advisory' (o
# portão) ou de linha ('tuple' ou 'transactionid'); a segunda só conta se quem a
# bloqueia é a primeira transação (e não outra sessão do banco)
esperando() {
  $DB -c "select count(*) from pg_stat_activity a where a.application_name = '$APP-$1'
          and a.wait_event_type = 'Lock' and a.wait_event in ($2)
          and ('$1' <> 'dois' or pg_blocking_pids(a.pid) && array(
                select pid from pg_stat_activity where application_name = '$APP-um'))"
}
viva() {
  [ "$($DB -c "select count(*) from pg_stat_activity where application_name = '$APP-$1'")" = "1" ]
}
# espera até 120 s (cada docker exec leva vários segundos num PC carregado)
aguardar() {
  fim=$(( $(date +%s) + 120 ))
  while [ "$(date +%s)" -lt "$fim" ]; do
    [ "$(esperando "$1" "$2")" = "1" ] && return 0
    [ -n "${3:-}" ] && ! viva "$1" && return 1
    sleep 1
  done
  return 1
}

# caso <rótulo> <ficha> <primeira transação> <segunda> <o que a segunda deve dizer> [<resto da primeira, depois do portão>]
caso() {
  ROT=$1; FICHA=$2; PRIMEIRA=$3; SEGUNDA=$4; ESPERA=$5; DEPOIS=${6:-}
  OUT2=$(mktemp)
  docker exec -i -e PGAPPNAME=$APP-portao "$CT" psql -X -U postgres -d postgres -At >/dev/null 2>&1 <<SQL &
select pg_advisory_lock($PORTAO);
select pg_sleep(600);
SQL
  PP=$!
  fim=$(( $(date +%s) + 120 ))
  until [ "$($DB -c "select count(*) from pg_locks l join pg_stat_activity a using (pid)
                     where a.application_name = '$APP-portao' and l.locktype = 'advisory' and l.granted")" = "1" ]; do
    [ "$(date +%s)" -lt "$fim" ] || { echo "FALHOU: $ROT: o portão não pegou a trava"; exit 1; }
    sleep 1
  done
  docker exec -i -e PGAPPNAME=$APP-um "$CT" psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
begin;
$PRIMEIRA
select pg_advisory_lock_shared($PORTAO);
$DEPOIS
commit;
SQL
  P1=$!
  aguardar um "'advisory'" || { echo "FALHOU: $ROT: a primeira transação não chegou ao portão"; exit 1; }
  docker exec -i -e PGAPPNAME=$APP-dois "$CT" psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 >"$OUT2" 2>&1 <<SQL &
\\set VERBOSITY verbose
set statement_timeout = '300s';
$SEGUNDA
SQL
  P2=$!
  if ! aguardar dois "'tuple', 'transactionid'" sim; then
    soltar; wait $PP || true; wait $P1 || true; wait $P2 || true
    echo "FALHOU: $ROT: a segunda transação não esperou a primeira ($(tr '\n' ' ' <"$OUT2"))"; rm -f "$OUT2"; exit 1
  fi
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name = '$APP-portao'" >/dev/null
  wait $PP || true
  wait $P1 || { echo "FALHOU: $ROT: a primeira transação falhou (impasse?)"; rm -f "$OUT2"; exit 1; }
  RC2=0; wait $P2 || RC2=$?
  case "$ESPERA" in
    ficha_anonimizada)
      grep -q '23514: ficha_anonimizada' "$OUT2" || { echo "FALHOU: $ROT: esperado ficha_anonimizada; veio rc=$RC2 $(tr '\n' ' ' <"$OUT2")"; rm -f "$OUT2"; exit 1; } ;;
    *)
      [ "$RC2" = "0" ] || { echo "FALHOU: $ROT: a anonimização falhou: $(tr '\n' ' ' <"$OUT2")"; rm -f "$OUT2"; exit 1; } ;;
  esac
  rm -f "$OUT2"
  R=$($DB -c "select (select anonimizada_em is not null from public.clients where id = '$FICHA')::text || '|' ||
                     (select count(*) from public.atendidos_da_ficha where client_id = '$FICHA') || '|' ||
                     (select count(*) from public.appointments where client_id = '$FICHA'
                       and (atendido_nome is not null or atendido_id is not null))")
  [ "$R" = "true|0|0" ] || { echo "FALHOU: $ROT: sobrou apelido da ficha anonimizada (anonimizada|atendidos|horários com nome = $R)"; exit 1; }
  echo "ok: $ROT"
}

F1=c3165000-0000-4000-8000-000000000001; F2=c3165000-0000-4000-8000-000000000002
F3=c3165000-0000-4000-8000-000000000003; F4=c3165000-0000-4000-8000-000000000004
F5=c3165000-0000-4000-8000-000000000005; F6=c3165000-0000-4000-8000-000000000006
F7=c3165000-0000-4000-8000-000000000007
A5=c3165000-0000-4000-8000-0000000000a5; A6=c3165000-0000-4000-8000-0000000000a6

caso "lista, anonimização primeiro" $F1 "$(anonimizar $F1)" "$(gravar_lista $F1)" ficha_anonimizada
caso "lista, cadastro primeiro" $F2 "$(gravar_lista $F2)" "$(anonimizar $F2)" apagado
caso "horário novo com nome, anonimização primeiro" $F3 "$(anonimizar $F3)" "$(gravar_horario $F3)" ficha_anonimizada
caso "horário novo com nome, horário primeiro" $F4 "$(gravar_horario $F4)" "$(anonimizar $F4)" apagado
caso "nome em horário sem nome, anonimização primeiro" $F5 "$(anonimizar $F5)" "$(gravar_nome $F5 $A5)" ficha_anonimizada
caso "nome em horário sem nome, nome primeiro" $F6 "$(gravar_nome $F6 $A6)" "$(anonimizar $F6)" apagado
# a janela entre o FOR SHARE do gatilho e o UPDATE da ficha nos gatilhos AFTER do
# mesmo INSERT (reativar a ficha arquivada, recalcular a confiabilidade): a
# primeira transação segura a ficha em FOR SHARE, para no portão com a
# anonimização na fila e só então grava o horário. Quem já segura a linha sobe a
# trava sem entrar na fila de quem espera: não há impasse, e a anonimização apaga
# o nome depois.
caso "ficha arquivada, horário com nome depois da trava compartilhada" $F7 \
  "select 1 from public.clients where id = '$F7' for share;" "$(anonimizar $F7)" apagado \
  "$(gravar_horario $F7 "$INI2" "$FIM2")"
echo "ok: atendido e anonimização em concorrência, nas duas ordens"
