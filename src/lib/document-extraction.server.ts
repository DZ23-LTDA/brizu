import { logger } from "@/lib/logger";

export interface ExtractedDocumentImage {
  base64: string;
  mimetype: string;
}

export interface ExtractedDocument {
  text: string;
  images: ExtractedDocumentImage[];
  kind: "pdf" | "docx" | "xlsx" | "text";
  page_count: number | null;
  latency_ms: number;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function extractDocumentBase64(
  base64: string,
  mimetype: string,
): Promise<ExtractedDocument | null> {
  const baseUrl = process.env.SOFIA_DOCUMENT_URL?.replace(/\/$/, "");
  const token = process.env.SOFIA_DOCUMENT_TOKEN;
  if (!baseUrl || !token) {
    logger.warn("[documents] gateway interno não configurado");
    return null;
  }
  try {
    const response = await fetch(`${baseUrl}/v1/documents/extract`, {
      method: "POST",
      headers: {
        "Content-Type": mimetype || "application/octet-stream",
        "X-Document-Token": token,
      },
      body: base64ToArrayBuffer(base64),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      logger.warn("[documents] extração falhou", `status: ${response.status}`);
      return null;
    }
    const extracted = (await response.json()) as ExtractedDocument;
    if (!extracted.text && extracted.images.length === 0) return null;
    return extracted;
  } catch (error) {
    logger.warn("[documents] gateway indisponível", error);
    return null;
  }
}
