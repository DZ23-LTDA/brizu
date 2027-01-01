import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Assistente "Configure seu estabelecimento", passo dos serviços: o preço é TEXTO enquanto se digita
// (antes, String(Number(...)) comia a vírgula: "12," virava 12 na hora) e só vira número ao
// salvar, pelo leitor de dinheiro só com inteiros. A RPC recebe reais (centavos / 100).

const mocks = vi.hoisted(() => ({
  ramos: [] as string[],
  componente: null as null | (() => ReactNode),
  criar: vi.fn(),
  erro: vi.fn(),
  usuario: { id: "dona" },
  contextos: {
    contexts: [{ key: "admin:shop-a", kind: "admin", shopId: "shop-a", label: "", path: "/admin" }],
    active: { key: "admin:shop-a", kind: "admin", shopId: "shop-a", label: "", path: "/admin" },
    loading: false,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.usuario }) }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => mocks.contextos }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.erro } }));
vi.mock("@/components/admin/EvolutionConnector", () => ({ EvolutionConnector: () => null }));
vi.mock("@/lib/loja/foto-da-loja.functions", () => ({ enviarFotoDaLoja: vi.fn() }));
vi.mock("@/lib/loja/onboarding.functions", () => ({ getOnboardingState: vi.fn() }));
vi.mock("@/lib/loja/configurar-loja.functions", () => ({
  aplicarModeloExpediente: vi.fn(),
  criarServicosIniciais: (arg: unknown) => mocks.criar(arg),
  ligarAgendamentoOnline: vi.fn(),
  montarEquipeInicial: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const resposta =
        tabela === "shops"
          ? {
              data: {
                id: "shop-a",
                name: "Loja A",
                slug: "loja-a",
                ramos: mocks.ramos,
                phone: null,
                address: null,
                city: null,
                state: null,
                logo_url: null,
                cover_url: null,
                whatsapp_instance_name: null,
                whatsapp_status: null,
              },
              error: null,
            }
          : // um dia aberto: o passo do horário oferece "manter" e segue sem gravar
            {
              data: [{ weekday: 1, closed: false, opens_at: "09:00", closes_at: "18:00" }],
              error: null,
            };
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        maybeSingle: () => Promise.resolve(resposta),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta).then(ok),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/configurar");

beforeEach(() => {
  mocks.criar.mockReset().mockResolvedValue({ ok: true, criados: 1 });
  mocks.erro.mockReset();
  mocks.ramos = [];
});
afterEach(cleanup);

async function irAosServicos() {
  const Tela = mocks.componente!;
  render(<Tela />);
  const continuar = await screen.findByRole("button", { name: "Continuar" });
  await waitFor(() => expect((continuar as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(continuar);
  await screen.findByRole("heading", { name: /o que você oferece/i });
}

/** Cria um serviço só, com o preço digitado. */
async function servicoComPreco(digitado: string) {
  await irAosServicos();
  fireEvent.click(screen.getByRole("button", { name: /adicionar outro serviço/i }));
  const nomes = screen.getAllByLabelText("Nome do serviço");
  fireEvent.change(nomes[nomes.length - 1]!, { target: { value: "Corte" } });
  const precos = screen.getAllByLabelText("Preço (R$)");
  const preco = precos[precos.length - 1] as HTMLInputElement;
  fireEvent.change(preco, { target: { value: digitado } });
  return preco;
}

describe("Assistente: sugestões do ramo", () => {
  it("nada vem marcado nem com preço: salvar sem escolher não cria serviço", async () => {
    mocks.ramos = ["nails"];
    await irAosServicos();
    const caixas = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(caixas.length).toBeGreaterThan(3);
    expect(caixas.filter((c) => c.checked)).toEqual([]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar serviços" }));
    });
    expect(mocks.erro).toHaveBeenCalledWith("Marque pelo menos um serviço.");
    expect(mocks.criar).not.toHaveBeenCalled();
  });

  it("a sugestão marcada traz a duração e pede o preço", async () => {
    mocks.ramos = ["nails"];
    await irAosServicos();
    fireEvent.click(screen.getByRole("checkbox", { name: "Oferecer Manicure" }));
    expect((screen.getByLabelText("Preço (R$)") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Tempo (min)") as HTMLInputElement).value).toBe("45");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar 1 serviço" }));
    });
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Informe o preço de "Manicure"/);
    expect(mocks.criar).not.toHaveBeenCalled();
  });
});

describe("Assistente: preço dos serviços", () => {
  it.each([
    ["1.234,56", 1234.56],
    ["1234,56", 1234.56],
    ["1234.56", 1234.56],
    ["R$ 1.234,56", 1234.56],
    ["1.234", 1234],
    ["0,00", 0],
    ["100.000,00", 100000],
  ])("%j vai à RPC como %d reais", async (digitado, reais) => {
    const campo = await servicoComPreco(digitado);
    // o campo guarda o que foi digitado (não come a vírgula)
    expect(campo.value).toBe(digitado);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^salvar/i }));
    });
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
    const servicos = mocks.criar.mock.calls[0]![0].data.servicos as Array<{
      nome: string;
      preco: number;
    }>;
    expect(servicos).toEqual([expect.objectContaining({ nome: "Corte", preco: reais })]);
  });

  it("digitar '12,' mantém a vírgula no campo (antes virava 12)", async () => {
    const campo = await servicoComPreco("12,");
    expect(campo.value).toBe("12,");
  });

  it("preço ambíguo ('1,234') não salva nada e diz qual serviço corrigir", async () => {
    await servicoComPreco("1,234");
    expect(screen.getByText(/use o formato 1\.234,56/i)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^salvar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Preço de "Corte": Use o formato/);
    expect(mocks.criar).not.toHaveBeenCalled();
  });
  it("preço vazio não vira serviço grátis: pede o valor e não salva", async () => {
    await servicoComPreco("");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^salvar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(
      /^Informe o preço de "Corte" \(use 0,00 se o serviço for gratuito\)/,
    );
    expect(mocks.criar).not.toHaveBeenCalled();
  });
  it("acima do teto do servidor (R$ 100.000,00) avisa no campo e não salva", async () => {
    await servicoComPreco("100.000,01");
    expect(screen.getByText("Valor máximo: R$ 100.000,00.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^salvar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(
      /^Preço de "Corte": no máximo R\$ 100\.000,00/,
    );
    expect(mocks.criar).not.toHaveBeenCalled();
  });
});
