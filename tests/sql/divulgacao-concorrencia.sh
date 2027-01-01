#!/bin/sh
# Uma divulgação por pessoa em 7 dias, sob concorrência (migração 20261124003484). Só uma sai:
#   1. duas campanhas para a mesma pessoa no mesmo instante;
#   2. a campanha começa a sair e o convite de retorno chega junto;
#   3. o convite começa a sair e a campanha chega junto.
# E o registro do atendimento, que também muda a data do retorno:
#   4. o convite começa a sair e o registro chega junto: é recusado e nada se grava;
#   5. o registro muda a data e o convite chega junto: não sai com a data antiga.
# A segunda espera a trava da divulgação, e não outra qualquer. O horário de envio (9h às 20h) é provado com um relógio em que
# é meio-dia: a lista de fusos do Brasil sai durante a prova, só no banco descartável, e volta no fim, no erro, na interrupção e no
# --limpar, que serve à execução morta.
# Rodar: sh tests/sql/divulgacao-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-divulgacao
# a execução ganha um TOKEN ao se registrar (posse por execução, R15); toda
# conexão leva '$PFX-<token>' no application_name, e as de fundo se registram
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000034a1
PESSOA=00000000-0000-4000-8000-0000000034a2
LOJA=00000000-0000-4000-8000-0000000034a3
PROF=00000000-0000-4000-8000-0000000034a4
SERV=00000000-0000-4000-8000-0000000034a5
ATEND=00000000-0000-4000-8000-0000000034a6
RETORNO=00000000-0000-4000-8000-0000000034a7
SLUG=conc-divulgacao-teste
EMAIL=conc-divulgacao@teste.invalid
EMAIL_PESSOA=conc-divulgacao-pessoa@teste.invalid

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-divulgacao-<token>...'. Os dados de
# marcador só saem com o TRINCO desta execução (ou no --limpar, sem execução
# viva). Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-divulgacao-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where (id, email) in (('$DONO', '$EMAIL'), ('$PESSOA', '$EMAIL_PESSOA')))
  + (select count(*) from pg_class where oid = to_regclass('provas_concorrencia.lista_de_fusos'))
  + (select count(*) from public.outbox_events where tenant_id in $DA_LOJA)"
# Devolve a lista de fusos do Brasil. Não depende do resto da limpeza: a loja da prova, se ainda existir, volta antes para o fuso
# de sempre. É uma instrução só: ou a trava volta igual à de antes e validada, ou nada muda e o texto dela continua guardado.
# $1 = sem-trinco: esta execução perdeu o trinco; só mexe se nenhuma outra o tiver.
devolver_fuso() {
  $DB -q >/dev/null <<SQL
DO \$fuso\$
DECLARE v_def text; v_agora text;
BEGIN
  IF to_regclass('provas_concorrencia.lista_de_fusos') IS NULL THEN
    -- nada foi tirado por esta prova: ainda assim a trava tem de estar lá, validada
    PERFORM 1 FROM pg_constraint WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated;
    IF NOT FOUND THEN RAISE EXCEPTION 'a lista de fusos não está no banco, e não há texto guardado dela'; END IF;
    RETURN;
  END IF;
  IF '${1:-}' = 'sem-trinco' AND NOT pg_try_advisory_xact_lock(hashtextextended('divulgacao-concorrencia', 0)) THEN
    RAISE NOTICE 'outra execução desta prova está com a lista de fusos';
    RETURN;
  END IF;
  SELECT t.def INTO STRICT v_def FROM provas_concorrencia.lista_de_fusos t;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk') THEN
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET timezone = 'America/Sao_Paulo' WHERE slug = '$SLUG' AND owner_id = '$DONO';
    SET LOCAL session_replication_role = origin;
    EXECUTE 'ALTER TABLE public.shops ADD CONSTRAINT shops_fuso_chk ' || v_def;
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_agora FROM pg_constraint
   WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated;
  IF v_agora IS DISTINCT FROM v_def THEN
    RAISE EXCEPTION 'a lista de fusos não voltou como era: %', coalesce(v_agora, 'ausente ou sem validar');
  END IF;
  DROP TABLE provas_concorrencia.lista_de_fusos;
END \$fuso\$;
SQL
}
apagar_sobras() {
  devolver_fuso || { echo "FALHOU: a lista de fusos não voltou; rode de novo com --limpar"; return 1; }
  ALHEIO=$($DB -c "select count(*) from auth.users where (id='$DONO' and coalesce(email, '') <> '$EMAIL') or (id='$PESSOA' and coalesce(email, '') <> '$EMAIL_PESSOA')")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: um id desta prova é de outro usuário; nada apagado"; return 1; }
  # a fila de eventos não sai com a loja: sai antes, pela loja. O aceite e o registro são imutáveis: só saem com os gatilhos parados
  apagar_e_conferir "delete from public.outbox_events where tenant_id in $DA_LOJA;
    set session_replication_role = replica;
    delete from public.client_consents where shop_id in $DA_LOJA;
    delete from public.procedure_records where shop_id in $DA_LOJA;
    delete from public.ficha_acessos where shop_id in $DA_LOJA;
    set session_replication_role = origin;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where (id, email) in (('$DONO', '$EMAIL'), ('$PESSOA', '$EMAIL_PESSOA'))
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
  trinco_limpar divulgacao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava (a
  # primeira, sem ela, só encerra sessões mortas, inclusive um trinco órfão)
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: divulgação concorrência"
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
    if ! trinco_ainda_desta divulgacao-concorrencia; then
      OK=0; ST=1
      devolver_fuso sem-trinco || echo "FALHOU: a lista de fusos não voltou; rode com --limpar"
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
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: divulgação concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('divulgacao-concorrencia', 0));\n" "$TOKEN" \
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
-- o texto da trava fica guardado antes de ela sair: uma prova morta não a perde. Sem a trava validada, a prova falha aqui
CREATE TABLE provas_concorrencia.lista_de_fusos (def text NOT NULL);
INSERT INTO provas_concorrencia.lista_de_fusos
  VALUES ((SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid = 'public.shops'::regclass AND conname = 'shops_fuso_chk' AND convalidated));
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, phone, phone_confirmed_at, created_at, updated_at) VALUES
  ('$DONO', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '$EMAIL', now(), NULL, NULL, now(), now()),
  ('$PESSOA', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '$EMAIL_PESSOA', now(), '5511934843484', now(), now(), now());
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
  VALUES ('$PESSOA', 'phone', private.brizu_cadastro_fone_da_conta('5511934843484'));
INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, address, city, ramos, plan, plan_status, claim_status, marketplace_visible, bookings_enabled)
  SELECT '$LOJA', '$DONO', 'Conc', '$SLUG', z.name, now() + interval '20 days', 'Rua 1', 'Manaus', ARRAY['cilios'], 'free', 'active', 'claimed', true, true
    FROM pg_timezone_names z
   WHERE z.name ~ '^Etc/GMT[+-][0-9]+\$' AND extract(hour FROM now() AT TIME ZONE z.name) = 12 ORDER BY z.name LIMIT 1;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$LOJA', '$DONO', 'owner');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('$PROF', '$LOJA', 'Ana');
INSERT INTO public.services (id, shop_id, name, price) VALUES ('$SERV', '$LOJA', 'Serviço', 50);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES ('$LOJA', '$PROF', '$SERV');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT '$LOJA', d, '09:00', '18:00', false FROM generate_series(0, 6) d;
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES ('$PESSOA', '$LOJA', 'Pessoa', '11934843484', '$PESSOA');
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, created_at, origem, actor_user_id)
  SELECT '$LOJA', '$PESSOA', 'marketing', 'termo', t.versao, 'accepted', now() - interval '3 days', now() - interval '3 days', 'app', '$PESSOA'
    FROM private.brizu_texto_do_aceite_de_marketing() t;
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES ('$ATEND', '$LOJA', '$PROF', '$SERV', '$PESSOA', now() - interval '20 days', now() - interval '20 days' + interval '30 minutes', 'completed', 50);
INSERT INTO private.brizu_retorno_automatico (shop_id, ligado_por) VALUES ('$LOJA', '$DONO');
SET LOCAL session_replication_role = origin;
SELECT private.brizu_recalcular_prontidao(ARRAY['$LOJA'::uuid]);
COMMIT;
SQL

. "$(dirname "$0")/lib/concorrencia-provada.inc"
NO_MEIO_EXIGE_SUCESSO=1
DIVULGACAO="brizu-divulgacao:$LOJA:$PESSOA"

