/** Item 1.318: um só caminho para publicar (a função do banco), e a capa tem de ser nossa, como a tela exige. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), capa: vi.fn(), agendados: vi.fn(), marca: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: m.rpc,
    from: () => ({
      update: (linha: unknown) => ({
        eq: () => ({
          eq: (coluna: string, valor: string) => ({ neq: () => m.marca(linha, coluna, valor) }),
        }),
      }),
      select: () => ({
        eq: (coluna: string) =>
          coluna === "id"
            ? { maybeSingle: m.capa }
            : { not: () => ({ lte: () => ({ limit: m.agendados }) }) },
      }),
    }),
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import {
  horaQueARotinaCumpre,
  instanteDoDia,
  primeiroDiaPossivel,
} from "@/lib/conteudo/agendamento-do-post";
import { publishScheduledPosts } from "@/lib/conteudo/blog.server";
import { publicarNoBanco } from "@/lib/conteudo/publicar-post.server";
import { avisoDoQueFalta, motivoDaFalha } from "@/lib/conteudo/texto-do-post";

const publicou = { data: [{ ok: true, failures: [] }], error: null };

beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue(publicou);
  m.capa.mockReset().mockResolvedValue({ data: { cover_url: "/capa.webp" }, error: null });
  m.agendados.mockReset();
  m.marca.mockReset().mockResolvedValue({ error: null });
});

describe("publicar artigo", () => {
  it("capa de outro site não publica, e o banco nem é chamado", async () => {
    m.capa.mockResolvedValue({
      data: { cover_url: "https://outro-site.invalid/a.jpg" },
      error: null,
    });
    expect(await publicarNoBanco("p1")).toEqual(["BLOG_IMAGE_PROVIDER_REQUIRED"]);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.marca).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        scheduled_for: null,
        failure_reason: "quality_gate:BLOG_IMAGE_PROVIDER_REQUIRED",
      }),
      "cover_url",
      "https://outro-site.invalid/a.jpg",
    );
  });

  it("os agendados saem pela função do banco, e só o que saiu é contado", async () => {
    m.agendados.mockResolvedValue({ data: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    m.rpc
      .mockResolvedValueOnce(publicou)
      .mockResolvedValueOnce({ data: [{ ok: false, failures: ["body_too_short"] }], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "rede" } });
    const falhou = vi.fn();
    expect(await publishScheduledPosts(falhou)).toBe(1);
    // a recusa da régua fica no próprio artigo; a falha de gravação é da rotina
    expect(falhou).toHaveBeenCalledOnce();
    expect(m.rpc.mock.calls.map((c) => c[1])).toEqual([
      { _post_id: "a" },
      { _post_id: "b" },
      { _post_id: "c" },
    ]);
  });

  it("o motivo gravado vira o que a pessoa precisa fazer", () => {
    expect(motivoDaFalha("quality_gate:category_missing;body_too_short")).toBe(
      "Para publicar, falta: escolher a categoria; texto com 400 letras ou mais.",
    );
    expect(motivoDaFalha(null)).toBeNull();
  });

  it("rascunho da IA sem categoria e sem capa: a tela diz antes de alguém clicar", () => {
    const rascunho = {
      title: "Como organizar a agenda",
      slug: "agenda",
      excerpt: "Um resumo com mais de trinta letras, de verdade.",
      content_md: "texto corrido ".repeat(40),
      category_id: null,
      temCapa: false,
      seo_title: "Como organizar a agenda",
      seo_description: "Uma descrição para a busca com bem mais de cinquenta letras.",
    };
    expect(avisoDoQueFalta(rascunho)).toBe(
      "Para publicar, falta: escolher a categoria; enviar a capa.",
    );
    expect(avisoDoQueFalta({ ...rascunho, category_id: "c1", temCapa: true })).toBeNull();
  });

  it("hoje só pode ser escolhido antes das 8h de Brasília, que são 11:00 UTC o ano inteiro", () => {
    for (const mes of ["01", "07", "11"]) {
      expect(new Date(instanteDoDia(`2027-${mes}-15`)!).toISOString()).toBe(
        `2027-${mes}-15T11:00:00.000Z`,
      );
    }
    expect(primeiroDiaPossivel(Date.parse("2027-03-10T10:58:00Z"))).toBe("2027-03-10");
    expect(primeiroDiaPossivel(Date.parse("2027-03-10T11:00:00Z"))).toBe("2027-03-11");
    expect(primeiroDiaPossivel(Date.parse("2027-03-11T02:00:00Z"))).toBe("2027-03-11");
  });

  it("a lista dos agendados que não veio é erro, não é zero publicado", async () => {
    m.agendados.mockResolvedValue({ data: null, error: { message: "rede" } });
    await expect(publishScheduledPosts()).rejects.toThrow("scheduled_read_failed");
  });

  it("pela API, só se agenda para a hora em que a rotina passa", () => {
    const agora = Date.parse("2027-03-10T12:00:00Z");
    expect(horaQueARotinaCumpre("2027-03-12T11:00:00.000Z", agora)).toBe(true);
    expect(horaQueARotinaCumpre("2027-03-12T18:00:00.000Z", agora)).toBe(false);
    expect(horaQueARotinaCumpre("2027-03-10T09:00:00.000Z", agora)).toBe(true);
  });
});
