#!/bin/sh
# Concorrência REAL do vínculo da conta ao profissional (migração 20261124003120), com duas conexões:
#   1. dois convites da MESMA conta para fichas diferentes: o primeiro segura a trava (loja, conta); o segundo
#      ESPERA e, quando o primeiro confirma, é recusado (conta_ja_ligada, 23505); a conta fica em UMA ficha só;
#   2. a revogação segura; o convite da mesma conta para outra ficha ESPERA a revogação e passa depois dela
#      (a conta termina na segunda ficha e a primeira fica livre);
#   3. a EXCEÇÃO: dois convites da conta do dono primário para fichas diferentes: o segundo espera e PASSA (a
#      conta do dono pode estar em mais de uma ficha).
# Rodar: sh tests/sql/profissional-conta-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-conta-prof
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000030301
ADM=00000000-0000-4000-8000-000000030302
PROF=00000000-0000-4000-8000-000000030303
LOJA=00000000-0000-4000-8000-000000030304
F1=00000000-0000-4000-8000-000000030305
F2=00000000-0000-4000-8000-000000030306
SLUG=conc-conta-prof-teste
EMAILS="'conc-conta-dona@teste.invalid','conc-conta-adm@teste.invalid','conc-conta-prof@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-conta-prof-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.shop_members where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$ADM','$PROF') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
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
  trinco_limpar profissional-conta-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: conta do profissional concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta profissional-conta-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: conta do profissional concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('profissional-conta-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: dona, administrador, uma conta comum e duas fichas ativas sem conta (gatilhos desligados só
# nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', 'conc-conta-dona@teste.invalid', now()),
  ('$ADM', 'conc-conta-adm@teste.invalid', now()), ('$PROF', 'conc-conta-prof@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, timezone)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Conta', '$SLUG', now() + interval '10 days', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$ADM', 'admin');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$F1', '$LOJA', 'Ficha 1'), ('$F2', '$LOJA', 'Ficha 2');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
ligar() { echo "SELECT (public.ligar_conta_ao_profissional('$LOJA', '$1', '$2', '$ADM'))::text"; }
revogar() { echo "SELECT (public.revogar_acesso_do_profissional('$LOJA', '$1', '$2', '$ADM'))::text"; }
fichas_da() { $DB -c "select count(*) from public.professionals where shop_id = '$LOJA' and user_id = '$1'"; }
conta_da() { $DB -c "select coalesce(user_id::text, 'nenhuma') from public.professionals where id = '$1'"; }
membros_da() { $DB -c "select count(*) from public.shop_members where shop_id = '$LOJA' and user_id = '$1'"; }
zerar() {
  $DB -c "update public.professionals set user_id = null where shop_id = '$LOJA';
          delete from public.shop_members where shop_id = '$LOJA' and user_id = '$PROF'" >/dev/null
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. dois convites da MESMA conta (conta comum) para fichas diferentes ──────
# o segundo tem de esperar exatamente a trava da conta (migração 3120), não outra qualquer
segurar "$COMO_SERVIDOR" "$(ligar $F1 $PROF)"
NO_MEIO_TRAVA=$(trava_advisory "brizu-ligar-conta:$LOJA:$PROF")
no_meio "$COMO_SERVIDOR" "$(ligar $F2 $PROF);" "dois convites da mesma conta"
case "$TUDO" in *"ERROR:  conta_ja_ligada"*) ;; *) echo "FALHOU (dois convites): o segundo devia ver conta_ja_ligada, veio '$R'"; exit 1 ;; esac
[ "$(fichas_da $PROF)" = "1" ] && [ "$(conta_da $F1)" = "$PROF" ] && [ "$(conta_da $F2)" = "nenhuma" ] && [ "$(membros_da $PROF)" = "1" ] \
  || { echo "FALHOU (dois convites): a conta devia ficar só na ficha 1, com um membro"; exit 1; }
echo "  ok: dois convites da mesma conta (o segundo esperou ${ESPEROU} ms e foi recusado; a conta ficou numa ficha)"

# ── 2. a revogação segura; o convite da mesma conta para outra ficha espera ───
segurar "$COMO_SERVIDOR" "$(revogar $F1 $PROF)"
NO_MEIO_TRAVA=$(trava_advisory "brizu-ligar-conta:$LOJA:$PROF")
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "$(ligar $F2 $PROF);" "revogar e convidar"
[ "$(conta_da $F1)" = "nenhuma" ] && [ "$(conta_da $F2)" = "$PROF" ] && [ "$(fichas_da $PROF)" = "1" ] && [ "$(membros_da $PROF)" = "1" ] \
  || { echo "FALHOU (revogar e convidar): a conta devia sair da ficha 1 e ficar só na ficha 2, com um membro"; exit 1; }
echo "  ok: revogar e convidar (o convite esperou ${ESPEROU} ms a revogação e passou depois dela)"
zerar

# ── 3. a EXCEÇÃO: a conta do dono primário em duas fichas ─────────────────────
segurar "$COMO_SERVIDOR" "$(ligar $F1 $DONA)"
NO_MEIO_TRAVA=$(trava_advisory "brizu-ligar-conta:$LOJA:$DONA")
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_SERVIDOR" "$(ligar $F2 $DONA);" "dois convites da conta do dono"
[ "$(fichas_da $DONA)" = "2" ] && [ "$(membros_da $DONA)" = "1" ] \
  || { echo "FALHOU (conta do dono): a conta do dono devia ficar nas duas fichas, com um membro (o dono)"; exit 1; }
echo "  ok: conta do dono (o segundo convite esperou ${ESPEROU} ms e passou: a exceção do dono vale)"
zerar

OK=1
