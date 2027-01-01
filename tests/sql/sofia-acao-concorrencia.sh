#!/bin/sh
# Concorrência do botão "Confirmar" das ações da Sofia na agenda (agendar,
# cancelar, remarcar; migração 20261124001990) no Supabase LOCAL. Complementa
# tests/sql/sofia-confirmacao-acao.sql, que é serial — aqui a corrida é real,
# entre conexões do Postgres. Mesmo desenho de tests/sql/sofia-confirmacao-concorrencia.sh.
#
# O que prova, em cada rodada:
#   1. emissão: N conexões pedem JUNTAS a mesma prévia
#      (brizu_sofia_emitir_confirmacao_acao, mesmo pedido): todas recebem o
#      MESMO nonce e sobra exatamente uma confirmação pendente;
#   2. consumo: N conexões consomem JUNTAS esse nonce
#      (brizu_sofia_consumir_confirmacao_acao): exatamente UMA devolve ok (com o
#      pedido gravado) e as N-1 recebem 'em_andamento' (sem desfecho gravado
#      ainda, nunca uma segunda execução);
#   3. emissão x consumo: uma prévia perto do vencimento (menos de 1 min: a
#      emissão não a reaproveita) é consumida E pedida de novo ao mesmo tempo:
#      nunca sobram duas confirmações capazes de executar.
# Um gatilho de TESTE (provas_concorrencia.conc_sofia_acao_atraso_<token>, só
# para a loja desta prova) segura ATRASO segundos o INSERT da emissão e o UPDATE
# do consumo: a prova exige ver as N conexões DENTRO da RPC ao mesmo tempo. Em máquina
# carregada (docker exec de 10 s ou mais), rode com ATRASO=90.
#
# Roda em `npm run test:db-local` (lista SH_PERMITIDOS de scripts/test-db-local.mjs,
# que também chama o --limpar antes e depois). Sozinho:
#         sh tests/sql/sofia-acao-concorrencia.sh   (RODADAS=n, N=n)
# Requer: contêiner no ar (BRIZU_DB_CONTAINER, um banco descartável; outro é recusado). Apaga o que criou no fim.
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PFX=conc-sofia-acao
RUN="$PFX-sem-execucao"
TOKEN=""
conectar() { DB="docker exec -i ${PGSEG:-} -e PGAPPNAME=$RUN $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"; }
conectar
DONO=00000000-0000-4000-8000-0000000000e5
THREAD=00000000-0000-4000-8000-0000000000e6
SLUG=conc-sofia-acao-teste
EMAIL=conc-sofia-acao@teste.invalid
RODADAS=${RODADAS:-1}
N=${N:-4}
ATRASO=${ATRASO:-10}
if [ "${1:-}" != "--limpar" ]; then
  for V in "$RODADAS" "$N" "$ATRASO"; do
    case "$V" in
      '' | *[!0-9]* | 0) echo "FALHOU: RODADAS, N e ATRASO têm de ser inteiros >= 1 (veio '$V')" >&2; exit 1 ;;
    esac
  done
  [ "$ATRASO" -ge 10 ] || { echo "FALHOU: ATRASO tem de ser >= 10 s (veio '$ATRASO')" >&2; exit 1; }
  [ "$N" -ge 2 ] || { echo "FALHOU: N tem de ser >= 2 conexões simultâneas (veio '$N')" >&2; exit 1; }
fi
TMP=$(mktemp -d)

