import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CobrancaDaLoja } from "@/lib/financeiro/billing/cartao-e-faturas";

/**
 * Minha Assinatura: "Próxima cobrança" mostra o vencimento REAL do plano. A lista de colunas do hook da loja não
 * traz plan_expires_at (use-current-shop.ts), então a tela lia sempre vazio e dizia "N/A": a dona não via quando o
 * plano vence, na tela feita para isso. Aqui a loja NÃO traz a coluna (como o hook real) e o banco simulado sim.
 */
const mocks = vi.hoisted(() => ({
  vencimento: "2026-12-25T18:00:00Z" as string | null,
  vencimentoErro: false,
  cobranca: { situacao: "sem_cadastro", origem: "manual" } as CobrancaDaLoja,
  fuso: "America/Sao_Paulo",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    // o que o hook real entrega: SEM plan_expires_at
    shop: { id: "loja-1", plan: "pro", plan_status: "active", timezone: mocks.fuso },
    shopId: "loja-1",
    loading: false,
    error: null,
  }),
}));
vi.mock("@/components/app-nativo/aviso-planos-no-app", () => ({ AvisoPlanosNoApp: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/financeiro/billing/cartao-e-faturas.functions", () => ({
  cobrancaDaLoja: () => Promise.resolve(mocks.cobranca),
}));
vi.mock("@/lib/financeiro/billing/cobrancas-do-plano.functions", () => ({
  cobrancasDoPlano: () => Promise.resolve({ situacao: "ok", cobrancas: [] }),
}));
vi.mock("@/hooks/use-estado-do-plano", () => ({
  useEstadoDoPlano: () => ({ tier: "pro", access: "FULL" }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      const resposta = () => {
        if (tabela === "shops")
          return mocks.vencimentoErro
            ? { data: null, error: { message: "falhou" } }
            : { data: { plan_expires_at: mocks.vencimento }, error: null };
        if (tabela === "pix_charges") return { data: [], error: null };
        return { data: null, error: null };
      };
      q.maybeSingle = () => Promise.resolve(resposta());
      q.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(resposta()).then(ok, ko);
      return q;
    },
  },
}));

beforeEach(() => {
  mocks.vencimento = "2026-12-25T18:00:00Z";
  mocks.vencimentoErro = false;
  mocks.cobranca = { situacao: "sem_cadastro", origem: "manual" };
  mocks.fuso = "America/Sao_Paulo";
});
afterEach(cleanup);

/**
 * A tela é carregada UMA vez, aqui no topo (depois dos vi.mock, que o vitest sobe para antes dos imports). O
 * primeiro import da rota é frio (ícones, date-fns e a locale ptBR): leva ~5 s sozinho e, com a suíte inteira em
 * paralelo, passava dos 15 s do teste. Dentro do primeiro `it` ele comia o prazo de quem só quer ver o vencimento.
 * Aqui fora é preparação do arquivo (o vitest não aplica o prazo de teste a ela: medido, 51 s sob carga sem estourar),
 * e cada `it` cobra só o que a tela faz.
 */
const { Route } = (await import("@/routes/_authenticated/admin/assinaturas")) as unknown as {
  Route: { options: { component: () => ReactNode } };
};
const Pagina = Route.options.component;

async function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
  const rotulo = await screen.findByText("Próxima cobrança");
  const cartao = rotulo.closest("div")?.parentElement as HTMLElement;
  // o cartão mostra um esqueleto enquanto o vencimento carrega: espera o valor final
  await waitFor(() => expect(cartao.querySelector(".animate-pulse")).toBeNull(), { timeout: 4000 });
  return cartao.textContent ?? "";
}

describe("Minha Assinatura: próxima cobrança", () => {
  it("mostra o vencimento que está no banco, mesmo com a loja sem a coluna", async () => {
    expect(await abrir()).toContain("25 de dezembro, 2026");
  });

  it("o dia é o da LOJA, não o do navegador: 22:00 de São Paulo (01:00 UTC do dia seguinte) é 25/12", async () => {
    mocks.vencimento = "2026-12-26T01:00:00Z";
    expect(await abrir()).toContain("25 de dezembro, 2026");
  });

  it("sem vencimento no banco, N/A (nunca uma data inventada)", async () => {
    mocks.vencimento = null;
    const texto = await abrir();
    expect(texto).toContain("N/A");
    expect(texto).not.toMatch(/\d{4}/);
  });

  it("leitura do vencimento falhando: N/A, e a tela abre", async () => {
    mocks.vencimentoErro = true;
    expect(await abrir()).toContain("N/A");
  });

  it("loja de Manaus: 23:30 de 24/12 lá (00:30 de 25/12 em Brasília) vence dia 24", async () => {
    mocks.vencimento = "2026-12-25T03:30:00Z";
    mocks.fuso = "America/Manaus";
    expect(await abrir()).toContain("24 de dezembro, 2026");
  });
});

describe("Minha Assinatura: cartão e faturas", () => {
  it("pagando: abre o cartão e as faturas, permite cancelar e promete a renovação", async () => {
    mocks.cobranca = { situacao: "com_cadastro", assinatura: "active", cancelaNoFim: false };
    await abrir();
    expect(await screen.findByRole("button", { name: "Abrir cartão e faturas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar Assinatura" })).toBeTruthy();
    expect(screen.getByText(/será renovada automaticamente/)).toBeTruthy();
  });

  it("cancelamento marcado: não promete renovação nem oferece cancelar de novo", async () => {
    mocks.cobranca = { situacao: "com_cadastro", assinatura: "active", cancelaNoFim: true };
    await abrir();
    expect(await screen.findByRole("button", { name: "Abrir cartão e faturas" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancelar Assinatura" })).toBeNull();
    expect(screen.queryByText(/será renovada automaticamente/)).toBeNull();
  });

  it("plano liberado pela equipe: explica, sem botão do provedor", async () => {
    await abrir();
    expect(await screen.findByText(/liberado pela equipe do Brizu/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Abrir cartão e faturas" })).toBeNull();
  });
});
