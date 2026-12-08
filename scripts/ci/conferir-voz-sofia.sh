#!/usr/bin/env bash
# Gate do TEC-14: a voz Piper da Sofia que o Dockerfile do speech-gateway baixa
# ainda tem os bytes registrados. Lê a revisão e os dois SHA-256 do PRÓPRIO
# Dockerfile (uma fonte só), baixa o par dessa revisão e roda o mesmo
# `sha256sum -c` do build. Prova também que um hash errado falha (a verificação
# não pode virar enfeite). Não constrói a imagem (Whisper e dependências pesadas
# ficam para o build da imagem).
#
#   bash scripts/ci/conferir-voz-sofia.sh
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKERFILE="$RAIZ/services/speech-gateway/Dockerfile"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

arg() { sed -nE "s/^ENV $1=([0-9a-f]+)\r?$/\1/p" "$DOCKERFILE"; }
REV="$(arg PIPER_VOICES_REV)"
SHA_ONNX="$(arg PIPER_ONNX_SHA256)"
SHA_JSON="$(arg PIPER_JSON_SHA256)"
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || { echo "revisão do Piper ausente ou inválida no Dockerfile" >&2; exit 1; }
[[ "$SHA_ONNX" =~ ^[0-9a-f]{64}$ ]] || { echo "SHA-256 do .onnx ausente ou inválido" >&2; exit 1; }
[[ "$SHA_JSON" =~ ^[0-9a-f]{64}$ ]] || { echo "SHA-256 do .json ausente ou inválido" >&2; exit 1; }

# destino e URL de CADA download do par vêm das linhas `curl` do Dockerfile
# (fonte única: o gate baixa exatamente o que o build baixa)
url_de() {
  local destino="$1" linha
  linha="$(grep -E "curl [^\\]* -o $destino https://" "$DOCKERFILE" | head -n1)"
  [ -n "$linha" ] || { echo "Dockerfile sem o download de $destino" >&2; return 1; }
  sed -nE "s#.* -o $destino (https://[^ ]+).*#\1#p" <<< "$linha" | sed "s/\${PIPER_VOICES_REV}/$REV/"
}
ONNX=/models/piper/pt_BR-faber-medium.onnx
JSON=/models/piper/pt_BR-faber-medium.onnx.json
URL_ONNX="$(url_de "$ONNX")"
URL_JSON="$(url_de "$JSON")"
# a voz da Sofia é a Faber pt-BR média, nesta revisão: outra voz (mesmo com
# hashes coerentes) é troca de produto, não passa por aqui
VOZ="https://huggingface.co/rhasspy/piper-voices/resolve/$REV/pt/pt_BR/faber/medium/pt_BR-faber-medium"
[ "$URL_ONNX" = "$VOZ.onnx" ] || { echo "o .onnx não é a voz Faber da revisão fixada: $URL_ONNX" >&2; exit 1; }
[ "$URL_JSON" = "$VOZ.onnx.json" ] || { echo "o .json não é a voz Faber da revisão fixada: $URL_JSON" >&2; exit 1; }
# os destinos conferidos pelo sha256sum do Dockerfile são os mesmos baixados acima
grep -qF "\"\${PIPER_ONNX_SHA256}\" $ONNX" "$DOCKERFILE" \
  && grep -qF "\"\${PIPER_JSON_SHA256}\" $JSON" "$DOCKERFILE" \
  || { echo "o sha256sum do Dockerfile não confere os arquivos baixados" >&2; exit 1; }

# a revisão fixada é a da tag v1.0.0 (API de refs do Hugging Face)
curl -fsSL --retry 3 --max-time 30 -o "$TMP/refs.json" \
  https://huggingface.co/api/models/rhasspy/piper-voices/refs
ALVO="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const t=(r.tags||[]).find(x=>x.name==="v1.0.0");process.stdout.write(t?t.targetCommit:"")' "$TMP/refs.json")"
[ "$ALVO" = "$REV" ] || { echo "a tag v1.0.0 aponta para '$ALVO', não para a revisão fixada $REV" >&2; exit 1; }

# cada download tem até 240 s de novas tentativas (mais a tentativa em curso, até 120 s);
# o par e a consulta de refs cabem nos 15 min do passo do CI
curl -fsSL --retry 3 --max-time 120 --retry-max-time 240 -o "$TMP/modelo.onnx" "$URL_ONNX"
curl -fsSL --retry 3 --max-time 120 --retry-max-time 240 -o "$TMP/modelo.onnx.json" "$URL_JSON"

# confere os bytes baixados com os hashes lidos do Dockerfile indicado
conferir() {
  local df="$1" so sj
  so="$(sed -nE "s/^ENV PIPER_ONNX_SHA256=([0-9a-f]+)\r?$/\1/p" "$df")"
  sj="$(sed -nE "s/^ENV PIPER_JSON_SHA256=([0-9a-f]+)\r?$/\1/p" "$df")"
  (cd "$TMP" && printf '%s  %s\n%s  %s\n' "$so" modelo.onnx "$sj" modelo.onnx.json | sha256sum -c -)
}
conferir "$DOCKERFILE"

# prova de mutação: a MESMA conferência, com um dos hashes do Dockerfile trocado
# (último dígito alterado), tem de falhar, para cada arquivo do par
for var in PIPER_ONNX_SHA256 PIPER_JSON_SHA256; do
  sed -E "s/^(ENV $var=[0-9a-f]{63})([0-9a-f])/\1X\2/; s/^(ENV $var=[0-9a-f]{63})X0/\11/; s/^(ENV $var=[0-9a-f]{63})X[1-9a-f]/\10/" \
    "$DOCKERFILE" > "$TMP/Dockerfile.mutado"
  if cmp -s "$DOCKERFILE" "$TMP/Dockerfile.mutado"; then
    echo "a mutação de $var não alterou o Dockerfile" >&2
    exit 1
  fi
  if conferir "$TMP/Dockerfile.mutado" > /dev/null 2>&1; then
    echo "a conferência aceitou um $var errado" >&2
    exit 1
  fi
done
echo "voz da Sofia ok: revisão $REV (tag v1.0.0), par conferido por SHA-256; hash errado recusado"
