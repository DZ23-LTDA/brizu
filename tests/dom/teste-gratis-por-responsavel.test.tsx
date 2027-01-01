import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Teste grátis uma vez por responsável (20261124003340): a criação avisa antes, o painel explica depois sem dizer que
// outra pessoa usou o mesmo dado, e a plataforma vê os casos e concede. Quem decide é o banco (tests/sql/teste-gratis-*).
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  casos: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => ({}),
  }),
  useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: () => {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        in: () => consulta,
        limit: () => consulta,
        maybeSingle: async () => ({ data: null, error: null }),
        update: () => consulta,
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      return consulta;
    },
  },
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("@/lib/clientes/lookup.functions", () => ({ lookupCep: vi.fn(), lookupCnpj: vi.fn() }));
vi.mock("@/components/conta/convite-chave-de-acesso", () => ({ ConviteChaveDeAcesso: () => null }));
vi.mock("@/components/public/whatsapp-humano", () => ({ WhatsappHumano: () => null }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/plataforma/billing-override.functions", () => ({
  listPlanosDesfeitos: async () => ({ items: [] }),
  listCasosDoTesteGratis: m.casos,
  cobrancasDeQuemSaiu: vi.fn(async () => ({ items: [] })),
  listOverrides: vi.fn(async () => ({ items: [] })),
  listShopsForBilling: vi.fn(async () => ({ items: [] })),
  createOverride: vi.fn(),
  revokeOverride: vi.fn(),
  billingDashboard: vi.fn(async () => ({ stats: null })),
}));
vi.mock("@/lib/plataforma/devolucao-do-plano.functions", () => ({
  mensalidadesDaLoja: vi.fn(),
  devolverMensalidadeDaLoja: vi.fn(),
}));

import { TrialBanner } from "@/components/trial-banner";
import { Route as Comecar } from "@/routes/_authenticated/comecar";
import { Route as Cobranca } from "@/routes/_authenticated/platform.billing";

const tela = (rota: unknown) =>
  (rota as { options: { component: React.ComponentType } }).options.component;
const REVELA = /já (foi )?usa(do|ou)|outra (pessoa|conta)|CNPJ|CPF/i;

/** responde às RPCs do painel com o estado do plano e a situação do teste */
function painel(access: string, teste: string | null, dias: number | null = null) {
  const fim = dias === null ? null : new Date(Date.now() + dias * 86_400_000).toISOString();
  m.rpc.mockImplementation(async (nome: string) =>
    nome === "dz23_plan_state"
      ? {
          data: [
            {
              vertical: "BARBER",
              tier: "free",
              status: "active",
              trial_ends_at: fim,
              in_trial: !!fim,
              access,
            },
          ],
          error: null,
        }
      : { data: teste, error: null },
  );
}

