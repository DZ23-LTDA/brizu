#!/bin/sh
# Teste de CORRIDA das funções que apagam conta de cliente
# (excluir_conta_de_cliente e concluir_pedido_de_exclusao) no Supabase local,
# com conexões de verdade. As duas travam o pedido (FOR UPDATE) e depois a linha
# do usuário em auth.users antes de conferir vínculos e apagar. Provas:
#   1) duas conclusões simultâneas do MESMO pedido: as duas terminam, o usuário
#      some, o pedido fica concluído e há UMA só linha de auditoria;
#   2) vínculo de equipe gravado durante a exclusão (a gravação chega antes):
#      a exclusão ESPERA e, depois que o vínculo confirma, recusa ("vinculo");
#      o usuário e o pedido pendente ficam;
#   3) exclusão em andamento (chega antes) e vínculo gravado no meio: o vínculo
#      ESPERA e é recusado (CONTA_SEM_EMAIL_CONFIRMADO, 20261124003377); não sobra membro órfão;
#   4) conclusão antes, desistência no meio: a desistência ESPERA e não altera nada; a conta sai e o pedido
#      fica concluído;
#   5) desistência antes, conclusão no meio: a conclusão ESPERA, responde "cancelada" e não apaga a conta.
# As transações concorrentes ficam abertas por um PORTEIRO (lock consultivo de
# outra sessão), sem tempo fixo; um TRINCO impede duas execuções ao mesmo tempo;
# cada conexão de fundo leva application_name único; a limpeza é conferida e
# decide o "ok". Cria usuários, uma loja e pedidos próprios e apaga tudo no fim.
# Rodar: sh tests/sql/exclusao-de-conta-concorrencia.sh
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
DB="docker exec -i $CT $PSQL"
PFX=exc-corrida
# a execução ganha um TOKEN ao se registrar (posse por execução, R15)
RUN="$PFX-sem-execucao"
TOKEN=""
DONO=00000000-0000-4000-8000-0000000ec000
U1=00000000-0000-4000-8000-0000000ec001
U2=00000000-0000-4000-8000-0000000ec002
U3=00000000-0000-4000-8000-0000000ec003
U4=00000000-0000-4000-8000-0000000ec004
U5=00000000-0000-4000-8000-0000000ec005
P1=00000000-0000-4000-8000-0000000ec101
P2=00000000-0000-4000-8000-0000000ec102
P3=00000000-0000-4000-8000-0000000ec103
P4=00000000-0000-4000-8000-0000000ec104
P5=00000000-0000-4000-8000-0000000ec105
SLUG=exc-corrida-teste
TMP=$(mktemp -d)
DA_VEZ=0
OK=0

fundo() {
  { printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"; cat; } \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-$1" $CT $PSQL
}

USUARIOS="'$DONO','$U1','$U2','$U3','$U4','$U5'"
PEDIDOS="'$P1','$P2','$P3','$P4','$P5'"

# ── limpeza por MARCADOR (R15): sobras de execuções mortas desta prova ──────────
# marcador: os ids fixos desta prova (só se forem mesmo dela: o e-mail exato
# que ela dá a cada um; os pedidos com motivo 'corrida' e e-mail exc-1..3), a
# loja de slug fixo e o application_name
# 'exc-corrida-<pid>-...'. Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
# inclui o nome da versão anterior (PID decimal no lugar do token): sessão
# dela no ar conta como desconhecida e a limpeza recusa (nunca a derruba)
SESSOES_DA_PROVA="(application_name ~ '^exc-corrida-[0-9a-f]{12}(-|\$)'
    or application_name ~ '^exc-corrida-[0-9]+(-|\$)')"
CONTAR_MARCADOR="select (select count(*) from auth.users where id in ($USUARIOS))
  + (select count(*) from public.account_deletion_requests where id in ($PEDIDOS))
  + (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from public.shop_members where user_id in ($USUARIOS))
  + (select count(*) from public.platform_audit_log where target_user_id in ($USUARIOS)
                                       or metadata ->> 'pedido_id' in ($PEDIDOS))"
