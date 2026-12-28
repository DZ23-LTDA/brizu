#!/bin/sh
# Concorrência REAL entre gravar a ficha ou o registro do atendimento e anonimizar o cliente (migração
# 20261124003176), com duas conexões. A gravação relê o cliente TRAVADO (FOR SHARE) depois de autorizar; a
# anonimização atualiza a linha do cliente:
#   1. a anonimização segura a linha do cliente; brizu_ficha_gravar ESPERA e, quando ela confirma, volta
#      CLIENTE_ANONIMIZADO, sem gravar nada;
#   2. o mesmo para brizu_registro_gravar;
#   3. a gravação da ficha segura; a anonimização ESPERA a gravação confirmar e passa depois dela (a versão gravada
#      fica: o registro clínico é "reter");
#   4. a desativação da profissional segura a linha dela; o registro dela ESPERA e, quando a desativação confirma, volta
#      SEM_PERMISSAO, sem gravar nada (a autorização vale no instante da gravação).
# Rodar: sh tests/sql/ficha-gravar-anonimizar-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-ficha-anon
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000040401
LOJA=00000000-0000-4000-8000-000000040402
PROF=00000000-0000-4000-8000-000000040403
SERV=00000000-0000-4000-8000-000000040404
CLI=00000000-0000-4000-8000-000000040405
APT=00000000-0000-4000-8000-000000040406
PROFU=00000000-0000-4000-8000-000000040407
SLUG=conc-ficha-anon-teste
EMAILS="'conc-ficha-anon-dona@teste.invalid','conc-ficha-anon-prof@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-ficha-anon-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.clients where shop_id='$LOJA')
  + (select count(*) from public.aesthetic_anamnesis where shop_id='$LOJA')
  + (select count(*) from public.procedure_records where shop_id='$LOJA')
  + (select count(*) from public.ficha_acessos where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$PROFU') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$PROFU') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.ficha_acessos where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.aesthetic_anamnesis where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.recommended_returns where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.procedure_records where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.appointments where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.brizu_prontidao_loja where shop_id='$LOJA';
    delete from private.brizu_termos_dona_desde where shop_id='$LOJA';
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where id in ('$DONA','$PROFU') and email in ($EMAILS);
    SET session_replication_role = origin;" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar ficha-gravar-anonimizar-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: ficha gravar e anonimizar concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta ficha-gravar-anonimizar-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: ficha gravar e anonimizar concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('ficha-gravar-anonimizar-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova: a dona, uma cliente, um serviço, um profissional e um atendimento confirmado de 2 horas atrás
# (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', 'conc-ficha-anon-dona@teste.invalid'),
  ('$PROFU', 'conc-ficha-anon-prof@teste.invalid');
INSERT INTO public.shops (id, owner_id, name, slug, trial_ends_at, timezone, ramos)
VALUES ('$LOJA', '$DONA', 'Conc Ficha', '$SLUG', now() + interval '10 days', 'America/Sao_Paulo', ARRAY['estetica']);
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$PROFU', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id, active) VALUES ('$PROF', '$LOJA', 'Prof Conc', '$PROFU', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SERV', '$LOJA', 'Limpeza', 80, 60);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES ('$CLI', '$LOJA', 'Cliente Conc', '11900004040');
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES ('$APT', '$LOJA', '$PROF', '$SERV', '$CLI', now() - interval '2 hours', now() - interval '1 hour', 'confirmed', 80);
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
# a sessão da dona (a API de verdade: papel authenticated com o JWT dela) e a anonimização (a marca no cliente)
COMO_DONA="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$DONA\",\"role\":\"authenticated\"}',false) \\g /dev/null"
COMO_PROF="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$PROFU\",\"role\":\"authenticated\"}',false) \\g /dev/null"
SEM_PREPARO="SELECT 1 \\g /dev/null"
ANONIMIZAR="UPDATE public.clients SET anonimizada_em = now() WHERE id = '$CLI'"
FICHA="'{\"versao_formulario\":1,\"blocos\":{\"saude\":{\"diabetes\":true}}}'::jsonb"
gravar_ficha() { echo "SELECT (public.brizu_ficha_gravar('$CLI', $FICHA))::text"; }
gravar_registro() { echo "SELECT (public.brizu_registro_gravar('$APT', 'Limpeza de pele completa'))::text"; }
fichas() { $DB -c "select count(*) from public.aesthetic_anamnesis where client_id = '$CLI'"; }
registros() { $DB -c "select count(*) from public.procedure_records where client_id = '$CLI'"; }
anonimizada() { $DB -c "select (anonimizada_em is not null)::text from public.clients where id = '$CLI'"; }
desfazer() {
  $DB -c "SET session_replication_role = replica;
          update public.professionals set active = true where id = '$PROF';
          update public.clients set anonimizada_em = null where id = '$CLI';
          delete from public.ficha_acessos where client_id = '$CLI';
          delete from public.aesthetic_anamnesis where client_id = '$CLI';
          delete from public.procedure_records where client_id = '$CLI';
          SET session_replication_role = origin;" >/dev/null
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. a anonimização segura a linha do cliente; a gravação da ficha espera e é recusada ──────────────────────
segurar "$SEM_PREPARO" "$ANONIMIZAR" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(gravar_ficha);" "gravar a ficha durante a anonimização"
case "$R" in *CLIENTE_ANONIMIZADO*) ;; *) echo "FALHOU (ficha x anonimização): a gravação devia voltar CLIENTE_ANONIMIZADO, veio '$R'"; exit 1 ;; esac
[ "$(anonimizada)" = "true" ] && [ "$(fichas)" = "0" ] \
  || { echo "FALHOU (ficha x anonimização): o cliente devia ficar anonimizado e sem nenhuma ficha gravada"; exit 1; }
