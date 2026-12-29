#!/bin/sh
# Fechar a comanda e concluir o MESMO atendimento ao mesmo tempo (migração 20261124003148): nas duas
# ordens a segunda conexão ESPERA a trava da linha do atendimento, não há impasse, e fica uma receita
# só, a da comanda. Duas aberturas simultâneas devolvem a mesma comanda. E fechar e devolver o sinal ao
# mesmo tempo (20261124003149) se enfileiram: a comanda nunca desconta um valor que está voltando.
# Cancelar e devolver (20261124003156) ao mesmo tempo que outra pessoa cancela, que alguém usa Estornar ou
# que a Stripe confirma um estorno: uma devolução só, no máximo uma linha no livro, e nenhum impasse.
# Cancelar com a comanda aberta enquanto alguém a fecha ou inclui um item: o serviço cancelado não é cobrado.
# Contestação gravada ao mesmo tempo que outra, que Estornar ou que ficar com o valor (20261124003310).
# Estorno do painel da Stripe junto com o mesmo aviso, cancelar e devolver, fechar a comanda e contestação; e pagamento
# que chega depois da falta junto com desfazer a falta (20261124003311).
# Repasse da contestação perdida confirmado junto com a mesma confirmação, a devolução no balcão, ficar com o valor, o banco
# mudando de ideia, estornar e outra passada da varredura (20261124003396).
# Corrigir a forma de pagamento junto com o fechamento do caixa e com a mesma correção (20261124003465).
# Duas comandas com as últimas unidades dos mesmos produtos, em ordem trocada (20261124003485).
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
# os dos cancelamentos e do painel: o atendimento ...31bN e o pagamento ...31cN, de 6 a 9, de a a f, e 0
ag() { echo "00000000-0000-4000-8000-0000000031b$1"; }
pag() { echo "00000000-0000-4000-8000-0000000031c$1"; }
AGS="'$AG1','$AG2','$AG3','$AG4','$AG5'"
PAGS="'$PAG4','$PAG5'"
for N in 6 7 8 9 a b c d e f 0; do AGS="$AGS,'$(ag $N)'"; PAGS="$PAGS,'$(pag $N)'"; done
# os da contestação perdida: o atendimento ...31dN e o pagamento ...31eN
agp() { echo "00000000-0000-4000-8000-0000000031d$1"; }
pagp() { echo "00000000-0000-4000-8000-0000000031e$1"; }
for N in 1 2 3 4 5; do AGS="$AGS,'$(agp $N)'"; PAGS="$PAGS,'$(pagp $N)'"; done
SLUG=conc-atend-receita-teste
EMAIL=conc-atend-receita@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-atendrec-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-atendrec-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from public.platform_audit_log where target_user_id = '$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where aggregate_id in ($AGS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos não sai com a loja: as linhas dos atendimentos saem pelo id; a devolução
  # segura o pagamento (RESTRICT), então sai antes da loja
  apagar_e_conferir "delete from public.outbox_events where aggregate_id in ($AGS);
    update private.brizu_regra_da_contestacao set ligada=false, versao_dos_termos=null, ligada_em=null, refazer_ligado=false;
    delete from private.brizu_repasses where payment_id in ($PAGS);
    delete from public.customer_payment_refunds where payment_id in ($PAGS);
    update public.customer_payment_disputes set situacao='encerrada', encerrada_em=now() where encerrada_em is null and payment_id in ($PAGS);
    delete from public.customer_payment_disputes where payment_id in ($PAGS);
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from public.platform_audit_log where target_user_id = '$DONO';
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

# atendimentos de R$ 50; do quarto em diante, com R$ 20 pagos online. Os de cancelar são de amanhã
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
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
SELECT ('00000000-0000-4000-8000-0000000031b' || n)::uuid, :'loja', '$CLI', '$PROF', '$SERV', d, d + interval '30 minutes', 50, 'confirmed'
  FROM (SELECT n, date_trunc('day', now()) + interval '1 day 12 hours' + o * interval '1 hour' AS d
          FROM unnest(ARRAY['6','7','8','9','a','b','c','d','e','f','0']) WITH ORDINALITY AS u(n, o)) AS x;
