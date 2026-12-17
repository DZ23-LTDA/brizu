#!/usr/bin/env bash
# Gate dos modelos de fala da Sofia (TEC-14): a voz Piper e o ouvido Whisper que
# o Dockerfile do speech-gateway baixa ainda têm os bytes registrados. Lê as
# revisões e os SHA-256 do PRÓPRIO Dockerfile (uma fonte só), confere que o RUN
# dos modelos baixa exatamente esses arquivos e termina no `sha256sum -c` que
# para o build, baixa cada arquivo e roda a mesma conferência. Prova também que
# um hash errado, um download comentado e o build sem a conferência falham (a
# verificação não pode virar enfeite). Não constrói a imagem (as dependências
# Python pesadas ficam para o build da imagem).
#
#   bash scripts/ci/conferir-voz-sofia.sh
#
# Cache (VOZ_SOFIA_CACHE=<pasta>, o job modelos-sofia usa o actions/cache com a
# chave pelo hash do Dockerfile e deste gate): cada arquivo só é aproveitado do
# cache se o SHA-256 dele bater com o do Dockerfile (senão é baixado de novo) e,
# no fim, todos passam pela MESMA conferência dos bytes; o cache nunca é fonte de
# confiança. As três consultas de metadados ao Hugging Face (a tag do Piper, a
# revisão e a lista de arquivos do Whisper) rodam SEMPRE: uma resposta diferente
# (a tag movida, por exemplo) derruba o gate. Só quando os seis arquivos vieram do
# cache e uma rodada completa anterior, com estas mesmas revisões, deixou o
# marcador, o Hugging Face FORA DO AR (rede, 429 ou 5xx) vira aviso e o
# gate passa com os bytes conferidos: o release-gate não depende dele no ar.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKERFILE="$RAIZ/services/speech-gateway/Dockerfile"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

falha() {
  echo "$*" >&2
  return 1
}

# valor de um ENV (linhas de comentário não casam com ^ENV)
arg_de() { sed -nE "s/^ENV $2=([0-9a-f]+)\r?$/\1/p" "$1"; }
PIPER_REV="$(arg_de "$DOCKERFILE" PIPER_VOICES_REV)"
WHISPER_REV="$(arg_de "$DOCKERFILE" WHISPER_BASE_REV)"
[[ "$PIPER_REV" =~ ^[0-9a-f]{40}$ ]] || { echo "revisão do Piper ausente ou inválida no Dockerfile" >&2; exit 1; }
[[ "$WHISPER_REV" =~ ^[0-9a-f]{40}$ ]] || { echo "revisão do Whisper ausente ou inválida no Dockerfile" >&2; exit 1; }
# Âncora do Whisper: o Systran/faster-whisper-base não tem tags, então o commit
# conferido fica escrito também aqui (o do Piper é ancorado na tag v1.0.0). Mover
# o modelo exige mudar o Dockerfile E este gate, com os hashes, no mesmo commit.
WHISPER_REV_ESPERADA=ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66
[ "$WHISPER_REV" = "$WHISPER_REV_ESPERADA" ] \
  || { echo "a revisão do Whisper no Dockerfile ($WHISPER_REV) não é a conferida $WHISPER_REV_ESPERADA" >&2; exit 1; }

# cada arquivo conferido: variável do hash | destino no build | URL esperada.
# A voz da Sofia é a Faber pt-BR média e o ouvido é o Whisper base da Systran,
# nestas revisões: outro modelo (mesmo com hashes coerentes) é troca de produto,
# não passa por aqui.
VOZ="https://huggingface.co/rhasspy/piper-voices/resolve/$PIPER_REV/pt/pt_BR/faber/medium/pt_BR-faber-medium"
OUVIDO="https://huggingface.co/Systran/faster-whisper-base/resolve/$WHISPER_REV"
ARQUIVOS=(
  "WHISPER_MODEL_SHA256|/models/whisper-base/model.bin|$OUVIDO/model.bin"
  "WHISPER_CONFIG_SHA256|/models/whisper-base/config.json|$OUVIDO/config.json"
  "WHISPER_TOKENIZER_SHA256|/models/whisper-base/tokenizer.json|$OUVIDO/tokenizer.json"
  "WHISPER_VOCAB_SHA256|/models/whisper-base/vocabulary.txt|$OUVIDO/vocabulary.txt"
  "PIPER_ONNX_SHA256|/models/piper/pt_BR-faber-medium.onnx|$VOZ.onnx"
  "PIPER_JSON_SHA256|/models/piper/pt_BR-faber-medium.onnx.json|$VOZ.onnx.json"
)
N="${#ARQUIVOS[@]}"

