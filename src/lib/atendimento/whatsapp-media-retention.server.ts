import { WHATSAPP_MEDIA_RETENTION_CONTRACT } from "@/lib/atendimento/whatsapp-media-retention";

export const WHATSAPP_MEDIA_BUCKET = "whatsapp-media";
const PAGE_SIZE = 100;
const DELETE_BATCH_SIZE = 100;

export interface WhatsAppStorageObject {
  name: string;
  id: string | null;
  metadata?: unknown;
}

export interface WhatsAppStorageBucket {
  list(
    path?: string,
    options?: {
      limit?: number;
      offset?: number;
      sortBy?: { column: string; order: "asc" | "desc" };
    },
  ): Promise<{ data: WhatsAppStorageObject[] | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ data: unknown; error: { message: string } | null }>;
}

export interface WhatsAppMediaRetentionStorage {
  from(bucket: typeof WHATSAPP_MEDIA_BUCKET): WhatsAppStorageBucket;
}

export interface WhatsAppMediaRetentionResult {
  scanned: number;
  eligible: number;
  removed: number;
}

function metadataValue(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

/**
 * A legacy object is never eligible. We only delete media whose upload wrote
 * the current immutable retention contract and an unambiguous expiry date.
 */
function isExpiredWhatsAppMediaObject(object: WhatsAppStorageObject, now: Date): boolean {
  const contract = metadataValue(object.metadata, "dz23_retention_contract");
  const deleteAfter = metadataValue(object.metadata, "dz23_delete_after");
  if (contract !== WHATSAPP_MEDIA_RETENTION_CONTRACT || !deleteAfter) return false;

  const time = Date.parse(deleteAfter);
  return Number.isFinite(time) && time <= now.getTime();
}

async function listPage(
  bucket: WhatsAppStorageBucket,
  prefix: string,
  offset: number,
): Promise<WhatsAppStorageObject[]> {
  const { data, error } = await bucket.list(prefix, {
    limit: PAGE_SIZE,
    offset,
    sortBy: { column: "name", order: "asc" },
  });
  if (error) throw new Error(`whatsapp_media_retention_list_failed: ${error.message}`);
  return data ?? [];
}

async function listConversationFiles(
  bucket: WhatsAppStorageBucket,
  shop: string,
  conversation: string,
) {
  const prefix = `${shop}/${conversation}`;
  const files: Array<{ path: string; object: WhatsAppStorageObject }> = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await listPage(bucket, prefix, offset);
    for (const object of page) {
      // A directory or malformed nested object is deliberately ignored. Uploads
      // use exactly shop/conversation/file, so only an actual Storage object at
      // this level can be considered for a purge.
      if (object.id) files.push({ path: `${prefix}/${object.name}`, object });
    }
    if (page.length < PAGE_SIZE) return files;
  }
}

async function listShopFolders(bucket: WhatsAppStorageBucket): Promise<string[]> {
  const shops: string[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await listPage(bucket, "", offset);
    for (const object of page) {
      if (!object.id && object.name) shops.push(object.name);
    }
    if (page.length < PAGE_SIZE) return shops;
  }
}

async function listConversationFolders(
  bucket: WhatsAppStorageBucket,
  shop: string,
): Promise<string[]> {
  const conversations: string[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await listPage(bucket, shop, offset);
    for (const object of page) {
      if (!object.id && object.name) conversations.push(object.name);
    }
    if (page.length < PAGE_SIZE) return conversations;
  }
}

/**
 * Purges only expired, contract-marked WhatsApp uploads. It does not infer an
 * expiry from created_at, so pre-retention/legacy files remain untouched until
 * an explicit migration policy is approved.
 */
export async function purgeExpiredWhatsAppMedia({
  storage,
  now = new Date(),
}: {
  storage: WhatsAppMediaRetentionStorage;
  now?: Date;
}): Promise<WhatsAppMediaRetentionResult> {
  const bucket = storage.from(WHATSAPP_MEDIA_BUCKET);
  let scanned = 0;
  const eligiblePaths: string[] = [];

  for (const shop of await listShopFolders(bucket)) {
    for (const conversation of await listConversationFolders(bucket, shop)) {
      for (const file of await listConversationFiles(bucket, shop, conversation)) {
        scanned += 1;
        if (isExpiredWhatsAppMediaObject(file.object, now)) eligiblePaths.push(file.path);
      }
    }
  }

  let removed = 0;
  for (let index = 0; index < eligiblePaths.length; index += DELETE_BATCH_SIZE) {
    const paths = eligiblePaths.slice(index, index + DELETE_BATCH_SIZE);
    const { error } = await bucket.remove(paths);
    if (error) throw new Error(`whatsapp_media_retention_remove_failed: ${error.message}`);
    removed += paths.length;
  }

  return { scanned, eligible: eligiblePaths.length, removed };
}
