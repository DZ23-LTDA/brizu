/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageValidationError } from "@/lib/media/image-security";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import {
  ascii,
  blocoPng,
  chunk,
  contem,
  jpeg,
  juntar,
  riff,
  SEGREDOS,
  webp,
} from "../fixtures/fotos-com-localizacao";

// tamanho exato em bytes: o que sobra vai no bloco da imagem
function pngBytes(size = 128) {
  const vazio = 8 + 25 + 12 + 12;
  return juntar(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    blocoPng("IHDR", [0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0], () => 0),
    blocoPng("IDAT", new Uint8Array(size - vazio), () => 0),
    blocoPng("IEND", [], () => 0),
  );
}

function webpBytes(size = 26) {
  const imagem = new Uint8Array(size - 20);
  imagem.set([0x2f, 2, 0x40, 0, 0]);
  return riff(chunk("VP8L", imagem));
}

const barberImageOptions = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"] as const,
  maxInputBytes: 10 * 1024 * 1024,
  maxBytes: 2 * 1024 * 1024,
  targetBytes: 200 * 1024,
  compressToWebp: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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
        callback(new Blob([webpBytes(size)], { type: "image/webp" }));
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
        callback(new Blob([webpBytes(250 * 1024)], { type: "image/webp" }));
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

  it("foto pequena, ou de navegador que não converte, sai sem localização nem aparelho", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    for (const [foto, tipo] of [
      [jpeg(6), "image/jpeg"],
      [webp(6), "image/webp"],
    ] as const) {
      const pronta = await prepareBrowserImage(new File([foto], "casa", { type: tipo }), {
        ...barberImageOptions,
        targetBytes: undefined,
      });
      const bytes = new Uint8Array(await pronta.file.arrayBuffer());
      expect(pronta).toMatchObject({ mime: tipo, compressed: false });
      for (const s of SEGREDOS) expect(contem(bytes, s)).toBe(false);
    }
  });

  it("a transparência do PNG não vira fundo preto na conversão, e o AVIF pequeno também é convertido", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 3, height: 2, close: vi.fn() })),
    );
    const getContext = vi.fn(() => ({ drawImage: vi.fn() }));
    const criar = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) =>
      tag === "canvas"
        ? {
            getContext,
            toBlob: (cb: BlobCallback) => cb(new Blob([webpBytes(300)], { type: "image/webp" })),
          }
        : criar(tag)) as typeof document.createElement);
    const grande = new File([pngBytes(300 * 1024)], "a.png", { type: "image/png" });
    expect((await prepareBrowserImage(grande, barberImageOptions)).mime).toBe("image/webp");
    expect(getContext).toHaveBeenLastCalledWith("2d", { alpha: true });

    const avif = juntar(
      [0, 0, 0, 20],
      ascii("ftypavif"),
      new Uint8Array(8),
      [0, 0, 0, 20],
      ascii("ispe"),
      [0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 2],
    );
    const pequeno = new File([avif], "a.avif", { type: "image/avif" });
    expect((await prepareBrowserImage(pequeno, barberImageOptions)).mime).toBe("image/webp");
    vi.stubGlobal("createImageBitmap", undefined);
    await expect(prepareBrowserImage(pequeno, barberImageOptions)).rejects.toBeInstanceOf(
      ImageValidationError,
    );
  });
});
