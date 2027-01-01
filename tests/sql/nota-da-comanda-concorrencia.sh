#!/bin/sh
# A nota da comanda (migração 20261124003601) com duas sessões de verdade: nota em dobro é erro fiscal. Dois pedidos fazem
# uma nota só; duas rotinas ao mesmo tempo nunca levam a mesma nota; a resposta atrasada de uma rotina não vale depois que
# outra pegou a nota; e a fila maior que a vez da rotina só atrasa, sem perder nem repetir. O mesmo no cancelamento
# (20261124003604), com os papéis perguntados como o servidor pergunta, em conexão nova. E a marca "resolvi fora do Brizu"
# (20261124003606) contra o pedido e a rotina, nos dois sentidos; e a limpeza das chaves (20261124003607) contra o cancelamento.
# O que fica de fora: se o emissor recebe o mesmo id duas vezes, quem evita a segunda nota é ele.
# Rodar: sh tests/sql/nota-da-comanda-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PROVA=nota-da-comanda-concorrencia
PFX=conc-nota
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-000000003429
SLUG=conc-nota-teste
EMAIL=conc-nota@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-nota-<token>...'. Os dados de marcador só
# saem com o TRINCO desta execução (ou no --limpar, sem execução viva).
# Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-nota-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar "$PROVA" "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: nota da comanda concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
TMP=$(mktemp -d)
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # encerra os jobs de fundo, menos o trinco (que segura a exclusão mútua até a
  # limpeza terminar) e a vida
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado: sobra de loja ou usuário é falha (só com o
  # trinco: sem ele, os dados podem ser de outra execução)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta "$PROVA" || ! apagar_sobras; }; then OK=0; ST=1; fi
  # por último, solta o trinco e encerra a execução (sessões e registro)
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
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: nota da comanda concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas (inclusive um trinco órfão)
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos). Se outra já o tem, desiste sem
# tocar em nada.
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('%s', 0));\n" "$TOKEN" "$PROVA" \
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

# a fila é uma só para a plataforma: nota de outra loja entraria na conta
SOBRA=$($DB -c "select count(*) from private.brizu_notas")
[ "$SOBRA" = "0" ] || { echo "FALHOU: já há $SOBRA notas no banco; esta prova precisa da fila vazia"; exit 1; }

LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
UPDATE public.shops SET cnpj = '11222333000181' WHERE id = :'loja';
INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (:'loja', 'Corte', 50, 60);
SELECT public.brizu_emissor_gravar(:'loja', '$DONO', 'motor_brizu', 'enc1:chave', '1111', NULL);
SELECT public.brizu_emissor_testado(e.shop_id, '$DONO', e.versao, NULL, '11222333000181', '060101')
  FROM private.brizu_emissor_da_loja e WHERE e.shop_id = :'loja';
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

DONA="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false) \\g /dev/null"
# $1 comandas de um corte de 50, pagas em Pix e fechadas; imprime os ids
vende() {
  V=$($DB -q <<SQL
CREATE TEMP TABLE novas AS SELECT gen_random_uuid() AS id FROM generate_series(1, $1);
GRANT SELECT ON novas TO authenticated;
INSERT INTO public.comandas (id, shop_id, status) SELECT n.id, '$LOJA', 'open' FROM novas n;
INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
SELECT n.id, '$LOJA', 'service', s.id, 'Corte', 5000, 1, 5000 FROM novas n, public.services s WHERE s.shop_id = '$LOJA';
$DONA
SELECT n.id FROM novas n, LATERAL public.dz23_close_comanda('$LOJA', n.id, 'pix') f WHERE f.ok;
SQL
)
  [ "$(printf '%s\n' "$V" | grep -c .)" = "$1" ] || { echo "FALHOU: a venda da prova não fechou: $V" >&2; exit 1; }
  printf '%s\n' "$V"
}
pedir() { printf "SELECT public.brizu_nota_pedir('%s', '%s', '%s', NULL, NULL)" "$LOJA" "$1" "$DONO"; }
RESERVAR="SELECT coalesce(string_agg(r.id::text, ',' ORDER BY r.id), 'nenhuma') FROM public.brizu_notas_reservar(5) r"
nota_de() { $DB -c "select id from private.brizu_notas where comanda_id = '$1'"; }
# as notas desta prova saem da fila antes do próximo caso
encerra() { $DB -q -c "update private.brizu_notas set estado = 'cancelada' where shop_id = '$LOJA'"; }
espera() { [ "$1" = "$2" ] || { echo "FALHOU ($3): devia ser '$2' e veio '$1'"; exit 1; }; }
# quantas notas a comanda tem : estado : quantas vezes foi reservada
espera_nota() {
  C=$($DB -c "select count(*) || ':' || coalesce(string_agg(estado || ':' || tentativas, ','), '') from private.brizu_notas where comanda_id = '$1'")
  espera "$C" "$2" "$3"
}

