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
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
DB="docker exec -i $CT $PSQL"
PFX=handoff-corrida
# a execução ganha um TOKEN ao se registrar (posse por execução, R15)
RUN="$PFX-sem-execucao"
TOKEN=""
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
fundo() {
  { printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"; cat; } \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-$1" $CT $PSQL
}

# ── limpeza por MARCADOR (R15): sobras de execuções mortas desta prova ──────────
# os ids são aleatórios, então o marcador é a dona MARCADA no registro sob
# token morto desta prova (com o e-mail <slug>@teste.invalid) e a loja de slug
# 'handoff-corrida-<8 hex>' dela, o aviso que esta prova insere direto
# (metadata.prova + token REGISTRADO desta prova e morto) e o application_name 'handoff-corrida-<token>-...'. Os avisos saem ANTES da loja: a
# FK deles é ON DELETE SET NULL e, sem loja, só o metadata.prova os acharia.
. "$(dirname "$0")/lib/limpeza-comum.inc"
MARCA_PROVA=pedido-humano-concorrencia
# inclui o nome da versão anterior (PID decimal no lugar do token): sessão
# dela no ar conta como desconhecida e a limpeza recusa (nunca a derruba)
SESSOES_DA_PROVA="(application_name ~ '^handoff-corrida-[0-9a-f]{12}(-|\$)'
    or application_name ~ '^handoff-corrida-[0-9]+(-|\$)')"
# posse no banco: só a dona MARCADA (provas_concorrencia.usuarios) sob token
# MORTO desta prova, e ainda com o e-mail/slug que a prova dá a ela
DONAS_MARCADAS="select u.id from auth.users u
    join provas_concorrencia.usuarios m on m.usuario_id = u.id
    join provas_concorrencia.execucoes e on e.token = m.token
  where e.prova = '$PFX' and not provas_concorrencia.viva(e.token)
    and u.email ~ '^handoff-corrida-[0-9a-f]{8}@teste\\.invalid\$'"
LOJAS_MARCADAS="select s.id from public.shops s join auth.users u on u.id = s.owner_id
  where u.id in ($DONAS_MARCADAS)
    and s.slug ~ '^handoff-corrida-[0-9a-f]{8}\$' and u.email = s.slug || '@teste.invalid'"
APAGAR_MARCADOR="delete from public.platform_notifications
     where kind = 'whatsapp.human_handoff'
       and (source_shop_id in ($LOJAS_MARCADAS)
            or (metadata->>'prova' = '$MARCA_PROVA' and source_shop_id is null
                and metadata->>'execucao' ~ '^[0-9a-f]{12}\$'
                and exists (select 1 from provas_concorrencia.execucoes e
                             where e.token = metadata->>'execucao' and e.prova = '$PFX')
                and not provas_concorrencia.viva(metadata->>'execucao')));
  delete from public.whatsapp_messages where conversation_id in
    (select id from public.whatsapp_conversations where shop_id in ($LOJAS_MARCADAS));
  delete from public.whatsapp_conversations where shop_id in ($LOJAS_MARCADAS);
  delete from public.platform_audit_log where target_user_id in ($DONAS_MARCADAS);
  delete from public.shops where id in ($LOJAS_MARCADAS);
  delete from auth.users where id in ($DONAS_MARCADAS)
    and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);"
CONTAR_MARCADOR="select (select count(*) from ($LOJAS_MARCADAS) l)
  + (select count(*) from ($DONAS_MARCADAS) d)
  + (select count(*) from public.platform_audit_log where target_user_id in ($DONAS_MARCADAS))
  + (select count(*) from public.platform_notifications where kind = 'whatsapp.human_handoff'
       and (source_shop_id in ($LOJAS_MARCADAS)
            or (metadata->>'prova' = '$MARCA_PROVA' and source_shop_id is null
                and metadata->>'execucao' ~ '^[0-9a-f]{12}\$'
                and exists (select 1 from provas_concorrencia.execucoes e
                             where e.token = metadata->>'execucao' and e.prova = '$PFX')
                and not provas_concorrencia.viva(metadata->>'execucao'))))
  + (select count(*) from public.whatsapp_conversations where shop_id in ($LOJAS_MARCADAS))
  + (select count(*) from public.whatsapp_messages where conversation_id in
       (select id from public.whatsapp_conversations where shop_id in ($LOJAS_MARCADAS)))"