# dados que sobraram de execução morta: só com o trinco desta (ou no --limpar,
# depois de confirmar que não há execução viva)
apagar_sobras() {
  # posse exata: cada id fixo tem de ter o e-mail que esta prova dá a ele
  # ('exc-' + 4 últimos caracteres do id); e-mail nulo ou outro = alheio
  ALHEIOS=$($DB -c "select count(*) from auth.users where id in ($USUARIOS)
    and coalesce(email, '') <> 'exc-' || right(id::text, 4) || '@teste.invalid'")
  [ "$ALHEIOS" = "0" ] || { echo "AVISO: há usuário com id desta prova que não é dela; nada apagado"; return 1; }
  # pedidos de id fixo: só os desta prova. Sempre do usuário fixo da prova; ou
  # pendente como ela cria (motivo 'corrida', e-mail exc-1..5) ou já concluído
  # ou cancelado e anonimizado (e-mail e motivo vazios)
  PEDIDOS_ALHEIOS=$($DB -c "select count(*) from public.account_deletion_requests where id in ($PEDIDOS)
    and not (user_id in ($USUARIOS) and (
          (coalesce(motivo, '') = 'corrida' and coalesce(email, '') ~ '^exc-[1-5]@teste\\.invalid\$')
       or (status in ('concluida', 'cancelada') and coalesce(email, '') = '' and coalesce(motivo, '') = '')))")
  [ "$PEDIDOS_ALHEIOS" = "0" ] || { echo "AVISO: há pedido com id desta prova que não é dela; nada apagado"; return 1; }
  # a auditoria por último: tirar alguém da equipe também a grava (20261124003515)
  apagar_e_conferir "delete from public.account_deletion_requests where id in ($PEDIDOS);
    delete from public.shop_members where user_id in ($USUARIOS);
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id in ($USUARIOS);
    delete from public.platform_audit_log where target_user_id in ($USUARIOS)
       or metadata ->> 'pedido_id' in ($PEDIDOS);" \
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
  trinco_limpar exclusao-de-conta-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: exclusão de conta concorrência"
  exit 0
fi

limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  if [ "$DA_VEZ" = "1" ] && trinco_ainda_desta exclusao-de-conta-concorrencia; then
    # a limpeza entra no resultado. A mesma rotina guardada do --limpar: só
    # apaga ids fixos que sejam mesmo desta prova (e-mail e pedido exatos); se
    # não forem, recusa e preserva (5 tentativas de 120 s — R15)
    if ! apagar_sobras; then
      OK=0
      ST=1
    fi
  fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: exclusão de conta concorrência"; fi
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

# TRINCO: exclusão mútua entre execuções (ids de teste fixos)
# pausas curtas (não uma de 15 min): se a execução for morta, o psql vê o fim da
# entrada entre duas pausas e solta o trinco em segundos
{ printf "SELECT pg_try_advisory_lock(hashtextextended('exclusao-de-conta-concorrencia', 0)) AS pegou \\\\gset\n\\\\if :pegou\n\\\\else\n\\\\quit\n\\\\endif\n"; for _ in $(seq 1 1200); do printf 'SELECT pg_sleep(3);\n'; done; } \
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

# dona com uma loja (para o vínculo de equipe) e cinco clientes com pedido pendente
$DB >/dev/null <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'exc-' || right(u::text, 4) || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[$USUARIOS]::uuid[]) u;
SET ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"$DONO","role":"authenticated"}', false) \g /dev/null
SELECT public.brizu_criar_empresa('Exclusão Corrida', '$SLUG', ARRAY['barbearia']) \g /dev/null
RESET ROLE;
INSERT INTO public.account_deletion_requests (id, user_id, tipo, status, email, motivo)
VALUES ('$P1', '$U1', 'pendente', 'pendente', 'exc-1@teste.invalid', 'corrida'),
       ('$P2', '$U2', 'pendente', 'pendente', 'exc-2@teste.invalid', 'corrida'),
       ('$P3', '$U3', 'pendente', 'pendente', 'exc-3@teste.invalid', 'corrida'),
       ('$P4', '$U4', 'pendente', 'pendente', 'exc-4@teste.invalid', 'corrida'),
       ('$P5', '$U5', 'pendente', 'pendente', 'exc-5@teste.invalid', 'corrida');
SQL
LOJA=$($DB -c "select id from public.shops where slug='$SLUG' and owner_id='$DONO'")
echo "$LOJA" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' \
  || { echo "FALHOU: a loja de teste não foi criada ('$LOJA')"; exit 1; }

esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
NO_PORTEIRO="wait_event_type='Lock' and wait_event='advisory'"
NA_LINHA="wait_event_type='Lock'"

GATE="hashtextextended('$RUN', 0)"
porteiro_fecha() {
  printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro >/dev/null 2>&1 &
  PP=$!
  esperar_sessao porteiro "wait_event='PgSleep'"
}
porteiro_abre() {
  V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta) and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro expirou antes da hora (prova inconclusiva)"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta)" >/dev/null
  wait $PP 2>/dev/null || true
}
ESPERA_PORTEIRO="SELECT pg_advisory_xact_lock_shared($GATE);"
um() { $DB -c "$1"; }

