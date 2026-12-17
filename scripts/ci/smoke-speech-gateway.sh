#!/usr/bin/env bash
# Build REAL da imagem do speech-gateway (a voz e o ouvido da Sofia) no CI, e a
# prova de que ela funciona, não só de que o Dockerfile passa no gate de leitura
# (scripts/ci/conferir-voz-sofia.sh). Fecha a diferença entre o parser do gate e
# o Docker (TEC-14(a)):
#   1. constrói services/speech-gateway com o buildx, com cache de camadas local
#      (BUILDX_CACHE, guardado pelo actions/cache do job); mede o tempo do build e
#      o registra no resumo do job;
#   2. sobe a imagem SEM REDE (--network none): os modelos têm de estar dentro
#      dela, conferidos pelo sha256sum do próprio RUN;
#   3. espera o /health dizer "healthy" (os dois modelos carregados);
#   4. sem token, a síntese responde 401;
#   5. com o token sorteado aqui, a síntese de uma frase devolve MP3 e a
#      transcrição desse áudio devolve texto.
# Remove o contêiner e o builder no fim, com erro ou sem. Só roda no CI.
#
#   BUILDX_CACHE=<pasta> bash scripts/ci/smoke-speech-gateway.sh
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
CACHE="${BUILDX_CACHE:?a pasta do cache de camadas (BUILDX_CACHE) é obrigatória}"
IMAGEM="speech-gateway:ci-${GITHUB_SHA:-local}"
BUILDER="speech-ci-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-0}"
CONTEINER="speech-smoke-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-0}"
TOKEN="$(openssl rand -hex 24)"
[ -n "${GITHUB_ACTIONS:-}" ] && echo "::add-mask::$TOKEN"

NOVO=""
VELHO=""
limpar() {
  local st=$?
  # em qualquer falha, o lado do servidor antes de o contêiner sair
  if [ "$st" -ne 0 ]; then
    docker logs "$CONTEINER" 2>&1 | tail -40 >&2 || true
  fi
  docker rm -f "$CONTEINER" > /dev/null 2>&1 || true
  docker buildx rm "$BUILDER" > /dev/null 2>&1 || true
  if [ -n "$NOVO" ]; then rm -rf -- "$NOVO"; fi
  # uma troca interrompida: o cache antigo volta para o lugar se ficou na pasta
  # da rodada, e só essa pasta (mktemp) é apagada
  if [ -n "$VELHO" ] && [ -d "$VELHO" ]; then
    if [ ! -e "$CACHE" ] && [ -e "$VELHO/cache" ]; then mv "$VELHO/cache" "$CACHE" || true; fi
    rm -rf -- "$VELHO"
  fi
}
trap limpar EXIT
# o cancelamento do job (INT/TERM) sai pelo exit, e o trap de EXIT limpa
trap 'exit 130' INT
trap 'exit 143' TERM

resumo() {
  echo "$1"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}

# 1. build com o cache de camadas: lê do cache restaurado (se houver), grava numa
# pasta nova DESTA rodada e só depois troca (o cache local do buildx não apaga
# camadas velhas sozinho); o cache antigo só sai com o novo já no lugar
docker buildx create --name "$BUILDER" --driver docker-container > /dev/null
de_onde=()
tinha_cache=não
if [ -f "$CACHE/index.json" ]; then
  de_onde=(--cache-from "type=local,src=$CACHE")
  tinha_cache=sim
fi
NOVO="$(mktemp -d "${CACHE%/}.novo.XXXXXX")"
inicio=$(date +%s)
docker buildx build --builder "$BUILDER" --load \
  "${de_onde[@]}" \
  --cache-to "type=local,dest=$NOVO,mode=max" \
  --build-arg "SOURCE_COMMIT=${GITHUB_SHA:-local}" \
  --tag "$IMAGEM" "$RAIZ/services/speech-gateway"
