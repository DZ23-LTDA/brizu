#!/bin/sh
# Concorrência REAL do "Desfazer conclusão" (migração 20261124003540), com duas conexões:
#   1. fechar a comanda segura; desfazer ESPERA e é recusado;
#   2. desfazer segura; fechar a comanda ESPERA e a receita fica uma só, a da comanda;
#   3. pagar a comissão segura; desfazer ESPERA e é recusado;
#   4. desfazer segura; pagar ESPERA e é recusado;
#   5. dois toques: o segundo ESPERA e responde "já desfeita", sem tirar nada de novo;
#   6. desfazer segura; concluir de novo ESPERA e fica uma conclusão só;
#   7. gastar os pontos segura; desfazer ESPERA e é recusado;
#   8. desfazer segura; resgatar uma recompensa ESPERA e é recusado, sem resgate e sem saldo negativo.
# Rodar: sh tests/sql/desfazer-conclusao-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-desfazer-conclusao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000354021
LOJA=00000000-0000-4000-8000-000000354024
F1=00000000-0000-4000-8000-000000354025
CLI=00000000-0000-4000-8000-000000354026
SV=00000000-0000-4000-8000-000000354030
PRO=00000000-0000-4000-8000-000000354031
CR=00000000-0000-4000-8000-000000354032
RW=00000000-0000-4000-8000-000000354033
# o atendimento e a comanda do caso N
at() { echo "00000000-0000-4000-8000-00000035405$1"; }
cm() { echo "00000000-0000-4000-8000-00000035406$1"; }
SLUG=conc-desfazer-conclusao-teste
EMAILS="'conc-desfazer-conclusao-dona@teste.invalid', 'conc-desfazer-conclusao-pro@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-desfazer-conclusao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA', '$PRO') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA', '$PRO') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.brizu_historico_do_livro where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.finance_entries where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.finance_categories where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comanda_items where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comandas where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.loyalty_redemptions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.loyalty_rewards where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.loyalty_transactions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.loyalty_accounts where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.stock_movements where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.actual_consumptions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointment_consumption_runs where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.service_consumption_templates where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.products where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.outbox_events where tenant_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.domain_events where tenant_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and user_id='$PRO';
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointment_status_history where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointments where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA', '$PRO') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar desfazer-conclusao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: desfazer conclusão concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta desfazer-conclusao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: desfazer conclusão concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('desfazer-conclusao-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: oito atendimentos de R$ 50, concluídos pelo caminho do servidor. Os casos 1 e 2 têm comanda aberta
ITENS=""
for N in 1 2 3 4 5 6 7 8; do ITENS="$ITENS${ITENS:+, }('$(at $N)', $N)"; done
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-desfazer-conclusao-dona@teste.invalid'), ('$PRO', 'conc-desfazer-conclusao-pro@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Desfazer Conclusão', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$PRO', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', '$PRO', true, 40);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955553541');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 50, 30);
INSERT INTO public.products (id, shop_id, name, stock_qty) VALUES ('$CR', '$LOJA', 'Creme', 100);
INSERT INTO public.loyalty_rewards (id, shop_id, name, kind, cost_points, active) VALUES ('$RW', '$LOJA', 'Brinde', 'product', 50, true);
INSERT INTO public.service_consumption_templates (shop_id, service_id, product_id, expected_quantity, unit, active) VALUES ('$LOJA', '$SV', '$CR', 2, 'ml', true);
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
SELECT v.id::uuid, '$LOJA', '$F1', '$CLI', '$SV', now() - v.h * interval '1 hour', now() - (v.h - 0.5) * interval '1 hour', 'confirmed', 50
  FROM (VALUES $ITENS) v(id, h);
