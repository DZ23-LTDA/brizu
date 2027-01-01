#!/bin/sh
# Teste de CORRIDA da marca "requer prova nova" (migração 20261124002020) no
# Supabase local, com conexões de verdade. A confirmação/troca de e-mail do
# Auth entra segurando a linha da conta em auth.users e o gatilho grava a
# marca na fila de pendências; a marca é a barreira da ligação e não pode ser
# engolida, mas também não pode derrubar a confirmação por contenção. Provas:
#   1) um detentor na ordem ANTIGA (segura a linha da pendência e espera a
#      conta, com tempo de trava de 3 s, como a rotina) e uma troca de e-mail
#      que cai em impasse na marca: a marca tenta de novo, a troca passa e a
#      marca fica gravada (com o aviso de nova tentativa no log da sessão);
#   2) a ligação de verdade (private.brizu_cadastro_ligar, o passo da rotina)
#      contra a mesma troca: a ligação espera a CONTA sem segurar a linha da
#      pendência (ordem única: conta, consultiva, pendência), a troca passa e
#      a marca fica gravada.
# As transações ficam abertas por um PORTEIRO (lock consultivo de outra
# sessão), sem tempo fixo; um TRINCO impede duas execuções ao mesmo tempo;
# cada conexão de fundo leva application_name único; a limpeza é conferida e
# decide o "ok". Cria dois usuários próprios e apaga tudo no fim.
# Rodar: sh tests/sql/cadastro-marca-concorrencia.sh   (--limpar: só a limpeza)
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
DB="docker exec -i $CT $PSQL"
PFX=cad-marca
# a execução ganha um TOKEN ao se registrar (posse por execução, R15)
RUN="$PFX-sem-execucao"
TOKEN=""
U1=00000000-0000-4000-8000-0000000cad01
U2=00000000-0000-4000-8000-0000000cad02
USUARIOS="'$U1','$U2'"
# e-mails desta prova: o original e o da troca
EMAILS="'cadmarca-1@teste.invalid','cadmarca-1-novo@teste.invalid','cadmarca-2@teste.invalid','cadmarca-2-novo@teste.invalid'"
TMP=$(mktemp -d)
DA_VEZ=0
OK=0

fundo() {
  { printf "SELECT provas_concorrencia.registrar_sessao('%s') \\\\g /dev/null\n" "$TOKEN"; cat; } \
    | docker exec -i ${PGSEG:-} -e "PGAPPNAME=$RUN-$1" $CT $PSQL
}

# ── limpeza por MARCADOR (R15): os dois ids fixos COM os e-mails desta prova,
# as pendências deles e as sessões 'cad-marca-<token>...'. Ver
# tests/sql/lib/limpeza-comum.inc.
. "$(dirname "$0")/lib/limpeza-comum.inc"
SESSOES_DA_PROVA="application_name ~ '^cad-marca-[0-9a-f]{12}(-|\$)'"
CONTAR_MARCADOR="select (select count(*) from auth.users where id in ($USUARIOS))
  + (select count(*) from private.brizu_cadastro_ligacao_pendente where user_id in ($USUARIOS))"
