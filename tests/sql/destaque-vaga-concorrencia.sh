#!/bin/sh
# Disputa da última vaga do destaque patrocinado (migração 20261124003640), com duas conexões: com 8 de 9 lugares
# tomados no mesmo grupo (cidade e ramo), dois estabelecimentos pedem o nono ao mesmo tempo. A segunda conexão
# ESPERA a primeira e recebe "sem_vaga"; o grupo nunca passa de 9. Depois, o MESMO estabelecimento pede destaque em
# dois ramos ao mesmo tempo: a segunda espera a trava da loja e recebe "ja_tem_destaque"; fica um destaque só.
# Rodar: sh tests/sql/destaque-vaga-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-destaque
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
# ids só desta prova
DONA=00000000-0000-4000-8000-000000364001
EMAIL=conc-destaque@teste.invalid
SLUGS="slug like 'conc-destaque-%'"
LOJAS="select id from public.shops where $SLUGS and owner_id = '$DONA'"

. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-destaque-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where $SLUGS)
  + (select count(*) from private.brizu_destaques where city_slug = 'cidade-conc-destaque')
  + (select count(*) from auth.users where id = '$DONA' and email = '$EMAIL')"
APAGAR_LOJAS="delete from private.brizu_destaques where shop_id in ($LOJAS);
    delete from public.shops where $SLUGS and owner_id = '$DONA';"
apagar_sobras() {
  ALHEIO=$($DB -c "select (select count(*) from auth.users where id = '$DONA' and email <> '$EMAIL')
                 + (select count(*) from public.shops where $SLUGS and owner_id <> '$DONA')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro dono; nada apagado"; return 1; }
  apagar_e_conferir "$APAGAR_LOJAS
    delete from auth.users where id = '$DONA' and email = '$EMAIL';" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar destaque-vaga-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: destaque vaga concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta destaque-vaga-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: destaque vaga concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('destaque-vaga-concorrencia', 0));\n" "$TOKEN" \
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

# dez estabelecimentos prontos na mesma cidade; os oito primeiros já com destaque
R=$(reg_db -q <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONA', '$EMAIL', now());
DO \$\$
DECLARE v_id uuid; v_svc uuid; v_pro uuid;
BEGIN
  FOR i IN 1..10 LOOP
    v_id := gen_random_uuid(); v_svc := gen_random_uuid(); v_pro := gen_random_uuid();
    INSERT INTO public.shops (id, owner_id, name, slug, timezone, business_type, marketplace_visible, plan_status,
                              bookings_enabled, trial_ends_at, city, state, ramos, claim_status)
    VALUES (v_id, '$DONA', 'Conc Destaque ' || i, 'conc-destaque-' || i, 'America/Sao_Paulo', 'barbearia', true,
            'active', true, now() + interval '30 days', 'Cidade Conc Destaque', 'SP', ARRAY['barbearia'], 'claimed');
    INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
    VALUES (v_svc, v_id, 'Corte', 50, 30, true, true);
    INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_pro, v_id, 'Pro', true);
    INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (v_pro, v_svc, v_id);
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    VALUES (v_id, 1, '09:00', '18:00', false);
  END LOOP;
END \$\$;
UPDATE public.shops SET ramos = ARRAY['barbearia', 'salao'] WHERE $SLUGS AND slug = 'conc-destaque-10';
SET session_replication_role = origin;
SELECT private.brizu_destaque_criar(id, 'barbearia', 7, 'plataforma', NULL, NULL, NULL)
  FROM public.shops WHERE $SLUGS AND substring(slug from '[0-9]+\$')::int <= 8 \g /dev/null
SELECT 'montado';
SQL
)
[ "$R" = "montado" ] || { echo "FALHOU: não montei o cenário da prova ('$R')"; exit 1; }
pedir() { echo "private.brizu_destaque_criar((SELECT id FROM public.shops WHERE slug = 'conc-destaque-$1'), 'barbearia', 7, 'plataforma', NULL, NULL, NULL)"; }

. "$(dirname "$0")/lib/concorrencia-provada.inc"

NO_MEIO_TRAVA="$(trava_advisory 'brizu_destaque|SP|cidade-conc-destaque|barbearia')"
segurar "" "$(pedir 9)"
no_meio "" "SELECT $(pedir 10);" "a última vaga"
case "$R" in
  *sem_vaga*) ;;
  *) echo "FALHOU: a segunda devia receber sem_vaga, veio '$R'"; exit 1 ;;
esac
N=$($DB -c "select count(*) from private.brizu_destaques where city_slug = 'cidade-conc-destaque' and encerrado_em is null")
[ "$N" = "9" ] || { echo "FALHOU: o grupo devia ter 9, tem $N"; exit 1; }
echo "  ok: a última vaga (a segunda esperou ${ESPEROU} ms e recebeu sem_vaga)"

pedir_no_ramo() { echo "private.brizu_destaque_criar((SELECT id FROM public.shops WHERE slug = 'conc-destaque-10'), '$1', 7, 'plataforma', NULL, NULL, NULL)"; }
# ramos diferentes têm travas de grupo diferentes: quem serializa é a linha do estabelecimento
NO_MEIO_TRAVA="l.locktype in ('transactionid', 'tuple')"
segurar "" "$(pedir_no_ramo salao)"
no_meio "" "SELECT $(pedir_no_ramo barbearia);" "a mesma loja em dois ramos"
case "$R" in
  *ja_tem_destaque*) ;;
  *) echo "FALHOU: a segunda devia receber ja_tem_destaque, veio '$R'"; exit 1 ;;
esac
N=$($DB -c "select count(*) from private.brizu_destaques d join public.shops s on s.id = d.shop_id
  where s.slug = 'conc-destaque-10' and d.encerrado_em is null")
[ "$N" = "1" ] || { echo "FALHOU: a loja devia ter 1 destaque, tem $N"; exit 1; }
echo "  ok: a mesma loja em dois ramos (a segunda esperou ${ESPEROU} ms e recebeu ja_tem_destaque)"

OK=1
