#!/bin/sh
# Concorrência do aviso "cliente pediu atendente humano" (gatilho
# detect_human_handoff, sem migração nova: prova de que a deduplicação já é
# segura). Duas mensagens da MESMA conversa, em duas conexões ao mesmo tempo,
# não podem criar duas notificações (platform_notifications).
#
# Por que é seguro: o gatilho faz o UPDATE da conversa ANTES do IF NOT EXISTS
# da notificação. O UPDATE trava a linha; a segunda mensagem espera o commit
# da primeira e, em READ COMMITTED, o NOT EXISTS dela já vê a notificação.
# Se alguém mover a checagem para antes do UPDATE, esta prova cai (2 avisos).
#
# Roteiro: A grava a mensagem (trava a conversa e cria a notificação) e fica
# parada num PORTEIRO (lock consultivo de outra sessão), com a transação
# aberta. B grava outra mensagem pedindo humano e a prova confere, em
# pg_stat_activity, que B está parada esperando a trava de A. Só então o
# porteiro solta. Nada depende de tempo fixo (o docker exec demora no Windows).
# Cada conexão de fundo leva application_name único desta execução; a limpeza
# encerra só essas sessões e confere que nada sobrou.
# Rodar: sh tests/sql/pedido-humano-concorrencia.sh   (apaga os dados no fim)
set -eu
CT=brizu-supabase-db
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
DB="docker exec -i $CT $PSQL"
RUN="handoff-corrida-$$"
# ids NOVOS a cada execução (nunca fixos): a limpeza só apaga o que esta
# execução criou e não tem como atingir dado alheio do banco compartilhado
DONO=$($DB -c "select gen_random_uuid()")
CONV=$($DB -c "select gen_random_uuid()")
# conversa só do aviso (caso webhook x webhook): não precisa existir a conversa
CONV2=$($DB -c "select gen_random_uuid()")
SLUG="handoff-corrida-$(echo "$DONO" | cut -c1-8)"
CLAIMS="{\"sub\":\"$DONO\",\"role\":\"authenticated\"}"
TMP=$(mktemp -d)
LOJA=""
DA_VEZ=0
CRIADO=0

# conexão de fundo identificada: $1 = sufixo do application_name
fundo() { docker exec -i -e "PGAPPNAME=$RUN-$1" $CT $PSQL; }

apagar_dados() {
  # só o que ESTA execução criou (ids gerados acima)
  [ "$CRIADO" = "1" ] || return 0
  $DB -c "set statement_timeout='15s';
    delete from public.platform_notifications
     where kind='whatsapp.human_handoff' and metadata->>'conversation_id' in ('$CONV','$CONV2');
    delete from public.platform_notifications
     where kind='whatsapp.human_handoff' and source_shop_id = (select id from public.shops where slug='$SLUG' and owner_id='$DONO');
    delete from public.whatsapp_messages where conversation_id='$CONV';
    delete from public.whatsapp_conversations where id='$CONV';
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO';" >/dev/null 2>&1 || true
}

