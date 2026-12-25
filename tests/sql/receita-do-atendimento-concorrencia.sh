#!/bin/sh
# Fechar a comanda e concluir o MESMO atendimento ao mesmo tempo (migração 20261124003148): nas duas
# ordens a segunda conexão ESPERA a trava da linha do atendimento, não há impasse, e fica uma receita
# só, a da comanda. Duas aberturas simultâneas devolvem a mesma comanda. E fechar e devolver o sinal ao
# mesmo tempo (20261124003149) se enfileiram: a comanda nunca desconta um valor que está voltando.
# Rodar: sh tests/sql/receita-do-atendimento-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-atendrec
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000031a1
PROF=00000000-0000-4000-8000-0000000031a2
CLI=00000000-0000-4000-8000-0000000031a3
SERV=00000000-0000-4000-8000-0000000031a4
AG1=00000000-0000-4000-8000-0000000031b1
AG2=00000000-0000-4000-8000-0000000031b2
AG3=00000000-0000-4000-8000-0000000031b3
AG4=00000000-0000-4000-8000-0000000031b4
AG5=00000000-0000-4000-8000-0000000031b5
PAG4=00000000-0000-4000-8000-0000000031c4
PAG5=00000000-0000-4000-8000-0000000031c5
SLUG=conc-atend-receita-teste
EMAIL=conc-atend-receita@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-atendrec-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-atendrec-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where aggregate_id in ('$AG1','$AG2','$AG3','$AG4','$AG5'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos não sai com a loja: as linhas dos cinco atendimentos saem pelo id; a devolução
  # segura o pagamento (RESTRICT), então sai antes da loja
  apagar_e_conferir "delete from public.outbox_events where aggregate_id in ('$AG1','$AG2','$AG3','$AG4','$AG5');
    delete from public.customer_payment_refunds where payment_id in ('$PAG4','$PAG5');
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
  trinco_limpar receita-do-atendimento-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: receita do atendimento concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta receita-do-atendimento-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: receita do atendimento concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('receita-do-atendimento-concorrencia', 0));\n" "$TOKEN" \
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

# cinco atendimentos de R$ 50; os dois últimos com R$ 20 pagos online
LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF', :'loja', 'Ana');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', :'loja', 'Cliente', '61900000079');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SERV', :'loja', 'Corte', 50, 30);
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
SELECT ag::uuid, :'loja', '$CLI', '$PROF', '$SERV', d, d + interval '30 minutes', 50, 'confirmed'
  FROM (VALUES ('$AG1', date_trunc('day', now()) + interval '15 hours'), ('$AG2', date_trunc('day', now()) + interval '16 hours'),
               ('$AG3', date_trunc('day', now()) + interval '17 hours'), ('$AG4', date_trunc('day', now()) + interval '18 hours'),
               ('$AG5', date_trunc('day', now()) + interval '19 hours')) AS x(ag, d);
