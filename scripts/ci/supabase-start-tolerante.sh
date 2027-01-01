#!/usr/bin/env bash
# Sobe o Supabase da CLI (`supabase start`) com novas tentativas SÓ quando a
# falha é de ambiente, reconhecida pelo texto do log: limite do registro de
# imagens (public.ecr.aws: "toomanyrequests", "Rate exceeded", 429), queda de
# rede no pull e a porta ainda presa por uma tentativa anterior ("address
# already in use"). Qualquer outro erro falha na primeira tentativa, sem
# repetir: não é ambiente e não pode ficar escondido.
#
# As migrações não passam por aqui: o banco sobe sem elas e o psql as aplica
# num passo separado (.github/actions/banco-descartavel-pronto), que reprova na
# primeira migração com erro.
#
# Entre uma tentativa e outra: `supabase stop --no-backup` e a remoção, pelo
# NOME EXATO, dos contêineres, da rede e dos volumes deste project_id (nunca um
# padrão solto), e a espera até as portas da API e do banco ficarem livres.
#
# Uso: supabase-start-tolerante.sh <workdir> [argumentos extras do start]
# Saída: 0 se subiu; 75 se o ambiente falhou em todas as tentativas; o código
# do start quando o erro não é de ambiente.
# Variáveis (os testes trocam): SUPABASE_CLI, DOCKER, DORMIR, ESPERAS_S,
# PORTAS_SUPABASE, ESPERA_PORTA_S, GITHUB_STEP_SUMMARY.
set -uo pipefail

WORKDIR="${1:?uso: supabase-start-tolerante.sh <workdir> [argumentos do start]}"
shift

SUPABASE_CLI="${SUPABASE_CLI:-npx --yes supabase@2.122.1}"
DOCKER="${DOCKER:-docker}"
DORMIR="${DORMIR:-sleep}"
# espera antes da 2ª, 3ª e 4ª tentativa
ESPERAS_S="${ESPERAS_S:-30 60 120}"
# portas padrão da CLI (o config.toml não as muda): API e banco
PORTAS_SUPABASE="${PORTAS_SUPABASE:-54321 54322}"
ESPERA_PORTA_S="${ESPERA_PORTA_S:-60}"
RESUMO="${GITHUB_STEP_SUMMARY:-/dev/null}"

