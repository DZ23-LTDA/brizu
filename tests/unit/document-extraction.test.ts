import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractDocumentBase64 } from "../../src/lib/document-extraction.server";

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
});
