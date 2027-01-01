// P2 da especificação visual: no celular (abaixo de md) os filtros da busca ficam num
// painel que abre pelo botão "Filtros (n)"; no desktop o formulário fica sempre à vista.
// O jsdom não aplica o CSS: o teste confere o estado (aria-expanded, a classe que esconde
// o formulário abaixo de md), o foco, o Esc e a contagem dos filtros aplicados.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), buscar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useElementScrollRestoration: () => undefined,
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));

import { BarberCatalog } from "@/components/catalog/barber-catalog";

const semMais = vi.fn();
const vazio = { items: [], tem_mais: false, proximo_cursor: null };
const semFiltro = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "" as "" | "sim",
};

function montar(busca = semFiltro) {
  render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
  const botao = screen.getByRole("button", { name: /^Filtros\s*,/ });
  const form = screen.getByRole("form", { name: "Filtros do catálogo" });
  return { botao, form };
}

describe("Catálogo: rótulo do filtro de agendamento", () => {
  it('o filtro se chama "Agendamento online" (não é horário livre) e mantém o valor "sim"', () => {
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    const campo = screen.getByLabelText("Agendamento online", { selector: "select" });
    expect(screen.queryByLabelText("Disponibilidade")).toBeNull();
    const opcoes = Array.from((campo as HTMLSelectElement).options).map((o) => [o.value, o.text]);
    expect(opcoes).toEqual([
      ["", "Todos"],
      ["sim", "Com agendamento online"],
    ]);
  });
});

