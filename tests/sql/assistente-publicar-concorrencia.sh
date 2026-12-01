#!/bin/sh
# Teste de CORRIDA do brizu_assistente_publicar (migração 20261124001100) no
# Supabase local, com conexões de verdade. A função confere se a loja está
# pronta e publica na MESMA transação, segurando o lock 'barber-onboarding:<loja>'
# — o mesmo que o gatilho de services, professionals, professional_services e
# business_hours pega a cada escrita. Provas:
#   1) para CADA uma das quatro tabelas: uma escrita em andamento tira a loja do
#      ar (desativa o serviço, o profissional, apaga o vínculo, fecha o horário);
#      a publicação ESPERA (estoura o tempo, SQLSTATE 57014) e, depois que a
#      escrita confirma, recusa (ligado=false com pendência) — nunca publica loja
#      que deixou de estar pronta no meio da conferência;
#   2) duas publicações simultâneas: as duas terminam sem erro nem impasse, a
#      loja fica publicada E com o onboarding concluído (mesma transação);
#   3) publicação em andamento: escritas concorrentes nas quatro tabelas ESPERAM.
# Cada conexão de fundo leva application_name único desta execução: a espera
# sincroniza na sessão certa e a limpeza encerra só as sessões desta execução.
# As transações concorrentes ficam abertas por um PORTEIRO (lock consultivo de
# outra sessão), não por pg_sleep: nada depende do tempo do docker exec.
# Cria uma loja e um usuário próprios e apaga os dois no fim (não toca nas lojas
# de teste existentes).
# Rodar: sh tests/sql/assistente-publicar-concorrencia.sh
set -eu
CT=brizu-supabase-db
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
DB="docker exec -i $CT $PSQL"
RUN="pub-corrida-$$"
DONO=00000000-0000-4000-8000-0000000000d1
PROF=00000000-0000-4000-8000-0000000000d2
SERV=00000000-0000-4000-8000-0000000000d3
SLUG=pub-corrida-teste
CLAIMS="{\"sub\":\"$DONO\",\"role\":\"authenticated\"}"
TMP=$(mktemp -d)
LOJA=""
DA_VEZ=0

# conexão de fundo identificada: $1 = sufixo do application_name
fundo() { docker exec -i -e "PGAPPNAME=$RUN-$1" $CT $PSQL; }