beforeEach(() => {
  m.rpc.mockReset();
  m.casos.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("aviso no painel", () => {
  it("criado sem teste: diz o motivo geral e leva aos planos", async () => {
    painel("RESTRICTED", "sem_teste");
    render(<TrialBanner shopId="loja-1" fuso="America/Sao_Paulo" podeEscolherPlano />);
    expect(
      await screen.findByText("Este estabelecimento começou sem período de teste"),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /Escolher um plano/ })).toHaveAttribute(
      "href",
      "/planos",
    );
  });

  it("teste encurtado: diz quantos dias faltam sem revelar que o documento já tem conta", async () => {
    painel("TRIAL", "encurtado", 3);
    render(<TrialBanner shopId="loja-2" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const caixa = await screen.findByRole("status");
    expect(caixa.textContent).toContain("Seu teste termina em 3 dias");
    expect(caixa.textContent).toContain("Revisamos o período de teste deste estabelecimento.");
    expect(caixa.textContent).not.toMatch(REVELA);
  });

  it("teste vencido comum continua com o aviso de sempre", async () => {
    painel("RESTRICTED", null);
    render(<TrialBanner shopId="loja-3" fuso="America/Sao_Paulo" podeEscolherPlano />);
    expect(await screen.findByText("Sua conta está em modo de leitura")).toBeTruthy();
  });
});

describe("criar estabelecimento", () => {
  const Tela = tela(Comecar);

  it("quem já usou o teste é avisado antes de criar", async () => {
    m.rpc.mockResolvedValue({ data: true, error: null });
    render(<Tela />);
    expect(
      await screen.findByText("Este estabelecimento começa sem período de teste"),
    ).toBeTruthy();
    expect(m.rpc).toHaveBeenCalledWith("brizu_ja_usei_o_teste_gratis");
  });

  it("primeira vez ou consulta que falhou: sem aviso, e a criação continua disponível", async () => {
    for (const resposta of [
      { data: false, error: null },
      { data: null, error: { code: "XX000" } },
    ]) {
      m.rpc.mockResolvedValue(resposta);
      render(<Tela />);
      await waitFor(() => expect(m.rpc).toHaveBeenCalled());
      expect(screen.queryByTestId("comecar-sem-teste")).toBeNull();
      expect(screen.getByTestId("comecar-criar")).toBeEnabled();
      cleanup();
    }
  });
});

describe("depois de criar, vale o que o banco decidiu", () => {
  const Tela = tela(Comecar);
  /** a consulta da abertura e a situação depois da criação podem divergir (outra aba criou no meio) */
  async function criar(jaUsei: boolean, situacao: { data: unknown; error: unknown }, cnpj = "") {
    const local = { ...window.location, href: "" };
    vi.stubGlobal("location", local);
    m.rpc.mockImplementation(async (nome: string) =>
      nome === "brizu_ja_usei_o_teste_gratis"
        ? { data: jaUsei, error: null }
        : nome === "brizu_criar_empresa"
          ? { data: "loja-nova", error: null }
          : situacao,
    );
    const { container } = render(<Tela />);
    fireEvent.click(container.querySelector('input[name="ramo"]')!);
    fireEvent.change(screen.getByTestId("comecar-nome"), { target: { value: "Studio Lua" } });
    if (cnpj) fireEvent.change(screen.getByTestId("comecar-cnpj"), { target: { value: cnpj } });
    await waitFor(() => expect(m.rpc).toHaveBeenCalledWith("brizu_ja_usei_o_teste_gratis"));
    fireEvent.click(screen.getByTestId("comecar-criar"));
    return local;
  }

  it.each([
    ["o teste acabou de ser usado em outra aba", false, "sem_teste", null, "/planos"],
    ["a plataforma liberou no meio", true, null, null, "/configurar"],
    ["CNPJ conferido depois ainda deixa 3 dias", false, "encurtado", null, "/configurar"],
    ["situação não lida: vale o aviso da abertura", true, null, { code: "XX000" }, "/planos"],
  ])("%s", async (_caso, jaUsei, data, error, destino) => {
    const local = await criar(jaUsei, { data, error });
    // com teste, as três perguntas vêm antes do assistente; sem teste, vai direto aos planos
    if (destino === "/configurar") {
      fireEvent.click(await screen.findByRole("button", { name: "Pular" }));
    }
    await waitFor(() => expect(local.href).toBe(destino));
    expect(m.rpc).toHaveBeenCalledWith("brizu_situacao_do_teste_gratis", {
      _shop_id: "loja-nova",
    });
  });

  it("dados opcionais não salvos: o botão também leva aos planos", async () => {
    const local = await criar(false, { data: "sem_teste", error: null }, "11.222.333/0001-81");
    fireEvent.click(await screen.findByRole("button", { name: "Escolher um plano" }));
    expect(local.href).toBe("/planos");
  });
});

describe("casos na plataforma", () => {
  const Tela = tela(Cobranca);
  const abrir = async () => {
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Tela />
      </QueryClientProvider>,
    );
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Teste grátis" }), { button: 0 });
  };

  it("lista o motivo e abre a concessão de teste daquele estabelecimento", async () => {
    m.casos.mockResolvedValue({
      items: [
        {
          id: "s1",
          name: "Studio Lua",
          motivo: "documento",
          criado_em: "2026-12-26T12:00:00Z",
          trial_ends_at: null,
        },
      ],
    });
    await abrir();
    expect(await screen.findByText(/Teste encurtado para 3 dias/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Conceder teste a Studio Lua" }));
    expect(await screen.findByDisplayValue("Teste concedido após conferência")).toBeTruthy();
  });

  it("vazio e erro têm texto próprio, e o erro deixa tentar de novo", async () => {
    m.casos.mockResolvedValue({ items: [] });
    await abrir();
    expect(await screen.findByText("Nenhum caso para conferir")).toBeTruthy();
    cleanup();
    m.casos.mockRejectedValue(new Error("falhou"));
    await abrir();
    expect(await screen.findByText("Não foi possível carregar os casos.")).toBeTruthy();
    m.casos.mockResolvedValue({ items: [] });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhum caso para conferir")).toBeTruthy();
  });
});