# dados que sobraram de execução morta: só com o trinco desta (ou no --limpar,
# depois de confirmar que não há execução viva)
apagar_sobras() {
  apagar_e_conferir "$APAGAR_MARCADOR" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity where $SESSOES_DA_PROVA
        and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar pedido-humano-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: pedido humano concorrência"
  exit 0
fi

OK=0
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  # 1) derruba as sessões desta execução, menos o trinco (que segura a exclusão
  # mútua até a limpeza terminar)
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  # 2) só apaga os dados de teste se esta execução tinha o trinco; a limpeza
  # entra no resultado
  if [ "$DA_VEZ" = "1" ] && [ "$CRIADO" = "1" ] && trinco_ainda_desta pedido-humano-concorrencia; then
    # a limpeza entra no resultado (5 tentativas de 120 s; 3 de 15 s deixaram
    # sobra sob carga — R15)
    if ! apagar_e_conferir "
        delete from public.platform_notifications
         where kind='whatsapp.human_handoff' and metadata->>'conversation_id' in ('$CONV','$CONV2');
        delete from public.platform_notifications
         where kind='whatsapp.human_handoff' and source_shop_id = (select id from public.shops where slug='$SLUG' and owner_id='$DONO');
        delete from public.whatsapp_messages where conversation_id='$CONV';
        delete from public.whatsapp_conversations where id='$CONV';
        -- criar o estabelecimento anota a entrada da dona na equipe, e a anotação fica depois dele
        delete from public.platform_audit_log where target_user_id='$DONO';
        delete from public.shops where slug='$SLUG' and owner_id='$DONO';
        delete from auth.users where id='$DONO' and email='$SLUG@teste.invalid';" \
        "select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
          + (select count(*) from auth.users where id='$DONO' and email='$SLUG@teste.invalid')
          + (select count(*) from public.platform_audit_log where target_user_id='$DONO')
          + (select count(*) from public.platform_notifications where kind='whatsapp.human_handoff' and metadata->>'conversation_id' in ('$CONV','$CONV2'))
          + (select count(*) from public.whatsapp_conversations where id='$CONV')
          + (select count(*) from public.whatsapp_messages where conversation_id='$CONV')
          + (select count(*) from pg_stat_activity where $OUTRAS)"; then
      OK=0
      ST=1
    fi
  fi
  # 3) por último, solta o trinco e recolhe os processos de fundo
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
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

# sessões de execução morta (inclusive um trinco órfão que travaria esta); os
# DADOS que ela deixou só saem depois que esta execução tiver o trinco
# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (os ids já são únicos; o trinco evita duas provas
# disputando o banco ao mesmo tempo)
printf "SELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('pedido-humano-concorrencia', 0));\n" \
  | fundo trinco >/dev/null 2>&1 &
PT=$!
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

# ids novos: nada pode existir com eles antes de começar
ANTES=$($DB -c "select (select count(*) from auth.users where id='$DONO') + (select count(*) from public.shops where slug='$SLUG') + (select count(*) from public.whatsapp_conversations where id='$CONV')")
[ "$ANTES" = "0" ] || { echo "FALHOU: colisão de ids gerados ($ANTES)"; exit 1; }
# a dona fica marcada como desta execução ANTES de existir
marcar_usuario "$DONO" || { echo "FALHOU: não consegui marcar a dona desta execução"; exit 1; }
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
V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta) and wait_event='PgSleep'")
[ "$V" = "1" ] || { echo "FALHOU: o porteiro expirou antes da hora (prova inconclusiva)"; exit 1; }
$DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta)" >/dev/null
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
        jsonb_build_object('conversation_id', '$CONV2', 'prova', '$MARCA_PROVA', 'execucao', '$TOKEN'));"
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
V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro2' and $(registrada_desta) and wait_event='PgSleep'")
[ "$V" = "1" ] || { echo "FALHOU: o porteiro 2 expirou antes da hora (prova inconclusiva)"; exit 1; }
$DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro2' and $(registrada_desta)" >/dev/null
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