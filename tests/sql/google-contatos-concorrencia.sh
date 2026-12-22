#!/bin/sh
# Concorrência REAL dos Contatos do Google, com duas conexões ao banco local
# (migrações 20261124001300 e 20261124001910: um só pendente por cliente). Uma conexão (A) segura a trava dentro de uma
# transação aberta; a outra (B) chega no meio. Confere-se que B ESPERA (não
# passa no meio), termina sem impasse depois que A confirma, e que nada
# duplica:
#   1. reserva x reserva (brizu_reservar_contato_google): uma só linha de
#      vínculo; a segunda recebe "ocupado";
#   2. renovação e reserva, NAS DUAS ORDENS:
#      - A renova a reserva (brizu_renovar_reserva_contato); B, reservando,
#        espera e recebe "ocupado" (a renovação valeu, a senha não muda);
#      - A reserva de novo ("reconciliar", senha nova); B, renovando a senha
#        antiga, espera e recebe false (a resposta atrasada não ganha);
#   3. fila por cliente (private.brizu_enfileirar_contato_google, modo que
#      espera), nas duas ordens das conexões: um só pedido PENDING no canal
#      google_contacts;
#   4. importação da loja (brizu_enfileirar_contatos_da_loja) x fila por
#      cliente, nas duas ordens: um só pedido PENDING por cliente.
# Rodar: sh tests/sql/google-contatos-concorrencia.sh   (apaga os dados no fim)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-contatos
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000d1
PROF=00000000-0000-4000-8000-0000000000d2
# segundo profissional da dona (para a troca de profissional dos Contatos)
P2=00000000-0000-4000-8000-0000000000d7
C1=00000000-0000-4000-8000-0000000000d3
C2=00000000-0000-4000-8000-0000000000d4
C3=00000000-0000-4000-8000-0000000000d5
C4=00000000-0000-4000-8000-0000000000d6
SLUG=conc-contatos-teste
EMAIL=conc-contatos@teste.invalid
LOJA_SQL="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"

# ── limpeza por MARCADOR (R15): a dona de id fixo COM o e-mail desta prova e a
# loja de slug fixo dela; sessões 'conc-contatos-<token>...'. Ver
# tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-contatos-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.outbox_events where aggregate_id in ('$C1','$C2','$C3','$C4'))
  + (select count(*) from public.domain_events where aggregate_id in ('$C1','$C2','$C3','$C4'))
  + (select count(*) from public.client_google_contacts where client_id in ('$C1','$C2','$C3','$C4'))
  + (select count(*) from public.clients where id in ('$C1','$C2','$C3','$C4'))
  + (select count(*) from public.professionals where id in ('$PROF','$P2'))
  + (select count(*) from public.professional_calendar_tokens where professional_id in ('$PROF','$P2'))"
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  # só os ids fixos desta prova; a loja só sai se não tiver NADA além deles
  ALHEIO=$($DB -c "select (select count(*) from public.clients where shop_id in $LOJA_SQL
                             and id not in ('$C1','$C2','$C3','$C4'))
                        + (select count(*) from public.professionals where shop_id in $LOJA_SQL
                             and id not in ('$PROF','$P2'))")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: a loja desta prova tem cliente ou profissional alheio; nada apagado"; return 1; }
  # sobra de execução anterior (só com o trinco: nenhuma outra execução viva)
  $DB >/dev/null <<'SQL'
DO $limpa$
DECLARE g record;
BEGIN
  FOR g IN SELECT tgname FROM pg_trigger
            WHERE tgrelid = 'public.outbox_events'::regclass AND tgname LIKE 'prova_contatos_fora_%' LOOP
    EXECUTE format('DROP TRIGGER %I ON public.outbox_events', g.tgname);
  END LOOP;
  FOR g IN SELECT p.oid::regprocedure AS f FROM pg_proc p
            WHERE p.pronamespace = 'provas_concorrencia'::regnamespace AND p.proname LIKE 'contatos_fora_%' LOOP
    EXECUTE format('DROP FUNCTION %s', g.f);
  END LOOP;