duracao=$(($(date +%s) - inicio))
# o cache antigo vai para DENTRO de uma pasta nova desta rodada (mktemp), e só
# essa pasta é apagada depois que o novo entrou no lugar (nada se apaga por um
# caminho montado a partir do ambiente)
if [ -e "$CACHE" ]; then
  VELHO="$(mktemp -d "${CACHE%/}.velho.XXXXXX")"
  mv "$CACHE" "$VELHO/cache"
fi
if mv "$NOVO" "$CACHE"; then
  NOVO=""
  if [ -n "$VELHO" ]; then rm -rf -- "$VELHO"; fi
else
  # a troca falhou: o cache antigo volta para o lugar (o build já passou)
  if [ -n "$VELHO" ] && [ -e "$VELHO/cache" ]; then mv "$VELHO/cache" "$CACHE"; fi
  if [ -n "$VELHO" ]; then rmdir -- "$VELHO" 2> /dev/null || true; fi
  echo "::warning::não consegui trocar o cache de camadas do speech-gateway; fica o anterior"
fi
resumo "speech-gateway: build em ${duracao}s (cache de camadas restaurado: $tinha_cache)"

# 2. sem rede: os modelos vêm da imagem
# o token vai pelo ambiente (só o NOME no argumento do docker run)
SOFIA_SPEECH_TOKEN="$TOKEN" docker run -d --name "$CONTEINER" --network none \
  -e SOFIA_SPEECH_TOKEN "$IMAGEM" > /dev/null

# dentro do contêiner (sem rede, o curl da imagem fala com o próprio servidor)
dentro() { docker exec "$CONTEINER" "$@"; }

# 3. os dois modelos carregados (o HEALTHCHECK da imagem dá 90 s de partida)
pronto=0
for _ in $(seq 1 60); do
  if dentro curl -fsS http://127.0.0.1:8090/health 2> /dev/null | grep -q '"status":"healthy"'; then
    pronto=1
    break
  fi
  sleep 2
done
if [ "$pronto" -ne 1 ]; then
  echo "::error::o speech-gateway não ficou saudável em 120 s" >&2
  exit 1
fi
echo "ok: /health healthy, sem rede"

# 4. sem token: 401
codigo="$(dentro curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H 'content-type: application/json' -d '{"input":"teste"}' \
  http://127.0.0.1:8090/v1/audio/speech)"
[ "$codigo" = "401" ] || { echo "::error::a síntese sem token respondeu $codigo, não 401" >&2; exit 1; }
echo "ok: sem token, 401"

# 5. com token: a síntese devolve MP3 e a transcrição desse áudio devolve texto
dentro sh -c "curl -fsS -X POST -H 'content-type: application/json' \
  -H \"x-speech-token: \$SOFIA_SPEECH_TOKEN\" \
  -d '{\"input\":\"Olá, seu horário está confirmado para amanhã às dez e meia.\"}' \
  -o /tmp/frase.mp3 http://127.0.0.1:8090/v1/audio/speech"
bytes="$(dentro sh -c 'wc -c < /tmp/frase.mp3')"
[ "${bytes:-0}" -gt 1000 ] || { echo "::error::a síntese devolveu só ${bytes:-0} bytes" >&2; exit 1; }
echo "ok: síntese com token, MP3 de $bytes bytes"
texto="$(dentro sh -c "curl -fsS -X POST -H 'content-type: audio/mpeg' \
  -H \"x-speech-token: \$SOFIA_SPEECH_TOKEN\" --data-binary @/tmp/frase.mp3 \
  'http://127.0.0.1:8090/v1/audio/transcriptions?language=pt'")"
echo "$texto" | grep -q '"text":"[^"]' || { echo "::error::a transcrição não devolveu texto: $texto" >&2; exit 1; }
echo "ok: transcrição do áudio sintetizado devolveu texto"
resumo "speech-gateway: imagem sem rede saudável; 401 sem token; síntese de $bytes bytes e transcrição com texto"