INSERT INTO public.customer_payments
  (id, shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
SELECT ('00000000-0000-4000-8000-0000000031c' || n)::uuid, :'loja', ('00000000-0000-4000-8000-0000000031b' || n)::uuid, '$CLI',
       2000, 0, 0, 'CARD', 'PAID', 'STRIPE', 'pi_provacancela' || n
  FROM unnest(ARRAY['6','7','8','9','a','b','c','d','e','f','0']) AS n;
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
SELECT ('00000000-0000-4000-8000-0000000031d' || n)::uuid, :'loja', '$CLI', '$PROF', '$SERV', d, d + interval '30 minutes', 50, 'confirmed'
  FROM (SELECT n, date_trunc('day', now()) - interval '1 day' + (10 + n) * interval '1 hour' AS d FROM generate_series(1, 5) AS n) AS x;
INSERT INTO public.customer_payments
  (id, shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
SELECT ('00000000-0000-4000-8000-0000000031e' || n)::uuid, :'loja', ('00000000-0000-4000-8000-0000000031d' || n)::uuid, '$CLI',
       2000, 0, 0, 'CARD', 'PAID', 'STRIPE', 'pi_provaperdida' || n FROM generate_series(1, 5) AS n;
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

cancelar_e_devolver() { printf "SELECT coalesce(r->>'code', r->>'ok') FROM public.brizu_cancelar_e_devolver('%s', '%s', %s) AS r" "$(ag $1)" "$(pag $1)" "$2"; }
reservar_parte() { $DB -q -c "SELECT id FROM public.brizu_reservar_estorno('$(pag $1)', $2, 'prova-parte-$1-$2', '$DONO', true)" | tail -1; }
estorno_do_cancelamento() { $DB -c "select id from public.customer_payment_refunds where payment_id = '$(pag $1)' and idempotency_key like '%:cancelamento:%'"; }
confirmar() { printf "SELECT public.brizu_aplicar_estorno('%s', 're_prova_%s', 'succeeded', NULL, NULL, 'pi_provacancela%s')" "$1" "$(printf '%s' "$1" | tr -d -)" "$2"; }
# situação do atendimento | devoluções e soma | devolvido | linhas do livro
retrato() {
  $DB -c "select a.status || '|' || (select count(*) || ':' || coalesce(sum(r.amount_cents), 0) from public.customer_payment_refunds r where r.payment_id = p.id)
      || '|' || p.refunded_cents || '|' || coalesce((select string_agg(f.kind || ':' || f.amount_cents, ',' order by f.kind)
        from public.finance_entries f where f.appointment_id = a.id
          or f.devolve_receita_id in (select i.id from public.finance_entries i where i.appointment_id = a.id)), 'nada')
    from public.appointments a join public.customer_payments p on p.appointment_id = a.id where a.id = '$(ag $1)'"
}
espera_retrato() {
  L=$(retrato "$1")
  [ "$L" = "$2" ] || { echo "FALHOU ($3): devia ser $2; tem $L"; exit 1; }
}
espera_r() { [ "$R" = "$1" ] || { echo "FALHOU ($2): a segunda devolveu '$R'; devia ser '$1'"; exit 1; }; }

# 6) duas pessoas em "Cancelar e devolver": a segunda espera e não devolve de novo; e a confirmação que chega
#    pela resposta e pelo aviso da Stripe ao mesmo tempo conta uma vez
segurar "$DONA" "$(cancelar_e_devolver 6 2000)" instrucao
no_meio "$DONA" "$(cancelar_e_devolver 6 2000);" "dois cancelar e devolver"
espera_r JA_CANCELADO "dois cancelar e devolver"
espera_retrato 6 "canceled|1:2000|0|nada" "dois cancelar e devolver"
E6=$(estorno_do_cancelamento 6)
segurar "" "$(confirmar "$E6" 6)" instrucao
no_meio "" "$(confirmar "$E6" 6);" "a mesma confirmação duas vezes"
espera_r SUCCEEDED "a mesma confirmação duas vezes"
espera_retrato 6 "canceled|1:2000|2000|nada" "a mesma confirmação duas vezes"

# 7) cancelar e devolver, e outra pessoa no botão Estornar: o Estornar espera e recusa (sem saldo)
segurar "$DONA" "$(cancelar_e_devolver 7 2000)" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "" "$(devolver "$(pag 7)");" "estornar durante o cancelar e devolver"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *"INVALID_REFUND_AMOUNT"*) ;; *) echo "FALHOU: estornar durante o cancelar e devolver devia recusar por falta de saldo; veio '$TUDO'"; exit 1 ;; esac
espera_retrato 7 "canceled|1:2000|0|nada" "estornar durante o cancelar e devolver"

# 8) na outra ordem: o valor que a dona leu já está voltando, e nada é cancelado
segurar "" "$(devolver "$(pag 8)")" instrucao
no_meio "$DONA" "$(cancelar_e_devolver 8 2000);" "cancelar e devolver durante o estorno"
espera_r VALOR_MUDOU "cancelar e devolver durante o estorno"
espera_retrato 8 "confirmed|1:2000|0|nada" "cancelar e devolver durante o estorno"

# 9) cancelar e devolver o resto enquanto a Stripe confirma um estorno parcial, nas duas ordens
E9=$(reservar_parte 9 500)
segurar "$DONA" "$(cancelar_e_devolver 9 1500)" instrucao
no_meio "" "$(confirmar "$E9" 9);" "confirmação durante o cancelar e devolver"
espera_r SUCCEEDED "confirmação durante o cancelar e devolver"
espera_retrato 9 "canceled|2:2000|500|nada" "confirmação durante o cancelar e devolver"
E8=$($DB -c "select id from public.customer_payment_refunds where payment_id = '$(pag 8)'")
$DB -q -c "SELECT public.brizu_aplicar_estorno('$E8', NULL, 'nao_criado', NULL, NULL, NULL)" >/dev/null
E8=$(reservar_parte 8 500)
segurar "" "$(confirmar "$E8" 8)" instrucao
no_meio "$DONA" "$(cancelar_e_devolver 8 1500);" "cancelar e devolver durante a confirmação"
espera_r true "cancelar e devolver durante a confirmação"
espera_retrato 8 "canceled|3:4000|500|nada" "cancelar e devolver durante a confirmação"