# 1) dois pedidos da mesma comanda: o segundo espera e não faz outra nota
C1=$(vende 1)
segurar "" "$(pedir "$C1")"
no_meio "" "$(pedir "$C1");" "dois pedidos"
espera "$RA:$R" "ok:ja_pedida" "dois pedidos"
espera_nota "$C1" "1:na_fila:0" "dois pedidos"

# 2) duas rotinas juntas: a segunda não espera, e sai sem a nota da primeira
segurar "" "$RESERVAR"
no_meio "" "$RESERVAR;" "duas rotinas" na-hora
espera "$RA:$R" "$(nota_de "$C1"):nenhuma" "duas rotinas"
espera_nota "$C1" "1:enviando:1" "duas rotinas"
encerra

# 3) a nota parada por configuração volta para a fila pelas duas rotinas: a segunda espera a primeira, e só ela leva
C3=$(vende 1)
$DB -q -c "$(pedir "$C3")" >/dev/null
$DB -q -c "update private.brizu_notas set estado = 'falta_configurar', motivo = 'emissor_mudou', mudou_em = now() - interval '1 hour' where comanda_id = '$C3';
  update private.brizu_emissor_da_loja set testada_em = now() where shop_id = '$LOJA'"
segurar "" "$RESERVAR"
no_meio "" "$RESERVAR;" "nota que volta para a fila"
espera "$RA:$R" "$(nota_de "$C3"):nenhuma" "nota que volta para a fila"
espera_nota "$C3" "1:enviando:1" "nota que volta para a fila"

# 4) a reserva venceu e outra rotina pegou a nota: o "recusada" atrasado da primeira não vale, ou liberaria outra nota
VELHA=$($DB -c "select reserva from private.brizu_notas where comanda_id = '$C3'")
$DB -q -c "update private.brizu_notas set reservada_ate = now() - interval '1 minute' where comanda_id = '$C3'"
segurar "" "$RESERVAR"
no_meio "" "SELECT public.brizu_nota_resultado('$(nota_de "$C3")', '$VELHA', 'recusada', 'dado_recusado', NULL, NULL, 0);" "resposta atrasada"
espera "$RA:$R" "$(nota_de "$C3"):f" "resposta atrasada"
espera_nota "$C3" "1:conferindo:2" "resposta atrasada"
espera "$($DB -c "$(pedir "$C3")")" "ja_pedida" "resposta atrasada"
# e a resposta de quem está com a nota vale: sem isto, uma função que recusasse tudo passaria
NOVA=$($DB -c "select reserva from private.brizu_notas where comanda_id = '$C3'")
espera "$($DB -c "select public.brizu_nota_resultado('$(nota_de "$C3")', '$NOVA', 'emitida', NULL, NULL, gen_random_uuid(), 0)")" "t" "resposta em dia"
espera_nota "$C3" "1:emitida:2" "resposta em dia"
encerra

# 5) o pedido com a devolução saindo: espera, e a nota não nasce
C5=$(vende 1)
segurar "$DONA" "SELECT public.brizu_devolver_no_balcao('$C5', 1000, 'pix', 'motivo da prova', gen_random_uuid())" instrucao
no_meio "" "$(pedir "$C5");" "pedido durante a devolução"
espera "$R" "houve_devolucao" "pedido durante a devolução"
espera_nota "$C5" "0:" "pedido durante a devolução"

# 6) doze notas esperando há dois dias, cinco por vez, duas rotinas juntas: cada nota sai uma vez, e nenhuma se perde
for C in $(vende 12); do pedir "$C"; echo ";"; done | $DB -q >"$TMP/pedidos"
espera "$(grep -c '^ok$' "$TMP/pedidos")" "12" "fila cheia, pedidos"
$DB -q -c "update private.brizu_notas set pedida_em = now() - interval '2 days', proxima_em = now() - interval '2 days' where shop_id = '$LOJA' and estado = 'na_fila'"
segurar "" "$RESERVAR"
no_meio "" "$RESERVAR;" "fila cheia" na-hora
T=$($DB -c "$RESERVAR")
espera "$(printf '%s,%s,%s' "$RA" "$R" "$T" | tr ',' '\n' | sort -u | grep -c .)" "12" "fila cheia, notas diferentes"
C=$($DB -c "select count(*) || ':' || min(estado) || ':' || max(estado) || ':' || max(tentativas) from private.brizu_notas where shop_id = '$LOJA' and estado <> 'cancelada'")
espera "$C" "12:enviando:enviando:1" "fila cheia"