END $limpa$;
SQL
  apagar_e_conferir "    delete from public.outbox_events where aggregate_id in ('$C1','$C2','$C3','$C4')
      and tenant_id in $LOJA_SQL;
    delete from public.domain_events where aggregate_id in ('$C1','$C2','$C3','$C4')
      and tenant_id in $LOJA_SQL;
    delete from public.client_google_contacts where client_id in ('$C1','$C2','$C3','$C4')
      and shop_id in $LOJA_SQL;
    delete from public.professional_calendar_tokens where professional_id in ('$PROF','$P2')
      and professional_id in (select id from public.professionals where shop_id in $LOJA_SQL);
    delete from public.clients where id in ('$C1','$C2','$C3','$C4') and shop_id in $LOJA_SQL;
    delete from public.professionals where id in ('$PROF','$P2') and shop_id in $LOJA_SQL;
    delete from public.shops where slug='$SLUG' and owner_id='$DONO'
      and not exists (select 1 from public.clients c where c.shop_id = shops.id)
      and not exists (select 1 from public.professionals p where p.shop_id = shops.id);
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar google-contatos-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: contatos concorrência"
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
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta google-contatos-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: contatos concorrência"; fi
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
# a sessão do trinco segura também a trava da rotina agendada de importação de
# Contatos (brizu_importar_contatos_pendentes desiste com ela ocupada): a
# rotina de 2 em 2 min não importa a loja da prova no meio dos casos
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT CASE WHEN pg_try_advisory_lock(hashtextextended('google-contatos-concorrencia', 0)) THEN pg_advisory_lock(hashtextextended('brizu-importar-contatos-google', 0))::text END;\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('google-contatos-concorrencia', 0));\n" "$TOKEN" \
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

# dona com Google + Contatos; 4 clientes criados ANTES da conexão (o gatilho
# não enfileira nada) e sem vínculo
LOJA=$($DB <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','$EMAIL',now(),now(),now());
INSERT INTO public.shops (owner_id, name, slug) VALUES ('$DONO', 'Conc contatos', '$SLUG');
INSERT INTO public.professionals (id, shop_id, name, user_id) SELECT '$PROF', id, 'Dona', '$DONO' FROM $LOJA_SQL AS s(id);
INSERT INTO public.professionals (id, shop_id, name, user_id, created_at)
  SELECT '$P2', id, 'Dona 2', '$DONO', now() + interval '1 second' FROM $LOJA_SQL AS s(id);
INSERT INTO public.clients (id, shop_id, name, phone)
  SELECT c, s.id, 'Cliente conc', '119000000' || right(c::text, 2) FROM $LOJA_SQL AS s(id),
         unnest(ARRAY['$C1','$C2','$C3','$C4']::uuid[]) AS c;
SET session_replication_role = origin;
INSERT INTO public.professional_calendar_tokens
  (professional_id, provider, state, scope, email, refresh_token_enc, contatos_importados_em)
VALUES ('$PROF', 'google', 'CONNECTED',
        'openid https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar.events',
        'dona@gmail.com', 'enc-sintetico', NULL);
SELECT id FROM $LOJA_SQL AS s(id);
SQL
)
[ -n "$LOJA" ] || { echo "FALHOU: não montei a loja da prova"; exit 1; }
# o consumidor da fila (rotina de 1 em 1 min do ambiente local) não reivindica
# os pedidos da loja da prova: nascem com a próxima tentativa daqui a 1 h.
# Só a loja, o canal de Contatos e os 4 clientes fixos da prova, com nome por
# execução (mesmo que a prova morra antes da limpeza, nada além dela é tocado); o gatilho
# sai na limpeza (que, com o trinco, também tira sobra de execução morta).
$DB >/dev/null <<SQL
CREATE FUNCTION provas_concorrencia.contatos_fora_$TOKEN() RETURNS trigger
LANGUAGE plpgsql AS \$f\$ BEGIN NEW.next_attempt_at := now() + interval '1 hour'; RETURN NEW; END \$f\$;
CREATE TRIGGER prova_contatos_fora_$TOKEN BEFORE INSERT ON public.outbox_events
  FOR EACH ROW WHEN (NEW.tenant_id = '$LOJA' AND NEW.channel = 'google_contacts'
                    AND NEW.event_type = 'CLIENT_UPSERTED'
                    AND NEW.aggregate_id IN ('$C1', '$C2', '$C3', '$C4'))
  EXECUTE FUNCTION provas_concorrencia.contatos_fora_$TOKEN();
SQL