# 10) cancelar MANTENDO o valor enquanto o estorno parcial confirma: o livro fica com o que ficou. Depois, o
#     resto devolvido e confirmado duas vezes ao mesmo tempo é uma linha só
EA=$(reservar_parte a 500)
segurar "$DONA" "SELECT ok FROM public.cancel_appointment('$(ag a)', 'cancelado pela equipe')" instrucao
no_meio "" "$(confirmar "$EA" a);" "confirmação durante o cancelar mantendo"
espera_r SUCCEEDED "confirmação durante o cancelar mantendo"
espera_retrato a "canceled|1:500|500|income:1500" "confirmação durante o cancelar mantendo"
EA=$(reservar_parte a 1500)
segurar "" "$(confirmar "$EA" a)" instrucao
no_meio "" "$(confirmar "$EA" a);" "devolver o retido, confirmado duas vezes"
espera_retrato a "canceled|2:2000|2000|expense:1500,income:1500" "devolver o retido, confirmado duas vezes"

# 11) a comanda fechou com a devolução em andamento, ela falhou, e duas pessoas decidem ficar com o valor: uma
#     receita só. E ficar com o valor enquanto a Stripe confirma que ele saiu: a confirmação compensa
printf '%s\n%s;\n' "$DONA" "SELECT ok FROM public.dz23_close_comanda('$LOJA', '$C4', 'pix', 0, NULL, NULL, 0)" | $DB -q >/dev/null
E4=$($DB -c "select id from public.customer_payment_refunds where payment_id = '$PAG4'")
$DB -q -c "SELECT public.brizu_aplicar_estorno('$E4', NULL, 'nao_criado', NULL, NULL, NULL)" >/dev/null
ficar() { printf "SELECT public.brizu_ficar_com_o_valor('%s')" "$E4"; }
mantido() {
  M=$($DB -c "select (select coalesce(string_agg(f.amount_cents::text, ','), 'nada') from public.finance_entries f where f.external_ref = 'ficou:$E4')
    || '|' || (select coalesce(string_agg(d.amount_cents::text, ','), 'nada') from public.finance_entries d
      join public.finance_entries i on i.id = d.devolve_receita_id where i.appointment_id = '$AG4')")
  [ "$M" = "$1" ] || { echo "FALHOU ($2): devia ser $1; tem $M"; exit 1; }
}
segurar "$DONA" "$(ficar)" instrucao
no_meio "$DONA" "$(ficar);" "duas decisões de ficar com o valor"
espera_r f "duas decisões de ficar com o valor"
mantido "2000|nada" "duas decisões de ficar com o valor"
$DB -q -c "UPDATE public.customer_payment_refunds SET conferida_em = NULL WHERE id = '$E4'; DELETE FROM public.finance_entries WHERE external_ref = 'ficou:$E4'" >/dev/null
segurar "$DONA" "$(ficar)" instrucao
no_meio "" "SELECT public.brizu_aplicar_estorno('$E4', 're_prova_tarde', 'succeeded', NULL, NULL, (SELECT provider_payment_id FROM public.customer_payments WHERE id = '$PAG4'));" "confirmação tardia durante a decisão"
espera_r SUCCEEDED "confirmação tardia durante a decisão"
mantido "2000|2000" "confirmação tardia durante a decisão"

# 12) cancelar com a comanda aberta, e alguém fechando com o sinal que a tela mostrou: espera e recusa. O que sobrou
#     é venda avulsa, fecha sem o sinal, e o retido continua inteiro
CB=$(printf '%s\n%s;\n' "$DONA" "$(abrir "$(ag b)")" | $DB -q | tail -1)
incluir() { printf "INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) VALUES ('%s', '%s', 'product', 'Pomada', 700, 1, 700) RETURNING total_cents" "$1" "$LOJA"; }
printf '%s\n%s;\n' "$DONA" "$(incluir "$CB")" | $DB -q >/dev/null
cancelar() { printf "SELECT ok FROM public.cancel_appointment('%s', 'cancelado pela equipe')" "$1"; }
segurar "$DONA" "$(cancelar "$(ag b)")" instrucao
no_meio "$DONA" "$(fechar_com_sinal "$CB");" "fechar durante o cancelamento"
espera_r "false:pago_online_mudou:0" "fechar durante o cancelamento"
R=$(printf '%s\n%s;\n' "$DONA" "$(fechar "$CB")" | $DB -q | tail -1)
[ "$R" = "true:200" ] || { echo "FALHOU: a comanda do cancelado devia cobrar só o produto (700 menos 500); veio '$R'"; exit 1; }
espera_retrato b "canceled|0:0|0|income:2000" "o retido depois de fechar a comanda"
L=$($DB -c "select (c.appointment_id is null) || ':' || f.amount_cents || ':' || f.pago_online_cents || ':' || (f.appointment_id is null)
  from public.comandas c join public.finance_entries f on f.comanda_id = c.id where c.id = '$CB'")
[ "$L" = "true:200:0:true" ] || { echo "FALHOU: a venda avulsa devia ser outra receita; tem '$L'"; exit 1; }

# 13) cancelar, e alguém incluindo um item: espera, e a comanda que saiu com o atendimento não recebe mais nada
segurar "$DONA" "$(cancelar $AG3)" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$DONA" "$(incluir "$C3");" "incluir durante o cancelamento"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *"comanda is not open"*) ;; *) echo "FALHOU: incluir numa comanda cancelada devia ser recusado; veio '$TUDO'"; exit 1 ;; esac
L=$($DB -c "select c.status || ':' || (select count(*) from public.comanda_items i where i.comanda_id = c.id) from public.comandas c where c.id = '$C3'")
[ "$L" = "canceled:0" ] || { echo "FALHOU: a comanda devia sair vazia com o atendimento; tem '$L'"; exit 1; }

# 14) contestação (20261124003310): dois avisos da Stripe ao mesmo tempo, o mais novo gravando primeiro: o velho espera e
#     não apaga o resultado. E Estornar ou ficar com o valor enquanto ela é gravada: esperam e são recusados
contestar() { printf "SELECT situacao FROM public.brizu_registrar_contestacao('%s', (SELECT provider_payment_id FROM public.customer_payments WHERE id = '%s'), NULL, 2000, '%s', NULL, now(), timestamptz '2026-12-26 12:00:00+00' + interval '%s seconds')" "$1" "$2" "$3" "$4"; }
situacao() {
  R=$($DB -c "select p.status || ':' || (select count(*) || ':' || max(d.situacao) from public.customer_payment_disputes d where d.payment_id = p.id) from public.customer_payments p where p.id = '$1'")
  [ "$R" = "$2" ] || { echo "FALHOU ($3): devia ser $2; tem $R"; exit 1; }
}
segurar "" "$(contestar dp_prova_b "$(pag b)" won 10)" instrucao
no_meio "" "$(contestar dp_prova_b "$(pag b)" needs_response 5);" "aviso velho da contestação"
espera_r ganha "aviso velho da contestação"
situacao "$(pag b)" "PAID:1:ganha" "aviso velho da contestação"
segurar "" "$(contestar dp_prova_b2 "$(pag b)" needs_response 20)" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "" "SELECT id FROM public.brizu_reservar_estorno('$(pag b)', 2000, 'prova-contestado', '$DONO', true);" "estornar durante a contestação"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *PAYMENT_NOT_REFUNDABLE*) ;; *) echo "FALHOU: estornar o contestado devia ser recusado; veio '$TUDO'"; exit 1 ;; esac
situacao "$(pag b)" "CHARGEBACK:2:ganha" "estornar durante a contestação"
$DB -q -c "$(contestar dp_prova_b2 "$(pag b)" won 30)" >/dev/null
E4=$($DB -c "select id from public.brizu_reservar_estorno('$(pag b)', 2000, 'prova-contestado-2', '$DONO', true)")
$DB -q -c "SELECT public.brizu_aplicar_estorno('$E4', NULL, 'nao_criado', NULL, NULL, NULL)" >/dev/null
segurar "" "$(contestar dp_prova_b2 "$(pag b)" needs_response 40)" instrucao
no_meio "$DONA" "$(ficar);" "ficar com o valor durante a contestação"
espera_r f "ficar com o valor durante a contestação"
espera_retrato b "canceled|1:2000|0|income:2000" "o livro depois das contestações"

