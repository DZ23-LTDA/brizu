#!/bin/sh
# Concorrência REAL do limite de profissionais do plano (migração 20261124003335), com duas conexões da API:
#   1. plano com UMA vaga: a dona reativa uma ficha e segura; a sócia reativa outra, ESPERA e, quando a primeira
#      confirma, é recusada (limite_de_profissionais);
#   2. o mesmo com dois cadastros. Antes, a política contava pela foto do começo do comando e os dois passavam;
#   3. com duas vagas, os dois passam (a trava não recusa quem cabe).
# As duas conexões viram authenticator (só o superusuário pode): o gatilho libera session_user = postgres.
# Rodar: sh tests/sql/teto-de-profissionais-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-teto-prof
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000033501
SOCIA=00000000-0000-4000-8000-000000033502
LOJA=00000000-0000-4000-8000-000000033504
F1=00000000-0000-4000-8000-000000033505
F2=00000000-0000-4000-8000-000000033506
SLUG=conc-teto-prof-teste
EMAILS="'conc-teto-dona@teste.invalid','conc-teto-socia@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-teto-prof-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$SOCIA') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$SOCIA') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$SOCIA') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar teto-de-profissionais-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: teto de profissionais concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta teto-de-profissionais-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: teto de profissionais concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('teto-de-profissionais-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: dona, sócia, plano de 1 e duas fichas inativas (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-teto-dona@teste.invalid', now()), ('$SOCIA', 'conc-teto-socia@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Teto', '$SLUG', 'starter', 'active', now() - interval '1 day', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'admin');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$F1', '$LOJA', 'Ficha 1', false), ('$F2', '$LOJA', 'Ficha 2', false);
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
# a conexão troca para authenticator e veste a pessoa, como a API faz a cada pedido
como() {
  printf '%s\n' '\connect - supabase_admin' 'SET SESSION AUTHORIZATION authenticator;' \
    "SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$1\"}',false) \\g /dev/null" \
    "SET ROLE authenticated;"
}
reativar() { echo "UPDATE public.professionals SET active = true WHERE id = '$1'"; }
cadastrar() { echo "INSERT INTO public.professionals (shop_id, name) VALUES ('$LOJA', '$1')"; }
ativos() { $DB -c "select count(*) from public.professionals where shop_id = '$LOJA' and active"; }
zerar() {
  $DB -c "delete from public.professionals where shop_id = '$LOJA' and id not in ('$F1', '$F2');
          update public.professionals set active = false where shop_id = '$LOJA'" >/dev/null
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

recusado() {
  case "$TUDO" in *"ERROR:  limite_de_profissionais"*) ;; *) echo "FALHOU ($1): o segundo devia ver limite_de_profissionais, veio '$R'"; exit 1 ;; esac
  [ "$(ativos)" = "1" ] || { echo "FALHOU ($1): devia ficar um ativo, ficaram $(ativos)"; exit 1; }
}

# ── 1. duas reativações com uma vaga só ───────────────────────────────────────
segurar "$(como $DONA)" "$(reativar $F1)" instrucao
no_meio "$(como $SOCIA)" "$(reativar $F2);" "duas reativações"
recusado "duas reativações"
echo "  ok: duas reativações (a segunda esperou ${ESPEROU} ms e foi recusada)"
zerar

# ── 2. dois cadastros com uma vaga só ─────────────────────────────────────────
segurar "$(como $DONA)" "$(cadastrar 'Pessoa A')" instrucao
no_meio "$(como $SOCIA)" "$(cadastrar 'Pessoa B');" "dois cadastros"
recusado "dois cadastros"
echo "  ok: dois cadastros (o segundo esperou ${ESPEROU} ms e foi recusado)"
zerar

# ── 3. com vaga para os dois, os dois passam ──────────────────────────────────
$DB -c "update public.shops set plan = 'pro' where id = '$LOJA'" >/dev/null
segurar "$(como $DONA)" "$(reativar $F1)" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$(como $SOCIA)" "$(reativar $F2);" "duas reativações com vaga"
[ "$(ativos)" = "2" ] || { echo "FALHOU (com vaga): deviam ficar dois ativos"; exit 1; }
echo "  ok: com vaga para os dois (o segundo esperou ${ESPEROU} ms e passou)"

OK=1
