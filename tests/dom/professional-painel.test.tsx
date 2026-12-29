import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Resposta = { data?: unknown; count?: number | null; error: null | { message: string } };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a", timezone: "America/Sao_Paulo" } as { id: string } | null,
  shopId: undefined as string | null | undefined,
  precisaEscolher: false,
  carregandoLoja: false,
  // falhas configuráveis por chamada
  rpcRejeita: 0, // quantas próximas chamadas da RPC rejeitam (rede caiu)
  hoje: undefined as number | undefined, // o banco antigo não informa o dia
  comissoesComErro: false, // consulta de comissões recusada pelo banco
  segurarB: false,
  pendentesB: [] as Array<() => void>,
  chamadasRpc: 0,
  cliente: null as unknown,
  // meta do mês por loja; ausente = sem meta. "erro" = leitura recusada
  metas: {} as Record<string, unknown>,
  leiturasDaMeta: 0,
  segurarMeta: false,
  pessoa: "pessoa-a",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    const Painel = opcoes.component;
    mocks.componente = () => (
      <QueryClientProvider client={mocks.cliente as QueryClient}>
        <Painel />
      </QueryClientProvider>
    );
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.shop,
    shopId: mocks.shopId !== undefined ? mocks.shopId : (mocks.shop?.id ?? null),
    loading: mocks.carregandoLoja,
    precisaEscolher: mocks.precisaEscolher,
  }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: mocks.pessoa } }) }));
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args?: { _shop_id: string }) => {
      if (nome === "brizu_minha_meta") {
        mocks.leiturasDaMeta += 1;
        if (mocks.segurarMeta) return new Promise(() => {});
        const meta = mocks.metas[args!._shop_id] ?? null;
        return Promise.resolve(
          meta === "erro"
            ? { data: null, error: { message: "permission denied" } }
            : { data: meta, error: null },
        );
      }
      if (nome === "brizu_comissoes_minhas") {
        const resposta: Resposta = mocks.comissoesComErro
          ? { data: null, error: { message: "permission denied" } }
          : {
              data: {
                mes_centavos: args!._shop_id === "shop-a" ? 10000 : 20000,
                hoje_centavos: mocks.hoje,
              },
              error: null,
            };
        return mocks.segurarB && args!._shop_id === "shop-b"
          ? new Promise((solta) => mocks.pendentesB.push(() => solta(resposta)))
          : Promise.resolve(resposta);
      }
      mocks.chamadasRpc += 1;
      if (mocks.rpcRejeita > 0) {
        mocks.rpcRejeita -= 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.resolve({
        data: [
          { id: "pro-a", shop_id: "shop-a", active: true },
          { id: "pro-b", shop_id: "shop-b", active: true },
        ],
        error: null,
      });
    },
    from: () => {
      let pro = "";
      let futuros = false;
      let semLiberados = false;
      const resposta = (): Resposta => {
        const n = pro === "pro-a" ? 1 : 2;
        // "próximos" filtra por status em aberto; "hoje" filtra pelo fim do dia e, sem tirar
        // cancelado e falta, o banco contaria dois horários a mais
        return { count: futuros ? n * 7 : n * 3 + (semLiberados ? 0 : 2), error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: string) => {
          if (c === "professional_id") pro = v;
          return q;
        },
        gte: () => q,
        lt: () => q,
        in: () => {
          futuros = true;
          return q;
        },
        not: (coluna: string, operador: string, valor: string) => {
          semLiberados = coluna === "status" && operador === "in" && valor === "(canceled,no_show)";
          return q;
        },
        then: (ok: (r: Resposta) => unknown, erro?: (e: unknown) => unknown) => {
          if (mocks.segurarB && pro === "pro-b") {
            return new Promise<Resposta>((solta) => {
              mocks.pendentesB.push(() => solta(resposta()));
            }).then(ok, erro);
          }
          return Promise.resolve(resposta()).then(ok, erro);
        },
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/professional.index");

beforeEach(() => {
  mocks.shop = { id: "shop-a" };
  mocks.shopId = undefined;
  mocks.precisaEscolher = false;
  mocks.carregandoLoja = false;
  mocks.rpcRejeita = 0;
  mocks.comissoesComErro = false;
  mocks.hoje = undefined;
  mocks.segurarB = false;
  mocks.pendentesB = [];
  mocks.chamadasRpc = 0;
  mocks.cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.metas = {};
  mocks.leiturasDaMeta = 0;
  mocks.segurarMeta = false;
  mocks.pessoa = "pessoa-a";
});
afterEach(cleanup);

/** Valor exibido no card com esse rótulo. */
function valorDoCard(rotulo: string): string {
  const el = screen.getByText(rotulo);
  return el.nextElementSibling?.textContent ?? "";
}

describe("Painel do profissional", () => {
  it("mostra os números da loja em vigor", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));
    expect(valorDoCard("Próximos atendimentos")).toBe("7");
    expect(valorDoCard("Comissão do mês")).toMatch(/100,00/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("mostra quanto ganhou hoje, antes do mês", async () => {
    mocks.hoje = 3065;
    const Tela = mocks.componente!;
    render(<Tela />);
    await waitFor(() => expect(valorDoCard("Comissão de hoje")).toMatch(/30,65/));
    expect(screen.queryByText(/Aparece aqui quando/)).toBeNull();
    const rotulos = screen
      .getAllByText(/Comissão de hoje|Comissão do mês/)
      .map((e) => e.textContent);
    expect(rotulos).toEqual(["Comissão de hoje", "Comissão do mês"]);
  });

  it("nada ganho ainda: zero, dizendo quando aparece", async () => {
    mocks.hoje = 0;
    const Tela = mocks.componente!;
    render(<Tela />);
    await waitFor(() => expect(valorDoCard("Comissão de hoje")).toMatch(/0,00/));
    expect(screen.getByText(/Aparece aqui quando você conclui/)).toBeTruthy();
  });

  it("banco que ainda não informa o dia: o cartão não aparece, nem com zero inventado", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));
    expect(screen.queryByText("Comissão de hoje")).toBeNull();
  });

  it("rede caiu: mostra o erro com 'Tentar de novo' (não fica preso em '…') e recupera", async () => {
    mocks.rpcRejeita = 1;
    const Tela = mocks.componente!;
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/não foi possível carregar/i);
    expect(valorDoCard("Hoje")).toBe("—");
    expect(valorDoCard("Comissão do mês")).toBe("—");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.chamadasRpc).toBe(2);
  });

  it("duplo clique em 'Tentar de novo' dispara uma só carga nova", async () => {
    mocks.rpcRejeita = 1;
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("alert");
    const botao = screen.getByRole("button", { name: "Tentar de novo" });
    await act(async () => {
      fireEvent.click(botao);
    });
    // o alerta (e o botão) somem no clique: não há o que clicar de novo durante a carga
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    await act(async () => {
      fireEvent.click(botao); // o mesmo botão, já fora da tela: não faz nada
    });
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));
    expect(mocks.chamadasRpc).toBe(2);
  });

  it("consulta recusada pelo banco não vira R$ 0,00: é erro", async () => {
    mocks.comissoesComErro = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("alert");
    expect(valorDoCard("Comissão do mês")).toBe("—");
    expect(screen.queryByText(/0,00/)).toBeNull();
  });

  it("erro da loja A não aparece na loja B", async () => {
    mocks.rpcRejeita = 1;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await screen.findByRole("alert");

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("6"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("na troca A→B os números da A somem até os da B chegarem", async () => {
    mocks.segurarB = true;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("…"));
    expect(valorDoCard("Próximos atendimentos")).toBe("…");

    // as três consultas da B (próximos, hoje, comissões) ficam seguras até aqui
    await waitFor(() => expect(mocks.pendentesB).toHaveLength(3));
    await act(async () => {
      for (const solta of mocks.pendentesB) solta();
    });
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("6"));
    expect(valorDoCard("Próximos atendimentos")).toBe("14");
  });

  const metaDe = (centavos: number) => ({
    mes: "2026-12-01",
    meta: { valor_centavos: centavos, atendimentos: null, alterada: null },
    realizado: { atendimentos_centavos: 250_00, sessoes_centavos: 0, atendimentos: 5 },
  });

  it("com meta, mostra a do profissional; na troca de estabelecimento, a do outro", async () => {
    mocks.metas = { "shop-a": metaDe(1000_00), "shop-b": metaDe(500_00) };
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await screen.findByRole("heading", { name: "Sua meta de dezembro de 2026" });
    expect(document.body.textContent).toMatch(/faltam R\$\s750,00/);

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    await waitFor(() => expect(document.body.textContent).toMatch(/faltam R\$\s250,00/));
    expect(document.body.textContent).not.toMatch(/750,00/);
  });

  it("sem meta, o painel não fala de meta", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));
    const cache = (mocks.cliente as QueryClient).getQueryCache();
    await waitFor(() =>
      expect(cache.find({ queryKey: ["minha-meta", "pessoa-a", "shop-a"] })?.state.status).toBe(
        "success",
      ),
    );
    expect(mocks.leiturasDaMeta).toBe(1);
    expect(document.body.textContent).not.toMatch(/meta/i);
  });

  it("outra pessoa entra no mesmo aparelho: a meta de quem saiu não aparece nem enquanto a dela carrega", async () => {
    mocks.metas = { "shop-a": metaDe(1000_00) };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    await waitFor(() => expect(document.body.textContent).toMatch(/meta/i));

    // a conta mudou em outra aba, com o painel aberto
    mocks.pessoa = "pessoa-b";
    mocks.segurarMeta = true;
    rerender(<Tela />);
    await waitFor(() => expect(mocks.leiturasDaMeta).toBe(2));
    expect(document.body.textContent).not.toMatch(/meta/i);
  });

  it("a leitura da meta falhou: avisa, não esconde os números do painel e tenta de novo", async () => {
    mocks.metas = { "shop-a": "erro" };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/conferir se você tem meta/);
    await waitFor(() => expect(valorDoCard("Hoje")).toBe("3"));

    mocks.metas = { "shop-a": metaDe(1000_00) };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByRole("heading", { name: /Sua meta/ });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem loja de profissional: avisa e não fica carregando", () => {
    mocks.shop = null;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/nenhum estabelecimento/i);
  });

  it("mais de uma loja sem escolha: pede para escolher", () => {
    mocks.shop = null;
    mocks.precisaEscolher = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/mais de um estabelecimento/i);
    expect(screen.getByRole("button", { name: "trocar loja" })).toBeTruthy();
  });
});
