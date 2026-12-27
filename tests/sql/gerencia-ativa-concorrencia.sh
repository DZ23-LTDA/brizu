#!/bin/sh
# Concorrência REAL de brizu_ativar_profissional (migração 20261124003388), com duas conexões:
#   1. uma inclusão direta de profissional segura a MESMA trava (gatilhos
#      beauty_team_10_lock e lock_barber_onboarding_professionals, linhas 22771 e
#      23051 do schema inicial): a chamada da gerente espera por ela, então as
#      duas nunca contam o limite do plano ao mesmo tempo;
#   2. a gerente sai da equipe enquanto a chamada dela espera a trava: a função
#      confere o papel de novo com a trava na mão e recusa. Sem a segunda
#      conferência, a gravação de quem já saiu da equipe valia;
#   3. a dona está editando o MESMO profissional (linha travada): a chamada da
#      gerente espera pela linha SEM segurar a trava da loja, que o gatilho da
#      dona ainda vai pedir. Na ordem contrária, as duas davam impasse.
# Rodar: sh tests/sql/gerencia-ativa-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-ativar
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-000000338801
GERENTE=00000000-0000-4000-8000-000000338802
PROF=00000000-0000-4000-8000-000000338803
SLUG=conc-ativar-teste
EMAIL=conc-ativar@teste.invalid
EMAIL_GER=conc-ativar-gerente@teste.invalid
LOJA_SQL="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-ativar-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$GERENTE' and email='$EMAIL_GER'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users
                    where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                       or (id='$GERENTE' and coalesce(email, '') <> '$EMAIL_GER'))
                 + (select count(*) from public.professionals p
                    where p.id='$PROF' and p.shop_id not in $LOJA_SQL)")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shop_members where shop_id in $LOJA_SQL;
    delete from public.professionals where shop_id in $LOJA_SQL;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where (id='$DONO' and email='$EMAIL'
        and not exists (select 1 from public.shops s where s.owner_id = auth.users.id))
       or (id='$GERENTE' and email='$EMAIL_GER');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar gerencia-ativa-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: gerente ativa profissional concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta gerencia-ativa-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: gerente ativa profissional concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('gerencia-ativa-concorrencia', 0));\n" "$TOKEN" \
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

# loja no período de teste, com uma gerente e um profissional ativo (gatilhos de cadastro desligados só
# nesta conexão)
LOJA=$(reg_db <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONO', '$EMAIL', now()), ('$GERENTE', '$EMAIL_GER', now());
INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, trial_ends_at)
VALUES (ARRAY['barbearia'], '$DONO', 'Conc Ativar', '$SLUG', 'America/Sao_Paulo', 'active', now() + interval '7 days')
RETURNING id \gset
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'id', '$GERENTE', 'manager');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF', :'id', 'Conc Ativar', true);
SET session_replication_role = origin;
SELECT :'id';
SQL
)
case "$LOJA" in
  ????????-????-????-????-????????????) ;;
  *) echo "FALHOU: não consegui criar a loja da prova ('$LOJA')"; exit 1 ;;
esac
COMO_GERENTE="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$GERENTE\",\"role\":\"authenticated\"}',false) \\g /dev/null"
ativo() { $DB -c "select active from public.professionals where id = '$PROF'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. uma inclusão direta segura a trava; a chamada da gerente espera ───────
segurar "" "INSERT INTO public.professionals (shop_id, name, active) VALUES ('$LOJA', 'Conc Ativar 2', true)" instrucao
NO_MEIO_TRAVA=$(trava_advisory "barber-onboarding:$LOJA")
no_meio "$COMO_GERENTE" "SELECT public.brizu_ativar_profissional('$LOJA', '$PROF', false);" "inclusão antes da gerente"
[ "$RCB" = "0" ] && [ "$(ativo)" = "f" ] \
  || { echo "FALHOU (inclusão antes da gerente): a gerente devia desativar depois da espera, veio '$R'"; exit 1; }
echo "  ok: inclusão antes da gerente (a gerente esperou ${ESPEROU} ms a mesma trava)"

# ── 2. a gerente sai da equipe enquanto a chamada dela espera ────────────────
segurar "" "INSERT INTO public.professionals (shop_id, name, active) VALUES ('$LOJA', 'Conc Ativar 3', true); DELETE FROM public.shop_members WHERE shop_id = '$LOJA' AND user_id = '$GERENTE'" instrucao
NO_MEIO_TRAVA=$(trava_advisory "barber-onboarding:$LOJA")
no_meio "$COMO_GERENTE" "SELECT public.brizu_ativar_profissional('$LOJA', '$PROF', true);" "saída da equipe antes da gerente"
case "$TUDO" in
  *forbidden*) ;;
  *) echo "FALHOU (saída da equipe antes da gerente): quem saiu da equipe devia ser recusada, veio '$R'"; exit 1 ;;
esac
[ "$(ativo)" = "f" ] || { echo "FALHOU (saída da equipe antes da gerente): a recusa mudou o profissional"; exit 1; }
echo "  ok: saída da equipe antes da gerente (esperou ${ESPEROU} ms e foi recusada)"

# ── 3. a dona edita o mesmo profissional: a gerente espera sem segurar a loja ─
$DB -c "insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$GERENTE', 'manager')" >/dev/null
segurar "" "SELECT 1 FROM public.professionals WHERE id = '$PROF' FOR UPDATE" instrucao
DURANTE="DO \$x\$ BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('barber-onboarding:$LOJA', 0)) THEN
    RAISE EXCEPTION 'a chamada da gerente segura a trava da loja enquanto espera a linha';
  END IF; END \$x\$;"
no_meio "$COMO_GERENTE" "SELECT public.brizu_ativar_profissional('$LOJA', '$PROF', true);" "edição da dona antes da gerente"
[ "$RCB" = "0" ] && [ "$(ativo)" = "t" ] \
  || { echo "FALHOU (edição da dona antes da gerente): a gerente devia reativar depois da espera, veio '$R'"; exit 1; }
echo "  ok: edição da dona antes da gerente (esperou ${ESPEROU} ms sem segurar a trava da loja)"

OK=1
