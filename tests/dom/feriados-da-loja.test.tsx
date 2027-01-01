import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listar: vi.fn(),
  definir: vi.fn(),
  LISTAR: Symbol("listarFeriadosDaLoja"),
  DEFINIR: Symbol("definirFeriadosFechados"),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: symbol) => (fn === mocks.LISTAR ? mocks.listar : mocks.definir),
}));
vi.mock("@/lib/agenda/expediente/feriados.functions", () => ({
  listarFeriadosDaLoja: mocks.LISTAR,
  definirFeriadosFechados: mocks.DEFINIR,
}));

import { FeriadosDaLoja } from "@/components/admin/feriados-da-loja";

const SHOP = "00000000-0000-0000-0000-000000000001";

function resposta(fechadoNatal = false, agendamentos = 0, podeEditar = true) {
  return {
    ano: 2026,
    anos: [2026, 2027],
    podeEditar,
    disponivel: true,
    feriados: [
      {
        data: "2026-11-20",
        nome: "Dia da consciência negra",
        passado: true,
        podeFechar: false,
        fechado: false,
        agendamentos: 0,
      },
      {
        data: "2026-12-24",
        nome: "Véspera inventada",
        passado: false,
        podeFechar: true,
        fechado: false,
        agendamentos: 0,
      },
      {
        data: "2026-12-25",
        nome: "Natal",
        passado: false,
        podeFechar: true,
        fechado: fechadoNatal,
        agendamentos,
      },
      {
        data: "2026-12-31",
        nome: "Data só da BrasilAPI",
        passado: false,
        podeFechar: false,
        fechado: false,
        agendamentos: 0,
      },
    ],
  };
}

describe("FeriadosDaLoja", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listar.mockResolvedValue(resposta());
    mocks.definir.mockResolvedValue({ ok: true, alterados: 1 });
  });

  it("lista os feriados do ano e trava os que já passaram", async () => {
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByText("Natal")).toBeInTheDocument();
    expect(mocks.listar).toHaveBeenCalledWith({ data: { shopId: SHOP, ano: 2026 } });
    expect(screen.getByRole("switch", { name: /Dia da consciência negra/ })).toBeDisabled();
    expect(screen.getByText(/já passou/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Natal \(sexta, 25 de dez\)/ })).toBeEnabled();
  });

  it("quem não é da gestão (recepção) só vê: sem interruptor nem “Fechar em todos”", async () => {
    mocks.listar.mockResolvedValue(resposta(true, 0, false));
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByText("Natal")).toBeInTheDocument();
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Fechar em todos" })).not.toBeInTheDocument();
    expect(screen.getByText(/Só a gestão do estabelecimento muda os feriados/)).toBeInTheDocument();
    expect(screen.getAllByText("Fechado")).toHaveLength(1);
  });

  it("fecha um feriado pelo interruptor e recarrega a lista", async () => {
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    const natal = await screen.findByRole("switch", { name: /Natal/ });
    mocks.listar.mockResolvedValue(resposta(true, 2));
    fireEvent.click(natal);
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { shopId: SHOP, ano: 2026, datas: ["2026-12-25"], fechado: true },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: /Natal/ })).toHaveAttribute("aria-checked", "true"),
    );
    expect(screen.getByText(/Há 2 agendamentos marcados neste dia/)).toBeInTheDocument();
  });

  it("data que o banco não confirma aparece travada, sem ação impossível", async () => {
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByRole("switch", { name: /Data só da BrasilAPI/ })).toBeDisabled();
    expect(screen.getByText(/data não confirmada/)).toBeInTheDocument();
  });

  it("“Fechar em todos” manda só os feriados futuros ainda abertos", async () => {
    mocks.listar.mockResolvedValue(resposta(true));
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    await screen.findByText("Natal");
    fireEvent.click(screen.getByRole("button", { name: "Fechar em todos" }));
    await waitFor(() =>
      expect(mocks.definir).toHaveBeenCalledWith({
        data: { shopId: SHOP, ano: 2026, datas: ["2026-12-24"], fechado: true },
      }),
    );
  });

  it("troca de ano busca a lista do ano escolhido", async () => {
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    await screen.findByText("Natal");
    const grupo = screen.getByRole("group", { name: "Ano" });
    fireEvent.click(within(grupo).getByRole("button", { name: "2027" }));
    await waitFor(() =>
      expect(mocks.listar).toHaveBeenLastCalledWith({ data: { shopId: SHOP, ano: 2027 } }),
    );
  });

  it("sem ano escolhido usa o ano do fuso da loja, não o do navegador", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T01:00:00Z")); // navegador já em 2027; loja (SP) em 2026
    try {
      render(<FeriadosDaLoja shopId={SHOP} />);
      expect(await screen.findByText("Natal")).toBeInTheDocument();
      expect(mocks.listar).toHaveBeenCalledWith({ data: { shopId: SHOP, ano: undefined } });
      const grupo = screen.getByRole("group", { name: "Ano" });
      expect(within(grupo).getByRole("button", { name: "2026" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(within(grupo).getByRole("button", { name: "2027" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("avisa quando a BrasilAPI está fora e não oferece ações", async () => {
    mocks.listar.mockResolvedValue({
      ano: 2026,
      anos: [2026, 2027],
      podeEditar: true,
      disponivel: false,
      feriados: [],
    });
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByRole("status")).toHaveTextContent("fora do ar");
    expect(screen.getByRole("button", { name: "Fechar em todos" })).toBeDisabled();
  });

  it("mostra erro do servidor sem mudar o estado", async () => {
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    const natal = await screen.findByRole("switch", { name: /Natal/ });
    mocks.definir.mockRejectedValue(
      new Error("Só a gestão do estabelecimento pode mudar os feriados."),
    );
    fireEvent.click(natal);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Só a gestão do estabelecimento pode mudar os feriados.",
    );
    expect(screen.getByRole("switch", { name: /Natal/ })).toHaveAttribute("aria-checked", "false");
  });

  it("tenta carregar de novo uma vez antes de mostrar erro", async () => {
    mocks.listar.mockRejectedValueOnce(new Error("Unauthorized: Invalid token"));
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByText("Natal", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(mocks.listar).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("esconde mensagem técnica do servidor", async () => {
    mocks.listar.mockRejectedValue(new Error("TypeError: failed to fetch"));
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} />);
    expect(await screen.findByRole("alert", undefined, { timeout: 3000 })).toHaveTextContent(
      "Não foi possível carregar os feriados agora.",
    );
    expect(mocks.listar).toHaveBeenCalledTimes(2);
    mocks.listar.mockResolvedValue(resposta());
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Natal")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("FeriadosDaLoja: horário especial", () => {
  it("o atalho leva a data, também no feriado fechado", async () => {
    mocks.listar.mockResolvedValue(resposta(true));
    const tocar = vi.fn();
    render(<FeriadosDaLoja shopId={SHOP} anoInicial={2026} onHorarioEspecial={tocar} />);
    fireEvent.click(await screen.findByRole("button", { name: /Horário especial em Véspera/ }));
    expect(tocar).toHaveBeenCalledWith("2026-12-24");
    fireEvent.click(screen.getByRole("button", { name: /Horário especial em Natal/ }));
    expect(tocar).toHaveBeenLastCalledWith("2026-12-25");
  });
});
