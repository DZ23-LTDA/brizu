#!/bin/sh
# Concorrência REAL da troca de dono do token de push (migração
# 20261124002110), com duas conexões ao banco local, as duas registrando o MESMO
# token para contas diferentes da mesma loja:
#   1. A (a dona) registra e segura; B (a cliente) registra no meio: B ESPERA a
#      trava do token e, no fim, há exatamente UMA linha ativa (a da cliente);
#   2. o inverso: A (a cliente) segura, B (a dona) no meio: B espera e, no fim,
#      exatamente uma ativa (a da dona).
# Sem a trava consultiva do token, a segunda conexão não espera a primeira: as
# duas passariam pela desativação e a segunda batia no índice único parcial
# (erro) — a prova cai. Sem o índice, a prova SQL (registrar-token-aparelho.sql)
# cai na gravação direta da segunda linha ativa.
# Rodar: sh tests/sql/registrar-token-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-token
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000021101
CLI=00000000-0000-4000-8000-000000021102
LOJA=00000000-0000-4000-8000-000000021103
EMAIL_DONA=conc-token-dona@teste.invalid
EMAIL_CLI=conc-token-cli@teste.invalid
SLUG=conc-token-teste
APARELHO=conc-token-aparelho-unico

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-token-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from auth.users where (id='$DONA' and email='$EMAIL_DONA') or (id='$CLI' and email='$EMAIL_CLI'))
  + (select count(*) from public.device_tokens where token='$APARELHO')"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id='$DONA' and coalesce(email, '') <> '$EMAIL_DONA')
                 + (select count(*) from auth.users where id='$CLI' and coalesce(email, '') <> '$EMAIL_CLI')
                 + (select count(*) from public.shops where id='$LOJA' and coalesce(slug, '') <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.device_tokens where token='$APARELHO';
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shop_members where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from auth.users where (id='$DONA' and email='$EMAIL_DONA') or (id='$CLI' and email='$EMAIL_CLI');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar registrar-token-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: token concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta registrar-token-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: token concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('registrar-token-concorrencia', 0));\n" "$TOKEN" \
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

# a loja, a dona (membro) e a cliente (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONA', '$EMAIL_DONA'), ('$CLI', '$EMAIL_CLI');
INSERT INTO public.shops (id, owner_id, name, slug) VALUES ('$LOJA', '$DONA', 'Conc Token', '$SLUG');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONA', 'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES ('$LOJA', 'Cliente Conc Token', '11900000299', '$CLI');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
COMO_SERVIDOR="SET ROLE service_role; SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
# $1 = a conta que registra o aparelho
registrar() {
  echo "SELECT public.registrar_token_aparelho('$LOJA', '$1', '$APARELHO', 'android')"
}
ativas() { $DB -c "select count(*) from public.device_tokens where token = '$APARELHO' and is_active"; }
dono_ativo() { $DB -c "select user_id from public.device_tokens where token = '$APARELHO' and is_active"; }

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

# ── 1. a dona registra e segura; a cliente registra o mesmo aparelho no meio ──
segurar "$COMO_SERVIDOR" "$(registrar "$DONA")"
no_meio "$COMO_SERVIDOR" "$(registrar "$CLI");" "dona -> cliente"
[ "$RA" = "true" ] && [ "$R" = "t" ] \
  || { echo "FALHOU (dona -> cliente): os dois registros deviam dar certo (A='$RA', B='$R')"; exit 1; }
[ "$(ativas)" = "1" ] && [ "$(dono_ativo)" = "$CLI" ] \
  || { echo "FALHOU (dona -> cliente): devia sobrar exatamente uma ativa, a da cliente ($(ativas) ativas)"; exit 1; }
echo "  ok: dona -> cliente (a segunda esperou ${ESPEROU} ms; uma ativa, a da cliente)"

# ── 2. o inverso: a cliente segura; a dona registra no meio ──────────────────
segurar "$COMO_SERVIDOR" "$(registrar "$CLI")"
no_meio "$COMO_SERVIDOR" "$(registrar "$DONA");" "cliente -> dona"
[ "$RA" = "true" ] && [ "$R" = "t" ] \
  || { echo "FALHOU (cliente -> dona): os dois registros deviam dar certo (A='$RA', B='$R')"; exit 1; }
[ "$(ativas)" = "1" ] && [ "$(dono_ativo)" = "$DONA" ] \
  || { echo "FALHOU (cliente -> dona): devia sobrar exatamente uma ativa, a da dona ($(ativas) ativas)"; exit 1; }
echo "  ok: cliente -> dona (a segunda esperou ${ESPEROU} ms; uma ativa, a da dona)"

OK=1
