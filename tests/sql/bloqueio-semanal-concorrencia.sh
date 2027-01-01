#!/bin/sh
# Bloqueio que repete toda semana sob concorrência (migração 20261124003180):
#   1. o mesmo lançamento duas vezes: o segundo espera a trava da loja e responde JA_EXISTE;
#   2. três lançamentos iguais soltos juntos: uma série só;
#   3. reserva em andamento: lançar espera a trava do profissional, a reserva fica e o lançamento a devolve (na
#      repetição, no avulso e no do próprio profissional, 20261124003416): é a que entra entre a prévia e o "Bloquear", que a tela avisa (20261124003182);
#   4. lançamento em andamento: a reserva espera a mesma trava e é recusada no dia bloqueado;
#   5. a rotina diária não espera reserva: pula a série e a estica na passagem seguinte;
#   6. duas lojas na mesma rotina (20261124003182): com a segunda ainda em processamento, a primeira já está
#      confirmada e reserva na hora; a rotina cai no meio e a rodada seguinte completa sem duplicar;
#   7. duas vagas abertas ao mesmo tempo: a mesma pessoa da lista de espera é avisada de uma só (20261124003417).
# Rodar: sh tests/sql/bloqueio-semanal-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-bloqsem
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000031c1
PROF=00000000-0000-4000-8000-0000000031c2
CLI=00000000-0000-4000-8000-0000000031c3
SERV=00000000-0000-4000-8000-0000000031c4
PROF_B=00000000-0000-4000-8000-0000000031c5
# a rotina anda pela ordem do id
SERIE_A=00000000-0000-4000-8000-0000000031c6
SERIE_B=ffffffff-ffff-4fff-bfff-0000000031c7
SLUG=conc-bloqueio-semanal-teste
EMAIL=conc-bloqueio-semanal@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-bloqsem-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-bloqsem-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug in ('$SLUG', '$SLUG-b') and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug in ('$SLUG', '$SLUG-b') and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos não sai com a loja: sai antes, pela loja
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.shops where slug in ('$SLUG', '$SLUG-b') and owner_id='$DONO';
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
  trinco_limpar bloqueio-semanal-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: bloqueio semanal concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta bloqueio-semanal-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: bloqueio semanal concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('bloqueio-semanal-concorrencia', 0));\n" "$TOKEN" \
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

LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF', :'loja', 'Ana');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', :'loja', 'Cliente', '61900000078');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SERV', :'loja', 'Serviço', 50, 30);
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"
TRAVA_DO_PROFISSIONAL=$(trava_advisory "booking-professional:$PROF")

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
SERVICO="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
# cada caso usa um dia da semana: o de hoje + 14 + $1, dia inteiro, só da Ana
dia() { printf "((now() at time zone 'America/Sao_Paulo')::date + %s)" "$((14 + $1))"; }
lancar() { # com "marcados" em $2, a resposta traz quantos ficaram embaixo
  printf "SELECT coalesce(r ->> 'code', 'ok')${2:+ || (r #>> '{marcados,total\}')} FROM public.brizu_criar_bloqueio_semanal('%s', extract(dow from %s)::integer, 'Folga %s', %s, '%s') AS r" \
    "$LOJA" "$(dia "$1")" "$1" "$(dia "$1")" "$PROF"
}
lancar_avulso() { # o dia inteiro do caso $1, só da Ana
  printf "SELECT coalesce(r ->> 'code', 'ok') || (r #>> '{marcados,total}') FROM public.brizu_criar_bloqueio('%s', %s, %s + interval '1 day', 'Avulso %s', '%s') AS r" \
    "$LOJA" "(($(dia "$1") + time '00:00') at time zone 'America/Sao_Paulo')" "(($(dia "$1") + time '00:00') at time zone 'America/Sao_Paulo')" "$1" "$PROF"
}
lancar_o_meu() { # o dia inteiro do caso $1, pela conta do próprio profissional
  printf "SELECT coalesce(r ->> 'code', 'ok' || (r #>> '{marcados,total}')) FROM public.brizu_bloquear_minha_agenda('%s', %s, %s + interval '1 day', 'Meu %s') AS r" \
    "$PROF" "(($(dia "$1") + time '00:00') at time zone 'America/Sao_Paulo')" "(($(dia "$1") + time '00:00') at time zone 'America/Sao_Paulo')" "$1"
}
reservar() { # $1 = caso; ao meio-dia da loja
  printf "SELECT ok FROM public.book_appointment_admin_authorized('%s', '%s', '%s', '%s', '%s', %s, %s + interval '30 minutes', 50, NULL, true, true)" \
    "$DONO" "$LOJA" "$PROF" "$SERV" "$CLI" "$(meio_dia "$1")" "$(meio_dia "$1")"
}
meio_dia() { printf "((%s + time '12:00') at time zone 'America/Sao_Paulo')" "$(dia "$1")"; }
exigir() { # $1 = consulta, $2 = esperado, $3 = o que é
  V=$($DB -c "$1")
  [ "$V" = "$2" ] || { echo "FALHOU ($3): esperava $2, veio $V"; exit 1; }
}
series() { printf "select count(*) from public.brizu_bloqueios_semanais where shop_id = '%s' and titulo = 'Folga %s'" "$LOJA" "$1"; }
datas() { printf "select count(*) = count(distinct b.starts_at) and count(*) >= 50 from public.barber_schedule_blocks b where b.shop_id = '%s' and b.title = 'Folga %s'" "$LOJA" "$1"; }
marcados() { printf "select count(*) from public.appointments where shop_id = '%s' and starts_at = %s" "$LOJA" "$(meio_dia "$1")"; }