# duas campanhas (1 e 2) na vez de sair e o convite reservado, tudo como novo
recomecar() {
  $DB <<SQL >/dev/null
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.whatsapp_campaign_recipients WHERE shop_id = '$LOJA';
DELETE FROM public.whatsapp_campaigns WHERE shop_id = '$LOJA';
DELETE FROM public.outbox_events WHERE tenant_id = '$LOJA';
DELETE FROM public.recommended_returns WHERE shop_id = '$LOJA';
INSERT INTO public.whatsapp_campaigns (id, shop_id, name, message, status)
  SELECT ('00000000-0000-4000-8001-00000000000' || n)::uuid, '$LOJA', 'Promo ' || n, 'Promo', 'sending' FROM generate_series(1, 2) n;
INSERT INTO public.outbox_events (id, tenant_id, event_id, event_type, aggregate_id, channel, status, claim_token, claimed_at, lease_expires_at)
  SELECT ('00000000-0000-4000-8003-00000000000' || n)::uuid, '$LOJA', gen_random_uuid(), 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED',
         ('00000000-0000-4000-8002-00000000000' || n)::uuid, 'whatsapp', 'PROCESSING',
         ('00000000-0000-4000-8004-00000000000' || n)::uuid, now(), now() + interval '30 minutes' FROM generate_series(1, 2) n;
INSERT INTO public.whatsapp_campaign_recipients (id, campaign_id, shop_id, client_id, phone, status, outbox_event_id)
  SELECT ('00000000-0000-4000-8002-00000000000' || n)::uuid, ('00000000-0000-4000-8001-00000000000' || n)::uuid, '$LOJA', '$PESSOA',
         '11934843484', 'pending', ('00000000-0000-4000-8003-00000000000' || n)::uuid FROM generate_series(1, 2) n;
INSERT INTO public.recommended_returns (id, shop_id, client_id, appointment_id, recommended_for, status, send_state, reserved_until, link_code)
  VALUES ('$RETORNO', '$LOJA', '$PESSOA', '$ATEND', private.brizu_dia_da_loja('$LOJA', now()), 'recommended', 'pending',
          now() + interval '30 minutes', 'conc34840000000000000000000000000');
COMMIT;
SQL
}
# o que o servidor chama logo antes de mandar; a linha devolvida é a ordem de enviar
campanha() {
  echo "(SELECT count(*) FROM public.dz23_begin_whatsapp_campaign_delivery('00000000-0000-4000-8002-00000000000$1', '00000000-0000-4000-8003-00000000000$1', '00000000-0000-4000-8004-00000000000$1', false))"
}
CONVITE="public.brizu_registrar_envio_do_retorno('$RETORNO', 'tentando')"
conferir() { # $1 = o que é; $2 = campanha 1, campanha 2 e convite, como ficaram
  V=$($DB -c "select string_agg(d.status || coalesce(':' || d.error, ''), ' ' order by d.id) || ' ' ||
                     (select r.send_state || coalesce(':' || r.send_reason, '') from public.recommended_returns r where r.id = '$RETORNO')
                from public.whatsapp_campaign_recipients d where d.shop_id = '$LOJA'")
  [ "$V" = "$2" ] || { echo "FALHOU ($1): esperava '$2', veio '$V'"; exit 1; }
}
saiu() { # $1 = o que é; $2 = resposta da primeira; $3 = resposta da segunda
  [ "$RA|$R" = "$2|$3" ] || { echo "FALHOU ($1): esperava só a primeira ('$2|$3'), veio '$RA|$R'"; exit 1; }
}

# 1) duas campanhas para a mesma pessoa
recomecar
segurar "" "$(campanha 1)"
NO_MEIO_TRAVA=$(trava_advisory "$DIVULGACAO")
no_meio "" "SELECT $(campanha 2);" "duas campanhas juntas"
saiu "duas campanhas juntas" 1 0
conferir "duas campanhas juntas" "processing skipped:divulgacao_ha_menos_de_7_dias pending"

# 2) a campanha primeiro, o convite espera e fica para outro dia
recomecar
segurar "" "$(campanha 1)"
NO_MEIO_TRAVA=$(trava_advisory "$DIVULGACAO")
no_meio "" "SELECT ($CONVITE)::text;" "convite durante a campanha"
saiu "convite durante a campanha" 1 false
conferir "convite durante a campanha" "processing pending pending:recente"

# 3) o convite primeiro, a campanha espera e pula a pessoa
recomecar
segurar "" "$CONVITE"
NO_MEIO_TRAVA=$(trava_advisory "$DIVULGACAO")
no_meio "" "SELECT $(campanha 2);" "campanha durante o convite"
saiu "campanha durante o convite" true 0
conferir "campanha durante o convite" "pending skipped:divulgacao_ha_menos_de_7_dias sending"

# 4 e 5) o registro do atendimento com data de retorno. A trava é a da linha do retorno
DONA="SELECT set_config('request.jwt.claims', '{\"sub\":\"$DONO\",\"role\":\"authenticated\"}', false);"
REGISTRO="(SELECT coalesce(v->>'code', v->>'ok') FROM public.brizu_registro_gravar('$ATEND', 'Limpeza completa', _retorno_em => private.brizu_dia_da_loja('$LOJA', now()) + 20) v)"
registros() { # $1 = o que é; $2 = quantos registros; $3 = situação e dias do retorno
  V=$($DB -c "select (select count(*) from public.procedure_records where appointment_id = '$ATEND') || ' ' || r.send_state || ' ' ||
                     (r.recommended_for - private.brizu_dia_da_loja('$LOJA', now())) from public.recommended_returns r where r.appointment_id = '$ATEND'")
  [ "$V" = "$2 $3" ] || { echo "FALHOU ($1): esperava '$2 $3', veio '$V'"; exit 1; }
}
recomecar
segurar "" "$CONVITE"
NO_MEIO_TRAVA="l.locktype = 'transactionid'"
no_meio "$DONA" "SELECT $REGISTRO;" "registro durante o convite"
saiu "registro durante o convite" true RETORNO_JA_ENVIADO
registros "registro durante o convite" 0 "sending 0"

recomecar
segurar "$DONA" "$REGISTRO"
NO_MEIO_TRAVA="l.locktype = 'transactionid'"
no_meio "" "SELECT ($CONVITE)::text;" "convite durante o registro"
saiu "convite durante o registro" true false
registros "convite durante o registro" 1 "pending 20"

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
