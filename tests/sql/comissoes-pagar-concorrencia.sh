#!/bin/sh
# Concorrência REAL de "Pagar tudo" nas comissões (migrações 20261124003146 e 003555), com duas conexões:
#   1. dois cliques: o segundo pedido ESPERA o primeiro e, quando ele confirma, é recusado
#      (comissoes_mudaram); cada comissão é paga uma vez, com a data do primeiro;
#   2. "Pagar" de UMA comissão segura; "pagar todas" com a conta de antes ESPERA e é recusado inteiro;
#   3. "pagar todas" segura; "Pagar" de uma das mesmas ESPERA e é recusado: nada é pago nem lançado duas vezes;
#   4. corrigir uma (20261124003474) segura; "pagar todas" com a conta de antes ESPERA e é recusado inteiro;
#   5. "Pagar" de uma segura; corrigir a mesma ESPERA, vê que já foi paga e cria a diferença, sem tocar na paga;
#   6. corrigir a diferença por pagar segura; corrigir a original ESPERA e conta o valor novo da diferença.
# Rodar: sh tests/sql/comissoes-pagar-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-comissoes
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000031461
LOJA=00000000-0000-4000-8000-000000031464
F1=00000000-0000-4000-8000-000000031465
C1=00000000-0000-4000-8000-000000031466
SLUG=conc-comissoes-teste
EMAILS="'conc-comissoes-dona@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-comissoes-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from private.brizu_questionamentos_de_comissao where commission_id in (select c.id from public.commissions c
      join public.shops s on s.id = c.shop_id where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar comissoes-pagar-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: comissões concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta comissoes-pagar-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: comissões concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('comissoes-pagar-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: a dona, uma profissional e 1.200 comissões pendentes (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-comissoes-dona@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Comissões', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$F1', '$LOJA', 'Ana');
INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, created_at)
SELECT CASE WHEN g = 1 THEN '$C1'::uuid ELSE gen_random_uuid() END, '$LOJA', '$F1', 10, 'pending', now() - interval '1 day'
  FROM generate_series(1, 1200) g;
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
ATE=$($DB -c "select now()")
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
PAGAR_TODAS="SELECT public.brizu_pagar_comissoes('$LOJA', '$F1', 1200, 1200000, 0, gen_random_uuid(), 0, 'pix', '$ATE')::text"
CORRIGIR="SELECT public.brizu_corrigir_comissao('$C1', 1500, 'prova')::text"
PAGAR_UMA="SELECT public.brizu_pagar_comissoes('$LOJA', '$F1', 1, 1000, 0, gen_random_uuid(), 0, 'pix', NULL, ARRAY['$C1']::uuid[])::text"
pendentes() { $DB -c "select count(*) from public.commissions where shop_id = '$LOJA' and status = 'pending'"; }
datas() { $DB -c "select count(distinct paid_at) from public.commissions where shop_id = '$LOJA' and status = 'paid'"; }
zerar() { $DB -c "update public.commissions set status = 'pending', paid_at = null where shop_id = '$LOJA'" >/dev/null; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. dois cliques em "Pagar tudo" ───────────────────────────────────────────
segurar "$COMO_DONA" "($PAGAR_TODAS)"
no_meio "$COMO_DONA" "$PAGAR_TODAS;" "dois cliques"
case "$TUDO" in *"ERROR:  comissoes_mudaram"*) ;; *) echo "FALHOU (dois cliques): o segundo devia ver comissoes_mudaram, veio '$R'"; exit 1 ;; esac
[ "$(pendentes)" = "0" ] && [ "$(datas)" = "1" ] \
  || { echo "FALHOU (dois cliques): as 1.200 deviam estar pagas uma vez, com uma data só"; exit 1; }
echo "  ok: dois cliques (o segundo esperou ${ESPEROU} ms e foi recusado; tudo pago uma vez)"
zerar

