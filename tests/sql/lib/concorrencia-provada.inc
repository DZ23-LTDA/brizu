# Concorrência PROVADA entre duas conexões (incluído com ".", não executado).
#
# Antes, a primeira conexão segurava a trava com pg_sleep(8). A segunda era
# aberta depois, por docker exec, e a prova valia se ela demorasse >= 2 s. Com o
# PC carregado, cada docker exec leva de 3 a 7 s, e então a segunda podia
# começar DEPOIS do commit da primeira. Ela lia o estado novo e a prova passava
# sem concorrência nenhuma: o tempo do docker exec contava como espera.
#
# Agora tudo roda num só docker exec, dentro do contêiner, e a primeira só
# confirma quando o roteiro manda (não há prazo fixo nem pg_sleep):
#   1. a primeira (A) abre a transação, roda o comando que segura a trava e
#      imprime "A:..."; o roteiro espera essa linha (até 60 s);
#   2. a segunda (B) começa. Um observador (outra conexão, no próprio contêiner)
#      confere em pg_stat_activity/pg_blocking_pids que B está ESPERANDO uma
#      trava que A segura (wait_event_type Lock, A em pg_blocking_pids(B));
#   3. só então A confirma, e antes do COMMIT afirma em SQL a ordem: B começou
#      (query_start do comando que espera) ANTES do instante do commit de A.
# Se B termina sem esperar, ou não chega a esperar em 60 s, a prova FALHA com
# a mensagem de que não houve concorrência. O observador só conta B como presa
# quando ela espera uma trava pesada (wait_event_type Lock, filtrado no próprio
# SQL) que A segura. Sem NO_MEIO_TRAVA, qualquer trava de A serve: A só rodou o
# comando que a prova manda segurar. Com NO_MEIO_TRAVA, B tem de esperar
# exatamente aquela trava (pg_locks), senão a prova falha por trava errada.
# A saída do psql de A vai para arquivo e o laço só manda o COMMIT depois de ler
# "A:" nele: o psql grava o resultado de cada comando antes de ler o próximo,
# então um caso verde já prova que a linha saiu com A ainda aberta.
# No modo "na-hora", B tem de terminar com A AINDA segurando (recusa sem
# esperar a trava); se B esperar a trava de A, a prova falha.
#
# Precisa de: CT, RUN, TOKEN (do execucao_registrar), PGSEG (segredo das
# conexões registradas) e TMP. A, B e a conexão do meio se registram sob o
# token (a limpeza as encerra) e levam o nome $RUN-a, $RUN-b e $RUN-c.
#
#   segurar PREPARO COMANDO [instrucao]
#     guarda o que a primeira roda. Por padrão, COMANDO é uma expressão e o
#     valor sai em $RA ("A:" || (COMANDO)::text). Com "instrucao", COMANDO é
#     uma instrução qualquer e $RA fica "ok".
#   no_meio PREPARO COMANDO NOME [espera|na-hora]
#     roda a primeira e a segunda e confere a concorrência. Saídas:
#     $TUDO (saída inteira da segunda, stderr junto), $R (a última linha
#     dela que não é CONTEXT), $RA, $ESPEROU (ms que a segunda esperava
#     quando a primeira confirmou) e $RCB (código de saída da segunda).
#   NO_MEIO_EXIGE_SUCESSO=1: um erro da segunda conexão faz a prova falhar.
#     Nesse caso, $R é a última linha de resultado (sem avisos do psql).
#   DURANTE="SQL": roda numa terceira conexão enquanto a segunda espera (antes
#     de a primeira confirmar). Ela tem de terminar sem erro. Zera no fim.
#   NO_MEIO_TRAVA="condição SQL sobre l (pg_locks)": a trava que B tem de estar
#     esperando; trava_advisory CHAVE monta a de pg_advisory_xact_lock(
#     hashtextextended(CHAVE, 0)). Zera no fim.
# O SQL de segurar/no_meio/DURANTE é expandido pelo sh DO HOST (as variáveis do
# roteiro entram assim); um "$" literal no SQL precisa vir escapado.
# Falha de infraestrutura da prova (contêiner sem resposta, ordem não lida) sai
# como "FALHOU (...): infraestrutura da prova", separada das falhas de
# concorrência.