# 15) estorno do painel (20261124003311): o mesmo aviso duas vezes ao mesmo tempo é um estorno e uma linha no livro
painel() { printf "SELECT situacao FROM public.brizu_registrar_estorno_do_painel('re_painel_%s', 'pi_provacancela%s', %s, 'succeeded', %s, NULL)" "$1" "$2" "$3" "$4"; }
$DB -q -c "UPDATE public.appointments SET status = 'canceled' WHERE id = '$(ag c)'" >/dev/null
segurar "" "$(painel c c 2000 2000)" instrucao
no_meio "" "$(painel c c 2000 2000);" "o mesmo estorno do painel duas vezes"
espera_r SUCCEEDED "o mesmo estorno do painel duas vezes"
espera_retrato c "canceled|1:2000|2000|expense:2000,income:2000" "o mesmo estorno do painel duas vezes"

# 16) painel e "Cancelar e devolver": o valor que a dona leu mudou, e nada é cancelado
segurar "" "$(painel d d 500 0)" instrucao
no_meio "$DONA" "$(cancelar_e_devolver d 2000);" "cancelar e devolver durante o estorno do painel"
espera_r VALOR_MUDOU "cancelar e devolver durante o estorno do painel"
espera_retrato d "confirmed|1:500|500|nada" "cancelar e devolver durante o estorno do painel"

# 17) painel e fechamento da comanda, nas duas ordens: o desconto que a tela mostrou não vale mais, ou o livro já sai com
#     a devolução
CE=$(printf '%s\n%s;\n' "$DONA" "$(abrir "$(ag e)")" | $DB -q | tail -1)
segurar "" "$(painel e e 2000 2000)" instrucao
no_meio "$DONA" "$(fechar_com_sinal "$CE");" "fechar durante o estorno do painel"
espera_r "false:pago_online_mudou:0" "fechar durante o estorno do painel"
CF=$(printf '%s\n%s;\n' "$DONA" "$(abrir "$(ag f)")" | $DB -q | tail -1)
segurar "$DONA" "$(fechar_com_sinal "$CF")" instrucao
no_meio "" "$(painel f f 2000 2000);" "estorno do painel durante o fechamento"
espera_r SUCCEEDED "estorno do painel durante o fechamento"
L=$(retrato f)
[ "${L#*|}" = "1:2000|2000|expense:2000,income:5000" ] || { echo "FALHOU: o livro devia ter a comanda e a devolução; tem $L"; exit 1; }

