// Escolha do município da loja na lista do IBGE (migração 20261124002730).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resposta: { data: [] as unknown[] | null, error: null as unknown },
  pedidos: [] as Array<{ tabela: string; uf?: string }>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const pedido: { tabela: string; uf?: string } = { tabela };
      mocks.pedidos.push(pedido);
      const consulta = {
        select: () => consulta,
        eq: (_coluna: string, valor: string) => {
          pedido.uf = valor;
          return consulta;
        },
        order: () => Promise.resolve(mocks.resposta),
      };
      return consulta;
    },
  },
}));

import { MunicipioDaLoja } from "@/components/admin/municipio-da-loja";

afterEach(() => {
  cleanup();
  mocks.pedidos.length = 0;
});

const SP = [
  { codigo_ibge: 3509502, nome: "Campinas" },
  { codigo_ibge: 3550308, nome: "São Paulo" },
];

describe("MunicipioDaLoja", () => {
  it("com o código definido, só mostra o município e não consulta nada", () => {
    const onTrocar = vi.fn();
    render(
      <MunicipioDaLoja
        uf="SP"
        cidade="Campinas"
        codigoIbge={3509502}
        onEscolher={vi.fn()}
        onTrocar={onTrocar}
      />,
    );
    expect(screen.getByTestId("municipio-definido").textContent).toBe(
      "Município para os feriados: Campinas/SP.",
    );
    expect(mocks.pedidos).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Trocar município" }));
    expect(onTrocar).toHaveBeenCalledTimes(1);
  });

  it("sem UF válida, pede o estado antes", () => {
    render(
      <MunicipioDaLoja
        uf="S"
        cidade="Campinas"
        codigoIbge={null}
        onEscolher={vi.fn()}
        onTrocar={vi.fn()}
      />,
    );
    expect(screen.getByText(/Preencha o estado \(UF\)/)).toBeInTheDocument();
    expect(mocks.pedidos).toEqual([]);
  });

  it("cidade sem par: lista os municípios da UF e a escolha devolve código e nome oficial", async () => {
    mocks.resposta = { data: SP, error: null };
    const onEscolher = vi.fn();
    render(
      <MunicipioDaLoja
        uf="SP"
        cidade="SP capital"
        codigoIbge={null}
        onEscolher={onEscolher}
        onTrocar={vi.fn()}
      />,
    );
    const select = await screen.findByLabelText(/Município \(para os feriados/);
    expect(mocks.pedidos).toEqual([{ tabela: "brizu_municipios", uf: "SP" }]);
    expect(screen.getByText(/lista oficial do IBGE/).textContent).toContain(
      'Cidade digitada: "SP capital".',
    );
    expect(select.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Escolha o município",
      "Campinas",
      "São Paulo",
    ]);
    fireEvent.change(select, { target: { value: "3550308" } });
    expect(onEscolher).toHaveBeenCalledWith(3550308, "São Paulo");
  });

  it("falha ao carregar: avisa e deixa tentar de novo", async () => {
    mocks.resposta = { data: null, error: { message: "rede" } };
    render(
      <MunicipioDaLoja
        uf="SP"
        cidade=""
        codigoIbge={null}
        onEscolher={vi.fn()}
        onTrocar={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar a lista de municípios.",
    );
    mocks.resposta = { data: SP, error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByLabelText(/Município \(para os feriados/)).toBeInTheDocument();
    expect(mocks.pedidos).toHaveLength(2);
  });

  it("UF sem nenhum município: diz para conferir o estado", async () => {
    mocks.resposta = { data: [], error: null };
    render(
      <MunicipioDaLoja
        uf="XX"
        cidade=""
        codigoIbge={null}
        onEscolher={vi.fn()}
        onTrocar={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Não há municípios para a UF XX");
  });
});