SEG_PREPARO=""
SEG_COMANDO=""
SEG_FORMA="valor"
DURANTE=""
NO_MEIO_TRAVA=""
NO_MEIO_EXIGE_SUCESSO=${NO_MEIO_EXIGE_SUCESSO:-0}

# condição de pg_locks para a trava de pg_advisory_xact_lock(hashtextextended($1, 0))
trava_advisory() {
  printf "l.locktype = 'advisory' and l.objsubid = 1 and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('%s', 0)" \
    "$(printf '%s' "$1" | sed "s/'/''/g")"
}

segurar() {
  SEG_PREPARO=$1
  SEG_COMANDO=${2%;}
  SEG_FORMA=${3:-valor}
}

# imprime o SQL $2 como documento literal do sh do contêiner, gravado em $1
_conc_arquivo() {
  _fim="FIM_SQL_CONCORRENCIA_PROVADA"
  case "$2" in *"$_fim"*) echo "FALHOU: o SQL da prova contém o marcador $_fim" >&2; return 1 ;; esac
  printf "cat >\"\$D/%s\" <<'%s'\n%s\n%s\n" "$1" "$_fim" "$2" "$_fim"
}

# seção $1 da saída do contêiner (entre "@@$1" e o próximo "@@")
_conc_secao() {
  printf '%s\n' "$CONC_SAIDA" | sed -n "/^@@$1\$/,/^@@/p" | sed '1d;$d'
}

_conc_campo() {
  _conc_secao V | sed -n "s/^$1=//p" | tail -1
}