apagar_sobras() {
  # posse exata: cada id fixo tem de ter um dos e-mails desta prova
  ALHEIOS=$($DB -c "select count(*) from auth.users where id in ($USUARIOS)
    and coalesce(email, '') not in ($EMAILS)")
  [ "$ALHEIOS" = "0" ] || { echo "AVISO: há usuário com id desta prova que não é dela; nada apagado"; return 1; }
  apagar_e_conferir "delete from private.brizu_cadastro_ligacao_pendente where user_id in ($USUARIOS);
    delete from public.user_roles where user_id in ($USUARIOS);
    delete from public.profiles where id in ($USUARIOS);
    delete from auth.users where id in ($USUARIOS) and email in ($EMAILS);" \
    "$CONTAR_MARCADOR + (select count(*) from pg_stat_activity where $SESSOES_DA_PROVA
        and not $(registrada_desta) and pid <> pg_backend_pid())"
}
if [ "${1:-}" = "--limpar" ]; then
  rm -rf "$TMP"
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  # o trinco da prova fica com esta limpeza até o fim (execução que comece
  # agora desiste sem tocar em nada)
  trap 'S=$?; trinco_soltar; exit $S' EXIT
  trinco_limpar cadastro-marca-concorrencia "$PFX-limpar-$$" \
    || { echo "AVISO: execução desta prova em andamento (trinco ocupado); nada apagado"; exit 1; }
  # reconfere JÁ com o trinco: o que vale é a checagem feita sob a trava
  V=$(encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA") || V=999
  [ "$V" = "0" ] || { echo "AVISO: execução viva ou sessão desconhecida desta prova ($V); nada apagado"; exit 1; }
  apagar_sobras || exit 1
  registro_esquecer_mortas "$PFX" || { echo "FALHOU: não consegui esquecer as execuções mortas no registro"; exit 1; }
  echo "limpo: marca de cadastro concorrência"
  exit 0
fi

limpar() {
  ST=$?
  # o fim é desta execução: a vida para de vigiar
  vida_soltar
  OUTRAS="$(registrada_desta) and application_name not in ('$RUN-trinco', '$RUN-vida')
    and pid <> pg_backend_pid()"
  for _ in $(seq 1 120); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $OUTRAS" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $OUTRAS" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  # a limpeza entra no resultado (só com o trinco desta execução)
  if [ "$DA_VEZ" = "1" ] && trinco_ainda_desta cadastro-marca-concorrencia; then
    if ! apagar_sobras; then
      OK=0
      ST=1
    fi
  fi
  for _ in $(seq 1 40); do
    $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" >/dev/null 2>&1 || true
    N=$($DB -c "select count(*) from pg_stat_activity where $(registrada_desta) and pid <> pg_backend_pid()" 2>/dev/null || echo 0)
    [ "$N" = "0" ] && break
    sleep 0.5
  done
  execucao_encerrar || { echo "FALHOU: o registro desta execução não saiu"; OK=0; ST=1; }
  for J in $(jobs -p); do kill "$J" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$TMP"
  if [ "$OK" = "1" ] && [ "$ST" = "0" ]; then echo "ok: marca de cadastro concorrência"; fi
  [ "$ST" = "0" ] || exit "$ST"
}
trap limpar EXIT
trap 'exit 130' INT TERM HUP

docker exec $CT true >/dev/null 2>&1 \
  || { echo "FALHOU: o contêiner $CT não responde (Docker fora do ar?)"; exit 1; }

# registra ESTA execução (token, sessão de vida) e encerra as sessões
# registradas sob execuções mortas
execucao_registrar "$PFX" "$PFX" || exit 1
RUN="$PFX-$TOKEN"
encerrar_sessoes_mortas "$PFX" "$SESSOES_DA_PROVA" >/dev/null \
  || { echo "FALHOU: não consegui consultar as sessões da prova; nada foi tocado"; exit 1; }

# TRINCO: exclusão mútua entre execuções (ids de teste fixos); pausas curtas
# (se a execução morre, o psql vê o fim da entrada e solta o trinco)
{ printf "SELECT pg_try_advisory_lock(hashtextextended('cadastro-marca-concorrencia', 0)) AS pegou \\\\gset\n\\\\if :pegou\n\\\\else\n\\\\quit\n\\\\endif\n"; for _ in $(seq 1 1200); do printf 'SELECT pg_sleep(3);\n'; done; } \
  | fundo trinco >/dev/null 2>&1 &
PT=$!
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

# dois usuários de e-mail confirmado (sem senha), cada um com uma pendência
# viva de e-mail (a linha que o detentor e a rotina travam)
marcar_usuario "$U1"
marcar_usuario "$U2"
$DB >/dev/null <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, confirmation_sent_at,
                        raw_app_meta_data, created_at, updated_at)
VALUES ('$U1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'cadmarca-1@teste.invalid', now(), now(), '{"provider":"email"}', now(), now()),
       ('$U2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'cadmarca-2@teste.invalid', now(), now(), '{"provider":"email"}', now(), now());
-- a semente fica FORA da rotina do pg_cron (desistiu_em): a rotina de verdade,
-- a cada 10 minutos, apagaria a pendência no meio da prova (sem ficha a ligar)
INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor, desistiu_em)
VALUES ('$U1', 'email', 1, 'P0001: semente da prova', 'cadmarca-1@teste.invalid', now()),
       ('$U2', 'email', 1, 'P0001: semente da prova', 'cadmarca-2@teste.invalid', now());
SQL

esperar_sessao() {
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-$1' and state='active' and $2")
    [ "$N" = "1" ] && return 0
    sleep 0.25
  done
  echo "FALHOU: a conexão de fundo ($1) não chegou ao ponto de espera"; exit 1
}
NO_PORTEIRO="wait_event_type='Lock' and wait_event='advisory'"
NA_LINHA="wait_event_type='Lock' and wait_event <> 'advisory'"

GATE="hashtextextended('$RUN', 0)"
porteiro_fecha() {
  printf 'SELECT pg_advisory_lock(%s);\nSELECT pg_sleep(300);\n' "$GATE" | fundo porteiro >/dev/null 2>&1 &
  PP=$!
  esperar_sessao porteiro "wait_event='PgSleep'"
}
porteiro_abre() {
  V=$($DB -c "select count(*) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta) and wait_event='PgSleep'")
  [ "$V" = "1" ] || { echo "FALHOU: o porteiro expirou antes da hora (prova inconclusiva)"; exit 1; }
  $DB -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name='$RUN-porteiro' and $(registrada_desta)" >/dev/null
  wait $PP 2>/dev/null || true
}
ESPERA_PORTEIRO="SELECT pg_advisory_xact_lock_shared($GATE);"
um() { $DB -c "$1"; }
# a troca de e-mail do Auth: segura a linha da conta, espera o porteiro e
# troca o e-mail (o gatilho dz23_identity_verified grava a marca)
troca() {
  printf "BEGIN;\nSELECT 1 FROM auth.users WHERE id = '%s' FOR UPDATE;\n%s\nUPDATE auth.users SET email = '%s' WHERE id = '%s';\nCOMMIT;\n" \
    "$1" "$ESPERA_PORTEIRO" "$2" "$1"
}
MARCA="select coalesce((select (desistiu_em is not null)::text || '|' || ultimo_erro
          from private.brizu_cadastro_ligacao_pendente where user_id = '%s' and canal = 'email'), 'sem pendência')"

