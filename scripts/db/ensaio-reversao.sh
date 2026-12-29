#!/bin/sh
# Ensaio da REVERSÃO das migrações novas (D9): prova que cada migração nova volta
# atrás pelo rollback dela em docs/deploy/rollback/ e que, reaplicada, chega ao
# mesmo esquema. Compara o esquema do banco INTEIRO (pg_dump --schema-only, com
# donos, grants, políticas, funções, índices e gatilhos, de todo esquema) e as rotinas
# agendadas (cron.job: nome, agenda, comando, banco, usuário, ativa; sem o jobid,
# que muda a cada agendamento e as migrações tratam a rotina pelo nome). O dado que
# uma migração apagou ou mudou não volta e não é conferido aqui (D9: só esquema).
#
# Uso:
#   sh scripts/db/ensaio-reversao.sh --conferir <versão>...
#       só os arquivos, sem banco: cada versão tem a migração e o rollback (ou está
#       em docs/deploy/rollback/sem-rollback-por-desenho.txt); versão com mais de
#       um rollback tem a ordem em docs/deploy/rollback/ordem-dos-rollbacks.txt.
#   sh scripts/db/ensaio-reversao.sh <contêiner> <versão>...
#       o contêiner do banco DESCARTÁVEL (a guarda de scripts/db/alvo-do-banco.sh
#       recusa o resto: o banco compartilhado do PC e qualquer outro), com as migrações aplicadas até ANTES da
#       primeira versão pedida (ENSAIO_ATE no ensaio-descartavel.sh, ou o input
#       "ate" da ação banco-descartavel-pronto no CI). Passos:
#       Em ordem, por trechos de versões com rollback (uma versão sem rollback por
#       desenho é aplicada sem prova e separa um trecho do outro). Em cada trecho:
#         1. um dump antes (S0) e um depois de cada migração (S1, S2, ...);
#         2. os rollbacks em ordem reversa: depois de cada um, o dump tem de ser o
#            de antes daquela migração;
#         3. a reaplicação: depois de cada migração, o dump tem de ser o mesmo.
# Coluna que o rollback deixa de propósito: o próprio arquivo dele declara, uma por linha,
#   -- FICA: public.tabela.coluna tipo como o pg_dump escreve
# e só essa linha, nessa tabela, sai da comparação, até a migração ser reaplicada.
# Qualquer outra diferença reprova, e a coluna declarada que não ficou também.
# Declarar é decisão do orquestrador, registrada no commit.
# As versões vêm em ordem crescente (14 dígitos, como no nome do arquivo).
# Códigos: 0 tudo certo; 1 achado (falta rollback, rollback ou migração que não
# roda, esquema diferente); 2 uso ou ambiente.
# ENSAIO_REVERSAO_RAIZ troca a raiz do repositório (só para os testes do modo
# --conferir, com arquivos de exemplo).
set -u
export MSYS_NO_PATHCONV=1

RAIZ=${ENSAIO_REVERSAO_RAIZ:-$(cd "$(dirname "$0")/../.." && pwd)} || exit 2
MIGRACOES="$RAIZ/supabase/migrations"
ROLLBACKS="$RAIZ/docs/deploy/rollback"
SEM_ROLLBACK="$ROLLBACKS/sem-rollback-por-desenho.txt"
ORDEM="$ROLLBACKS/ordem-dos-rollbacks.txt"

uso() {
  echo "uso: sh scripts/db/ensaio-reversao.sh --conferir <versão>... | <contêiner> <versão>..." >&2
  exit 2
}
[ "$#" -ge 1 ] || uso
MODO=$1
shift
[ "$MODO" = "--normalizar" ] || [ "$#" -ge 1 ] || uso
# --tirar-o-que-fica <rollback>: só a tolerância, de stdin para stdout (para os testes)

