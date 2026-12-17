import { describe, expect, it, vi } from "vitest";

import { imageExtensionForMime, validateImageUploadBytes } from "@/lib/media/image-upload-boundary";
import {
  createOptimizedSignedImageUrl,
  createOptimizedSignedImageUrlMap,
  IMAGE_DELIVERY_PROFILES,
} from "@/lib/media/storage-image-delivery";
import {
  WHATSAPP_MEDIA_RETENTION_DAYS,
  whatsappMediaRetentionMetadata,
} from "@/lib/atendimento/whatsapp-media-retention";
import { ImageValidationError } from "@/lib/media/image-security";

function pngBytes(length = 24): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(bytes.buffer).setUint32(16, 3);
  new DataView(bytes.buffer).setUint32(20, 2);
  return bytes;
}

describe("server-side image upload boundary", () => {
  it("derives MIME and extension from bytes instead of an upstream header", () => {
    const inspected = validateImageUploadBytes(pngBytes(), { maxBytes: 3 * 1024 * 1024 });
    expect(inspected.mime).toBe("image/png");
    expect(imageExtensionForMime(inspected.mime)).toBe("png");
  });

  it("rejects an oversized remote image before Storage upload", () => {
    expect(() => validateImageUploadBytes(pngBytes(25), { maxBytes: 24 })).toThrow(
      new ImageValidationError("image_dimensions_invalid"),
    );
  });
});

describe("signed Storage image delivery", () => {
  it("requests the Storage render/image transform for private shop assets", async () => {
    const createSignedUrl = vi.fn(async () => ({
      data: { signedUrl: "https://storage.example/render/image/sign/shop-assets/photo.webp" },
      error: null,
    }));
    const url = await createOptimizedSignedImageUrl({
      storage: { from: () => ({ createSignedUrl }) },
      bucket: "shop-assets",
      path: "shop/photo.png",
      expiresIn: 900,
    });

    expect(url).toContain("/render/image/");
    expect(createSignedUrl).toHaveBeenCalledWith("shop/photo.png", 900, {
      transform: IMAGE_DELIVERY_PROFILES["shop-assets"],
    });
  });

  it("falls back to the original signed object when transform is unavailable", async () => {
    const createSignedUrl = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: "transform_disabled" } })
      .mockResolvedValueOnce({
        data: { signedUrl: "https://storage.example/object/sign/shop-assets/photo.png" },
        error: null,
      });
    await expect(
      createOptimizedSignedImageUrl({
        storage: { from: () => ({ createSignedUrl }) },
        bucket: "shop-assets",
        path: "shop/photo.png",
        expiresIn: 900,
      }),
    ).resolves.toContain("/object/sign/");
    expect(createSignedUrl).toHaveBeenNthCalledWith(2, "shop/photo.png", 900);
  });

  it("falls back when the transform request rejects and keeps a failed original private", async () => {
    const createSignedUrl = vi
      .fn()
      .mockRejectedValueOnce(new Error("transform_unavailable"))
      .mockResolvedValueOnce({ data: null, error: { message: "object_unavailable" } });
    await expect(
      createOptimizedSignedImageUrl({
        storage: { from: () => ({ createSignedUrl }) },
        bucket: "catalog-media",
        path: "shop/photo.png",
        expiresIn: 900,
      }),
    ).resolves.toBeNull();
    expect(createSignedUrl).toHaveBeenCalledTimes(2);
  });

  it("uses transform-aware signing for each unique server-side path", async () => {
    const createSignedUrl = vi.fn(async (path: string) => ({
      data: { signedUrl: `https://storage.example/render/image/sign/catalog-media/${path}` },
      error: null,
    }));
    await expect(
      createOptimizedSignedImageUrlMap({
        storage: { from: () => ({ createSignedUrl }) },
        bucket: "catalog-media",
        paths: ["a.png", "a.png", "b.png"],
        expiresIn: 900,
        maxConcurrency: 1,
      }),
    ).resolves.toEqual({
      "a.png": "https://storage.example/render/image/sign/catalog-media/a.png",
      "b.png": "https://storage.example/render/image/sign/catalog-media/b.png",
    });
    expect(createSignedUrl).toHaveBeenCalledTimes(2);
    expect(createSignedUrl).toHaveBeenCalledWith("a.png", 900, {
      transform: IMAGE_DELIVERY_PROFILES["catalog-media"],
    });
  });
});

describe("WhatsApp media retention metadata", () => {
  it("writes finite and type-specific purge metadata", () => {
    const at = new Date("2026-10-21T00:00:00.000Z");
    expect(whatsappMediaRetentionMetadata("video", at)).toEqual({
      dz23_retention_days: String(WHATSAPP_MEDIA_RETENTION_DAYS.video),
      dz23_delete_after: "2026-11-04T00:00:00.000Z",
      dz23_retention_contract: "whatsapp-media-v1",
    });
    expect(whatsappMediaRetentionMetadata("document", at).dz23_retention_days).toBe("90");
  });
});
