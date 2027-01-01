#!/bin/sh
# Concorrência REAL dos papéis mudados pela plataforma (migração 20261124003380), com duas conexões:
# dois super_admins tiram o papel um do outro ao mesmo tempo. O primeiro segura; o segundo ESPERA a
# trava única dos papéis e, na vez dele, já não é super_admin: forbidden, e o primeiro continua.
# Sem a trava, cada um veria o outro ainda como super_admin e os dois sairiam: a plataforma ficaria
# sem ninguém. Rodar: sh tests/sql/papeis-pela-plataforma-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-papeis
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
A1=00000000-0000-4000-8000-000000033801
A2=00000000-0000-4000-8000-000000033802
EMAIL_A1=conc-papeis-a1@teste.invalid
EMAIL_A2=conc-papeis-a2@teste.invalid

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-papeis-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from auth.users where (id='$A1' and email='$EMAIL_A1') or (id='$A2' and email='$EMAIL_A2'))
  + (select count(*) from public.user_roles where user_id in ('$A1', '$A2'))
  + (select count(*) from public.platform_audit_log where target_user_id in ('$A1', '$A2'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where (id='$A1' and coalesce(email, '') <> '$EMAIL_A1')
                 or (id='$A2' and coalesce(email, '') <> '$EMAIL_A2')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.platform_audit_log where target_user_id in ('$A1', '$A2');
    delete from public.user_roles where user_id in ('$A1', '$A2');
    delete from auth.users where (id='$A1' and email='$EMAIL_A1') or (id='$A2' and email='$EMAIL_A2');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar papeis-pela-plataforma-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: papéis pela plataforma concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta papeis-pela-plataforma-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: papéis pela plataforma concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('papeis-pela-plataforma-concorrencia', 0));\n" "$TOKEN" \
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

# os dois super_admins (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$A1', '$EMAIL_A1', now()), ('$A2', '$EMAIL_A2', now());
INSERT INTO public.user_roles (user_id, role) VALUES ('$A1', 'super_admin'), ('$A2', 'super_admin');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei os super_admins da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
# $1 = quem pede; $2 = de quem sai o papel
tirar() { echo "SELECT public.brizu_plataforma_mudar_papeis('$1', '$2', 'retirar', ARRAY['super_admin'])->>'ok'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

segurar "$COMO_SERVIDOR" "$(tirar "$A1" "$A2")"
NO_MEIO_TRAVA=$(trava_advisory plataforma-papeis)
no_meio "$COMO_SERVIDOR" "$(tirar "$A2" "$A1");" "um tira o papel do outro"
[ "$RA" = "true" ] || { echo "FALHOU: o primeiro devia tirar o papel do segundo, veio '$RA'"; exit 1; }
case "$TUDO" in *"ERROR:  forbidden"*) ;; *) echo "FALHOU: o segundo já não é super_admin e devia ser recusado, veio '$R'"; exit 1 ;; esac
FICOU=$($DB -c "select string_agg(user_id::text, ',') from public.user_roles where role='super_admin' and user_id in ('$A1', '$A2')")
[ "$FICOU" = "$A1" ] || { echo "FALHOU: só o primeiro devia continuar super_admin, ficou '$FICOU'"; exit 1; }
N=$($DB -c "select count(*) from public.platform_audit_log where target_user_id in ('$A1', '$A2')")
[ "$N" = "1" ] || { echo "FALHOU: devia haver 1 registro na auditoria, há $N"; exit 1; }
echo "  ok: um tira o papel do outro (o segundo esperou ${ESPEROU} ms e foi recusado; a plataforma continua com um)"

OK=1
