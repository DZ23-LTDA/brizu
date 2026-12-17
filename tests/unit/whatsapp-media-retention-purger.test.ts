import { describe, expect, it, vi } from "vitest";

import {
  WHATSAPP_MEDIA_BUCKET,
  type WhatsAppStorageObject,
  purgeExpiredWhatsAppMedia,
} from "@/lib/atendimento/whatsapp-media-retention.server";

const expired = "2026-10-01T00:00:00.000Z";
const future = "2026-12-01T00:00:00.000Z";

function media(
  name: string,
  deleteAfter?: string,
  contract = "whatsapp-media-v1",
): WhatsAppStorageObject {
  return {
    id: `id-${name}`,
    name,
    metadata: deleteAfter
      ? { dz23_retention_contract: contract, dz23_delete_after: deleteAfter }
      : {},
  };
}

function folder(name: string): WhatsAppStorageObject {
  return { id: null, name };
}

function storageTree(tree: Record<string, WhatsAppStorageObject[]>) {
  const list = vi.fn(async (path = "") => ({ data: tree[path] ?? [], error: null }));
  const remove = vi.fn(async () => ({ data: [], error: null }));
  return {
    client: { from: vi.fn(() => ({ list, remove })) },
    list,
    remove,
  };
}

describe("WhatsApp media retention purge", () => {
  it("removes only expired objects marked by the current contract", async () => {
    const fake = storageTree({
      "": [folder("shop-a")],
      "shop-a": [folder("conversation-a")],
      "shop-a/conversation-a": [
        media("expired.webp", expired),
        media("future.webp", future),
        media("legacy.webp"),
        media("wrong-contract.webp", expired, "other-v1"),
      ],
    });

    await expect(
      purgeExpiredWhatsAppMedia({
        storage: fake.client,
        now: new Date("2026-10-21T00:00:00.000Z"),
      }),
    ).resolves.toEqual({ scanned: 4, eligible: 1, removed: 1 });

    expect(fake.client.from).toHaveBeenCalledWith(WHATSAPP_MEDIA_BUCKET);
    expect(fake.remove).toHaveBeenCalledWith(["shop-a/conversation-a/expired.webp"]);
  });

  it("fails without deleting when a storage listing fails", async () => {
    const list = vi.fn(async () => ({ data: null, error: { message: "unavailable" } }));
    const remove = vi.fn();
    const client = { from: vi.fn(() => ({ list, remove })) };

    await expect(purgeExpiredWhatsAppMedia({ storage: client })).rejects.toThrow(
      "whatsapp_media_retention_list_failed: unavailable",
    );
    expect(remove).not.toHaveBeenCalled();
  });
});
