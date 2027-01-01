import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Profissionais e Serviços (PLANO-BRIZU 2.3b): a lista que não carregava virava
// "Nenhum profissional cadastrado ainda." / "Nenhum serviço cadastrado ainda." (com só
// um aviso passageiro); Serviços dizia "sem permissão" enquanto o papel ainda
// carregava.

const mocks = vi.hoisted(() => ({
  falhar: false,
  rejeitar: false,
  rejeitarFotos: false,
  leituras: 0,
  carregandoPapel: false,
  gerente: false,
  erroPapel: false,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({
    options: opcoes,
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
// loja e contextos ESTÁVEIS entre renderizações, como os hooks reais
const fixos = vi.hoisted(() => ({
  loja: { id: "loja-a", timezone: "America/Sao_Paulo" },
  contextos: [{ kind: "admin", shopId: "loja-a", role: "owner", key: "admin:loja-a" }],
  contextosGerente: [{ kind: "admin", shopId: "loja-a", role: "manager", key: "admin:loja-a" }],
  semContextos: [] as unknown[],
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: fixos.loja,
    shopId: fixos.loja.id,
    loading: false,
  }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: mocks.carregandoPapel
      ? fixos.semContextos
      : mocks.gerente
        ? fixos.contextosGerente
        : fixos.contextos,
    loading: mocks.carregandoPapel,
    erro: mocks.erroPapel ? "falhou" : null,
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/admin/professional-google-calendar", () => ({
  ProfessionalGoogleCalendar: () => "BLOCO-DO-GOOGLE",
}));
vi.mock("@/lib/loja/professionals-core.functions", () => ({
  salvarValoresProprios: vi.fn(),
  syncProfessionalServices: vi.fn(),
}));
vi.mock("@/lib/loja/foto-do-profissional.functions", () => ({
  salvarFotoDoProfissional: vi.fn(),
}));
vi.mock("@/lib/loja/acesso-do-profissional.functions", () => ({
  situacaoDoAcessoDoProfissional: vi.fn(async () => ({
    estado: "sem-acesso",
    email: null,
    podeAgir: true,
  })),
  convidarProfissional: vi.fn(),
  reenviarConviteDoProfissional: vi.fn(),
  revogarAcessoDoProfissional: vi.fn(),
}));
vi.mock("@/lib/loja/inventory-core.functions", () => ({
  listInventoryItems: vi.fn(),
}));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  listConsumptionTemplates: vi.fn(),
  replaceConsumptionTemplates: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      if (nome === "list_professionals_admin" || nome === "list_services_inventory_admin") {
        mocks.leituras += 1;
        if (mocks.rejeitar) return Promise.reject(new Error("rede"));
        return Promise.resolve(
          mocks.falhar ? { data: null, error: { message: "falhou" } } : { data: [], error: null },
        );
      }
      // leitura auxiliar das fotos dos profissionais
      if (mocks.rejeitarFotos) return Promise.reject(new Error("rede"));
      return Promise.resolve({ data: [], error: null });
    },
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "in"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
  },
}));

const Profissionais = (await import("@/routes/_authenticated/admin/profissionais")).Route.options
  .component as ComponentType;
const Servicos = (await import("@/routes/_authenticated/admin/servicos")).Route.options
  .component as ComponentType;

// a tela de Serviços lê os vínculos por react-query (como no app, sob o provider)
function renderizar(tela: ReactNode) {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={cliente}>{tela}</QueryClientProvider>);
}

beforeEach(() => {
  mocks.falhar = false;
  mocks.gerente = false;
  mocks.erroPapel = false;
  mocks.rejeitar = false;
  mocks.rejeitarFotos = false;
  mocks.leituras = 0;
  mocks.carregandoPapel = false;
});
afterEach(cleanup);