# O RUN dos modelos como o Docker o executa: sem linhas de comentário e com as
# continuações (linhas terminadas em "\") juntadas num comando só.
run_dos_modelos() {
  awk '
    /^[[:space:]]*#/ { next }
    !dentro && /^RUN mkdir -p \/models\// { dentro = 1 }
    dentro {
      sub(/\r$/, "")
      continua = sub(/[[:space:]]*\\$/, "")
      sub(/^[[:space:]]+/, "")
      printf "%s ", $0
      if (!continua) exit
    }
  ' "$1" | sed -E 's/[[:space:]]+$//'
}

# As demais instruções (sem comentários), fora do RUN dos modelos.
fora_do_run() {
  awk '
    /^[[:space:]]*#/ { next }
    !feito && !dentro && /^RUN mkdir -p \/models\// { dentro = 1 }
    dentro {
      if ($0 !~ /\\\r?$/) { dentro = 0; feito = 1 }
      next
    }
    { print }
  ' "$1"
}

# Estrutura do Dockerfile indicado: o build baixa só os arquivos conferidos, de
# onde o gate espera, e o MESMO RUN termina conferindo todos por SHA-256.
estrutura() {
  local df="$1" sem_comentario run final item var destino esperada url
  sem_comentario="$(grep -vE '^[[:space:]]*#' "$df")"
  run="$(run_dos_modelos "$df")"
  [ -n "$run" ] || falha "Dockerfile sem o RUN dos modelos" || return 1
  # encadeado só por &&, terminando no pipe para o sha256sum (um "||" ou ";"
  # deixaria a conferência ser ignorada)
  if grep -qE '\|\||;' <<< "$run"; then falha "o RUN dos modelos tem || ou ;" || return 1; fi
  [[ "$run" =~ \|\ sha256sum\ -c\ -$ ]] || falha "o RUN dos modelos não termina em | sha256sum -c -" || return 1
  [ "$(grep -o 'sha256sum' <<< "$run" | wc -l)" -eq 1 ] || falha "o RUN dos modelos tem mais de um sha256sum" || return 1
  # o último elo do && é o printf com os pares que alimenta o sha256sum
  final="${run##*&& }"
  # forma exata: printf de N linhas "hash  arquivo", com N pares "${VAR}" destino,
  # direto para o sha256sum (sem redirecionamento, subcomando nem outro pipe)
  local formato='%s  %s\n' pares='"\$\{[A-Z0-9_]+\}" /models/[^ ]+' k
  local exato="^printf '"
  for ((k = 0; k < N; k++)); do exato+="$formato"; done
  exato="${exato//\\/\\\\}' ($pares ){$N}\| sha256sum -c -\$"
  [[ "$final" =~ $exato ]] || falha "a conferência do build não é o último passo do RUN, na forma printf | sha256sum -c - com $N pares" || return 1
  [ "$(grep -o '"\${[A-Z0-9_]*}"' <<< "$final" | wc -l)" -eq "$N" ] || falha "o sha256sum do build não confere exatamente $N arquivos" || return 1
  if grep -qE '[<>`]|\$\(' <<< "$run"; then
    falha "o RUN dos modelos tem redirecionamento ou subcomando" || return 1
  fi
  [ "$(grep -o '|' <<< "$run" | wc -l)" -eq 1 ] || falha "o RUN dos modelos tem outro pipe além do sha256sum" || return 1
  # o RUN só cria as pastas, baixa e confere: cada elo do && é um desses passos,
  # e o único printf é a conferência final
  local elo
  while IFS= read -r elo; do
    [[ "$elo" =~ ^RUN\ mkdir\ -p\ /models/whisper-base\ /models/piper$ ]] \
      || [[ "$elo" =~ ^curl\ -fsSL\ --retry\ 3\ -o\ /models/[^\ ]+\ https://[^\ ]+$ ]] \
      || [[ "$elo" == "$final" ]] \
      || falha "passo inesperado no RUN dos modelos: $elo" || return 1
  done < <(sed 's/ && /\n/g' <<< "$run")
  # fora desse RUN, /models só aparece na troca de dono para o usuário do serviço
  # (nenhum COPY, ADD ou RUN posterior escreve modelo sem conferência)
  if fora_do_run "$df" | grep -F '/models' | grep -vqxE '[[:space:]]+&& chown -R speech:speech /app /models'; then
    falha "o Dockerfile mexe em /models fora do RUN conferido" || return 1
  fi
  # nenhum download fora desse RUN, nem por outra ferramenta, nem de outro endereço
  [ "$(grep -o 'curl ' <<< "$run" | wc -l)" -eq "$N" ] || falha "o RUN dos modelos não baixa exatamente $N arquivos" || return 1
  # cada um dos N endereços remotos do arquivo é um download deste RUN (conferido
  # abaixo), então não sobra endereço para baixar nada fora dele
  [ "$(grep -oE '[a-z]+://[^ ]+' <<< "$sem_comentario" | grep -vcE '^http://127\.0\.0\.1[:/]')" -eq "$N" ] \
    || falha "o Dockerfile acessa endereços remotos fora dos downloads conferidos" || return 1
  if grep -qiE 'snapshot_download|hf_hub_download|huggingface-cli|hf download|wget|git (clone|lfs)|urllib|requests\.get|aria2c|ADD https?:' <<< "$sem_comentario"; then
    falha "o Dockerfile voltou a baixar modelo sem revisão conferida" || return 1
  fi
  for item in "${ARQUIVOS[@]}"; do
    IFS='|' read -r var destino esperada <<< "$item"
    [[ "$(arg_de "$df" "$var")" =~ ^[0-9a-f]{64}$ ]] || falha "SHA-256 $var ausente ou inválido" || return 1
    # o download deste destino está no RUN e vem do modelo da revisão fixada
    url="$(grep -oE "curl [^&]* -o $destino https://[^ ]+" <<< "$run" | sed -E 's#.* (https://[^ ]+)$#\1#' \
      | sed -e "s/\${PIPER_VOICES_REV}/$PIPER_REV/" -e "s/\${WHISPER_BASE_REV}/$WHISPER_REV/")"
    [ "$url" = "$esperada" ] || falha "$destino não vem do modelo da revisão fixada: ${url:-sem download}" || return 1
    # e a conferência do build casa este destino com este hash
    grep -qF "\"\${$var}\" $destino " <<< "$final " || falha "o sha256sum do build não confere $destino com $var" || return 1
  done
}
estrutura "$DOCKERFILE"

CACHE="${VOZ_SOFIA_CACHE:-}"
if [ -n "$CACHE" ]; then
  mkdir -p "$CACHE"
  [ -d "$CACHE" ] && [ ! -L "$CACHE" ] || { echo "o cache da voz da Sofia não é uma pasta comum: $CACHE" >&2; exit 1; }
fi
# o marcador vale só para as revisões lidas agora do Dockerfile
MARCADOR="metadados-conferidos-$PIPER_REV-$WHISPER_REV"

# os arquivos que o cache já tem com os bytes certos (o hash do Dockerfile);
# um arquivo errado (ou um link) no cache é apagado, sem recursão e só com um dos
# nomes fixos da lista, e baixado de novo; uma PASTA com o nome de um deles não é
# usada nem apagada (aviso) e o arquivo é baixado do mesmo jeito
do_cache=0
if [ -n "$CACHE" ]; then
  for item in "${ARQUIVOS[@]}"; do
    IFS='|' read -r var _ _ <<< "$item"
    if [ -f "$CACHE/$var" ] && [ ! -L "$CACHE/$var" ] \
      && printf '%s  %s\n' "$(arg_de "$DOCKERFILE" "$var")" "$CACHE/$var" | sha256sum -c - > /dev/null 2>&1; then
      cp "$CACHE/$var" "$TMP/$var"
      do_cache=$((do_cache + 1))
      echo "do cache: $var"
    elif [ -d "$CACHE/$var" ] && [ ! -L "$CACHE/$var" ]; then
      echo "::warning::o cache da voz da Sofia tem uma pasta no lugar de $var; ela fica e o arquivo é baixado"
    elif [ -e "$CACHE/$var" ] || [ -L "$CACHE/$var" ]; then
      rm -f -- "${CACHE:?}/${var:?}"
    fi
  done
fi
# o cache cheio e já conferido: só então o Hugging Face fora do ar não derruba o gate
cache_conferido=0
if [ "$do_cache" -eq "$N" ] && [ -f "$CACHE/$MARCADOR" ] && [ ! -L "$CACHE/$MARCADOR" ]; then
  cache_conferido=1
  echo "os $N arquivos vieram do cache com os hashes do Dockerfile; os metadados destas revisões já foram conferidos uma vez"
fi

# uma consulta à API do Hugging Face: 0 com HTTP 200, 2 se ele não respondeu
# (rede, 429 ou 5xx) e 1 para outra resposta (404, 403...: a revisão ou o
# repositório mudou, nunca é "fora do ar")
consultar() {
  local codigo saida=0
  codigo="$(curl -sSL --retry 3 --max-time 30 -o "$2" -w '%{http_code}' "$1")" || saida=$?
  # falha de REDE do curl (DNS, conexão, tempo, TLS, resposta vazia ou cortada) é
  # "fora do ar"; outra falha do curl (opção, escrita em disco) derruba o gate
  case "$saida" in
    0) ;;
    6 | 7 | 28 | 35 | 52 | 56) return 2 ;;
    *)
      echo "o curl falhou com o código $saida em $1" >&2
      return 1
      ;;
  esac
  case "$codigo" in
    200) return 0 ;;
    429 | 5??) return 2 ;;
    *)
      echo "o Hugging Face respondeu HTTP $codigo para $1" >&2
      return 1
      ;;
  esac
}

