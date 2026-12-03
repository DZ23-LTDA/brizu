from __future__ import annotations

import asyncio
import base64
import io
import logging
import os
import time
from typing import Any

import fitz
from docx import Document
from fastapi import FastAPI, Header, HTTPException, Request
from openpyxl import load_workbook

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(message)s",
)
logger = logging.getLogger("dz23-documents")

MAX_DOCUMENT_BYTES = int(os.getenv("MAX_DOCUMENT_BYTES", str(10 * 1024 * 1024)))
MAX_TEXT_CHARS = int(os.getenv("MAX_TEXT_CHARS", "16000"))
DOCUMENT_TOKEN = os.getenv("SOFIA_DOCUMENT_TOKEN", "")
extract_lock = asyncio.Lock()


def require_token(value: str | None) -> None:
    if not DOCUMENT_TOKEN or not value or value != DOCUMENT_TOKEN:
        raise HTTPException(status_code=401, detail="unauthorized")


def clean_text(value: str) -> str:
    return "\n".join(line.rstrip() for line in value.replace("\x00", "").splitlines()).strip()


def extract_pdf(data: bytes) -> tuple[str, list[dict[str, str]], int]:
    document = fitz.open(stream=data, filetype="pdf")
    page_count = document.page_count
    chunks: list[str] = []
    for page_index in range(min(page_count, 20)):
        page_text = clean_text(document.load_page(page_index).get_text("text"))
        if page_text:
            chunks.append(f"[Página {page_index + 1}]\n{page_text}")
        if sum(len(chunk) for chunk in chunks) >= MAX_TEXT_CHARS:
            break

    text = clean_text("\n\n".join(chunks))[:MAX_TEXT_CHARS]
    images: list[dict[str, str]] = []
    if not text:
        matrix = fitz.Matrix(1.35, 1.35)
        for page_index in range(min(page_count, 3)):
            pixmap = document.load_page(page_index).get_pixmap(matrix=matrix, alpha=False)
            images.append(
                {
                    "mimetype": "image/png",
                    "base64": base64.b64encode(pixmap.tobytes("png")).decode("ascii"),
                }
            )
    document.close()
    return text, images, page_count


def extract_docx(data: bytes) -> str:
    document = Document(io.BytesIO(data))
    lines = [paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()]
    for table in document.tables:
        for row in table.rows:
            values = [clean_text(cell.text) for cell in row.cells]
            if any(values):
                lines.append(" | ".join(values))
            if sum(len(line) for line in lines) >= MAX_TEXT_CHARS:
                break
    return clean_text("\n".join(lines))[:MAX_TEXT_CHARS]


def extract_xlsx(data: bytes) -> str:
    workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    lines: list[str] = []
    for sheet in workbook.worksheets[:10]:
        lines.append(f"[Planilha: {sheet.title}]")
        for row_index, row in enumerate(sheet.iter_rows(values_only=True)):
            if row_index >= 200:
                break
            values = [str(value) if value is not None else "" for value in row[:30]]
            if any(values):
                lines.append(" | ".join(values))
            if sum(len(line) for line in lines) >= MAX_TEXT_CHARS:
                break
        if sum(len(line) for line in lines) >= MAX_TEXT_CHARS:
            break
    workbook.close()
    return clean_text("\n".join(lines))[:MAX_TEXT_CHARS]


def extract_document(data: bytes, mimetype: str) -> dict[str, Any]:
    normalized = mimetype.lower().split(";", 1)[0].strip()
    if normalized == "application/pdf":
        text, images, page_count = extract_pdf(data)
        return {"text": text, "images": images, "page_count": page_count, "kind": "pdf"}
    if normalized in {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/msword",
    }:
        return {"text": extract_docx(data), "images": [], "page_count": None, "kind": "docx"}
    if normalized in {
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel",
    }:
        return {"text": extract_xlsx(data), "images": [], "page_count": None, "kind": "xlsx"}
    if normalized.startswith("text/") or normalized in {
        "application/json",
        "application/xml",
        "application/csv",
    }:
        text = clean_text(data.decode("utf-8", errors="replace"))[:MAX_TEXT_CHARS]
        return {"text": text, "images": [], "page_count": None, "kind": "text"}
    raise ValueError("unsupported_document_type")


app = FastAPI(
    title="DZ23 Internal Document Gateway",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "healthy", "extractor": "pdf-docx-xlsx-text"}


@app.post("/v1/documents/extract")
async def extract(
    request: Request,
    x_document_token: str | None = Header(default=None),
) -> dict[str, Any]:
    require_token(x_document_token)
    content_length = int(request.headers.get("content-length", "0") or "0")
    if content_length > MAX_DOCUMENT_BYTES:
        raise HTTPException(status_code=413, detail="document_too_large")
    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="empty_document")
    if len(data) > MAX_DOCUMENT_BYTES:
        raise HTTPException(status_code=413, detail="document_too_large")

    mimetype = request.headers.get("content-type", "application/octet-stream")
    started = time.monotonic()
    try:
        async with extract_lock:
            result = await asyncio.wait_for(
                asyncio.to_thread(extract_document, data, mimetype), timeout=25
            )
    except ValueError as error:
        raise HTTPException(status_code=415, detail=str(error)) from error
    except TimeoutError as error:
        raise HTTPException(status_code=504, detail="extraction_timeout") from error
    except Exception as error:
        logger.exception("document_extraction_failed mimetype=%s bytes=%d", mimetype, len(data))
        raise HTTPException(status_code=422, detail="document_extraction_failed") from error

    latency_ms = round((time.monotonic() - started) * 1000)
    logger.info(
        "document_extracted mimetype=%s bytes=%d chars=%d images=%d latency_ms=%d",
        mimetype,
        len(data),
        len(result["text"]),
        len(result["images"]),
        latency_ms,
    )
    return {**result, "latency_ms": latency_ms}
