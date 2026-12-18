from __future__ import annotations

import asyncio
import io
import logging
import os
import subprocess
import tempfile
import time
import wave
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response
from faster_whisper import WhisperModel
from piper import PiperVoice, SynthesisConfig
from pydantic import BaseModel, Field

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(message)s",
)
logger = logging.getLogger("dz23-speech")

MAX_AUDIO_BYTES = int(os.getenv("MAX_AUDIO_BYTES", str(15 * 1024 * 1024)))
MAX_TTS_CHARS = int(os.getenv("MAX_TTS_CHARS", "2000"))
SPEECH_TOKEN = os.getenv("SOFIA_SPEECH_TOKEN", "")
WHISPER_PATH = os.getenv("WHISPER_MODEL_PATH", "/models/whisper-base")
PIPER_PATH = os.getenv(
    "PIPER_MODEL_PATH", "/models/piper/pt_BR-faber-medium.onnx"
)
CPU_THREADS = max(1, int(os.getenv("WHISPER_CPU_THREADS", "2")))

whisper_model: WhisperModel | None = None
piper_voice: PiperVoice | None = None
inference_lock = asyncio.Lock()


def require_token(value: str | None) -> None:
    if not SPEECH_TOKEN or not value or value != SPEECH_TOKEN:
        raise HTTPException(status_code=401, detail="unauthorized")


def suffix_for_content_type(content_type: str) -> str:
    normalized = content_type.lower().split(";", 1)[0].strip()
    return {
        "audio/ogg": ".ogg",
        "audio/opus": ".opus",
        "audio/mpeg": ".mp3",
        "audio/mp4": ".m4a",
        "audio/x-m4a": ".m4a",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/webm": ".webm",
        "audio/aac": ".aac",
        "audio/flac": ".flac",
    }.get(normalized, ".audio")


def transcribe_file(path: str, language: str) -> str:
    if whisper_model is None:
        raise RuntimeError("whisper_not_ready")
    segments, _ = whisper_model.transcribe(
        path,
        language=language,
        task="transcribe",
        beam_size=1,
        best_of=1,
        temperature=0,
        vad_filter=True,
        without_timestamps=True,
        condition_on_previous_text=False,
    )
    return " ".join(segment.text.strip() for segment in segments if segment.text.strip()).strip()


def synthesize_mp3(text: str, length_scale: float) -> bytes:
    if piper_voice is None:
        raise RuntimeError("piper_not_ready")
    wav_buffer = io.BytesIO()
    with wave.open(wav_buffer, "wb") as wav_file:
        piper_voice.synthesize_wav(
            text,
            wav_file,
            syn_config=SynthesisConfig(
                length_scale=length_scale,
                noise_scale=0.667,
                noise_w_scale=0.8,
                normalize_audio=True,
            ),
        )
    conversion = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-b:a",
            "64k",
            "-f",
            "mp3",
            "pipe:1",
        ],
        input=wav_buffer.getvalue(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
        timeout=45,
    )
    return conversion.stdout


@asynccontextmanager
async def lifespan(_: FastAPI):
    global whisper_model, piper_voice
    started = time.monotonic()
    if not Path(WHISPER_PATH).is_dir() or not Path(PIPER_PATH).is_file():
        raise RuntimeError("speech_models_missing")
    whisper_model = WhisperModel(
        WHISPER_PATH,
        device="cpu",
        compute_type="int8",
        cpu_threads=CPU_THREADS,
        num_workers=1,
        local_files_only=True,
    )
    piper_voice = PiperVoice.load(PIPER_PATH)
    logger.info("speech_models_ready latency_ms=%d", (time.monotonic() - started) * 1000)
    yield


app = FastAPI(
    title="DZ23 Internal Speech Gateway",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)


class SpeechRequest(BaseModel):
    input: str = Field(min_length=1, max_length=MAX_TTS_CHARS)
    speed: float = Field(default=1.0, ge=0.75, le=1.35)


@app.get("/health")
async def health() -> dict[str, str]:
    if whisper_model is None or piper_voice is None:
        raise HTTPException(status_code=503, detail="models_not_ready")
    return {"status": "healthy", "stt": "faster-whisper-base-int8", "tts": "piper-pt_BR"}


@app.post("/v1/audio/transcriptions")
async def transcriptions(
    request: Request,
    language: str = Query(default="pt", pattern="^[a-z]{2}$"),
    x_speech_token: str | None = Header(default=None),
) -> dict[str, str | int]:
    require_token(x_speech_token)
    content_length = int(request.headers.get("content-length", "0") or "0")
    if content_length > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="audio_too_large")
    audio = await request.body()
    if not audio:
        raise HTTPException(status_code=400, detail="empty_audio")
    if len(audio) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="audio_too_large")

    suffix = suffix_for_content_type(request.headers.get("content-type", ""))
    started = time.monotonic()
    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as temp_file:
            temp_file.write(audio)
            temp_path = temp_file.name
        async with inference_lock:
            transcript = await asyncio.to_thread(transcribe_file, temp_path, language)
    except Exception as error:
        logger.exception("stt_failed bytes=%d", len(audio))
        raise HTTPException(status_code=502, detail="transcription_failed") from error
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)

    latency_ms = round((time.monotonic() - started) * 1000)
    logger.info("stt_complete bytes=%d chars=%d latency_ms=%d", len(audio), len(transcript), latency_ms)
    if not transcript:
        raise HTTPException(status_code=422, detail="empty_transcript")
    return {"text": transcript, "language": language, "latency_ms": latency_ms}


@app.post("/v1/audio/speech")
async def speech(
    payload: SpeechRequest,
    x_speech_token: str | None = Header(default=None),
) -> Response:
    require_token(x_speech_token)
    text = payload.input.strip()
    if not text:
        raise HTTPException(status_code=400, detail="empty_text")
    started = time.monotonic()
    try:
        async with inference_lock:
            audio = await asyncio.to_thread(synthesize_mp3, text, 1 / payload.speed)
    except Exception as error:
        logger.exception("tts_failed chars=%d", len(text))
        raise HTTPException(status_code=502, detail="synthesis_failed") from error
    latency_ms = round((time.monotonic() - started) * 1000)
    logger.info("tts_complete chars=%d bytes=%d latency_ms=%d", len(text), len(audio), latency_ms)
    return Response(
        content=audio,
        media_type="audio/mpeg",
        headers={"X-Speech-Latency-Ms": str(latency_ms)},
    )
