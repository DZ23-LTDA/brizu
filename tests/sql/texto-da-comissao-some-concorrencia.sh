#!/bin/sh
# Concorrência REAL do texto da comissão com a anonimização da ficha (migração 20261124003589), com duas conexões:
#   1. questionar segura; anonimizar ESPERA e apaga o texto que acabou de entrar;
#   2. anonimizar segura; responder ESPERA, sem impasse, e a resposta já nasce apagada;
#   3. anonimizar segura; corrigir a do serviço da comanda ESPERA, sem impasse, e a resposta já nasce apagada.
# Rodar: sh tests/sql/texto-da-comissao-some-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-texto-da-comissao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000035821
LOJA=00000000-0000-4000-8000-000000035824
F1=00000000-0000-4000-8000-000000035825
CLI=00000000-0000-4000-8000-000000035826
A1=00000000-0000-4000-8000-000000035828
K1=00000000-0000-4000-8000-000000035829
I1=00000000-0000-4000-8000-000000035827
P1=00000000-0000-4000-8000-000000035832
SV=00000000-0000-4000-8000-000000035830
PRO=00000000-0000-4000-8000-000000035831
SLUG=conc-texto-da-comissao-teste
EMAILS="'conc-texto-da-comissao-dona@teste.invalid', 'conc-texto-da-comissao-pro@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-texto-da-comissao-[0-9a-f]{12}(-|\$)'"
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
    delete from public.lgpd_pedidos_titular where shop_id='$LOJA' and loja_nome='Conc Texto da Comissão';
    delete from public.platform_audit_log where target_shop_id='$LOJA' and actor_id='$DONA';
    delete from public.commissions where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointment_status_history where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comanda_items where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.comandas where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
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
  trinco_limpar texto-da-comissao-some-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: texto da comissão some concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta texto-da-comissao-some-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: texto da comissão some concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('texto-da-comissao-some-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: um atendimento concluído e uma comanda fechada da mesma ficha, cada um com a comissão de R$ 20
C1=00000000-0000-4000-8000-000000035841
C2=00000000-0000-4000-8000-000000035842
montar() {
  apagar_sobras || { echo "FALHOU: não consegui limpar a cena anterior"; exit 1; }
  R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-texto-da-comissao-dona@teste.invalid'), ('$PRO', 'conc-texto-da-comissao-pro@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Texto da Comissão', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$PRO', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct) VALUES ('$F1', '$LOJA', 'Ana', '$PRO', true, 40);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente', '11955550089');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SV', '$LOJA', 'Corte', 50, 30);
INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
VALUES ('$A1', '$LOJA', '$F1', '$CLI', '$SV', now() - interval '1 hour', now() - interval '30 minutes', 'completed', 50);
INSERT INTO public.comandas (id, shop_id, client_id, professional_id, status) VALUES ('$K1', '$LOJA', '$CLI', '$F1', 'closed');
INSERT INTO public.comanda_items (id, shop_id, comanda_id, kind, name, unit_price_cents, quantity, total_cents)
VALUES ('$I1', '$LOJA', '$K1', 'service', 'Corte', 5000, 1, 5000);
INSERT INTO public.commissions (id, shop_id, professional_id, appointment_id, comanda_item_id, amount, status, base_centavos, percentual)
VALUES ('$C1', '$LOJA', '$F1', '$A1', NULL, 20, 'pending', NULL, NULL), ('$C2', '$LOJA', '$F1', NULL, '$I1', 20, 'pending', 5000, 40);
SET session_replication_role = origin;
INSERT INTO public.lgpd_pedidos_titular (id, shop_id, loja_nome, client_id, prazo_em, origem)
VALUES ('$P1', '$LOJA', 'Conc Texto da Comissão', '$CLI', now() + interval '15 days', 'conta_excluida');
SELECT 'montado';
SQL
)
  [ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
}
# a comissão $1 com uma pergunta em aberto
perguntada() {
  $DB -c "insert into private.brizu_questionamentos_de_comissao (commission_id, situacao, motivo, texto, aberto_por)
    values ('$1', 'aberto', 'outro', 'o cliente reclamou', '$PRO') returning id" | head -1
}
SERVIDOR="SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
como() { echo "SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null"; }
anonimizar() { echo "SELECT public.lgpd_anonimizar_ficha('$DONA', '$P1') ->> 'situacao'"; }
textos() { $DB -c "select string_agg(concat_ws(' ', situacao, texto, resposta), ', ') from private.brizu_questionamentos_de_comissao where commission_id = '$1'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. questionar segura; anonimizar espera ───────────────────────────────────
montar
segurar "$(como "$PRO")" "(SELECT public.brizu_questionar_comissao('$C1', 'outro', 'o cliente reclamou') ->> 'ok')"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SERVIDOR" "$(anonimizar);" "questionar e anonimizar"
V=$(textos "$C1")
[ "$RA $R $V" = "true anonimizado aberto Apagado" ] || { echo "FALHOU (questionar e anonimizar): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: questionar e anonimizar (anonimizar esperou ${ESPEROU} ms e apagou o texto novo)"

# ── 2. anonimizar segura; responder espera ────────────────────────────────────
montar
Q=$(perguntada "$C1")
segurar "$SERVIDOR" "($(anonimizar))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como "$DONA")" "SELECT public.brizu_manter_comissao($Q, 'combinado com o cliente') ->> 'ok';" "anonimizar e responder"
V=$(textos "$C1")
[ "$RA $R $V" = "anonimizado true mantida Apagado Apagado" ] || { echo "FALHOU (anonimizar e responder): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: anonimizar e responder (responder esperou ${ESPEROU} ms; a resposta nasceu apagada)"

# ── 3. anonimizar segura; corrigir a do serviço da comanda espera ─────────────
montar
perguntada "$C2" >/dev/null
segurar "$SERVIDOR" "($(anonimizar))"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como "$DONA")" "SELECT public.brizu_corrigir_comissao('$C2', 2500, 'o cliente pagou mais') ->> 'ok';" "anonimizar e corrigir"
V=$(textos "$C2")
[ "$RA $R $V" = "anonimizado true corrigida Apagado Apagado" ] || { echo "FALHOU (anonimizar e corrigir): veio '$RA', '$R' e '$V'"; exit 1; }
echo "  ok: anonimizar e corrigir (corrigir esperou ${ESPEROU} ms; a resposta nasceu apagada)"

OK=1