OK=0
limpar() {
  ST=$?
  # 1) derruba as sessões desta execução, menos o trinco (que segura a exclusão
  # mútua até a limpeza terminar)
  OUTRAS="application_name like '$RUN-%' and application_name <> '$RUN-trinco'"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  # 2) só apaga os dados de teste se esta execução tinha o trinco; a limpeza
  # entra no resultado
  if [ "$DA_VEZ" = "1" ]; then
    for _ in 1 2 3; do
      apagar_dados
      SOBRA=$($DB -c "select 'lojas=' || (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO') || ' usuarios=' || (select count(*) from auth.users where id='$DONO') || ' avisos=' || (select count(*) from public.platform_notifications where kind='whatsapp.human_handoff' and metadata->>'conversation_id' in ('$CONV','$CONV2')) || ' conversas=' || (select count(*) from public.whatsapp_conversations where id='$CONV') || ' mensagens=' || (select count(*) from public.whatsapp_messages where conversation_id='$CONV') || ' sessoes=' || (select count(*) from pg_stat_activity where $OUTRAS)" 2>/dev/null || echo erro)
      [ "$SOBRA" = "lojas=0 usuarios=0 avisos=0 conversas=0 mensagens=0 sessoes=0" ] && break
      sleep 5
    done
    if [ "$SOBRA" != "lojas=0 usuarios=0 avisos=0 conversas=0 mensagens=0 sessoes=0" ]; then
      echo "FALHOU: a limpeza não terminou (sobras: $SOBRA)"
      OK=0
      ST=1
    fi
  fi
  # 3) por último, solta o trinco e recolhe os processos de fundo
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name like '$RUN-%'" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-%'" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do kill "$J" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: pedido humano concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

docker exec $CT true >/dev/null 2>&1 \
  || { echo "FALHOU: o contêiner $CT não responde (Docker fora do ar?)"; exit 1; }

# TRINCO: uma execução por vez (os ids já são únicos; o trinco evita duas provas
# disputando o banco ao mesmo tempo)
printf "SELECT pg_sleep(900) WHERE pg_try_advisory_lock(hashtextextended('pedido-humano-concorrencia', 0));\n" \
  | fundo trinco >/dev/null 2>&1 &
PT=$!
for _ in $(seq 1 120); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }
DA_VEZ=1

# ids novos: nada pode existir com eles antes de começar
ANTES=$($DB -c "select (select count(*) from auth.users where id='$DONO') + (select count(*) from public.shops where slug='$SLUG') + (select count(*) from public.whatsapp_conversations where id='$CONV')")
[ "$ANTES" = "0" ] || { echo "FALHOU: colisão de ids gerados ($ANTES)"; exit 1; }
CRIADO=1

$DB > "$TMP/loja" <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$SLUG@teste.invalid',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','$CLAIMS',false) \g /dev/null
SELECT public.brizu_criar_empresa('Corrida Handoff','$SLUG',ARRAY['salao']);
SQL
LOJA=$(tail -1 "$TMP/loja")
echo "$LOJA" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' \
  || { echo "FALHOU: a loja de teste não foi criada ('$LOJA')"; exit 1; }
ID=$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO'")
[ "$ID" = "1" ] || { echo "FALHOU: a loja devolvida não é a de teste ('$LOJA')"; exit 1; }
$DB -c "INSERT INTO public.whatsapp_conversations (id, shop_id, phone, contact_name, status)
        VALUES ('$CONV', '$LOJA', '5561900001700', 'Corrida 001700', 'open')" >/dev/null

# espera a sessão de fundo $1 cumprir a condição $2 em pg_stat_activity
esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}

# PORTEIRO: segura um lock consultivo; A para nele com a transação aberta
GATE="hashtextextended('$RUN', 0)"
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro >/dev/null 2>&1 &
PP=$!
esperar_sessao porteiro "wait_event='PgSleep'"

# A: pede humano (o gatilho trava a conversa e cria o aviso) e para no porteiro
printf "BEGIN;
INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
VALUES ('%s', '%s', 'inbound', 'quero falar com um atendente');
SELECT pg_advisory_xact_lock_shared(%s);
COMMIT;
" "$CONV" "$LOJA" "$GATE" | fundo A > "$TMP/A" 2>&1 &
PA=$!
esperar_sessao A "wait_event_type='Lock' and wait_event='advisory'"

# B: outra mensagem da mesma conversa pedindo humano, com A ainda aberta
printf "INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
VALUES ('%s', '%s', 'inbound', 'cadê o atendente? quero um humano');
" "$CONV" "$LOJA" | fundo B > "$TMP/B" 2>&1 &
PB=$!
# B tem de estar PARADA esperando a trava de A (linha da conversa): é isso que
# torna o caso uma corrida de verdade
esperar_sessao B "wait_event_type='Lock' and wait_event in ('transactionid','tuple')"

