#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002410 (fila de
# mídia, estratégia 2: o pedido mora no banco). Duas sessões de verdade, e a
# sessão A segura a transação aberta até B estar PARADA numa trava (conferido
# em pg_stat_activity):
#   abrir x abrir     a MESMA pessoa abre na MESMA conversa ao mesmo tempo
#                     (duas abas): B espera A e devolve o MESMO pedido
#                     (novo = false); fica UM pedido aberto;
#   enfileirar x cancelar  A enfileira; B cancela: B espera e responde
#                     'enfileirado' (mensagem gravada, pedido enfileirado);
#   cancelar x enfileirar  A cancela; B enfileira: B espera e é recusada
#                     (55000, 'media request cancelled'); nenhuma mensagem;
#   enfileirar x abrir  A enfileira; B abre o MESMO arquivo sem "Enviar de
#                     novo" (a tela atrasada): B espera e recebe o pedido já na
#                     fila (novo = false); um envio vivo só.
# Nenhuma transição dupla: o pedido termina num estado só, coerente com a fila.
# Rodar: sh tests/sql/whatsapp-fila-de-midia-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/whatsapp-fila-de-midia-concorrencia.sh --limpar
set -eu
# pasta temporária DESTA prova (nunca TMP/TEMP do ambiente: no Git Bash do
# Windows TMP é a pasta temporária do usuário). Zerada antes de qualquer trap;
# o trap só apaga o que o mktemp criou dentro de /tmp.
PROVA_TMP=""
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-midia
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# marcadores: a atendente de id fixo COM o e-mail desta prova e as conversas
# de telefones fixos dela (nenhum cliente real tem esses telefones)
USU=c2000000-0000-4000-8000-0000000002a0
EMAIL=conc-midia@teste.invalid
# um telefone por corrida (a loja não aceita dois iguais): 5511900002397..99
FONES="'5511900002397','5511900002398','5511900002399'"

# só no banco com as duas marcas de banco local (a prova grava, apaga e derruba
# sessões); vale também para o --limpar
GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

# ── limpeza por MARCADOR (R15): as conversas do telefone desta prova (com o
# que a prova grava nelas) e a atendente de id fixo com o e-mail desta prova;
# sessões 'conc-midia-<token>...'. Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-midia-[0-9a-f]{12}(-|\$)'"
DAS_CONVERSAS="(select id from public.whatsapp_conversations where phone in ($FONES))"
DOS_PEDIDOS="(select id from public.whatsapp_media_pedidos where conversation_id in $DAS_CONVERSAS)"
# o arquivo do pedido mora em <loja>/<conversa>/<pedido>: a conversa da prova marca
DOS_ARQUIVOS="bucket_id='whatsapp-media' and split_part(name, '/', 2) in (select id::text from public.whatsapp_conversations where phone in ($FONES))"
CONTAR_MARCADOR="select (select count(*) from public.whatsapp_conversations where phone in ($FONES))
  + (select count(*) from auth.users where id='$USU' and email='$EMAIL')
  + (select count(*) from public.shop_members where user_id='$USU')
  + (select count(*) from storage.objects where $DOS_ARQUIVOS)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$USU' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id fixo desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.outbox_events where aggregate_id in $DOS_PEDIDOS;
    delete from public.domain_events where aggregate_id in $DOS_PEDIDOS;
    delete from public.whatsapp_messages where conversation_id in $DAS_CONVERSAS;
    -- o arquivo do pedido (linha local, sem blob): só pela chave do storage
    set local storage.allow_delete_query = 'true';
    delete from storage.objects where $DOS_ARQUIVOS;
    delete from public.whatsapp_conversations where phone in ($FONES);
    delete from public.shop_members where user_id='$USU';
    delete from auth.users where id='$USU' and email='$EMAIL';" \
    "select ($CONTAR_MARCADOR) + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trap '' INT TERM HUP
  trinco_limpar whatsapp-fila-de-midia-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: fila de mídia concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  set +e
  trap '' INT TERM HUP
  vida_soltar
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta whatsapp-fila-de-midia-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: fila de mídia concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (marcadores fixos). Se outra já o tem, desiste.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('whatsapp-fila-de-midia-concorrencia', 0));\n" "$TOKEN" \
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

