import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bytesDoBase64,
  extractDocumentBase64,
  MAX_DOCUMENTO_BYTES,
  MAX_RESPOSTA_BYTES,
  tipoDeDocumentoAceito,
  validarExtracao,
} from "../../src/lib/document-extraction.server";

const originalEnv = { ...process.env };

describe("Sofia document extraction gateway", () => {
  beforeEach(() => {
    process.env.SOFIA_DOCUMENT_URL = "http://dz23-documents:8091";
    process.env.SOFIA_DOCUMENT_TOKEN = "test-token";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("extracts document text through the internal gateway", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          text: "SERVIÇO: MANICURE — R$ 45,00",
          images: [],
          kind: "pdf",
          page_count: 1,
          latency_ms: 12,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await extractDocumentBase64(btoa("fake-pdf"), "application/pdf");

    expect(result?.text).toContain("MANICURE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://dz23-documents:8091/v1/documents/extract");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/pdf",
      "X-Document-Token": "test-token",
    });
  });

  it("returns rendered pages for scanned PDFs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            text: "",
            images: [{ mimetype: "image/png", base64: "aW1hZ2U=" }],
            kind: "pdf",
            page_count: 1,
            latency_ms: 20,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const result = await extractDocumentBase64(btoa("scan"), "application/pdf");

    expect(result?.images).toHaveLength(1);
  });

  it("fails closed when extraction is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("error", { status: 422 })));

    await expect(extractDocumentBase64(btoa("bad"), "application/pdf")).resolves.toBeNull();
  });

  // AppSec (uploads): o app recusa antes de decodificar e de chamar o gateway
  it("documento acima do limite ou de tipo não aceito nem chega ao gateway", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const grande = "A".repeat(Math.ceil(((MAX_DOCUMENTO_BYTES + 1) * 4) / 3) + 4);
    expect(await extractDocumentBase64(grande, "application/pdf")).toBeNull();
    expect(await extractDocumentBase64(btoa("x"), "application/x-msdownload")).toBeNull();
    expect(await extractDocumentBase64("", "application/pdf")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calcula os bytes do base64 sem decodificar e reconhece os tipos do gateway", () => {
    expect(bytesDoBase64(btoa("abc"))).toBe(3);
    expect(bytesDoBase64(btoa("ab"))).toBe(2);
    expect(bytesDoBase64(btoa("a"))).toBe(1);
    expect(tipoDeDocumentoAceito("application/pdf")).toBe(true);
    expect(tipoDeDocumentoAceito("text/plain; charset=utf-8")).toBe(true);
    expect(tipoDeDocumentoAceito("image/svg+xml")).toBe(false);
    expect(tipoDeDocumentoAceito("")).toBe(false);
  });

  // revisão Codex: a RESPOSTA do gateway também tem teto e formato
  it("resposta do gateway acima do teto é descartada sem ler tudo", async () => {
    const grande = "x".repeat(MAX_RESPOSTA_BYTES + 10);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(grande, { status: 200 })));
    expect(await extractDocumentBase64(btoa("pdf"), "application/pdf")).toBeNull();
  });

  it("resposta fora do formato, com imagens demais ou de tipo estranho é descartada", () => {
    const ok = { text: "a", images: [], kind: "pdf", page_count: 1, latency_ms: 1 };
    expect(validarExtracao(ok)?.text).toBe("a");
    expect(validarExtracao({ ...ok, kind: "exe" })).toBeNull();
    expect(validarExtracao({ ...ok, text: 1 })).toBeNull();
    const img = { mimetype: "image/png", base64: "aW1hZ2U=" };
    expect(validarExtracao({ ...ok, images: [img, img, img, img] })).toBeNull();
    expect(validarExtracao({ ...ok, images: [{ ...img, mimetype: "image/svg+xml" }] })).toBeNull();
    expect(validarExtracao({ ...ok, images: [{ ...img, base64: "<script>" }] })).toBeNull();
    expect(validarExtracao({ ...ok, text: "z".repeat(50_000) })?.text).toHaveLength(16_000);
  });
});