# porteiro vivo até aqui (senão A foi solta antes da hora e a prova não vale)
V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro' and wait_event='PgSleep'")
[ "$V" = "1" ] || { echo "FALHOU: o porteiro expirou antes da hora (prova inconclusiva)"; exit 1; }
$DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro'" >/dev/null
wait $PP 2>/dev/null || true
wait $PA || { echo "FALHOU: a mensagem A deu erro: $(cat "$TMP/A")"; exit 1; }
wait $PB || { echo "FALHOU: a mensagem B deu erro: $(cat "$TMP/B")"; exit 1; }

M=$($DB -c "select count(*) from public.whatsapp_messages where conversation_id='$CONV' and direction='inbound'")
[ "$M" = "2" ] || { echo "FALHOU: as duas mensagens deveriam ter sido gravadas ($M)"; exit 1; }
N=$($DB -c "select count(*) from public.platform_notifications
             where kind = 'whatsapp.human_handoff'
               and source_shop_id = '$LOJA'
               and metadata->>'conversation_id' = '$CONV'")
[ "$N" = "1" ] || { echo "FALHOU: duas mensagens simultâneas criaram $N notificações (esperado 1)"; exit 1; }

# ── 2) webhook x webhook (migração 20261124001700): dois INSERTs diretos do aviso
# da mesma conversa, sem passar pela mensagem (como o notifyHumanHandoff do
# webhook faz). O gatilho de platform_notifications trava por conversa: B espera
# A e, depois, é descartado (1 aviso só).
AVISO="INSERT INTO public.platform_notifications (kind, severity, title, message, source_shop_id, metadata)
VALUES ('whatsapp.human_handoff', 'warning', 'Cliente pediu atendente humano', 'teste', '$LOJA',
        jsonb_build_object('conversation_id', '$CONV2'));"
printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro2 >/dev/null 2>&1 &
PP=$!
esperar_sessao porteiro2 "wait_event='PgSleep'"
printf "BEGIN;\n%s\nSELECT pg_advisory_xact_lock_shared(%s);\nCOMMIT;\n" "$AVISO" "$GATE" | fundo W1 > "$TMP/W1" 2>&1 &
PA=$!
esperar_sessao W1 "wait_event_type='Lock' and wait_event='advisory'"
printf "%s\n" "$AVISO" | fundo W2 > "$TMP/W2" 2>&1 &
PB=$!
# W2 parada na trava da conversa (advisory do gatilho), com W1 aberta
esperar_sessao W2 "wait_event_type='Lock' and wait_event='advisory'"
V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro2' and wait_event='PgSleep'")
[ "$V" = "1" ] || { echo "FALHOU: o porteiro 2 expirou antes da hora (prova inconclusiva)"; exit 1; }
$DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro2'" >/dev/null
wait $PP 2>/dev/null || true
wait $PA || { echo "FALHOU: o aviso W1 deu erro: $(cat "$TMP/W1")"; exit 1; }
wait $PB || { echo "FALHOU: o aviso W2 deu erro: $(cat "$TMP/W2")"; exit 1; }
N2=$($DB -c "select count(*) from public.platform_notifications
              where kind = 'whatsapp.human_handoff' and source_shop_id = '$LOJA'
                and metadata->>'conversation_id' = '$CONV2'")
[ "$N2" = "1" ] || { echo "FALHOU: dois avisos simultâneos do webhook criaram $N2 (esperado 1)"; exit 1; }

# ── 3) aviso sem conversa: não trava nem é descartado (dois entram)
$DB -c "INSERT INTO public.platform_notifications (kind, severity, title, source_shop_id, metadata)
        SELECT 'whatsapp.human_handoff', 'warning', 'sem conversa', '$LOJA', '{}'::jsonb
          FROM generate_series(1,2)" >/dev/null
N3=$($DB -c "select count(*) from public.platform_notifications
              where kind = 'whatsapp.human_handoff' and source_shop_id = '$LOJA'
                and metadata->>'conversation_id' is null")
[ "$N3" = "2" ] || { echo "FALHOU: aviso sem conversa não pode ser descartado ($N3, esperado 2)"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1