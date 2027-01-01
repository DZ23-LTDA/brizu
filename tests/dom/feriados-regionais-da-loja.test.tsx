// Feriados da cidade e do estado e "Outro dia fechado" (migração 20261124002750).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listar: vi.fn(),
  definir: vi.fn(),
  LISTAR: Symbol("listarFeriadosRegionaisDaLoja"),
  DEFINIR: Symbol("definirDiasFechados"),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: symbol) => (fn === mocks.LISTAR ? mocks.listar : mocks.definir),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/lib/agenda/expediente/feriados.functions", () => ({
  listarFeriadosRegionaisDaLoja: mocks.LISTAR,
  definirDiasFechados: mocks.DEFINIR,
}));

import { FeriadosRegionaisDaLoja } from "@/components/admin/feriados-regionais-da-loja";

const { default: axe } = await import("axe-core");

/** axe no jsdom: estrutura, nomes e ARIA (contraste fica com o e2e, que tem CSS). */
async function semViolacoes(no: Element) {
  const r = await axe.run(no, { rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const SHOP = "00000000-0000-0000-0000-000000000001";

function resposta(parcial: Record<string, unknown> = {}) {
  return {
    ano: 2026,
    anos: [2026, 2027],
    podeEditar: true,
    municipio: { codigo: 3509502, nome: "Campinas", uf: "SP" },
    carregado: true,
    feriados: [
      {
        data: "2026-07-09",
        nome: "Revolução Constitucionalista",
        tipo: "estadual",
        passado: true,
        podeFechar: false,
        fechado: false,
        agendamentos: 0,
      },
      {
        data: "2026-12-08",
        nome: "Nossa Senhora da Conceição",
        tipo: "municipal",
        passado: false,
        podeFechar: true,
        fechado: false,
        agendamentos: 0,
      },
    ],
    foraDaLista: [],
    diasFechados: [{ data: "2026-12-30", nome: "Recesso", passado: false, agendamentos: 2 }],
    ...parcial,
  };
}

describe("FeriadosRegionaisDaLoja", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listar.mockResolvedValue(resposta());
    mocks.definir.mockResolvedValue({ ok: true, alterados: 1 });
  });

  it("lista estaduais e municipais com a fonte e trava os que passaram", async () => {
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByText("Nossa Senhora da Conceição")).toBeInTheDocument();
    expect(screen.getByText(/Campinas\/SP/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "conjunto aberto feriados-brasil" })).toHaveAttribute(
      "href",
      "https://github.com/joaopbini/feriados-brasil",
    );
    expect(screen.getByRole("switch", { name: /Revolução Constitucionalista/ })).toBeDisabled();
    expect(screen.getByText(/municipal/)).toBeInTheDocument();
  });

  it("ligar um feriado manda o tipo regional e a data, e recarrega", async () => {
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    fireEvent.click(await screen.findByRole("switch", { name: /Nossa Senhora da Conceição/ }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { tipo: "regional", shopId: SHOP, ano: 2026, datas: ["2026-12-08"], fechado: true },
      }),
    );
    await waitFor(() => expect(mocks.listar).toHaveBeenCalledTimes(2));
  });

  it("“Outro dia fechado”: fecha com data e nome, reabre e avisa dos agendamentos", async () => {
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByText("Recesso")).toBeInTheDocument();
    expect(screen.getByText(/Há 2 agendamentos marcados neste dia/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2027-01-20" } });
    fireEvent.change(screen.getByLabelText(/Nome \(ex\.: Padroeiro/), {
      target: { value: " São Sebastião " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Fechar este dia" }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: {
          tipo: "proprio",
          shopId: SHOP,
          ano: 2027,
          data: "2027-01-20",
          nome: "São Sebastião",
          fechado: true,
        },
      }),
    );
    // depois de fechar, mostra o ano do dia fechado
    await waitFor(() =>
      expect(mocks.listar).toHaveBeenLastCalledWith({ data: { shopId: SHOP, ano: 2027 } }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Reabrir o estabelecimento em Recesso/ }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenLastCalledWith({
        data: { tipo: "proprio", shopId: SHOP, ano: 2026, data: "2026-12-30", fechado: false },
      }),
    );
  });

  it("sem município escolhido, manda para Configurações", async () => {
    mocks.listar.mockResolvedValue(resposta({ municipio: null, carregado: true, feriados: [] }));
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Escolha o município do estabelecimento",
    );
    expect(screen.getByRole("link", { name: "Configurações" })).toHaveAttribute(
      "href",
      "/admin/configuracoes",
    );
  });

  it("ano ainda sem carga da fonte: avisa e deixa o “Outro dia fechado”", async () => {
    mocks.listar.mockResolvedValue(resposta({ carregado: false, feriados: [] }));
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Ainda não temos os feriados de 2026",
    );
    expect(screen.getByRole("button", { name: "Fechar este dia" })).toBeInTheDocument();
  });

  it("quem não é da gestão (recepção) só vê: sem interruptor, sem reabrir, sem formulário", async () => {
    mocks.listar.mockResolvedValue(resposta({ podeEditar: false }));
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByText("Recesso")).toBeInTheDocument();
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Reabrir/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fechar este dia" })).not.toBeInTheDocument();
    expect(screen.getByText(/Só a gestão do estabelecimento muda os feriados/)).toBeInTheDocument();
  });

  it("erro ao salvar aparece e a lista é relida", async () => {
    mocks.definir.mockRejectedValue(
      new Error("Só a gestão do estabelecimento pode mudar os feriados."),
    );
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    fireEvent.click(await screen.findByRole("switch", { name: /Nossa Senhora da Conceição/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Só a gestão do estabelecimento pode mudar os feriados.",
    );
    await waitFor(() => expect(mocks.listar).toHaveBeenCalledTimes(2));
  });

  it("regional fechado que saiu da lista (município mudou): aparece e reabre sem depender da lista", async () => {
    mocks.listar.mockResolvedValue(
      resposta({
        municipio: null,
        foraDaLista: [
          {
            data: "2026-11-20",
            nome: "Consciência Negra municipal",
            passado: false,
            agendamentos: 1,
          },
        ],
      }),
    );
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByText("Consciência Negra municipal")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Reabrir o estabelecimento em Consciência Negra/ }),
    );
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { tipo: "regional", shopId: SHOP, ano: 2026, datas: ["2026-11-20"], fechado: false },
      }),
    );
  });

  it("recepção vê o regional fora da lista, mas sem botão de reabrir", async () => {
    mocks.listar.mockResolvedValue(
      resposta({
        podeEditar: false,
        foraDaLista: [{ data: "2026-11-20", nome: "Antigo", passado: false, agendamentos: 0 }],
      }),
    );
    render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    expect(await screen.findByText("Antigo")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reabrir o estabelecimento em Antigo/ }),
    ).toBeNull();
  });

  it("axe sem violações: gestão, só leitura e ano sem carga", async () => {
    const gestao = render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    await screen.findByText("Nossa Senhora da Conceição");
    await semViolacoes(gestao.container);
    gestao.unmount();

    mocks.listar.mockResolvedValue(resposta({ podeEditar: false }));
    const leitura = render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    await screen.findByText("Nossa Senhora da Conceição");
    await semViolacoes(leitura.container);
    leitura.unmount();

    mocks.listar.mockResolvedValue(resposta({ carregado: false, feriados: [] }));
    const semCarga = render(<FeriadosRegionaisDaLoja shopId={SHOP} />);
    await screen.findByText("Recesso");
    await semViolacoes(semCarga.container);
  });
});