SET session_replication_role = origin;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
SELECT public.complete_appointment_with_consumption(v.id::uuid, '$DONA') FROM (VALUES $ITENS) v(id, h) ORDER BY h;
SET session_replication_role = replica;
INSERT INTO public.comandas (id, shop_id, client_id, appointment_id, status)
VALUES ('$(cm 1)', '$LOJA', '$CLI', '$(at 1)', 'open'), ('$(cm 2)', '$LOJA', '$CLI', '$(at 2)', 'open');
INSERT INTO public.comanda_items (shop_id, comanda_id, kind, name, quantity, unit_price_cents, total_cents, service_id)
VALUES ('$LOJA', '$(cm 1)', 'service', 'Corte', 1, 5000, 5000, '$SV'), ('$LOJA', '$(cm 2)', 'service', 'Corte', 1, 5000, 5000, '$SV');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
comissao() { $DB -c "select id from public.commissions where appointment_id = '$(at "$1")'"; }
# a comissão de cada atendimento é de R$ 20
pagar() { echo "SELECT public.brizu_pagar_comissoes('$LOJA', '$F1', 1, 2000, 0, gen_random_uuid(), 0, 'pix', NULL, ARRAY['$1']::uuid[]) ->> 'ok'"; }
desfazer() { echo "SELECT coalesce(r ->> 'code', 'ja_desfeita=' || (r ->> 'ja_desfeita')) FROM public.brizu_desfazer_conclusao('$(at "$1")', 'engano') r"; }
fechar() { echo "SELECT coalesce(f.reason, 'fechada') FROM public.dz23_close_comanda('$LOJA', '$(cm "$1")', 'pix', 0, NULL, '$DONA', 0) f"; }
concluir() { echo "SELECT c.idempotent_hit::text FROM public.complete_appointment_with_consumption('$(at "$1")', '$PRO') c"; }
# "situação receitas comissão consumos pontos-do-atendimento"
retrato() { $DB -c "select concat_ws(' ', a.status,
    (select coalesce(string_agg(f.amount_cents::text, '+'), '0') from public.finance_entries f
      where f.kind = 'income' and (f.appointment_id = a.id or f.comanda_id in (select k.id from public.comandas k where k.appointment_id = a.id))),
    (select c.status from public.commissions c where c.appointment_id = a.id),
    (select count(*) from public.actual_consumptions c where c.appointment_id = a.id),
    (select sum(t.points_delta) from public.loyalty_transactions t where t.appointment_id = a.id))
  from public.appointments a where a.id = '$(at "$1")'"; }
