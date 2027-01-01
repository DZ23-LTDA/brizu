import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// R59 item 11 (decisão do orquestrador, 24/12): o faturamento de 7, 30 e 90 dias do Início é
// da gestão. A recepção vê o Caixa do dia, mas não recebe o preço do período nem o gráfico.
// Os filhos pesados são dublês, como em inicio-saudacao; o contexto da pessoa varia.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  hoje: { carregando: false, erro: false } as { carregando: boolean; erro: boolean },
  nome: null as string | null,
  perfilFalha: false,
  metadados: {} as Record<string, unknown>,
  contextos: [] as Array<{ kind: string; shopId: string; role: string }>,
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
  useAuth: () => ({
    user: { id: "u1", email: "e2e-homolog-dona@x.test", user_metadata: mocks.metadados },
  }),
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
  useUserContexts: () => ({ contexts: mocks.contextos, active: null, loading: false }),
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
    from: (tabela: string) =>
      tabela === "profiles"
        ? {
            select: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  mocks.perfilFalha
                    ? { data: null, error: { message: "falhou" } }
                    : { data: { full_name: mocks.nome }, error: null },
              }),
            }),
          }
        : { select: () => ({ eq: async () => ({ count: 0, error: null }) }) },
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
vi.mock("@/components/admin/faturamento-do-periodo", () => ({
  FaturamentoDoPeriodo: () => <section aria-label="faturamento do período">Faturamento</section>,
}));
vi.mock("@/components/shop/public-booking-link", () => ({ PublicBookingLink: () => null }));

const { lerAtendimentosDoPeriodo } = await import("@/lib/loja/inicio-periodo");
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

const ler = vi.mocked(lerAtendimentosDoPeriodo);
beforeEach(() => {
  ler.mockClear();
  mocks.contextos = [];
});
afterEach(cleanup);

describe("Início: faturamento do período só para a gestão (R59 item 11)", () => {
  it.each([["owner"], ["admin"], ["manager"]])(
    "%s: lê o período com os valores e mostra o gráfico",
    async (role) => {
      mocks.contextos = [{ kind: "admin", shopId: "loja-a", role }];
      montar();
      expect(await screen.findByLabelText("faturamento do período")).toBeTruthy();
      await waitFor(() => expect(ler).toHaveBeenCalled());
      expect(ler.mock.calls.every((c) => c[4]?.comValores === true)).toBe(true);
    },
  );

  it.each([
    ["recepção desta loja", [{ kind: "admin", shopId: "loja-a", role: "reception" }]],
    ["gerente de OUTRA loja", [{ kind: "admin", shopId: "loja-b", role: "manager" }]],
    ["sem contexto", []],
  ])("%s: lê o período sem valores e não mostra o gráfico", async (_caso, contextos) => {
    mocks.contextos = contextos;
    montar();
    expect(await screen.findByText("O que vamos resolver hoje?")).toBeTruthy();
    await waitFor(() => expect(ler).toHaveBeenCalled());
    expect(ler.mock.calls.every((c) => c[4]?.comValores === false)).toBe(true);
    expect(screen.queryByLabelText("faturamento do período")).toBeNull();
  });
});