INSERT INTO public.customer_payments
  (id, shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
SELECT p::uuid, :'loja', ag::uuid, '$CLI', 2000, 0, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(p, '-', '')
  FROM (VALUES ('$PAG4', '$AG4'), ('$PAG5', '$AG5')) AS x(p, ag);
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja e os atendimentos"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
abrir() { printf "SELECT comanda_id FROM public.brizu_abrir_comanda_do_atendimento('%s', '%s')" "$LOJA" "$1"; }
fechar() { printf "SELECT ok || ':' || total_cents FROM public.dz23_close_comanda('%s', '%s', 'pix', 500)" "$LOJA" "$1"; }
concluir() { printf "SELECT idempotent_hit FROM public.complete_appointment_with_consumption('%s', '%s')" "$1" "$DONO"; }
livro() {
  $DB -c "select coalesce(string_agg(f.amount_cents || ':' || coalesce(f.payment_method, '-') || ':' || (f.comanda_id is not null), ','), 'nada')
    from public.finance_entries f where f.appointment_id = '$1' or f.comanda_id in (select id from public.comandas where appointment_id = '$1')"
}
espera_livro() {
  L=$(livro "$1")
  [ "$L" = "4500:pix:true" ] || { echo "FALHOU ($2): o livro devia ter uma receita, 4500:pix:true; tem $L"; exit 1; }
}

# 1) fechando a comanda, a conclusão espera e depois não lança
C1=$(printf '%s\n%s;\n' "$DONA" "$(abrir $AG1)" | $DB -q | tail -1)
segurar "$DONA" "$(fechar "$C1")" instrucao
no_meio "" "$(concluir $AG1);" "concluir durante o fechamento"
[ "$R" = "f" ] || { echo "FALHOU: concluir durante o fechamento devolveu '$R'"; exit 1; }
espera_livro $AG1 "concluir durante o fechamento"

# 2) concluindo, o fechamento espera e assume a receita que a conclusão acabou de gravar
C2=$(printf '%s\n%s;\n' "$DONA" "$(abrir $AG2)" | $DB -q | tail -1)
segurar "" "$(concluir $AG2)" instrucao
no_meio "$DONA" "$(fechar "$C2");" "fechar durante a conclusão"
[ "$R" = "true:4500" ] || { echo "FALHOU: fechar durante a conclusão devolveu '$R'"; exit 1; }
espera_livro $AG2 "fechar durante a conclusão"
N=$($DB -c "select count(*) from public.brizu_historico_do_livro where appointment_id = '$AG2' and motivo = 'comanda_assumiu' and valor_antes_cents = 5000")
[ "$N" = "1" ] || { echo "FALHOU: o histórico devia guardar os 5000 da conclusão; linhas: $N"; exit 1; }

# 3) dois cliques em "Abrir comanda": o segundo espera e recebe a mesma comanda
segurar "$DONA" "$(abrir $AG3)" instrucao
no_meio "$DONA" "$(abrir $AG3);" "duas aberturas"
C3=$($DB -c "select string_agg(id::text, ',') from public.comandas where appointment_id = '$AG3'")
[ -n "$C3" ] && [ "$R" = "$C3" ] || { echo "FALHOU: duas aberturas; a segunda devolveu '$R' e o banco tem '$C3'"; exit 1; }

# 4) devolvendo o sinal, o fechamento espera e recusa: o desconto que a tela mostrou não vale mais
fechar_com_sinal() { printf "SELECT ok || ':' || coalesce(reason, '-') || ':' || pago_online_cents FROM public.dz23_close_comanda('%s', '%s', 'pix', 0, NULL, NULL, 2000)" "$LOJA" "$1"; }
devolver() { printf "SELECT status FROM public.brizu_reservar_estorno('%s', NULL, 'prova-%s', '%s', true)" "$1" "$1" "$DONO"; }
C4=$(printf '%s\n%s;\n' "$DONA" "$(abrir $AG4)" | $DB -q | tail -1)
segurar "" "$(devolver $PAG4)" instrucao
no_meio "$DONA" "$(fechar_com_sinal "$C4");" "fechar durante a devolução"
[ "$R" = "false:pago_online_mudou:0" ] || { echo "FALHOU: fechar durante a devolução devolveu '$R'"; exit 1; }
L=$($DB -c "select status from public.comandas where id = '$C4'")$(livro $AG4)
[ "$L" = "opennada" ] || { echo "FALHOU: a comanda recusada devia seguir aberta e sem receita; tem $L"; exit 1; }

# 5) fechando, a devolução espera e só reserva depois: a comanda descontou o que valia
C5=$(printf '%s\n%s;\n' "$DONA" "$(abrir $AG5)" | $DB -q | tail -1)
segurar "$DONA" "$(fechar_com_sinal "$C5")" instrucao
no_meio "" "$(devolver $PAG5);" "devolver durante o fechamento"
[ "$R" = "RESERVED" ] || { echo "FALHOU: devolver durante o fechamento devolveu '$R'"; exit 1; }
N=$($DB -c "select pago_online_cents from public.finance_entries where comanda_id = '$C5'")
[ "$N" = "2000" ] || { echo "FALHOU: a receita devia ter 2000 online; tem '$N'"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
