#!/bin/sh
# Concorrência REAL do token de push (migração 20261124002120, PLANO-BRIZU R16),
# com duas conexões ao banco local, sobre o MESMO aparelho:
#   1. registro × logout: A registra e segura; B faz o logout no meio: B ESPERA
#      a trava do token e, no fim, a linha está inativa (vale o logout);
#   2. o inverso: A faz o logout e segura; B registra no meio: B espera e, no
#      fim, a linha está ativa (vale o registro);
#   3. registro × perda de vínculo: A remove a equipe da loja e segura; B
#      registra no meio: B ESPERA a trava (loja, pessoa) e recusa
#      (forbidden_shop); nenhuma linha ativa;
#   4. o inverso: A registra e segura; B remove a equipe no meio: B espera e o
#      gatilho desativa a linha recém-gravada; nenhuma linha ativa;
#   5. registro × escrita direta: com um registro segurando a trava, o app
#      (authenticated) tenta UPDATE direto na própria linha: recusado na hora
#      (42501, sem privilégio), e o registro termina normalmente.
# Sem a trava por token no logout (cenários 1 e 2) ou sem a trava (loja,
# pessoa) no registro e no gatilho (3 e 4), a segunda conexão não espera e o
# resultado depende da ordem: a prova cai.
# Rodar: sh tests/sql/token-aparelho-vinculo-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-vinc
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000021201
PROF=00000000-0000-4000-8000-000000021202
LOJA=00000000-0000-4000-8000-000000021203
EMAIL_DONA=conc-vinc-dona@teste.invalid
EMAIL_PROF=conc-vinc-prof@teste.invalid
SLUG=conc-vinc-teste
APARELHO=conc-vinc-aparelho-unico

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-vinc-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from auth.users where (id='$DONA' and email='$EMAIL_DONA') or (id='$PROF' and email='$EMAIL_PROF'))
  + (select count(*) from public.device_tokens where token='$APARELHO')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id='$DONA' and coalesce(email, '') <> '$EMAIL_DONA')
                 + (select count(*) from auth.users where id='$PROF' and coalesce(email, '') <> '$EMAIL_PROF')
                 + (select count(*) from public.shops where id='$LOJA' and coalesce(slug, '') <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.device_tokens where token='$APARELHO';
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where (id='$DONA' and email='$EMAIL_DONA') or (id='$PROF' and email='$EMAIL_PROF');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar token-aparelho-vinculo-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: token vínculo concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta token-aparelho-vinculo-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: token vínculo concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('token-aparelho-vinculo-concorrencia', 0));\n" "$TOKEN" \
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

# a loja, a dona e a equipe (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', '$EMAIL_DONA', now()), ('$PROF', '$EMAIL_PROF', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug) VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Vinculo', '$SLUG');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner') ON CONFLICT DO NOTHING;
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
COMO_APP="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$PROF\"}',false) \\g /dev/null"
registrar() { echo "SELECT public.registrar_token_aparelho('$LOJA', '$1', '$APARELHO', 'android')"; }
desligar() { echo "SELECT public.desativar_token_aparelho('$APARELHO', '$1')"; }
ativas() { $DB -c "select count(*) from public.device_tokens where token = '$APARELHO' and is_active"; }
equipe_entra() {
  $DB -q -c "insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$PROF', 'reception') on conflict do nothing" >/dev/null
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. registro segura; logout no meio: vale o logout ───────────────────────
segurar "$COMO_SERVIDOR" "$(registrar "$DONA")" instrucao
no_meio "$COMO_SERVIDOR" "$(desligar "$DONA");" "registro -> logout"
[ "$R" = "1" ] && [ "$(ativas)" = "0" ] \
  || { echo "FALHOU (registro -> logout): o logout devia desativar a linha recém-gravada (B='$R', $(ativas) ativas)"; exit 1; }
echo "  ok: registro -> logout (o logout esperou ${ESPEROU} ms; nenhuma ativa)"

# ── 2. logout segura; registro no meio: vale o registro ─────────────────────
$DB -q -c "SET ROLE service_role; $(registrar "$DONA")" >/dev/null
segurar "$COMO_SERVIDOR" "$(desligar "$DONA")" instrucao
no_meio "$COMO_SERVIDOR" "$(registrar "$DONA");" "logout -> registro"
[ "$R" = "t" ] && [ "$(ativas)" = "1" ] \
  || { echo "FALHOU (logout -> registro): o registro devia ficar ativo (B='$R', $(ativas) ativas)"; exit 1; }
echo "  ok: logout -> registro (o registro esperou ${ESPEROU} ms; uma ativa)"

# ── 3. a equipe sai da loja e segura; registro dela no meio: recusa ─────────
$DB -q -c "SET ROLE service_role; $(desligar "$DONA")" >/dev/null
equipe_entra
segurar "" "DELETE FROM public.shop_members WHERE shop_id = '$LOJA' AND user_id = '$PROF'" instrucao
no_meio "$COMO_SERVIDOR" "$(registrar "$PROF");" "saída da equipe -> registro"
printf '%s\n' "$TUDO" | grep -q 'forbidden_shop' && [ "$(ativas)" = "0" ] \
  || { echo "FALHOU (saída -> registro): o registro devia ser recusado (B='$R', $(ativas) ativas)"; exit 1; }
echo "  ok: saída da equipe -> registro (o registro esperou ${ESPEROU} ms; forbidden_shop, nenhuma ativa)"

# ── 4. registro da equipe segura; saída da equipe no meio: desativa ─────────
equipe_entra
segurar "$COMO_SERVIDOR" "$(registrar "$PROF")" instrucao
no_meio "" "DELETE FROM public.shop_members WHERE shop_id = '$LOJA' AND user_id = '$PROF';" "registro -> saída da equipe"
[ "$(ativas)" = "0" ] \
  || { echo "FALHOU (registro -> saída): o gatilho devia desativar a linha recém-gravada ($(ativas) ativas)"; exit 1; }
echo "  ok: registro -> saída da equipe (a saída esperou ${ESPEROU} ms; nenhuma ativa)"

# ── 5. registro segura; escrita direta do app no meio: recusada na hora ─────
equipe_entra
segurar "$COMO_SERVIDOR" "$(registrar "$PROF")" instrucao
no_meio "$COMO_APP" "UPDATE public.device_tokens SET is_active = false WHERE token = '$APARELHO';" "registro -> escrita direta" "na-hora"
printf '%s\n' "$TUDO" | grep -q 'permission denied' \
  || { echo "FALHOU (escrita direta): o UPDATE do app devia ser recusado por falta de privilégio (veio '$R')"; exit 1; }
[ "$(ativas)" = "1" ] \
  || { echo "FALHOU (escrita direta): o registro devia terminar ativo ($(ativas) ativas)"; exit 1; }
echo "  ok: registro -> escrita direta (recusada sem esperar a trava; o registro ficou ativo)"

OK=1
