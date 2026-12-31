#!/bin/sh
# Concorrência REAL da indicação entre estabelecimentos (migração 20261124003760), com duas conexões da API:
#   1. a dona e a sócia mandam códigos diferentes ao mesmo tempo: o segundo ESPERA, e fica só o primeiro indicador;
#   2. duas abas pedem o código do estabelecimento ao mesmo tempo: a segunda espera e recebe o MESMO código.
# As duas conexões viram authenticator (só o superusuário pode), como a API.
# Rodar: sh tests/sql/indicacao-entre-estabelecimentos-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-indicacao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000376001
ANTIGA_DONA=00000000-0000-4000-8000-000000376002
SOCIA=00000000-0000-4000-8000-000000376003
DONAS="'$DONA','$ANTIGA_DONA','$SOCIA'"
SLUGS="'conc-indicacao-nova','conc-indicacao-a','conc-indicacao-b'"
LOJAS="select id from public.shops where slug in ($SLUGS) and owner_id in ($DONAS)"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-indicacao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug in ($SLUGS))
  + (select count(*) from public.rate_limit_buckets where key in ('indicacao-codigo:$DONA','indicacao-codigo:$SOCIA'))
  + (select count(*) from auth.users where id in ($DONAS) and email like 'conc-indicacao%')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ($DONAS) and email not like 'conc-indicacao%')
                 + (select count(*) from public.shops where slug in ($SLUGS) and owner_id not in ($DONAS))")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  # os códigos, as indicações e as recusas caem com o estabelecimento
  apagar_e_conferir "delete from public.rate_limit_buckets where key in ('indicacao-codigo:$DONA','indicacao-codigo:$SOCIA');
    delete from public.shops where id in ($LOJAS);
    delete from auth.users where id in ($DONAS) and email like 'conc-indicacao%';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar indicacao-entre-estabelecimentos-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: indicação entre estabelecimentos concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta indicacao-entre-estabelecimentos-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: indicação entre estabelecimentos concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('indicacao-entre-estabelecimentos-concorrencia', 0));\n" "$TOKEN" \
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

# gatilhos desligados só nesta conexão
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
VALUES ('$DONA', 'conc-indicacao-nova@teste.invalid', now()), ('$ANTIGA_DONA', 'conc-indicacao-antiga@teste.invalid', now()),
  ('$SOCIA', 'conc-indicacao-socia@teste.invalid', now());
INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, created_at) VALUES
  (ARRAY['barbearia'], '$DONA', 'Conc Indicação Nova', 'conc-indicacao-nova', 'active', now() + interval '7 days', 'America/Sao_Paulo', now()),
  (ARRAY['barbearia'], '$ANTIGA_DONA', 'Conc Indicação A', 'conc-indicacao-a', 'active', now() + interval '7 days', 'America/Sao_Paulo', now() - interval '30 days'),
  (ARRAY['barbearia'], '$ANTIGA_DONA', 'Conc Indicação B', 'conc-indicacao-b', 'active', now() + interval '7 days', 'America/Sao_Paulo', now() - interval '30 days');
INSERT INTO public.shop_members (shop_id, user_id, role) SELECT id, '$SOCIA', 'owner' FROM public.shops WHERE slug = 'conc-indicacao-nova';
SET session_replication_role = origin;
INSERT INTO private.brizu_codigos_de_indicacao (estabelecimento, codigo)
SELECT id, CASE slug WHEN 'conc-indicacao-a' THEN 'CNCBBBBB' ELSE 'CNCDDDDD' END FROM public.shops WHERE slug IN ('conc-indicacao-a', 'conc-indicacao-b');
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei os estabelecimentos da prova ('$R')"; exit 1; }
NOVA=$($DB -c "select id from public.shops where slug = 'conc-indicacao-nova' and owner_id = '$DONA'")
# a conexão troca para authenticator e veste a pessoa, como a API faz a cada pedido
como() {
  printf '%s\n' '\connect - supabase_admin' 'SET SESSION AUTHORIZATION authenticator;' \
    "SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null" \
    "SET ROLE authenticated;"
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

segurar "$(como $DONA)" "public.brizu_informar_indicacao('$NOVA', 'CNCBBBBB')"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como $SOCIA)" "SELECT public.brizu_informar_indicacao('$NOVA', 'CNCDDDDD');" "dois códigos juntos"
[ "$RA $R" = "registrada ja_tem" ] || { echo "FALHOU: esperava 'registrada ja_tem', veio '$RA $R'"; exit 1; }
R=$($DB -c "select string_agg(s.slug, ',') from private.brizu_indicacoes_entre_estabelecimentos i join public.shops s on s.id = i.indicador where i.indicado = '$NOVA'")
[ "$R" = "conc-indicacao-a" ] || { echo "FALHOU: devia ficar só o primeiro indicador, ficou: $R"; exit 1; }
echo "  ok: dois códigos juntos (o segundo esperou ${ESPEROU} ms e não trocou o indicador)"

segurar "$(como $DONA)" "public.brizu_gerar_codigo_de_indicacao('$NOVA')"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como $SOCIA)" "SELECT public.brizu_gerar_codigo_de_indicacao('$NOVA');" "duas abas pedindo o código"
[ -n "$RA" ] && [ "$RA" = "$R" ] || { echo "FALHOU: as duas deviam receber o mesmo código, vieram '$RA' e '$R'"; exit 1; }
echo "  ok: duas abas pedindo o código (a segunda esperou ${ESPEROU} ms)"

OK=1
