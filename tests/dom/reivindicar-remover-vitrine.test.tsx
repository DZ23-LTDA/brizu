import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProviderContext } from "@/components/theme-context";

/*
 * R086: /reivindicar/<slug> e /remover/<slug> abrem a partir da página da loja
 * (botões do perfil não reivindicado). São vitrine isolada: cabeçalho com a
 * identidade da loja, rodapé mínimo, nenhum link para o diretório ou outra loja,
 * inclusive na tela de "não encontrado".
 */
const dados = vi.hoisted(() => ({ loader: {} as Record<string, unknown> }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useLoaderData: () => dados.loader,
  }),
  useNavigate: () => () => {},
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: () => () => null };
    return b;
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
// as telas só montam aqui: nenhuma chamada ao servidor é feita
vi.mock("@/lib/loja/barber-catalog.server", () => ({
  getBarberClaimProfile: vi.fn(),
  requestBarberProfileClaim: vi.fn(),
}));
vi.mock("@/lib/marketplace/remocao.functions", () => ({
  perfilParaRemocao: vi.fn(),
  pedirRemocaoDoCatalogo: vi.fn(),
}));

type Opcoes = { component: ComponentType; notFoundComponent: ComponentType };

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const rotas = {
  reivindicar: await import("@/routes/reivindicar.$slug"),
  remover: await import("@/routes/remover.$slug"),
};

async function opcoesDe(rota: "reivindicar" | "remover"): Promise<Opcoes> {
  const mod = rotas[rota];
  return (mod.Route as unknown as { options: Opcoes }).options;
}

function montar(Tela: ComponentType) {
  return render(
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      <Tela />
    </ThemeProviderContext.Provider>,
  );
}

const DIRETORIO = /sou-cliente|buscar|saloes|^\/$|^\/(planos|funcionalidades|blog|contato)\b/;
function hrefs(): string[] {
  return [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
}
function semDiretorio() {
  const links = hrefs();
  for (const h of links) expect(h, `link para o diretório: ${h}`).not.toMatch(DIRETORIO);
  expect(links).toEqual(expect.arrayContaining(["/termos", "/politica"]));
  expect(screen.getByText(/Agendamento por/)).toBeTruthy();
}

beforeEach(() => {
  dados.loader = {};
});

describe("vitrine isolada no /reivindicar/<slug>", () => {
  it("perfil publicado: cabeçalho com a loja e o nome de volta à página dela", async () => {
    dados.loader = {
      slug: "barbearia-do-ze",
      name: "Barbearia do Zé",
      claim_state: "UNCLAIMED",
      pre_registration_id: "00000000-0000-4000-8000-000000000001",
      published: true,
    };
    montar((await opcoesDe("reivindicar")).component);
    const cabecalho = screen.getByRole("banner");
    expect(cabecalho.textContent).toContain("Barbearia do Zé");
    expect(cabecalho.querySelector("a")?.getAttribute("href")).toBe("/barbearia-do-ze");
    expect(hrefs()).toContain("/remover/barbearia-do-ze");
    semDiretorio();
  }, 180_000);

  it("perfil não publicado: mostra o nome, mas não vira link para uma página que não existe", async () => {
    dados.loader = {
      slug: "oculta",
      name: "Loja Oculta",
      claim_state: "UNCLAIMED",
      pre_registration_id: "00000000-0000-4000-8000-000000000002",
      published: false,
    };
    montar((await opcoesDe("reivindicar")).component);
    const cabecalho = screen.getByRole("banner");
    expect(cabecalho.textContent).toContain("Loja Oculta");
    expect(cabecalho.querySelector('a[href="/oculta"]')).toBeNull();
    expect(hrefs()).not.toContain("/remover/oculta");
    semDiretorio();
  });

  it("não encontrado: sem cabeçalho do diretório, só o rodapé mínimo", async () => {
    montar((await opcoesDe("reivindicar")).notFoundComponent);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/indisponível/);
    expect(screen.queryByRole("banner")).toBeNull();
    semDiretorio();
  });
});

describe("vitrine isolada no /remover/<slug>", () => {
  it("cabeçalho com a loja, link de volta e o convite para reivindicar", async () => {
    dados.loader = { slug: "salao-da-ana", name: "Salão da Ana" };
    montar((await opcoesDe("remover")).component);
    const cabecalho = screen.getByRole("banner");
    expect(cabecalho.textContent).toContain("Salão da Ana");
    expect(cabecalho.querySelector("a")?.getAttribute("href")).toBe("/salao-da-ana");
    expect(hrefs()).toContain("/reivindicar/salao-da-ana");
    semDiretorio();
  });

  it("não encontrado: sem cabeçalho do diretório, só o rodapé mínimo", async () => {
    montar((await opcoesDe("remover")).notFoundComponent);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/não encontrado/);
    expect(screen.queryByRole("banner")).toBeNull();
    semDiretorio();
  });
});
