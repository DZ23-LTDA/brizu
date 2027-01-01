#!/bin/sh
# Concorrência REAL da comissão de atendimento desfeito (migração 20261124003532; pagar é a 003555), com duas conexões:
#   1. pagar segura; desfazer ESPERA e marca a paga em vez de cancelar;
#   2. desfazer segura; pagar ESPERA e é recusado: a comissão foi cancelada;
#   3. corrigir uma paga, com diferença por pagar, segura; desfazer ESPERA, sem impasse, e a diferença nova sai junto.
# Rodar: sh tests/sql/comissao-de-atendimento-desfeito-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-comissao-desfeita
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000035321
LOJA=00000000-0000-4000-8000-000000035324
F1=00000000-0000-4000-8000-000000035325
CLI=00000000-0000-4000-8000-000000035326
A3=00000000-0000-4000-8000-000000035327
A1=00000000-0000-4000-8000-000000035328
A2=00000000-0000-4000-8000-000000035329
SV=00000000-0000-4000-8000-000000035330
PRO=00000000-0000-4000-8000-000000035331
SLUG=conc-comissao-desfeita-teste
EMAILS="'conc-comissao-desfeita-dona@teste.invalid', 'conc-comissao-desfeita-pro@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-comissao-desfeita-[0-9a-f]{12}(-|\$)'"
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
    delete from private.brizu_questionamentos_de_comissao where commission_id in (select id from public.commissions where shop_id='$LOJA');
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
  trinco_limpar comissao-de-atendimento-desfeito-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: comissão de atendimento desfeito concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta comissao-de-atendimento-desfeito-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: comissão de atendimento desfeito concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('comissao-de-atendimento-desfeito-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: três atendimentos de R$ 50 concluídos, com 40% de comissão. A do terceiro já foi paga e tem uma diferença
# por pagar, com id MENOR que o dela: é o que faria impasse se cada rotina travasse numa ordem
C1=00000000-0000-4000-8000-000000035341
C2=00000000-0000-4000-8000-000000035342
C3=00000000-0000-4000-8000-000000035344
D3=00000000-0000-4000-8000-000000035343
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-comissao-desfeita-dona@teste.invalid'), ('$PRO', 'conc-comissao-desfeita-pro@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Comissão Desfeita', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$PRO', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', '$PRO', true, 40);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550036');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 50, 30);
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
SELECT v.id::uuid, '$LOJA', '$F1', '$CLI', '$SV', now() - v.h * interval '1 hour', now() - (v.h - 0.5) * interval '1 hour', 'completed', 50
  FROM (VALUES ('$A1', 1), ('$A2', 2), ('$A3', 3)) v(id, h);
INSERT INTO public.commissions (id, shop_id, professional_id, appointment_id, amount, status, paid_at)
VALUES ('$C1', '$LOJA', '$F1', '$A1', 20, 'pending', NULL), ('$C2', '$LOJA', '$F1', '$A2', 20, 'pending', NULL),
       ('$C3', '$LOJA', '$F1', '$A3', 20, 'paid', now());
INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, diferenca_de) VALUES ('$D3', '$LOJA', '$F1', 5, 'pending', '$C3');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
# a comissão de cada atendimento é de R$ 20
pagar() { echo "SELECT public.brizu_pagar_comissoes('$LOJA', '$F1', 1, 2000, 0, gen_random_uuid(), 0, 'pix', NULL, ARRAY['$1']::uuid[]) ->> 'ok'"; }
desfazer() { echo "WITH u AS (UPDATE public.appointments SET status = 'confirmed' WHERE id = '$1' RETURNING 1) SELECT count(*)::text FROM u"; }
# "situação valor motivo marcada", a comissão e as diferenças
comissoes() { $DB -c "select string_agg(concat_ws(' ', status, trim_scale(amount), motivo_do_cancelamento, case when desfeita_em is not null then 'marcada' end), ', ' order by amount)
  from public.commissions where appointment_id = '$1' or diferenca_de = '$2'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. pagar segura; desfazer espera ──────────────────────────────────────────
segurar "$COMO_DONA" "($(pagar "$C1"))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(desfazer "$A1");" "pagar e desfazer"
V=$(comissoes "$A1" "$C1")
[ "$RA $R $V" = "true 1 paid 20 marcada" ] || { echo "FALHOU (pagar e desfazer): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: pagar e desfazer (desfazer esperou ${ESPEROU} ms; a paga ficou paga e marcada)"

# ── 2. desfazer segura; pagar espera e é recusado ─────────────────────────────
segurar "$SERVIDOR" "$(desfazer "$A2")" instrucao
NO_MEIO_EXIGE_SUCESSO=0 no_meio "$COMO_DONA" "$(pagar "$C2");" "desfazer e pagar"
V=$(comissoes "$A2" "$C2")
[ "$RCB" != "0" ] && printf '%s\n' "$TUDO" | grep -q 'ERROR:  comissoes_mudaram' \
  || { echo "FALHOU (desfazer e pagar): o pagamento devia ser recusado, veio '$R'"; exit 1; }
[ "$V" = "canceled 20 atendimento_desfeito" ] || { echo "FALHOU (desfazer e pagar): veio '$V'"; exit 1; }
echo "  ok: desfazer e pagar (pagar esperou ${ESPEROU} ms e foi recusado)"

# ── 3. corrigir segura; desfazer espera, sem impasse ──────────────────────────
segurar "$COMO_DONA" "(SELECT public.brizu_corrigir_comissao('$C3', 2800, 'conferido') ->> 'ok')"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(desfazer "$A3");" "corrigir e desfazer"
V=$(comissoes "$A3" "$C3")
[ "$RA $R $V" = "true 1 canceled 3 atendimento_desfeito marcada, canceled 5 atendimento_desfeito marcada, paid 20 marcada" ] \
  || { echo "FALHOU (corrigir e desfazer): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: corrigir e desfazer (desfazer esperou ${ESPEROU} ms; a diferença nova saiu junto)"

OK=1