# 18) painel e contestação do mesmo pagamento: termina contestado, com os dois estornos contados
segurar "" "$(contestar dp_prova_d "$(pag d)" needs_response 10)" instrucao
no_meio "" "$(painel d2 d 500 0);" "estorno do painel durante a contestação"
espera_r SUCCEEDED "estorno do painel durante a contestação"
situacao "$(pag d)" "CHARGEBACK:1:aberta" "estorno do painel durante a contestação"
espera_retrato d "confirmed|2:1000|1000|nada" "estorno do painel durante a contestação"

# 19) o pagamento confirmou depois da falta, e alguém desfaz a falta enquanto a varredura o retém, nas duas ordens
pagou_depois_da_falta() {
  $DB -q -c "UPDATE public.customer_payments SET status = 'PROCESSING' WHERE id = '$(pag 0)'; UPDATE public.appointments SET status = 'no_show' WHERE id = '$(ag 0)'; UPDATE public.customer_payments SET status = 'PAID' WHERE id = '$(pag 0)'" >/dev/null
  espera_retrato 0 "no_show|0:0|0|nada" "pagou depois da falta"
}
desfazer() { printf "SELECT coalesce(r->>'code', 'desfeita') FROM public.brizu_desfazer_falta('%s', 'marcada por engano') AS r" "$(ag 0)"; }
reter() { printf "SELECT public.brizu_reter_pagamento_tardio('%s')" "$(ag 0)"; }
pagou_depois_da_falta
segurar "" "$(reter)" instrucao
no_meio "$DONA" "$(desfazer);" "desfazer a falta durante a retenção"
espera_r desfeita "desfazer a falta durante a retenção"
espera_retrato 0 "confirmed|0:0|0|nada" "desfazer a falta durante a retenção"
pagou_depois_da_falta
segurar "$DONA" "$(desfazer)" instrucao
no_meio "" "$(reter);" "reter durante o desfazer"
espera_r f "reter durante o desfazer"
espera_retrato 0 "confirmed|0:0|0|nada" "reter durante o desfazer"

# 20) contestação perdida (20261124003396). A venda é de quem já tinha aceitado os termos: a versão só entra na venda paga, e
#     aqui o aceite ainda não existe, então a prova a grava por fora do gatilho
$DB -q -c "SET session_replication_role = replica; UPDATE public.customer_payments SET termos_versao = 1 WHERE id IN ('$(pagp 1)','$(pagp 2)','$(pagp 3)','$(pagp 4)','$(pagp 5)')" >/dev/null
$DB -q -c "UPDATE private.brizu_regra_da_contestacao SET ligada = true, versao_dos_termos = 1, ligada_em = now() - interval '1 day'" >/dev/null
fila() { printf "SELECT count(*) FROM public.brizu_repasses_a_fazer(100)"; }
mov() { $DB -c "select id from private.brizu_repasses where payment_id = '$(pagp $1)' and tipo = '$2'"; }
feito() { printf "SELECT public.brizu_repasse_feito('%s', 'tr_prova_%s', 2000, 0)" "$1" "$1"; }
vai_sair() { printf "SELECT public.brizu_repasse_vai_sair('%s')" "$1"; }
retrato_p() {
  $DB -c "select coalesce((select string_agg(f.kind || ':' || f.amount_cents, ',' order by f.kind, f.amount_cents) from public.finance_entries f
      where f.appointment_id = '$(agp $1)' or f.comanda_id in (select c.id from public.comandas c where c.appointment_id = '$(agp $1)')
         or f.external_ref in (select 'contestacao_revertida:' || m.id from private.brizu_repasses m where m.payment_id = '$(pagp $1)')
         or f.devolve_receita_id in (select i.id from public.finance_entries i where i.appointment_id = '$(agp $1)'
              or i.comanda_id in (select c.id from public.comandas c where c.appointment_id = '$(agp $1)'))), 'nada')
    || '|' || coalesce((select string_agg(m.tipo || ':' || m.situacao, ',' order by m.tipo desc) from private.brizu_repasses m where m.payment_id = '$(pagp $1)'), 'nada')"
}
espera_p() { L=$(retrato_p "$1"); [ "$L" = "$2" ] || { echo "FALHOU ($3): devia ser $2; tem $L"; exit 1; }; }
perder() {
  $DB -q -c "$(contestar "dp_perdida_$1" "$(pagp $1)" lost 10)" >/dev/null
  $DB -q -c "$(fila)" >/dev/null
}

# a mesma confirmação pela resposta da Stripe e pela varredura seguinte
$DB -q -c "$(concluir "$(agp 1)")" >/dev/null
perder 1
M1=$(mov 1 tirar)
segurar "" "$(feito "$M1")" instrucao
no_meio "" "$(feito "$M1");" "a mesma confirmação do repasse duas vezes"
espera_r f "a mesma confirmação do repasse duas vezes"
espera_p 1 "expense:2000,income:5000|tirar:feito" "a mesma confirmação do repasse duas vezes"

# devolver no balcão a parte de balcão enquanto o repasse é confirmado: as duas saem, cada uma da sua parte
CP=$(printf '%s\n%s;\n' "$DONA" "$(abrir "$(agp 2)")" | $DB -q | tail -1)
printf '%s\n%s;\n' "$DONA" "$(fechar_com_sinal "$CP")" | $DB -q >/dev/null
perder 2
segurar "" "$(feito "$(mov 2 tirar)")" instrucao
no_meio "$DONA" "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_devolver_no_balcao('$CP', 3000, 'pix', 'prova', gen_random_uuid(), true) AS r;" "devolver no balcão durante o repasse"
espera_r ok "devolver no balcão durante o repasse"
espera_p 2 "expense:2000,expense:3000,income:5000|tirar:feito" "devolver no balcão durante o repasse"

