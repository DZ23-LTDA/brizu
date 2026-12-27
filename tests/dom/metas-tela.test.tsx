import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MetasDaEquipe } from "@/lib/financeiro/metas";

type Resposta = { data: unknown; error: null | { code?: string; message: string } };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: null as null | { id: string; timezone: string },
  pedidos: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  responder: (_nome: string, _args: Record<string, unknown>): unknown => null,
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      mocks.pedidos.push({ nome, args });
      return mocks.responder(nome, args);
    },
  },
}));

await import("@/routes/_authenticated/admin/metas");

const ok = (data: unknown): Resposta => ({ data, error: null });
const recusa: Resposta = {
  data: null,
  error: { code: "42501", message: "metas: restrito à dona" },
};

/** O que o banco responde para o mês pedido: Ana com meta, Bia sem. */
function equipe(mes: string, outros: Partial<MetasDaEquipe> = {}): MetasDaEquipe {
  const pessoa = { ativo: true, devolvido_centavos: 0, ausencias: [] };
  const realizado = { atendimentos_centavos: 250_00, sessoes_centavos: 0, atendimentos: 5 };
  return {
    mes,
    bloqueio: null,
    repetiveis: 0,
    profissionais: [
      {
        ...pessoa,
        id: "ana",
        nome: "Ana",
        meta: { valor_centavos: 1000_00, atendimentos: null, alterada: null },
        realizado,
      },
      { ...pessoa, id: "bia", nome: "Bia", meta: null, realizado },
    ],
    ...outros,
  };
}
const lendo = (outros: Partial<MetasDaEquipe> = {}) => {
  mocks.responder = (nome, args) =>
    ok(nome === "brizu_metas_da_equipe" ? equipe(args._mes as string, outros) : null);
};
const chamadas = (nome: string) => mocks.pedidos.filter((p) => p.nome === nome).map((p) => p.args);
const mesesLidos = () => chamadas("brizu_metas_da_equipe").map((a) => a._mes);
const botao = (name: string | RegExp) => screen.getByRole("button", { name });

function abrir() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const arvore = () => (
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>
  );
  const r = render(arvore());
  return () => r.rerender(arvore());
}

/** Abre a linha da Bia, digita o valor e salva. */
async function definirDaBia(valor: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Definir meta de Bia" }));
  fireEvent.change(screen.getByLabelText("Valor atendido no mês (R$)"), {
    target: { value: valor },
  });
  await act(async () => {
    fireEvent.click(botao("Salvar meta"));
  });
}

