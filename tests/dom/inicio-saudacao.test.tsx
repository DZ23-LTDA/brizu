import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// PH-08 (pré-homologação): a saudação do Início usa o nome do perfil e, sem nome, "Olá!";
// nunca o começo do e-mail. Os filhos pesados são dublês, como em inicio-abaixo-de-hoje.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  hoje: { carregando: false, erro: false } as { carregando: boolean; erro: boolean },
  nome: null as string | null,
  perfilFalha: false,
  metadados: {} as Record<string, unknown>,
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

beforeEach(() => {
  mocks.nome = null;
  mocks.perfilFalha = false;
  mocks.metadados = {};
});
afterEach(cleanup);

const subtitulo = () => screen.getByText(/Aqui está o pulso da sua empresa agora/);

describe("Início: saudação", () => {
  it("com nome no perfil, cumprimenta pelo primeiro nome", async () => {
    mocks.nome = "  Ana   Souza ";
    montar();
    await waitFor(() => expect(subtitulo().textContent).toMatch(/^Olá, Ana\. /));
    expect(document.body.textContent).not.toMatch(/e2e-homolog-dona/);
  });

  it.each([
    ["sem nome no perfil", null],
    ["nome em branco no perfil", "   "],
    ["nome que é e-mail no perfil", "dona@x.test"],
  ])("%s: usa o nome do cadastro", async (_caso, nome) => {
    mocks.nome = nome;
    mocks.metadados = { full_name: "Bia Lima" };
    montar();
    await waitFor(() => expect(subtitulo().textContent).toMatch(/^Olá, Bia\. /));
  });

  it.each([
    ["sem nome nenhum", null, false],
    ["nome que é um e-mail", "e2e-homolog-dona@x.test", false],
    ["perfil que não carrega", "Ana", true],
  ])("%s: 'Olá!' e nenhum pedaço do e-mail", async (_caso, nome, falha) => {
    mocks.nome = nome;
    mocks.perfilFalha = falha;
    montar();
    expect(await screen.findByText("O que vamos resolver hoje?")).toBeTruthy();
    await waitFor(() => expect(subtitulo().textContent).toMatch(/^Olá! /));
    expect(document.body.textContent).not.toMatch(/e2e-homolog-dona/);
  });
});
