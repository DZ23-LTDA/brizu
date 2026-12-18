export const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
] as const;

export type SupportedImageMimeType = (typeof SUPPORTED_IMAGE_MIME_TYPES)[number];

export type ImageInspection = {
  mime: SupportedImageMimeType;
  width: number;
  height: number;
};

export type ImageInspectionLimits = {
  allowedMimeTypes: readonly SupportedImageMimeType[];
  maxWidth: number;
  maxHeight: number;
  maxPixels: number;
};

export const DEFAULT_IMAGE_LIMITS: ImageInspectionLimits = {
  allowedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
  // Prevent an image that is small on disk but expensive to decode from reaching
  // a browser canvas or private Storage. These limits still allow high-DPI photos.
  maxWidth: 8_192,
  maxHeight: 8_192,
  maxPixels: 36_000_000,
};

export class ImageValidationError extends Error {
  constructor(
    public readonly code:
      | "image_empty"
      | "image_type_invalid"
      | "image_type_mismatch"
      | "image_header_invalid"
      | "image_dimensions_invalid",
  ) {
    super(code);
    this.name = "ImageValidationError";
  }
}

function hasAscii(bytes: Uint8Array, offset: number, value: string) {
  if (offset < 0 || offset + value.length > bytes.length) return false;
  return [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function u16be(bytes: Uint8Array, offset: number) {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function u16le(bytes: Uint8Array, offset: number) {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32be(bytes: Uint8Array, offset: number) {
  return (
    bytes[offset]! * 0x1000000 +
    bytes[offset + 1]! * 0x10000 +
    bytes[offset + 2]! * 0x100 +
    bytes[offset + 3]!
  );
}

function u24le(bytes: Uint8Array, offset: number) {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

function u32le(bytes: Uint8Array, offset: number) {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function inspectPng(bytes: Uint8Array): ImageInspection | null {
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!pngSignature.every((value, index) => bytes[index] === value)) return null;
  if (!hasAscii(bytes, 12, "IHDR") || bytes.length < 24) {
    throw new ImageValidationError("image_header_invalid");
  }
  return { mime: "image/png", width: u32be(bytes, 16), height: u32be(bytes, 20) };
}

function inspectJpeg(bytes: Uint8Array): ImageInspection | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    if (marker === undefined) break;
    offset += 1;
    // Standalone JPEG markers carry no segment length.
    if (marker === 0xd9 || marker === 0xda || (marker >= 0xd0 && marker <= 0xd7)) break;
    if (offset + 1 >= bytes.length) break;
    const length = u16be(bytes, offset);
    if (length < 2 || offset + length > bytes.length) break;
    // SOF0/SOF1/SOF2/SOF3/SOF5/SOF6/SOF7/SOF9/SOF10/SOF11/SOF13/SOF14/SOF15.
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isStartOfFrame) {
      if (length < 8) break;
      return {
        mime: "image/jpeg",
        height: u16be(bytes, offset + 3),
        width: u16be(bytes, offset + 5),
      };
    }
    offset += length;
  }
  throw new ImageValidationError("image_header_invalid");
}

function inspectWebp(bytes: Uint8Array): ImageInspection | null {
  if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WEBP")) return null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunk = String.fromCharCode(...bytes.slice(offset, offset + 4));
    const size = u32le(bytes, offset + 4);
    const data = offset + 8;
    if (data + size > bytes.length) break;
    if (chunk === "VP8X" && size >= 10) {
      return {
        mime: "image/webp",
        width: u24le(bytes, data + 4) + 1,
        height: u24le(bytes, data + 7) + 1,
      };
    }
    if (
      chunk === "VP8 " &&
      size >= 10 &&
      bytes[data + 3] === 0x9d &&
      bytes[data + 4] === 0x01 &&
      bytes[data + 5] === 0x2a
    ) {
      return {
        mime: "image/webp",
        width: u16le(bytes, data + 6) & 0x3fff,
        height: u16le(bytes, data + 8) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && size >= 5 && bytes[data] === 0x2f) {
      const packed = u32le(bytes, data + 1);
      return {
        mime: "image/webp",
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1,
      };
    }
    offset = data + size + (size % 2);
  }
  throw new ImageValidationError("image_header_invalid");
}

function inspectAvif(bytes: Uint8Array): ImageInspection | null {
  if (!hasAscii(bytes, 4, "ftyp")) return null;
  const isAvif = hasAscii(bytes, 8, "avif") || hasAscii(bytes, 8, "avis");
  if (!isAvif) return null;

  // ISO BMFF carries the primary image dimensions in an `ispe` full box. A
  // bounded scan avoids recursively parsing untrusted container structure.
  for (let offset = 0; offset + 20 <= bytes.length; offset += 1) {
    if (!hasAscii(bytes, offset + 4, "ispe")) continue;
    return {
      mime: "image/avif",
      width: u32be(bytes, offset + 12),
      height: u32be(bytes, offset + 16),
    };
  }
  throw new ImageValidationError("image_header_invalid");
}

/**
 * Verifies the file signature and cheap header dimensions before decoding or
 * uploading. MIME supplied by a browser is advisory; the bytes are authoritative.
 */
export function inspectImageBytes(
  bytes: Uint8Array,
  expectedMimeType?: string,
  limits: ImageInspectionLimits = DEFAULT_IMAGE_LIMITS,
): ImageInspection {
  if (bytes.byteLength === 0) throw new ImageValidationError("image_empty");

  const result =
    inspectPng(bytes) ?? inspectJpeg(bytes) ?? inspectWebp(bytes) ?? inspectAvif(bytes);
  if (!result) throw new ImageValidationError("image_type_invalid");
  if (expectedMimeType && result.mime !== expectedMimeType) {
    throw new ImageValidationError("image_type_mismatch");
  }
  if (!limits.allowedMimeTypes.includes(result.mime)) {
    throw new ImageValidationError("image_type_invalid");
  }
  if (
    !Number.isSafeInteger(result.width) ||
    !Number.isSafeInteger(result.height) ||
    result.width < 1 ||
    result.height < 1 ||
    result.width > limits.maxWidth ||
    result.height > limits.maxHeight ||
    result.width * result.height > limits.maxPixels
  ) {
    throw new ImageValidationError("image_dimensions_invalid");
  }
  return result;
}
