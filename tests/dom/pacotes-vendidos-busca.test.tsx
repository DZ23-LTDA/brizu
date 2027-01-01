// @vitest-environment jsdom
// Vender pacote: o cliente se escolhe por BUSCA no servidor. A lista inteira num só pedido era cortada
// em 1.000 linhas e escondia quem está no fim do alfabeto (R63 lote 2, item 9).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mundo = vi.hoisted(() => ({
  componentes: [] as Array<() => ReactNode>,
  // 1.500 clientes por ordem de nome; o "servidor" corta em 1.000 como o PostgREST
  clientes: [] as Array<{ id: string; name: string; phone: string | null }>,
  filtros: [] as Array<[string, string, string]>,
  limites: [] as number[],
  falha: false,
  purchase: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: { component: () => ReactNode }) => {
    mundo.componentes.push(o.component);
    return o;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a" }, shopId: "shop-a", loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackages: () => Promise.resolve([]),
  lerVendaDePacotes: () =>
    Promise.resolve({
      recepcao_vende: true,
      pode_mudar: false,
      pode_vender: true,
      preco_livre: true,
      pacotes: [
        { id: "pkg-1", name: "10 cortes", total_sessions: 10, price_cents: 50000, a_venda: true },
      ],
    }),
  definirRecepcaoVendePacote: vi.fn(),
  purchaseClientPackage: (a: unknown) => mundo.purchase(a),
  consumePackageSession: vi.fn(),
  listSessionOptions: vi.fn(),
}));
// 3661: a busca de cliente passa por brizu_lista_de_clientes (o servidor filtra por nome ou
// telefone e pagina pelo _tamanho; o contato saiu da leitura direta da tabela)
const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      if (nome !== "brizu_lista_de_clientes") return Promise.resolve({ data: null, error: null });
      const a = (args ?? {}) as { _busca?: string | null; _tamanho?: number | null };
      const tamanho = a._tamanho ?? 50;
      mundo.limites.push(tamanho);
      if (mundo.falha) return Promise.reject(new Error("rede"));
      const termo = (a._busca ?? "").trim();
      let linhas = mundo.clientes;
      if (termo) {
        const fone = /^[0-9\s()+.-]+$/.test(termo) && /[0-9].*[0-9]/.test(termo);
        if (fone) {
          const digitos = termo.replace(/\D/g, "");
          mundo.filtros.push(["phone", "like", `%${digitos}%`]);
          linhas = linhas.filter((c) => (c.phone ?? "").includes(digitos));
        } else {
          mundo.filtros.push(["name", "imatch", termo]);
          const alvo = semAcento(termo);
          linhas = linhas.filter((c) => semAcento(c.name).includes(alvo));
        }
      }
      const fichas = linhas
        .slice(0, tamanho)
        .map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
      return Promise.resolve({
        data: { fichas, proximo: null, total: linhas.length },
        error: null,
      });
    },
  },
}));

await import("@/routes/_authenticated/admin/pacotes-vendidos");
const Pacotes = () => mundo.componentes[0]!();

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  mundo.falha = false;
  mundo.filtros = [];
  mundo.limites = [];
  mundo.clientes = Array.from({ length: 1500 }, (_, i) => ({
    id: `cli-${i + 1}`,
    name: i === 1199 ? "Zélia Final do Alfabeto" : `Cliente ${String(i + 1).padStart(4, "0")}`,
    phone: null,
  }));
  mundo.purchase.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

async function abrir() {
  render(<Pacotes />);
  fireEvent.click(await screen.findByRole("button", { name: /vender pacote/i }));
  return await screen.findByRole("dialog");
}

describe("vender pacote: escolha do cliente por busca", () => {
  it("nunca lê a lista inteira: pede só uma página curta (20 + 1 para saber se há mais)", async () => {
    const dialogo = await abrir();
    await within(dialogo).findByText("Cliente 0001");
    expect(Math.max(...mundo.limites)).toBeLessThanOrEqual(21);
    expect(within(dialogo).getAllByRole("option").length).toBeLessThanOrEqual(20);
    // com mais clientes que a lista mostra, a tela diz para continuar digitando
    expect(within(dialogo).getByText(/continue digitando/i)).toBeTruthy();
  });

  it("quem está depois do cliente 1.000 é achado digitando o nome e pode ser escolhido", async () => {
    const dialogo = await abrir();
    await within(dialogo).findByText("Cliente 0001");
    expect(within(dialogo).queryByText("Zélia Final do Alfabeto")).toBeNull();
    fireEvent.change(within(dialogo).getByPlaceholderText(/buscar por nome ou telefone/i), {
      target: { value: "Zélia" },
    });
    fireEvent.click(await within(dialogo).findByText("Zélia Final do Alfabeto"));
    expect(within(dialogo).getByText(/Escolhido:/).textContent).toContain(
      "Zélia Final do Alfabeto",
    );
    // a busca vai ao servidor com filtro (nada de filtrar a lista no navegador)
    expect(mundo.filtros.length).toBeGreaterThan(0);
  });

  it("a busca falhou (erro ou sem rede): avisa e oferece tentar de novo, sem fingir lista vazia", async () => {
    mundo.falha = true;
    const dialogo = await abrir();
    expect((await within(dialogo).findByRole("alert")).textContent).toContain(
      "Não foi possível buscar os clientes.",
    );
    mundo.falha = false;
    fireEvent.click(within(dialogo).getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(within(dialogo).queryByRole("alert")).toBeNull());
    expect(await within(dialogo).findByText("Cliente 0001")).toBeTruthy();
  });

  it("loja sem nenhum cliente: diz isso", async () => {
    mundo.clientes = [];
    const dialogo = await abrir();
    expect(await within(dialogo).findByText("Nenhum cliente cadastrado.")).toBeTruthy();
  });
});