# ficar com o valor de uma devolução que falhou, enquanto a contestação tira esse mesmo valor: ele não vira receita
E4=$($DB -c "select id from public.brizu_reservar_estorno('$(pagp 3)', 2000, 'prova-perdida-3', '$DONO', true)")
$DB -q -c "$(concluir "$(agp 3)")" >/dev/null
$DB -q -c "SELECT public.brizu_aplicar_estorno('$E4', NULL, 'nao_criado', NULL, NULL, NULL)" >/dev/null
perder 3
segurar "" "$(feito "$(mov 3 tirar)")" instrucao
no_meio "$DONA" "$(ficar);" "ficar com o valor durante o repasse"
espera_p 3 "income:5000|tirar:feito" "ficar com o valor durante o repasse"

# o banco muda de ideia enquanto a varredura confere, nas duas ordens
perder 4
M4=$(mov 4 tirar)
segurar "" "$(contestar dp_perdida_4 "$(pagp 4)" won 20)" instrucao
no_meio "" "$(vai_sair "$M4");" "a contestação virou ganha durante a conferência"
espera_r f "a contestação virou ganha durante a conferência"
espera_p 4 "nada|tirar:cancelado" "a contestação virou ganha durante a conferência"
$DB -q -c "$(contestar dp_perdida_4 "$(pagp 4)" lost 30)" >/dev/null
$DB -q -c "$(fila)" >/dev/null
segurar "" "$(vai_sair "$M4")" instrucao
no_meio "" "$(contestar dp_perdida_4 "$(pagp 4)" won 40);" "a contestação virou ganha depois da conferência"
espera_r ganha "a contestação virou ganha depois da conferência"
espera_p 4 "nada|tirar:enviado" "a contestação virou ganha depois da conferência"
# estornar com a chamada a caminho: espera e é recusado; e, confirmada a volta, passa
$DB -q -c "$(feito "$M4")" >/dev/null
$DB -q -c "$(fila)" >/dev/null
M4=$(mov 4 devolver)
estornar_4() { printf "SELECT status FROM public.brizu_reservar_estorno('%s', 2000, 'prova-perdida-4', '%s', true)" "$(pagp 4)" "$DONO"; }
segurar "" "$(vai_sair "$M4")" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "" "$(estornar_4);" "estornar com o repasse voltando"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *REFUND_TRANSFER_PENDING*) ;; *) echo "FALHOU: estornar com o repasse voltando devia ser recusado; veio '$TUDO'"; exit 1 ;; esac
segurar "" "$(feito "$M4")" instrucao
no_meio "" "$(estornar_4);" "estornar enquanto a volta é confirmada"
espera_r RESERVED "estornar enquanto a volta é confirmada"

# duas passadas da varredura: a segunda não espera e não recebe o mesmo movimento
$DB -q -c "$(contestar dp_perdida_5 "$(pagp 5)" lost 10)" >/dev/null
segurar "" "$(fila)" instrucao
no_meio "" "$(fila);" "duas varreduras" na-hora
espera_r 0 "duas varreduras"
espera_p 5 "nada|tirar:reservado" "duas varreduras"

# 21) suspender enquanto o fechamento espera a comanda (20261124003458): o fechamento é recusado e nada entra no livro
C21=$($DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id, client_id) VALUES ('$LOJA', '$CLI') RETURNING id),
  i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
        SELECT id, '$LOJA', 'service', 'Corte', 5000, 1, 5000 FROM c)
  SELECT id FROM c")
segurar "" "WITH t AS (SELECT id FROM public.comandas WHERE id = '$C21' FOR UPDATE), s AS (UPDATE public.shops SET suspensa_em = now() WHERE id = '$LOJA' RETURNING 1)
  SELECT count(*) FROM t, s" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$DONA" "$(fechar "$C21");" "fechar durante a suspensão"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *shop_is_read_only*) ;; *) echo "FALHOU: fechar durante a suspensão devia ser recusado; veio '$TUDO'"; exit 1 ;; esac
L=$($DB -c "select c.status || ':' || (select count(*) from public.finance_entries f where f.comanda_id = c.id) from public.comandas c where c.id = '$C21'")
[ "$L" = "open:0" ] || { echo "FALHOU: suspenso, a comanda devia continuar aberta e sem receita; está $L"; exit 1; }
$DB -q -c "UPDATE public.shops SET suspensa_em = NULL WHERE id = '$LOJA'" >/dev/null

