#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002200:
# reivindicação e restauração do MESMO perfil ao mesmo tempo.
#   - o perfil não reivindicado tem pedido de remoção em vigor (fora da vitrine);
#   - a sessão A reivindica (grava claimed_shop_id: trava o perfil e, pelo
#     gatilho, o pedido) e segura a transação aberta;
#   - a sessão B pede "restaurar" pela função da plataforma enquanto A está
#     aberta: tem de ESPERAR a trava do perfil (mesma ordem de travas: perfil e
#     depois pedido) e, quando A confirma, achar o pedido já encerrado pela
#     reivindicação ('pedido_ja_resolvido'), sem deadlock.
# Com a ordem invertida (pedido e depois perfil), A e B se travariam em cruz e
# o PostgreSQL abortaria uma delas (deadlock).
# Rodar: sh tests/sql/remocao-do-catalogo-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/remocao-do-catalogo-concorrencia.sh --limpar
set -eu
# pasta temporária DESTA prova (nunca TMP/TEMP do ambiente: no Git Bash do
# Windows TMP é a pasta temporária do usuário). Zerada antes de qualquer trap;
# o trap só apaga o que o mktemp criou dentro de /tmp.
PROVA_TMP=""
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-remocao
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# marcador: o slug fixo desta prova (nenhum estabelecimento real usa esse slug)
SLUG=prova-corrida-remocao

# só no banco com as duas marcas de banco local (a prova grava e apaga
# pré-cadastro, pedido e auditoria)
GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

# ── limpeza por MARCADOR (R15): pré-cadastro, pedido, importação e auditoria
# do slug desta prova; sessões 'conc-remocao-<token>...'. Os dados de marcador
# só saem com o TRINCO desta execução (ou no --limpar, sem execução viva). Ver
# tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-remocao-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.catalog_removal_requests where slug='$SLUG')
  + (select count(*) from public.pre_registered_businesses where slug='$SLUG')
  + (select count(*) from public.marketplace_imports where filename='$SLUG.csv')
  + (select count(*) from public.platform_audit_log where metadata->>'slug'='$SLUG')"
