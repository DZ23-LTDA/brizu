#!/bin/sh
# Concorrência REAL de entrar na lista de espera (migração 20261124003590), com duas conexões da mesma pessoa:
#   1. dois cliques no mesmo dia: o segundo pedido ESPERA o primeiro e não cria outra linha;
#   2. o terceiro e o quarto pedidos juntos: o segundo ESPERA e encontra o limite.
# Rodar: sh tests/sql/cliente-na-fila-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-cliente-na-fila
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000034181
LOJA=00000000-0000-4000-8000-000000034184
F1=00000000-0000-4000-8000-000000034185
CLIENTE=00000000-0000-4000-8000-000000034186
SERV=00000000-0000-4000-8000-000000034187
SLUG=conc-cliente-na-fila-teste
EMAILS="'conc-cliente-na-fila-dona@teste.invalid','conc-cliente-na-fila-pessoa@teste.invalid'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-cliente-na-fila-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where id='$LOJA' and slug='$SLUG')
  + (select count(*) from public.professionals where shop_id='$LOJA')
  + (select count(*) from public.services where shop_id='$LOJA')
  + (select count(*) from public.clients where shop_id='$LOJA')
  + (select count(*) from public.barber_waiting_list where shop_id='$LOJA')
  + (select count(*) from auth.users where id in ('$DONA','$CLIENTE') and email in ($EMAILS))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id in ('$DONA','$CLIENTE') and email not in ($EMAILS))
                 + (select count(*) from public.shops where id='$LOJA' and slug <> '$SLUG')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "SET session_replication_role = replica;
    delete from public.barber_waiting_list where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from private.brizu_ficha_criada where client_id in (select id from public.clients where shop_id='$LOJA')
      and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.clients where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professional_services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.services where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    delete from public.professionals where shop_id='$LOJA' and exists (select 1 from public.shops s where s.id='$LOJA' and s.slug='$SLUG');
    SET session_replication_role = origin;
    delete from public.shops where id='$LOJA' and slug='$SLUG';
    delete from private.brizu_cadastro_prova_canal where user_id in ('$DONA','$CLIENTE');
    delete from public.profiles where id in ('$DONA','$CLIENTE');
    delete from auth.users where id in ('$DONA','$CLIENTE') and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar cliente-na-fila-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: cliente na fila concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta cliente-na-fila-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: cliente na fila concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('cliente-na-fila-concorrencia', 0));\n" "$TOKEN" \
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

# a loja da prova, com um serviço e uma profissional, e a pessoa com o telefone provado (gatilhos desligados só nesta conexão)
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, phone, phone_confirmed_at) VALUES
  ('$DONA', 'conc-cliente-na-fila-dona@teste.invalid', NULL, NULL),
  ('$CLIENTE', 'conc-cliente-na-fila-pessoa@teste.invalid', '5511934189901', now());
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, provado_em) VALUES ('$CLIENTE', 'phone', '11934189901', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone, marketplace_visible, bookings_enabled, whatsapp_status)
VALUES (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc Cliente na Fila', '$SLUG', 'active', now() + interval '10 days', 'America/Sao_Paulo', true, true, 'connected');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$F1', '$LOJA', 'Ana');
INSERT INTO public.services (id, shop_id, name, duration_minutes, price) VALUES ('$SERV', '$LOJA', 'Corte', 30, 50);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$F1', '$SERV');
SET session_replication_role = origin;
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei a loja da prova ('$R')"; exit 1; }
COMO_CLIENTE="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\"$CLIENTE\"}',false) \\g /dev/null"
entrar() { echo "SELECT public.brizu_entrar_na_fila('$LOJA', (now() AT TIME ZONE 'America/Sao_Paulo')::date + $1, '$SERV')::text"; }
pedidos() { $DB -c "select count(*) from public.barber_waiting_list where shop_id = '$LOJA'"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"
TRAVA=$(trava_advisory "brizu_entrar_na_fila:$LOJA:$CLIENTE")

# ── 1. dois cliques no mesmo dia ──────────────────────────────────────────────
segurar "$COMO_CLIENTE" "($(entrar 2))"
NO_MEIO_TRAVA="$TRAVA"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_CLIENTE" "$(entrar 2);" "dois cliques"
[ "$(pedidos)" = "1" ] || { echo "FALHOU (dois cliques): devia haver um pedido só, há $(pedidos)"; exit 1; }
[ "$($DB -c "select count(*) from public.clients where shop_id = '$LOJA'")" = "1" ] || { echo "FALHOU (dois cliques): a ficha dobrou"; exit 1; }
echo "  ok: dois cliques (o segundo esperou ${ESPEROU} ms; um pedido e uma ficha)"

# ── 2. o terceiro e o quarto pedidos juntos ───────────────────────────────────
printf '%s\n%s;\n' "$COMO_CLIENTE" "$(entrar 3)" | $DB >/dev/null
[ "$(pedidos)" = "2" ] || { echo "FALHOU (limite): não montei o segundo pedido"; exit 1; }
segurar "$COMO_CLIENTE" "($(entrar 4))"
NO_MEIO_TRAVA="$TRAVA"
NO_MEIO_EXIGE_SUCESSO=1 no_meio "$COMO_CLIENTE" "$(entrar 5);" "limite"
case "$TUDO" in *limite*) ;; *) echo "FALHOU (limite): o segundo devia ver o limite, veio '$TUDO'"; exit 1 ;; esac
[ "$(pedidos)" = "3" ] || { echo "FALHOU (limite): deviam ser três pedidos, há $(pedidos)"; exit 1; }
echo "  ok: limite (o quarto pedido esperou ${ESPEROU} ms e foi recusado)"

OK=1
