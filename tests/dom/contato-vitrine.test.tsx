import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProviderContext } from "@/components/theme-context";
import { buscaDoContato } from "@/lib/comum/buscas-das-rotas";

/*
 * R086: o link "Solicitar correção ou remoção" da página da loja abre o /contato com
 * ?loja=<slug>. Com loja publicada, cabeçalho da vitrine dessa loja e rodapé mínimo;
 * sem loja (ou loja que não existe, ou leitura que falha), a página de sempre.
 */
const estado = vi.hoisted(() => ({
  busca: {} as Record<string, unknown>,
  dados: { loja: null } as { loja: { slug: string; nome: string } | null },
  identidade: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => estado.busca,
    useLoaderData: () => estado.dados,
  }),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({
  getIdentidadeDaLojaPublicada: (a: unknown) => estado.identidade(a),
}));
// o cabeçalho e o rodapé do site precisam do roteador; aqui basta saber se aparecem
vi.mock("@/components/public/public-header", () => ({
  PublicHeader: () => (
    <header data-testid="cabecalho-do-site">
      <a href="/sou-cliente">Estabelecimentos</a>
    </header>
  ),
}));
vi.mock("@/components/public/public-footer", () => ({
  PublicFooter: () => <footer data-testid="rodape-do-site" />,
}));

type Opcoes = {
  component: ComponentType;
  loader: (ctx: { deps: { loja?: string } }) => Promise<{ loja: unknown }>;
  loaderDeps: (ctx: { search: Record<string, unknown> }) => { loja?: string };
};

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const mod = await import("@/routes/contato");

async function opcoes(): Promise<Opcoes> {
  return (mod.Route as unknown as { options: Opcoes }).options;
}

async function montar() {
  const Pagina = (await opcoes()).component;
  return render(
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      <Pagina />
    </ThemeProviderContext.Provider>,
  );
}

const hrefs = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");

beforeEach(() => {
  estado.busca = {};
  estado.dados = { loja: null };
  estado.identidade.mockReset();
});

describe("/contato aberto da página da loja", () => {
  it("com loja publicada: cabeçalho da vitrine, rodapé mínimo e nada do diretório", async () => {
    estado.busca = { assunto: "Correção ou remoção: salao-da-ana", loja: "salao-da-ana" };
    estado.dados = { loja: { slug: "salao-da-ana", nome: "Salão da Ana" } };
    await montar();
    const cabecalho = screen.getByRole("banner");
    expect(cabecalho.textContent).toContain("Salão da Ana");
    expect(cabecalho.querySelector("a")?.getAttribute("href")).toBe("/salao-da-ana");
    expect(screen.queryByTestId("cabecalho-do-site")).toBeNull();
    expect(screen.queryByTestId("rodape-do-site")).toBeNull();
    expect(screen.getByText(/Agendamento por/)).toBeTruthy();
    for (const h of hrefs()) expect(h).not.toMatch(/sou-cliente|buscar|saloes/);
    // o assunto continua indo junto
    expect(screen.getByText("Correção ou remoção: salao-da-ana")).toBeTruthy();
  }, 180_000);

  it("sem loja: a página de sempre, com o cabeçalho e o rodapé do site", async () => {
    await montar();
    expect(screen.getByTestId("cabecalho-do-site")).toBeTruthy();
    expect(screen.getByTestId("rodape-do-site")).toBeTruthy();
    expect(screen.queryByText(/Agendamento por/)).toBeNull();
  });
});

describe("leitura da loja no /contato", () => {
  it("sem ?loja não consulta nada", async () => {
    const { loader, loaderDeps } = await opcoes();
    expect(loaderDeps({ search: {} })).toEqual({ loja: undefined });
    expect(await loader({ deps: {} })).toEqual({ loja: null });
    expect(estado.identidade).not.toHaveBeenCalled();
  });

  it("loja publicada: devolve só nome e endereço", async () => {
    estado.identidade.mockResolvedValue({ slug: "salao-da-ana", nome: "Salão da Ana" });
    const { loader } = await opcoes();
    expect(await loader({ deps: { loja: "salao-da-ana" } })).toEqual({
      loja: { slug: "salao-da-ana", nome: "Salão da Ana" },
    });
    expect(estado.identidade).toHaveBeenCalledWith({ data: { slug: "salao-da-ana" } });
  });

  it("loja inexistente ou leitura que falha: página de sempre, sem erro", async () => {
    const { loader } = await opcoes();
    estado.identidade.mockResolvedValue(null);
    expect(await loader({ deps: { loja: "nao-existe" } })).toEqual({ loja: null });
    estado.identidade.mockRejectedValue(new Error("catalog_profile_failed"));
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loader({ deps: { loja: "qualquer" } })).toEqual({ loja: null });
    erro.mockRestore();
  });

  it("?loja fora do formato vira ausente, sem quebrar a busca", () => {
    expect(buscaDoContato.parse({ loja: "salao-da-ana" })).toEqual({ loja: "salao-da-ana" });
    for (const ruim of ["//evil.com", "../admin", "Loja", "a".repeat(161), "", 3, ["x"]])
      expect(buscaDoContato.parse({ loja: ruim })).toEqual({ loja: undefined });
    expect(buscaDoContato.parse({ assunto: "x" })).toEqual({ assunto: "x" });
  });
});