# ── limpeza por MARCADOR (R15): dona de id fixo com o e-mail desta prova, a loja
# de slug fixo dela (a conversa e as confirmações saem em cascata com a loja);
# sessões 'conc-sofia-acao-<token>...'. Ver tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^conc-sofia-acao-[0-9a-f]{12}(-|\$)'"
DA_LOJA="(select id from public.shops where slug='$SLUG' and owner_id='$DONO')"
tokens_limpaveis() {
  echo "(select e.token from provas_concorrencia.execucoes e where e.prova = '$PFX'
     and (e.token = '${TOKEN:-sem-token}' or not provas_concorrencia.viva(e.token)))"
}
contar_marcador() {
  echo "select (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO')
  + (select count(*) from auth.users where id='$DONO' and email='$EMAIL')
  + (select count(*) from public.sofia_threads where id='$THREAD' and user_id='$DONO')
  + (select count(*) from private.sofia_confirmacoes_acao where user_id='$DONO')
  + (select count(*) from pg_trigger where tgrelid = 'private.sofia_confirmacoes_acao'::regclass
       and tgname in (select 'prova_conc_sofia_acao_atraso_' || t from $(tokens_limpaveis) x(t)))
  + (select count(*) from pg_proc where pronamespace = 'provas_concorrencia'::regnamespace
       and proname in (select 'conc_sofia_acao_atraso_' || t from $(tokens_limpaveis) x(t)))"
}
apagar_sobras() {
  ALHEIO=$($DB -c "select count(*) from auth.users where id='$DONO' and coalesce(email, '') <> '$EMAIL'")
  [ "$ALHEIO" = "0" ] || { echo "AVISO: o id da dona desta prova é de outro usuário; nada apagado"; return 1; }
  apagar_e_conferir "do \$f\$ declare t text; begin
      for t in $(tokens_limpaveis) loop
        execute format('drop trigger if exists %I on private.sofia_confirmacoes_acao', 'prova_conc_sofia_acao_atraso_' || t);
        execute format('drop function if exists provas_concorrencia.%I()', 'conc_sofia_acao_atraso_' || t);
      end loop; end \$f\$;
    delete from private.sofia_confirmacoes_acao where user_id='$DONO'
      and exists (select 1 from auth.users u where u.id='$DONO' and u.email='$EMAIL');
    delete from public.sofia_threads where id='$THREAD' and user_id='$DONO'
      and exists (select 1 from auth.users u where u.id='$DONO' and u.email='$EMAIL');
    delete from public.shops where slug='$SLUG' and owner_id='$DONO';
    delete from auth.users where id='$DONO' and email='$EMAIL'
      and not exists (select 1 from public.shops s where s.owner_id = auth.users.id);" \
    "$(contar_marcador) + (select count(*) from pg_stat_activity
       where $SESSOES_DA_PROVA and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar brizu-sofia-acao-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: ações da Sofia concorrência"
  exit 0
fi

OK=0
DA_VEZ=0
limpar() {
  ST=$?
  vida_soltar
  set +e
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1
    C=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$C" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do
    [ "$J" = "${PT:-}" ] || kill "$J" 2>/dev/null
  done
  if [ "$DA_VEZ" = "1" ] && { ! trinco_ainda_desta brizu-sofia-acao-concorrencia || ! apagar_sobras; }; then OK=0; ST=1; fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1
    C=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$C" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: ações da Sofia concorrência"; fi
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
printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_sleep(3600) WHERE pg_try_advisory_lock(hashtextextended('brizu-sofia-acao-concorrencia', 0));\n" "$TOKEN" \
  | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-trinco" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
PT=$!
C=0
for _ in $(seq 1 120); do
  C=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$C" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$C" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }

apagar_sobras || { echo "FALHOU: não consegui limpar as sobras de execução anterior"; exit 1; }
registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
DA_VEZ=1

# loja com a dona como membro e uma conversa dela (gatilhos de cadastro
# desligados só nesta conexão)
LOJA=$(reg_db <<SQL | tail -1
SET session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES ('$DONO', '$EMAIL');
INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
VALUES (ARRAY['barbearia'], '$DONO', 'Conc Sofia ações', '$SLUG', 'America/Sao_Paulo', 'active', 'Prova')
RETURNING id \gset
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'id', '$DONO', 'owner');
INSERT INTO public.sofia_threads (id, shop_id, user_id) VALUES ('$THREAD', :'id', '$DONO');
SET session_replication_role = origin;
SELECT :'id';
SQL
)
case "$LOJA" in
  ????????-????-????-????-????????????) ;;
  *) echo "FALHOU: não consegui criar a loja da prova ('$LOJA')"; exit 1 ;;
esac
# gatilho de TESTE: atrasa o UPDATE do consumo SÓ desta loja (sai na limpeza)
$DB >/dev/null <<SQL
CREATE FUNCTION provas_concorrencia.conc_sofia_acao_atraso_$TOKEN() RETURNS trigger
LANGUAGE plpgsql AS \$f\$ BEGIN PERFORM pg_sleep($ATRASO); RETURN NEW; END; \$f\$;
CREATE TRIGGER prova_conc_sofia_acao_atraso_$TOKEN BEFORE INSERT OR UPDATE ON private.sofia_confirmacoes_acao
  FOR EACH ROW WHEN (NEW.shop_id = '$LOJA'::uuid)
  EXECUTE FUNCTION provas_concorrencia.conc_sofia_acao_atraso_$TOKEN();
SQL

