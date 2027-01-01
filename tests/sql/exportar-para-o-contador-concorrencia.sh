#!/bin/sh
# Exportar para o contador (migração 20261124003598): o teto de cinco por hora vale também para pedidos simultâneos.
#   1) com quatro registros, o quinto pedido segura a trava e o sexto espera, conta o quinto e é recusado;
#   2) seis pedidos da sócia largam no mesmo instante: cinco saem e um é recusado.
# Rodar: sh tests/sql/exportar-para-o-contador-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-contador
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-000000003495
SLUG=conc-contador-teste
EMAIL=conc-contador@teste.invalid
SOCIA=00000000-0000-4000-8000-000000013495
EMAIL_SOCIA=conc-contador-socia@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-contador-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-contador-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$SOCIA' and email='$EMAIL_SOCIA'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                     or (id='$SOCIA' and coalesce(email, '') <> '$EMAIL_SOCIA')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id fixo desta prova é de outro usuário; nada apagado"; return 1; }
  # o registro de exportação não aceita DELETE: sai com session_replication_role = replica, só nesta conexão, só nesta loja
  apagar_e_conferir "delete from private.brizu_avisos_por_email where user_id in
      (select id from auth.users where (id='$DONO' and email='$EMAIL') or (id='$SOCIA' and email='$EMAIL_SOCIA'));
    set session_replication_role = replica;
    delete from public.audit_logs where shop_id in $DA_LOJA;
    delete from public.shop_members where shop_id in $DA_LOJA;
    set session_replication_role = origin;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where ((id='$DONO' and email='$EMAIL') or (id='$SOCIA' and email='$EMAIL_SOCIA'))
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
  trinco_limpar exportar-para-o-contador-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: exportar para o contador concorrência"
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
  # encerra os jobs de fundo,
  # menos o trinco (que segura a exclusão mútua até a limpeza terminar) e a vida
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado: sobra de loja ou usuário é falha (só com o
  # trinco: sem ele, os dados podem ser de outra execução)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta exportar-para-o-contador-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: exportar para o contador concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('exportar-para-o-contador-concorrencia', 0));\n" "$TOKEN" \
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

LOJA=$($DB -c "select gen_random_uuid()")
$DB >/dev/null <<SQL
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL'), ('$SOCIA', '$EMAIL_SOCIA');
INSERT INTO public.shops (id, owner_id, name, slug, ramos, timezone, trial_ends_at)
VALUES ('$LOJA', '$DONO', 'Conc contador', '$SLUG', ARRAY['salao'], 'America/Sao_Paulo', now() + interval '20 days');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner'), ('$LOJA', '$SOCIA', 'owner') ON CONFLICT DO NOTHING;
-- um lançamento no período: sem linha a exportação é vazia e NÃO conta para o teto (a RPC só registra quando há arquivo)
INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date) VALUES ('$LOJA', 'income', 1000, current_date);
SET session_replication_role = origin;
SQL
[ "$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO'")" = "1" ] \
  || { echo "FALHOU: a loja de teste não foi criada"; exit 1; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# sessão com login de agora: exportar pede login dos últimos 15 minutos
como() {
  printf "SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated', 'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from clock_timestamp())::bigint)))::text, false) \\\\g /dev/null\nSET ROLE authenticated;" "$1"
}
EXPORTAR="SELECT 'saiu' FROM public.brizu_exportar_para_o_contador('$LOJA', current_date - 30, current_date) r WHERE r ? 'totais'"
registros() { $DB -c "select count(*) from public.audit_logs where shop_id='$LOJA' and actor_id='$1' and action='financeiro.exportado'"; }

# 1) o quinto e o sexto juntos
for _ in 1 2 3 4; do
  V=$(printf '%s\n%s;\n' "$(como "$DONO")" "$EXPORTAR" | $DB -q | tail -1)
  [ "$V" = "saiu" ] || { echo "FALHOU: a exportação da prova não saiu ('$V')"; exit 1; }
done
segurar "$(como "$DONO")" "$EXPORTAR" instrucao
NO_MEIO_TRAVA=$(trava_advisory "exportar-contador:$LOJA:$DONO")
no_meio "$(como "$DONO")" "$EXPORTAR;" "quinto e sexto juntos"
case "$TUDO" in *LIMITE_DE_EXPORTACOES*) ;; *) echo "FALHOU (quinto e sexto juntos): o sexto devia ser recusado; veio '$R'"; exit 1 ;; esac
N=$(registros "$DONO")
[ "$N" = "5" ] || { echo "FALHOU (quinto e sexto juntos): deviam ficar 5 registros; ficaram $N"; exit 1; }

# 2) seis de uma vez, largando na mesma hora (a largada espera as seis conexões abrirem)
LARGADA=$($DB -c "select extract(epoch from clock_timestamp()) + 40")
PEDIDOS=""
for I in 1 2 3 4 5 6; do
  printf '%s\n%s\n%s;\n' "$(como "$SOCIA")" \
    "SELECT CASE WHEN extract(epoch from clock_timestamp()) < $LARGADA THEN 'a tempo' ELSE 'atrasada' END; SELECT pg_sleep(greatest(0, $LARGADA - extract(epoch from clock_timestamp()))) \\g /dev/null" \
    "$EXPORTAR" | reg_db -q >"$TMP/pedido-$I" 2>&1 &
  PEDIDOS="$PEDIDOS $!"
done
for J in $PEDIDOS; do wait "$J" || true; done
A_TEMPO=$(cat "$TMP"/pedido-* | grep -c '^a tempo$' || true)
[ "$A_TEMPO" = "6" ] || { echo "FALHOU: infraestrutura da prova; só $A_TEMPO de 6 conexões abriram antes da largada"; exit 1; }
SAIRAM=$(cat "$TMP"/pedido-* | grep -c '^saiu$' || true)
RECUSADAS=$(cat "$TMP"/pedido-* | grep -c 'LIMITE_DE_EXPORTACOES' || true)
[ "$SAIRAM:$RECUSADAS:$(registros "$SOCIA")" = "5:1:5" ] \
  || { echo "FALHOU (seis de uma vez): deviam ser 5 saídas, 1 recusa e 5 registros; foram $SAIRAM, $RECUSADAS e $(registros "$SOCIA")"; cat "$TMP"/pedido-* | head -20; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
