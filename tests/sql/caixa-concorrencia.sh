#!/bin/sh
# Mexer no caixa e fechá-lo ao mesmo tempo (migração 20261124003372): a sangria que chega durante o fechamento
# espera e é recusada, e o fechamento que chega durante a sangria espera e a desconta do esperado. Nunca sai
# dinheiro que o fechamento não contou. Duas aberturas juntas: um caixa só.
# E passar o turno (migração 20261124003539) com alguém vendendo, devolvendo ou entregando gorjeta em dinheiro: quem espera a
# troca entra no caixa novo, e nunca fica sem caixa.
# E o adiantamento do profissional (migração 20261124003547): um caixa só, um adiantamento por pedido e um desconto por adiantamento.
# Rodar: sh tests/sql/caixa-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-caixa
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000032a1
SLUG=conc-caixa-teste
EMAIL=conc-caixa@teste.invalid
RECEP=00000000-0000-4000-8000-0000000032a2
EMAIL_R=conc-caixa-recepcao@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-caixa-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-caixa-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from public.platform_audit_log where target_user_id in ('$DONO', '$RECEP'))
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$RECEP' and email='$EMAIL_R'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where (id='$DONO' and coalesce(email, '') <> '$EMAIL') or (id='$RECEP' and coalesce(email, '') <> '$EMAIL_R')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona ou da recepção desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from public.platform_audit_log where target_user_id in ('$DONO', '$RECEP');
    delete from auth.users where ((id='$DONO' and email='$EMAIL') or (id='$RECEP' and email='$EMAIL_R'))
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
  trinco_limpar caixa-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: caixa concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta caixa-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: caixa concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('caixa-concorrencia', 0));\n" "$TOKEN" \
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
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
abrir() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_abrir_caixa('%s', 1000) AS r" "$LOJA"; }
sangrar() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_movimentar_caixa('%s', 'sangria', 300) AS r" "$1"; }
# quem conta a gaveta acha 1000: sem a sangria não há diferença; com ela, sobram 300
fechar() { printf "SELECT ok || ':' || expected_cents || ':' || difference_cents FROM public.dz23_close_cash_session('%s', 1000)" "$1"; }
aberto() { $DB -c "select string_agg(id::text, ',') from public.cash_register_sessions where shop_id = '$LOJA' and status = 'open'"; }
espera_r() { [ "$R" = "$1" ] || { echo "FALHOU ($2): a segunda devia devolver '$1' e devolveu '$R'"; exit 1; }; }
# esperado:diferença:sangrias da sessão, depois das duas
espera_caixa() {
  C=$($DB -c "select status || ':' || expected_amount_cents || ':' || difference_cents || ':' ||
      (select coalesce(sum(m.amount_cents), 0) from public.cash_movements m where m.session_id = s.id)
    from public.cash_register_sessions s where s.id = '$1'")
  [ "$C" = "$2" ] || { echo "FALHOU ($3): o caixa devia ficar $2; ficou $C"; exit 1; }
}

# 1) duas aberturas juntas: a segunda espera e recebe "já aberto"
segurar "$DONA" "$(abrir)" instrucao
no_meio "$DONA" "$(abrir);" "duas aberturas"
espera_r JA_ABERTO "duas aberturas"
S1=$(aberto)
case "$S1" in ????????-????-????-????-????????????) ;; *) echo "FALHOU (duas aberturas): devia haver um caixa aberto; há '$S1'"; exit 1 ;; esac

# 2) fechando o caixa, a sangria espera e é recusada: nada sai depois da conta
segurar "$DONA" "$(fechar "$S1")" instrucao
no_meio "$DONA" "$(sangrar "$S1");" "sangria durante o fechamento"
espera_r CAIXA_FECHADO "sangria durante o fechamento"
espera_caixa "$S1" "closed:1000:0:0" "sangria durante o fechamento"

# 3) sangrando, o fechamento espera e conta a sangria
printf '%s\n%s;\n' "$DONA" "$(abrir)" | $DB -q >/dev/null
S2=$(aberto)
segurar "$DONA" "$(sangrar "$S2")" instrucao
no_meio "$DONA" "$(fechar "$S2");" "fechamento durante a sangria"
espera_r "true:700:300" "fechamento durante a sangria"
espera_caixa "$S2" "closed:700:300:300" "fechamento durante a sangria"