OK=0
limpar() {
  ST=$?
  # 1) derruba as sessões desta execução, MENOS o trinco (que segue segurando a
  # exclusão mútua até a limpeza terminar: senão outra execução entraria e esta
  # apagaria a loja dela). O terminate se repete a cada volta: uma sessão que
  # conectou depois também cai. No Windows o kill não derruba o docker.exe de
  # fundo, por isso o banco vem primeiro e o wait só no fim.
  OUTRAS="application_name like '$RUN-%' and application_name <> '$RUN-trinco'"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  # 2) só apaga a loja e o usuário de teste se esta execução tinha o trinco
  # (senão são da execução que tem); com prazo e até 3 tentativas
  if [ "$DA_VEZ" = "1" ]; then
    for _ in 1 2 3; do
      $DB -c "set statement_timeout='15s'; delete from public.shops where slug='$SLUG' and owner_id='$DONO'" >/dev/null 2>&1 || true
      $DB -c "set statement_timeout='15s'; delete from auth.users where id='$DONO'" >/dev/null 2>&1 || true
      # a limpeza entra no resultado: sobra de loja, usuário ou sessão é falha
      SOBRA=$($DB -c "select 'lojas=' || (select count(*) from public.shops where slug='$SLUG' and owner_id='$DONO') || ' usuarios=' || (select count(*) from auth.users where id='$DONO') || ' sessoes=' || (select count(*) from pg_stat_activity where $OUTRAS)" 2>/dev/null || echo erro)
      [ "$SOBRA" = "lojas=0 usuarios=0 sessoes=0" ] && break
      sleep 5
    done
    if [ "$SOBRA" != "lojas=0 usuarios=0 sessoes=0" ]; then
      echo "FALHOU: a limpeza não terminou (sobras: $SOBRA)"
      OK=0
      ST=1
    fi
  fi
  # 3) por último, solta o trinco e recolhe os processos de fundo
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name like '$RUN-%'" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where application_name like '$RUN-%'" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  for J in $(jobs -p); do kill "$J" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$TMP"
  # o "ok" só sai depois da limpeza conferida
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: assistente publicar concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
# Ctrl-C / prazo do executor: sai pelo EXIT (que limpa)
trap 'exit 130' INT TERM HUP

docker exec $CT true >/dev/null 2>&1 \
  || { echo "FALHOU: o contêiner $CT não responde (Docker fora do ar?)"; exit 1; }

# TRINCO: exclusão mútua real entre execuções (os ids de teste são fixos). Uma
# sessão segura o lock consultivo da prova enquanto ela roda; se outra já o
# tem, a sessão termina na hora e esta execução desiste sem tocar em nada.
printf "SELECT pg_sleep(900) WHERE pg_try_advisory_lock(hashtextextended('assistente-publicar-concorrencia', 0));\n" \
  | fundo trinco >/dev/null 2>&1 &
PT=$!
for _ in $(seq 1 120); do
  N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-trinco' and wait_event='PgSleep'")
  [ "$N" = "1" ] && break
  kill -0 "$PT" 2>/dev/null || { echo "FALHOU: outra execução desta prova está em andamento (trinco ocupado)"; exit 1; }
  sleep 0.5
done
[ "$N" = "1" ] || { echo "FALHOU: não consegui o trinco da prova"; exit 1; }
DA_VEZ=1

# sobra de execução interrompida (ids fixos de teste)
$DB -c "delete from public.shops where slug='$SLUG' and owner_id='$DONO'" >/dev/null
$DB -c "delete from auth.users where id='$DONO'" >/dev/null

$DB > "$TMP/loja" <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('$DONO','00000000-0000-0000-0000-000000000000','authenticated','authenticated','pub-corrida@teste.invalid',now(),now(),now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','$CLAIMS',false) \g /dev/null
SELECT public.brizu_criar_empresa('Corrida Publicar','$SLUG',ARRAY['barbearia']);
SQL
LOJA=$(tail -1 "$TMP/loja")
echo "$LOJA" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' \
  || { echo "FALHOU: a loja de teste não foi criada ('$LOJA')"; exit 1; }
# é mesmo a loja recém-criada desta prova (e não outra devolvida por engano)
ID=$($DB -c "select count(*) from public.shops where id='$LOJA' and slug='$SLUG' and owner_id='$DONO' and business_type='barbearia'")
[ "$ID" = "1" ] || { echo "FALHOU: a loja devolvida não é a de teste ('$LOJA')"; exit 1; }

# loja pronta para publicar: contato, serviço, profissional, vínculo e horário
$DB >/dev/null <<SQL
UPDATE public.shops SET phone='11999990000', address='Rua do Teste, 1', city='São Paulo', state='SP'
 WHERE id='$LOJA';
INSERT INTO public.services (id, shop_id, name, active, public_visible) VALUES ('$SERV','$LOJA','Corte',true,true);
INSERT INTO public.professionals (id, shop_id, name, active) VALUES ('$PROF','$LOJA','Ana',true);
INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES ('$PROF','$SERV','$LOJA');
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT '$LOJA', d, '09:00', '18:00', false FROM generate_series(1,5) d
ON CONFLICT (shop_id, weekday) DO UPDATE
  SET opens_at = excluded.opens_at, closes_at = excluded.closes_at, closed = false;
SQL

# espera a sessão de fundo $1 cumprir a condição $2 em pg_stat_activity. O
# docker exec demora a abrir no Windows, então não serve sleep fixo.
esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.5
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
PARADA="wait_event_type='Lock' and wait_event='advisory'"

# PORTEIRO: uma sessão segura um lock consultivo; as transações de fundo param
# nele (depois de pegar o lock da loja) até a prova soltar. Sem tempo fixo: a
# transação concorrente fica aberta o quanto a prova precisar.
GATE="hashtextextended('$RUN', 0)"
porteiro_fecha() {
  printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro >/dev/null 2>&1 &
  PP=$!
  esperar_sessao porteiro "wait_event='PgSleep'"
}
porteiro_abre() {
  # o porteiro tem de estar vivo até aqui: se o pg_sleep dele venceu antes, a
  # transação de fundo foi solta sem a prova pedir e o resultado não vale
  V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro' and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro expirou antes da hora (prova inconclusiva)"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro'" >/dev/null
  wait $PP 2>/dev/null || true
}
ESPERA_PORTEIRO="SELECT pg_advisory_xact_lock_shared($GATE);"
# publica como a dona; $1 = statement_timeout; grava a saída em $2; $3 = nome
# da sessão (opcional, para esperar por ela)
publicar() {
  printf '%s\n' "\\set VERBOSITY verbose" "SET ROLE authenticated;" \
    "SELECT set_config('request.jwt.claims','$CLAIMS',false) \\g /dev/null" \
    "SET statement_timeout = '$1';" \
    "SELECT (r->>'ligado') || '|' || coalesce(r->'faltando','[]'::jsonb)::text FROM (SELECT public.brizu_assistente_publicar('$LOJA') AS r) x;" \
    | if [ -n "${3:-}" ]; then fundo "$3"; else $DB; fi > "$2" 2>&1
}

publicada() { $DB -c "select bookings_enabled::text || marketplace_visible::text from public.shops where id='$LOJA'"; }

# ── 1) escrita em andamento tira a loja do ar; a publicação espera e recusa ────
# $1 = nome; $2 = escrita que tira a loja do ar; $3 = escrita que volta;
# $4 = pendência que a recusa tem de citar
corrida_escrita() {
  porteiro_fecha
  printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$2" "$ESPERA_PORTEIRO" | fundo "$1" > "$TMP/fundo-$1" 2>&1 &
  PF=$!
  esperar_sessao "$1" "$PARADA"
  # só conta como "esperou" o tempo esgotado (57014); outro erro não prova espera
  if publicar 1500ms "$TMP/pub-$1"; then
    echo "FALHOU 1a ($1): a publicação não esperou a escrita em andamento: $(cat "$TMP/pub-$1")"; exit 1
  fi
  grep -q '57014' "$TMP/pub-$1" \
    || { echo "FALHOU 1a ($1): erro que não é tempo esgotado: $(cat "$TMP/pub-$1")"; exit 1; }
  # nova publicação começa com a escrita ainda aberta, fica parada no lock e só
  # termina depois que a escrita confirma: tem de recusar
  publicar 30s "$TMP/pub2-$1" "pub-$1" &
  PB=$!
  esperar_sessao "pub-$1" "$PARADA"
  porteiro_abre
  wait $PF || { echo "FALHOU 1 ($1): a escrita de fundo deu erro: $(cat "$TMP/fundo-$1")"; exit 1; }
  wait $PB || { echo "FALHOU 1b ($1): a publicação deu erro: $(cat "$TMP/pub2-$1")"; exit 1; }
  R=$(tail -1 "$TMP/pub2-$1")
  case "$R" in
    false\|*\"$4\"*) ;;
    false\|*) echo "FALHOU 1b ($1): recusou sem citar '$4' ('$R')"; exit 1 ;;
    *) echo "FALHOU 1b ($1): publicou loja que saiu do ar ('$R')"; exit 1 ;;
  esac
  P=$(publicada)
  [ "$P" = "falsefalse" ] || { echo "FALHOU 1c ($1): loja ficou publicada ('$P')"; exit 1; }
  $DB -c "$3" >/dev/null
}
corrida_escrita servico \
  "UPDATE public.services SET active=false WHERE id='$SERV';" \
  "update public.services set active=true where id='$SERV'" no_public_active_service
