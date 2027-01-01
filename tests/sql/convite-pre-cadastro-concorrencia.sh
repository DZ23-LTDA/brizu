#!/bin/sh
# Concorrência REAL entre a reemissão (rotação) do convite do pré-cadastro e a
# abertura do link e a reivindicação (migração 20261124002050), com duas
# conexões ao banco local:
#   1. a plataforma reemite e segura; o link do convite antigo é aberto no
#      meio: a abertura ESPERA e recebe invite_inactive; o cadastro segue
#      INVITED e só o convite novo fica ACTIVE (o link revogado não é marcado
#      como aberto);
#   2. o link é aberto e segura; a plataforma reemite no meio: a reemissão
#      ESPERA e é recusada (invite_state_changed: a plataforma viu INVITED,
#      desde a 20261124002080); o convite aberto
#      continua ACTIVE e o cadastro fica LINK_OPENED;
#   3. a reivindicação (redeem_pre_registration_claim) segura; a plataforma
#      reemite no meio: espera, sem impasse, e é recusada.
#   4. duas abas resgatam o mesmo convite com ramos diferentes: a segunda
#      ESPERA, recebe invite_inactive e vale o ramo da primeira (20261124003451).
# Todas travam o CONVITE antes do CADASTRO (a ordem da reivindicação, 001360).
# Rodar: sh tests/sql/convite-pre-cadastro-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-convite
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
ADMIN=00000000-0000-4000-8000-0000000000c1
CAD=00000000-0000-4000-8000-0000000000c2
EMAIL=conc-convite-admin@teste.invalid
SLUG=conc-convite-teste
MARCA="(select id from public.pre_registered_businesses where id='$CAD' and slug='$SLUG')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-convite-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.pre_registered_businesses where id='$CAD' and slug='$SLUG')
  + (select count(*) from auth.users where id='$ADMIN' and email='$EMAIL')
  + (select count(*) from public.shops where owner_id='$ADMIN' and slug='$SLUG')
  + (select count(*) from public.marketplace_imports where created_by='$ADMIN' and filename='conc-convite.csv')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id='$ADMIN' and coalesce(email, '') <> '$EMAIL')
                 + (select count(*) from public.pre_registered_businesses where id='$CAD' and coalesce(slug, '') <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.pre_registration_claim_invites where pre_registration_id in $MARCA;
    delete from public.pre_registered_businesses where id='$CAD' and slug='$SLUG';
    delete from public.shops where owner_id='$ADMIN' and slug='$SLUG';
    delete from public.marketplace_imports where created_by='$ADMIN' and filename='conc-convite.csv';
    delete from public.user_roles where user_id='$ADMIN' and exists (select 1 from auth.users u where u.id='$ADMIN' and u.email='$EMAIL');
    delete from auth.users where id='$ADMIN' and email='$EMAIL';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar convite-pre-cadastro-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: convite concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta convite-pre-cadastro-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: convite concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('convite-pre-cadastro-concorrencia', 0));\n" "$TOKEN" \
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
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$ADMIN', '$EMAIL', now());
INSERT INTO public.user_roles (user_id, role) VALUES ('$ADMIN', 'super_admin');
INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
VALUES ('$ADMIN', 'conc-convite.csv', 'BARBER', 'manual') RETURNING id \gset
INSERT INTO public.pre_registered_businesses (id, import_id, source, source_url, slug, status, readiness,
  identity_classification, record_hash, name, normalized_name, city, state, vertical)
VALUES ('$CAD', :'id', 'teste', 'https://teste.invalid/conc-convite', '$SLUG', 'READY_FOR_INVITE', 'READY',
  'UNIQUE', encode(sha256(convert_to('conc-convite', 'UTF8')), 'hex'), 'Conc Convite', 'conc convite',
  'Cidade Teste', 'ZZ', 'BARBER');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei o pré-cadastro da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