# 4) passando o turno: cada caminho do dinheiro que espera a troca entra no caixa NOVO. Sem a busca repetida, a venda ficava
#    sem caixa: a comanda fechava com cash_session_id nulo, e as outras eram recusadas
$DB -q -c "INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  VALUES ('$RECEP','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL_R',now(),now(),now());
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$RECEP', 'reception')" >/dev/null
PROF=$($DB -q -c "INSERT INTO public.professionals (shop_id, name) VALUES ('$LOJA', 'Prova') RETURNING id")
CLI=$($DB -q -c "INSERT INTO public.clients (shop_id, name, phone) VALUES ('$LOJA', 'Prova', '61900003539') RETURNING id")
SERV=$($DB -q -c "INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES ('$LOJA', 'Prova', 50, 30) RETURNING id")
PAC=$($DB -q -c "INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, service_ids) VALUES ('$LOJA', 'Prova', 4, 5000, ARRAY['$SERV'::uuid]) RETURNING id")
como_dona() { printf '%s\n%s;\n' "$DONA" "$1" | $DB -q | tail -1; }
# explicação sempre: a prova não é da diferença
passar() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_passar_o_caixa('%s', 1000, '%s', 'prova') AS r" "$1" "$2"; }
nova_comanda() {
  $DB -q -c "WITH c AS (INSERT INTO public.comandas (shop_id, client_id) VALUES ('$LOJA', '$CLI') RETURNING id),
    i AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
          SELECT id, '$LOJA', 'other', 'Pomada', 5000, 1, 5000 FROM c)
    SELECT id FROM c"
}
fechar_comanda() { printf "SELECT ok || ':' || coalesce(reason, 'sem motivo') FROM public.dz23_close_comanda('%s', '%s', '%s'%s)" "$LOJA" "$1" "$2" "${3:-}"; }
# abre um caixa da dona, passa enquanto a segunda conexão roda $1, e confere: a resposta $2 e quanto entrou em cada caixa
na_troca() {
  [ -z "$(aberto)" ] || como_dona "$(fechar "$(aberto)")" >/dev/null
  como_dona "$(abrir)" >/dev/null
  ANTIGO=$(aberto)
  segurar "$DONA" "$(passar "$ANTIGO" "$RECEP")" instrucao
  no_meio "$DONA" "$1;" "$3 durante a troca"
  espera_r "$2" "$3 durante a troca"
  NOVO=$(aberto)
  C=$($DB -c "select private.brizu_esperado_do_caixa('$ANTIGO') || ':' || private.brizu_esperado_do_caixa('$NOVO')")
  [ "$ANTIGO" != "$NOVO" ] && [ "$C" = "$4" ] || { echo "FALHOU ($3 durante a troca): antigo e novo deviam ficar $4; ficaram $C"; exit 1; }
}
C4=$(nova_comanda)
na_troca "$(fechar_comanda "$C4" cash)" "true:sem motivo" "comanda em dinheiro" "1000:6000"
V=$($DB -c "select count(*) from public.finance_entries where comanda_id = '$C4' and cash_session_id = '$NOVO'")
[ "$V" = "1" ] || { echo "FALHOU: a receita da comanda não ficou no caixa novo"; exit 1; }
# a comanda em Pix com a gorjeta em dinheiro: a busca é outra, na mesma função
C5=$(nova_comanda)
na_troca "$(fechar_comanda "$C5" pix ", _gorjetas => '[{\"profissional\": \"$PROF\", \"forma\": \"cash\", \"valor_cents\": 700}]'")" \
  "true:sem motivo" "gorjeta em dinheiro" "1000:1700"
na_troca "SELECT coalesce(v.erro, 'ok') FROM public.brizu_vender_pacote('$LOJA', '$CLI', '$PAC', 'cash', gen_random_uuid(), 5000) AS v" \
  "ok" "pacote em dinheiro" "1000:6000"
na_troca "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_devolver_no_balcao('$C4', 400, 'cash', 'prova', gen_random_uuid(), true) AS r" \
  "ok" "devolução em dinheiro" "1000:600"
G5=$($DB -c "select id from private.brizu_gorjetas where comanda_id = '$C5'")
na_troca "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_entregar_gorjetas('$LOJA', ARRAY['$G5']::uuid[], 'cash') AS r" \
  "ok" "entrega da gorjeta" "1000:300"