# ── 1) detentor na ordem antiga × troca: impasse na marca, nova tentativa ────
porteiro_fecha
troca "$U1" "cadmarca-1-novo@teste.invalid" | fundo b1 > "$TMP/b1" 2>&1 &
PB=$!
esperar_sessao b1 "$NO_PORTEIRO"
# o detentor nunca é a vítima do impasse (deadlock_timeout longo): desiste
# pelo tempo de trava (10 s: folga sobre os 3 s da rotina para o porteiro
# abrir e a troca chegar à marca, cujas tentativas somam ~14 s) e só então
# solta a pendência
printf "SET deadlock_timeout = '30s';\nBEGIN;\nSELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = '%s' AND canal = 'email' FOR UPDATE;\nSET LOCAL lock_timeout = '10s';\nSELECT 1 FROM auth.users WHERE id = '%s' FOR SHARE;\nCOMMIT;\n" \
  "$U1" "$U1" | fundo a1 > "$TMP/a1" 2>&1 &
PA=$!
esperar_sessao a1 "$NA_LINHA"
porteiro_abre
wait $PB || { echo "FALHOU 1a: a troca de e-mail (confirmação) caiu: $(cat "$TMP/b1")"; exit 1; }
if wait $PA; then
  echo "FALHOU 1b: o detentor não esperou a conta (prova inconclusiva): $(cat "$TMP/a1")"; exit 1
fi
grep -q 'lock timeout' "$TMP/a1" \
  || { echo "FALHOU 1b: o detentor deveria desistir pelo tempo de trava: $(cat "$TMP/a1")"; exit 1; }
grep -q 'tentando de novo' "$TMP/b1" \
  || { echo "FALHOU 1c: a marca não caiu em impasse (prova inconclusiva): troca '$(cat "$TMP/b1")', detentor '$(cat "$TMP/a1")'"; exit 1; }
R=$(um "select email from auth.users where id = '$U1'")
[ "$R" = "cadmarca-1-novo@teste.invalid" ] || { echo "FALHOU 1d: a troca não ficou gravada ('$R')"; exit 1; }
R=$(um "$(printf "$MARCA" "$U1")")
[ "$R" = "true|requer prova nova: troca de e-mail" ] \
  || { echo "FALHOU 1e: a marca deveria ficar gravada ('$R')"; exit 1; }

# ── 2) a ligação da rotina × a mesma troca: espera a conta sem a pendência ──
porteiro_fecha
troca "$U2" "cadmarca-2-novo@teste.invalid" | fundo b2 > "$TMP/b2" 2>&1 &
PB=$!
esperar_sessao b2 "$NO_PORTEIRO"
printf "SELECT private.brizu_cadastro_ligar('%s', 'email');\n" "$U2" | fundo a2 > "$TMP/a2" 2>&1 &
PA=$!
esperar_sessao a2 "$NA_LINHA"
# com a ligação esperando a conta, a linha da pendência está LIVRE (a ligação
# trava a conta antes da pendência; na ordem antiga, ela já a seguraria)
R=$(printf "BEGIN;\nSELECT 'livre' FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = '%s' AND canal = 'email' FOR UPDATE NOWAIT;\nROLLBACK;\n" "$U2" \
      | $DB 2>&1 | head -1)
[ "$R" = "livre" ] || { echo "FALHOU 2a: a ligação segura a pendência enquanto espera a conta ('$R')"; exit 1; }
porteiro_abre
wait $PB || { echo "FALHOU 2b: a troca de e-mail (confirmação) caiu: $(cat "$TMP/b2")"; exit 1; }
wait $PA || { echo "FALHOU 2c: a ligação da rotina deu erro: $(cat "$TMP/a2")"; exit 1; }
R=$(um "select email from auth.users where id = '$U2'")
[ "$R" = "cadmarca-2-novo@teste.invalid" ] || { echo "FALHOU 2d: a troca não ficou gravada ('$R')"; exit 1; }
R=$(um "$(printf "$MARCA" "$U2")")
case "$R" in
  true\|*) ;;
  *) echo "FALHOU 2e: a marca deveria ficar gravada ('$R')"; exit 1 ;;
esac

OK=1