# as colunas que um rollback declara que ficam, uma por linha: "tabela coluna tipo"
o_que_fica() {
  tr -d '\r' < "$1" | sed -n 's/^-- FICA: \([^ .]*\.[^ .]*\)\.\([^ .]* .*\)$/\1 \2/p'
}
# tira do dump (stdin) as colunas da lista $1, só dentro do CREATE TABLE de cada uma e só
# se a linha é idêntica. Sai com 1 se alguma da lista não estava lá
tirar_o_que_fica() {
  awk -v lista="$1" '
    BEGIN {
      while ((getline l < lista) > 0) { i = index(l, " "); n++; tabela[n] = substr(l, 1, i - 1); coluna[n] = "    " substr(l, i + 1) }
    }
    /^CREATE TABLE / { atual = $3 }
    /^\)/ { atual = "" }
    {
      for (j = 1; j <= n; j++)
        if (!(j in vista) && atual == tabela[j] && ($0 == coluna[j] || $0 == coluna[j] ",")) {
          vista[j] = 1
          # era a última da tabela: a vírgula da linha de cima só existia por causa dela
          if ($0 == coluna[j]) sub(/,$/, "", anterior)
          next
        }
      if (tem) print anterior
      anterior = $0
      tem = 1
    }
    END { if (tem) print anterior; for (j = 1; j <= n; j++) if (!(j in vista)) falta = 1; exit falta }'
}
if [ "$MODO" = "--tirar-o-que-fica" ]; then
  LISTA=$(mktemp) || exit 2
  trap 'rm -f "$LISTA"' EXIT
  o_que_fica "$1" > "$LISTA"
  tirar_o_que_fica "$LISTA"
  exit $?
fi

# as versões: 14 dígitos, em ordem estritamente crescente
ANTERIOR=0
for v in "$@"; do
  case "$v" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
    *) echo "FALHA: versão inválida: $v (14 dígitos)" >&2; exit 2 ;;
  esac
  [ "$v" -gt "$ANTERIOR" ] || { echo "FALHA: as versões têm de vir em ordem crescente ($v)" >&2; exit 2; }
  ANTERIOR=$v
done

# a migração da versão: exatamente um arquivo <versão>_*.sql
migracao_de() {
  _n=0
  _arq=""
  for _f in "$MIGRACOES/$1"_*.sql; do
    [ -f "$_f" ] || continue
    _n=$((_n + 1))
    _arq=$_f
  done
  [ "$_n" -eq 1 ] || return 1
  printf '%s\n' "$_arq"
}

# A lista de "sem rollback por desenho", lida UMA vez (antes era relida, com um tr, a cada
# versão conferida). Sem o \r de um checkout com CRLF (core.autocrlf), que quebraria a
# comparação.
SEM_ROLLBACK_EXISTE=0
SEM_ROLLBACK_LINHAS=""
if [ -f "$SEM_ROLLBACK" ]; then
  SEM_ROLLBACK_EXISTE=1
  SEM_ROLLBACK_LINHAS=$(tr -d '\r' < "$SEM_ROLLBACK")
fi

# o motivo, se a versão estiver na lista de "sem rollback por desenho". Linhas:
#   <versão> <motivo>
#   anteriores-a <versão> <motivo>     (toda versão MENOR que essa)
# Comentário com #. Sem motivo, a linha não vale. Imprime o motivo e o deixa também em
# MOTIVO, para quem chama sem subshell (a conferência de muitas versões: cada $(...) é
# um processo a mais por versão, e era o que deixava o teste do repositório lento).
sem_rollback() {
  MOTIVO=""
  [ "$SEM_ROLLBACK_EXISTE" -eq 1 ] || return 1
  while read -r _a _b _c; do
    case "$_a" in
      '' | '#'*) continue ;;
      anteriores-a)
        [ -n "$_c" ] || continue
        [ "$1" -lt "$_b" ] && { MOTIVO=$_c; printf '%s\n' "$MOTIVO"; return 0; }
        ;;
      *)
        [ "$_a" = "$1" ] && [ -n "$_b" ] && { MOTIVO="$_b $_c"; printf '%s\n' "$MOTIVO"; return 0; }
        ;;
    esac
  done <<LISTA
