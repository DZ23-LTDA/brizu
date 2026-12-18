import { describe, expect, it, vi } from "vitest";

import {
  WHATSAPP_PROVIDER_HANDOFF_TTL_SECONDS,
  WhatsAppMediaReferenceError,
  createProviderHandoffUrl,
  createWhatsAppStorageReference,
  parseWhatsAppMediaReference,
} from "@/lib/atendimento/whatsapp-media-reference";

const shopA = "shop_a";
const shopB = "shop_b";
const pathA = `${shopA}/conversation_a/123-photo.webp`;

function storage() {
  const createSignedUrl = vi.fn().mockResolvedValue({
    data: { signedUrl: "https://storage.example/short-lived" },
    error: null,
  });
  return { storage: { from: vi.fn(() => ({ createSignedUrl })) }, createSignedUrl };
}

describe("WhatsApp opaque media references", () => {
  it("preserves a legacy URL as legacy compatibility data", () => {
    const legacy = "https://legacy-provider.example/media?temporary=credential";
    expect(parseWhatsAppMediaReference(legacy)).toEqual({ kind: "legacy-url", value: legacy });
  });

  it("creates a durable reference without a provider URL or signature", () => {
    const value = createWhatsAppStorageReference({ shopId: shopA, path: pathA });
    expect(value).toMatch(/^dz23-media:v1:/);
    expect(value).not.toContain("https://");
    expect(value).not.toContain("signature");
    expect(parseWhatsAppMediaReference(value)).toEqual({
      kind: "storage",
      reference: { version: 1, bucket: "whatsapp-media", shopId: shopA, path: pathA },
    });
  });

  it("signs only for the authorized shop at provider handoff time", async () => {
    const value = createWhatsAppStorageReference({ shopId: shopA, path: pathA });
    const { storage: client, createSignedUrl } = storage();

    await expect(
      createProviderHandoffUrl({ value, authorizedShopId: shopA, storage: client }),
    ).resolves.toBe("https://storage.example/short-lived");
    expect(createSignedUrl).toHaveBeenCalledWith(pathA, WHATSAPP_PROVIDER_HANDOFF_TTL_SECONDS);
  });

  it("rejects cross-shop resolution before reaching storage", async () => {
    const value = createWhatsAppStorageReference({ shopId: shopA, path: pathA });
    const { storage: client, createSignedUrl } = storage();

    await expect(
      createProviderHandoffUrl({ value, authorizedShopId: shopB, storage: client }),
    ).rejects.toEqual(new WhatsAppMediaReferenceError("whatsapp_media_reference_shop_forbidden"));
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("does not reinterpret malformed opaque data as a legacy URL", () => {
    expect(parseWhatsAppMediaReference("dz23-media:v1:not-json")).toEqual({ kind: "invalid" });
  });
});