no_meio() {
  _rotulo=$3
  _modo=${4:-espera}
  _reg="SELECT provas_concorrencia.registrar_sessao('$TOKEN') \\g /dev/null"
  if [ "$SEG_FORMA" = "instrucao" ]; then
    _sql_a=$(printf '%s\n%s\nBEGIN;\n%s;\nSELECT '"'"'A:ok'"'"';' "$_reg" "$SEG_PREPARO" "$SEG_COMANDO")
  else
    _sql_a=$(printf '%s\n%s\nBEGIN;\nSELECT '"'"'A:'"'"' || (%s)::text;' "$_reg" "$SEG_PREPARO" "$SEG_COMANDO")
  fi
  # B roda o preparo como $RUN-b-preparo e só vira $RUN-b logo antes do comando
  # testado: uma espera no preparo não conta como a concorrência do comando. O
  # prazo de 30 s vale desde o começo, preparo incluído.
  _sql_b=$(printf "SET statement_timeout = '30s';\n%s\n%s\nSET application_name = '%s-b';\n%s" "$_reg" "$1" "$RUN" "$2")
  _sql_c=""
  [ -z "$DURANTE" ] || _sql_c=$(printf '%s\n%s' "$_reg" "$DURANTE")
  _trava=${NO_MEIO_TRAVA:-true}
  {
    printf "set -u\ntrap '' PIPE\nRUN='%s'\nD=\$(mktemp -d)\nexport PGCONNECT_TIMEOUT=10\n" "$RUN"
    cat <<'CONC_CABECA'
PA=""
PB=""
# encerra no servidor as conexões desta execução (matar o subshell não derruba
# o psql filho nem a consulta que ele deixou no banco)
# prazo por instrução somado ao PGOPTIONS do contêiner (que traz o segredo do
# registro): observador e limpeza 5 s, conexão do meio 30 s. Nenhuma chamada
# em primeiro plano fica sem limite.
PRAZO_CURTO="${PGOPTIONS:-} -c statement_timeout=5000"
PRAZO_MEIO="${PGOPTIONS:-} -c statement_timeout=30000"
# A: 90 s por instrução, acima dos 60 s do laço que espera "A:"; se a
# terminação falhar, a própria instrução presa cai e o wait de A termina
PRAZO_A="${PGOPTIONS:-} -c statement_timeout=90000"
encerrar_conexoes() {
  PGOPTIONS="$PRAZO_CURTO" psql -U postgres -d postgres -At -q 3>&- -c "select count(pg_terminate_backend(pid)) from pg_stat_activity
     where application_name in ('$RUN-a', '$RUN-b-preparo', '$RUN-b', '$RUN-c') and pid <> pg_backend_pid()" >/dev/null 2>&1
}
fim() {
  if [ -n "$PA$PB" ]; then
    encerrar_conexoes
    [ -z "$PA" ] || { kill "$PA" 2>/dev/null; wait "$PA" 2>/dev/null; }
    [ -z "$PB" ] || { kill "$PB" 2>/dev/null; wait "$PB" 2>/dev/null; }
  fi
  rm -rf "$D"
}
trap fim EXIT
CONC_CABECA
    _conc_arquivo a.sql "$_sql_a" || return 1
    _conc_arquivo b.sql "$_sql_b" || return 1
    [ -z "$_sql_c" ] || _conc_arquivo c.sql "$_sql_c" || return 1
    _conc_arquivo trava.txt "$_trava" || return 1
    cat <<'CONC_CORPO'
PSQL="psql -U postgres -d postgres -At -q -v ON_ERROR_STOP=1"
TRAVA=$(cat "$D/trava.txt")
# rc de cada conexão num arquivo: kill -0 não distingue um filho que já saiu
# (zumbi) de um vivo
mkfifo "$D/a.in"
( PGOPTIONS="$PRAZO_A" PGAPPNAME="$RUN-a" $PSQL <"$D/a.in" >"$D/a.out" 2>&1; echo $? >"$D/a.rc.t"; mv "$D/a.rc.t" "$D/a.rc" ) &
PA=$!
exec 3>"$D/a.in"
cat "$D/a.sql" >&3
S=""
V=""
# prazo de relógio (não de voltas: cada volta do observador abre uma conexão)
ATE=$(( $(date +%s) + 60 ))
while ! grep -q '^A:' "$D/a.out" 2>/dev/null; do
  [ ! -e "$D/a.rc" ] || { S=primeira_caiu; break; }
  [ "$(date +%s)" -lt "$ATE" ] || { S=primeira_sem_trava; break; }
  sleep 0.05
done
if [ "$S" = primeira_sem_trava ]; then
  # o que A estava fazendo no banco: presa atrás de alguém, ou rodando
  V=$(PGOPTIONS="$PRAZO_CURTO" PGAPPNAME=prova-observador $PSQL 3>&- -c "select coalesce(wait_event_type, '-') || '|' || coalesce(wait_event, '-') || '|presa atrás de ' || coalesce(nullif(array_to_string(pg_blocking_pids(pid), ','), ''), 'ninguém')
        from pg_stat_activity where application_name = '$RUN-a'" 2>/dev/null) || V="observador sem resposta"
fi
if [ -z "$S" ]; then
  ( PGAPPNAME="$RUN-b-preparo" $PSQL <"$D/b.sql" >"$D/b.out" 2>&1; echo $? >"$D/b.rc.t"; mv "$D/b.rc.t" "$D/b.rc" ) 3>&- &
  PB=$!
  ATE=$(( $(date +%s) + 60 ))
  ERRADA=0
  while :; do
    V=$(PGOPTIONS="$PRAZO_CURTO" PGAPPNAME=prova-observador $PSQL 3>&- -c "select b.pid || '|' || extract(epoch from b.query_start) || '|' || b.wait_event_type || '|' || coalesce(b.wait_event, '-')
          || '|' || exists (select 1 from pg_locks l where l.pid = b.pid and not l.granted and ($TRAVA))
          from pg_stat_activity b join pg_stat_activity a on a.application_name = '$RUN-a' and a.pid = any (pg_blocking_pids(b.pid))
         where b.application_name = '$RUN-b' and b.wait_event_type = 'Lock'" 2>/dev/null) || V=""
    # presa na trava certa decide na hora; trava errada só depois de 20
    # amostras seguidas (1 s ou mais), para não confundir um passo intermediário
    case "$V" in
      *'|true') S=bloqueada; break ;;
      *'|false') ERRADA=$((ERRADA + 1)); [ "$ERRADA" -lt 20 ] || { S=trava_errada; break; } ;;
      *) ERRADA=0 ;;
    esac
    [ ! -e "$D/b.rc" ] || { S=terminou_sem_esperar; break; }
    [ ! -e "$D/a.rc" ] || { S=primeira_caiu; break; }
    [ "$(date +%s)" -lt "$ATE" ] || { S=segunda_nao_esperou; break; }
    sleep 0.05
  done
fi
if [ "$S" = segunda_nao_esperou ]; then
  # em que fase B estava: ainda no preparo, ou já no comando testado
  V=$(PGOPTIONS="$PRAZO_CURTO" PGAPPNAME=prova-observador $PSQL 3>&- -c "select application_name || '|' || coalesce(wait_event_type, '-') || '|' || coalesce(wait_event, '-')
        from pg_stat_activity where application_name in ('$RUN-b-preparo', '$RUN-b')" 2>/dev/null) || V="observador sem resposta"
fi
RCC=-
if [ "$S" = bloqueada ] && [ -e "$D/c.sql" ]; then
  PGOPTIONS="$PRAZO_MEIO" PGAPPNAME="$RUN-c" $PSQL <"$D/c.sql" >"$D/c.out" 2>&1 3>&-
  RCC=$?
fi
if [ "$S" = bloqueada ]; then
  # T2 = início do comando que espera; T1 = agora, antes do COMMIT de A
  T2=$(printf '%s' "$V" | cut -d'|' -f2)
  printf "SELECT 'ORDEM:' || (to_timestamp(%s) < clock_timestamp())::text || '|' || round(extract(epoch from clock_timestamp() - to_timestamp(%s)) * 1000)::bigint;\n" "$T2" "$T2" >&3
fi
# A presa atrás de outra sessão nunca chegaria ao COMMIT, e B parada fora da
# trava de A pode demorar: nesses casos a prova já vai falhar, então as conexões
# caem antes dos wait abaixo
case "$S" in primeira_sem_trava|segunda_nao_esperou) encerrar_conexoes ;; esac
printf 'COMMIT;\n' >&3
exec 3>&-
wait "$PA"
PA=""
if [ -n "$PB" ]; then
  wait "$PB"
  PB=""
fi
echo "@@A"; cat "$D/a.out"
echo "@@B"; cat "$D/b.out" 2>/dev/null
echo "@@C"; cat "$D/c.out" 2>/dev/null
echo "@@V"
echo "S=$S"
echo "V=$V"
echo "RCA=$(cat "$D/a.rc" 2>/dev/null || echo -)"
echo "RCB=$(cat "$D/b.rc" 2>/dev/null || echo -)"
echo "RCC=$RCC"
echo "@@FIM"
CONC_CORPO
  } >"$TMP/concorrencia.sh" || { echo "FALHOU ($_rotulo): não consegui montar o roteiro da concorrência"; exit 1; }
  # prazo global no host: dentro do contêiner cada passo já tem limite (pior
  # caso perto de 4 min); 600 s só cobre um docker exec que não volta
  CONC_SAIDA=$(MSYS_NO_PATHCONV=1 timeout 600 docker exec -i ${PGSEG:-} "$CT" sh -s <"$TMP/concorrencia.sh" 2>&1) || true
  DURANTE=""
  NO_MEIO_TRAVA=""
  _s=$(_conc_campo S)
  _v=$(_conc_campo V)
  RCB=$(_conc_campo RCB)
  _rca=$(_conc_campo RCA)
  _rcc=$(_conc_campo RCC)
  _a=$(_conc_secao A)
  TUDO=$(_conc_secao B)
  RA=$(printf '%s\n' "$_a" | sed -n 's/^A://p' | tail -1)
  if [ "$NO_MEIO_EXIGE_SUCESSO" = "1" ]; then
    R=$(printf '%s\n' "$TUDO" | grep -Ev '^(psql:|CONTEXT:|NOTICE:|WARNING:|INFO:|DETAIL:|HINT:|LOG:|DEBUG:)' | tail -1)
  else
    R=$(printf '%s\n' "$TUDO" | grep -v '^CONTEXT:' | tail -1)
  fi
  _ordem=$(printf '%s\n' "$_a" | sed -n 's/^ORDEM://p' | tail -1)
  ESPEROU=${_ordem#*|}
  _mostrar() {
    printf '%s\n' "$_a" | sed 's/^/  A: /' | head -8
    printf '%s\n' "$TUDO" | sed 's/^/  B: /' | head -8
  }
  case "$_s" in
    "")
      echo "FALHOU ($_rotulo): infraestrutura da prova; o contêiner não devolveu o resultado (não é resultado da concorrência)"
      printf '%s\n' "$CONC_SAIDA" | head -8 | sed 's/^/  /'
      exit 1 ;;
    primeira_caiu)
      echo "FALHOU ($_rotulo): a primeira conexão caiu antes de segurar a trava"
      _mostrar; exit 1 ;;
    primeira_sem_trava)
      echo "FALHOU ($_rotulo): a primeira conexão não segurou a trava em 60 s (no banco: ${_v:-já tinha saído})"
      _mostrar; exit 1 ;;
  esac
  # em segunda_nao_esperou a prova derruba A de propósito: a saída dela não
  # diagnostica nada, e a mensagem certa vem abaixo
  [ "$_rca" = "0" ] || [ "$_s" = "segunda_nao_esperou" ] \
    || { echo "FALHOU ($_rotulo): a primeira conexão deu erro (saída $_rca)"; _mostrar; exit 1; }
  if [ "$_modo" = "na-hora" ]; then
    [ "$_s" != "segunda_nao_esperou" ] \
      || { echo "FALHOU ($_rotulo): a segunda conexão não terminou em 60 s; devia ser recusada na hora"; _mostrar; exit 1; }
    [ "$_s" = "terminou_sem_esperar" ] \
      || { echo "FALHOU ($_rotulo): a segunda conexão ficou esperando a trava da primeira ($_s: $_v); devia ser recusada na hora"; _mostrar; exit 1; }
    ESPEROU=0
  else
    case "$_s" in
      bloqueada) ;;
      trava_errada)
        echo "FALHOU ($_rotulo): a segunda conexão esperou a primeira numa trava que não é a indicada em NO_MEIO_TRAVA ($_v)"
        _mostrar; exit 1 ;;
      terminou_sem_esperar)
        echo "FALHOU ($_rotulo): não houve concorrência; a segunda conexão terminou sem esperar a trava da primeira (veio '$R')"
        _mostrar; exit 1 ;;
      *)
        echo "FALHOU ($_rotulo): não houve concorrência; a segunda conexão não chegou a esperar a trava da primeira em 60 s ($_s; no banco: ${_v:-já tinha saído})"
        _mostrar; exit 1 ;;
    esac
    [ "$(printf '%s' "$_v" | cut -d'|' -f3)" = "Lock" ] \
      || { echo "FALHOU ($_rotulo): a segunda conexão não esperava uma trava ($_v)"; _mostrar; exit 1; }
    [ -n "$_ordem" ] \
      || { echo "FALHOU ($_rotulo): infraestrutura da prova; a primeira conexão não respondeu a conferência da ordem (não é resultado da concorrência)"; _mostrar; exit 1; }
    [ "${_ordem%%|*}" = "true" ] \
      || { echo "FALHOU ($_rotulo): a segunda conexão não começou antes do commit da primeira (ordem '$_ordem')"; _mostrar; exit 1; }
    case "$ESPEROU" in ''|*[!0-9]*) echo "FALHOU ($_rotulo): infraestrutura da prova; espera ilegível ('$_ordem')"; _mostrar; exit 1 ;; esac
  fi
  if [ "$_rcc" != "-" ] && [ "$_rcc" != "0" ]; then
    echo "FALHOU ($_rotulo): a conexão do meio deu erro (saída $_rcc)"
    _conc_secao C | sed 's/^/  C: /' | head -5
    exit 1
  fi
  if [ "$NO_MEIO_EXIGE_SUCESSO" = "1" ] && [ "$RCB" != "0" ]; then
    echo "FALHOU ($_rotulo): a segunda conexão deu erro (impasse ou tempo esgotado)"
    _mostrar; exit 1
  fi
  return 0
}
