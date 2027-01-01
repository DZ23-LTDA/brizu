import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProviderContext } from "@/components/theme-context";
import {
  guardarLojaDoPagamento,
  guardarToken,
  lerLojaDoPagamento,
  lerToken,
} from "@/lib/financeiro/pagamento-agendamento";

/*
 * Vitrine isolada (G1) na tela de pagamento, com a sessão de verdade: dois
 * agendamentos de lojas diferentes na mesma aba. A URL de cada um consulta só o
 * token dele e mostra só a loja dele; sem ?p, nenhum agendamento e nenhuma loja.
 */
const busca = vi.hoisted(() => ({ valor: {} as Record<string, string | undefined> }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => busca.valor,
  }),
  Link: ({ children, params }: { children?: ReactNode; params?: { slug?: string } }) => (
    <a href={params?.slug ? `/${params.slug}` : "#"}>{children}</a>
  ),
}));

const api = vi.hoisted(() => ({ consultar: vi.fn(), pedir: vi.fn() }));
// G6, item 8: a tela consulta situação e prazo da reserva juntos, pelo mesmo token
vi.mock("@/lib/financeiro/reserva-do-pagamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/reserva-do-pagamento")>()),
  consultarPagamentoEReserva: async (t: string) => ({
    situacao: await api.consultar(t),
    reservadoAte: null,
  }),
}));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  consultarPagamento: (t: string) => api.consultar(t),
  pedirPagamento: (t: string) => api.pedir(t),
}));

const assign = vi.fn();
const CHAVE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAVE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const mod = await import("@/routes/agendamento.pagamento");
const Pagina = (mod.Route as unknown as { options: { component: ComponentType } }).options
  .component;

async function montar() {
  render(
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      <Pagina />
    </ThemeProviderContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  busca.valor = {};
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
  // agendamento A (loja A) e, depois, agendamento B (loja B) na mesma aba
  guardarToken("token-a", CHAVE_A);
  guardarLojaDoPagamento({ slug: "loja-a", nome: "Loja A" }, "token-a", CHAVE_A);
  guardarToken("token-b", CHAVE_B);
  guardarLojaDoPagamento({ slug: "loja-b", nome: "Loja B" }, "token-b", CHAVE_B);
});

afterEach(() => sessionStorage.clear());

describe("tela de pagamento na vitrine isolada", () => {
  it("URL de A depois de abrir B: consulta o token de A e mostra só a Loja A", async () => {
    busca.valor = { status: "pendente", p: CHAVE_A };
    api.consultar.mockResolvedValue("pendente");
    await montar();
    expect(await screen.findByRole("link", { name: "Voltar para Loja A" })).toHaveProperty(
      "pathname",
      "/loja-a",
    );
    expect(api.consultar).toHaveBeenCalledWith("token-a");
    expect(api.consultar).not.toHaveBeenCalledWith("token-b");
    expect(screen.queryByText(/Loja B/)).toBeNull();
    const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    for (const h of hrefs) expect(h).not.toMatch(/sou-cliente|buscar|saloes|loja-b/);
  }, 180_000);

  it("URL sem ?p: não consulta agendamento nenhum e não mostra loja nenhuma", async () => {
    busca.valor = { status: "ok" };
    await montar();
    expect(await screen.findByText("Abra o pagamento pelo mesmo navegador")).toBeTruthy();
    expect(api.consultar).not.toHaveBeenCalled();
    expect(screen.queryByText(/Loja A|Loja B/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Voltar para/ })).toBeNull();
  }, 180_000);

  it("'Tentar pagar de novo' em A: o pagamento novo fica com o token e a loja de A", async () => {
    busca.valor = { status: "cancelado", p: CHAVE_A };
    api.consultar.mockResolvedValue("pendente");
    api.pedir.mockResolvedValue({
      tipo: "checkout",
      url: "https://checkout.stripe.com/c/pay/cs_a2",
      pagamentoId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      valorCentavos: 100,
    });
    await montar();
    await screen.findByRole("link", { name: "Voltar para Loja A" });
    fireEvent.click(await screen.findByRole("button", { name: /tentar pagar de novo/i }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_a2"),
    );
    expect(api.pedir).toHaveBeenCalledWith("token-a");
    // a volta da Stripe (?p=<novo>) acha o token e a loja de A
    expect(lerToken("cccccccc-cccc-4ccc-8ccc-cccccccccccc")).toBe("token-a");
    expect(lerLojaDoPagamento({ pagamentoId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" })).toEqual({
      slug: "loja-a",
      nome: "Loja A",
    });
  }, 180_000);
});
