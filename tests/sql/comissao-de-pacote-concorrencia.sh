#!/bin/sh
# Concorrência REAL da comissão por sessão de pacote (migração 20261124003179), com duas conexões:
#   1. duas conclusões do MESMO pacote: a segunda ESPERA e recebe outro número; só uma leva o resto dos centavos;
#   2. o pagamento segura; desfazer a conclusão ESPERA e, em vez de cancelar, marca a comissão paga.
#   3. a mesma baixa de "Usar sessão" enviada duas vezes (20261124003183): a segunda ESPERA e não gasta outra sessão.
#   4. a baixa sem comissão segura; excluir quem atendeu ESPERA e é recusado, com a sessão no nome da pessoa.
# Rodar: sh tests/sql/comissao-de-pacote-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-sessao-pacote
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000031791
LOJA=00000000-0000-4000-8000-000000031794
F1=00000000-0000-4000-8000-000000031795
CLI=00000000-0000-4000-8000-000000031796
CP=00000000-0000-4000-8000-000000031797
A1=00000000-0000-4000-8000-000000031798
A2=00000000-0000-4000-8000-000000031799
SV=00000000-0000-4000-8000-000000031800
F2=00000000-0000-4000-8000-000000031801
SLUG=conc-sessao-pacote-teste
EMAILS="'conc-sessao-pacote-dona@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-sessao-pacote-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from public.client_packages where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.sessoes_atendidas_do_pacote where client_package_id='$CP';
    delete from public.appointment_status_history where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointments where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.client_packages where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.service_packages where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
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
  trinco_limpar comissao-de-pacote-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: comissão de pacote concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta comissao-de-pacote-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: comissão de pacote concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('comissao-de-pacote-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: um pacote de R$ 100,01 em 2 sessões, com as duas marcadas (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-sessao-pacote-dona@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Sessão', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.professionals (id, shop_id, name, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', 100), ('$F2', '$LOJA', 'Bia', 0);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550031');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 80, 30);
WITH p AS (INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids) VALUES ('$LOJA', 'Dois', 2, ARRAY['$SV'::uuid]) RETURNING id)
INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
SELECT '$CP', '$LOJA', '$CLI', p.id, 2, 2, 10001 FROM p;
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
SELECT v.id::uuid, '$LOJA', '$F1', '$CLI', '$SV', now() + v.h * interval '1 hour', now() + (v.h + 0.5) * interval '1 hour', 'confirmed', 0
  FROM (VALUES ('$A1', 1), ('$A2', 2)) v(id, h);
INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
SELECT a.id, a.shop_id, 'pacote', a.status, a.status, 'equipe', jsonb_build_object('client_package_id', '$CP')
  FROM public.appointments a WHERE a.shop_id = '$LOJA';
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
concluir() { echo "SELECT (SELECT c.idempotent_hit FROM public.complete_appointment_with_consumption('$1', '$DONA') c)::text"; }
comissoes() { $DB -c "select string_agg(concat_ws(':', sessao_do_pacote, base_centavos, status, desfeita_em is not null), ' ' order by sessao_do_pacote) from public.commissions where shop_id = '$LOJA'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. duas conclusões do mesmo pacote ────────────────────────────────────────
segurar "$SERVIDOR" "($(concluir "$A1"))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(concluir "$A2");" "duas conclusões"
V=$(comissoes)
[ "$V" = "1:5000:pending:f 2:5001:pending:f" ] || { echo "FALHOU (duas conclusões): veio '$V'"; exit 1; }
echo "  ok: duas conclusões (a segunda esperou ${ESPEROU} ms; números 1 e 2, um centavo só na última)"

# ── 2. pagar segura; desfazer a conclusão espera ──────────────────────────────
C1=$($DB -c "select id from public.commissions where appointment_id = '$A1'")
segurar "$COMO_DONA" "(SELECT public.brizu_pagar_comissoes('$LOJA', '$F1', 1, 5000, 0, gen_random_uuid(), 0, 'pix', NULL, ARRAY['$C1']::uuid[])::text)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "WITH u AS (UPDATE public.appointments SET status = 'confirmed' WHERE id = '$A1' RETURNING 1) SELECT count(*)::text FROM u;" "pagar e desfazer"
V=$(comissoes)
[ "$V" = "1:5000:paid:t 2:5001:pending:f" ] || { echo "FALHOU (pagar e desfazer): veio '$V'"; exit 1; }
echo "  ok: pagar e desfazer (esperou ${ESPEROU} ms; a paga ficou paga e marcada)"

# ── 3. a mesma baixa, enviada duas vezes ──────────────────────────────────────
$DB -c "update public.client_packages set total_sessions = 4, status = 'active' where id = '$CP'" >/dev/null
USAR="SELECT (SELECT u.ok || ' ' || u.sessions_left || ' ' || u.ja_usada FROM public.brizu_usar_sessao_do_pacote('$CP', '$A1') u)"
segurar "$COMO_DONA" "($USAR)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$USAR;" "baixa repetida"
[ "$R" = "true 1 true" ] || { echo "FALHOU (baixa repetida): a segunda devia dizer que já tinha entrado, veio '$R'"; exit 1; }
V=$($DB -c "select sessions_used from public.client_packages where id = '$CP'")
[ "$V" = "3" ] || { echo "FALHOU (baixa repetida): sessões usadas '$V'"; exit 1; }
echo "  ok: baixa repetida (a segunda esperou ${ESPEROU} ms; uma sessão só)"

# ── 4. sessão sem comissão e exclusão de quem atendeu ─────────────────────────
segurar "$COMO_DONA" "(SELECT (SELECT u.ok FROM public.brizu_usar_sessao_do_pacote('$CP', '$A2', '$F2', '$SV') u)::text)"
no_meio "" "DELETE FROM public.professionals WHERE id = '$F2';" "excluir quem atendeu"
[ "$RA" = "true" ] || { echo "FALHOU (excluir quem atendeu): a baixa não passou ('$RA')"; exit 1; }
[ "$RCB" != "0" ] && printf '%s\n' "$TUDO" | grep -q 'tem sessões de pacote no histórico' \
  || { echo "FALHOU (excluir quem atendeu): a exclusão devia ser recusada, veio '$R'"; exit 1; }
V=$($DB -c "select (select count(*) from private.sessoes_atendidas_do_pacote where client_package_id = '$CP' and professional_id = '$F2')
  || ' ' || (select count(*) from public.commissions where professional_id = '$F2')")
[ "$V" = "1 0" ] || { echo "FALHOU (excluir quem atendeu): sessões e comissões '$V'"; exit 1; }
echo "  ok: excluir quem atendeu (esperou ${ESPEROU} ms e foi recusado; a sessão ficou, sem comissão)"

OK=1