corrida_escrita profissional \
  "UPDATE public.professionals SET active=false WHERE id='$PROF';" \
  "update public.professionals set active=true where id='$PROF'" no_active_professional
corrida_escrita vinculo \
  "DELETE FROM public.professional_services WHERE shop_id='$LOJA';" \
  "insert into public.professional_services (professional_id, service_id, shop_id) values ('$PROF','$SERV','$LOJA')" no_bookable_service_assignment
corrida_escrita horario \
  "UPDATE public.business_hours SET closed=true WHERE shop_id='$LOJA';" \
  "update public.business_hours set closed=false where shop_id='$LOJA' and weekday between 1 and 5" no_valid_schedule

# ── 2) duas publicações simultâneas ────────────────────────────────────────────
# barreira: uma escrita aberta segura o lock da loja; A e B começam e ficam AS
# DUAS paradas atrás dela; só então a prova solta tudo de uma vez
porteiro_fecha
printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "UPDATE public.services SET name=name WHERE id='$SERV';" "$ESPERA_PORTEIRO" \
  | fundo barreira > "$TMP/fundo-barreira" 2>&1 &
PF=$!
esperar_sessao barreira "$PARADA"
publicar 60s "$TMP/a" pubA &
PA=$!
publicar 60s "$TMP/b" pubB &
PB=$!
esperar_sessao pubA "$PARADA"
esperar_sessao pubB "$PARADA"
porteiro_abre
wait $PF || { echo "FALHOU 2: a escrita da barreira deu erro: $(cat "$TMP/fundo-barreira")"; exit 1; }
wait $PA || { echo "FALHOU 2a: publicação A deu erro: $(cat "$TMP/a")"; exit 1; }
wait $PB || { echo "FALHOU 2b: publicação B deu erro: $(cat "$TMP/b")"; exit 1; }
[ "$(tail -1 "$TMP/a")" = "true|[]" ] && [ "$(tail -1 "$TMP/b")" = "true|[]" ] \
  || { echo "FALHOU 2c: publicações simultâneas: A='$(tail -1 "$TMP/a")' B='$(tail -1 "$TMP/b")'"; exit 1; }
