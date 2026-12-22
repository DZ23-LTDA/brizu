#!/bin/sh
# Teste de concorrência da migração 20261124000800_brizu_feriados (Supabase local).
# Uma "reserva" (conexão A) segura a trava do profissional, como book_appointment_*/
# reschedule fazem; o fechamento do feriado (conexão B) tem de ESPERAR
# essa trava, e não inserir o bloqueio no meio da reserva.
# Rodar: sh tests/sql/brizu-feriados-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-feriado
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000c1
PROF=00000000-0000-4000-8000-0000000000c2
SLUG=conc-feriado-teste
EMAIL=conc@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-feriado-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-feriado-[0-9a-f]{12}(-|\$)'"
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
  trinco_limpar brizu-feriados-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: feriados concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar (senão derrubar as
  # sessões dela abaixo, inclusive a vida, viraria "vida caiu" e TERM no trap)
  vida_soltar
  set +e
  # as conexões de fundo (pg_sleep de 4 s) terminam sozinhas; espera os jobs,
  # menos o trinco (que segura a exclusão mútua até a limpeza terminar) e a vida
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || [ "$J" = "${PVIDA:-}" ] || kill "$J" 2>/dev/null
  done
  # a limpeza entra no resultado: sobra de loja ou usuário é falha (só com o
  # trinco: sem ele, os dados podem ser de outra execução)
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta brizu-feriados-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  # por último, solta o trinco e encerra a execução (sessões e registro)
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: feriados concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('brizu-feriados-concorrencia', 0));\n" "$TOKEN" \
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
SELECT :'loja';
SQL
)


# espera uma conexão de fundo desta execução estar em pg_sleep (já com a trava)
esperar_trava() {
  for _ in $(seq 1 60); do
    [ "$($DB -c "select count(*) from pg_stat_activity
        where application_name = '$RUN' and wait_event = 'PgSleep' and pid <> pg_backend_pid()")" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo não pegou a trava em 30 s"; exit 1
}

# A: segura a trava do profissional por 8 s, com a chave ÚNICA que toda
# reserva usa desde a 20261124002300 (private.trava_profissional:
# 'booking-professional:' || profissional)
printf "BEGIN;\nSELECT pg_advisory_xact_lock(hashtextextended('booking-professional:%s', 0));\nSELECT pg_sleep(8);\nCOMMIT;\n" "$PROF" | reg_db >/dev/null 2>&1 &
PA=$!
esperar_trava

FECHAR="SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{\"sub\":\"$DONO\",\"role\":\"authenticated\"}',false);
SELECT (SELECT min(x.d) FROM (SELECT public.brizu_feriados_nacionais(y) AS d FROM generate_series(extract(year FROM now())::int, extract(year FROM now())::int + 1) AS y) AS x WHERE x.d > (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1) AS dia \\gset
SET statement_timeout = 'LIMITE';
SELECT public.brizu_definir_feriados_fechados('$LOJA', true, jsonb_build_array(jsonb_build_object(
  'reason','feriado_nacional:' || :'dia','title','T',
  'starts_at',(:'dia'::date)::timestamp AT TIME ZONE 'America/Sao_Paulo',
  'ends_at',(:'dia'::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')));"

# B: com A segurando a trava, o fechamento não pode passar em 1,5 s
if echo "$FECHAR" | sed 's/LIMITE/1500ms/' | $DB >/dev/null 2>&1; then
  echo "FALHOU: fechamento não esperou a trava da reserva"; exit 1
fi
# espera só A (o trinco também é um job de fundo e fica até o fim)
wait "$PA" || true
# Depois que A solta, o fechamento passa
N=$(echo "$FECHAR" | sed 's/LIMITE/20s/' | $DB | tail -1)
[ "$N" = "1" ] || { echo "FALHOU: fechamento após soltar a trava devolveu '$N'"; exit 1; }
# Profissional novo durante um fechamento em andamento: tem de esperar (C segura a
# trava da loja como o fechamento faz; o INSERT não pode passar em 1,5 s).
printf "BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('brizu_feriados:%s', 0));
SELECT pg_sleep(8);
COMMIT;
" "$LOJA" | reg_db >/dev/null 2>&1 &
PC=$!
esperar_trava
if printf "SET statement_timeout = '1500ms';
INSERT INTO public.professionals (shop_id, name) VALUES ('%s', 'Nova');
" "$LOJA" | $DB >/dev/null 2>&1; then
  echo "FALHOU: profissional novo não esperou o fechamento do feriado"; exit 1
fi
wait "$PC" || true
printf "INSERT INTO public.professionals (shop_id, name) VALUES ('%s', 'Nova');
" "$LOJA" | $DB >/dev/null

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