# Solta N chamadas JUNTAS. $1 = nome do cenário; $2 = função que imprime o
# SQL da chamada i (argumento: i); $3 = nome da RPC (para ver a sobreposição).
# Resultados em $TMP/<cenário>-<i>.
disparar() {
  CEN=$1
  GERAR=$2
  RPC=$3
  PORTAO="conc-sofia-acao-portao-$TOKEN-$CEN"
  printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\nSELECT pg_advisory_lock(hashtextextended('%s', 0)) \\\\g /dev/null\nSELECT pg_sleep(600);\n" "$TOKEN" "$PORTAO" \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-portao-$CEN" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 &
  PP=$!
  C=0
  for _ in $(seq 1 120); do
    C=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-portao-$CEN' and wait_event='PgSleep'")
    [ "$C" = "1" ] && break
    sleep 0.25
  done
  [ "$C" = "1" ] || { echo "FALHOU: o portão do cenário $CEN não fechou"; exit 1; }
  PIDS=""
  for I in $(seq 1 "$N"); do
    {
      printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"
      printf "SELECT pg_advisory_lock_shared(hashtextextended('%s', 0)) \\\\g /dev/null\n" "$PORTAO"
      "$GERAR" "$I"
    } | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-c-$CEN-$I" $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 \
      >"$TMP/$CEN-$I" 2>&1 &
    PIDS="$PIDS $!"
  done
  C=0
  for _ in $(seq 1 240); do
    C=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-c-$CEN-%'
                 and wait_event_type = 'Lock' and wait_event = 'advisory'")
    [ "$C" = "$N" ] && break
    sleep 0.25
  done
  [ "$C" = "$N" ] || { echo "FALHOU: só $C de $N chamadas do cenário $CEN chegaram ao portão"; exit 1; }
  # cada -c é uma transação: AO_SOLTAR fica gravado, sem o gatilho de atraso, antes de o portão abrir
  $DB -c "set session_replication_role = replica" -c "${AO_SOLTAR:-select 1}" -c "set session_replication_role = origin" \
    -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-portao-$CEN' and $(registrada_desta)" >/dev/null
  # sobreposição: as N dentro da RPC ao mesmo tempo (a 1ª segura a transação
  # aberta no gatilho de atraso; as outras esperam a trava da linha)
  DENTRO=0
  for _ in $(seq 1 60); do
    DENTRO=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-c-$CEN-%'
                      and state = 'active' and query ilike '%$RPC%'")
    [ "$DENTRO" = "$N" ] && break
    sleep 0.25
  done
  [ "$DENTRO" = "$N" ] || { echo "FALHOU: cenário $CEN sem sobreposição: só $DENTRO de $N dentro da RPC ao mesmo tempo"; exit 1; }
  for P in $PIDS; do wait "$P" || { echo "FALHOU: chamada do cenário $CEN terminou com erro:"; cat "$TMP/$CEN"-*; exit 1; }; done
  wait "$PP" 2>/dev/null || true
}

