#!/bin/sh
# Trocar só o serviço, sob concorrência (migração 20261124003549):
#   1. duas pessoas trocam o mesmo atendimento por serviços diferentes: a segunda espera, vê que o serviço já é outro e
#      recusa. A comanda fica com um item só, o da primeira;
#   2. a comanda fecha enquanto a troca espera: a troca recusa e o cobrado não muda;
#   3. a troca primeiro, o fechamento depois: fecha com o serviço novo;
#   4. a troca para um serviço mais longo e uma reserva no horário seguinte: só uma das duas entra.
# Rodar: sh tests/sql/trocar-servico-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-servico
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000035a1
PROF=00000000-0000-4000-8000-0000000035a2
CORTE=00000000-0000-4000-8000-0000000035a4
BARBA=00000000-0000-4000-8000-0000000035a5
LUZES=00000000-0000-4000-8000-0000000035a6
SLUG=conc-trocar-servico-teste
EMAIL=conc-trocar-servico@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-servico-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-servico-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos e a auditoria não saem com a loja: saem antes
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    delete from public.platform_audit_log where target_user_id='$DONO' and target_shop_id in $DA_LOJA;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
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
  trinco_limpar trocar-servico-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: trocar o serviço concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta trocar-servico-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: trocar o serviço concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('trocar-servico-concorrencia', 0));\n" "$TOKEN" \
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
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"$DONO","role":"authenticated"}',false);
SELECT public.brizu_criar_empresa('Conc','$SLUG',ARRAY['salao']) AS loja \gset
RESET ROLE;
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF', :'loja', 'Ana');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  ('$CORTE', :'loja', 'Corte', 80, 30), ('$BARBA', :'loja', 'Barba', 40, 30), ('$LUZES', :'loja', 'Luzes', 200, 90);
INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT :'loja', '$PROF', s FROM unnest(ARRAY['$CORTE', '$BARBA', '$LUZES']::uuid[]) s;
SELECT :'loja';
SQL
)
case "$LOJA" in ????????-????-????-????-????????????) ;; *) echo "FALHOU: a montagem da prova parou antes de criar a loja"; exit 1 ;; esac

. "$(dirname "$0")/lib/concorrencia-provada.inc"

EU="SET ROLE authenticated; SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false);"
RODADA=0
recomecar() { # um Corte por rodada, cada um num dia, com a comanda aberta: comanda fechada não se apaga
  RODADA=$((RODADA + 1))
  ATEND=00000000-0000-4000-8000-0000000035b$RODADA
  INICIO="date_trunc('hour', now()) + interval '$RODADA days'"
  COMANDA="(SELECT id FROM public.comandas WHERE appointment_id = '$ATEND' AND status = 'open')"
  FECHAR="(SELECT f.ok FROM public.dz23_close_comanda('$LOJA', $COMANDA, 'pix') f)"
  $DB >/dev/null <<SQL
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, starts_at, ends_at, status, price)
VALUES ('$ATEND', '$LOJA', '$PROF', '$CORTE', $INICIO, $INICIO + interval '30 minutes', 'confirmed', 80);
$EU
SELECT * FROM public.brizu_abrir_comanda_do_atendimento('$LOJA', '$ATEND');
SQL
}
visto() { # $1 = serviço: o que a tela recebe antes de confirmar
  $DB -c "$EU SELECT public.brizu_trocar_servico('$ATEND', '$1', '$CORTE', true, true) -> 'troca'" | tail -1
}
trocar() { # $1 = serviço, $2 = o que foi visto
  printf "public.brizu_trocar_servico('%s', '%s', '$CORTE', true, true, 'usar', '%s'::jsonb)" "$ATEND" "$1" "$2"
}
estado() {
  $DB -c "select s.name || ' ' || a.price::int || ' ' || c.status || ' ' || coalesce((select string_agg(i.name || ' ' || i.total_cents, ',')
            from public.comanda_items i where i.comanda_id = c.id), 'sem item') || ' = ' || c.total_cents
            from public.appointments a join public.services s on s.id = a.service_id
            join public.comandas c on c.appointment_id = a.id where a.id = '$ATEND'"
}
confere() { # $1 = o que é, $2 = veio, $3 = certo
  [ "$2" = "$3" ] || { echo "FALHOU ($1): esperava '$3', veio '$2'"; exit 1; }
}
NO_MEIO_EXIGE_SUCESSO=1

# 1) duas trocas
recomecar
VB=$(visto "$BARBA"); VL=$(visto "$LUZES")
segurar "$EU" "$(trocar "$BARBA" "$VB")"
no_meio "$EU" "SELECT $(trocar "$LUZES" "$VL") ->> 'code';" "duas trocas ao mesmo tempo"
confere "a segunda não desfaz a primeira" "$R" "OUTRA_PESSOA_MUDOU"
confere "fica a primeira, um item só" "$(estado)" "Barba 40 open Barba 4000 = 4000"

# 2) o fechamento primeiro
recomecar
VB=$(visto "$BARBA")
segurar "$EU" "$FECHAR"
no_meio "$EU" "SELECT $(trocar "$BARBA" "$VB") ->> 'code';" "trocar durante o fechamento"
case "$R" in COMANDA_FECHADA|ESTADO_INVALIDO) ;; *) echo "FALHOU: a troca devia ser recusada, veio '$R'"; exit 1 ;; esac
confere "o cobrado não muda" "$(estado)" "Corte 80 closed Corte 8000 = 8000"

# 3) a troca primeiro
recomecar
VB=$(visto "$BARBA")
segurar "$EU" "$(trocar "$BARBA" "$VB")"
no_meio "$EU" "SELECT $FECHAR;" "fechar durante a troca"
confere "fecha com o serviço novo" "$(estado)" "Barba 40 closed Barba 4000 = 4000"

# 4) o horário seguinte
recomecar
VL=$(visto "$LUZES")
segurar "$EU" "$(trocar "$LUZES" "$VL")"
NO_MEIO_EXIGE_SUCESSO=0
no_meio "" "SELECT private.trava_profissional('$PROF'); INSERT INTO public.appointments
  (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES ('$LOJA', '$PROF', '$CORTE', $INICIO + interval '30 minutes', $INICIO + interval '60 minutes', 'confirmed', 80);" \
  "marcar o horário seguinte durante a troca"
case "$TUDO" in *appointments_no_overlap*) ;; *) echo "FALHOU: o horário seguinte entrou por cima, veio '$TUDO'"; exit 1 ;; esac

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
