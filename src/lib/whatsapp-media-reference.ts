/**
 * Durable WhatsApp media values must never contain a storage signed URL.
 *
 * This module deliberately has no client export: callers keep the opaque value
 * in persistence and request a short-lived URL only at an authorized delivery
 * boundary (for example, an Evolution provider handoff).
 */
export const WHATSAPP_MEDIA_BUCKET = "whatsapp-media";
export const WHATSAPP_PROVIDER_HANDOFF_TTL_SECONDS = 15 * 60;

const REFERENCE_PREFIX = "dz23-media:v1:";
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)+$/;

export type WhatsAppStorageReference = Readonly<{
  version: 1;
  bucket: typeof WHATSAPP_MEDIA_BUCKET;
  shopId: string;
  path: string;
}>;

export type ParsedWhatsAppMediaReference =
  | Readonly<{ kind: "storage"; reference: WhatsAppStorageReference }>
  | Readonly<{ kind: "legacy-url"; value: string }>
  | Readonly<{ kind: "invalid" }>;

type SignedUrlStorage = {
  from(bucket: string): {
    createSignedUrl(
      path: string,
      expiresIn: number,
    ): Promise<{
      data: { signedUrl?: string | null } | null;
      error: { message: string } | null;
    }>;
  };
};

export class WhatsAppMediaReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsAppMediaReferenceError";
  }
}

export function createWhatsAppStorageReference(input: { shopId: string; path: string }): string {
  assertSafeReference(input);
  const payload: WhatsAppStorageReference = {
    version: 1,
    bucket: WHATSAPP_MEDIA_BUCKET,
    shopId: input.shopId,
    path: input.path,
  };
  return `${REFERENCE_PREFIX}${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}

/**
 * Existing rows keep their historical string unchanged. They are explicitly
 * classified as legacy rather than guessed to be a storage object, so a future
 * resolver cannot accidentally sign an attacker-controlled URL or path.
 */
export function parseWhatsAppMediaReference(
  value: string | null | undefined,
): ParsedWhatsAppMediaReference {
  if (!value) return { kind: "invalid" };
  if (!value.startsWith(REFERENCE_PREFIX)) return { kind: "legacy-url", value };
  try {
    const encoded = value.slice(REFERENCE_PREFIX.length);
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!isReference(parsed)) return { kind: "invalid" };
    assertSafeReference(parsed);
    return { kind: "storage", reference: parsed };
  } catch {
    return { kind: "invalid" };
  }
}

/**
 * Resolves only a v1 reference whose owner matches the already-authorized shop.
 * Legacy provider URLs are intentionally not re-issued here; they remain a
 * compatibility/display concern until a backfill gives them a verifiable owner.
 */
export async function createProviderHandoffUrl(input: {
  value: string;
  authorizedShopId: string;
  storage: SignedUrlStorage;
}): Promise<string> {
  const parsed = parseWhatsAppMediaReference(input.value);
  if (parsed.kind !== "storage") {
    throw new WhatsAppMediaReferenceError("whatsapp_media_reference_required");
  }
  if (parsed.reference.shopId !== input.authorizedShopId) {
    throw new WhatsAppMediaReferenceError("whatsapp_media_reference_shop_forbidden");
  }
  const { data, error } = await input.storage
    .from(parsed.reference.bucket)
    .createSignedUrl(parsed.reference.path, WHATSAPP_PROVIDER_HANDOFF_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    throw new WhatsAppMediaReferenceError("whatsapp_media_handoff_url_failed");
  }
  return data.signedUrl;
}

function isReference(value: unknown): value is WhatsAppStorageReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.version === 1 &&
    candidate.bucket === WHATSAPP_MEDIA_BUCKET &&
    typeof candidate.shopId === "string" &&
    typeof candidate.path === "string"
  );
}

function assertSafeReference(value: { shopId: string; path: string }): void {
  if (
    !SAFE_SEGMENT.test(value.shopId) ||
    !SAFE_PATH.test(value.path) ||
    value.path.includes("..") ||
    !value.path.startsWith(`${value.shopId}/`)
  ) {
    throw new WhatsAppMediaReferenceError("whatsapp_media_reference_invalid");
  }
}