describe("Catálogo: filtros num painel no celular", () => {
  beforeEach(() => {
    mocks.navigate.mockReset();
    mocks.buscar.mockReset();
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
  });

  it("começa fechado no celular e sempre à vista no desktop (md+)", () => {
    const { botao, form } = montar();
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(botao).toHaveAttribute("aria-controls", form.id);
    expect(botao).toHaveAccessibleName("Filtros, nenhum ativo");
    expect(form).toHaveClass("hidden");
    expect(form).toHaveClass("md:grid");
    // o botão só existe abaixo de md
    expect(botao.parentElement).toHaveClass("md:hidden");
  });

  it("abre pelo botão e leva o foco ao primeiro campo", async () => {
    const { botao, form } = montar();
    fireEvent.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(form).not.toHaveClass("hidden");
    expect(form).toHaveClass("grid");
    await waitFor(() => expect(screen.getByLabelText("Bairro")).toHaveFocus());
  });

  it("Esc dentro do painel fecha e devolve o foco ao botão", async () => {
    const { botao, form } = montar();
    fireEvent.click(botao);
    await waitFor(() => expect(screen.getByLabelText("Bairro")).toHaveFocus());
    fireEvent.keyDown(screen.getByLabelText("Bairro"), { key: "Escape" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(form).toHaveClass("hidden");
    expect(botao).toHaveFocus();
  });

  it("abrir e fechar antes do quadro seguinte: o foco agendado não rouba o botão", async () => {
    const { botao } = montar();
    fireEvent.click(botao);
    fireEvent.keyDown(botao, { key: "Escape" });
    expect(botao).toHaveFocus();
    // o foco no 1º campo foi agendado para o próximo quadro: com o painel fechado, não acontece
    await new Promise((resolver) => requestAnimationFrame(() => resolver(null)));
    expect(botao).toHaveFocus();
    expect(screen.getByLabelText("Bairro")).not.toHaveFocus();
  });

  it("Esc com o foco no próprio botão também fecha o painel", async () => {
    const { botao, form } = montar();
    fireEvent.click(botao);
    await waitFor(() => expect(screen.getByLabelText("Bairro")).toHaveFocus());
    botao.focus();
    fireEvent.keyDown(botao, { key: "Escape" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(form).toHaveClass("hidden");
    expect(botao).toHaveFocus();
  });

  it('o texto visível é "Filtros (n)" e o nome acessível começa pelo rótulo visível', () => {
    const { botao } = montar({ ...semFiltro, bairro: "Asa Sul", servico: "Corte" });
    // a contagem entre parênteses é só visual; o leitor de tela ouve ", 2 ativos"
    expect(botao).toHaveTextContent("Filtros (2)");
    expect(botao).toHaveAccessibleName("Filtros, 2 ativos");
    expect(botao).not.toHaveAttribute("aria-label");
  });

  it("no perto de mim, aplicar busca de novo pelo GPS, fecha o painel e devolve o foco", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
        ),
      },
    });
    mocks.buscar.mockResolvedValue(vazio);
    const { botao, form } = montar();
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    // o resultado do perto de mim chegou (a frase aparece no contador e no aviso)
    expect((await screen.findAllByText(/a até 10 km/)).length).toBeGreaterThan(0);
    // no perto de mim só Serviços e Agendamento online valem; contam só depois de aplicados
    fireEvent.click(botao);
    expect(screen.queryByLabelText("Bairro")).toBeNull();
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "Corte" } });
    expect(botao).toHaveAccessibleName("Filtros, nenhum ativo");
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(botao).toHaveAccessibleName("Filtros, 1 ativo"));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({ service: "Corte" });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(form).toHaveClass("hidden");
    expect(botao).toHaveFocus();
  });

  it("no perto de mim, trocar o raio reaproveita os filtros APLICADOS, não o rascunho", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
        ),
      },
    });
    mocks.buscar.mockResolvedValue(vazio);
    const { botao } = montar();
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    // aplica "Corte"
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "Corte" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    await waitFor(() => expect(botao).toHaveAccessibleName("Filtros, 1 ativo"));
    // apaga no painel SEM aplicar e troca o raio
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(3));
    expect(mocks.buscar.mock.calls[2][0].data).toMatchObject({ service: "Corte", raioKm: 25 });
    await waitFor(() => expect(screen.getAllByText(/a até 25 km/).length).toBeGreaterThan(0));
    expect(botao).toHaveAccessibleName("Filtros, 1 ativo");
  });

  it("no perto de mim, um Aplicar que falha não muda os filtros que o raio reaproveita", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
        ),
      },
    });
    mocks.buscar.mockResolvedValue(vazio);
    const { botao } = montar();
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    // aplica "Corte" com sucesso
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "Corte" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    await waitFor(() => expect(botao).toHaveAccessibleName("Filtros, 1 ativo"));
    // aplica "Barba", mas a busca falha
    mocks.buscar.mockRejectedValueOnce(new Error("rede"));
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "Barba" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    await screen.findByText(/A busca por perto de você falhou/);
    // trocar o raio volta ao que estava aplicado ("Corte"), não ao que falhou
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(4));
    expect(mocks.buscar.mock.calls[3][0].data).toMatchObject({ service: "Corte", raioKm: 25 });
  });

  it("Esc com o painel fechado não faz nada (desktop)", () => {
    const { botao, form } = montar();
    fireEvent.keyDown(screen.getByLabelText("Serviços"), { key: "Escape" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(form).toHaveClass("hidden");
    expect(botao).not.toHaveFocus();
  });

  it("aplicar os filtros busca, fecha o painel e devolve o foco ao botão", async () => {
    const { botao, form } = montar({ ...semFiltro, uf: "DF", cidade: "Brasília" });
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Bairro"), { target: { value: "Asa Sul" } });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    // a cidade da URL segue junto: o painel não a troca
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sou-cliente",
      search: expect.objectContaining({
        uf: "DF",
        cidade: "Brasília",
        bairro: "Asa Sul",
      }),
    });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(form).toHaveClass("hidden");
    expect(botao).toHaveFocus();
  });

  it("conta os filtros APLICADOS (os da busca), não o que está só digitado", () => {
    const { botao } = montar({
      ...semFiltro,
      uf: "DF",
      cidade: "Brasília",
      servico: "Corte",
      disponibilidade: "sim",
    });
    // estado e cidade não são filtros do painel: não entram na contagem
    expect(botao).toHaveTextContent("Filtros (2)");
    expect(botao).toHaveAccessibleName("Filtros, 2 ativos");
    fireEvent.click(botao);
    fireEvent.change(screen.getByLabelText("Bairro"), { target: { value: "Asa Sul" } });
    expect(botao).toHaveAccessibleName("Filtros, 2 ativos");
  });

  it("estado e cidade saíram do painel: a cidade aparece acima da lista, com Trocar cidade", () => {
    montar({ ...semFiltro, uf: "df", cidade: "Brasília", q: "corte", servico: "Barba" });
    expect(screen.queryByLabelText("Estado")).toBeNull();
    expect(screen.queryByLabelText("Cidade")).toBeNull();
    expect(screen.getByText("Estabelecimentos em Brasília, DF")).toBeInTheDocument();
    // trocar de cidade leva o que a pessoa procura, sem o lugar
    expect(screen.getByRole("link", { name: "Trocar cidade" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte&servico=Barba",
    );
    // limpar os filtros mantém a cidade
    expect(screen.getByRole("link", { name: "Limpar filtros" })).toHaveAttribute(
      "href",
      "/sou-cliente?uf=df&cidade=Bras%C3%ADlia",
    );
  });

  it("um filtro aplicado usa o singular", () => {
    const { botao } = montar({ ...semFiltro, servico: "Corte" });
    expect(botao).toHaveTextContent("Filtros (1)");
    expect(botao).toHaveAccessibleName("Filtros, 1 ativo");
  });
});
