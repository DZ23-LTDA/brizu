import { logger } from "@/lib/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";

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

/**
 * Mesmos limites do document-gateway (services/document-gateway/app.py), mas
 * conferidos AQUI, antes de decodificar: um anexo enorme ou de tipo que o
 * gateway recusaria não chega a ocupar memória nem a sair da aplicação.
 */
export const MAX_DOCUMENTO_BYTES = 10 * 1024 * 1024;

const TIPOS_ACEITOS = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/json",
  "application/xml",
  "application/csv",
]);

/** Tipo aceito pelo gateway (o mesmo critério dele: text/* também vale). */
export function tipoDeDocumentoAceito(mimetype: string): boolean {
  const t = (mimetype || "").toLowerCase().split(";", 1)[0].trim();
  return t.startsWith("text/") || TIPOS_ACEITOS.has(t);
}

/** Bytes que o base64 representa, sem decodificar. */
export function bytesDoBase64(base64: string): number {
  const limpo = (base64 || "").replace(/\s/g, "");
  const preenchimento = limpo.endsWith("==") ? 2 : limpo.endsWith("=") ? 1 : 0;
  return Math.floor((limpo.length * 3) / 4) - preenchimento;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Teto da resposta do gateway (texto + até 3 páginas renderizadas em base64). */
export const MAX_RESPOSTA_BYTES = 12 * 1024 * 1024;
const MAX_TEXTO = 16_000;
const MAX_IMAGENS = 3;
const MAX_IMAGEM_BASE64 = 3.5 * 1024 * 1024;
const TIPOS_DE_IMAGEM = new Set(["image/png", "image/jpeg", "image/webp"]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Lê o corpo em fluxo e desiste (null) se passar de `teto` bytes. */
async function lerComTeto(response: Response, teto: number): Promise<string | null> {
  const declarado = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declarado) && declarado > teto) return null;
  if (!response.body) return null;
  const leitor = response.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > teto) {
      await leitor.cancel();
      return null;
    }
    partes.push(value);
  }
  const tudo = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    tudo.set(p, pos);
    pos += p.byteLength;
  }
  return new TextDecoder().decode(tudo);
}

/** Só aceita o formato do gateway, com texto e imagens dentro dos limites. */
export function validarExtracao(bruto: unknown): ExtractedDocument | null {
  if (!bruto || typeof bruto !== "object") return null;
  const r = bruto as Record<string, unknown>;
  const kinds = ["pdf", "docx", "xlsx", "text"] as const;
  if (typeof r.text !== "string" || !Array.isArray(r.images)) return null;
  if (!kinds.includes(r.kind as (typeof kinds)[number])) return null;
  if (r.images.length > MAX_IMAGENS) return null;
  const images: ExtractedDocumentImage[] = [];
  for (const img of r.images) {
    const i = img as Record<string, unknown> | null;
    if (!i || typeof i.base64 !== "string" || typeof i.mimetype !== "string") return null;
    if (!TIPOS_DE_IMAGEM.has(i.mimetype)) return null;
    if (i.base64.length > MAX_IMAGEM_BASE64 || !BASE64.test(i.base64)) return null;
    images.push({ base64: i.base64, mimetype: i.mimetype });
  }
  return {
    text: r.text.slice(0, MAX_TEXTO),
    images,
    kind: r.kind as ExtractedDocument["kind"],
    page_count: typeof r.page_count === "number" ? r.page_count : null,
    latency_ms: typeof r.latency_ms === "number" ? r.latency_ms : 0,
  };
}

export async function extractDocumentBase64(
  base64: string,
  mimetype: string,
): Promise<ExtractedDocument | null> {
  const baseUrl = lerAmbiente("SOFIA_DOCUMENT_URL")?.replace(/\/$/, "");
  const token = lerAmbiente("SOFIA_DOCUMENT_TOKEN");
  if (!baseUrl || !token) {
    logger.warn("[documents] gateway interno não configurado");
    return null;
  }
  if (!tipoDeDocumentoAceito(mimetype)) {
    logger.warn("[documents] tipo de documento não aceito", { mimetype });
    return null;
  }
  const bytes = bytesDoBase64(base64);
  if (bytes <= 0 || bytes > MAX_DOCUMENTO_BYTES) {
    logger.warn("[documents] documento vazio ou acima do limite", { bytes });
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
    // a RESPOSTA também tem teto: lida em fluxo e abortada ao passar do limite,
    // e só sai daqui no formato e nos tamanhos esperados (revisão Codex)
    const corpo = await lerComTeto(response, MAX_RESPOSTA_BYTES);
    if (corpo === null) {
      logger.warn("[documents] resposta do gateway acima do limite");
      return null;
    }
    const extracted = validarExtracao(JSON.parse(corpo));
    if (!extracted) {
      logger.warn("[documents] resposta do gateway fora do formato esperado");
      return null;
    }
    if (!extracted.text && extracted.images.length === 0) return null;
    return extracted;
  } catch (error) {
    logger.warn("[documents] gateway indisponível", error);
    return null;
  }
}