# espera a conexão de fundo desta execução estar em pg_sleep (já com a trava)
esperar_trava() {
  for _ in $(seq 1 60); do
    [ "$($DB -c "select count(*) from pg_stat_activity
        where application_name = '$RUN' and wait_event = 'PgSleep' and pid <> pg_backend_pid()")" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo não pegou a trava em 30 s"
  sed 's/^/  A: /' "$TMP/a" 2>/dev/null | head -5
  exit 1
}
ms() { date +%s%3N; }

# A: abre transação, roda o SELECT $1 (resultado marcado com "A:" em $TMP/a),
# segura por 8 s e confirma
segurar() {
  printf "BEGIN;\nSELECT 'A:' || (%s)::text;\nSELECT pg_sleep(8);\nCOMMIT;\n" "${1%;}" \
    | reg_db -q >"$TMP/a" 2>&1 &
  PA=$!
  esperar_trava
}
# B: com A segurando, roda $1 até 30 s; precisa ESPERAR (>= 2 s) e terminar
# sem erro (impasse viraria erro 40P01). Resultado em $R, espera em $ESPEROU ms.
no_meio() {
  T0=$(ms)
  R=$(printf "SET statement_timeout = '30s';\n%s\n" "$1" | $DB | tail -1) \
    || { echo "FALHOU ($2): a segunda conexão deu erro (impasse ou tempo esgotado)"; exit 1; }
  ESPEROU=$(( $(ms) - T0 ))
  wait "$PA" || { echo "FALHOU ($2): a primeira conexão deu erro"; exit 1; }
  RA=$(sed -n 's/^A://p' "$TMP/a" | tail -1)
  [ "$ESPEROU" -ge 2000 ] || { echo "FALHOU ($2): a segunda conexão não esperou a primeira (${ESPEROU} ms)"; exit 1; }
}
pendentes() {
  $DB -c "select count(*) from public.outbox_events
           where channel = 'google_contacts' and aggregate_id = '$1' and status = 'PENDING'"
}
zerar_fila() {
  $DB -c "delete from public.outbox_events where aggregate_id in ('$C1','$C2','$C3','$C4') and tenant_id = '$LOJA';
          delete from public.domain_events where aggregate_id in ('$C1','$C2','$C3','$C4') and tenant_id = '$LOJA';" >/dev/null
}
RESERVAR="SELECT public.brizu_reservar_contato_google('$C1', '$LOJA', '$PROF', 'dona@gmail.com');"

# ── 1. reserva x reserva ─────────────────────────────────────────────────────
segurar "$RESERVAR"
no_meio "$RESERVAR" "reserva x reserva"
case "$RA" in criar:*) ;; *) echo "FALHOU (reserva x reserva): a primeira devia criar, veio '$RA'"; exit 1;; esac
[ "$R" = "ocupado" ] || { echo "FALHOU (reserva x reserva): a segunda devia ver 'ocupado', veio '$R'"; exit 1; }
N=$($DB -c "select count(*) from public.client_google_contacts where client_id = '$C1'")
[ "$N" = "1" ] || { echo "FALHOU (reserva x reserva): $N linhas de vínculo"; exit 1; }
echo "  ok: reserva x reserva (uma linha, a segunda esperou ${ESPEROU} ms e viu ocupado)"

# ── 2. renovação e reserva, nas duas ordens ──────────────────────────────────
SENHA=$($DB -c "update public.client_google_contacts set reservado_em = clock_timestamp() - interval '2 minutes'
                 where client_id = '$C1' returning reserva" | head -1)
segurar "SELECT public.brizu_renovar_reserva_contato('$C1', '$SENHA');"
no_meio "$RESERVAR" "renova e depois reserva"
[ "$RA" = "true" ] || { echo "FALHOU (renova e depois reserva): a renovação devia valer, veio '$RA'"; exit 1; }
[ "$R" = "ocupado" ] || { echo "FALHOU (renova e depois reserva): a reserva devia ver 'ocupado', veio '$R'"; exit 1; }
[ "$($DB -c "select reserva from public.client_google_contacts where client_id = '$C1'")" = "$SENHA" ] \
  || { echo "FALHOU (renova e depois reserva): a senha mudou"; exit 1; }
echo "  ok: renova e depois reserva (esperou ${ESPEROU} ms; ocupado, senha mantida)"

$DB -c "update public.client_google_contacts set reservado_em = clock_timestamp() - interval '2 minutes'
         where client_id = '$C1'" >/dev/null
segurar "$RESERVAR"
no_meio "SELECT public.brizu_renovar_reserva_contato('$C1', '$SENHA');" "reserva e depois renova"
case "$RA" in reconciliar:*) ;; *) echo "FALHOU (reserva e depois renova): a reserva devia reconciliar, veio '$RA'"; exit 1;; esac
[ "$R" = "f" ] || { echo "FALHOU (reserva e depois renova): a senha antiga não pode renovar, veio '$R'"; exit 1; }
[ "$($DB -c "select reserva::text from public.client_google_contacts where client_id = '$C1'")" = "${RA#reconciliar:}" ] \
  || { echo "FALHOU (reserva e depois renova): a senha nova não ficou"; exit 1; }
echo "  ok: reserva e depois renova (esperou ${ESPEROU} ms; senha antiga recusada)"

