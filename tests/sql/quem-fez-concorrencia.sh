#!/bin/sh
# Concorrência REAL de quem fez o serviço da comanda (migração 20261124003558), com duas conexões:
#   1. fechar segura; marcar outra pessoa ESPERA e lê que a comanda fechou: a comissão é de quem estava marcado;
#   2. marcar segura; fechar ESPERA e paga a quem foi marcado por último;
#   3. a dona diz quem fez duas vezes: a segunda ESPERA e lê que já foi resolvido: uma comissão só.
# Rodar: sh tests/sql/quem-fez-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-quem-fez
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000035581
PRO=00000000-0000-4000-8000-000000035582
LOJA=00000000-0000-4000-8000-000000035583
F1=00000000-0000-4000-8000-000000035584
F2=00000000-0000-4000-8000-000000035585
SV=00000000-0000-4000-8000-000000035586
C1=00000000-0000-4000-8000-000000035587
C2=00000000-0000-4000-8000-000000035588
I1=00000000-0000-4000-8000-000000035589
I2=00000000-0000-4000-8000-000000035590
SLUG=conc-quem-fez-teste
EMAILS="'conc-quem-fez-dona@teste.invalid', 'conc-quem-fez-pro@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-quem-fez-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.commissions where shop_id='$LOJA')
  + (select count(*) from public.comandas where shop_id='$LOJA')
  + (select count(*) from public.finance_entries where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA', '$PRO') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA', '$PRO') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.shop_members where shop_id='$LOJA' and user_id='$PRO';
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.finance_entries where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comanda_items where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comandas where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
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
  trinco_limpar quem-fez-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: quem fez concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta quem-fez-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: quem fez concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('quem-fez-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: duas comandas abertas, uma com o serviço marcado para Ana (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-quem-fez-dona@teste.invalid'), ('$PRO', 'conc-quem-fez-pro@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Quem Fez', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$PRO', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
VALUES ('$F1', '$LOJA', 'Ana', '$PRO', true, 40), ('$F2', '$LOJA', 'Bia', NULL, true, 50);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Barba', 50, 30);
INSERT INTO public.comandas (id, shop_id, status) VALUES ('$C1', '$LOJA', 'open'), ('$C2', '$LOJA', 'open');
INSERT INTO public.comanda_items (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents, incluido_por, professional_id)
VALUES ('$I1', '$C1', '$LOJA', 'service', '$SV', 'Barba', 5000, 1, 5000, '$DONA', '$F1'),
       ('$I2', '$C2', '$LOJA', 'service', '$SV', 'Barba', 5000, 1, 5000, '$DONA', NULL);
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$DONA\"}',false) \\g /dev/null"
fechar() { echo "SELECT coalesce(reason, 'ok') FROM public.dz23_close_comanda('$LOJA', '$1', 'pix')"; }
marcar() { echo "SELECT coalesce(public.brizu_marcar_quem_fez('$1', '$2') ->> 'code', 'ok')"; }
dizer() { echo "SELECT coalesce(public.brizu_dizer_quem_fez('$1', '$2') ->> 'code', 'ok')"; }
comissoes() { $DB -c "select coalesce(string_agg(p.name || ':' || trim_scale(c.amount), ' '), 'nenhuma') from public.commissions c
  join public.professionals p on p.id = c.professional_id where c.comanda_item_id = '$1'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"
NO_MEIO_EXIGE_SUCESSO=1

# ── 1. fechar segura; marcar outra pessoa espera ──────────────────────────────
segurar "$COMO_DONA" "($(fechar "$C1"))"
no_meio "$COMO_DONA" "$(marcar "$I1" "$F2");" "fechar e marcar"
V=$(comissoes "$I1")
[ "$RA $R $V" = "ok COMANDA_FECHADA Ana:20" ] || { echo "FALHOU (fechar e marcar): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: fechar e marcar (marcar esperou ${ESPEROU} ms; a comissão é de quem estava na comanda)"

# ── 2. marcar segura; fechar espera ───────────────────────────────────────────
segurar "$COMO_DONA" "($(marcar "$I2" "$F2"))"
no_meio "$COMO_DONA" "$(fechar "$C2");" "marcar e fechar"
V=$(comissoes "$I2")
[ "$RA $R $V" = "ok ok Bia:25" ] || { echo "FALHOU (marcar e fechar): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: marcar e fechar (fechar esperou ${ESPEROU} ms; paga a quem foi marcado)"

# ── 3. dizer quem fez duas vezes ──────────────────────────────────────────────
$DB -c "SET session_replication_role = replica; delete from public.commissions where comanda_item_id = '$I2';
  update public.comanda_items set professional_id = null where id = '$I2'" >/dev/null
segurar "$COMO_DONA" "($(dizer "$I2" "$F1"))"
no_meio "$COMO_DONA" "$(dizer "$I2" "$F2");" "dizer duas vezes"
V=$(comissoes "$I2")
[ "$RA $R $V" = "ok FORA_DA_LISTA Ana:20" ] || { echo "FALHOU (dizer duas vezes): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: dizer duas vezes (a segunda esperou ${ESPEROU} ms; uma comissão só)"

OK=1
