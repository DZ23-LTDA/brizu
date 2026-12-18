/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageValidationError } from "@/lib/media/image-security";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";

function pngBytes(size = 24) {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(bytes.buffer).setUint32(16, 3);
  new DataView(bytes.buffer).setUint32(20, 2);
  return bytes;
}

function webpBytes() {
  const bytes = new Uint8Array(25);
  for (const [offset, character] of [..."RIFF"].entries()) bytes[offset] = character.charCodeAt(0);
  for (const [offset, character] of [..."WEBP"].entries())
    bytes[offset + 8] = character.charCodeAt(0);
  for (const [offset, character] of [..."VP8L"].entries())
    bytes[offset + 12] = character.charCodeAt(0);
  new DataView(bytes.buffer).setUint32(16, 5, true);
  bytes[20] = 0x2f;
  new DataView(bytes.buffer).setUint32(21, (1 << 14) | 2, true);
  return bytes;
}

const barberImageOptions = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"] as const,
  maxInputBytes: 10 * 1024 * 1024,
  maxBytes: 2 * 1024 * 1024,
  targetBytes: 200 * 1024,
  compressToWebp: true,
};

afterEach(() => vi.unstubAllGlobals());

describe("Barber browser image preparation", () => {
  it("converts a large valid PNG to a smaller bounded WebP before upload", async () => {
    const bitmap = { width: 3, height: 2, close: vi.fn() } as unknown as ImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bitmap),
    );
    let encodeAttempts = 0;
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: (callback: BlobCallback) => {
        encodeAttempts += 1;
        const size = encodeAttempts < 3 ? 240 * 1024 : 180 * 1024;
        const body = new Uint8Array(size);
        body.set(webpBytes());
        callback(new Blob([body], { type: "image/webp" }));
      },
    } as unknown as HTMLCanvasElement;
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) =>
      tagName === "canvas"
        ? canvas
        : originalCreateElement(tagName)) as typeof document.createElement);

    const input = new File([pngBytes(3 * 1024 * 1024)], "shop-cover.png", { type: "image/png" });
    const prepared = await prepareBrowserImage(input, barberImageOptions);

    expect(prepared).toMatchObject({ mime: "image/webp", width: 3, height: 2, compressed: true });
    expect(prepared.file).toMatchObject({ name: "shop-cover.webp", type: "image/webp" });
    expect(prepared.file.size).toBeLessThanOrEqual(200 * 1024);
    expect(encodeAttempts).toBe(3);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("rejects a browser MIME claim that disagrees with the image bytes", async () => {
    const input = new File([pngBytes()], "not-a-jpeg.jpg", { type: "image/jpeg" });

    await expect(prepareBrowserImage(input, barberImageOptions)).rejects.toMatchObject(
      new ImageValidationError("image_type_mismatch"),
    );
  });

  it("fails closed when a source above 2 MB cannot be safely compressed", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const input = new File([pngBytes(2 * 1024 * 1024 + 1)], "large.png", { type: "image/png" });

    await expect(prepareBrowserImage(input, barberImageOptions)).rejects.toMatchObject(
      new ImageValidationError("image_dimensions_invalid"),
    );
  });

  it("fails closed when the encoder cannot meet the delivery budget", async () => {
    const bitmap = { width: 3, height: 2, close: vi.fn() } as unknown as ImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bitmap),
    );
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: (callback: BlobCallback) => {
        const body = new Uint8Array(250 * 1024);
        body.set(webpBytes());
        callback(new Blob([body], { type: "image/webp" }));
      },
    } as unknown as HTMLCanvasElement;
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) =>
      tagName === "canvas"
        ? canvas
        : originalCreateElement(tagName)) as typeof document.createElement);
    const input = new File([pngBytes(3 * 1024 * 1024)], "shop-cover.png", { type: "image/png" });

    await expect(prepareBrowserImage(input, barberImageOptions)).rejects.toMatchObject(
      new ImageValidationError("image_dimensions_invalid"),
    );
  });

  it("rejects input above the bounded 10 MB pre-conversion allowance", async () => {
    const input = new File([pngBytes(10 * 1024 * 1024 + 1)], "too-large.png", {
      type: "image/png",
    });

    await expect(prepareBrowserImage(input, barberImageOptions)).rejects.toMatchObject(
      new ImageValidationError("image_dimensions_invalid"),
    );
  });
});