# a sangria aponta um caixa: no antigo, é recusada
[ -z "$(aberto)" ] || como_dona "$(fechar "$(aberto)")" >/dev/null
como_dona "$(abrir)" >/dev/null
S4=$(aberto)
segurar "$DONA" "$(passar "$S4" "$RECEP")" instrucao
no_meio "$DONA" "$(sangrar "$S4");" "sangria durante a troca"
espera_r CAIXA_FECHADO "sangria durante a troca"

# 5) duas passagens juntas: uma só acontece. E a venda que chega primeiro entra no esperado de quem passa
S5=$(aberto)
segurar "$DONA" "$(passar "$S5" "$DONO")" instrucao
no_meio "$DONA" "$(passar "$S5" "$DONO");" "duas passagens"
espera_r CAIXA_FECHADO "duas passagens"
S5=$(aberto)
C6=$(nova_comanda)
segurar "$DONA" "$(fechar_comanda "$C6" cash)" instrucao
no_meio "$DONA" "$(passar "$S5" "$RECEP");" "passagem durante a venda"
espera_r ok "passagem durante a venda"
C=$($DB -c "select expected_amount_cents || ':' || difference_cents from public.cash_register_sessions where id = '$S5'")
[ "$C" = "6000:-5000" ] || { echo "FALHOU (passagem durante a venda): devia esperar 6000 e faltar 5000; ficou $C"; exit 1; }

# 6) conferir duas vezes juntas: uma contagem só
S6=$(aberto)
conferir() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_conferir_o_caixa('%s', 900) AS r" "$S6"; }
segurar "$DONA" "$(conferir)" instrucao
no_meio "$DONA" "$(conferir);" "duas conferências"
espera_r JA_CONFERIDO "duas conferências"

# 7) o adiantamento do profissional (migração 20261124003547)
chave() { $DB -c "select gen_random_uuid()"; }
adiantamento() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_dar_adiantamento('%s', '%s', 300, '%s', '%s') AS r" "$LOJA" "$PROF" "$1" "$2"; }
saldo() { $DB -c "select private.brizu_saldo_de_adiantamento('$LOJA', '$PROF')"; }
comissao() { $DB -q -c "INSERT INTO public.commissions (shop_id, professional_id, amount, status) VALUES ('$LOJA', '$PROF', 10, 'pending') RETURNING id"; }
# paga a comissão $1 de R$ 10,00 vendo $2 de saldo e descontando $3, na forma $4 (Pix) e com a chave $5 (uma nova)
pagar() { printf "SELECT coalesce(r->>'code', r->>'a_entregar_cents') FROM public.brizu_pagar_comissoes('%s', '%s', 1, 1000, %s, '%s', %s, '%s', _comissoes => ARRAY['%s']::uuid[]) AS r" "$LOJA" "$PROF" "$3" "${5:-$(chave)}" "$2" "${4:-pix}" "$1"; }
na_troca "$(adiantamento cash "$(chave)")" "ok" "adiantamento em dinheiro" "1000:700"
# cancelar também procura o caixa: volta ao novo
V7=$($DB -c "select id from private.brizu_adiantamentos where shop_id = '$LOJA'")
cancelar() { printf "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_cancelar_adiantamento('%s', 'prova') AS r" "$1"; }
na_troca "$(cancelar "$V7")" "ok" "cancelamento do adiantamento" "1000:1300"
# o adiantamento que chega durante o fechamento espera e é recusado; o fechamento que chega durante o adiantamento o conta
S7=$(aberto)
segurar "$DONA" "$(fechar "$S7")" instrucao
no_meio "$DONA" "$(adiantamento cash "$(chave)");" "adiantamento durante o fechamento"
espera_r CAIXA_FECHADO "adiantamento durante o fechamento"
como_dona "$(abrir)" >/dev/null
S7=$(aberto)
K7=$(chave)
segurar "$DONA" "$(adiantamento cash "$K7")" instrucao
no_meio "$DONA" "$(fechar "$S7");" "fechamento durante o adiantamento"
espera_r "true:700:300" "fechamento durante o adiantamento"
# dois toques: um adiantamento só
K7=$(chave)
segurar "$DONA" "$(adiantamento pix "$K7")" instrucao
no_meio "$DONA" "$(adiantamento pix "$K7");" "dois toques no adiantamento"
espera_r ok "dois toques no adiantamento"
[ "$(saldo)" = "600" ] || { echo "FALHOU (dois toques no adiantamento): o saldo devia ser 600 e é $(saldo)"; exit 1; }
# dois pagamentos juntos, de comissões diferentes: o mesmo adiantamento é descontado uma vez, e o segundo não paga nada
C7=$(comissao)
D7=$(comissao)
segurar "$DONA" "$(pagar "$C7" 600 600)" instrucao
NO_MEIO_EXIGE_SUCESSO=0
no_meio "$DONA" "$(pagar "$D7" 600 600);" "dois pagamentos com o mesmo adiantamento"
NO_MEIO_EXIGE_SUCESSO=1
case "$TUDO" in *adiantamento_mudou*) ;; *) echo "FALHOU (dois pagamentos com o mesmo adiantamento): devia recusar adiantamento_mudou e disse: $TUDO"; exit 1 ;; esac
C=$($DB -c "select private.brizu_saldo_de_adiantamento('$LOJA', '$PROF') || ':' || (select count(*) from private.brizu_baixas_de_adiantamento where shop_id = '$LOJA') || ':' || (select status from public.commissions where id = '$D7')")
[ "$C" = "0:1:pending" ] || { echo "FALHOU (dois pagamentos com o mesmo adiantamento): devia ficar 0:1:pending e ficou $C"; exit 1; }
# cancelar durante o pagamento que o desconta: espera e é recusado
K7=$(chave)
como_dona "$(adiantamento pix "$K7")" >/dev/null
V7=$($DB -c "select id from private.brizu_adiantamentos where shop_id = '$LOJA' and chave = '$K7'")
segurar "$DONA" "$(pagar "$D7" 300 100)" instrucao
no_meio "$DONA" "$(cancelar "$V7");" "cancelamento durante o desconto"
espera_r JA_ACERTADO "cancelamento durante o desconto"
[ "$(saldo)" = "200" ] || { echo "FALHOU (cancelamento durante o desconto): o saldo devia ser 200 e é $(saldo)"; exit 1; }
# encerrar durante o pagamento que desconta: espera, vê o saldo que caiu e é recusado
E7=$(comissao)
segurar "$DONA" "$(pagar "$E7" 200 50)" instrucao
no_meio "$DONA" "SELECT coalesce(r->>'code', 'ok') FROM public.brizu_encerrar_adiantamento('$LOJA', '$PROF', 'sem_receber', 200, 200, 'prova') AS r;" "encerramento durante o desconto"
espera_r SALDO_MUDOU "encerramento durante o desconto"
[ "$(saldo)" = "150" ] || { echo "FALHOU (encerramento durante o desconto): o saldo devia ser 150 e é $(saldo)"; exit 1; }