CONFIG="$WORKDIR/supabase/config.toml"
PROJ="$(sed -nE 's/^project_id *= *"([^"]+)".*/\1/p' "$CONFIG" 2>/dev/null | head -n1)"
if [[ ! "$PROJ" =~ ^[A-Za-z0-9_-]+$ ]]; then
  echo "::error::project_id inválido ou ausente em $CONFIG: '$PROJ'"
  exit 1
fi

# contêineres que a CLI cria para um projeto: supabase_<serviço>_<project_id>
SERVICOS="db kong auth rest realtime storage imgproxy inbucket pg_meta studio edge_runtime analytics vector pooler"
VOLUMES="db config storage inbucket edge_runtime"

# O que é AMBIENTE, sempre no contexto, nunca o texto solto (um 429 ou um
# "i/o timeout" de um serviço do projeto é erro do projeto e falha na primeira):
# - o código de limite do registro OCI (toomanyrequests) na mesma linha do
#   daemon do Docker ou do pull; o 429 e o "Rate exceeded", genéricos, só na
#   mesma linha de um pull;
# - os erros de rede (TLS, timeout, reset, DNS, EOF, deadline, conexão
#   recusada, rede inalcançável, 5xx) só na mesma linha de um pull: a imagem, a
#   camada (register layer, o CDN do registro), a referência ou o pedido à API
#   do registro (Get "https://.../v2/"). Num erro do daemon em geral (rede,
#   volume, contêiner) eles podem ser do projeto. O host de um registro (o
#   ECR público, o Docker Hub e o GHCR, que o Supabase usa, e os CDN deles)
#   só conta dentro de uma URL https://: o nome da imagem num erro do daemon
#   fora do pull não é pedido ao registro;
# - ou a porta do host presa no bind do contêiner.
CONTEXTO_REGISTRO_RE='Error response from daemon|failed to pull|[Pp]ulling (from|image|fs layer)|public\.ecr\.aws|docker\.io|ghcr\.io'
PASSAGEIRO_RE='toomanyrequests'
CONTEXTO_PULL_RE='failed to pull|[Pp]ulling (from|image|fs layer)|failed to register layer|failed to resolve reference|failed to do request|(Get|Head) "https://[^"]+/v2/|https://[^ "]*(public\.ecr\.aws|docker\.io|ghcr\.io|cloudfront\.net|cloudflare\.docker\.com|githubusercontent\.com)'
PASSAGEIRO_PULL_RE='TLS handshake timeout|i/o timeout|connection reset by peer|net/http: request canceled|no such host|Temporary failure in name resolution|server misbehaving|(^|[^A-Za-z])EOF([^A-Za-z]|$)|context deadline exceeded|connection timed out|network is unreachable|connection refused|Rate exceeded|429 Too Many Requests|received unexpected HTTP status: 5[0-9][0-9]|unexpected status code 5[0-9][0-9]|unexpected status from (GET|HEAD) request to [^ ]+: 5[0-9][0-9]'
# porta do HOST no bind do Docker (o proxy do daemon, ou o "Ports are not
# available" do alocador de portas), IPv4 ou IPv6 com ou sem colchetes; um
# "listen tcp :9999" de um serviço do projeto, sem esses prefixos do Docker, não
# é porta presa do runner
PORTA_PRESA_RE='(failed to bind host port( for)?|Bind for|userland proxy: listen tcp[46]?|Ports are not available: exposing port (TCP|UDP)) \[?[0-9a-fA-F:.]+\]?:[0-9]+.*(address already in use|port is already allocated)'

eh_ambiente() { # $1: o log do start
  # sem -q no segundo grep: com pipefail, o primeiro morreria de SIGPIPE e o
  # casamento viraria falso negativo
  grep -E "$CONTEXTO_REGISTRO_RE" "$1" | grep -E "$PASSAGEIRO_RE" > /dev/null && return 0
  grep -E "$CONTEXTO_PULL_RE" "$1" | grep -E "$PASSAGEIRO_PULL_RE" > /dev/null && return 0
  grep -qE "$PORTA_PRESA_RE" "$1"
}

limpar() {
  # shellcheck disable=SC2086
  $SUPABASE_CLI stop --no-backup --workdir "$WORKDIR" > /dev/null 2>&1 || true
  local nomes=() s v
  for s in $SERVICOS; do nomes+=("supabase_${s}_${PROJ}"); done
  local existentes
  existentes="$($DOCKER ps -a --format '{{.Names}}' 2>/dev/null || true)"
  for s in "${nomes[@]}"; do
    if grep -qxF "$s" <<< "$existentes"; then
      $DOCKER rm -f "$s" > /dev/null 2>&1 || true
    fi
  done
  $DOCKER network rm "supabase_network_${PROJ}" > /dev/null 2>&1 || true
  for v in $VOLUMES; do
    $DOCKER volume rm -f "supabase_${v}_${PROJ}" > /dev/null 2>&1 || true
  done
}

porta_ocupada() {
  (exec 3<> "/dev/tcp/127.0.0.1/$1") 2> /dev/null
}

esperar_portas() {
  local p fim=$((SECONDS + ESPERA_PORTA_S))
  for p in $PORTAS_SUPABASE; do
    while porta_ocupada "$p"; do
      if [ "$SECONDS" -ge "$fim" ]; then
        echo "aviso: a porta $p continua ocupada depois de ${ESPERA_PORTA_S} s; a próxima tentativa segue"
        return 0
      fi
      $DORMIR 2
    done
  done
}

resumo_tentativa() {
  # $1 tentativa, $2 resultado, $3 arquivo do log
  {
    echo "<details><summary>supabase start, tentativa $1: $2</summary>"
    echo
    echo '```'
    tail -n 30 "$3"
    echo '```'
    echo "</details>"
  } >> "$RESUMO"
}

read -r -a esperas <<< "$ESPERAS_S"
total=$((${#esperas[@]} + 1))
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
echo "### Supabase local (project_id $PROJ)" >> "$RESUMO"

for ((tentativa = 1; tentativa <= total; tentativa++)); do
  echo "::group::supabase start, tentativa $tentativa de $total"
  # shellcheck disable=SC2086
  $SUPABASE_CLI start --workdir "$WORKDIR" "$@" > "$LOG" 2>&1
  rc=$?
  cat "$LOG"
  echo "::endgroup::"
  if [ "$rc" -eq 0 ]; then
    resumo_tentativa "$tentativa" "subiu" "$LOG"
    [ "$tentativa" -gt 1 ] && echo "Supabase subiu na tentativa $tentativa de $total (as anteriores falharam por ambiente)"
    exit 0
  fi
  if ! eh_ambiente "$LOG"; then
    resumo_tentativa "$tentativa" "falhou (código $rc), NÃO é ambiente: não repetido" "$LOG"
    echo "::error title=supabase start::falhou com código $rc e o erro não é de ambiente (limite do registro, rede ou porta): não repetido"
    exit "$rc"
  fi
  resumo_tentativa "$tentativa" "falhou por AMBIENTE (código $rc)" "$LOG"
  if [ "$tentativa" -eq "$total" ]; then break; fi
  espera="${esperas[$((tentativa - 1))]}"
  echo "falha de ambiente no supabase start (tentativa $tentativa de $total): limpando o projeto $PROJ e tentando de novo em ${espera} s"
  limpar
  $DORMIR "$espera"
  esperar_portas
done

echo "**Falha de AMBIENTE:** o supabase start falhou nas $total tentativas por limite do registro, rede ou porta; não é falha do código." >> "$RESUMO"
echo "::error title=Falha de AMBIENTE::o supabase start falhou nas $total tentativas por limite do registro de imagens, rede ou porta presa; não é falha do código nem das migrações"
exit 75