emitir() { # $1 = semente do token, $2 = o status que a plataforma viu (20261124002080)
  echo "SELECT coalesce((public.brizu_emitir_convite_pre_cadastro('$CAD', encode(sha256(convert_to('$1', 'UTF8')), 'hex'), now() + interval '30 days', '$ADMIN', '$2', (select invite_version from public.pre_registered_businesses where id = '$CAD'), false, NULL))->>'invite_id', 'erro')"
}
ativo() { $DB -c "select id from public.pre_registration_claim_invites where pre_registration_id = '$CAD' and status = 'ACTIVE'"; }
situacao() { $DB -c "select status from public.pre_registered_businesses where id = '$CAD'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# primeiro convite (sem concorrência): cadastro INVITED
V1=$(printf "%s\n%s;\n" "$COMO_SERVIDOR" "$(emitir conc-convite-1 READY_FOR_INVITE)" | $DB -q | tail -1)
[ "$(situacao)" = "INVITED" ] && [ "$(ativo)" = "$V1" ] || { echo "FALHOU: o primeiro convite não ficou ativo ('$V1')"; exit 1; }

# ── 1. a plataforma reemite e segura; o link antigo é aberto no meio ─────────
segurar "$COMO_SERVIDOR" "$(emitir conc-convite-2 INVITED)"
no_meio "$COMO_SERVIDOR" "SELECT public.brizu_abrir_convite_pre_cadastro('$V1')->>'error';" "reemissão antes da abertura"
[ "$R" = "invite_inactive" ] || { echo "FALHOU (reemissão antes da abertura): a abertura devia ver invite_inactive, veio '$R'"; exit 1; }
[ "$(ativo)" = "$RA" ] && [ "$(situacao)" = "INVITED" ] \
  && [ "$($DB -c "select opened_at is null from public.pre_registration_claim_invites where id = '$V1'")" = "t" ] \
  || { echo "FALHOU (reemissão antes da abertura): só o novo ativo, cadastro INVITED e o antigo sem abertura"; exit 1; }
echo "  ok: reemissão antes da abertura (a abertura esperou ${ESPEROU} ms e viu invite_inactive)"
V2=$RA

# ── 2. o link é aberto e segura; a plataforma reemite no meio ────────────────
segurar "$COMO_SERVIDOR" "SELECT public.brizu_abrir_convite_pre_cadastro('$V2')->>'status'"
no_meio "$COMO_SERVIDOR" "$(emitir conc-convite-3 INVITED);" "abertura antes da reemissão"
[ "$RA" = "LINK_OPENED" ] || { echo "FALHOU (abertura antes da reemissão): a abertura devia dar LINK_OPENED, veio '$RA'"; exit 1; }
# a plataforma viu INVITED; com a linha travada o cadastro está LINK_OPENED
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (abertura antes da reemissão): a reemissão devia ser recusada (invite_state_changed), veio '$R'"; exit 1 ;; esac
[ "$(ativo)" = "$V2" ] && [ "$(situacao)" = "LINK_OPENED" ] \
  || { echo "FALHOU (abertura antes da reemissão): o convite aberto devia continuar o ativo e o cadastro LINK_OPENED"; exit 1; }
echo "  ok: abertura antes da reemissão (a reemissão esperou ${ESPEROU} ms e foi recusada)"

# ── 3. a reivindicação (redeem_pre_registration_claim, trava convite e depois
#      cadastro) segura; a plataforma reemite no meio: espera, sem impasse, e é
#      recusada; o convite continua ACTIVE e o cadastro fica CLAIM_STARTED ──────
segurar "$COMO_SERVIDOR" "SELECT error FROM public.redeem_pre_registration_claim(encode(sha256(convert_to('conc-convite-2', 'UTF8')), 'hex'), '$ADMIN')"
no_meio "$COMO_SERVIDOR" "$(emitir conc-convite-4 LINK_OPENED);" "reivindicação antes da reemissão"
[ "$RA" = "ownership_verification_required" ] || { echo "FALHOU (reivindicação antes da reemissão): a reivindicação devia parar na posse, veio '$RA'"; exit 1; }
# a plataforma viu LINK_OPENED; com a linha travada o cadastro está CLAIM_STARTED
case "$TUDO" in *"ERROR:  invite_state_changed"*) ;; *) echo "FALHOU (reivindicação antes da reemissão): a reemissão devia ser recusada (invite_state_changed), veio '$R'"; exit 1 ;; esac
case "$TUDO" in *deadlock*) echo "FALHOU (reivindicação antes da reemissão): impasse"; exit 1 ;; esac
[ "$(ativo)" = "$V2" ] && [ "$(situacao)" = "CLAIM_STARTED" ] \
  || { echo "FALHOU (reivindicação antes da reemissão): o convite devia continuar o ativo e o cadastro CLAIM_STARTED"; exit 1; }
echo "  ok: reivindicação antes da reemissão (a reemissão esperou ${ESPEROU} ms e foi recusada, sem impasse)"

# ── 4. duas abas com o mesmo convite, cada uma com um ramo: uma entrega só, com
#      o ramo da primeira; a segunda espera e vê o convite usado ────────────────
$DB -c "update public.pre_registered_businesses set ownership_verified_at = now() where id = '$CAD'" >/dev/null
resgatar() { echo "SELECT coalesce(error, 'entregue') FROM public.redeem_pre_registration_claim(encode(sha256(convert_to('conc-convite-2', 'UTF8')), 'hex'), '$ADMIN', ARRAY['$1'])"; }
segurar "$COMO_SERVIDOR" "$(resgatar tattoo)"
no_meio "$COMO_SERVIDOR" "$(resgatar salao);" "duas abas"
[ "$RA" = "entregue" ] || { echo "FALHOU (duas abas): a primeira devia receber o estabelecimento, veio '$RA'"; exit 1; }
[ "$R" = "invite_inactive" ] || { echo "FALHOU (duas abas): a segunda devia ver invite_inactive, veio '$R'"; exit 1; }
FIM=$($DB -c "select count(*) || ' ' || string_agg(ramos::text, ' ') from public.shops where owner_id = '$ADMIN' and slug = '$SLUG'")
[ "$FIM" = "1 {tattoo}" ] || { echo "FALHOU (duas abas): devia haver um estabelecimento com o ramo da primeira, há '$FIM'"; exit 1; }
echo "  ok: duas abas (a segunda esperou ${ESPEROU} ms e viu invite_inactive; ficou o ramo da primeira)"

OK=1