# 22) corrigir a forma enquanto o caixa fecha, nas duas ordens (20261124003465): ou a correção entra na conta do caixa, ou é
#     recusada. E a mesma correção duas vezes ao mesmo tempo deixa um registro só
em_dinheiro() {
  CAIXA=$($DB -q -c "INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES ('$LOJA', '$DONO', 1000, 'open') RETURNING id")
  C22=$($DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id, client_id) VALUES ('$LOJA', '$CLI') RETURNING id),
    i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
          SELECT id, '$LOJA', 'other', 'Pomada', 5000, 1, 5000 FROM c)
    SELECT id FROM c")
  printf '%s\n%s;\n' "$DONA" "SELECT ok FROM public.dz23_close_comanda('$LOJA', '$C22', 'cash')" | $DB -q >/dev/null
}
corrigir() { printf "SELECT coalesce(r->>'code', CASE WHEN (r->>'repetida')::boolean THEN 'repetida' ELSE 'ok' END) FROM public.brizu_corrigir_formas('%s', '{\"cash\": 2000, \"pix\": 3000}') AS r" "$C22"; }
fechar_caixa() { printf "SELECT ok || ':' || expected_cents FROM public.dz23_close_cash_session('%s', 0)" "$CAIXA"; }
espera_22() {
  L=$($DB -c "select c.payment_method || ':' || (select f.payment_method || ':' || f.amount_cents from public.finance_entries f where f.comanda_id = c.id)
    || ':' || (select count(*) from private.brizu_correcoes_de_forma x where x.comanda_id = c.id)
    || ':' || (select s.expected_amount_cents from public.cash_register_sessions s where s.id = '$CAIXA') from public.comandas c where c.id = '$C22'")
  [ "$L" = "$1" ] || { echo "FALHOU ($2): devia ser $1; tem $L"; exit 1; }
}
em_dinheiro
segurar "$DONA" "$(fechar_caixa)" instrucao
no_meio "$DONA" "$(corrigir);" "corrigir a forma durante o fechamento do caixa"
espera_r CAIXA_FECHADO "corrigir a forma durante o fechamento do caixa"
espera_22 cash:cash:5000:0:6000 "corrigir a forma durante o fechamento do caixa"
em_dinheiro
segurar "$DONA" "$(corrigir)" instrucao
no_meio "$DONA" "$(fechar_caixa);" "fechar o caixa durante a correção"
espera_r true:3000 "fechar o caixa durante a correção"
espera_22 varias:varias:5000:1:3000 "fechar o caixa durante a correção"
em_dinheiro
segurar "$DONA" "$(corrigir)" instrucao
no_meio "$DONA" "$(corrigir);" "a mesma correção duas vezes"
espera_r repetida "a mesma correção duas vezes"
printf '%s\n%s;\n' "$DONA" "$(fechar_caixa)" | $DB -q >/dev/null
espera_22 varias:varias:5000:1:3000 "a mesma correção duas vezes"

# 23) gorjeta em dinheiro enquanto o caixa fecha, nas duas ordens (20261124003483): ou entra na conta do caixa, ou é recusada. E
#     duas entregas, ou entrega e devolução, ao mesmo tempo: o dinheiro sai uma vez só
com_gorjeta() {
  CAIXA=$($DB -q -c "INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES ('$LOJA', '$DONO', 1000, 'open') RETURNING id")
  C23=$($DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id, client_id) VALUES ('$LOJA', '$CLI') RETURNING id),
    i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
          SELECT id, '$LOJA', 'other', 'Pomada', 5000, 1, 5000 FROM c)
    SELECT id FROM c")
  printf '%s\n%s;\n' "$DONA" "SELECT ok FROM public.dz23_close_comanda('$LOJA', '$C23', 'pix', _gorjetas => '[{\"profissional\": \"$PROF\", \"forma\": \"cash\", \"valor_cents\": 700}]')" | $DB -q >/dev/null
  G23=$($DB -q -c "SELECT id FROM private.brizu_gorjetas WHERE comanda_id = '$C23'")
  [ -n "$G23" ] || { echo "FALHOU: a gorjeta da prova não foi registrada"; exit 1; }
}
resposta_23() { printf "SELECT coalesce(r->>'code', CASE WHEN (r->>'repetida')::boolean THEN 'repetida' ELSE 'ok' END) FROM %s AS r" "$1"; }
entregar() { resposta_23 "public.brizu_entregar_gorjetas('$LOJA', ARRAY['$G23']::uuid[], 'cash')"; }
devolver_gorjeta() { resposta_23 "public.brizu_devolver_gorjeta('$G23', 'cash')"; }
espera_23() {
  L=$($DB -c "select (g.entregue_em is not null) || ':' || (g.devolvida_em is not null) || ':' || (select s.expected_amount_cents from public.cash_register_sessions s where s.id = '$CAIXA') from private.brizu_gorjetas g where g.id = '$G23'")
  [ "$L" = "$1" ] || { echo "FALHOU ($2): devia ser $1; tem $L"; exit 1; }
}
com_gorjeta
segurar "$DONA" "$(fechar_caixa)" instrucao
no_meio "$DONA" "$(entregar);" "entregar gorjeta durante o fechamento do caixa"
espera_r CAIXA_FECHADO "entregar gorjeta durante o fechamento do caixa"
espera_23 false:false:1700 "entregar gorjeta durante o fechamento do caixa"
com_gorjeta
segurar "$DONA" "$(entregar)" instrucao
no_meio "$DONA" "$(fechar_caixa);" "fechar o caixa durante a entrega da gorjeta"
espera_r true:1000 "fechar o caixa durante a entrega da gorjeta"
espera_23 true:false:1000 "fechar o caixa durante a entrega da gorjeta"
com_gorjeta
segurar "$DONA" "$(entregar)" instrucao
no_meio "$DONA" "$(entregar);" "a mesma entrega duas vezes"
espera_r repetida "a mesma entrega duas vezes"
printf '%s\n%s;\n' "$DONA" "$(fechar_caixa)" | $DB -q >/dev/null
espera_23 true:false:1000 "a mesma entrega duas vezes"
com_gorjeta
segurar "$DONA" "$(devolver_gorjeta)" instrucao
no_meio "$DONA" "$(entregar);" "entregar a gorjeta durante a devolução ao cliente"
espera_r MUDOU "entregar a gorjeta durante a devolução ao cliente"
printf '%s\n%s;\n' "$DONA" "$(fechar_caixa)" | $DB -q >/dev/null
espera_23 false:true:1000 "entregar a gorjeta durante a devolução ao cliente"
# fechar a comanda com gorjeta enquanto o caixa fecha, ou enquanto o cadastro do profissional é apagado: nada fecha pela metade
fechar_com_gorjeta() { # rótulo, profissional, erro esperado
  NO_MEIO_EXIGE_SUCESSO=0
  no_meio "$DONA" "SELECT ok FROM public.dz23_close_comanda('$LOJA', '$C23', 'pix', _gorjetas => '[{\"profissional\": \"$2\", \"forma\": \"cash\", \"valor_cents\": 700}]');" "$1"
  NO_MEIO_EXIGE_SUCESSO=1
  case "$TUDO" in *"$3"*) ;; *) echo "FALHOU: $1 devia dar $3; veio '$TUDO'"; exit 1 ;; esac
  L=$($DB -c "select c.status || ':' || (select count(*) from public.finance_entries f where f.comanda_id = c.id) || ':' || (select count(*) from private.brizu_gorjetas g where g.comanda_id = c.id) from public.comandas c where c.id = '$C23'")
  [ "$L" = "open:0:0" ] || { echo "FALHOU ($1): a comanda devia continuar aberta, sem receita e sem gorjeta; está $L"; exit 1; }
}
aberta_23() {
  CAIXA=$($DB -q -c "INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES ('$LOJA', '$DONO', 1000, 'open') RETURNING id")
  C23=$($DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id, client_id) VALUES ('$LOJA', '$CLI') RETURNING id),
    i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
          SELECT id, '$LOJA', 'other', 'Pomada', 5000, 1, 5000 FROM c)
    SELECT id FROM c")
}
aberta_23
segurar "$DONA" "$(fechar_caixa)" instrucao
fechar_com_gorjeta "comanda com gorjeta em dinheiro durante o fechamento do caixa" "$PROF" gorjeta_sem_caixa
aberta_23
P23=$($DB -q -c "INSERT INTO public.professionals (shop_id, name) VALUES ('$LOJA', 'Sai Agora') RETURNING id")
segurar "" "WITH s AS (SELECT id FROM public.cash_register_sessions WHERE id = '$CAIXA' FOR UPDATE), p AS (DELETE FROM public.professionals WHERE id = '$P23' RETURNING 1)
  SELECT count(*) FROM s, p" instrucao
