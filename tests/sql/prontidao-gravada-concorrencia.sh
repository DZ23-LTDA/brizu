#!/bin/sh
# Concorrência da prontidão gravada (migração 20261124003150) no Supabase local, com a concorrência
# PROVADA pelo auxiliar tests/sql/lib/concorrencia-provada.inc (B presa na trava que A segura, conferido
# em pg_stat_activity/pg_blocking_pids, e B começou antes do commit de A).
#
# Uma loja pronta desta prova, com um serviço só:
#   A tira a loja da vitrine numa transação aberta: o gatilho grava "não pronta" e segura a linha da
#     prontidão (FOR UPDATE);
#   B grava uma concessão de plano (não muda a prontidão; o gatilho recalcula). B tem de ESPERAR a linha
#     de A e só então calcular, vendo a loja fora da vitrine. (serviço, profissional e expediente não
#     servem de par: outro gatilho já os põe em fila com uma trava advisory por loja.)
# A linha final diz "não pronta", válida, igual à função. Sem a trava antes do cálculo, B calcularia com
# a loja ainda na vitrine e gravaria "pronta" por cima: a vitrine ofereceria agendamento numa loja que não
# agenda.
# Segundo caso: mudar plan_entitlements durante o primeiro cálculo de uma loja (a invalidação espera).
# Terceiro caso: a loja volta ao catálogo enquanto o serviço muda, e o texto da busca fica com os dois (20261124003512).
# Rodar: sh tests/sql/prontidao-gravada-concorrencia.sh   (apaga os dados no fim)
#        sh tests/sql/prontidao-gravada-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-prontidao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000003a1
SLUG=conc-prontidao-teste
# o direito que só esta prova grava em plan_entitlements (nenhuma regra o lê)
DIREITO=conc-prontidao-teste
EMAIL=conc-prontidao@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a loja de slug fixo dela
# (serviço, profissional, quem faz o quê, expediente e a linha da prontidão saem com a loja, em
# cascata). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-prontidao-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from private.brizu_prontidao_loja where shop_id in $DA_LOJA)"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from public.plan_entitlements where feature='$DIREITO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from public.plan_entitlements where feature='$DIREITO')
      + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar prontidao-gravada-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: prontidão gravada concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta prontidao-gravada-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: duas sessões na mesma loja, a prontidão final é a da função"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
conectar
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: uma execução por vez (ids fixos)
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('prontidao-gravada-concorrencia', 0));\n" "$TOKEN" \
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

# a loja pronta desta prova (como a semente do CI: loja, profissional, serviço, quem faz, expediente)
LOJA=$($DB <<SQL | tail -1
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('$DONO', '$EMAIL', now());
WITH loja AS (
  INSERT INTO public.shops (ramos, owner_id, name, slug, business_type, address, city, state, phone,
                            plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], '$DONO', 'Conc Prontidão', '$SLUG', 'barbearia', 'Rua 1', 'Brasília', 'DF', '61900000002',
          'active', true, true)
  RETURNING id
), prof AS (
  INSERT INTO public.professionals (shop_id, name, user_id, active)
  SELECT id, 'Conc Prof', '$DONO', true FROM loja RETURNING id, shop_id
), serv AS (
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
  SELECT id, 'Corte', 50, 30, true, true FROM loja RETURNING id, shop_id
), ps AS (
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT prof.shop_id, prof.id, serv.id FROM prof, serv RETURNING shop_id
)
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT loja.id, d, '08:00', '20:00', false FROM loja, generate_series(0, 6) d;
SELECT id FROM public.shops WHERE slug = '$SLUG';
SQL
)
ANTES=$($DB -c "select pronta::text from private.brizu_prontidao_loja where shop_id = '$LOJA'")
[ "$ANTES" = "true" ] || { echo "FALHOU: pré-condição: a loja da prova devia estar pronta (linha: '$ANTES')"; exit 1; }

# a segunda conexão tem de terminar sem erro (impasse viraria erro 40P01)
NO_MEIO_EXIGE_SUCESSO=1
. "$(dirname "$0")/lib/concorrencia-provada.inc"