# ── 3. fila por cliente: recuperação (espera a trava do cliente) x gatilho do
# cliente (não espera), nas duas ordens ────────────────────────────────────────
RECUPERA="SELECT private.brizu_enfileirar_contato_google('$LOJA', '$C2', '$PROF', true);"
GATILHO="SELECT private.brizu_enfileirar_contato_google('$LOJA', '$C2', '$PROF', false);"
for ORDEM in recuperacao-primeiro gatilho-primeiro; do
  zerar_fila
  if [ "$ORDEM" = recuperacao-primeiro ]; then
    segurar "$RECUPERA"; no_meio "$GATILHO" "fila ($ORDEM)"
  else
    segurar "$GATILHO"; no_meio "$RECUPERA" "fila ($ORDEM)"
  fi
  [ "$RA" = "true" ] && [ "$R" = "f" ] \
    || { echo "FALHOU (fila $ORDEM): esperado true e f, veio '$RA' e '$R'"; exit 1; }
  [ "$(pendentes "$C2")" = "1" ] || { echo "FALHOU (fila $ORDEM): $(pendentes "$C2") pedidos pendentes"; exit 1; }
  N=$($DB -c "select count(*) from public.domain_events where aggregate_id = '$C2' and tenant_id = '$LOJA'")
  [ "$N" = "1" ] || { echo "FALHOU (fila $ORDEM): $N eventos de domínio (sobrou evento solto)"; exit 1; }
done
echo "  ok: fila por cliente, recuperação x gatilho nas duas ordens (um pedido, nenhum evento solto)"

# ── 4. importação da loja x fila por cliente, nas duas ordens ────────────────
IMPORTAR="SELECT public.brizu_enfileirar_contatos_da_loja('$PROF', 1000);"
# a fila por cliente com OUTRO profissional da loja (como se o dono tivesse trocado)
NOVO=$P2
FILA3="SELECT private.brizu_enfileirar_contato_google('$LOJA', '$C3', '$NOVO', true);"
for ORDEM in importacao-primeiro fila-primeiro; do
  zerar_fila
  $DB -c "update public.professional_calendar_tokens set contatos_importados_em = NULL where professional_id = '$PROF'" >/dev/null
  if [ "$ORDEM" = importacao-primeiro ]; then
    # a fila chega no meio: o pendente que a importação criou fica (mesmo
    # pedido), com o profissional de quem gravou por último (a fila)
    segurar "$IMPORTAR"; no_meio "$FILA3" "importação x fila ($ORDEM)"
    [ "$R" = "f" ] || { echo "FALHOU (importação x fila, $ORDEM): a fila por cliente devia ver o pedido e devolver f, veio '$R'"; exit 1; }
    ESPERADO=$NOVO
  else
    # a importação chega no meio: o pendente que a fila criou fica, com o
    # profissional de quem gravou por último (a importação, o atual da loja)
    segurar "$FILA3"; no_meio "$IMPORTAR" "importação x fila ($ORDEM)"
    [ "$RA" = "true" ] || { echo "FALHOU (importação x fila, $ORDEM): a fila por cliente devia inserir, veio '$RA'"; exit 1; }
    ESPERADO=$PROF
  fi
  P=$($DB -c "select payload->>'professional_id' from public.outbox_events
               where channel = 'google_contacts' and aggregate_id = '$C3' and status = 'PENDING'")
  [ "$P" = "$ESPERADO" ] || { echo "FALHOU (importação x fila, $ORDEM): o pendente devia levar $ESPERADO, veio '$P'"; $DB -c "select status, payload::text, created_at from public.outbox_events where aggregate_id = '$C3'"; echo "A=$RA B=$R"; exit 1; }
  for C in $C2 $C3 $C4; do
    [ "$(pendentes "$C")" = "1" ] \
      || { echo "FALHOU (importação x fila, $ORDEM): cliente $C com $(pendentes "$C") pedidos pendentes"; exit 1; }
    # o evento de domínio de quem não ganhou pedido não fica solto
    N=$($DB -c "select count(*) from public.domain_events where aggregate_id = '$C' and tenant_id = '$LOJA'")
    [ "$N" = "1" ] || { echo "FALHOU (importação x fila, $ORDEM): cliente $C com $N eventos de domínio"; exit 1; }
  done
done
echo "  ok: importação da loja x fila por cliente nas duas ordens (um pedido por cliente)"

# ── 5. nova tentativa do consumidor (PROCESSING -> PENDING) enquanto o gatilho
# do cliente insere um pendente NOVO ainda não confirmado: a nova tentativa
# espera e sai como substituída, sem estourar o índice ────────────────────────
zerar_fila
ANTIGO=$($DB <<SQL
SET session_replication_role = replica;
INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
VALUES (gen_random_uuid(), '$LOJA', 'client', '$C4', 'CLIENT_UPSERTED', 'db_trigger', '{}') RETURNING id \gset ev_
INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, payload, status, claim_token, claimed_at)
VALUES ('$LOJA', :'ev_id', 'CLIENT_UPSERTED', '$C4', 'google_contacts', '{}', 'PROCESSING', gen_random_uuid(), now())
RETURNING id;
SQL
)
ANTIGO=$(echo "$ANTIGO" | grep -E '^[0-9a-f-]{36}$' | tail -1)
[ -n "$ANTIGO" ] || { echo "FALHOU: não montei o pedido em processamento"; exit 1; }
segurar "SELECT private.brizu_enfileirar_contato_google('$LOJA', '$C4', '$PROF', false);"
no_meio "WITH u AS (UPDATE public.outbox_events SET status = 'PENDING', attempt_count = attempt_count + 1
          WHERE id = '$ANTIGO' RETURNING status::text || '|' || coalesce(last_error, '') AS r) SELECT r FROM u;" "nova tentativa x gatilho"
