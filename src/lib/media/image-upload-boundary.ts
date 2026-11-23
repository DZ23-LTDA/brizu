import {
  DEFAULT_IMAGE_LIMITS,
  type ImageInspection,
  ImageValidationError,
  inspectImageBytes,
  type SupportedImageMimeType,
} from "./image-security";

export type ImageUploadValidationOptions = {
  maxBytes: number;
  allowedMimeTypes?: readonly SupportedImageMimeType[];
};

/**
 * One source of truth for the Storage limits enforced by the migration and by
 * application upload boundaries. These limits apply to future uploads only;
 * the migration deliberately never deletes or rewrites existing objects.
 */
export const MEDIA_BUCKET_UPLOAD_LIMIT_BYTES = {
  "shop-assets": 2 * 1024 * 1024,
  "catalog-media": 3 * 1024 * 1024,
  "before-after": 3 * 1024 * 1024,
  "blog-covers": 3 * 1024 * 1024,
} as const;

/**
 * Applies the same byte, MIME and pixel boundary to images that arrive from a
 * server-side producer (for example, a catalog import or an AI image API).
 * Remote Content-Type headers are advisory; the object bytes are authoritative.
 */
export function validateImageUploadBytes(
  bytes: Uint8Array,
  options: ImageUploadValidationOptions,
): ImageInspection {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) {
    throw new TypeError("image_upload_limit_invalid");
  }
  if (bytes.byteLength <= 0 || bytes.byteLength > options.maxBytes) {
    throw new ImageValidationError("image_dimensions_invalid");
  }
  return inspectImageBytes(bytes, undefined, {
    ...DEFAULT_IMAGE_LIMITS,
    allowedMimeTypes: options.allowedMimeTypes ?? DEFAULT_IMAGE_LIMITS.allowedMimeTypes,
  });
}

export function imageExtensionForMime(
  mime: SupportedImageMimeType,
): "jpg" | "png" | "webp" | "avif" {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/avif":
      return "avif";
  }
}