apagar_sobras() {
  apagar_e_conferir "delete from public.platform_audit_log where metadata->>'slug'='$SLUG';
delete from public.catalog_removal_requests where slug='$SLUG';
delete from public.pre_registered_businesses where slug='$SLUG';
delete from public.marketplace_imports where filename='$SLUG.csv';" \
    "select ($CONTAR_MARCADOR) + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trap '' INT TERM HUP
  trinco_limpar remocao-do-catalogo-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: remoção do catálogo concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  # um TERM/INT ou um erro no meio da limpeza não pode cortá-la (sobraria dado
  # e registro)
  set +e
  trap '' INT TERM HUP
  vida_soltar
  # 1) derruba as sessões de trabalho desta execução (só as registradas sob o
  # token), menos o trinco e a vida: a reivindicação aberta de A seguraria o
  # perfil e travaria o DELETE
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # 2) a limpeza entra no resultado: sobra é falha (só com o trinco)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta remocao-do-catalogo-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # 3) por último, solta o trinco e encerra a execução (sessões e registro)
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  [ -n "$PROVA_TMP" ] && [ -d "$PROVA_TMP" ] && case "$PROVA_TMP" in /tmp/*) rm -rf -- "$PROVA_TMP" ;; esac
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: remoção do catálogo concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (slug fixo). Se outra já o tem, desiste.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('remocao-do-catalogo-concorrencia', 0));\n" "$TOKEN" \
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
# com o trinco, nenhuma outra execução está viva: o que tiver o marcador é sobra
apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

PROVA_TMP=$(mktemp -d "/tmp/$PFX.XXXXXX")
LIMITES="SET statement_timeout = '60s'; SET idle_in_transaction_session_timeout = '60s';"

# semente confirmada: perfil não reivindicado, com pedido de remoção em vigor
PEDIDO=$($DB <<SQL | tail -1
WITH u AS (SELECT id FROM auth.users ORDER BY created_at LIMIT 1),
imp AS (
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  SELECT id, '$SLUG.csv', 'BARBER', 'manual' FROM u RETURNING id
)
INSERT INTO public.pre_registered_businesses (
  import_id, source, source_url, slug, status, readiness, identity_classification,
  record_hash, name, normalized_name, city, state, services,
  catalog_classification, provenance_status, catalog_visible, vertical
)
SELECT imp.id, 'teste', 'https://teste.invalid/$SLUG', '$SLUG', 'INVITED', 'READY', 'UNIQUE',
       encode(sha256(convert_to('$SLUG', 'UTF8')), 'hex'), 'Prova Corrida Remocao', 'prova corrida remocao',
       'Cidade Corrida', 'ZZ', '[{"nome":"Corte"}]', 'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER'
  FROM imp;
SELECT public.brizu_pedir_remocao_do_catalogo('$SLUG', NULL, NULL, false)->>'id';
SQL
)
LOJA=$($DB -c "SELECT s.id FROM public.shops s WHERE NOT EXISTS (SELECT 1 FROM public.pre_registered_businesses p WHERE p.claimed_shop_id = s.id) ORDER BY s.created_at LIMIT 1;")
ATOR=$($DB -c "SELECT id FROM auth.users ORDER BY created_at LIMIT 1;")
[ -n "$PEDIDO" ] && [ -n "$LOJA" ] && [ -n "$ATOR" ] || { echo "FALHOU: semente incompleta"; exit 1; }

# A (registrada, de fundo): reivindica e segura a transação até B estar
# esperando a trava
reg_db > "$PROVA_TMP/a.out" 2>&1 <<SQL &
$LIMITES
BEGIN;
UPDATE public.pre_registered_businesses
   SET claimed_shop_id = '$LOJA', claimed_by = '$ATOR', claimed_at = now()
 WHERE slug = '$SLUG';
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND wait_event_type = 'Lock');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
SELECT pg_stat_clear_snapshot();
SELECT 'b-esperou:' || EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND wait_event_type = 'Lock');
COMMIT;
SQL
A=$!

# B: assim que A reivindicou (está no laço), a plataforma pede "restaurar"
SAIDA_B=0
$DB > "$PROVA_TMP/b.out" 2>&1 <<SQL || SAIDA_B=$?
$LIMITES
DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND query LIKE 'DO %');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;
BEGIN;
SET LOCAL ROLE service_role;
DO \$\$
BEGIN
  PERFORM public.brizu_resolver_pedido_de_remocao('$PEDIDO', 'restaurar', 'prova de corrida', '$ATOR');
  RAISE NOTICE 'b:restaurou';
EXCEPTION WHEN raise_exception THEN
  RAISE NOTICE 'b:%', SQLERRM;
END \$\$;
COMMIT;
SQL
SAIDA_A=0
wait "$A" || SAIDA_A=$?

falha() {
  echo "FALHOU: $1"
  echo "-- A (saída $SAIDA_A):"; cat "$PROVA_TMP/a.out"
  echo "-- B (saída $SAIDA_B):"; cat "$PROVA_TMP/b.out"
  exit 1
}
[ "$SAIDA_A" = 0 ] || falha "a reivindicação (A) terminou com erro"
[ "$SAIDA_B" = 0 ] || falha "a restauração (B) terminou com erro (deadlock?)"
grep -qx 'b-esperou:true' "$PROVA_TMP/a.out" || falha "B não esperou a trava do perfil enquanto A estava aberta"
grep -q 'b:pedido_ja_resolvido' "$PROVA_TMP/b.out" || falha "B deveria achar o pedido já encerrado pela reivindicação"
FINAL=$($DB -c "SELECT p.catalog_visible::text || '|' || (p.removal_requested_at IS NULL)::text || '|' || r.status
                  FROM public.pre_registered_businesses p
                  JOIN public.catalog_removal_requests r ON r.pre_registration_id = p.id
                 WHERE p.slug = '$SLUG';")
[ "$FINAL" = "true|true|superado_por_reivindicacao" ] || falha "estado final inesperado: $FINAL"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