P=$(publicada)
[ "$P" = "truetrue" ] || { echo "FALHOU 2d: loja não ficou publicada ('$P')"; exit 1; }
# a mesma transação conclui o onboarding (publicada E concluída, nunca só uma)
C=$($DB -c "select (s.onboarding_completed_at is not null)::text || '|' || (o.completed_at is not null)::text || '|' || coalesce(o.current_step,'') from public.shops s join public.shop_onboarding_state o on o.shop_id = s.id where s.id='$LOJA'")
[ "$C" = "true|true|completion" ] || { echo "FALHOU 2e: publicou sem concluir o onboarding ('$C')"; exit 1; }

# ── 3) publicação em andamento: escritas concorrentes nas quatro tabelas esperam ─
porteiro_fecha
printf "BEGIN;\nSET ROLE authenticated;\nSELECT set_config('request.jwt.claims','%s',true) \\\\g /dev/null\nSELECT public.brizu_assistente_publicar('%s');\n%s\nCOMMIT;\n" "$CLAIMS" "$LOJA" "$ESPERA_PORTEIRO" \
  | fundo publicar > "$TMP/fundo-publicar" 2>&1 &
PF=$!
esperar_sessao publicar "$PARADA"
for ESCRITA in \
  "UPDATE public.services SET name=name WHERE id='$SERV';" \
  "UPDATE public.professionals SET name=name WHERE id='$PROF';" \
  "UPDATE public.professional_services SET shop_id=shop_id WHERE shop_id='$LOJA';" \
  "UPDATE public.business_hours SET closed=closed WHERE shop_id='$LOJA';"; do
  if printf '%s\n' "\\set VERBOSITY verbose" "SET statement_timeout = '1000ms';" "$ESCRITA" | $DB > "$TMP/escrita" 2>&1; then
    echo "FALHOU 3: escrita não esperou a publicação em andamento: $ESCRITA"; exit 1
  fi
  grep -q '57014' "$TMP/escrita" \
    || { echo "FALHOU 3: erro que não é tempo esgotado em '$ESCRITA': $(cat "$TMP/escrita")"; exit 1; }
done
porteiro_abre
wait $PF || { echo "FALHOU 3: a publicação de fundo deu erro: $(cat "$TMP/fundo-publicar")"; exit 1; }

# o "ok" sai no limpar, depois de conferida a limpeza
OK=1