# as três consultas de metadados. Sai 0 se tudo confere, 1 se uma resposta difere
# (sempre derruba o gate) e 2 se o Hugging Face não respondeu
conferir_metadados() {
local r
# a revisão do Piper é a da tag v1.0.0 (API de refs do Hugging Face)
r=0; consultar https://huggingface.co/api/models/rhasspy/piper-voices/refs "$TMP/refs.json" || r=$?
[ "$r" -eq 0 ] || return "$r"
ALVO="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const t=(r.tags||[]).find(x=>x.name==="v1.0.0");process.stdout.write(t?t.targetCommit:"")' "$TMP/refs.json")"
[ "$ALVO" = "$PIPER_REV" ] || { echo "a tag v1.0.0 aponta para '$ALVO', não para a revisão fixada $PIPER_REV" >&2; return 1; }

# a revisão do Whisper é um commit existente do Systran/faster-whisper-base (o
# repositório não tem tags), e os arquivos de modelo desse commit são EXATAMENTE
# os quatro baixados: não há preprocessor_config.json nem outro arquivo que o
# faster-whisper leria e o build deixaria de fora (README e .gitattributes não
# são lidos)
r=0; consultar "https://huggingface.co/api/models/Systran/faster-whisper-base/revision/$WHISPER_REV" "$TMP/whisper-rev.json" || r=$?
[ "$r" -eq 0 ] || return "$r"
SHA_REV="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(r.sha||"")' "$TMP/whisper-rev.json")"
[ "$SHA_REV" = "$WHISPER_REV" ] || { echo "o Hugging Face resolveu a revisão do Whisper para '$SHA_REV', não para $WHISPER_REV" >&2; return 1; }
r=0; consultar "https://huggingface.co/api/models/Systran/faster-whisper-base/tree/$WHISPER_REV?recursive=true" "$TMP/whisper-tree.json" || r=$?
[ "$r" -eq 0 ] || return "$r"
NO_COMMIT="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(r.filter(x=>x.type==="file"&&!["README.md",".gitattributes"].includes(x.path)).map(x=>x.path).sort().join(" "))' "$TMP/whisper-tree.json")"
[ "$NO_COMMIT" = "config.json model.bin tokenizer.json vocabulary.txt" ] \
  || { echo "o commit do Whisper tem arquivos de modelo diferentes dos baixados: $NO_COMMIT" >&2; return 1; }
return 0
}
metadados=0
conferir_metadados || metadados=$?
if [ "$metadados" -eq 1 ]; then
  exit 1