# ── 2. "Pagar" de uma segura; "pagar todas" com a conta de antes espera ───────
segurar "$COMO_DONA" "($PAGAR_UMA)"
no_meio "$COMO_DONA" "$PAGAR_TODAS;" "uma e depois todas"
case "$TUDO" in *"ERROR:  comissoes_mudaram"*) ;; *) echo "FALHOU (uma e todas): devia ver comissoes_mudaram, veio '$R'"; exit 1 ;; esac
[ "$(pendentes)" = "1199" ] \
  || { echo "FALHOU (uma e todas): só a comissão avulsa devia estar paga"; exit 1; }
echo "  ok: uma e depois todas (esperou ${ESPEROU} ms e recusou inteiro)"
zerar

# ── 3. "pagar todas" segura; "Pagar" de uma das mesmas espera ─────────────────
segurar "$COMO_DONA" "($PAGAR_TODAS)"
no_meio "$COMO_DONA" "$PAGAR_UMA;" "todas e depois uma"
case "$TUDO" in *"ERROR:  comissoes_mudaram"*) ;; *) echo "FALHOU (todas e uma): devia ver comissoes_mudaram, veio '$R'"; exit 1 ;; esac
[ "$(pendentes)" = "0" ] && [ "$(datas)" = "1" ] \
  || { echo "FALHOU (todas e uma): a data do pagamento não podia mudar"; exit 1; }
echo "  ok: todas e depois uma (esperou ${ESPEROU} ms, recusou, e a data do pagamento ficou)"
# um lançamento por pagamento aceito: 1.200, a avulsa de R$ 10 e outra vez 1.200
L=$($DB -c "select string_agg(amount_cents::text, ',' order by created_at) from public.finance_entries where shop_id = '$LOJA'")
[ "$L" = "1200000,1000,1200000" ] || { echo "FALHOU: o livro devia ter três despesas e tem '$L'"; exit 1; }
zerar

# ── 4. corrigir uma segura; "pagar todas" com a conta de antes espera ─────────
segurar "$COMO_DONA" "($CORRIGIR)"
no_meio "$COMO_DONA" "$PAGAR_TODAS;" "corrigir e depois todas"
case "$TUDO" in *"ERROR:  comissoes_mudaram"*) ;; *) echo "FALHOU (corrigir e todas): devia ver comissoes_mudaram, veio '$R'"; exit 1 ;; esac
[ "$(pendentes)" = "1200" ] || { echo "FALHOU (corrigir e todas): nada devia estar pago"; exit 1; }
echo "  ok: corrigir e depois todas (esperou ${ESPEROU} ms e recusou inteiro)"
$DB -c "update public.commissions set amount = 10 where id = '$C1'" >/dev/null

# ── 5. "Pagar" de uma segura; corrigir a mesma espera ─────────────────────────
segurar "$COMO_DONA" "($PAGAR_UMA)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$CORRIGIR;" "pagar e depois corrigir"
V=$($DB -c "select string_agg(trim_scale(amount) || ' ' || status, ', ' order by amount desc) from public.commissions where id = '$C1' or diferenca_de = '$C1'")
[ "$V" = "10 paid, 5 pending" ] \
  || { echo "FALHOU (pagar e corrigir): devia ficar a paga de 10 e a diferença de 5 a pagar, ficou '$V'"; exit 1; }
echo "  ok: pagar e depois corrigir (esperou ${ESPEROU} ms; a paga ficou e a diferença nasceu)"

# ── 6. corrigir a diferença por pagar segura; corrigir a original espera e conta o valor novo ──
DIF=$($DB -c "select id from public.commissions where diferenca_de = '$C1'")
segurar "$COMO_DONA" "(SELECT public.brizu_corrigir_comissao('$DIF', 700, 'prova')::text)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "SELECT public.brizu_corrigir_comissao('$C1', 2000, 'prova')::text;" "a diferença e a original"
V=$($DB -c "select sum(amount)::int || ' em ' || count(*) from public.commissions where id = '$C1' or diferenca_de = '$C1'")
[ "$V" = "20 em 3" ] || { echo "FALHOU (diferença e original): devia somar 20 em 3 linhas, ficou '$V'"; exit 1; }
echo "  ok: a diferença e a original (esperou ${ESPEROU} ms; a soma é a que a dona pôs)"

OK=1
