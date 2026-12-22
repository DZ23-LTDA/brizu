#!/bin/sh
# Concorrência REAL da emissão do convite do pré-cadastro com status esperado e
# da reemissão forçada (migração 20261124002080), com duas conexões ao banco:
#   1. duas emissões que viram READY_FOR_INVITE (duas abas, dois operadores):
#      a primeira segura; a segunda ESPERA e, com a linha travada, vê INVITED:
#      invite_state_changed. O link da primeira é o único ativo (antes da
#      002080, a segunda passava pela leitura do servidor e rotacionava);
#   2. o link é aberto e segura; a reemissão forçada que viu INVITED ESPERA e é
#      recusada (invite_state_changed); o convite aberto continua ativo. A
#      reemissão forçada que viu LINK_OPENED (sem concorrência) segue;
#   3. a reemissão forçada segura; o link revogado é aberto no meio: a abertura
#      ESPERA e vê invite_inactive; só o novo fica ativo, o cadastro INVITED e
#      a auditoria registra a reemissão;
#   4. duas rotações de um cadastro INVITED: o status não muda, só a versão
#      do convite; a segunda viu a versão velha, ESPERA e é recusada
#      (invite_state_changed); o link da primeira continua;
#   5. a reivindicação (redeem_pre_registration_claim) segura; a reemissão
#      forçada que viu INVITED ESPERA, sem impasse, e é recusada.
# Todas travam o CONVITE antes do CADASTRO (a ordem da reivindicação, 001360).
# Rodar: sh tests/sql/convite-reemissao-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-reemissao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova (os ...00d1/...00d2 já são de outras provas de concorrência)
ADMIN=00000000-0000-4000-8000-000000020801
CAD=00000000-0000-4000-8000-000000020802
EMAIL=conc-reemissao-admin@teste.invalid
SLUG=conc-reemissao-teste
MARCA="(select id from public.pre_registered_businesses where id='$CAD' and slug='$SLUG')"
AUDITORIA="public.platform_audit_log where action = 'pre_registration.invite_force_reissue' and actor_id = '$ADMIN' and metadata ->> 'pre_registration_id' = '$CAD'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-reemissao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.pre_registered_businesses where id='$CAD' and slug='$SLUG')
  + (select count(*) from auth.users where id='$ADMIN' and email='$EMAIL')
  + (select count(*) from public.marketplace_imports where created_by='$ADMIN' and filename='conc-reemissao.csv')
  + (select count(*) from $AUDITORIA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id='$ADMIN' and coalesce(email, '') <> '$EMAIL')
                 + (select count(*) from public.pre_registered_businesses where id='$CAD' and coalesce(slug, '') <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from $AUDITORIA;
    delete from public.pre_registration_claim_invites where pre_registration_id in $MARCA;
    delete from public.pre_registered_businesses where id='$CAD' and slug='$SLUG';
    delete from public.marketplace_imports where created_by='$ADMIN' and filename='conc-reemissao.csv';
    delete from public.user_roles where user_id='$ADMIN' and exists (select 1 from auth.users u where u.id='$ADMIN' and u.email='$EMAIL');
    delete from auth.users where id='$ADMIN' and email='$EMAIL';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar convite-reemissao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: reemissão concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta convite-reemissao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: reemissão concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('convite-reemissao-concorrencia', 0));\n" "$TOKEN" \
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

# a plataforma (super_admin) e um pré-cadastro pronto (gatilhos desligados só
# nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$ADMIN', '$EMAIL');
INSERT INTO public.user_roles (user_id, role) VALUES ('$ADMIN', 'super_admin');
INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
VALUES ('$ADMIN', 'conc-reemissao.csv', 'BARBER', 'manual') RETURNING id \gset
INSERT INTO public.pre_registered_businesses (id, import_id, source, source_url, slug, status, readiness,
  identity_classification, record_hash, name, normalized_name, city, state, vertical)
