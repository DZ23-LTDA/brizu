#!/bin/sh
# Concluir a exclusão da conta de quem atendia, ao mesmo tempo que a equipe mexe na agenda (migração 20261124003521):
#   1. a gestão passa o horário para outro profissional e ainda não confirmou: a conclusão ESPERA, e o horário
#      remanejado NÃO cai;
#   2. a conclusão segura: quem marca um horário novo com a pessoa ESPERA, e é recusado (profissional_saiu);
#   3. duas conclusões do mesmo pedido: a segunda ESPERA e não repete nada (um aviso só por horário).
# Rodar: sh tests/sql/dados-de-quem-saiu-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-quem-saiu
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000352101
ADM=00000000-0000-4000-8000-000000352102
PROF=00000000-0000-4000-8000-000000352103
LOJA=00000000-0000-4000-8000-000000352104
F1=00000000-0000-4000-8000-000000352105
F2=00000000-0000-4000-8000-000000352106
AG1=00000000-0000-4000-8000-000000352107
CLI=00000000-0000-4000-8000-000000352108
PED=00000000-0000-4000-8000-000000352109
SERV=00000000-0000-4000-8000-000000352110
SLUG=conc-quem-saiu-teste
EMAILS="'conc-saiu-dona@teste.invalid','conc-saiu-adm@teste.invalid','conc-quem-saiu@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-quem-saiu-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from public.account_deletion_requests where id='$PED')
  + (select count(*) from public.outbox_events where tenant_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where tenant_id='$LOJA';
    delete from public.platform_audit_log where metadata ->> 'pedido_id' = '$PED';
    delete from public.account_deletion_requests where id='$PED';
    SET session_replication_role = replica;
    delete from private.brizu_cancelados_na_saida where appointment_id in (select id from public.appointments where shop_id='$LOJA');
    delete from private.brizu_nomes_de_quem_saiu where shop_id='$LOJA';
    delete from private.brizu_saidas_da_ficha where professional_id in ('$F1','$F2');
    delete from public.appointment_status_history where shop_id='$LOJA';
    delete from public.appointments where shop_id='$LOJA';
    delete from public.clients where shop_id='$LOJA';
    delete from public.services where shop_id='$LOJA';
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$ADM','$PROF') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar dados-de-quem-saiu-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: dados de quem saiu concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta dados-de-quem-saiu-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: dados de quem saiu concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('dados-de-quem-saiu-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova, com a ficha 1 de quem pediu para sair há 16 dias (gatilhos desligados só nesta conexão)
montar() {
  apagar_sobras || { echo "FALHOU: não consegui limpar antes de montar"; exit 1; }
  R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-saiu-dona@teste.invalid', now()),
  ('$ADM', 'conc-saiu-adm@teste.invalid', now()), ('$PROF', 'conc-quem-saiu@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Saída', '$SLUG', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$PROF', 'professional');
INSERT INTO public.professionals (id, shop_id, user_id, name) VALUES ('$F1', '$LOJA', '$PROF', 'Ficha 1'), ('$F2', '$LOJA', NULL, 'Ficha 2');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '61900003521');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SERV', '$LOJA', 'Corte', 50, 30);
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
VALUES ('$AG1', '$LOJA', '$CLI', '$F1', '$SERV', now() + interval '2 days', now() + interval '2 days 30 minutes', 50, 'confirmed');
INSERT INTO public.account_deletion_requests (id, user_id, tipo, email, requested_at)
VALUES ('$PED', '$PROF', 'pendente', 'conc-quem-saiu@teste.invalid', now() - interval '16 days');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
  [ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
}
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
CONCLUIR="public.concluir_pedido_de_exclusao('$PED', '$ADM', NULL, false, true)"
horario() { $DB -c "select status || ':' || (professional_id = '$F2') from public.appointments where id = '$AG1'"; }
avisos() { $DB -c "select count(*) from public.outbox_events where aggregate_id = '$AG1' and channel = 'whatsapp' and payload ->> 'status' = 'canceled'"; }
conta() { $DB -c "select count(*) from auth.users where id = '$PROF'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. a gestão remaneja; a conclusão espera e não cancela o que já é de outro ─
montar
segurar "" "UPDATE public.appointments SET professional_id = '$F2' WHERE id = '$AG1'" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT $CONCLUIR;" "remanejar e concluir"
[ "$R" = "concluida" ] && [ "$(horario)" = "confirmed:true" ] && [ "$(avisos)" = "0" ] && [ "$(conta)" = "0" ] \
  || { echo "FALHOU (remanejar e concluir): '$R', horário $(horario), avisos $(avisos), conta $(conta)"; exit 1; }
echo "  ok: remanejar e concluir (a conclusão esperou ${ESPEROU} ms, e o horário remanejado ficou)"

# ── 2. a conclusão segura; horário novo com a pessoa espera e é recusado ──────
montar
segurar "$COMO_SERVIDOR" "$CONCLUIR"
no_meio "" "INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES ('$LOJA', '$CLI', '$F1', '$SERV', now() + interval '3 days', now() + interval '3 days 30 minutes', 50, 'confirmed');" "concluir e marcar"
case "$TUDO" in *profissional_saiu*) ;; *) echo "FALHOU (concluir e marcar): devia ver profissional_saiu, veio '$R'"; exit 1 ;; esac
[ "$RA" = "concluida" ] && [ "$(horario)" = "canceled:false" ] && [ "$($DB -c "select count(*) from public.appointments where shop_id='$LOJA'")" = "1" ] \
  || { echo "FALHOU (concluir e marcar): '$RA', horário $(horario)"; exit 1; }
echo "  ok: concluir e marcar (o horário novo esperou ${ESPEROU} ms e foi recusado)"

# ── 3. duas conclusões do mesmo pedido ────────────────────────────────────────
montar
segurar "$COMO_SERVIDOR" "$CONCLUIR"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "SELECT $CONCLUIR;" "duas conclusões"
[ "$RA" = "concluida" ] && [ "$R" = "concluida" ] && [ "$(avisos)" = "1" ] \
  || { echo "FALHOU (duas conclusões): '$RA' e '$R', avisos $(avisos)"; exit 1; }
echo "  ok: duas conclusões (a segunda esperou ${ESPEROU} ms, e o cliente recebeu um aviso só)"

OK=1