encerra

# a equipe desta loja, usada daqui em diante
$DB -q <<SQL
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role) SELECT '$LOJA', ('00000000-0000-4000-8001-00000000348' || n)::uuid, papel::public.member_role
  FROM (VALUES (1, 'owner'), (2, 'admin'), (3, 'manager'), (4, 'reception'), (5, 'professional')) v(n, papel);
COMMIT;
SQL
P=00000000-0000-4000-8001-00000000348

# 7) a dona e a sócia pedem o cancelamento da mesma nota ao mesmo tempo: a segunda espera e não faz outro
C7=$(vende 1)
$DB -q -c "$(pedir "$C7")" >/dev/null
$DB -q -c "update private.brizu_notas set estado = 'emitida', emitida_em = now(), id_no_emissor = gen_random_uuid(), pedida_em = now() - interval '1 hour' where comanda_id = '$C7'"
NOTA=$(nota_de "$C7")
cancelar() { printf "SELECT public.brizu_cancelamento_pedir('%s', '%s', %s, 'erro', 'O valor saiu errado na nota')" "$LOJA" "$NOTA" "$1"; }
CANCELAR="$(cancelar "'$DONO'")"
SOCIA="$(cancelar "'${P}1'")"
RESERVAR_C="SELECT coalesce(string_agg(r.id::text, ',' ORDER BY r.id), 'nenhum') FROM public.brizu_cancelamentos_reservar(5) r"
do_pedido() { $DB -c "select $1 from private.brizu_nota_cancelamentos where nota_id = '$NOTA'"; }
segurar "" "$CANCELAR"
no_meio "" "$SOCIA;" "dois cancelamentos"
espera "$RA:$R" "ok:ja_pedido" "dois cancelamentos"
espera "$(do_pedido "count(*) || ':' || min(pedido_por::text)")" "1:$DONO" "dois cancelamentos"

# 8) duas rotinas juntas: só uma leva; a resposta atrasada de quem perdeu a reserva não cancela a nota
segurar "" "$RESERVAR_C"
no_meio "" "$RESERVAR_C;" "duas rotinas no cancelamento" na-hora
espera "$RA:$R" "$(do_pedido id):nenhum" "duas rotinas no cancelamento"
VELHA=$(do_pedido reserva)
$DB -q -c "update private.brizu_nota_cancelamentos set reservada_ate = now() - interval '1 minute', proxima_em = now() where nota_id = '$NOTA'"
espera "$($DB -c "$RESERVAR_C")" "$(do_pedido id)" "a segunda rotina pega o que venceu"
espera "$($DB -c "select public.brizu_cancelamento_resultado('$(do_pedido id)', '$VELHA', 'cancelada', NULL, NULL, 0)")" "f" "resposta atrasada do cancelamento"
espera_nota "$C7" "1:emitida:0" "resposta atrasada do cancelamento"

# 9) o emissor confirma enquanto a dona aperta de novo: ela espera e lê que já foi; depois a comanda faz outra nota, uma só
segurar "" "SELECT public.brizu_cancelamento_resultado('$(do_pedido id)', '$(do_pedido reserva)', 'cancelada', NULL, NULL, 0)"
no_meio "" "$CANCELAR;" "confirmação e clique"
espera "$RA:$R" "true:ja_cancelada" "confirmação e clique"
segurar "" "$(pedir "$C7")"
no_meio "" "$(pedir "$C7");" "outra nota depois da cancelada"
espera "$RA:$R" "ok:ja_pedida" "outra nota depois da cancelada"
espera "$($DB -c "select string_agg(estado, ',' order by pedida_em) from private.brizu_notas where comanda_id = '$C7'")" "cancelada,na_fila" "outra nota depois da cancelada"