fechar_com_gorjeta "comanda com gorjeta de quem teve o cadastro apagado" "$P23" gorjeta_invalida
printf '%s\n%s;\n' "$DONA" "$(fechar_caixa)" | $DB -q >/dev/null

# 24) as duas últimas unidades em duas comandas ao mesmo tempo, com os produtos incluídos em ordem trocada (20261124003485): a
#     segunda espera, as duas fecham, o estoque para em zero e só a segunda fica com a diferença
PROD_A=$($DB -q -c "INSERT INTO public.products (shop_id, name, price_cents, stock_qty) VALUES ('$LOJA', 'Pomada', 3000, 1) RETURNING id")
PROD_B=$($DB -q -c "INSERT INTO public.products (shop_id, name, price_cents, stock_qty) VALUES ('$LOJA', 'Óleo', 3000, 1) RETURNING id")
com_produtos() {
  $DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id) VALUES ('$LOJA') RETURNING id),
    i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, product_id, name, unit_price_cents, quantity, total_cents)
          SELECT c.id, '$LOJA', 'product', p.id::uuid, 'Produto', 3000, 1, 3000 FROM c, unnest(ARRAY['$1', '$2']) AS p(id))
    SELECT id FROM c"
}
fechar_24() { printf "SELECT ok || ':' || total_cents FROM public.dz23_close_comanda('%s', '%s', 'pix')" "$LOJA" "$1"; }
C24A=$(com_produtos "$PROD_A" "$PROD_B")
C24B=$(com_produtos "$PROD_B" "$PROD_A")
segurar "$DONA" "$(fechar_24 "$C24A")" instrucao
no_meio "$DONA" "$(fechar_24 "$C24B");" "duas comandas com as últimas unidades"
espera_r true:6000 "duas comandas com as últimas unidades"
L=$($DB -c "select (select string_agg(trim_scale(stock_qty)::text, ',') from public.products where id in ('$PROD_A', '$PROD_B'))
  || ':' || (select count(*) from public.stock_movements where comanda_id = '$C24A') || ':' || (select count(*) from public.stock_movements where comanda_id = '$C24B')
  || ':' || (select count(*) from private.brizu_vendas_sem_estoque where comanda_id = '$C24A') || ':' || (select count(*) from private.brizu_vendas_sem_estoque where comanda_id = '$C24B')")
[ "$L" = "0,0:2:0:0:2" ] || { echo "FALHOU (duas comandas com as últimas unidades): devia ser 0,0:2:0:0:2; tem $L"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