VALUES ('$CAD', :'id', 'teste', 'https://teste.invalid/conc-reemissao', '$SLUG', 'READY_FOR_INVITE', 'READY',
  'UNIQUE', encode(sha256(convert_to('conc-reemissao', 'UTF8')), 'hex'), 'Conc Reemissão', 'conc reemissao',
  'Cidade Teste', 'ZZ', 'BARBER');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei o pré-cadastro da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
# $1 = semente do token; $2 = status que a plataforma viu; $3 = forçar (true/false)
emitir() {
  echo "SELECT coalesce((public.brizu_emitir_convite_pre_cadastro('$CAD', encode(sha256(convert_to('$1', 'UTF8')), 'hex'), now() + interval '30 days', '$ADMIN', '$2', (select invite_version from public.pre_registered_businesses where id = '$CAD'), $3, 'prova de concorrência da reemissão'))->>'invite_id', 'erro')"
}
ativo() { $DB -c "select id from public.pre_registration_claim_invites where pre_registration_id = '$CAD' and status = 'ACTIVE'"; }
ativos() { $DB -c "select count(*) from public.pre_registration_claim_invites where pre_registration_id = '$CAD' and status = 'ACTIVE'"; }
situacao() { $DB -c "select status from public.pre_registered_businesses where id = '$CAD'"; }
auditorias() { $DB -c "select count(*) from $AUDITORIA"; }

