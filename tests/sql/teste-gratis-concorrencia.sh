#!/bin/sh
# Concorrência REAL do teste grátis por responsável (migração 20261124003340), com duas conexões da API:
#   1. a mesma conta cria dois estabelecimentos ao mesmo tempo: a segunda ESPERA e nasce sem período grátis;
#   2. duas contas com a mesma caixa de e-mail ("+sufixo") fazem o mesmo: só a primeira ganha o teste.
# As duas conexões viram authenticator (só o superusuário pode): o gatilho libera session_user = postgres.
# Rodar: sh tests/sql/teste-gratis-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-teste-gratis
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000034001
OUTRA=00000000-0000-4000-8000-000000034002
SLUGS="'conc-teste-gratis-1','conc-teste-gratis-2'"
EMAILS="'conc-teste-gratis@teste.invalid','conc-teste-gratis+outra@teste.invalid'"
LOJAS="select id from public.shops where slug in ($SLUGS) and owner_id in ('$DONA','$OUTRA')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-teste-gratis-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug in ($SLUGS))
  + (select count(*) from private.brizu_testes_gratis where estabelecimento in ($LOJAS))
  + (select count(*) from auth.users where id in ('$DONA','$OUTRA') and email in ($EMAILS))"
APAGAR_LOJAS="delete from private.brizu_testes_gratis where estabelecimento in ($LOJAS);
    SET session_replication_role = replica;
    delete from public.shop_members where shop_id in ($LOJAS);
    SET session_replication_role = origin;
    delete from public.shops where id in ($LOJAS);"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$OUTRA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where slug in ($SLUGS) and owner_id not in ('$DONA','$OUTRA'))")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "$APAGAR_LOJAS
    delete from auth.users where id in ('$DONA','$OUTRA') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar teste-gratis-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: teste grátis concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta teste-gratis-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: teste grátis concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('teste-gratis-concorrencia', 0));\n" "$TOKEN" \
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

# duas contas da mesma caixa de e-mail (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
VALUES ('$DONA', 'conc-teste-gratis@teste.invalid', now()), ('$OUTRA', 'conc-teste-gratis+outra@teste.invalid', now());
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei as contas da prova ('$R')"; exit 1; }
# a conexão troca para authenticator e veste a pessoa, como a API faz a cada pedido
como() {
  printf '%s\n' '\connect - supabase_admin' 'SET SESSION AUTHORIZATION authenticator;' \
    "SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null" \
    "SET ROLE authenticated;"
}
criar() { echo "public.brizu_criar_empresa('Conc Teste Grátis $1', 'conc-teste-gratis-$1', ARRAY['barbearia'])"; }
com_teste() { $DB -c "select coalesce(string_agg(right(slug, 1), ',' order by slug), 'nenhum') from public.shops where id in ($LOJAS) and trial_ends_at > now()"; }
criadas() { $DB -c "select count(*) from public.shops where id in ($LOJAS)"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# dois pedidos juntos: os dois estabelecimentos nascem, e só o primeiro com período grátis
so_um_teste() {
  segurar "$(como $DONA)" "$(criar 1)"
  NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como "$1")" "SELECT $(criar 2);" "$2"
  [ "$(criadas)" = "2" ] || { echo "FALHOU ($2): deviam nascer dois, nasceram $(criadas)"; exit 1; }
  [ "$(com_teste)" = "1" ] || { echo "FALHOU ($2): só o primeiro devia ter teste, têm: $(com_teste)"; exit 1; }
  echo "  ok: $2 (a segunda esperou ${ESPEROU} ms e nasceu sem período grátis)"
}

so_um_teste $DONA "a mesma conta, dois pedidos"
$DB -c "$APAGAR_LOJAS" >/dev/null
so_um_teste $OUTRA "duas contas da mesma caixa de e-mail"

OK=1
