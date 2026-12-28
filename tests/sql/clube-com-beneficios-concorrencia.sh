#!/bin/sh
# Concorrência REAL do clube de assinatura (migração 20261124003486), com duas conexões:
#   1. duas pessoas incluindo o mesmo cliente: a segunda ESPERA e recebe JA_PARTICIPA; uma receita só;
#   2. dois atendimentos disputando o último benefício: o segundo ESPERA e é cobrado; um uso só;
#   3. duas pessoas marcando "recebi" no mesmo período: a segunda ESPERA e recebe JA_RECEBIDO; um período só;
#   4. o caixa passa de turno enquanto se recebe em dinheiro: o "recebi" ESPERA e entra no caixa novo;
#   5. encerrar com devolução segura; "recebi" ESPERA e recebe ENCERRADO; nada entra depois do fim.
# Rodar: sh tests/sql/clube-com-beneficios-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-clube
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000348601
LOJA=00000000-0000-4000-8000-000000348602
F1=00000000-0000-4000-8000-000000348603
CLI=00000000-0000-4000-8000-000000348604
PLANO=00000000-0000-4000-8000-000000348605
A1=00000000-0000-4000-8000-000000348606
A2=00000000-0000-4000-8000-000000348607
SV=00000000-0000-4000-8000-000000348608
P1=00000000-0000-4000-8000-00000034860a
P2=00000000-0000-4000-8000-00000034860b
P3=00000000-0000-4000-8000-00000034860c
P4=00000000-0000-4000-8000-00000034860d
P5=00000000-0000-4000-8000-00000034860e
P6=00000000-0000-4000-8000-00000034860f
P7=00000000-0000-4000-8000-000000348610
RECEP=00000000-0000-4000-8000-000000348611
SLUG=conc-clube-teste
EMAILS="'conc-clube-dona@teste.invalid','conc-clube-recepcao@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-clube-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from public.subscriptions where shop_id='$LOJA')
  + (select count(*) from public.finance_entries where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$RECEP') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$RECEP') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from private.usos_do_clube where subscription_id in (select x.id from public.subscriptions x where x.shop_id='$LOJA') and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.valores_do_uso_do_clube where subscription_id in (select x.id from public.subscriptions x where x.shop_id='$LOJA') and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.periodos_do_clube where subscription_id in (select x.id from public.subscriptions x where x.shop_id='$LOJA') and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.brizu_contagens_do_caixa where sessao_id in (select x.id from public.cash_register_sessions x where x.shop_id='$LOJA') and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.finance_entries where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.finance_categories where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.cash_register_sessions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointment_status_history where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointments where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.subscriptions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.subscription_plans where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$RECEP') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar clube-com-beneficios-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: clube com benefícios concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta clube-com-beneficios-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: clube com benefícios concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('clube-com-beneficios-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: um plano de R$ 90,01 com um corte, e dois cortes marcados (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-clube-dona@teste.invalid'), ('$RECEP', 'conc-clube-recepcao@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Clube', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$RECEP', 'reception');
