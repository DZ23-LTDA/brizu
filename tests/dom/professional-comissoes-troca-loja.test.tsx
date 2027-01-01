import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  precisaEscolher: false,
  carregandoLoja: false,
  segurarB: false,
  soltarB: null as null | (() => void),
  // loja já resolvida cujo objeto ainda não chegou (logo após uma troca)
  resolvidaSemObjeto: null as string | null,
  // próximas cargas de comissões que o banco recusa
  comissoesComErro: 0,
  hoje: undefined as number | undefined, // o banco antigo não informa o dia
  // carga de um profissional qualquer segurada até o teste soltar
  segurarPro: null as string | null,
  pendentes: [] as Array<() => void>,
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
    shopId: mocks.resolvidaSemObjeto ?? mocks.shop?.id ?? null,
    loading: mocks.carregandoLoja,
    precisaEscolher: mocks.precisaEscolher,
  }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
// no lugar dos três blocos do fim da tela, a loja em que cada um abriu; as gorjetas dizem também a palavra que receberiam
vi.mock("@/components/gorjetas/minhas-gorjetas", async () => {
  const { useState } = await import("react");
  const { useTextoDoRamo } = await import("@/hooks/use-texto-do-ramo");
  return {
    MinhasGorjetas: ({ loja }: { loja: string }) => (
      <>
        <output>{useTextoDoRamo()("cliente")}</output>
        <output>gorjetas: {useState(loja)[0]}</output>
      </>
    ),
  };
});
vi.mock("@/components/adiantamentos/meus-adiantamentos", async () => {
  const { useState } = await import("react");
  return {
    MeusAdiantamentos: ({ loja }: { loja: string }) => (
      <output>adiantamentos: {useState(loja)[0]}</output>
    ),
  };
});
vi.mock("@/components/comissoes/sem-comissao", async () => {
  const { useState } = await import("react");
  return {
    MeusAtendimentosSemComissao: ({ loja }: { loja: string }) => (
      <output>sem comissão: {useState(loja)[0]}</output>
    ),
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: { _shop_id: string; _antes_id?: string }) => {
      const pro = args._shop_id === "shop-a" ? "pro-a" : "pro-b";
      const centavos = pro === "pro-a" ? 11100 : 22200;
      if (nome === "brizu_comissoes_lista") {
        // o histórico vem em páginas: a primeira diz que há outra
        const item = (id: string, situacao: string) => ({
          id: `${id}-${pro}`,
          situacao,
          centavos,
          atendimento: null,
          criada_em: "01/12/2026 09:00",
          paga_em: null,
          questionamentos: [],
          devolvido_centavos: 500,
        });
        return Promise.resolve({
          data: args._antes_id
            ? { itens: [item("velha", "canceled")], proximo: null }
            : {
                itens: [item("nova", "pending")],
                proximo: { antes_de: "2026-12-01T12:00:00+00:00", antes_id: `nova-${pro}` },
              },
          error: null,
        });
      }
      const resposta = () => ({
        data: {
          pendentes: 1200,
          pendente_centavos: centavos,
          pagas: 0,
          pago_centavos: 0,
          hoje_centavos: mocks.hoje,
        },
        error: null,
      });
      if (mocks.comissoesComErro > 0) {
        mocks.comissoesComErro -= 1;
        return Promise.resolve({ data: null, error: { message: "permission denied" } });
      }
      if (mocks.segurarPro === pro) {
        return new Promise((ok) => {
          mocks.pendentes.push(() => ok(resposta()));
        });
      }
      if (mocks.segurarB && pro === "pro-b") {
        return new Promise((ok) => {
          mocks.soltarB = () => ok(resposta());
        });
      }
      return Promise.resolve(resposta());
    },
  },
}));

await import("@/routes/_authenticated/professional.comissoes");

afterEach(() => {
  cleanup();
  mocks.hoje = undefined;
});

