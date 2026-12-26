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
  comissoesComErro: false, // consulta de comissões recusada pelo banco
  segurarB: false,
  pendentesB: [] as Array<() => void>,
  chamadasRpc: 0,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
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
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args?: { _shop_id: string }) => {
      if (nome === "brizu_comissoes_minhas") {
        const resposta: Resposta = mocks.comissoesComErro
          ? { data: null, error: { message: "permission denied" } }
          : { data: { mes_centavos: args!._shop_id === "shop-a" ? 10000 : 20000 }, error: null };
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
      const resposta = (): Resposta => {
        const n = pro === "pro-a" ? 1 : 2;
        // "próximos" filtra por status em aberto; "hoje" filtra pelo fim do dia
        return { count: futuros ? n * 7 : n * 3, error: null };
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
  mocks.segurarB = false;
  mocks.pendentesB = [];
  mocks.chamadasRpc = 0;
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

  it("sem loja de profissional: avisa e não fica carregando", () => {
    mocks.shop = null;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/nenhuma loja/i);
  });

  it("mais de uma loja sem escolha: pede para escolher", () => {
    mocks.shop = null;
    mocks.precisaEscolher = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/mais de uma loja/i);
    expect(screen.getByRole("button", { name: "trocar loja" })).toBeTruthy();
  });
});