[ "$RA" = "true" ] || { echo "FALHOU (nova tentativa x gatilho): o gatilho devia inserir, veio '$RA'"; exit 1; }
[ "$R" = "DEAD_LETTER|substituido_por_pedido_novo" ] \
  || { echo "FALHOU (nova tentativa x gatilho): a tentativa antiga devia sair substituída, veio '$R'"; exit 1; }
[ "$(pendentes "$C4")" = "1" ] || { echo "FALHOU (nova tentativa x gatilho): $(pendentes "$C4") pendentes"; exit 1; }
echo "  ok: nova tentativa x gatilho do cliente (esperou ${ESPEROU} ms; substituída, um pendente)"

# ── 6. troca de profissional dos Contatos enquanto a importação do antigo
# espera a trava da loja: ao ganhar a trava, ela relê o profissional e não
# grava nada com o antigo (o pendente que a fila criou com o novo fica) ───────
zerar_fila
$DB -c "update public.professional_calendar_tokens set contatos_importados_em = NULL where professional_id = '$PROF'" >/dev/null
# C segura a trava da loja
segurar "SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended('brizu-contatos:$LOJA', 0))) AS t;"
# a importação do profissional ANTIGO começa e fica esperando a trava
printf "SELECT 'I:' || public.brizu_enfileirar_contatos_da_loja('%s', 1000)::text;\n" "$PROF" \
  | reg_db -q >"$TMP/i" 2>&1 &
PI=$!
for _ in $(seq 1 60); do
  [ "$($DB -c "select count(*) from pg_stat_activity
      where application_name = '$RUN' and wait_event_type = 'Lock' and query like '%brizu_enfileirar_contatos_da_loja%'")" = "1" ] && break
  sleep 0.5
done
# o dono passa os Contatos para o segundo profissional; a fila grava com ele
$DB >/dev/null <<SQL
UPDATE public.professional_calendar_tokens SET state = 'TOKEN_EXPIRED' WHERE professional_id = '$PROF';
INSERT INTO public.professional_calendar_tokens
  (professional_id, provider, state, scope, email, refresh_token_enc, contatos_importados_em)
VALUES ('$P2', 'google', 'CONNECTED',
        'openid https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar.events',
        'dona2@gmail.com', 'enc-sintetico-2', now());
SELECT private.brizu_enfileirar_contato_google('$LOJA', '$C2', '$P2', true);
SQL
wait "$PA" || { echo "FALHOU (troca de profissional): a conexão da trava deu erro"; exit 1; }
wait "$PI" || { echo "FALHOU (troca de profissional): a importação deu erro"; exit 1; }
RI=$(sed -n 's/^I://p' "$TMP/i" | tail -1)
[ "$RI" = "0" ] || { echo "FALHOU (troca de profissional): a importação do antigo devia sair sem gravar, veio '$RI'"; exit 1; }
P=$($DB -c "select payload->>'professional_id' from public.outbox_events
             where channel = 'google_contacts' and aggregate_id = '$C2' and status = 'PENDING'")
[ "$P" = "$P2" ] || { echo "FALHOU (troca de profissional): o pendente devia ficar com o novo, veio '$P'"; exit 1; }
for C in $C3 $C4; do
  [ "$(pendentes "$C")" = "0" ] || { echo "FALHOU (troca de profissional): a importação do antigo enfileirou $C"; exit 1; }
done
echo "  ok: troca de profissional durante a importação (a do antigo não grava; fica o novo)"

OK=1