# 1) dois toques: o segundo espera o primeiro e encontra a série pronta
segurar "$DONA" "$(lancar 1)" instrucao
NO_MEIO_TRAVA=$(trava_advisory "brizu_bloqueio_semanal:$LOJA")
no_meio "$DONA" "$(lancar 1);" "dois lançamentos iguais"
[ "$R" = "JA_EXISTE" ] || { echo "FALHOU: o segundo lançamento igual devolveu '$R'"; exit 1; }
exigir "$(series 1)" 1 "dois lançamentos iguais"

# 2) três soltos juntos: um "ok", dois "JA_EXISTE", uma série e nenhuma data repetida
P3=""
for K in 1 2 3; do
  printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n%s\n%s;\n" "$TOKEN" "$DONA" "$(lancar 2)" \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-tres$K" $CT psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1 > "$TMP/tres$K" 2>&1 &
  P3="$P3 $!"
done
for P in $P3; do wait "$P" || { cat "$TMP"/tres?; echo "FALHOU: um dos três lançamentos deu erro"; exit 1; }; done
R3=$(cat "$TMP"/tres? | sort | tr '\n' ' ')
[ "$R3" = "JA_EXISTE JA_EXISTE ok " ] || { echo "FALHOU: três lançamentos juntos devolveram '$R3'"; exit 1; }
exigir "$(series 2)" 1 "três lançamentos juntos"
exigir "$(datas 2)" t "datas dos três lançamentos"

# 3) reserva em andamento: lançar espera a trava dela, e o atendimento continua marcado
segurar "$SERVICO" "$(reservar 3)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(lancar 3 marcados);" "lançar durante a reserva"
[ "$R" = "ok1" ] || { echo "FALHOU: lançar durante a reserva devolveu '$R'"; exit 1; }
exigir "$(marcados 3)" 1 "a reserva que estava em andamento"
exigir "$(datas 3)" t "datas lançadas durante a reserva"
segurar "$SERVICO" "$(reservar 6)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(lancar_avulso 6);" "bloqueio avulso durante a reserva"
[ "$R" = "ok1" ] || { echo "FALHOU: o avulso durante a reserva devolveu '$R'"; exit 1; }
exigir "$(marcados 6)" 1 "a reserva que o avulso esperou"

# 3b) o mesmo com o profissional fechando a própria agenda (20261124003416): espera a reserva e, sendo folga, é recusado por
#     haver atendimento marcado (20261124003464); dois toques deixam um bloqueio só
$DB -c "update public.professionals set user_id = '$DONO' where id = '$PROF'" >/dev/null
# o dia inteiro pela conta do profissional é folga, que nasce desligada (20261124003464)
$DB -c "update public.shops set profissional_folga = true where id = '$LOJA'" >/dev/null
segurar "$SERVICO" "$(reservar 7)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(lancar_o_meu 7);" "o profissional bloqueia durante a reserva"
[ "$R" = "OCUPADO" ] || { echo "FALHOU: o do profissional durante a reserva devolveu '$R'"; exit 1; }
exigir "$(marcados 7)" 1 "a reserva que o do profissional esperou"
exigir "select count(*) from public.barber_schedule_blocks where shop_id = '$LOJA' and title = 'Meu 7'" 0 "folga por cima de atendimento"
segurar "$DONA" "$(lancar_o_meu 8)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$DONA" "$(lancar_o_meu 8);" "dois toques do profissional"
[ "$R" = "JA_EXISTE" ] || { echo "FALHOU: o segundo toque do profissional devolveu '$R'"; exit 1; }
exigir "select count(*) from public.barber_schedule_blocks where shop_id = '$LOJA' and title = 'Meu 8'" 1 "dois toques do profissional"

# 4) lançamento em andamento: a reserva espera e não entra no dia bloqueado
segurar "$DONA" "$(lancar 4)" instrucao
NO_MEIO_TRAVA=$TRAVA_DO_PROFISSIONAL
no_meio "$SERVICO" "$(reservar 4);" "reservar durante o lançamento"
[ "$R" = "f" ] || { echo "FALHOU: reservar durante o lançamento devolveu '$R'"; exit 1; }
exigir "$(marcados 4)" 0 "reserva no dia bloqueado"

# 5) a rotina só tenta a trava: ocupada, termina na hora sem criar; livre, cria o que faltava
$DB -c "delete from public.barber_schedule_blocks where shop_id = '$LOJA' and title = 'Folga 4'
          and starts_at > now() + interval '11 months';
        update public.brizu_bloqueios_semanais set materializado_ate = (now() + interval '11 months')::date
         where shop_id = '$LOJA' and titulo = 'Folga 4'" >/dev/null