INSERT INTO public.professionals (id, shop_id, name, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', 0);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550034');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 80, 30);
INSERT INTO public.subscription_plans (id, shop_id, name, price_cents, billing_cycle, active, benefits)
VALUES ('$PLANO', '$LOJA', 'Um corte', 9001, 'monthly', true, jsonb_build_array(jsonb_build_object('service_id', '$SV', 'servico', 'Corte', 'quantidade', 1)));
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
SELECT v.id::uuid, '$LOJA', '$F1', '$CLI', '$SV', d.dia + v.h * interval '1 hour', d.dia + (v.h + 0.5) * interval '1 hour', 'confirmed', 80
  FROM (VALUES ('$A1', 10), ('$A2', 11)) v(id, h)
 CROSS JOIN (SELECT date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo' AS dia) d;
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
incluir() { echo "SELECT coalesce(r ->> 'code', 'ok') FROM public.brizu_incluir_no_clube('$LOJA', '$CLI', '$PLANO', 'pix', '$1') r"; }
receber() { echo "SELECT coalesce(r ->> 'code', 'ok') FROM public.brizu_receber_clube('$CLUBE', '${2:-pix}', '$PAGO_ATE', '$1') r"; }
# o relógio não anda na prova: andam os períodos pagos, para o último vencer daqui a poucos dias
vencendo() {
  $DB -q -c "UPDATE public.subscriptions SET ancora = ancora - 28 WHERE id = '$CLUBE';
    UPDATE private.periodos_do_clube p SET inicio = p.inicio - 28, fim = p.fim - 28 WHERE p.subscription_id = '$CLUBE'"
  PAGO_ATE=$($DB -c "select private.brizu_clube_pago_ate('$CLUBE')")
}
# receitas do clube, devoluções e períodos pagos
dinheiro() { $DB -c "select (select count(*) from public.finance_entries where shop_id = '$LOJA' and kind = 'income') || ' '
  || (select count(*) from public.finance_entries where shop_id = '$LOJA' and kind = 'expense') || ' '
  || (select count(*) from private.periodos_do_clube p join public.subscriptions s on s.id = p.subscription_id where s.shop_id = '$LOJA')"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. duas pessoas incluindo o mesmo cliente ─────────────────────────────────
segurar "$COMO_DONA" "($(incluir "$P1"))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(incluir "$P2");" "incluir duas vezes"
V=$(dinheiro)
[ "$RA/$R/$V" = "ok/JA_PARTICIPA/1 0 1" ] || { echo "FALHOU (incluir duas vezes): veio '$RA/$R/$V'"; exit 1; }
echo "  ok: incluir duas vezes (a segunda esperou ${ESPEROU} ms; uma assinatura, uma receita)"
CLUBE=$($DB -c "select id from public.subscriptions where shop_id = '$LOJA'")

# ── 2. dois atendimentos e um benefício ───────────────────────────────────────
# o segundo conclui pelo estado: a rotina da conclusão já faz fila por serviço, e esconderia a falta da trava da assinatura
segurar "$SERVIDOR" "(SELECT (SELECT c.idempotent_hit FROM public.complete_appointment_with_consumption('$A1', '$DONA') c)::text)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "WITH u AS (UPDATE public.appointments SET status = 'completed' WHERE id = '$A2' RETURNING 1) SELECT count(*)::text FROM u;" "último benefício"
V=$($DB -c "select string_agg(a.status || ':' || trim_scale(a.price), ' ' order by a.starts_at) || ' '
  || (select count(*) from private.usos_do_clube where subscription_id = '$CLUBE') from public.appointments a where a.shop_id = '$LOJA'")
[ "$V" = "completed:0 completed:80 1" ] || { echo "FALHOU (último benefício): veio '$V'"; exit 1; }
echo "  ok: último benefício (o segundo esperou ${ESPEROU} ms e foi cobrado; um uso só)"

# ── 3. duas pessoas marcando "recebi" ─────────────────────────────────────────
vencendo
ANTES=$(dinheiro)
segurar "$COMO_DONA" "($(receber "$P3"))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(receber "$P4");" "recebi duas vezes"
V=$(dinheiro)
[ "$RA/$R/$ANTES/$V" = "ok/JA_RECEBIDO/2 0 1/3 0 2" ] || { echo "FALHOU (recebi duas vezes): veio '$RA/$R/$ANTES/$V'"; exit 1; }
echo "  ok: recebi duas vezes (a segunda esperou ${ESPEROU} ms; um período, uma receita)"

# ── 4. o caixa passa de turno no meio do "recebi" em dinheiro ──────────────────
vencendo
CAIXA=$(printf "%s\nSELECT r ->> 'id' FROM public.brizu_abrir_caixa('%s', 1000) r;\n" "$COMO_DONA" "$LOJA" | $DB -q | tail -1)
segurar "$COMO_DONA" "(SELECT coalesce(r ->> 'code', 'ok') FROM public.brizu_passar_o_caixa('$CAIXA', 1000, '$RECEP', 'prova') r)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(receber "$P7" cash);" "passar o turno e receber"
V=$($DB -c "select (f.cash_session_id = c.id) || ' ' || (c.id <> '$CAIXA') from public.finance_entries f, public.cash_register_sessions c
  where f.clube_periodo_id = '$P7' and c.shop_id = '$LOJA' and c.status = 'open'")
[ "$RA/$R/$V" = "ok/ok/true true" ] || { echo "FALHOU (passar o turno e receber): veio '$RA/$R/$V'"; exit 1; }
echo "  ok: passar o turno e receber (esperou ${ESPEROU} ms; o dinheiro entrou no caixa novo)"

# ── 5. encerrar com devolução e "recebi" ──────────────────────────────────────
PAGO_ATE=$($DB -c "select private.brizu_clube_pago_ate('$CLUBE')")
segurar "$COMO_DONA" "(SELECT coalesce(r ->> 'code', 'ok') FROM public.brizu_encerrar_clube('$CLUBE', true, 9001, 'pix', 'pediu para sair', '$P5') r)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(receber "$P6");" "encerrar e receber"
V=$(dinheiro)
[ "$RA/$R/$V" = "ok/ENCERRADO/4 1 3" ] || { echo "FALHOU (encerrar e receber): veio '$RA/$R/$V'"; exit 1; }
echo "  ok: encerrar e receber (a segunda esperou ${ESPEROU} ms; devolvido uma vez, nada recebido depois do fim)"

OK=1
