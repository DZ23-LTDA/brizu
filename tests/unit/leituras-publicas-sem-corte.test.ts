import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A API corta cada resposta em PGRST_DB_MAX_ROWS linhas, sem avisar. O banco de mentira faz o mesmo, com
 * um teto menor que a página pedida: quem para na página curta perde o resto.
 */
type Linha = { source_kind: string; profile_id: string; slug: string; name: string };
const banco = vi.hoisted(() => ({
  linhas: [] as unknown[],
  teto: 400,
  falharNaPagina: 0,
  paginas: 0,
}));

vi.mock("@/integrations/supabase/client", () => {
  const from = () => {
    let pedido = Infinity;
    let filtro = "";
    const consulta = {
      select: () => consulta,
      eq: () => consulta,
      not: () => consulta,
      order: () => consulta,
      limit: (n: number) => ((pedido = n), consulta),
      or: (f: string) => ((filtro = f), consulta),
      then: (resolver: (r: unknown) => unknown) => {
        banco.paginas++;
        if (banco.paginas === banco.falharNaPagina) {
          return resolver({ data: null, error: { message: "zzsegredo" } });
        }
        const cursor =
          /^source_kind\.gt\.(.+),and\(source_kind\.eq\.\1,profile_id\.gt\.(.+)\)$/.exec(filtro);
        const depois = (banco.linhas as Linha[]).filter(
          (l) =>
            !cursor ||
            l.source_kind > cursor[1]! ||
            (l.source_kind === cursor[1] && l.profile_id > cursor[2]!),
        );
        return resolver({ data: depois.slice(0, Math.min(pedido, banco.teto)), error: null });
      },
    };
    return consulta;
  };
  return { supabase: { from } };
});

import { empresasPublicadas } from "@/routes/llms-full[.]txt";
import { Route as SitemapAntigo } from "@/routes/api/public/sitemap.xml";

const empresa = (origem: string, n: number): Linha => ({
  source_kind: origem,
  profile_id: `id-${String(n).padStart(6, "0")}`,
  slug: `${origem.toLowerCase()}-${n}`,
  name: `Empresa ${n}`,
});

describe("llms-full.txt: a lista de empresas vem inteira", () => {
  beforeEach(() => {
    banco.paginas = 0;
    banco.falharNaPagina = 0;
    banco.linhas = [
      ...Array.from({ length: 700 }, (_, n) => empresa("PRE_REGISTRATION", n)),
      ...Array.from({ length: 550 }, (_, n) => empresa("SHOP", n)),
    ];
  });

  it("com o teto da API menor que a página, lê todas, uma vez cada", async () => {
    const lidas = await empresasPublicadas();
    expect(lidas).toHaveLength(1250);
    expect(new Set(lidas.map((e) => e.slug)).size).toBe(1250);
    // 400 + 400 + 400 + 50 e a vazia, que é o fim
    expect(banco.paginas).toBe(5);
  });

  it("falha no meio derruba a leitura: nunca lista pela metade, nem o texto do banco", async () => {
    banco.falharNaPagina = 3;
    await expect(empresasPublicadas()).rejects.toThrow(/^llms_full_consulta_falhou$/);
  });

  it("linha sem chave que sirva de cursor é falha", async () => {
    banco.linhas = [{ ...empresa("SHOP", 1), profile_id: "a,b" }];
    await expect(empresasPublicadas()).rejects.toThrow(/^llms_full_sem_chave$/);
  });
});

describe("endereço antigo do mapa do site", () => {
  it("redireciona para sempre para /sitemap.xml", async () => {
    const { handlers } = SitemapAntigo.options.server as unknown as {
      handlers: { GET: () => Response };
    };
    const resposta = handlers.GET();
    expect(resposta.status).toBe(301);
    expect(resposta.headers.get("Location")).toBe("/sitemap.xml");
    expect(await resposta.text()).toBe("");
  });
});