# cenário: a atendente da prova na equipe da primeira loja com dona, e três
# conversas (uma por corrida) assumidas por ela
LOJA=$($DB -c "select id from public.shops where owner_id is not null order by created_at limit 1")
[ -n "$LOJA" ] || { echo "FALHOU: pré-condição: é precisa uma loja com dona no banco local"; exit 1; }
$DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at) values ('$USU', '$EMAIL', now());
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$USU', 'reception');
insert into public.whatsapp_conversations (shop_id, phone, status, pipeline_status, assigned_to, contact_name)
select '$LOJA', '551190000239' || (6 + g), 'open', 'human_active', '$USU', 'corrida-' || g from generate_series(1, 3) g;
SQL
conversa() { $DB -c "select id from public.whatsapp_conversations where phone in ($FONES) and contact_name='corrida-$1'"; }
C1=$(conversa 1); C2=$(conversa 2); C3=$(conversa 3)

PROVA_TMP=$(mktemp -d "/tmp/$PFX.XXXXXX")
LIMITES="SET statement_timeout = '60s'; SET idle_in_transaction_session_timeout = '60s';"
COMO_ELA="SELECT set_config('request.jwt.claims', json_build_object('sub', '$USU', 'role', 'authenticated')::text, true); SET LOCAL ROLE authenticated;"
# A segura a transação até B estar esperando uma trava
ESPERA_B="DO \$\$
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
                         AND wait_event_type = 'Lock');"
# B só começa quando A já fez a sua parte (está no laço de espera)
ESPERA_A="DO \$\$
BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity
                       WHERE application_name = '$RUN' AND pid <> pg_backend_pid()
                         AND query LIKE 'DO %');
    PERFORM pg_sleep(0.1);
  END LOOP;
END \$\$;"