elif [ "$metadados" -eq 2 ]; then
  if [ "$cache_conferido" -eq 1 ]; then
    echo "::warning::o Hugging Face não respondeu às consultas de metadados; os $N arquivos vieram do cache e passam pela conferência de SHA-256 abaixo"
  else
    echo "o Hugging Face não respondeu às consultas de metadados (sem cache conferido para seguir)" >&2
    exit 1
  fi
fi

# cada download tem até 240 s de novas tentativas, mais a tentativa em curso (até
# 120 s): no pior caso, 6 x 360 s = 36 min; as três consultas à API (até 4 x 30 s
# cada, mais as esperas) somam cerca de 8 min. Por isso o gate roda num job próprio
# do CI (modelos-sofia), com 55 min no passo e 60 min no job.
# No caminho normal, os seis arquivos (cerca de 210 MB) levam por volta de 1,5 min.
for item in "${ARQUIVOS[@]}"; do
  IFS='|' read -r var _ esperada <<< "$item"
  [ -f "$TMP/$var" ] && continue
  curl -fsSL --retry 3 --max-time 120 --retry-max-time 240 -o "$TMP/$var" "$esperada"
  echo "baixado: $var"
done

# confere os bytes baixados com os hashes lidos do Dockerfile indicado
conferir() {
  local df="$1" item var
  for item in "${ARQUIVOS[@]}"; do
    IFS='|' read -r var _ _ <<< "$item"
    printf '%s  %s\n' "$(arg_de "$df" "$var")" "$var"
  done | (cd "$TMP" && sha256sum -c -)
}
conferir "$DOCKERFILE"

