import { inspectImageBytes } from "../media/image-security";

export const WHATSAPP_MEDIA_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "application/pdf",
] as const;

export type WhatsAppMediaMimeType = (typeof WHATSAPP_MEDIA_MIME_TYPES)[number];
export type WhatsAppMediaKind = "image" | "video" | "document" | "audio";

export class WhatsAppMediaContentError extends Error {
  constructor(
    public readonly code:
      | "whatsapp_media_base64_invalid"
      | "whatsapp_media_empty"
      | "whatsapp_media_kind_mismatch"
      | "whatsapp_media_content_mismatch",
  ) {
    super(code);
    this.name = "WhatsAppMediaContentError";
  }
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function ascii(bytes: Uint8Array, offset: number, value: string): boolean {
  if (offset < 0 || offset + value.length > bytes.length) return false;
  return [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function expectedKind(mime: WhatsAppMediaMimeType): WhatsAppMediaKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

function isExpectedContainer(bytes: Uint8Array, mime: WhatsAppMediaMimeType): boolean {
  switch (mime) {
    case "image/jpeg":
    case "image/png":
    case "image/webp":
      try {
        return (
          inspectImageBytes(bytes, mime, {
            allowedMimeTypes: [mime],
            maxWidth: 8_192,
            maxHeight: 8_192,
            maxPixels: 36_000_000,
          }).mime === mime
        );
      } catch {
        return false;
      }
    case "image/gif":
      if (!(ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) || bytes.length < 10) {
        return false;
      }
      {
        const width = u16le(bytes, 6);
        const height = u16le(bytes, 8);
        return (
          width >= 1 &&
          height >= 1 &&
          width <= 8_192 &&
          height <= 8_192 &&
          width * height <= 36_000_000
        );
      }
    case "video/mp4":
    case "audio/mp4":
      return ascii(bytes, 4, "ftyp");
    case "video/webm":
    case "audio/webm":
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "audio/ogg":
      return ascii(bytes, 0, "OggS");
    case "audio/mpeg":
      return (
        ascii(bytes, 0, "ID3") ||
        (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
      );
    case "application/pdf":
      return ascii(bytes, 0, "%PDF-");
  }
}

/**
 * Decodes a base64 payload without accepting whitespace, data-URL prefixes, or
 * malformed padding. The browser has already selected a bounded File; this
 * still treats the network payload as untrusted.
 */
export function decodeWhatsAppMediaBase64(value: string): Uint8Array {
  if (!BASE64.test(value) || value.length % 4 === 1) {
    throw new WhatsAppMediaContentError("whatsapp_media_base64_invalid");
  }
  try {
    const decoded = atob(value);
    if (decoded.length === 0) throw new WhatsAppMediaContentError("whatsapp_media_empty");
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  } catch (error) {
    if (error instanceof WhatsAppMediaContentError) throw error;
    throw new WhatsAppMediaContentError("whatsapp_media_base64_invalid");
  }
}

/**
 * Makes the persisted MIME type and provider route agree with the bytes before
 * they reach the private `whatsapp-media` bucket. This is deliberately a
 * bounded header check, not a decoder or a claim that delivery was verified.
 */
export function assertWhatsAppMediaContent(input: {
  bytes: Uint8Array;
  mimeType: WhatsAppMediaMimeType;
  kind: WhatsAppMediaKind;
}): void {
  if (input.kind !== expectedKind(input.mimeType)) {
    throw new WhatsAppMediaContentError("whatsapp_media_kind_mismatch");
  }
  if (!isExpectedContainer(input.bytes, input.mimeType)) {
    throw new WhatsAppMediaContentError("whatsapp_media_content_mismatch");
  }
}