# 10) cada papel, em conexão nova, com o papel do servidor: a resposta nunca é nula. A nota já está cancelada
for CASO in "'$DONO'|ja_cancelada|dona" "'${P}1'|ja_cancelada|sócia" "'${P}2'|nao_encontrada|administração" \
            "'${P}3'|nao_encontrada|gerência" "'${P}4'|nao_encontrada|recepção" "'${P}5'|nao_encontrada|profissional" \
            "'${P}6'|nao_encontrada|cliente ou estranho" "NULL|nao_encontrada|sem conta"; do
  RESTO=${CASO#*|}
  V=$($DB -q <<SQL
SET ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',false) \g /dev/null
SELECT coalesce(x, 'NULO') FROM ($(cancelar "${CASO%%|*}") AS x) y;
SQL
)
  espera "$V" "${RESTO%%|*}" "cancelar, ${RESTO#*|}"
done

# 11) ver a nota é só do servidor: ninguém chama a função pela API, nem dizendo ser a dona. Com o papel do servidor, só a
# equipe de atendimento recebe a nota, e só dona e sócia recebem "pode cancelar"
VER="public.brizu_nota_ver('$LOJA', '$C7'"
for CASO in "$DONO|sim:true|dona" "${P}1|sim:true|sócia" "${P}2|sim:false|administração" "${P}3|sim:false|gerência" \
            "${P}4|sim:false|recepção" "${P}5|nada|profissional" "${P}6|nada|cliente ou estranho"; do
  QUEM=${CASO%%|*}
  RESTO=${CASO#*|}
  V=$($DB -q <<SQL
SET ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',false) \g /dev/null
SELECT coalesce('sim:' || (x->>'pode_cancelar'), 'nada') FROM (SELECT $VER, '$QUEM') AS x) y;
SQL
)
  espera "$V" "${RESTO%%|*}" "ver pelo servidor, ${RESTO#*|}"
  for ALVO in "$QUEM" "$DONO"; do
    V=$($DB -q 2>&1 <<SQL || true
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$QUEM","role":"authenticated"}',false) \g /dev/null
SELECT $VER, '$ALVO');
SQL
)
    case "$V" in *"permission denied for function brizu_nota_ver"*) ;; *) echo "FALHOU (ver pela API, ${RESTO#*|}): $V"; exit 1 ;; esac
  done
done
V=$($DB -q 2>&1 <<SQL || true
SET ROLE anon;
SELECT $VER, '$DONO');
SQL
)
case "$V" in *"permission denied for function brizu_nota_ver"*) ;; *) echo "FALHOU (ver pela API, sem conta): $V"; exit 1 ;; esac

# 12) as 24 horas já passaram, e a confirmação disputa com a rotina que vence o pedido. Se ela é gravada primeiro, vale; se a
# rotina venceu o pedido antes, não muda nada, e "Conferir de novo" reabre o mesmo pedido, que o emissor então confirma
VENCER="SELECT public.brizu_cancelamentos_sem_definicao()->>'quantas'"
confirmar() { printf "SELECT public.brizu_cancelamento_resultado('%s', '%s', 'cancelada', NULL, NULL, 0)" "$(do_pedido id)" "$1"; }
passar_o_dia() {
  $DB -q -c "update private.brizu_nota_cancelamentos set ate = now(), reservada_ate = now() - interval '1 second' where nota_id = '$NOTA'"
}
for PRIMEIRO in confirmação vencimento; do
  encerra
  C12=$(vende 1)
  $DB -q -c "$(pedir "$C12")" >/dev/null
  $DB -q -c "update private.brizu_notas set estado = 'emitida', emitida_em = now(), id_no_emissor = gen_random_uuid(), pedida_em = now() - interval '1 hour' where comanda_id = '$C12'"
  NOTA=$(nota_de "$C12")
  espera "$($DB -c "$(cancelar "'$DONO'")")" "ok" "pedido que vai vencer"
  espera "$($DB -c "$RESERVAR_C")" "$(do_pedido id)" "pedido que vai vencer"
  VELHA=$(do_pedido reserva)
  passar_o_dia
  if [ "$PRIMEIRO" = confirmação ]; then
    segurar "" "$(confirmar "$VELHA")"
    no_meio "" "$VENCER;" "a confirmação antes do vencimento"
    espera "$RA:$R:$(do_pedido estado)" "true:0:cancelada" "a confirmação antes do vencimento"
  else
    segurar "" "$VENCER"
    no_meio "" "$(confirmar "$VELHA");" "a confirmação depois do vencimento"
    espera "$RA:$R:$(do_pedido estado)" "1:f:sem_definicao" "a confirmação depois do vencimento"
    espera_nota "$C12" "1:emitida:0" "a confirmação depois do vencimento"
    espera "$($DB -c "SELECT public.brizu_cancelamento_pedir('$LOJA', '$NOTA', '$DONO', NULL, NULL)")" "ok" "conferir de novo"
    espera "$($DB -c "$RESERVAR_C")" "$(do_pedido id)" "conferir de novo"
    espera "$($DB -c "$(confirmar "$(do_pedido reserva)")")" "t" "conferir de novo"
  fi
  espera_nota "$C12" "1:cancelada:0" "no fim, a nota está cancelada"