describe.each([
  [
    "Profissionais",
    () => Profissionais,
    "Não foi possível carregar os profissionais.",
    "Nenhum profissional cadastrado ainda.",
  ],
  [
    "Serviços",
    () => Servicos,
    "Não foi possível carregar os serviços.",
    "Nenhum serviço cadastrado ainda.",
  ],
] as const)("%s", (_nome, tela, mensagemErro, mensagemVazio) => {
  it("lista que não carrega: aviso com Tentar de novo, nunca o estado vazio", async () => {
    mocks.falhar = true;
    const Tela = tela();
    renderizar(<Tela />);
    const aviso = await screen.findByText(mensagemErro);
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText(mensagemVazio)).toBeNull();

    mocks.falhar = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText(mensagemVazio)).toBeTruthy();
    expect(screen.queryByText(mensagemErro)).toBeNull();
    expect(mocks.leituras).toBe(2);
  });

  it("falha de rede (promessa rejeitada): aviso, nunca spinner eterno", async () => {
    mocks.rejeitar = true;
    const Tela = tela();
    renderizar(<Tela />);
    expect(await screen.findByText(mensagemErro)).toBeTruthy();
    expect(screen.queryByText(mensagemVazio)).toBeNull();
  });

  it("lista boa e vazia: o estado vazio aparece, sem aviso", async () => {
    const Tela = tela();
    renderizar(<Tela />);
    expect(await screen.findByText(mensagemVazio)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Profissionais: leitura auxiliar das fotos", () => {
  it("fotos com falha de rede não seguram a lista", async () => {
    mocks.rejeitarFotos = true;
    renderizar(<Profissionais />);
    expect(await screen.findByText("Nenhum profissional cadastrado ainda.")).toBeTruthy();
    expect(screen.queryByText("Não foi possível carregar os profissionais.")).toBeNull();
  });
});

describe("Profissionais: quem vê o bloco do Google Agenda", () => {
  it("dona: vê o bloco de conectar", async () => {
    renderizar(<Profissionais />);
    await screen.findByText("Nenhum profissional cadastrado ainda.");
    fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
    expect(await screen.findByText("BLOCO-DO-GOOGLE")).toBeTruthy();
  });

  it("gerente: sem cadastro nem bloco de conectar, e a tela diz quem edita", async () => {
    mocks.gerente = true;
    renderizar(<Profissionais />);
    await screen.findByText("Nenhum profissional cadastrado ainda.");
    expect(screen.queryByRole("button", { name: /Novo/ })).toBeNull();
    expect(screen.getByText(/Cadastrar e editar é com a dona ou a sócia/)).toBeTruthy();
    expect(screen.queryByText("BLOCO-DO-GOOGLE")).toBeNull();
  });
});

describe("Profissionais: papel ainda carregando", () => {
  it("não mostra o bloco do Google nem o aviso de restrição enquanto o papel carrega", async () => {
    mocks.carregandoPapel = true;
    renderizar(<Profissionais />);
    await screen.findByText("Nenhum profissional cadastrado ainda.");
    fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
    await screen.findByText("Novo profissional");
    expect(screen.queryByText("BLOCO-DO-GOOGLE")).toBeNull();
    expect(screen.queryByText(/Cadastrar e editar é com a dona ou a sócia/)).toBeNull();
  });

  it("a leitura do papel falhou: também não afirma a restrição", async () => {
    mocks.erroPapel = true;
    mocks.gerente = true;
    renderizar(<Profissionais />);
    await screen.findByText("Nenhum profissional cadastrado ainda.");
    fireEvent.click(screen.getByRole("button", { name: /Novo/ }));
    await screen.findByText("Novo profissional");
    expect(screen.queryByText("BLOCO-DO-GOOGLE")).toBeNull();
    expect(screen.queryByText(/Cadastrar e editar é com a dona ou a sócia/)).toBeNull();
  });
});

describe("Serviços: papel ainda carregando", () => {
  it("não diz 'sem permissão' enquanto o papel carrega", () => {
    mocks.carregandoPapel = true;
    renderizar(<Servicos />);
    expect(screen.queryByText(/não possui permissão/i)).toBeNull();
  });
});
