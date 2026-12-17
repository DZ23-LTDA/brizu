import { describe, expect, it } from "vitest";

import {
  assertWhatsAppMediaContent,
  decodeWhatsAppMediaBase64,
  WhatsAppMediaContentError,
} from "@/lib/atendimento/whatsapp-media-content";

const encoder = new TextEncoder();

function bytes(...values: number[]) {
  return new Uint8Array(values);
}

function png(width = 3, height = 2) {
  const value = new Uint8Array(24);
  value.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  value.set([0x49, 0x48, 0x44, 0x52], 12);
  value[16] = (width >>> 24) & 0xff;
  value[17] = (width >>> 16) & 0xff;
  value[18] = (width >>> 8) & 0xff;
  value[19] = width & 0xff;
  value[20] = (height >>> 24) & 0xff;
  value[21] = (height >>> 16) & 0xff;
  value[22] = (height >>> 8) & 0xff;
  value[23] = height & 0xff;
  return value;
}

describe("WhatsApp media content boundary", () => {
  it("accepts valid browser base64 and an image matching its declared MIME and kind", () => {
    const payload = btoa(String.fromCharCode(...png()));
    const decoded = decodeWhatsAppMediaBase64(payload);

    expect(() =>
      assertWhatsAppMediaContent({ bytes: decoded, mimeType: "image/png", kind: "image" }),
    ).not.toThrow();
  });

  it("rejects a data URL, malformed payload, and an empty binary payload", () => {
    expect(() => decodeWhatsAppMediaBase64("data:image/png;base64,AAAA")).toThrow(
      new WhatsAppMediaContentError("whatsapp_media_base64_invalid"),
    );
    expect(() => decodeWhatsAppMediaBase64("%%%")).toThrow(
      new WhatsAppMediaContentError("whatsapp_media_base64_invalid"),
    );
    expect(() => decodeWhatsAppMediaBase64("")).toThrow(
      new WhatsAppMediaContentError("whatsapp_media_empty"),
    );
  });

  it("rejects a renamed document before it can enter the private bucket", () => {
    expect(() =>
      assertWhatsAppMediaContent({
        bytes: encoder.encode("%PDF-1.7\\ncontent"),
        mimeType: "image/png",
        kind: "image",
      }),
    ).toThrow(new WhatsAppMediaContentError("whatsapp_media_content_mismatch"));
  });

  it("rejects a GIF header with invalid dimensions", () => {
    const oversizedGif = new Uint8Array(10);
    oversizedGif.set(encoder.encode("GIF89a"));
    oversizedGif.set([0xff, 0xff, 0xff, 0xff], 6);

    expect(() =>
      assertWhatsAppMediaContent({
        bytes: oversizedGif,
        mimeType: "image/gif",
        kind: "image",
      }),
    ).toThrow(new WhatsAppMediaContentError("whatsapp_media_content_mismatch"));
  });

  it("rejects a provider route whose declared kind conflicts with the MIME", () => {
    expect(() =>
      assertWhatsAppMediaContent({
        bytes: encoder.encode("%PDF-1.7\\ncontent"),
        mimeType: "application/pdf",
        kind: "audio",
      }),
    ).toThrow(new WhatsAppMediaContentError("whatsapp_media_kind_mismatch"));
  });

  it("accepts the header formats allowed for non-image media", () => {
    expect(() =>
      assertWhatsAppMediaContent({
        bytes: encoder.encode("%PDF-1.7\\ncontent"),
        mimeType: "application/pdf",
        kind: "document",
      }),
    ).not.toThrow();
    expect(() =>
      assertWhatsAppMediaContent({
        bytes: bytes(0x4f, 0x67, 0x67, 0x53, 0),
        mimeType: "audio/ogg",
        kind: "audio",
      }),
    ).not.toThrow();
    expect(() =>
      assertWhatsAppMediaContent({
        bytes: bytes(0x1a, 0x45, 0xdf, 0xa3, 0),
        mimeType: "video/webm",
        kind: "video",
      }),
    ).not.toThrow();
  });
});