echo "  ok: ficha x anonimização (a gravação esperou ${ESPEROU} ms e voltou CLIENTE_ANONIMIZADO, sem gravar nada)"
desfazer

# ── 2. o mesmo para o registro do atendimento ─────────────────────────────────────────────────────────────────
segurar "$SEM_PREPARO" "$ANONIMIZAR" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_DONA" "$(gravar_registro);" "gravar o registro durante a anonimização"
case "$R" in *CLIENTE_ANONIMIZADO*) ;; *) echo "FALHOU (registro x anonimização): a gravação devia voltar CLIENTE_ANONIMIZADO, veio '$R'"; exit 1 ;; esac
[ "$(anonimizada)" = "true" ] && [ "$(registros)" = "0" ] \
  || { echo "FALHOU (registro x anonimização): o cliente devia ficar anonimizado e sem nenhum registro gravado"; exit 1; }
echo "  ok: registro x anonimização (a gravação esperou ${ESPEROU} ms e voltou CLIENTE_ANONIMIZADO, sem gravar nada)"
desfazer

# ── 3. a gravação da ficha segura; a anonimização espera e passa depois ──────────────────────────────────────
segurar "$COMO_DONA" "$(gravar_ficha)"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$SEM_PREPARO" "$ANONIMIZAR;" "anonimizar durante a gravação da ficha"
case "$RA" in *'"ok": true'*) ;; *) echo "FALHOU (anonimização x ficha): a gravação devia ter dado certo, veio '$RA'"; exit 1 ;; esac
[ "$(anonimizada)" = "true" ] && [ "$(fichas)" = "1" ] \
  || { echo "FALHOU (anonimização x ficha): devia ficar a versão gravada e o cliente anonimizado"; exit 1; }
echo "  ok: anonimização x ficha (a anonimização esperou ${ESPEROU} ms a gravação e passou depois; a versão fica)"
desfazer

# ── 4. a desativação da profissional segura a linha dela; o registro dela espera e é recusado ─────────────────
segurar "$SEM_PREPARO" "UPDATE public.professionals SET active = false WHERE id = '$PROF'" instrucao
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_PROF" "$(gravar_registro);" "gravar o registro durante a desativação da profissional"
case "$R" in *SEM_PERMISSAO*) ;; *) echo "FALHOU (registro x desativação): a gravação devia voltar SEM_PERMISSAO, veio '$R'"; exit 1 ;; esac
[ "$(registros)" = "0" ] \
  || { echo "FALHOU (registro x desativação): nada devia ficar gravado pela profissional desativada"; exit 1; }
echo "  ok: registro x desativação (a gravação esperou ${ESPEROU} ms e voltou SEM_PERMISSAO, sem gravar nada)"
desfazer

OK=1