# só depois da conferência: o cache recebe os bytes certos e, se os metadados
# foram conferidos nesta rodada, o marcador destas revisões
# Gravar no cache é só otimização: uma falha aqui (disco cheio, permissão) vira
# aviso e não derruba o gate, que já passou
if [ -n "$CACHE" ]; then
  for item in "${ARQUIVOS[@]}"; do
    IFS='|' read -r var _ _ <<< "$item"
    # só onde não há nada com esse nome (uma pasta que ficou não recebe o arquivo dentro)
    if [ ! -e "$CACHE/$var" ] && [ ! -L "$CACHE/$var" ]; then
      cp "$TMP/$var" "$CACHE/$var" \
        || echo "::warning::não consegui guardar $var no cache da voz da Sofia"
    fi
  done
  # o marcador só nasce de uma conferência de metadados que respondeu e bateu
  if [ "$metadados" -eq 0 ] && [ ! -L "$CACHE/$MARCADOR" ]; then
    : > "$CACHE/$MARCADOR" || echo "::warning::não consegui gravar o marcador do cache da voz da Sofia"
  fi
fi

# Provas de mutação, sobre cópias do Dockerfile:
# 1) a MESMA conferência, com um dos hashes trocado (último dígito alterado),
#    tem de falhar, para cada arquivo conferido;
for item in "${ARQUIVOS[@]}"; do
  IFS='|' read -r var _ _ <<< "$item"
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
# 2) a estrutura tem de recusar o build sem a conferência (pipe removido), um printf
#    extra gravando em /models, um
#    COPY posterior para /models, um passo extra no RUN e
#    cada download que só exista em comentário.
mutar_estrutura() {
  local nome="$1" expr="$2"
  sed -E "$expr" "$DOCKERFILE" > "$TMP/Dockerfile.$nome"
  if cmp -s "$DOCKERFILE" "$TMP/Dockerfile.$nome"; then
    echo "a mutação $nome não alterou o Dockerfile" >&2
    exit 1
  fi
  if estrutura "$TMP/Dockerfile.$nome" > /dev/null 2>&1; then
    echo "a estrutura aceitou o Dockerfile com a mutação $nome" >&2
    exit 1
  fi
}
mutar_estrutura sem-sha256sum 's/^([[:space:]]*)[|] sha256sum -c -$/\1| cat/'
mutar_estrutura copy-depois '$a COPY model.bin /models/whisper-base/model.bin'
mutar_estrutura printf-extra 's#^(RUN mkdir -p /models/whisper-base /models/piper) \\$#\1 \&\& printf x > /models/whisper-base/extra.json \\#'
mutar_estrutura passo-extra 's#^(RUN mkdir -p /models/whisper-base /models/piper) \\$#\1 \&\& cp /tmp/x /models/whisper-base/model.bin \\#'
for item in "${ARQUIVOS[@]}"; do
  IFS='|' read -r var destino _ <<< "$item"
  mutar_estrutura "comentado-$var" "s#^([[:space:]]*&& curl [^&]* -o $destino https://.*)\$#    \# \1#"
done
echo "modelos da Sofia ok: Piper $PIPER_REV (tag v1.0.0) e Whisper $WHISPER_REV, $N arquivos conferidos por SHA-256 no RUN do build; hash errado, download comentado, passo extra, COPY posterior e build sem conferência recusados"
