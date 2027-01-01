import {
  DEFAULT_IMAGE_LIMITS,
  type ImageInspection,
  ImageValidationError,
  inspectImageBytes,
  type SupportedImageMimeType,
} from "./image-security";
import { limparMetadados } from "./limpar-metadados";

type PreparedBrowserImage = ImageInspection & {
  file: File;
  compressed: boolean;
};

type BrowserImagePreparationOptions = {
  allowedMimeTypes: readonly SupportedImageMimeType[];
  /** Maximum size accepted before bounded header validation and optional browser conversion. */
  maxInputBytes?: number;
  /** Maximum size that may be sent to private Storage. */
  maxBytes: number;
  /** Optional delivery budget. Larger JPEG/PNG files fail closed unless WebP reaches this size. */
  targetBytes?: number;
  maxWidth?: number;
  maxHeight?: number;
  maxPixels?: number;
  compressToWebp?: boolean;
};

function limitsFor(options: BrowserImagePreparationOptions) {
  return {
    allowedMimeTypes: options.allowedMimeTypes,
    maxWidth: options.maxWidth ?? DEFAULT_IMAGE_LIMITS.maxWidth,
    maxHeight: options.maxHeight ?? DEFAULT_IMAGE_LIMITS.maxHeight,
    maxPixels: options.maxPixels ?? DEFAULT_IMAGE_LIMITS.maxPixels,
  };
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
}

const WEBP_ATTEMPTS = [
  { maxDimension: 2_560, quality: 0.84 },
  { maxDimension: 1_920, quality: 0.76 },
  { maxDimension: 1_440, quality: 0.68 },
  { maxDimension: 1_024, quality: 0.6 },
  { maxDimension: 768, quality: 0.5 },
] as const;

async function compressToWebpIfUseful(
  file: File,
  info: ImageInspection,
  targetBytes?: number,
): Promise<File> {
  // Encoding happens only in the browser, after the header was bounded. Server
  // validation still runs after transport and does not trust this conversion.
  // AVIF sempre vira WebP: não sabemos tirar os metadados dele sem recodificar.
  const avif = info.mime === "image/avif";
  if (
    (!avif && (targetBytes ? file.size <= targetBytes : file.size < 1_000_000)) ||
    !["image/jpeg", "image/png", "image/avif"].includes(info.mime) ||
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return file;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: info.mime !== "image/jpeg" });
    if (!context) return file;
    let best: Blob | null = null;
    for (const attempt of WEBP_ATTEMPTS) {
      const scale = Math.min(1, attempt.maxDimension / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.width = width;
      canvas.height = height;
      context.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvasBlob(canvas, attempt.quality);
      if (!blob || blob.type !== "image/webp" || blob.size <= 0) continue;
      if (!best || blob.size < best.size) best = blob;
      if (blob.size <= (targetBytes ?? Number.POSITIVE_INFINITY)) break;
    }
    if (!best || (!avif && best.size >= file.size)) return file;
    const stem = file.name.replace(/\.[^.]+$/, "") || "imagem";
    return new File([best], `${stem}.webp`, {
      type: "image/webp",
      lastModified: file.lastModified,
    });
  } catch {
    // Compression is a best-effort optimization. A supported original is safer
    // than failing an upload because a browser encoder was unavailable.
    return file;
  } finally {
    bitmap?.close();
  }
}

/**
 * Validates browser bytes and uses WebP only when the platform can encode it safely. Toda foto sai sem metadados
 * (localização, aparelho, miniatura), tenha sido convertida ou não.
 */
export async function prepareBrowserImage(
  file: File,
  options: BrowserImagePreparationOptions,
): Promise<PreparedBrowserImage> {
  const maxInputBytes = options.maxInputBytes ?? options.maxBytes;
  if (file.size <= 0 || file.size > maxInputBytes) {
    throw new ImageValidationError("image_dimensions_invalid");
  }
  const initialBytes = new Uint8Array(await file.arrayBuffer());
  const initial = inspectImageBytes(initialBytes, file.type, limitsFor(options));
  const converted = options.compressToWebp
    ? await compressToWebpIfUseful(file, initial, options.targetBytes)
    : file;
  const compressed = converted !== file;
  const bytes = compressed ? new Uint8Array(await converted.arrayBuffer()) : initialBytes;
  const inspection = compressed
    ? inspectImageBytes(bytes, converted.type, limitsFor(options))
    : initial;
  let limpos: Uint8Array<ArrayBuffer>;
  try {
    limpos = limparMetadados(bytes);
  } catch {
    throw new ImageValidationError("image_header_invalid");
  }
  const prepared = new File([limpos], converted.name, {
    type: inspection.mime,
    lastModified: converted.lastModified,
  });
  if (
    prepared.size <= 0 ||
    prepared.size > options.maxBytes ||
    (options.targetBytes !== undefined && prepared.size > options.targetBytes)
  ) {
    throw new ImageValidationError("image_dimensions_invalid");
  }
  return { ...inspection, file: prepared, compressed };
}