# corre A (de fundo, registrada) e B; $1 = nome, $2 = SQL de A, $3 = SQL de B
correr() {
  reg_db > "$PROVA_TMP/$1-a.out" 2>&1 <<SQL &
$LIMITES
BEGIN;
$COMO_ELA
$2
RESET ROLE;
$ESPERA_B
COMMIT;
SQL
  A=$!
  SAIDA_B=0
  $DB > "$PROVA_TMP/$1-b.out" 2>&1 <<SQL || SAIDA_B=$?
$LIMITES
$ESPERA_A
BEGIN;
$COMO_ELA
$3
COMMIT;
SQL
  SAIDA_A=0
  wait "$A" || SAIDA_A=$?
}
falha() {
  echo "FALHOU: $1"
  for F in "$PROVA_TMP"/*.out; do echo "-- $F:"; cat "$F"; done
  exit 1
}

# 1) abrir x abrir: mesma pessoa, mesma conversa
ABRIR="SELECT 'pedido:' || pedido_id || ':' || novo FROM public.abrir_pedido_de_midia_whatsapp('$C1', 'contrato.pdf', 'application/pdf', 'document', repeat('a', 64));"
correr abrir "$ABRIR" "$ABRIR"
[ "$SAIDA_A" = 0 ] && [ "$SAIDA_B" = 0 ] || falha "abrir x abrir terminou com erro (A=$SAIDA_A B=$SAIDA_B)"
grep -qx 'b-esperou:true' "$PROVA_TMP/abrir-a.out" || falha "abrir x abrir: B não esperou a trava de A"
PA=$(sed -n 's/^pedido:\(.*\):true$/\1/p' "$PROVA_TMP/abrir-a.out")
PB=$(sed -n 's/^pedido:\(.*\):false$/\1/p' "$PROVA_TMP/abrir-b.out")
[ -n "$PA" ] && [ "$PA" = "$PB" ] || falha "abrir x abrir: as duas abas não ficaram com o mesmo pedido (A=$PA B=$PB)"
N=$($DB -c "select count(*) from public.whatsapp_media_pedidos where conversation_id='$C1'")
[ "$N" = "1" ] || falha "abrir x abrir gravou $N pedidos"

# pedidos das outras duas corridas, já com o arquivo no bucket
pedido_com_arquivo() {
  P=$($DB -c "$COMO_ELA SELECT pedido_id FROM public.abrir_pedido_de_midia_whatsapp('$1', 'foto.png', 'image/png', 'image', repeat('a', 64));" | tail -n 1)
  $DB -c "insert into storage.objects (bucket_id, name) values ('whatsapp-media', '$LOJA/$1/$P')" >/dev/null
  echo "$P"
}
P2=$(pedido_com_arquivo "$C2")
P3=$(pedido_com_arquivo "$C3")
[ -n "$P2" ] && [ -n "$P3" ] || falha "não consegui abrir os pedidos das corridas 2 e 3"

# 2) enfileirar x cancelar: A enfileira primeiro; B cancela e responde enfileirado
correr fila-cancela \
  "SELECT 'msg:' || message_id FROM public.enqueue_whatsapp_media('$P2', 'image/png', 'foto.png', NULL);" \
  "SELECT 'cancelar:' || public.cancelar_pedido_de_midia_whatsapp('$C2', '$P2');"
[ "$SAIDA_A" = 0 ] && [ "$SAIDA_B" = 0 ] || falha "enfileirar x cancelar terminou com erro (A=$SAIDA_A B=$SAIDA_B)"
grep -qx 'b-esperou:true' "$PROVA_TMP/fila-cancela-a.out" || falha "enfileirar x cancelar: B não esperou a trava de A"
grep -qx 'cancelar:enfileirado' "$PROVA_TMP/fila-cancela-b.out" || falha "enfileirar x cancelar: o cancelamento devia responder enfileirado"
E2=$($DB -c "select estado || ':' || (select count(*) from public.whatsapp_messages where id='$P2') from public.whatsapp_media_pedidos where id='$P2'")
[ "$E2" = "enfileirado:1" ] || falha "enfileirar x cancelar: estado/mensagem errados ($E2)"

# 3) cancelar x enfileirar: A cancela primeiro; B enfileira e é recusada
correr cancela-fila \
  "SELECT 'cancelar:' || public.cancelar_pedido_de_midia_whatsapp('$C3', '$P3');" \
  "SELECT 'msg:' || message_id FROM public.enqueue_whatsapp_media('$P3', 'image/png', 'foto.png', NULL);"
[ "$SAIDA_A" = 0 ] || falha "cancelar x enfileirar: A terminou com erro"
[ "$SAIDA_B" != 0 ] || falha "cancelar x enfileirar: B enfileirou um pedido cancelado"
grep -qx 'b-esperou:true' "$PROVA_TMP/cancela-fila-a.out" || falha "cancelar x enfileirar: B não esperou a trava de A"
grep -q 'media request cancelled' "$PROVA_TMP/cancela-fila-b.out" || falha "cancelar x enfileirar: B devia ser recusada por 'media request cancelled'"
E3=$($DB -c "select estado || ':' || (select count(*) from public.whatsapp_messages where id='$P3') from public.whatsapp_media_pedidos where id='$P3'")
[ "$E3" = "cancelado:0" ] || falha "cancelar x enfileirar: estado/mensagem errados ($E3)"

# 4) enfileirar x abrir o MESMO arquivo (a tela atrasada): o cancelado libera,
# então a corrida 3 abre um pedido novo do mesmo arquivo; A o enfileira e B, sem
# "Enviar de novo", abre o mesmo arquivo: B espera e recebe o pedido JÁ na fila
# (novo = false, enfileirado). Nunca uma segunda linha viva do mesmo envio.
P4=$(pedido_com_arquivo "$C3")
[ -n "$P4" ] && [ "$P4" != "$P3" ] || falha "o cancelado devia liberar um pedido novo do mesmo arquivo (P4=$P4)"
correr fila-abrir \
  "SELECT 'msg:' || message_id FROM public.enqueue_whatsapp_media('$P4', 'image/png', 'foto.png', NULL);" \
  "SELECT 'pedido:' || pedido_id || ':' || novo || ':' || pedido_estado FROM public.abrir_pedido_de_midia_whatsapp('$C3', 'foto.png', 'image/png', 'image', repeat('a', 64));"
[ "$SAIDA_A" = 0 ] && [ "$SAIDA_B" = 0 ] || falha "enfileirar x abrir terminou com erro (A=$SAIDA_A B=$SAIDA_B)"
grep -qx 'b-esperou:true' "$PROVA_TMP/fila-abrir-a.out" || falha "enfileirar x abrir: B não esperou a trava de A"
grep -qx "pedido:$P4:false:enfileirado" "$PROVA_TMP/fila-abrir-b.out" || falha "enfileirar x abrir: a abertura atrasada devia receber o pedido da fila"
N=$($DB -c "select count(*) from public.whatsapp_media_pedidos where conversation_id='$C3' and estado <> 'cancelado'")
[ "$N" = "1" ] || falha "enfileirar x abrir deixou $N envios vivos do mesmo arquivo"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