# 8) comissão paga em dinheiro (migração 20261124003555). O saldo do adiantamento ficou em 150, e aqui nada é descontado
C8=$(comissao)
na_troca "$(pagar "$C8" 150 0 cash)" "1000" "comissão em dinheiro" "1000:0"
# a que chega durante o fechamento espera e é recusada, sem pagar nem lançar; o fechamento que chega durante o pagamento o conta
S8=$(aberto)
C8=$(comissao)
segurar "$DONA" "$(fechar "$S8")" instrucao
no_meio "$DONA" "$(pagar "$C8" 150 0 cash);" "comissão durante o fechamento"
espera_r CAIXA_FECHADO "comissão durante o fechamento"
livro8() { $DB -c "select count(*) from public.finance_entries as f join public.finance_categories as k on k.id = f.category_id where f.shop_id = '$LOJA' and k.name = 'Comissões'"; }
L8=$(livro8)
[ "$($DB -c "select status from public.commissions where id = '$C8'")" = "pending" ] || { echo "FALHOU (comissão durante o fechamento): não devia ter pago"; exit 1; }
como_dona "$(abrir)" >/dev/null
S8=$(aberto)
K8=$(chave)
segurar "$DONA" "$(pagar "$C8" 150 0 cash "$K8")" instrucao
no_meio "$DONA" "$(fechar "$S8");" "fechamento durante a comissão"
espera_r "true:0:1000" "fechamento durante a comissão"
# dois toques: o segundo espera, responde igual e não lança de novo
como_dona "$(abrir)" >/dev/null
C8=$(comissao)
K8=$(chave)
segurar "$DONA" "$(pagar "$C8" 150 0 cash "$K8")" instrucao
no_meio "$DONA" "$(pagar "$C8" 150 0 cash "$K8");" "dois toques na comissão"
espera_r 1000 "dois toques na comissão"
[ "$(livro8)" = "$((L8 + 2))" ] || { echo "FALHOU (dois toques na comissão): devia haver $((L8 + 2)) despesas e há $(livro8)"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
