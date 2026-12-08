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
RUN pip install --no-cache-dir -r requirements.txt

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
RUN mkdir -p /models/whisper-base /models/piper \
    && python -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-base', local_dir='/models/whisper-base')" \
    && curl -fsSL --retry 3 -o /models/piper/pt_BR-faber-medium.onnx https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx \
    && curl -fsSL --retry 3 -o /models/piper/pt_BR-faber-medium.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json \
    && printf '%s  %s\n%s  %s\n' \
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
