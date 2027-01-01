FROM python:3.11-slim-bookworm

ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT} \
      org.opencontainers.image.version=${SOURCE_COMMIT}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r requirements.txt

# Voz Piper fixada num COMMIT imutável do rhasspy/piper-voices (o da tag v1.0.0,
# conferido na API de refs do Hugging Face), não em "main": a main trocou os
# bytes do Faber e o build limpo parava no checksum (TEC-14). O modelo e a
# configuração vêm do MESMO commit e são conferidos em par por SHA-256:
#   .onnx = oid LFS do arquivo nesse commit;
#   .json = calculado sobre os bytes cujo blob git é b0206c81d70e6e4468b94d36491b4c17fac531b7
#   (os MD5 do voices.json desse commit, e0724a2f… e a1258e1e…, também batem).
# Trocar a voz exige trocar a revisão E os dois hashes juntos, aqui: são ENV, que
# --build-arg não sobrescreve (o gate scripts/ci/conferir-voz-sofia.sh lê estes valores).
ENV PIPER_VOICES_REV=375a0fe641dea077c2a47b4e9a056d6da521eed3
ENV PIPER_ONNX_SHA256=858555e3a064209c57088fe6bd70c4c3dc54d03eaa00c45d5ecaf43a33f95aa7
ENV PIPER_JSON_SHA256=7e694de195ae3fc36dd732c445eb04fb49b649854893cb5506b978f0d50a1d6f
# Ouvido da Sofia (Whisper base, CTranslate2): mesmo padrão. O repositório
# Systran/faster-whisper-base não tem tags, então a revisão é o commit da main
# conferido na API de revisões do Hugging Face; os quatro arquivos que o
# faster-whisper carrega vêm desse commit e são conferidos por SHA-256:
#   model.bin = oid LFS do arquivo nesse commit;
#   config.json, tokenizer.json, vocabulary.txt = calculados sobre os bytes cujos
#   blobs git (867cf1a0…, 7818adb6…, c9074644…) o Hugging Face publica nesse commit.
# Esse commit não tem preprocessor_config.json (o snapshot antigo também não o
# trazia): o faster-whisper usa os padrões do extrator, como antes. O gate
# confere que os arquivos de modelo do commit são exatamente estes quatro.
ENV WHISPER_BASE_REV=ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66
ENV WHISPER_MODEL_SHA256=d01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9
ENV WHISPER_CONFIG_SHA256=56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a
ENV WHISPER_TOKENIZER_SHA256=fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab
ENV WHISPER_VOCAB_SHA256=34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913
RUN mkdir -p /models/whisper-base /models/piper \
    && curl -fsSL --retry 3 -o /models/whisper-base/model.bin https://huggingface.co/Systran/faster-whisper-base/resolve/${WHISPER_BASE_REV}/model.bin \
    && curl -fsSL --retry 3 -o /models/whisper-base/config.json https://huggingface.co/Systran/faster-whisper-base/resolve/${WHISPER_BASE_REV}/config.json \
    && curl -fsSL --retry 3 -o /models/whisper-base/tokenizer.json https://huggingface.co/Systran/faster-whisper-base/resolve/${WHISPER_BASE_REV}/tokenizer.json \
    && curl -fsSL --retry 3 -o /models/whisper-base/vocabulary.txt https://huggingface.co/Systran/faster-whisper-base/resolve/${WHISPER_BASE_REV}/vocabulary.txt \
    && curl -fsSL --retry 3 -o /models/piper/pt_BR-faber-medium.onnx https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx \
    && curl -fsSL --retry 3 -o /models/piper/pt_BR-faber-medium.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json \
    && printf '%s  %s\n%s  %s\n%s  %s\n%s  %s\n%s  %s\n%s  %s\n' \
         "${WHISPER_MODEL_SHA256}" /models/whisper-base/model.bin \
         "${WHISPER_CONFIG_SHA256}" /models/whisper-base/config.json \
         "${WHISPER_TOKENIZER_SHA256}" /models/whisper-base/tokenizer.json \
         "${WHISPER_VOCAB_SHA256}" /models/whisper-base/vocabulary.txt \
         "${PIPER_ONNX_SHA256}" /models/piper/pt_BR-faber-medium.onnx \
         "${PIPER_JSON_SHA256}" /models/piper/pt_BR-faber-medium.onnx.json \
       | sha256sum -c -

COPY app.py ./

RUN useradd --system --uid 10001 --create-home speech \
    && chown -R speech:speech /app /models
USER speech

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8090/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8090", "--workers", "1", "--no-access-log"]
