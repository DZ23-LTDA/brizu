/**
 * Item 1.318: criar, editar e publicar artigo passa pelo servidor. A plataforma é conferida ANTES do banco, imagem de
 * outro site não entra, e publicar vai pela função do banco. A regra no banco está em tests/sql/blog-so-pelo-servidor.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  plataforma: vi.fn(),
  gravado: vi.fn(),
  gravacao: vi.fn(),
  inserir: vi.fn(),
  alterar: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: m.rpc,
    from: () => {
      const gravar = { select: () => ({ single: m.gravacao }) };
      return {
        select: () => ({ eq: () => ({ maybeSingle: m.gravado }) }),
        insert: (linha: unknown) => (m.inserir(linha), gravar),
        update: (linha: unknown) => (m.alterar(linha), { eq: () => ({ ...gravar, error: null }) }),
      };
    },
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: m.plataforma }));

import { mudarPublicacaoDoPost, salvarPostDoBlog } from "@/lib/conteudo/blog-post.functions";

const ID = "8b1f7b52-6a3f-4f1c-9a57-1d1d0f6c1a11";
const context = { userId: "plataforma-1", claims: {} };
const artigo = {
  title: "Como organizar a agenda",
  slug: "agenda",
  excerpt: null,
  content_md: "Texto.",
  cover_url: "/capa.webp",
  og_image_url: null,
  category_id: null,
  author_name: null,
  status: "draft",
  seo_title: null,
  seo_description: null,
};
const chamar = (fn: unknown, data: object) =>
  (fn as (a: unknown) => Promise<{ id: string; falhas: string[] }>)({ data, context });
const DE_FORA = "https://outro-site.invalid/a.jpg";

beforeEach(() => {
  m.plataforma.mockReset().mockResolvedValue(undefined);
  m.gravado
    .mockReset()
    .mockResolvedValue({ data: { status: "draft", content_md: "" }, error: null });
  m.gravacao.mockReset().mockResolvedValue({ data: { id: ID }, error: null });
  m.rpc.mockReset().mockResolvedValue({ data: [{ ok: true, failures: [] }], error: null });
  m.inserir.mockReset();
  m.alterar.mockReset();
});

describe("artigo do blog pelo servidor", () => {
  it.each(["Forbidden: super_admin only", "mfa_required"])(
    "quem não é a plataforma (%s) não grava nem publica",
    async (recusa) => {
      m.plataforma.mockRejectedValue(new Error(recusa));
      await expect(chamar(salvarPostDoBlog, artigo)).rejects.toThrow(recusa);
      await expect(chamar(mudarPublicacaoDoPost, { id: ID, publicar: true })).rejects.toThrow(
        recusa,
      );
      expect(m.inserir).not.toHaveBeenCalled();
      expect(m.alterar).not.toHaveBeenCalled();
      expect(m.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["capa", { cover_url: DE_FORA }],
    ["compartilhamento", { og_image_url: DE_FORA }],
    ["texto", { content_md: `![x](${DE_FORA})` }],
    ["texto, por referência", { content_md: `![x][a]\n\n[a]: ${DE_FORA}` }],
  ])("imagem de outro site na %s não é gravada", async (_onde, campo) => {
    for (const id of [undefined, ID]) {
      await expect(chamar(salvarPostDoBlog, { ...artigo, ...campo, id })).rejects.toThrow(
        "outro site",
      );
    }
    expect(m.inserir).not.toHaveBeenCalled();
    expect(m.alterar).not.toHaveBeenCalled();
  });

  it("criar publicado grava como rascunho e publica pela função do banco", async () => {
    expect(await chamar(salvarPostDoBlog, { ...artigo, status: "published" })).toEqual({
      id: ID,
      falhas: [],
    });
    expect(m.inserir).toHaveBeenCalledWith(
      expect.objectContaining({ status: "draft", author_id: "plataforma-1", reading_minutes: 1 }),
    );
    expect(m.rpc).toHaveBeenCalledWith("dz23_publish_blog_post", { _post_id: ID });
  });

  it("o que falta para publicar volta para a tela", async () => {
    m.rpc.mockResolvedValue({ data: [{ ok: false, failures: ["category_missing"] }], error: null });
    const r = await chamar(salvarPostDoBlog, { ...artigo, id: ID, status: "published" });
    expect(r.falhas).toEqual(["category_missing"]);
  });

  it("editar um publicado não mexe na situação nem no relógio", async () => {
    m.gravado.mockResolvedValue({ data: { status: "published", content_md: "" }, error: null });
    await chamar(salvarPostDoBlog, { ...artigo, id: ID, status: "published" });
    const linha = m.alterar.mock.calls[0]![0] as Record<string, unknown>;
    expect(linha).not.toHaveProperty("status");
    expect(linha).not.toHaveProperty("published_at");
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("publicado que ficaria incompleto: nada é salvo, e a mensagem diz o que falta", async () => {
    m.gravado.mockResolvedValue({ data: { status: "published", content_md: "" }, error: null });
    m.gravacao.mockResolvedValue({
      data: null,
      error: { code: "23514", message: "blog_quality_gate_failed:body_too_short" },
    });
    await expect(
      chamar(salvarPostDoBlog, { ...artigo, id: ID, status: "published" }),
    ).rejects.toThrow("Nada foi salvo. Falta: texto com 400 letras ou mais.");
  });

  it("agendar por dia grava rascunho e pede ao banco as 8h de Brasília daquele dia", async () => {
    await chamar(salvarPostDoBlog, {
      ...artigo,
      status: "scheduled",
      agendar_para: "2999-01-10",
    });
    expect(m.inserir).toHaveBeenCalledWith(expect.objectContaining({ status: "draft" }));
    expect(m.rpc).toHaveBeenCalledWith("dz23_publish_blog_post", {
      _post_id: ID,
      _publish_at: "2999-01-10T11:00:00.000Z",
    });
  });

  it.each([
    ["sem dia", { status: "scheduled" }, "draft", "Escolha o dia"],
    ["dia que passou", { status: "scheduled", agendar_para: "2020-01-10" }, "draft", "8h"],
    ["já no ar", { status: "scheduled", agendar_para: "2999-01-10" }, "published", "despublique"],
  ])("agendar %s não grava", async (_caso, campo, antes, recusa) => {
    m.gravado.mockResolvedValue({ data: { status: antes, content_md: "" }, error: null });
    await expect(chamar(salvarPostDoBlog, { ...artigo, ...campo, id: ID })).rejects.toThrow(recusa);
    expect(m.alterar).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("agendado com hora continua como está quando o dia não muda", async () => {
    m.gravado.mockResolvedValue({ data: { status: "scheduled", content_md: "" }, error: null });
    await chamar(salvarPostDoBlog, { ...artigo, id: ID, status: "scheduled" });
    expect(m.alterar.mock.calls[0]![0]).not.toHaveProperty("scheduled_for");
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
