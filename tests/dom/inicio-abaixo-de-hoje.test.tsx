import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Início (A3b): o bloco "Hoje" cresce de um esqueleto para o tamanho real do dia; tudo que vem
// abaixo dele só entra depois que ele carregou, senão a página inteira desce junto (CLS 0,5 a
// 390 px). Os filhos pesados são dublês: o que importa aqui é QUANDO cada parte entra.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  hoje: { carregando: true, erro: false } as { carregando: boolean; erro: boolean },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes };
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/loja/primeiro-agendamento.functions", () => ({
  jaRecebeuAgendamentoDeCliente: () => Promise.resolve({ ja: true }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "u1", email: "dona@x.test" } }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: {
      id: "loja-a",
      timezone: "America/Sao_Paulo",
      name: "Loja A",
      marketplace_visible: false,
      plan_status: "active",
    },
    loading: false,
  }),
}));
vi.mock("@/hooks/use-role", () => ({ useRoles: () => ({ roles: [], loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], active: null, loading: false }),
}));
vi.mock("@/components/admin-nav-state", () => ({
  useFavorites: () => ({ favs: [], reorder: vi.fn() }),
}));
vi.mock("@/hooks/use-atendimentos-de-hoje", () => ({
  useAtendimentosDeHoje: () => ({
    agora: new Date(),
    dia: "2026-12-21",
    linhas: mocks.hoje.carregando ? null : [],
    carregando: mocks.hoje.carregando,
    erro: mocks.hoje.erro,
    tentando: false,
    tentar: vi.fn(),
  }),
}));
vi.mock("@/lib/loja/inicio-periodo", async (orig) => ({
  ...(await orig<typeof import("@/lib/loja/inicio-periodo")>()),
  lerAtendimentosDoPeriodo: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
    rpc: async () => ({ data: [{ ready: true, missing: [] }], error: null }),
  },
}));
vi.mock("@/lib/plataforma/dashboard-health.functions", () => ({
  getDashboardIntegrationHealth: async () => ({
    whatsapp: { status: "NOT_CONFIGURED", detail: "x" },
    googleCalendar: { status: "NOT_CONFIGURED", detail: "x" },
    payments: { status: "NOT_CONFIGURED", detail: "x" },
  }),
}));
vi.mock("@/components/admin/hoje-no-inicio", () => ({
  HojeNoInicio: () => <section aria-label="hoje">Hoje</section>,
}));
vi.mock("@/components/admin/medicao-de-retorno", () => ({ MedicaoDeRetorno: () => null }));
vi.mock("@/components/admin/sinal-e-faltas", () => ({ SinalEFaltas: () => null }));
vi.mock("@/components/admin/faturamento-do-periodo", () => ({ FaturamentoDoPeriodo: () => null }));
vi.mock("@/components/shop/public-booking-link", () => ({ PublicBookingLink: () => null }));

await import("@/routes/_authenticated/admin/index");

function montar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Início: o que vem abaixo de Hoje", () => {
  it("enquanto Hoje carrega, só o cabeçalho e o bloco Hoje estão na página", async () => {
    mocks.hoje = { carregando: true, erro: false };
    montar();
    expect(await screen.findByText("O que vamos resolver hoje?")).toBeTruthy();
    expect(screen.getByLabelText("hoje")).toBeTruthy();
    expect(screen.queryByText("Acesso rápido")).toBeNull();
    expect(screen.queryByText("Nenhum favorito ainda", { exact: false })).toBeNull();
    expect(screen.queryByText("Saúde do sistema")).toBeNull();
    expect(screen.queryByText(/Indicadores dos últimos/)).toBeNull();
  });

  it("com Hoje carregado, o resto da página aparece", async () => {
    mocks.hoje = { carregando: false, erro: false };
    montar();
    expect(await screen.findByText("Saúde do sistema")).toBeTruthy();
    expect(screen.getByText(/Indicadores dos últimos/)).toBeTruthy();
  });

  it("se Hoje falhou ao carregar, o resto da página aparece mesmo assim (não fica preso)", async () => {
    mocks.hoje = { carregando: false, erro: true };
    montar();
    expect(await screen.findByText("Saúde do sistema")).toBeTruthy();
  });
  it("Hoje que nunca termina não esconde o resto para sempre: depois de 4 s ele aparece", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.hoje = { carregando: true, erro: false };
    montar();
    expect(screen.queryByText("Saúde do sistema")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3900);
    });
    expect(screen.queryByText("Saúde do sistema")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText("Saúde do sistema")).toBeTruthy();
  });

  it("a passagem de carregando para carregado mostra o resto sem remontar o cabeçalho", async () => {
    mocks.hoje = { carregando: true, erro: false };
    const { rerender } = montar();
    const titulo = await screen.findByText("O que vamos resolver hoje?");
    expect(screen.queryByText("Saúde do sistema")).toBeNull();
    mocks.hoje = { carregando: false, erro: false };
    const Tela = mocks.componente!;
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={cliente}>
        <Tela />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Saúde do sistema")).toBeTruthy();
    expect(screen.getByText("O que vamos resolver hoje?")).toBe(titulo);
  });
});
