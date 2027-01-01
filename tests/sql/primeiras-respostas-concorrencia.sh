#!/bin/sh
# Concorrência REAL das respostas do cadastro (migração 20261124003770), com duas conexões:
#   1. a dona responde em duas abas ao mesmo tempo: a segunda ESPERA, e as duas respostas ficam;
#   2. outra parte grava outra chave de integrations_state enquanto a dona responde: as duas ficam.
# Rodar: sh tests/sql/primeiras-respostas-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-respostas
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000377001
SLUGS="'conc-respostas-loja'"
LOJAS="select id from public.shops where slug in ($SLUGS) and owner_id = '$DONA'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-respostas-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug in ($SLUGS))
  + (select count(*) from auth.users where id = '$DONA' and email like 'conc-respostas%')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id = '$DONA' and email not like 'conc-respostas%')
                 + (select count(*) from public.shops where slug in ($SLUGS) and owner_id <> '$DONA')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where id in ($LOJAS);
    delete from auth.users where id = '$DONA' and email like 'conc-respostas%';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar primeiras-respostas-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: primeiras respostas concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta primeiras-respostas-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: primeiras respostas concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('primeiras-respostas-concorrencia', 0));\n" "$TOKEN" \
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

R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-respostas@teste.invalid', now());
INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$DONA', 'Conc Respostas', 'conc-respostas-loja', 'active', now() + interval '7 days', 'America/Sao_Paulo');
INSERT INTO public.shop_onboarding_state (shop_id, integrations_state)
SELECT id, '{}'::jsonb FROM public.shops WHERE slug = 'conc-respostas-loja';
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei o estabelecimento da prova ('$R')"; exit 1; }
LOJA=$($DB -c "select id from public.shops where slug = 'conc-respostas-loja' and owner_id = '$DONA'")
# a conexão troca para authenticator e veste a pessoa, como a API faz a cada pedido
como() {
  printf '%s\n' '\connect - supabase_admin' 'SET SESSION AUTHORIZATION authenticator;' \
    "SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null" \
    "SET ROLE authenticated;"
}
estado() { $DB -c "select integrations_state::text from public.shop_onboarding_state where shop_id = '$LOJA'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

segurar "$(como $DONA)" "public.brizu_responder_cadastro('$LOJA', 'caderno', NULL, NULL)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como $DONA)" "SELECT public.brizu_responder_cadastro('$LOJA', NULL, 'faltas', NULL);" "duas respostas juntas"
R=$(estado)
[ "$R" = '{"primeiras_respostas": {"agenda": "caderno", "problema": "faltas"}}' ] \
  || { echo "FALHOU: as duas respostas deviam ficar, ficou: $R"; exit 1; }
echo "  ok: duas respostas juntas (a segunda esperou ${ESPEROU} ms e não apagou a primeira)"

segurar "" "UPDATE public.shop_onboarding_state SET integrations_state = integrations_state || '{\"outra\": 1}'::jsonb WHERE shop_id = '$LOJA'" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como $DONA)" "SELECT public.brizu_responder_cadastro('$LOJA', NULL, NULL, 'so_eu');" "outra chave ao mesmo tempo"
R=$($DB -c "select (integrations_state ->> 'outra') || ' ' || (integrations_state #>> '{primeiras_respostas,pessoas}') || ' ' || (integrations_state #>> '{primeiras_respostas,agenda}') from public.shop_onboarding_state where shop_id = '$LOJA'")
[ "$R" = "1 so_eu caderno" ] || { echo "FALHOU: a outra chave e as respostas deviam ficar, veio: $R"; exit 1; }
echo "  ok: outra chave gravada ao mesmo tempo (a resposta esperou ${ESPEROU} ms e nada se perdeu)"

OK=1