# A: tira a loja da vitrine (o gatilho grava "não pronta" e segura a linha da prontidão).
# B: grava uma concessão; o gatilho dela espera a linha e recalcula depois do commit de A.
segurar "" "UPDATE public.shops SET marketplace_visible = false WHERE id = '$LOJA'" instrucao
NO_MEIO_TRAVA="l.locktype = 'transactionid'"
no_meio "" "INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by) VALUES ('$LOJA', 'pro', 'manual', 'grant', '$DONO');" "recálculo x recálculo"

FINAL=$($DB -c "select pr.pronta::text || '|' || public.dz23_shop_ready_for_booking(pr.shop_id)::text || '|' ||
                       (pr.reavaliar_em > now())::text
                  from private.brizu_prontidao_loja pr where pr.shop_id = '$LOJA'")
[ "$FINAL" = "false|false|true" ] || { echo "FALHOU: depois das duas sessões a linha devia dizer 'não pronta', válida, igual à função (gravada|função|válida = $FINAL)"; exit 1; }

# Mudança de plan_entitlements durante o PRIMEIRO cálculo de uma loja. A: a loja está sem linha e o gatilho
# a cria (sem commit, com a regra antiga). B: a invalidação tem de ESPERAR A (trava da tabela) e então
# invalidar também a linha nova. Sem a trava, B não a veria, e ela ficaria valendo até o prazo.
# A rotina brizu-reavaliar-prontidao (pg_cron, a cada 15 min) cria a linha que falta e regrava a invalidada:
# por isso A apaga a linha na própria transação e B lê o resultado antes do seu commit. Lida depois, numa
# conexão à parte, a linha podia já ter sido regravada pela rotina, e a prova falhava sem defeito nenhum.
segurar "" "DELETE FROM private.brizu_prontidao_loja WHERE shop_id = '$LOJA';
UPDATE public.services SET active = active WHERE shop_id = '$LOJA'" instrucao
NO_MEIO_TRAVA="l.locktype = 'relation' and l.relation = 'private.brizu_prontidao_loja'::regclass"
no_meio "" "BEGIN;
INSERT INTO public.plan_entitlements (vertical, tier, feature, included) VALUES ('BARBER', 'free', '$DIREITO', false);
SELECT pr.refazer::text FROM private.brizu_prontidao_loja pr WHERE pr.shop_id = '$LOJA';
COMMIT;" "invalidação x primeiro cálculo"
[ "$R" = "true" ] || { echo "FALHOU: a linha criada durante a mudança de direitos devia estar marcada para refazer (refazer = '$R')"; exit 1; }
# sai o direito da prova, e as outras lojas do descartável voltam a ter linha válida
$DB -c "delete from public.plan_entitlements where feature = '$DIREITO'" >/dev/null
$DB -c "select public.brizu_reavaliar_prontidao(5000)" >/dev/null

# Texto da busca (20261124003512). A situação do cadastro muda o texto e não passa pela prontidão: aqui a única espera
# possível é a trava do perfil. A devolve a loja ao catálogo em outro estado, B muda o serviço. Sem a trava, B não veria a
# loja no catálogo, não gravaria texto nenhum, e o de A ficaria com o serviço velho.
$DB -c "update public.shops set marketplace_visible = true, claim_status = 'hidden' where id = '$LOJA'" >/dev/null
TEXTO=$($DB -c "select count(*) from private.brizu_busca_texto where shop_id = '$LOJA'")
[ "$TEXTO" = "0" ] || { echo "FALHOU: pré-condição: a loja escondida devia estar sem texto gravado"; exit 1; }
segurar "" "UPDATE public.shops SET claim_status = 'claimed', state = 'GO' WHERE id = '$LOJA'" instrucao
NO_MEIO_TRAVA=$(trava_advisory "brizu_busca_texto:$LOJA")
no_meio "" "UPDATE public.services SET name = 'Corte Simultâneo' WHERE shop_id = '$LOJA';" "texto da busca x texto da busca"
TEXTO=$($DB -c "select (b.texto @@ websearch_to_tsquery('simple', 'go simultaneo'))::text from private.brizu_busca_texto b where b.shop_id = '$LOJA'")
[ "$TEXTO" = "true" ] || { echo "FALHOU: o texto da busca perdeu uma das duas gravações ('$TEXTO')"; exit 1; }

OK=1
