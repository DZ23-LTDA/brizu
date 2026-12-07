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

# Voz Piper fixada num COMMIT imutável do rhasspy/piper-voices (o da tag v1.0.0),
# não em "main": a main trocou os bytes do Faber e o build limpo parava no
# checksum (TEC-14). Os MD5 abaixo são os do voices.json desse commit.
ARG PIPER_VOICES_REV=375a0fe641dea077c2a47b4e9a056d6da521eed3
RUN mkdir -p /models/whisper-base /models/piper \
    && python -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-base', local_dir='/models/whisper-base')" \
    && curl -fsSL -o /models/piper/pt_BR-faber-medium.onnx https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx \
    && curl -fsSL -o /models/piper/pt_BR-faber-medium.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json \
    && echo "e0724a2f07965f6523d2a1e96b488a4c  /models/piper/pt_BR-faber-medium.onnx" | md5sum -c - \
    && echo "a1258e1e113c47d9a1486a9bef1daab4  /models/piper/pt_BR-faber-medium.onnx.json" | md5sum -c -

COPY app.py ./

RUN useradd --system --uid 10001 --create-home speech \
    && chown -R speech:speech /app /models
USER speech

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8090/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8090", "--workers", "1", "--no-access-log"]