done

# 13) "Já resolvi fora do Brizu" (20261124003606) contra o pedido, outra marca e a rotina: nunca marca E nota saindo
marcar() { printf "SELECT public.brizu_nota_resolver_fora('%s', '%s', '%s', 'contador_dispensou', NULL)" "$LOJA" "$1" "$DONO"; }
marcas_de() { $DB -c "select count(*) from private.brizu_nota_resolvida_fora where comanda_id = '$1' and desfeita_em is null"; }
encerra
C13=$(vende 1)
segurar "" "$(marcar "$C13")"
no_meio "" "$(pedir "$C13");" "a marca antes do pedido"
espera "$RA:$R:$(marcas_de "$C13"):$(nota_de "$C13")" "ok:resolvida_fora:1:" "a marca antes do pedido"
C13=$(vende 1)
segurar "" "$(pedir "$C13")"
no_meio "" "$(marcar "$C13");" "o pedido antes da marca"
espera "$RA:$R:$(marcas_de "$C13")" "ok:ok:1" "o pedido antes da marca"
espera_nota "$C13" "1:recusada:0" "o pedido antes da marca"
C13=$(vende 1)
segurar "" "$(marcar "$C13")"
no_meio "" "$(marcar "$C13");" "duas marcas"
espera "$RA:$R:$(marcas_de "$C13")" "ok:ja_marcada:1" "duas marcas"
# a nota parada volta à fila sozinha quando a configuração é corrigida: a marca que chegou antes a segura
C13=$(vende 1)
$DB -q -c "$(pedir "$C13")" >/dev/null
$DB -q -c "update private.brizu_notas set estado = 'falta_configurar', motivo = 'emissor_mudou', mudou_em = now() - interval '1 hour' where comanda_id = '$C13';
  update private.brizu_emissor_da_loja set testada_em = now() where shop_id = '$LOJA'"
segurar "" "$(marcar "$C13")"
no_meio "" "$RESERVAR;" "a marca antes da rotina"
espera "$RA:$R:$(marcas_de "$C13")" "ok:nenhuma:1" "a marca antes da rotina"
espera_nota "$C13" "1:recusada:0" "a marca antes da rotina"
# e a rotina que já levou a nota de verdade não deixa marcar. A rotina é imitada: hoje ela só leva nota de teste
C13=$(vende 1)
$DB -q -c "$(pedir "$C13")" >/dev/null
$DB -q -c "update private.brizu_notas set ambiente = 'producao' where comanda_id = '$C13'"
segurar "" "UPDATE private.brizu_notas SET estado = 'enviando', mudou_em = now() WHERE comanda_id = '$C13'" instrucao
no_meio "" "$(marcar "$C13");" "a rotina antes da marca"
espera "$RA:$R:$(marcas_de "$C13")" "ok:nota_no_emissor:0" "a rotina antes da marca"
encerra

# 14) a limpeza das chaves (20261124003607) não espera nem leva a chave da nota que está ganhando um cancelamento
C14=$(vende 1)
$DB -q -c "$(pedir "$C14")" >/dev/null
$DB -q -c "update private.brizu_notas set estado = 'emitida', emitida_em = now(), id_no_emissor = gen_random_uuid(), chave_cifrada = 'enc1:da-nota' where comanda_id = '$C14'"
NOTA=$(nota_de "$C14")
LIMPAR="SELECT public.brizu_notas_presas()->>'quantas'"
chave_de() { $DB -c "select coalesce(chave_cifrada, 'nenhuma') from private.brizu_notas where id = '$NOTA'"; }
segurar "" "$(cancelar "'$DONO'")"
no_meio "" "$LIMPAR;" "a limpeza durante o cancelamento" na-hora
espera "$RA:$(chave_de)" "ok:enc1:da-nota" "a limpeza durante o cancelamento"
$DB -q -c "$LIMPAR" >/dev/null
espera "$(chave_de)" "enc1:da-nota" "a limpeza depois do pedido"
$DB -q -c "update private.brizu_nota_cancelamentos set estado = 'recusada' where nota_id = '$NOTA'; $LIMPAR" >/dev/null
espera "$(chave_de)" "nenhuma" "a limpeza da nota encerrada"
encerra

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
