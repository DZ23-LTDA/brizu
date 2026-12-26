import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

// Logo e capa: o link público só sai para arquivo do próprio estabelecimento (R64). O ataque: a dona de A
// grava como logo o caminho da foto de B, que está oculto.
const m = vi.hoisted(() => ({ admin: null as unknown, assinados: [] as string[] }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));
vi.mock("@/lib/media/storage-image-delivery", () => ({
  createOptimizedSignedImageUrlMap: async ({ paths }: { paths: string[] }) => {
    m.assinados.push(...paths);
    return Object.fromEntries(paths.map((p) => [p, `https://assinado.invalid/${p}`]));
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));

const { resolveShopAssetsForRows, signShopAssetPaths } =
  await import("@/lib/loja/shop-asset-url.server");

const A = "3a674076-695b-4c1c-8350-96920ad25824";
const B = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const loja = (
  id: string,
  slug: string,
  logo_url: string,
  cover_url: string | null,
  visivel = true,
) => ({
  id,
  slug,
  logo_url,
  cover_url,
  marketplace_visible: visivel,
  plan_status: "active",
});
const montar = (...shops: Array<ReturnType<typeof loja>>) => {
  m.admin = { ...makeSupabaseMock({ shops }, { gravar: true }), storage: {} };
};

beforeEach(() => {
  m.assinados = [];
});

describe("logo e capa: só o arquivo do próprio estabelecimento é assinado", () => {
  it.each([
    ["pasta do outro", `${B}/logo-1.webp`],
    ["galeria do outro", `gallery/${B}/1.webp`],
    ["importação do outro", "imports/appbarber/loja-b/0.webp"],
    ["pasta sem dono", "antiga/logo.webp"],
    ["saída da própria pasta", `${A}/../${B}/logo-1.webp`],
    ["pasta com ponto", `${A}/./logo-1.webp`],
    ["barra codificada", `${A}/..%2F${B}%2Flogo-1.webp`],
  ])("%s gravada como logo de A: não assina", async (_n, alheio) => {
    montar(loja(A, "loja-a", alheio, `${A}/capa-1.webp`), loja(B, "loja-b", alheio, null, false));
    expect(Object.keys(await signShopAssetPaths([alheio, `${A}/capa-1.webp`]))).toEqual([
      `${A}/capa-1.webp`,
    ]);
    expect(m.assinados).toEqual([`${A}/capa-1.webp`]);
    const [linha] = await resolveShopAssetsForRows([{ logo_url: alheio, cover_url: null }]);
    expect(linha!.logo_url).toBeNull();
  });

  it.each([`${A}/logo-1.webp`, `gallery/${A}/1.webp`, "imports/appbarber/loja-a/0.webp"])(
    "o próprio arquivo (%s) segue assinado",
    async (proprio) => {
      montar(loja(A, "loja-a", proprio, null));
      expect(Object.keys(await signShopAssetPaths([proprio]))).toEqual([proprio]);
    },
  );
});
