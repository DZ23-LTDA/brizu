#!/bin/sh
# Concorrência REAL do atendimento sem comissão (migração 20261124003516), com duas conexões:
#   1. o profissional pede duas vezes: a segunda ESPERA e lê que já há um pedido em aberto;
#   2. a dona cria a comissão pedida duas vezes: a segunda ESPERA e lê que o pedido já foi respondido;
#   3. criar segura; desfazer a conclusão ESPERA e cancela a comissão que acabou de nascer;
#   4. desfazer segura; criar ESPERA e recusa, porque o pedido se encerrou: não nasce comissão.
# Rodar: sh tests/sql/atendimento-sem-comissao-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-sem-comissao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000035161
LOJA=00000000-0000-4000-8000-000000035164
F1=00000000-0000-4000-8000-000000035165
CLI=00000000-0000-4000-8000-000000035166
CP=00000000-0000-4000-8000-000000035167
A1=00000000-0000-4000-8000-000000035168
A2=00000000-0000-4000-8000-000000035169
SV=00000000-0000-4000-8000-000000035170
PRO=00000000-0000-4000-8000-000000035171
SLUG=conc-sem-comissao-teste
EMAILS="'conc-sem-comissao-dona@teste.invalid', 'conc-sem-comissao-pro@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-sem-comissao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from public.appointments where shop_id='$LOJA')
  + (select count(*) from public.client_packages where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA', '$PRO') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA', '$PRO') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from private.brizu_questionamentos_de_comissao where commission_id in (select id from public.commissions where shop_id='$LOJA');
    delete from private.brizu_pedidos_de_comissao where appointment_id in ('$A1', '$A2');
    delete from public.shop_members where shop_id='$LOJA' and user_id='$PRO';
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
    delete from auth.users where id in ('$DONA', '$PRO') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar atendimento-sem-comissao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: atendimento sem comissão concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta atendimento-sem-comissao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: atendimento sem comissão concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('atendimento-sem-comissao-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: um pacote de R$ 100,00 em 2 sessões já atendidas, sem comissão (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-sem-comissao-dona@teste.invalid'), ('$PRO', 'conc-sem-comissao-pro@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Sem Comissão', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$PRO', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', '$PRO', true, 40);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550035');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 80, 30);
WITH p AS (INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids) VALUES ('$LOJA', 'Dois', 2, ARRAY['$SV'::uuid]) RETURNING id)
INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
SELECT '$CP', '$LOJA', '$CLI', p.id, 2, 2, 10000 FROM p;
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
SELECT v.id::uuid, '$LOJA', '$F1', '$CLI', '$SV', now() - v.h * interval '1 hour', now() - (v.h - 0.5) * interval '1 hour', 'completed', 0
  FROM (VALUES ('$A1', 1), ('$A2', 2)) v(id, h);
INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
SELECT a.id, a.shop_id, 'pacote', a.status, a.status, 'equipe', jsonb_build_object('client_package_id', '$CP')
  FROM public.appointments a WHERE a.shop_id = '$LOJA';
INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id, professional_id)
VALUES ('$CP', 1, '$A1', '$F1'), ('$CP', 2, '$A2', '$F1');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
como() { echo "SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null"; }
COMO_DONA=$(como "$DONA")
COMO_PRO=$(como "$PRO")
pedir() { echo "SELECT coalesce(public.brizu_pedir_comissao('$1') ->> 'code', 'ok')"; }
criar() { echo "SELECT coalesce(public.brizu_responder_pedido_de_comissao($1, 'conferido', 2000) ->> 'code', 'ok')"; }
desfazer() { echo "WITH u AS (UPDATE public.appointments SET status = 'confirmed' WHERE id = '$1' RETURNING 1) SELECT count(*)::text FROM u"; }
aberto() { $DB -c "select id from private.brizu_pedidos_de_comissao where appointment_id = '$1' and situacao = 'aberto'"; }
comissoes() { $DB -c "select coalesce(string_agg(status || ':' || trim_scale(amount), ' '), 'nenhuma') from public.commissions where appointment_id = '$1'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"
NO_MEIO_EXIGE_SUCESSO=1

# ── 1. dois pedidos do mesmo atendimento ──────────────────────────────────────
segurar "$COMO_PRO" "($(pedir "$A1"))"
no_meio "$COMO_PRO" "$(pedir "$A1");" "dois pedidos"
[ "$RA $R" = "ok ja_aberto" ] || { echo "FALHOU (dois pedidos): veio '$RA' e '$R'"; exit 1; }
echo "  ok: dois pedidos (o segundo esperou ${ESPEROU} ms; um pedido só)"

# ── 2. duas respostas ao mesmo pedido ─────────────────────────────────────────
P1=$(aberto "$A1")
segurar "$COMO_DONA" "($(criar "$P1"))"
no_meio "$COMO_DONA" "$(criar "$P1");" "duas respostas"
V=$(comissoes "$A1")
[ "$RA $R $V" = "ok ja_respondido pending:20" ] || { echo "FALHOU (duas respostas): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: duas respostas (a segunda esperou ${ESPEROU} ms; uma comissão só)"

# ── 3. criar segura; desfazer a conclusão espera ──────────────────────────────
$DB -c "delete from private.brizu_questionamentos_de_comissao where commission_id in (select id from public.commissions where shop_id = '$LOJA');
  delete from private.brizu_pedidos_de_comissao where appointment_id = '$A1'; delete from public.commissions where shop_id = '$LOJA'" >/dev/null
$DB -c "INSERT INTO private.brizu_pedidos_de_comissao (appointment_id, professional_id) VALUES ('$A1', '$F1'), ('$A2', '$F1')" >/dev/null
P1=$(aberto "$A1")
segurar "$COMO_DONA" "($(criar "$P1"))"
no_meio "$SERVIDOR" "$(desfazer "$A1");" "criar e desfazer"
V=$(comissoes "$A1")
[ "$RA $R $V" = "ok 1 canceled:20" ] || { echo "FALHOU (criar e desfazer): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: criar e desfazer (desfazer esperou ${ESPEROU} ms; a comissão saiu com o atendimento)"

# ── 4. desfazer segura; criar espera ──────────────────────────────────────────
P2=$(aberto "$A2")
segurar "$SERVIDOR" "$(desfazer "$A2")" instrucao
no_meio "$COMO_DONA" "$(criar "$P2");" "desfazer e criar"
V=$(comissoes "$A2")
[ "$R $V" = "ja_respondido nenhuma" ] || { echo "FALHOU (desfazer e criar): veio '$R' e '$V'"; exit 1; }
echo "  ok: desfazer e criar (criar esperou ${ESPEROU} ms; nenhuma comissão nasceu)"

OK=1
