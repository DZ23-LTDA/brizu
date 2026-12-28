#!/bin/sh
# Duas reservas ao mesmo tempo com a MESMA confirmação de número (migração 20261124003448): só uma passa. A segunda espera a
# trava do número, e não outra qualquer, e é mandada confirmar de novo.
# Rodar: sh tests/sql/prova-do-numero-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-prova-do-numero
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000048a1
LOJA=00000000-0000-4000-8000-0000000048a3
PROF1=00000000-0000-4000-8000-0000000048a4
PROF2=00000000-0000-4000-8000-0000000048a5
SERV=00000000-0000-4000-8000-0000000048a6
PROVA=00000000-0000-4000-8000-0000000048a7
SLUG=conc-prova-do-numero-teste
EMAIL=conc-prova-do-numero@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-prova-do-numero-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-prova-do-numero-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id, email) in (('$DONO', '$EMAIL')))
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos e a chave da reserva não saem com a loja: saem antes, pela loja
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.idempotency_keys where key like 'conc3448-%';
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where (id, email) in (('$DONO', '$EMAIL'))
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
  trinco_limpar prova-do-numero-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: prova do número concorrência"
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
  if [ "$DA_VEZ" = "1" ]; then
    if ! trinco_ainda_desta prova-do-numero-concorrencia; then
      OK=0; ST=1
    elif ! apagar_sobras; then
      OK=0; ST=1
    fi
  fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: prova do número concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('prova-do-numero-concorrencia', 0));\n" "$TOKEN" \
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

$DB <<SQL >/dev/null
BEGIN;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  VALUES ('$DONO', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '$EMAIL', now(), now(), now());
INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, marketplace_visible, bookings_enabled, city, ramos)
  VALUES ('$LOJA', '$DONO', 'Conc', '$SLUG', 'America/Sao_Paulo', now() + interval '20 days', true, true, 'Prova', ARRAY['barbearia']);
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF1', '$LOJA', 'Ana'), ('$PROF2', '$LOJA', 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES ('$SERV', '$LOJA', 'Serviço', 50, 30);
INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES ('$LOJA', '$PROF1', '$SERV'), ('$LOJA', '$PROF2', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT '$LOJA', d, '00:00', '23:59', false FROM generate_series(0, 6) d;
SET LOCAL session_replication_role = origin;
INSERT INTO private.brizu_prova_ligada (shop_id, no_ar, numero, conferida_em) VALUES ('$LOJA', true, '5511900003448', now());
INSERT INTO private.brizu_prova_do_numero (id, shop_id, fone, segredo_hash, codigo_hash, vence_em, confirmada_em)
  VALUES ('$PROVA', '$LOJA', '11934483448', private.brizu_resumo_da_prova('segredo'), private.brizu_resumo_da_prova('AAAAAAAA'),
          now() + interval '10 minutes', now());
COMMIT;
SQL

. "$(dirname "$0")/lib/concorrencia-provada.inc"
NO_MEIO_EXIGE_SUCESSO=1
# profissionais e chaves diferentes: nada além do número une as duas
reserva() { # $1 = profissional; $2 = chave
  H="(date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 10 hours') AT TIME ZONE 'America/Sao_Paulo'"
  echo "(SELECT coalesce(r.error, 'marcou') FROM public.brizu_reservar_com_prova('$PROVA', 'segredo', '$LOJA', '$1', '$SERV', $H, $H + interval '30 minutes', 'Pessoa', '11934483448', NULL, NULL, 'conc3448-$2') r)"
}
segurar "" "$(reserva "$PROF1" primeira)"
NO_MEIO_TRAVA=$(trava_advisory "brizu-freio-do-numero:$LOJA:11934483448")
no_meio "" "SELECT $(reserva "$PROF2" segunda);" "a mesma prova duas vezes"
[ "$RA|$R" = "marcou|confirmar_numero" ] || { echo "FALHOU: esperava 'marcou|confirmar_numero', veio '$RA|$R'"; exit 1; }
V=$($DB -c "select count(*) from public.appointments where shop_id = '$LOJA'")
[ "$V" = "1" ] || { echo "FALHOU: esperava 1 reserva, ficaram $V"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