FALTAM="select count(*) = 0 from public.barber_schedule_blocks where shop_id = '$LOJA' and title = 'Folga 4' and starts_at > now() + interval '11 months'"
segurar "" "SELECT private.trava_profissional('$PROF')" instrucao
no_meio "" "CALL public.brizu_estender_bloqueios_semanais();" "rotina durante a reserva" na-hora
exigir "$FALTAM" t "a rotina com a trava ocupada"
$DB -c "call public.brizu_estender_bloqueios_semanais()" >/dev/null
exigir "$FALTAM" f "a rotina com a trava livre"

# 6) duas lojas: a repetição de id menor é da primeira, a de id maior é da segunda, que fica presa numa trava de linha
LOJA_B=$($DB <<SQL | tail -1
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc B','$SLUG-b',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF_B', :'loja', 'Bia');
INSERT INTO public.brizu_bloqueios_semanais (id, shop_id, professional_id, dia_da_semana, titulo, vale_de, materializado_ate)
SELECT v.id::uuid, v.loja::uuid, v.prof::uuid, extract(dow from $(dia 5))::integer, 'Folga 6', $(dia 0), (now() + interval '11 months')::date
  FROM (VALUES ('$SERIE_A', '$LOJA', '$PROF'), ('$SERIE_B', :'loja', '$PROF_B')) AS v(id, loja, prof);
SELECT :'loja';
SQL
)
case "$LOJA_B" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da segunda loja parou"; exit 1 ;; esac
da_serie() { printf "select count(*) from public.barber_schedule_blocks where serie_id = '%s'" "$1"; }
segurar "" "SELECT 1 FROM public.brizu_bloqueios_semanais WHERE id = '$SERIE_B' FOR UPDATE" instrucao
# enquanto a rotina espera na segunda loja: a primeira já tem as datas e reserva sem esperar; depois, a rotina cai
DURANTE="$SERVICO
DO \$x\$ BEGIN
  IF ($(da_serie "$SERIE_A")) < 4 THEN RAISE EXCEPTION 'a primeira loja ainda não foi confirmada'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('booking-professional:$PROF', 0)) THEN
    RAISE EXCEPTION 'a rotina ainda segura as reservas da primeira loja'; END IF;
END \$x\$;
SET statement_timeout = '5s';
$(reservar 7);
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '$RUN-b';"
NO_MEIO_EXIGE_SUCESSO=0
no_meio "" "CALL public.brizu_estender_bloqueios_semanais();" "rotina com duas lojas"
NO_MEIO_EXIGE_SUCESSO=1
[ "$RCB" != "0" ] || { echo "FALHOU: a rotina não caiu no meio, e a prova da retomada não vale"; exit 1; }
exigir "$(marcados 7)" 1 "a reserva da primeira loja durante a rotina"
exigir "$(da_serie "$SERIE_B")" 0 "a segunda loja depois da queda"
DA_A=$($DB -c "$(da_serie "$SERIE_A")")
$DB -c "call public.brizu_estender_bloqueios_semanais()" >/dev/null
exigir "$(da_serie "$SERIE_A")" "$DA_A" "a primeira loja na rodada seguinte"
exigir "$(da_serie "$SERIE_B")" "$DA_A" "a segunda loja na rodada seguinte"

# 7) duas vagas da mesma agenda, uma pessoa na lista: a segunda escolha espera a primeira e não a avisa de novo
$DB <<SQL >/dev/null
SET session_replication_role = replica;
-- os dias das vagas repetem o dia da semana das séries dos casos de cima: sem tirar o bloqueio, não há vaga a oferecer
DELETE FROM public.barber_schedule_blocks WHERE shop_id = '$LOJA' AND starts_at < $(meio_dia 11) AND ends_at > $(meio_dia 8);
INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
SELECT '$LOJA', '$PROF', '$SERV', v.hora, v.hora + interval '30 minutes', 'canceled', 50
  FROM (VALUES ($(meio_dia 9)), ($(meio_dia 10))) AS v(hora);
INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end)
VALUES ('$LOJA', '$CLI', $(meio_dia 8), $(meio_dia 11));
SQL
ofertas() { # quantas pessoas a vaga do caso $1 avisa
  printf "SELECT count(*) FROM public.brizu_ofertas_da_vaga('%s', (select id from public.appointments where shop_id = '%s' and status = 'canceled' and starts_at = %s))" "$LOJA" "$LOJA" "$(meio_dia "$1")"
}
segurar "" "$(ofertas 9)" instrucao
NO_MEIO_TRAVA=$(trava_advisory "brizu_ofertas_da_vaga:$LOJA")
no_meio "" "$(ofertas 10);" "duas vagas ao mesmo tempo"
[ "$R" = "0" ] || { echo "FALHOU: a segunda vaga avisou '$R' pessoa(s) já avisada(s)"; exit 1; }
exigir "select count(*) from public.barber_waiting_list where shop_id = '$LOJA' and offered_at is not null" 1 "a primeira vaga avisou"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