R=0
while [ "$R" -lt "$RODADAS" ]; do
  R=$((R + 1))
  PED="jsonb_build_object('appointment_id', '00000000-0000-4000-8000-0000000000f$R', 'reason', 'prova $R')"
  # 1) a mesma prévia pedida N vezes ao mesmo tempo: um nonce só
  emitir() {
    printf "SELECT nonce FROM public.brizu_sofia_emitir_confirmacao_acao('%s', '%s', '%s', 'owner', 'cancelar', %s);\n" \
      "$LOJA" "$DONO" "$THREAD" "$PED"
  }
  disparar "r$R-emite" emitir brizu_sofia_emitir_confirmacao_acao
  NONCES=$(cat "$TMP/r$R-emite"-* | sort -u)
  case "$NONCES" in
    ????????-????-????-????-????????????) ;;
    *) echo "FALHOU: rodada $R, emissões simultâneas do mesmo pedido deviam devolver UM nonce:"; cat "$TMP/r$R-emite"-*; exit 1 ;;
  esac
  NONCE=$NONCES
  PEND=$($DB -c "select count(*) from private.sofia_confirmacoes_acao where thread_id='$THREAD' and consumido_em is null
                 and pedido_hash = public.brizu_sofia_hash_pedido_acao('cancelar', $PED)")
  [ "$PEND" = "1" ] || { echo "FALHOU: rodada $R, $PEND confirmações pendentes para o mesmo pedido (esperado 1)"; exit 1; }

  # 2) o mesmo nonce consumido N vezes ao mesmo tempo
  consumir() {
    printf "SELECT ok, coalesce(motivo, ''), coalesce(acao, '') FROM public.brizu_sofia_consumir_confirmacao_acao('%s', '%s', '%s', '%s');\n" \
      "$NONCE" "$LOJA" "$DONO" "$THREAD"
  }
  disparar "r$R" consumir brizu_sofia_consumir_confirmacao_acao
  GANHOS=$(cat "$TMP/r$R"-* | grep -c '^t||cancelar$' || true)
  # os outros veem a execução do vencedor em andamento (sem desfecho ainda)
  PERDAS=$(cat "$TMP/r$R"-* | grep -c '^f|em_andamento|cancelar$' || true)
  [ "$GANHOS" = "1" ] && [ "$PERDAS" = "$((N - 1))" ] \
    || { echo "FALHOU: rodada $R: $GANHOS consumo(s) ok, $PERDAS em_andamento (esperado 1 e $((N - 1))):"; cat "$TMP/r$R"-*; exit 1; }
  ESTADO=$($DB -c "select desfecho || '|' || (consumido_em is not null) from private.sofia_confirmacoes_acao where nonce='$NONCE'")
  [ "$ESTADO" = "confirmado|true" ] \
    || { echo "FALHOU: rodada $R: confirmação ficou '$ESTADO' (esperado confirmado|true)"; exit 1; }

  # 3) emissão x consumo do mesmo pedido, ao mesmo tempo
  PED3="jsonb_build_object('appointment_id', '00000000-0000-4000-8000-0000000000e$R', 'reason', 'cruzado $R')"
  N3=$($DB -c "select nonce from public.brizu_sofia_emitir_confirmacao_acao('$LOJA', '$DONO', '$THREAD', 'owner', 'remarcar', $PED3)")
  case "$N3" in
    ????????-????-????-????-????????????) ;;
    *) echo "FALHOU: rodada $R, não consegui emitir a prévia cruzada ('$N3')"; exit 1 ;;
  esac
  # os 40 s contam a partir da abertura do portão: marcados antes, a prévia já chegava vencida quando o
  # ATRASO (que também segura este UPDATE) ou a chegada das chamadas ao portão passava disso, e o consumo
  # saía na hora, sem sobreposição
  AO_SOLTAR="update private.sofia_confirmacoes_acao set vence_em = now() + interval '40 seconds' where nonce = '$N3'"
  cruzado() {
    if [ "$1" = "1" ]; then
      printf "SELECT 'consumo|' || ok || '|' || coalesce(motivo, '') FROM public.brizu_sofia_consumir_confirmacao_acao('%s', '%s', '%s', '%s');\n" \
        "$N3" "$LOJA" "$DONO" "$THREAD"
    else
      printf "SELECT 'emissao|' || nonce FROM public.brizu_sofia_emitir_confirmacao_acao('%s', '%s', '%s', 'owner', 'remarcar', %s);\n" \
        "$LOJA" "$DONO" "$THREAD" "$PED3"
    fi
  }
  N_ANTES=$N
  N=2
  disparar "r$R-cruzado" cruzado brizu_sofia_
  AO_SOLTAR=""
  N=$N_ANTES
  CONS=$(cat "$TMP/r$R-cruzado-1")
  EMIS=$(cat "$TMP/r$R-cruzado-2")
  VALIDAS=$($DB -c "select count(*) from private.sofia_confirmacoes_acao where thread_id='$THREAD'
                    and pedido_hash = public.brizu_sofia_hash_pedido_acao('remarcar', $PED3)
                    and (consumido_em is null and vence_em > now() or desfecho = 'confirmado')")
  # o consumo vence e a emissão cria um nonce novo (o pedido já usado pode
  # ser pedido de novo), ou a emissão vence (cancela o velho) e o consumo dá
  # ja_usada. Em qualquer ordem: o consumido e o novo NUNCA valem juntos se o
  # consumo perdeu; se o consumo venceu, o novo é um pedido novo, depois.
  case "$CONS|$EMIS" in
    "consumo|true||emissao|"????????-????-????-????-????????????)
      [ "$VALIDAS" = "2" ] || { echo "FALHOU: rodada $R, cruzado (consumo venceu): $VALIDAS capazes (esperado o consumido + o novo)"; exit 1; } ;;
    "consumo|false|ja_usada|emissao|"????????-????-????-????-????????????)
      [ "$VALIDAS" = "1" ] || { echo "FALHOU: rodada $R, cruzado (emissão venceu): $VALIDAS capazes (esperado 1)"; exit 1; } ;;
    *) echo "FALHOU: rodada $R, emissão x consumo cruzados: consumo='$CONS' emissão='$EMIS'"; exit 1 ;;
  esac
  # o nonce da emissão nunca é o consumido
  [ "${EMIS#emissao|}" != "$N3" ] || [ "$CONS" = "consumo|false|ja_usada" ] \
    || { echo "FALHOU: rodada $R, a emissão devolveu o nonce que o consumo acabou de usar"; exit 1; }
done

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
