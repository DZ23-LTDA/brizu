#!/bin/sh
# Devolver mensalidade (migração 20261124003470) com dois pedidos ao mesmo tempo: o mesmo pedido reserva uma vez, e dois
# pedidos do mesmo pagamento também. O segundo espera o primeiro e vê o resultado dele; por isso a Stripe só é chamada uma vez.
# Rodar: sh tests/sql/devolucao-de-mensalidade-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-mensalidade
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
EQUIPE=00000000-0000-4000-8000-000000003470
SLUG=conc-mensalidade-teste
EMAIL=conc-mensalidade@teste.invalid
ASSINATURA=sub_conc_mensalidade

# ── limpeza por MARCADOR (R15): a pessoa de id fixo COM o e-mail desta prova, a
# loja de slug fixo dela, as devoluções da assinatura fixa e o registro que
# apagar a loja deixa (20261124003446); sessões 'conc-mensalidade-<token>...'.
# Os dados de marcador só saem com o TRINCO desta execução (ou no --limpar, sem
# execução viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-mensalidade-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$EQUIPE')
  + (select count(*) from auth.users where id='$EQUIPE' and email='$EMAIL')
  + (select count(*) from public.brizu_devolucoes_do_plano where assinatura='$ASSINATURA')
  + (select count(*) from private.brizu_assinaturas_de_quem_saiu where assinatura='$ASSINATURA')"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$EQUIPE' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id fixo desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.brizu_devolucoes_do_plano where assinatura='$ASSINATURA';
    delete from public.shops where slug='$SLUG' and owner_id='$EQUIPE';
    delete from private.brizu_assinaturas_de_quem_saiu where assinatura='$ASSINATURA';
    delete from auth.users where id='$EQUIPE' and email='$EMAIL'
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
  trinco_limpar devolucao-de-mensalidade-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: devolução de mensalidade concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta devolucao-de-mensalidade-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: devolução de mensalidade concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('devolucao-de-mensalidade-concorrencia', 0));\n" "$TOKEN" \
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

LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$EQUIPE','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
INSERT INTO public.user_roles (user_id, role) VALUES ('$EQUIPE', 'super_admin');
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$EQUIPE","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.stripe_subscriptions (shop_id, user_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
VALUES (:'loja', '$EQUIPE', '$ASSINATURA', 'cus_conc', 'prod', 'price', 'active', 'sandbox');
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

# como o servidor chama; a recusa vira texto para a prova ler
SERVIDOR="CREATE FUNCTION pg_temp.reserva(_pedido uuid, _pagamento text) RETURNS text LANGUAGE plpgsql AS \$f\$
BEGIN
  RETURN CASE WHEN public.brizu_reservar_devolucao_do_plano(_pedido, '$LOJA', 'sandbox', '$ASSINATURA', 'in_conc', _pagamento, 'card',
    now(), now() + interval '30 days', 9900, 0, 9900, 'motivo da prova', 'manter', '$EQUIPE') THEN 'reservou' ELSE 'repetido' END;
EXCEPTION WHEN SQLSTATE '22023' THEN RETURN SQLERRM;
END \$f\$;
GRANT EXECUTE ON FUNCTION pg_temp.reserva(uuid, text) TO service_role;
SET ROLE service_role;"
reservar() { printf "SELECT pg_temp.reserva('%s', '%s')" "$1" "$2"; }
chave() { $DB -c "select gen_random_uuid()"; }
espera_r() { [ "$R" = "$1" ] || { echo "FALHOU ($2): a segunda devia devolver '$1' e devolveu '$R'"; exit 1; }; }
espera_uma() {
  C=$($DB -c "select count(*) || ':' || coalesce(string_agg(id::text, ','), '') from public.brizu_devolucoes_do_plano where pagamento = '$1'")
  [ "$C" = "1:$2" ] || { echo "FALHOU ($3): devia ficar uma reserva, a do primeiro; ficou $C"; exit 1; }
}

# 1) dois toques: o mesmo pedido em duas conexões
K=$(chave)
NO_MEIO_TRAVA=$(trava_advisory devolucao_do_plano:pi_conc_1)
segurar "$SERVIDOR" "$(reservar "$K" pi_conc_1)" instrucao
no_meio "$SERVIDOR" "$(reservar "$K" pi_conc_1);" "dois toques"
espera_r "repetido" "dois toques"
espera_uma pi_conc_1 "$K" "dois toques"

# 2) duas abas: outro pedido para o mesmo pagamento
K=$(chave)
NO_MEIO_TRAVA=$(trava_advisory devolucao_do_plano:pi_conc_2)
segurar "$SERVIDOR" "$(reservar "$K" pi_conc_2)" instrucao
no_meio "$SERVIDOR" "$(reservar "$(chave)" pi_conc_2);" "duas abas"
espera_r "DEVOLUCAO_EM_ANDAMENTO" "duas abas"
espera_uma pi_conc_2 "$K" "duas abas"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
