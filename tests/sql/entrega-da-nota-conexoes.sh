#!/bin/sh
# Quem baixa a nota fiscal (migração 20261124003603), cada pessoa numa conexão nova, e o limite por hora com dois pedidos
# juntos. Conexão nova porque o banco guarda marcas da sessão: um papel não pode herdar a resposta do anterior.
# Rodar: sh tests/sql/entrega-da-nota-conexoes.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PROVA=entrega-da-nota-conexoes
PFX=entrega-nota
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# o último dígito é a pessoa: 1 dona, 2 sócia, 3 administração, 4 gerência, 5 recepção, 6 profissional, 7 a cliente da
# nota, 8 estranho, 9 dona de outro estabelecimento
P=00000000-0000-4000-8000-00000346100
DONO=${P}1
SLUG=entrega-nota-teste
DAS_CONTAS="id::text like '${P}_' and email like 'entrega-nota-%@teste.invalid'"
DAS_LOJAS="slug in ('$SLUG', '$SLUG-2') and owner_id::text like '${P}_'"

# ── limpeza por MARCADOR (R15): as contas de id fixo COM o e-mail desta prova e
# as lojas de slug fixo delas; sessões 'entrega-nota-<token>...'. Os dados de marcador só
# saem com o TRINCO desta execução (ou no --limpar, sem execução viva).
# Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^entrega-nota-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where $DAS_LOJAS)
  + (select count(*) from auth.users where $DAS_CONTAS)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id::text like '${P}_' and coalesce(email, '') not like 'entrega-nota-%@teste.invalid'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where $DAS_LOJAS;
    delete from auth.users where $DAS_CONTAS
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
  echo "limpo: entrega da nota, conexões"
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: entrega da nota, conexões"; fi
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

# as notas e os arquivos entram direto: o caminho até a nota emitida é provado em nota-da-comanda.sql
V=$($DB -q <<SQL | tail -1
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT ('$P' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'entrega-nota-' || n || '@teste.invalid', now(), now(), now() FROM generate_series(1, 9) n;
INSERT INTO public.shops (owner_id, name, slug, ramos) VALUES ('$DONO', 'Conc', '$SLUG', ARRAY['salao']) RETURNING id AS loja \gset
INSERT INTO public.shops (owner_id, name, slug, ramos) VALUES ('${P}9', 'Conc 2', '$SLUG-2', ARRAY['salao']);
INSERT INTO public.shop_members (shop_id, user_id, role)
VALUES (:'loja', '${P}2', 'owner'), (:'loja', '${P}3', 'admin'), (:'loja', '${P}4', 'manager'),
       (:'loja', '${P}5', 'reception'), (:'loja', '${P}6', 'professional');
INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (:'loja', '${P}7', 'Bia', '11955553461') RETURNING id AS ficha \gset
CREATE TEMP TABLE novas AS SELECT gen_random_uuid() AS comanda, gen_random_uuid() AS nota, a AS ambiente
  FROM unnest(ARRAY['producao', 'homologacao']) a;
INSERT INTO public.comandas (id, shop_id, client_id, status, total_cents, closed_at)
SELECT comanda, :'loja', :'ficha', 'closed', 8000, now() FROM novas;
INSERT INTO private.brizu_notas (id, shop_id, comanda_id, client_id, emissor, ambiente, estado, cnpj_prestador, valor_centavos,
                                 descricao, dia_do_servico, id_no_emissor, emitida_em)
SELECT nota, :'loja', comanda, :'ficha', 'motor_brizu', ambiente, 'emitida', '11222333000181', 8000, 'Corte', current_date,
       gen_random_uuid(), now() FROM novas;
INSERT INTO private.brizu_nota_arquivos (nota_id, xml, pdf) SELECT nota, '<NFSe/>', '%PDF-1.7' FROM novas;
COMMIT;
SELECT string_agg(nota::text, ' ' ORDER BY ambiente DESC) FROM novas;
SQL
)
NOTA=${V% *}
TESTE=${V#* }
case "$NOTA$TESTE" in ????????-????-????-????-????????????????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou: $V"; exit 1 ;; esac

NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

espera() { [ "$1" = "$2" ] || { echo "FALHOU ($3): devia ser '$2' e veio '$1'"; exit 1; }; }
# os claims de uma pessoa; sem pessoa, o pedido vem sem conta
entrar() {
  if [ -n "$1" ]; then C="{\"sub\":\"$1\",\"role\":\"authenticated\"}"; else C='{"role":"authenticated"}'; fi
  printf "SET ROLE authenticated;\nSELECT set_config('request.jwt.claims','%s',false) \\\\g /dev/null" "$C"
}
BAIXAR="SELECT coalesce(r->>'porque', 'ok') FROM public.brizu_nota_baixar('$NOTA', 'pdf') r"
# $1 pessoa; responde, em UMA conexão nova: a nota de verdade, a de teste e quantas notas estão na lista dela
responde() {
  $DB -q <<SQL | tr '\n' ' '
$(entrar "$1")
$BAIXAR;
SELECT coalesce(r->>'porque', 'ok') FROM public.brizu_nota_baixar('$TESTE', 'xml') r;
SELECT jsonb_array_length(public.brizu_minhas_notas()->'notas');
SQL
}
for CASO in "${P}1|ok ok 0|dona" "${P}2|ok ok 0|sócia" "${P}3|ok ok 0|administração" "${P}4|ok ok 0|gerência" \
            "${P}5|ok ok 0|recepção" "${P}6|nao_encontrada nao_encontrada 0|profissional" "${P}7|ok nao_encontrada 1|cliente" \
            "${P}8|nao_encontrada nao_encontrada 0|estranho" "${P}9|nao_encontrada nao_encontrada 0|dona de outro estabelecimento" \
            "|nao_encontrada nao_encontrada 0|sem conta"; do
  RESTO=${CASO#*|}
  espera "$(responde "${CASO%%|*}")" "${RESTO%%|*} " "${RESTO#*|}"
done
S=$($DB -q -c "SET ROLE anon; $BAIXAR" 2>&1) && { echo "FALHOU: sem entrar, baixou: $S"; exit 1; }
case "$S" in *"permission denied"*) ;; *) echo "FALHOU: sem entrar, erro inesperado: $S"; exit 1 ;; esac
espera "$($DB -c "select count(*) from private.brizu_nota_downloads where quem::text like '${P}_'")" "11" "um registro por arquivo entregue"

# falta um download para o limite da cliente, e chegam dois pedidos juntos: só um leva
$DB -q -c "insert into private.brizu_nota_downloads (nota_id, quem, tipo, como) select '$NOTA', '${P}7', 'pdf', 'cliente' from generate_series(1, 58)"
CLIENTE=$(entrar "${P}7")
segurar "$CLIENTE" "$BAIXAR"
NO_MEIO_TRAVA=$(trava_advisory "nota.baixar:${P}7")
no_meio "$CLIENTE" "$BAIXAR;" "dois downloads juntos"
espera "$RA:$R" "ok:limite" "dois downloads juntos"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
