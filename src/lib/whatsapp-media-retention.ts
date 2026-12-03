export type WhatsAppMediaRetentionKind = "image" | "video" | "document" | "audio";

export const WHATSAPP_MEDIA_RETENTION_CONTRACT = "whatsapp-media-v1";

// Retention is deliberately finite. The background purge must consume the
// immutable delete-after metadata; writing metadata alone is not deletion.
export const WHATSAPP_MEDIA_RETENTION_DAYS: Readonly<Record<WhatsAppMediaRetentionKind, number>> = {
  image: 30,
  audio: 30,
  document: 90,
  video: 14,
};

export function whatsappMediaRetentionMetadata(
  kind: WhatsAppMediaRetentionKind,
  now = new Date(),
): Record<string, string> {
  const days = WHATSAPP_MEDIA_RETENTION_DAYS[kind];
  const deleteAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return {
    dz23_retention_days: String(days),
    dz23_delete_after: deleteAfter.toISOString(),
    dz23_retention_contract: WHATSAPP_MEDIA_RETENTION_CONTRACT,
  };
}