conferir() { [ "$2" = "$3" ] || { echo "FALHOU ($1): veio '$2', esperado '$3'"; exit 1; }; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. fechar a comanda segura; desfazer espera e é recusado ──────────────────
segurar "$SERVIDOR" "($(fechar 1))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(desfazer 1);" "fechar e desfazer"
conferir "fechar e desfazer" "$RA $R $(retrato 1)" "fechada COMANDA_FECHADA completed 5000 pending 1 50"
echo "  ok: fechar e desfazer (desfazer esperou ${ESPEROU} ms e foi recusado)"

# ── 2. desfazer segura; fechar espera, e a receita é uma só ───────────────────
segurar "$COMO_DONA" "($(desfazer 2))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(fechar 2);" "desfazer e fechar"
conferir "desfazer e fechar" "$RA $R $(retrato 2)" "ja_desfeita=false fechada confirmed 5000 canceled 0 0"
$DB -c "select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false); $(concluir 2)" >/dev/null
conferir "concluir depois da comanda" "$(retrato 2)" "completed 5000 pending 1 50"
echo "  ok: desfazer e fechar (fechar esperou ${ESPEROU} ms; concluir depois não dobrou a receita)"

# ── 3. pagar segura; desfazer espera e é recusado ─────────────────────────────
segurar "$COMO_DONA" "($(pagar "$(comissao 3)"))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(desfazer 3);" "pagar e desfazer"
conferir "pagar e desfazer" "$RA $R $(retrato 3)" "true COMISSAO_PAGA completed 5000 paid 1 50"
echo "  ok: pagar e desfazer (desfazer esperou ${ESPEROU} ms e foi recusado)"

# ── 4. desfazer segura; pagar espera e é recusado ─────────────────────────────
C4=$(comissao 4)
segurar "$COMO_DONA" "($(desfazer 4))"
NO_MEIO_EXIGE_SUCESSO=0 no_meio "$COMO_DONA" "$(pagar "$C4");" "desfazer e pagar"
[ "$RCB" != "0" ] && printf '%s\n' "$TUDO" | grep -q 'ERROR:  comissoes_mudaram' \
  || { echo "FALHOU (desfazer e pagar): o pagamento devia ser recusado, veio '$R'"; exit 1; }
conferir "desfazer e pagar" "$(retrato 4)" "confirmed 0 canceled 0 0"
echo "  ok: desfazer e pagar (pagar esperou ${ESPEROU} ms e foi recusado)"

# ── 5. dois toques ────────────────────────────────────────────────────────────
segurar "$COMO_DONA" "($(desfazer 5))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(desfazer 5);" "dois toques"
conferir "dois toques" "$RA $R $(retrato 5)" "ja_desfeita=false ja_desfeita=true confirmed 0 canceled 0 0"
echo "  ok: dois toques (o segundo esperou ${ESPEROU} ms e não tirou nada)"

# ── 6. desfazer segura; concluir de novo espera ───────────────────────────────
segurar "$COMO_DONA" "($(desfazer 6))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(concluir 6);" "desfazer e concluir"
conferir "desfazer e concluir" "$RA $R $(retrato 6)" "ja_desfeita=false false completed 5000 pending 1 50"
echo "  ok: desfazer e concluir (concluir esperou ${ESPEROU} ms; ficou uma conclusão só)"

# ── 7. gastar os pontos segura; desfazer espera e é recusado ──────────────────
segurar "$SERVIDOR" "INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, reason)
  SELECT '$LOJA', '$CLI', 'redeem_points', 49 - l.points, 'prova' FROM public.loyalty_accounts l WHERE l.client_id = '$CLI'" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(desfazer 7);" "gastar e desfazer"
conferir "gastar e desfazer" "$R $(retrato 7)" "PONTOS_USADOS completed 5000 pending 1 50"
echo "  ok: gastar e desfazer (desfazer esperou ${ESPEROU} ms e foi recusado)"

# ── 8. desfazer segura; resgatar espera e é recusado ──────────────────────────
$DB -c "update public.loyalty_accounts set points = 50 where client_id = '$CLI'" >/dev/null
segurar "$COMO_DONA" "($(desfazer 8))"
NO_MEIO_EXIGE_SUCESSO=0 no_meio "$SERVIDOR" "SELECT r.o_redemption_id FROM public.redeem_reward_safe('$LOJA', '$CLI', '$RW', NULL, NULL, '$DONA', 'conc-3540-resgate') r;" "desfazer e resgatar"
[ "$RCB" != "0" ] && printf '%s\n' "$TUDO" | grep -q 'saldo insuficiente' \
  || { echo "FALHOU (desfazer e resgatar): o resgate devia ser recusado por saldo, veio '$R'"; exit 1; }
conferir "desfazer e resgatar" "$RA $(retrato 8) $($DB -c "select points || ' ' || (select count(*) from public.loyalty_redemptions where shop_id = '$LOJA')
  from public.loyalty_accounts where client_id = '$CLI'")" "ja_desfeita=false confirmed 0 canceled 0 0 0 0"
echo "  ok: desfazer e resgatar (resgatar esperou ${ESPEROU} ms e foi recusado)"

# saíram e voltaram: 8 conclusões, 5 desfeitas (2, 4, 5, 6 e 8) e 2 refeitas (2 e 6), de 2 ml cada
conferir "estoque no fim" "$($DB -c "select trim_scale(stock_qty) from public.products where id = '$CR'")" "90"

OK=1