esperar_trava() {
  for _ in $(seq 1 60); do
    [ "$($DB -c "select count(*) from pg_stat_activity
        where application_name = '$RUN' and wait_event = 'PgSleep' and pid <> pg_backend_pid()")" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo não pegou a trava em 30 s"
  sed 's/^/  A: /' "$TMP/a" 2>/dev/null | head -5
  exit 1
}
ms() { date +%s%3N; }
segurar() {
  printf "%s\nBEGIN;\nSELECT 'A:' || (%s)::text;\nSELECT pg_sleep(8);\nCOMMIT;\n" "$1" "${2%;}" \
    | reg_db -q >"$TMP/a" 2>&1 &
  PA=$!
  esperar_trava
}
no_meio() {
  T1=$(ms)
  TUDO=$(printf "%s\nSET statement_timeout = '30s';\n%s\n" "$1" "$2" | $DB -q 2>&1) || true
  R=$(printf '%s\n' "$TUDO" | grep -v '^CONTEXT:' | tail -1)
  ESPEROU=$(( $(ms) - T1 ))
  wait "$PA" || { echo "FALHOU ($3): a primeira conexão deu erro"; sed 's/^/  A: /' "$TMP/a" | head -5; exit 1; }
  RA=$(sed -n 's/^A://p' "$TMP/a" | tail -1)
  [ "$ESPEROU" -ge 2000 ] || { echo "FALHOU ($3): a segunda conexão não esperou a primeira (${ESPEROU} ms, veio '$R')"; exit 1; }
}

# ── 1. duas emissões que viram READY_FOR_INVITE ───────────────────────────────
segurar "$COMO_SERVIDOR" "$(emitir reem-1 READY_FOR_INVITE false)"
no_meio "$COMO_SERVIDOR" "$(emitir reem-2 READY_FOR_INVITE false);" "duas abas"
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (duas abas): a segunda emissão devia ver invite_state_changed, veio '$R'"; exit 1 ;; esac
[ "$(ativo)" = "$RA" ] && [ "$(ativos)" = "1" ] && [ "$(situacao)" = "INVITED" ] \
  || { echo "FALHOU (duas abas): o link da primeira devia ser o único ativo e o cadastro INVITED"; exit 1; }
echo "  ok: duas abas (a segunda esperou ${ESPEROU} ms e viu invite_state_changed; o link da primeira ficou)"
V1=$RA

# ── 2. o link é aberto e segura; a reemissão forçada que viu INVITED no meio ──
segurar "$COMO_SERVIDOR" "SELECT public.brizu_abrir_convite_pre_cadastro('$V1')->>'status'"
no_meio "$COMO_SERVIDOR" "$(emitir reem-3 INVITED true);" "abertura antes da forçada"
[ "$RA" = "LINK_OPENED" ] || { echo "FALHOU (abertura antes da forçada): a abertura devia dar LINK_OPENED, veio '$RA'"; exit 1; }
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (abertura antes da forçada): devia ver invite_state_changed, veio '$R'"; exit 1 ;; esac
[ "$(ativo)" = "$V1" ] && [ "$(situacao)" = "LINK_OPENED" ] && [ "$(auditorias)" = "0" ] \
  || { echo "FALHOU (abertura antes da forçada): o convite aberto devia continuar, o cadastro LINK_OPENED e sem auditoria"; exit 1; }
echo "  ok: abertura antes da forçada (a forçada esperou ${ESPEROU} ms e viu invite_state_changed)"

# ── 3. a reemissão forçada (viu LINK_OPENED) segura; o link revogado é aberto ─
segurar "$COMO_SERVIDOR" "$(emitir reem-4 LINK_OPENED true)"
no_meio "$COMO_SERVIDOR" "SELECT public.brizu_abrir_convite_pre_cadastro('$V1')->>'error';" "forçada antes da abertura"
[ "$R" = "invite_inactive" ] || { echo "FALHOU (forçada antes da abertura): a abertura devia ver invite_inactive, veio '$R'"; exit 1; }
[ "$(ativo)" = "$RA" ] && [ "$(ativos)" = "1" ] && [ "$(situacao)" = "INVITED" ] && [ "$(auditorias)" = "1" ] \
  || { echo "FALHOU (forçada antes da abertura): só o novo ativo, cadastro INVITED e 1 auditoria"; exit 1; }
echo "  ok: forçada antes da abertura (a abertura esperou ${ESPEROU} ms e viu invite_inactive; auditada)"

# ── 4. duas rotações de um cadastro INVITED (dois operadores, ou a tentativa
#      que estourou o prazo da tela e a nova): o status não muda na rotação, só
#      a versão. A primeira segura; a segunda viu a versão velha, ESPERA e é
#      recusada; o link da primeira continua o único ativo ────────────────────
segurar "$COMO_SERVIDOR" "$(emitir reem-r1 INVITED false)"
no_meio "$COMO_SERVIDOR" "$(emitir reem-r2 INVITED false);" "duas rotações"
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (duas rotações): a segunda devia ver invite_state_changed, veio '$R'"; exit 1 ;; esac
[ "$(ativo)" = "$RA" ] && [ "$(ativos)" = "1" ] && [ "$(situacao)" = "INVITED" ] \
  || { echo "FALHOU (duas rotações): o link da primeira rotação devia ser o único ativo"; exit 1; }
echo "  ok: duas rotações (a segunda esperou ${ESPEROU} ms e viu invite_state_changed; o link da primeira ficou)"

# ── 5. a reivindicação segura; a reemissão forçada que viu INVITED no meio ────
segurar "$COMO_SERVIDOR" "SELECT error FROM public.redeem_pre_registration_claim(encode(sha256(convert_to('reem-r1', 'UTF8')), 'hex'), '$ADMIN')"
no_meio "$COMO_SERVIDOR" "$(emitir reem-5 INVITED true);" "reivindicação antes da forçada"
[ "$RA" = "ownership_verification_required" ] || { echo "FALHOU (reivindicação antes da forçada): a reivindicação devia parar na posse, veio '$RA'"; exit 1; }
case "$TUDO" in *deadlock*) echo "FALHOU (reivindicação antes da forçada): impasse"; exit 1 ;; esac
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (reivindicação antes da forçada): devia ver invite_state_changed, veio '$R'"; exit 1 ;; esac
[ "$(situacao)" = "CLAIM_STARTED" ] && [ "$(ativos)" = "1" ] && [ "$(auditorias)" = "1" ] \
  || { echo "FALHOU (reivindicação antes da forçada): cadastro CLAIM_STARTED, o convite ativo e sem auditoria nova"; exit 1; }
echo "  ok: reivindicação antes da forçada (esperou ${ESPEROU} ms, sem impasse, e viu invite_state_changed)"

OK=1