beforeEach(() => {
  // só o relógio: as esperas da tela continuam de verdade
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T15:00:00Z") });
  mocks.shop = { id: "loja-a", timezone: "America/Sao_Paulo" };
  mocks.pedidos = [];
  for (const f of Object.values(mocks.toast)) f.mockReset();
  lendo();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("tela Metas da equipe", () => {
  it("abre no mês do relógio do estabelecimento, não no do servidor", async () => {
    // 3 h de 1º de janeiro em Londres ainda é 31 de dezembro no Acre
    vi.setSystemTime(new Date("2027-01-01T03:00:00Z"));
    mocks.shop = { id: "loja-a", timezone: "America/Rio_Branco" };
    abrir();
    expect(await screen.findByText("dezembro de 2026")).toBeInTheDocument();
    expect(mesesLidos()).toEqual(["2026-12-01"]);
  });

  it("a dona define a meta de quem não tinha, no mês da tela, e a lista é relida", async () => {
    abrir();
    expect(await screen.findByText(/Sem meta neste mês/)).toBeInTheDocument();
    await definirDaBia("800,00");
    expect(chamadas("brizu_definir_meta")).toEqual([
      {
        _shop_id: "loja-a",
        _professional_id: "bia",
        _mes: "2026-12-01",
        _valor_centavos: 800_00,
        _atendimentos: undefined,
      },
    ]);
    expect(mocks.toast.success).toHaveBeenCalledWith("Meta salva.");
    await waitFor(() => expect(mesesLidos()).toHaveLength(2));
    expect(screen.queryByLabelText("Valor atendido no mês (R$)")).toBeNull();
  });

  it("o banco recusou: nada é dito como salvo e o que foi digitado continua no campo", async () => {
    mocks.responder = (nome, args) =>
      nome === "brizu_metas_da_equipe" ? ok(equipe(args._mes as string)) : recusa;
    abrir();
    await definirDaBia("800,00");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("Valor atendido no mês (R$)")).toHaveValue("800,00");
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("salvou, mas a releitura falhou: o formulário fecha e o aviso é o de lista desatualizada", async () => {
    let leituras = 0;
    mocks.responder = (nome, args) => {
      if (nome !== "brizu_metas_da_equipe") return ok(null);
      return leituras++ === 0 ? ok(equipe(args._mes as string)) : recusa;
    };
    abrir();
    await definirDaBia("800,00");
    expect(mocks.toast.success).toHaveBeenCalledWith("Meta salva.");
    expect(await screen.findByRole("alert")).toHaveTextContent(/podem estar desatualizados/);
    expect(screen.queryByLabelText("Valor atendido no mês (R$)")).toBeNull();
    expect(screen.getByRole("heading", { name: "Ana" })).toBeInTheDocument();
  });

  it("vai para trás sem limite e para a frente só até o mês seguinte", async () => {
    abrir();
    await screen.findByRole("heading", { name: "Ana" });
    fireEvent.click(botao("Mês seguinte"));
    expect(await screen.findByText("janeiro de 2027")).toBeInTheDocument();
    expect(botao("Mês seguinte")).toBeDisabled();
    for (const _ of [1, 2]) fireEvent.click(botao("Mês anterior"));
    expect(await screen.findByText("novembro de 2026")).toBeInTheDocument();
    await waitFor(() => expect(mesesLidos()).toContain("2026-11-01"));
    expect(mesesLidos()).not.toContain("2027-02-01");
  });

  it("mês encerrado: diz por quê e não oferece mudar", async () => {
    lendo({ bloqueio: "mes_encerrado" });
    abrir();
    expect(await screen.findByText(/Este mês já acabou/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /meta/i })).toBeNull();
  });

  it("plano gratuito: consulta as metas, com o caminho para os planos e sem botão de mudar", async () => {
    lendo({ bloqueio: "plano" });
    abrir();
    const aviso = await screen.findByText(/faz parte dos planos pagos/);
    expect(within(aviso).getByRole("link", { name: "Ver planos" })).toHaveAttribute(
      "href",
      "/planos",
    );
    expect(screen.getByRole("heading", { name: "Ana" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /meta/i })).toBeNull();
  });

  it("repete as metas do mês anterior uma vez, mesmo com clique duplo, e relê", async () => {
    let soltar = (_: Resposta) => {};
    let repetiu = false;
    mocks.responder = (nome, args) => {
      if (nome === "brizu_repetir_metas")
        return new Promise<Resposta>((r) => {
          soltar = r;
        });
      return ok(equipe(args._mes as string, { repetiveis: repetiu ? 0 : 2 }));
    };
    abrir();
    expect(
      await screen.findByText(/2 profissionais tinham meta em novembro de 2026/),
    ).toBeInTheDocument();
    const repetir = botao("Repetir metas do mês anterior");
    fireEvent.click(repetir);
    fireEvent.click(repetir);
    await waitFor(() => expect(chamadas("brizu_repetir_metas")).toHaveLength(1));
    repetiu = true;
    await act(async () => soltar(ok(2)));
    expect(mocks.toast.success).toHaveBeenCalledWith("2 metas repetidas.");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Repetir metas do mês anterior" })).toBeNull(),
    );
    expect(chamadas("brizu_repetir_metas")).toEqual([{ _shop_id: "loja-a", _mes: "2026-12-01" }]);
  });

  it("a cópia falhou: avisa, relê e o botão volta", async () => {
    mocks.responder = (nome, args) =>
      nome === "brizu_repetir_metas" ? recusa : ok(equipe(args._mes as string, { repetiveis: 1 }));
    abrir();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Repetir metas do mês anterior" }));
    });
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(1));
    expect(mocks.toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(mesesLidos()).toHaveLength(2));
    await waitFor(() => expect(botao("Repetir metas do mês anterior")).toBeEnabled());
  });

  it("leitura que falha não parece equipe vazia, e tentar de novo recupera", async () => {
    mocks.responder = () => recusa;
    abrir();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Não foi possível carregar/);
    expect(screen.queryByText(/Cadastre um profissional/)).toBeNull();
    lendo();
    fireEvent.click(botao("Tentar de novo"));
    expect(await screen.findByRole("heading", { name: "Ana" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("outro estabelecimento: volta ao mês atual e não mostra a equipe do anterior", async () => {
    const reabrir = abrir();
    await screen.findByRole("heading", { name: "Ana" });
    fireEvent.click(botao("Mês anterior"));
    await screen.findByText("novembro de 2026");
    mocks.responder = (_nome, args) => ok(equipe(args._mes as string, { profissionais: [] }));
    mocks.shop = { id: "loja-b", timezone: "America/Sao_Paulo" };
    reabrir();
    expect(await screen.findByText(/Cadastre um profissional ativo/)).toBeInTheDocument();
    expect(screen.getByText("dezembro de 2026")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Ana" })).toBeNull();
    const daNova = chamadas("brizu_metas_da_equipe").filter((a) => a._shop_id === "loja-b");
    expect(daNova).toEqual([{ _shop_id: "loja-b", _mes: "2026-12-01" }]);
  });
});