describe("Comissões do profissional na troca de loja", () => {
  it("a tela inteira usa a palavra do ramo do estabelecimento", async () => {
    mocks.shop = { id: "shop-a", ramos: ["clinica"] } as { id: string };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("paciente")).toBeInTheDocument();
    expect(await screen.findByText(/R\$\s5,00 devolvidos ao paciente/)).toBeInTheDocument();
  });
  it.each(["sem comissão", "adiantamentos", "gorjetas"])(
    "%s: trocar de estabelecimento começa de novo, sem nada do anterior",
    async (bloco) => {
      mocks.shop = { id: "shop-a" };
      const Tela = mocks.componente!;
      const r = render(<Tela />);
      expect(await screen.findByText(`${bloco}: shop-a`)).toBeInTheDocument();
      mocks.shop = { id: "shop-b" };
      r.rerender(<Tela />);
      expect(await screen.findByText(`${bloco}: shop-b`)).toBeInTheDocument();
      expect(screen.queryByText(`${bloco}: shop-a`)).toBeNull();
    },
  );
  it("a contagem vem do banco, o histórico continua em páginas e a cancelada não aparece como pendente", async () => {
    mocks.shop = { id: "shop-a" };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("1200 lançamento(s)")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Ver mais" }));
    expect(await screen.findByText("Cancelada")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });
  it("mostra quanto ganhou hoje só quando o banco informa o dia", async () => {
    mocks.shop = { id: "shop-a" };
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    expect(await screen.findByText("1200 lançamento(s)")).toBeInTheDocument();
    expect(screen.queryByText("Comissão de hoje")).toBeNull();
    r.unmount();
    mocks.hoje = 3065;
    render(<Tela />);
    expect((await screen.findByText("Comissão de hoje")).nextElementSibling?.textContent).toMatch(
      /30,65/,
    );
  });
  it("totais e histórico da A somem na troca; os da B aparecem quando chegam", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = true;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    // a B ainda não respondeu: nenhum valor da A (nem no total, nem no histórico)
    await waitFor(() => expect(screen.queryAllByText(/111,00/)).toHaveLength(0));

    await waitFor(() => expect(mocks.soltarB).not.toBeNull());
    await act(async () => mocks.soltarB!());
    await waitFor(() => expect(screen.getAllByText(/222,00/).length).toBeGreaterThan(0));
  });

  it("sem loja de profissional (e sem escolha pendente): avisa, não fica carregando", async () => {
    mocks.shop = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/nenhum estabelecimento/i);
    expect(screen.queryByText(/carregando/i)).toBeNull();
  });
  it("loja resolvida cujo objeto ainda não chegou não aparece como 'nenhuma loja'", async () => {
    mocks.shop = null;
    mocks.resolvidaSemObjeto = "shop-b";
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.queryByText(/nenhum estabelecimento/i)).toBeNull();
    // contagens e totais em "…" até chegar
    expect(screen.getAllByText("…").length).toBeGreaterThanOrEqual(4);
    mocks.resolvidaSemObjeto = null;
  });
  it("consulta recusada: totais '—' e 'Tentar de novo', nunca R$ 0,00 inventado", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.resolvidaSemObjeto = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = false;
    mocks.comissoesComErro = 1;
    const Tela = mocks.componente!;
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/não foi possível carregar as suas comissões/i);
    expect(screen.queryByText(/0,00/)).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("voltando à loja já vista, os totais antigos não reaparecem enquanto a carga nova está em voo", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.resolvidaSemObjeto = null;
    mocks.precisaEscolher = false;
    mocks.carregandoLoja = false;
    mocks.segurarB = false;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));

    // B falha: os dados guardados continuam sendo os da A
    mocks.comissoesComErro = 1;
    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    await screen.findByRole("alert");

    // de volta à A, com a carga segurada: nada de R$ 111,00 velho como se fosse atual
    mocks.segurarPro = "pro-a";
    mocks.shop = { id: "shop-a" };
    r.rerender(<Tela />);
    await waitFor(() => expect(mocks.pendentes.length).toBe(1));
    expect(screen.queryAllByText(/111,00/)).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("…").length).toBeGreaterThanOrEqual(4);

    await act(async () => {
      for (const solta of mocks.pendentes) solta();
    });
    await waitFor(() => expect(screen.getAllByText(/111,00/).length).toBeGreaterThan(0));
    mocks.segurarPro = null;
    mocks.pendentes = [];
  });
});
