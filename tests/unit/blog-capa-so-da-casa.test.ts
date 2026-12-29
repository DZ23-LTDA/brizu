import { beforeEach, expect, it, vi } from "vitest";
import { MARCA } from "@/lib/infra/marca";

/* A capa do blog pela API: só imagem do site ou do nosso Storage, com recusa clara. */
const gravar = vi.hoisted(() => vi.fn());
const gravado = vi.hoisted(() => vi.fn());
vi.mock("@/lib/conteudo/blog.server", () => ({ updateAdminPost: gravar, getAdminPost: gravado }));
vi.mock("@/lib/conta/auth-api.server", async (original) => ({
  ...(await original<object>()),
  requireApiAuth: async () => ({}),
  assertPlatformAdmin: async () => undefined,
}));
import { Route } from "@/routes/api/admin/blog/$id";

type Patch = (c: { request: Request; params: { id: string } }) => Promise<Response>;
const { PATCH } = (Route.options.server as unknown as { handlers: { PATCH: Patch } }).handlers;
const mandar = (corpo: object) =>
  PATCH({
    request: new Request("https://site.invalid/", { method: "PATCH", body: JSON.stringify(corpo) }),
    params: { id: "p1" },
  });

beforeEach(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://projeto.supabase.invalid");
  gravar.mockReset().mockResolvedValue({ id: "p1" });
  gravado.mockReset().mockResolvedValue({ cover_url: null, content_md: "" });
});

it.each([
  "https://outro-site.invalid/capa.jpg",
  "https://projeto.supabase.invalid.outro.invalid/capa.jpg",
  "javascript:alert(1)",
  "data:image/png;base64,AAAA",
])("%s: recusa clara, nada é gravado", async (cover_url) => {
  const r = await mandar({ cover_url, title: "Um título válido" });
  expect(r.status).toBe(400);
  expect(await r.json()).toMatchObject({ error: { message: "image_must_be_uploaded_here" } });
  expect(gravar).not.toHaveBeenCalled();
});

it.each([
  "https://projeto.supabase.invalid/storage/v1/object/sign/blog-covers/a.webp?token=x",
  `${MARCA.origem}/capa.webp`,
  null,
])("%s: é gravada", async (cover_url) => {
  expect((await mandar({ cover_url })).status).toBe(200);
  expect(gravar).toHaveBeenCalledWith("p1", { cover_url });
});

it("edição sem capa continua como era", async () => {
  expect((await mandar({ title: "Um título válido" })).status).toBe(200);
});

it("imagem de outro site dentro do texto também é recusada", async () => {
  const content_md = "Texto\n\n![x](https://outro-site.invalid/a.jpg)";
  expect((await mandar({ content_md })).status).toBe(400);
  expect(gravar).not.toHaveBeenCalled();
});

it("artigo antigo com imagem de fora continua podendo ter o texto editado", async () => {
  const antiga = "![x](https://outro-site.invalid/a.jpg)";
  gravado.mockResolvedValue({
    cover_url: "https://outro-site.invalid/capa.jpg",
    content_md: antiga,
  });
  const content_md = `${antiga}\n\nParágrafo novo.`;
  const cover_url = "https://outro-site.invalid/capa.jpg";
  expect((await mandar({ content_md, cover_url })).status).toBe(200);
  expect(gravar).toHaveBeenCalledWith("p1", { content_md, cover_url });
});