# ── 1) duas conclusões simultâneas do mesmo pedido ────────────────────────────
porteiro_fecha
printf 'BEGIN;\nSELECT public.concluir_pedido_de_exclusao(%s, %s, NULL);\n%s\nCOMMIT;\n' \
  "'$P1'" "'$DONO'" "$ESPERA_PORTEIRO" | fundo a1 > "$TMP/a1" 2>&1 &
PA=$!
esperar_sessao a1 "$NO_PORTEIRO"
printf "SELECT public.concluir_pedido_de_exclusao('%s', '%s', NULL);\n" "$P1" "$DONO" | fundo b1 > "$TMP/b1" 2>&1 &
PB=$!
esperar_sessao b1 "$NA_LINHA"
porteiro_abre
wait $PA || { echo "FALHOU 1a: a primeira conclusão deu erro: $(cat "$TMP/a1")"; exit 1; }
wait $PB || { echo "FALHOU 1b: a segunda conclusão deu erro: $(cat "$TMP/b1")"; exit 1; }
[ "$(head -1 "$TMP/a1")" = "concluida" ] || { echo "FALHOU 1a: '$(cat "$TMP/a1")'"; exit 1; }
[ "$(tail -1 "$TMP/b1")" = "concluida" ] || { echo "FALHOU 1b: '$(tail -1 "$TMP/b1")'"; exit 1; }
R=$(um "select (select count(*) from auth.users where id='$U1') || '|' ||
          (select status from public.account_deletion_requests where id='$P1') || '|' ||
          (select count(*) from public.platform_audit_log where metadata ->> 'pedido_id' = '$P1')")
[ "$R" = "0|concluida|1" ] || { echo "FALHOU 1c: usuário|pedido|auditorias = '$R' (esperado 0|concluida|1)"; exit 1; }

# ── 2) vínculo gravado antes, exclusão no meio: espera e recusa ───────────────
porteiro_fecha
printf "BEGIN;\nINSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('%s', '%s', 'reception');\n%s\nCOMMIT;\n" \
  "$LOJA" "$U2" "$ESPERA_PORTEIRO" | fundo a2 > "$TMP/a2" 2>&1 &
PA=$!
esperar_sessao a2 "$NO_PORTEIRO"
printf "SELECT public.excluir_conta_de_cliente('%s', '%s');\n" "$U2" "$P2" | fundo b2 > "$TMP/b2" 2>&1 &
PB=$!
esperar_sessao b2 "$NA_LINHA"
porteiro_abre
wait $PA || { echo "FALHOU 2a: o vínculo deu erro: $(cat "$TMP/a2")"; exit 1; }
wait $PB || { echo "FALHOU 2b: a exclusão deu erro: $(cat "$TMP/b2")"; exit 1; }
[ "$(tail -1 "$TMP/b2")" = "vinculo" ] \
  || { echo "FALHOU 2b: excluiu conta que ganhou vínculo de equipe ('$(tail -1 "$TMP/b2")')"; exit 1; }
R=$(um "select (select count(*) from auth.users where id='$U2') || '|' ||
          (select status from public.account_deletion_requests where id='$P2') || '|' ||
          (select count(*) from public.shop_members where user_id='$U2')")
[ "$R" = "1|pendente|1" ] || { echo "FALHOU 2c: usuário|pedido|vínculos = '$R' (esperado 1|pendente|1)"; exit 1; }

# ── 3) exclusão em andamento, vínculo no meio: espera e é recusado ─────────
# Desde a 20261124003377 quem espera é o gatilho do papel (FOR SHARE na conta): ao acordar a conta sumiu, e ele recusa
# antes de a chave estrangeira ter o que dizer.
porteiro_fecha
printf "BEGIN;\nSELECT public.excluir_conta_de_cliente('%s', '%s');\n%s\nCOMMIT;\n" \
  "$U3" "$P3" "$ESPERA_PORTEIRO" | fundo a3 > "$TMP/a3" 2>&1 &
PA=$!
esperar_sessao a3 "$NO_PORTEIRO"
printf '%s\n' "\\set VERBOSITY verbose" \
  "INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$U3', 'reception');" \
  | fundo b3 > "$TMP/b3" 2>&1 &
PB=$!
esperar_sessao b3 "$NA_LINHA"
porteiro_abre
wait $PA || { echo "FALHOU 3a: a exclusão deu erro: $(cat "$TMP/a3")"; exit 1; }
[ "$(head -1 "$TMP/a3")" = "excluida" ] || { echo "FALHOU 3a: '$(cat "$TMP/a3")'"; exit 1; }
if wait $PB; then
  echo "FALHOU 3b: o vínculo entrou para um usuário que estava sendo apagado"; exit 1
fi
grep -q 'P0001: CONTA_SEM_EMAIL_CONFIRMADO' "$TMP/b3" \
  || { echo "FALHOU 3b: a recusa não é a do gatilho do papel: $(cat "$TMP/b3")"; exit 1; }
R=$(um "select (select count(*) from auth.users where id='$U3') || '|' ||
          (select status from public.account_deletion_requests where id='$P3') || '|' ||
          (select count(*) from public.shop_members where user_id='$U3')")
[ "$R" = "0|concluida|0" ] || { echo "FALHOU 3c: usuário|pedido|vínculos = '$R' (esperado 0|concluida|0)"; exit 1; }

# a escrita do botão "Desistir da exclusão" (desistirDaExclusao): só o pedido pendente da própria conta
desistir() {
  printf "UPDATE public.account_deletion_requests SET status='cancelada', desistencia='Desistência pela própria pessoa, no aplicativo.', email=NULL, motivo=NULL WHERE user_id='%s' AND status='pendente' RETURNING 'desistiu';" "$1"
}
estado_de() { # usuário pedido
  um "select (select count(*) from auth.users where id='$1') || '|' ||
          (select status from public.account_deletion_requests where id='$2')"
}

# ── 4) conclusão antes, desistência no meio: espera e não altera nada ────────
porteiro_fecha
printf 'BEGIN;\nSELECT public.concluir_pedido_de_exclusao(%s, %s, NULL);\n%s\nCOMMIT;\n' \
  "'$P4'" "'$DONO'" "$ESPERA_PORTEIRO" | fundo a4 > "$TMP/a4" 2>&1 &
PA=$!
esperar_sessao a4 "$NO_PORTEIRO"
{ desistir "$U4"; echo; } | fundo b4 > "$TMP/b4" 2>&1 &
PB=$!
esperar_sessao b4 "$NA_LINHA"
porteiro_abre
wait $PA || { echo "FALHOU 4a: a conclusão deu erro: $(cat "$TMP/a4")"; exit 1; }
wait $PB || { echo "FALHOU 4b: a desistência deu erro: $(cat "$TMP/b4")"; exit 1; }
[ "$(head -1 "$TMP/a4")" = "concluida" ] || { echo "FALHOU 4a: '$(cat "$TMP/a4")'"; exit 1; }
if grep -q '^desistiu$' "$TMP/b4"; then echo "FALHOU 4b: desistiu de pedido já concluído"; exit 1; fi
R=$(estado_de "$U4" "$P4")
[ "$R" = "0|concluida" ] || { echo "FALHOU 4c: usuário|pedido = '$R' (esperado 0|concluida)"; exit 1; }

# ── 5) desistência antes, conclusão no meio: espera, vê o cancelamento e não apaga ──
porteiro_fecha
printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$(desistir "$U5")" "$ESPERA_PORTEIRO" | fundo a5 > "$TMP/a5" 2>&1 &
PA=$!
esperar_sessao a5 "$NO_PORTEIRO"
printf "SELECT public.concluir_pedido_de_exclusao('%s', '%s', NULL);\n" "$P5" "$DONO" | fundo b5 > "$TMP/b5" 2>&1 &
PB=$!
esperar_sessao b5 "$NA_LINHA"
porteiro_abre
wait $PA || { echo "FALHOU 5a: a desistência deu erro: $(cat "$TMP/a5")"; exit 1; }
wait $PB || { echo "FALHOU 5b: a conclusão deu erro: $(cat "$TMP/b5")"; exit 1; }
grep -q '^desistiu$' "$TMP/a5" || { echo "FALHOU 5a: '$(cat "$TMP/a5")'"; exit 1; }
[ "$(tail -1 "$TMP/b5")" = "cancelada" ] || { echo "FALHOU 5b: '$(tail -1 "$TMP/b5")'"; exit 1; }
R=$(estado_de "$U5" "$P5")
[ "$R" = "1|cancelada" ] || { echo "FALHOU 5c: usuário|pedido = '$R' (esperado 1|cancelada)"; exit 1; }

OK=1
