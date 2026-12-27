#!/bin/sh
# Concorrência REAL da saída da equipe com a conexão do Google (migração 20261124003390), com duas conexões:
#   1. o retorno do Google está gravando a conexão quando a pessoa perde o acesso: a saída espera a gravação terminar e
#      leva a conexão nova para a fila. Lendo a conexão antes da tentativa, ela ficaria ligada na ficha;
#   2. a pessoa perde o acesso e o retorno do Google chega antes de a saída confirmar: a gravação espera e desiste.
# Rodar: sh tests/sql/saida-corta-google-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-saida
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-000000339001
PESSOA=00000000-0000-4000-8000-000000339002
PROF=00000000-0000-4000-8000-000000339003
SLUG=conc-saida-teste
EMAIL=conc-saida@teste.invalid
EMAIL_PES=conc-saida-pessoa@teste.invalid
LOJA_SQL="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-saida-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id='$DONO' and email='$EMAIL') or (id='$PESSOA' and email='$EMAIL_PES'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users
                    where (id='$DONO' and coalesce(email, '') <> '$EMAIL')
                       or (id='$PESSOA' and coalesce(email, '') <> '$EMAIL_PES'))
                 + (select count(*) from public.professionals p
                    where p.id='$PROF' and p.shop_id not in $LOJA_SQL)")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shop_members where shop_id in $LOJA_SQL;
    delete from public.professionals where shop_id in $LOJA_SQL;
    delete from private.brizu_google_a_encerrar where professional_id = '$PROF';
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where (id='$DONO' and email='$EMAIL'
        and not exists (select 1 from public.shops s where s.owner_id = auth.users.id))
       or (id='$PESSOA' and email='$EMAIL_PES');" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar saida-corta-google-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: saída corta o Google concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta saida-corta-google-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: saída corta o Google concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('saida-corta-google-concorrencia', 0));\n" "$TOKEN" \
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

# loja com uma pessoa da equipe ligada à ficha (gatilhos de cadastro desligados só nesta conexão)
LOJA=$(reg_db <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONO', '$EMAIL', now()), ('$PESSOA', '$EMAIL_PES', now());
INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, trial_ends_at)
VALUES (ARRAY['barbearia'], '$DONO', 'Conc Saida', '$SLUG', 'America/Sao_Paulo', 'active', now() + interval '7 days')
RETURNING id \gset
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'id', '$PESSOA', 'professional');
INSERT INTO public.professionals (id, shop_id, name, user_id) VALUES ('$PROF', :'id', 'Conc Saida', '$PESSOA');
SET session_replication_role = origin;
SELECT :'id';
SQL
)
case "$LOJA" in
  ????????-????-????-????-????????????) ;;
  *) echo "FALHOU: não consegui criar a loja da prova ('$LOJA')"; exit 1 ;;
esac
SEM_PAPEL="SELECT 1 \\g /dev/null"
GRAVAR="SELECT public.brizu_gravar_conexao_google('$PROF', 'conc-3390', 'enc-a', 'enc-r', now() + interval '1 hour', 's', 'pessoa@prova.invalid')"
SAIR="UPDATE public.professionals SET user_id = NULL WHERE id = '$PROF'"
tentativa() { $DB -c "select public.brizu_registrar_tentativa_google('$PROF', 'conc-3390')" >/dev/null; }
estado() {
  $DB -c "select (select count(*) from public.professional_calendar_tokens where professional_id = '$PROF')
    || '/' || (select count(*) from private.brizu_google_a_encerrar where professional_id = '$PROF')"
}

. "$(dirname "$0")/lib/concorrencia-provada.inc"

# ── 1. a conexão está sendo gravada; a saída espera e a leva para a fila ─────
tentativa
segurar "" "$GRAVAR" instrucao
no_meio "$SEM_PAPEL" "$SAIR;" "gravação antes da saída"
[ "$RCB" = "0" ] && [ "$(estado)" = "0/1" ] \
  || { echo "FALHOU (gravação antes da saída): a conexão devia ir para a fila, estado '$(estado)', veio '$R'"; exit 1; }
echo "  ok: gravação antes da saída (a saída esperou ${ESPEROU} ms e levou a conexão)"

# ── 2. a saída ainda não confirmou; o retorno do Google espera e desiste ─────
$DB -c "delete from private.brizu_google_a_encerrar where professional_id = '$PROF'" >/dev/null
$DB -c "update public.professionals set user_id = '$PESSOA' where id = '$PROF'" >/dev/null
tentativa
segurar "" "$SAIR" instrucao
no_meio "$SEM_PAPEL" "$GRAVAR;" "saída antes da gravação"
case "$TUDO" in
  *obsoleta*) ;;
  *) echo "FALHOU (saída antes da gravação): a gravação devia desistir, veio '$R'"; exit 1 ;;
esac
[ "$(estado)" = "0/0" ] || { echo "FALHOU (saída antes da gravação): sobrou conexão ($(estado))"; exit 1; }
echo "  ok: saída antes da gravação (esperou ${ESPEROU} ms e desistiu)"

OK=1