$SEM_ROLLBACK_LINHAS
LISTA
  return 1
}

# os rollbacks da versão, um por linha, na ordem de execução. Um arquivo: ele.
# Mais de um: a ordem de ordem-dos-rollbacks.txt, que tem de listar todos e só eles.
# Imprime os caminhos e deixa os nomes, separados por espaço, em NOMES_DOS_ROLLBACKS
# (para a conferência, sem subshell). O caso de um arquivo, o comum, não abre processo.
rollbacks_de() {
  NOMES_DOS_ROLLBACKS=""
  _caminhos=""
  _n=0
  for _f in "$ROLLBACKS/$1"-*.sql; do
    [ -f "$_f" ] || continue
    _caminhos="$_caminhos$_f
"
    _n=$((_n + 1))
  done
  [ "$_n" -gt 0 ] || return 1
  if [ "$_n" -eq 1 ]; then
    NOMES_DOS_ROLLBACKS=${_f##*/}
    printf '%s' "$_caminhos"
    return 0
  fi
  [ -f "$ORDEM" ] || return 3
  _listados=$(tr -d '\r' < "$ORDEM" | grep -E "^$1-[^ ]*\.sql$")
  [ "$(printf '%s\n' "$_listados" | grep -c .)" -eq "$_n" ] || return 3
  for _l in $_listados; do
    [ -f "$ROLLBACKS/$_l" ] || return 3
  done
  for _l in $_listados; do
    NOMES_DOS_ROLLBACKS="${NOMES_DOS_ROLLBACKS:+$NOMES_DOS_ROLLBACKS }$_l"
    printf '%s\n' "$ROLLBACKS/$_l"
  done
}

# modo --conferir (e primeira etapa do modo com contêiner): só os arquivos
conferir() {
  _achados=0
  # uma declaração fora do formato seria ignorada em silêncio
  _tortas=$(grep -E '^-- *FICA([^A-Za-z]|$)' "$ROLLBACKS"/*.sql /dev/null 2> /dev/null | tr -d '\r' \
    | grep -vE ':-- FICA: [a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+ [a-z][^;]*[^ ,;]$')
  if [ -n "$_tortas" ]; then
    echo "ACHADO: declaração de coluna que fica fora do formato (-- FICA: esquema.tabela.coluna tipo):"
    echo "$_tortas"
    _achados=1
  fi
  for v in "$@"; do
    if ! migracao_de "$v" > /dev/null; then
      echo "ACHADO: $v não tem exatamente uma migração em supabase/migrations"
      _achados=$((_achados + 1))
      continue
    fi
    if sem_rollback "$v" > /dev/null; then
      echo "sem rollback por desenho: $v ($MOTIVO)"
      continue
    fi
    rollbacks_de "$v" > /dev/null
    case $? in
      0) echo "rollback de $v: $NOMES_DOS_ROLLBACKS" ;;
      3)
        echo "ACHADO: $v tem mais de um rollback e a ordem não está (inteira) em docs/deploy/rollback/ordem-dos-rollbacks.txt"
        _achados=$((_achados + 1))
        ;;
      *)
        echo "ACHADO: $v não tem rollback em docs/deploy/rollback/ ($v-*.sql) nem está em sem-rollback-por-desenho.txt"
        _achados=$((_achados + 1))
        ;;
    esac
  done
  [ "$_achados" -eq 0 ]
}

# o dump normalizado para o diff: sem cabeçalho, comentários, SET, \restrict e linhas
# vazias; e cada bloco SEGUIDO de linhas GRANT ordenado, porque o pg_dump as escreve na
# ordem em que os privilégios foram concedidos e GRANTs comutam (o resultado é a
# união). REVOKE nunca é reordenado: fica no lugar e fecha o bloco.
normalizar() {
  sed -e '/^--/d' -e '/^SET /d' -e '/^SELECT pg_catalog\.set_config/d' \
    -e '/^\\restrict /d' -e '/^\\unrestrict /d' -e '/^[[:space:]]*$/d' \
    | awk '{ g = ($0 ~ /^GRANT /); if (!g || !antes) n++; antes = g; printf "%d\t%s\n", n, $0 }' \
    | LC_ALL=C sort -t "$(printf '\t')" -k1,1n -k2 | cut -f2-
}
# --normalizar: só a normalização, de stdin para stdout (para os testes)
if [ "$MODO" = "--normalizar" ]; then
  normalizar
  exit 0
fi

if [ "$MODO" = "--conferir" ]; then
  conferir "$@" || { echo "FALHA: $(printf '%s' "$*" | wc -w | tr -d ' ') versão(ões) conferida(s), com achado"; exit 1; }
  echo "ok: rollbacks conferidos"
  exit 0
fi

CONTEINER=$MODO
case "$CONTEINER" in
  -*) uso ;;
esac
docker inspect "$CONTEINER" > /dev/null 2>&1 || { echo "FALHA: contêiner $CONTEINER não encontrado" >&2; exit 2; }
# os rollbacks gravam no banco: só num DESCARTÁVEL (o do ensaio-descartavel.sh no PC, ou
# o do CI numa máquina do GitHub, com a marca desta execução no banco); a guarda comum
# recusa o resto (saída 2) antes de gravar: o único docker exec dela é o SELECT de
# leitura da marca, no CI. Nunca aponte este roteiro para produção.
. "$(dirname "$0")/alvo-do-banco.sh"
exigir_descartavel "$CONTEINER"
conferir "$@" || { echo "FALHA: faltam arquivos; o ensaio no banco não roda"; exit 1; }

TMP=""
limpar() { [ -n "$TMP" ] && rm -rf "$TMP"; }
trap limpar EXIT
trap 'exit 130' INT TERM
TMP=$(mktemp -d)
[ -n "$TMP" ] || exit 2

# aplica um arquivo como o dono postgres, pelo stdin (como o ensaio-descartavel.sh;
# sem docker cp, que no Git Bash recebe caminho POSIX), sem transação implícita
# (rollback com CONCURRENTLY não roda em BEGIN; quem precisa já traz BEGIN/COMMIT)
aplicar() {
  docker exec -i "$CONTEINER" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q \
    < "$1" > "$TMP/saida.txt" 2>&1
}
mostrar_erro() { grep -m3 -E "ERROR|FATAL" "$TMP/saida.txt" | cut -c1-300; }

# o esquema do banco inteiro, normalizado: sem cabeçalho, comentários, SET, \restrict e
# linhas vazias (o pg_dump do próprio contêiner, mesma versão do servidor; superusuário
# para ler tudo), mais as rotinas agendadas do pg_cron, que são linhas e não esquema.
# O docker exec pode devolver a saída cortada com código 0 (Docker caindo, PC sem fôlego): o
# diff acusaria uma diferença de esquema que não existe, ou dois cortes iguais passariam.
# Por isso cada leitura tem de trazer o fim dela: a última linha de comentário do pg_dump e,
# nas rotinas, uma linha de fim com a contagem. Cortada, sai com código 2 (ambiente).
cortado() { # $1 o que veio cortado, $2 arquivo
  echo "FALHA: leitura cortada: $1 ($(wc -l < "$2" | tr -d ' ') linhas, sem a marca do fim); esta etapa não foi comparada. É falha do ambiente, não da migração: confira o Docker e a carga da máquina e rode de novo num banco descartável novo"
  exit 2
}
despejar() {
  # ler não muda o banco: o dump cortado é lido de novo, até 4 vezes, antes de reprovar
  _leitura=1
  while :; do
    docker exec "$CONTEINER" pg_dump -U supabase_admin -d postgres --schema-only \
      > "$TMP/bruto.sql" 2> "$TMP/dump-erro.txt" || {
      echo "FALHA: pg_dump não rodou"
      head -3 "$TMP/dump-erro.txt" | cut -c1-300
      exit 2
    }
    [ -s "$TMP/bruto.sql" ] || { echo "FALHA: o dump do esquema saiu vazio"; exit 2; }
    # depois da marca só vêm linhas vazias, "--" e o \unrestrict
    tail -n 10 "$TMP/bruto.sql" | tr -d '\r' | grep -qx -e '-- PostgreSQL database dump complete' && break
    [ "$_leitura" -lt 4 ] || cortado "o dump do esquema" "$TMP/bruto.sql"
    echo "aviso: dump do esquema cortado na leitura $_leitura de 4; lendo de novo"
    _leitura=$((_leitura + 1))
  done
  normalizar < "$TMP/bruto.sql" > "$1"
  [ -s "$1" ] || { echo "FALHA: o dump do esquema saiu vazio"; exit 2; }
  # sem pg_cron no banco, não há rotina a comparar
  _cron=$(docker exec "$CONTEINER" psql -X -U supabase_admin -d postgres -qAt \
    -c "SELECT to_regclass('cron.job') IS NOT NULL") || { echo "FALHA: não consultei o pg_cron"; exit 2; }
  case "$(printf '%s' "$_cron" | tr -d '\r')" in
    t) ;;
    f) return 0 ;;
    *) echo "FALHA: a consulta do pg_cron voltou sem resposta (veio '$_cron')"; exit 2 ;;
  esac
  docker exec -i "$CONTEINER" psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -qAt \
    > "$TMP/cron.txt" 2> "$TMP/cron-erro.txt" <<'SQL' || { echo "FALHA: não li as rotinas do pg_cron"; head -3 "$TMP/cron-erro.txt"; exit 2; }
SELECT 'cron.job: ' || coalesce(jobname, '(sem nome)') || ' | ' || schedule || ' | ' || command
       || ' | ' || database || ' | ' || username || ' | ' || active
  FROM cron.job
 ORDER BY jobname, schedule, command;
SELECT 'cron.job: fim, ' || count(*) || ' rotina(s)' FROM cron.job;
SQL
  # a contagem do banco tem de bater com as rotinas que chegaram (o comando de uma rotina tem várias linhas)
  _n=$(grep '^cron\.job: ' "$TMP/cron.txt" | grep -vc '^cron\.job: fim, ')
  [ "$(tail -n 1 "$TMP/cron.txt" | tr -d '\r')" = "cron.job: fim, $_n rotina(s)" ] \
    || cortado "a lista de rotinas do pg_cron" "$TMP/cron.txt"
  cat "$TMP/cron.txt" >> "$1"
}

# Um TRECHO: versões seguidas com rollback, a partir do estado atual do banco. Um
# esquema por etapa: S0 antes, Sk depois da k-ésima migração. Os rollbacks em ordem
# reversa: depois do rollback da k-ésima, o esquema tem de ser S(k-1) (cada rollback
# conferido sozinho, sem erros que se compensem no fim). A reaplicação: depois da
# k-ésima de novo, tem de ser Sk. O primeiro desvio reprova, com a versão e o diff.
PROVADAS=""
diferente() { # $1 esperado, $2 obtido, $3 mensagem
  diff -u "$1" "$2" > "$TMP/diff.txt" && return 1
  echo "ACHADO: $3 (- esperado, + obtido):"
  sed -n '3,203p' "$TMP/diff.txt"
  return 0
}
# o dump de agora sem as colunas que os rollbacks já rodados declararam que ficam
tolerar_o_que_fica() {
  cat "$TMP"/fica-* 2> /dev/null > "$TMP/ficam.txt"
  [ -s "$TMP/ficam.txt" ] || return 0
  # a que já saiu com a tabela dela não é erro aqui: a presença é conferida no rollback que a declara
  tirar_o_que_fica "$TMP/ficam.txt" < "$TMP/agora.sql" > "$TMP/tolerado.sql"
  mv "$TMP/tolerado.sql" "$TMP/agora.sql"
}
provar_segmento() {
  [ "$#" -gt 0 ] || return 0
  _k=0
  despejar "$TMP/s0.sql"
  for _v in "$@"; do
    aplicar "$(migracao_de "$_v")" || { echo "ACHADO: a migração $_v não aplicou"; mostrar_erro; exit 1; }
    _k=$((_k + 1))
    despejar "$TMP/s$_k.sql"
  done
  # quanto as migrações mudaram o esquema (sem mudança, a reversão não prova nada)
  _mudadas=$(diff "$TMP/s0.sql" "$TMP/s$_k.sql" | grep -c '^[<>]')
  if [ "$_mudadas" -eq 0 ]; then
    # no CI vira anotação visível: migração só de dado passa aqui sem provar a volta do dado
    [ "${GITHUB_ACTIONS:-}" = "true" ] && printf '%s\n' "::warning::as migrações $* não mudaram o esquema; a volta do DADO não é conferida por este job"
    echo "aviso: as migrações $* não mudaram o esquema (só dado?); a reversão do esquema fica trivial"
  else
    echo "as migrações $* mudaram $_mudadas linha(s) do esquema"
  fi
  # da versão mais nova para a mais antiga, cada uma contra o esquema de antes dela
  _i=$_k
  for _v in $(printf '%s\n' "$@" | sort -r); do
    for _r in $(rollbacks_de "$_v"); do
      aplicar "$_r" || { echo "ACHADO: o rollback $(basename "$_r") não rodou"; mostrar_erro; exit 1; }
      o_que_fica "$_r" >> "$TMP/fica-$_v"
    done
    _i=$((_i - 1))
    despejar "$TMP/agora.sql"
    if [ -s "$TMP/fica-$_v" ]; then
      tirar_o_que_fica "$TMP/fica-$_v" < "$TMP/agora.sql" > /dev/null || {
        echo "ACHADO: o rollback de $_v declara uma coluna que fica, e ela não está no banco assim:"
        cat "$TMP/fica-$_v"
        exit 1
      }
      echo "fica, como o rollback de $_v declara: $(cat "$TMP/fica-$_v")"
    fi
    tolerar_o_que_fica
    diferente "$TMP/s$_i.sql" "$TMP/agora.sql" \
      "depois do rollback de $_v o esquema não é o de antes dela" && exit 1
  done
  # a reaplicação, etapa por etapa
  _i=0
  for _v in "$@"; do
    aplicar "$(migracao_de "$_v")" || { echo "ACHADO: a migração $_v não reaplicou depois do rollback"; mostrar_erro; exit 1; }
    # a coluna volta a ser da migração: daqui em diante nada é tolerado por causa dela
    rm -f "$TMP/fica-$_v"
    _i=$((_i + 1))
    despejar "$TMP/agora.sql"
    tolerar_o_que_fica
    diferente "$TMP/s$_i.sql" "$TMP/agora.sql" \
      "reaplicada depois do rollback, $_v não chega ao mesmo esquema" && exit 1
  done
  PROVADAS="$PROVADAS $*"
}

# Em ordem: cada trecho de versões com rollback é provado; a versão sem rollback por
# desenho é aplicada sem prova, e o estado depois dela é a base do trecho seguinte.
SEGMENTO=""
for v in "$@"; do
  if sem_rollback "$v" > /dev/null; then
    # shellcheck disable=SC2086
    provar_segmento $SEGMENTO
    SEGMENTO=""
    aplicar "$(migracao_de "$v")" || { echo "ACHADO: a migração $v não aplicou"; mostrar_erro; exit 1; }
    echo "aplicada sem prova (sem rollback por desenho): $v"
  else
    SEGMENTO="$SEGMENTO $v"
  fi
done
# shellcheck disable=SC2086
provar_segmento $SEGMENTO

[ -n "$PROVADAS" ] || { echo "ok: nenhuma versão com rollback a conferir"; exit 0; }
echo "ok: reversão conferida em:$PROVADAS"
